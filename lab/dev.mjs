// Runs the holder lab locally under `wrangler dev --local`, with no network at all. Linux only.
//
//   npm run build:lab && npm run dev:lab      then open https://localhost:8787 (self-signed local certificate)
//
// How: wrangler, the emulated D1 database and a fake chain node run inside a fresh network namespace
// (unshare -rn) that has only its own loopback, so nothing they do can reach the internet (no telemetry, no update
// check, no request.cf fetch). A Unix socket bridges that namespace's port 8787 to localhost:8787 here.
//
// Everything is synthetic and made per run: the pass and address keys, the Turnstile secret (the Worker runs in its
// local stub mode, refused outside a localhost testnet configuration), a token address and threshold, and the
// fake node's balances. No real key, wallet, token or provider is involved.
//   LAB_DEV_BELOW=<address,...>   addresses the fake node reports one base unit below the threshold
//   LAB_DEV_FINALITY=null         the fake node reports no finalized block (could_not_check)
//   LAB_DEV_UNLOCK=off            keep HOLDER_UNLOCK off
import { spawn, spawnSync } from 'node:child_process'
import { createServer, connect } from 'node:net'
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs'
import { randomBytes } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fakeNode } from './fake-node.mjs'

const PORT = 8787, RPC_PORT = 8545
const ORIGIN = `https://localhost:${PORT}`
const TOKEN = '0x7e57000000000000000000000000000000000001'   // synthetic; its checksum form has no capitals
const THRESHOLD = 1000n * 10n ** 18n                       // synthetic
const PERSIST = '.wrangler/state-lab'                     // the lab's own local state, apart from the app's
// The child environment is built from an allowlist, never copied whole: wrangler lets the shell environment override
// the synthetic settings of the env file, so a stray LAB_* or TOKEN_* variable here must not reach it.
const KEEP = /^(PATH|HOME|TMPDIR|LANG|NODE_[A-Z0-9_]+)$/
const env = {...Object.fromEntries(Object.entries(process.env).filter(([k]) => KEEP.test(k))), WRANGLER_SEND_METRICS: 'false', CI: '1'}
const run = (cmd, args, opts = {}) => spawn(cmd, args, {stdio: 'inherit', env, ...opts})

if (process.argv[2] !== '--inner') {
  // Outside: write the synthetic settings, start the namespace, bridge the port.
  const dir = mkdtempSync(join(tmpdir(), 'tenorlock-lab-'))
  const key = () => randomBytes(32).toString('base64url')
  writeFileSync(join(dir, 'lab.env'), [
    `LAB_ORIGIN=${ORIGIN}`, 'LAB_CHAIN_ID=46630', `TOKEN_ADDRESS=${TOKEN}`, 'TOKEN_DECIMALS=18', `HOLDER_THRESHOLD=${THRESHOLD}`,
    `HOLDER_UNLOCK=${process.env.LAB_DEV_UNLOCK === 'off' ? 'off' : 'on'}`, 'TURNSTILE_MODE=local_stub',
    `LAB_RPC_URL=http://127.0.0.1:${RPC_PORT}/`, `LAB_PASS_KEYS=dev:${key()}`, `LAB_ADDRESS_KEY=${key()}`,
    `TURNSTILE_SECRET=local-${randomBytes(8).toString('hex')}`, ''].join('\n'), {mode: 0o600})
  // The fake node's options travel in a file, not in the environment (which the allowlist strips).
  writeFileSync(join(dir, 'options.json'), JSON.stringify({below: process.env.LAB_DEV_BELOW ?? '', finality: process.env.LAB_DEV_FINALITY ?? ''}))
  const sock = join(dir, 'lab.sock')
  const inner = run('unshare', ['-rn', process.execPath, new URL(import.meta.url).pathname, '--inner', dir])
  const bridge = createServer(client => {
    const upstream = connect(sock)
    client.pipe(upstream).pipe(client)
    const close = () => { client.destroy(); upstream.destroy() }
    client.on('error', close); upstream.on('error', close)
  }).listen(PORT, '127.0.0.1', () => console.log(`[lab] bridge: ${ORIGIN} -> isolated namespace`))
  const stop = () => { bridge.close(); inner.kill('SIGINT'); rmSync(dir, {recursive: true, force: true}) }
  process.on('SIGINT', () => { stop(); process.exit(0) })
  process.on('SIGTERM', () => { stop(); process.exit(0) })
  inner.on('exit', code => { bridge.close(); rmSync(dir, {recursive: true, force: true}); process.exit(code ?? 0) })
} else {
  // Inside the namespace: loopback only.
  const dir = process.argv[3]
  spawnSync('ip', ['link', 'set', 'lo', 'up'], {stdio: 'inherit'})
  fakeNode({...JSON.parse(readFileSync(join(dir, 'options.json'), 'utf8')), port: RPC_PORT, token: TOKEN, threshold: THRESHOLD})
  const migrate = spawnSync('npx', ['wrangler', 'd1', 'migrations', 'apply', 'LAB', '--local', '-c', 'wrangler.lab.jsonc', '--persist-to', PERSIST], {stdio: 'inherit', env})
  if (migrate.status !== 0) process.exit(migrate.status ?? 1)
  // --test-scheduled exposes /__scheduled on this local server only, so the hourly cleanup (and its status row and log
  // line) can be run on demand during a local check; it changes nothing else.
  const dev = run('npx', ['wrangler', 'dev', '-c', 'wrangler.lab.jsonc', '--local', '--local-protocol', 'https', '--ip', '127.0.0.1',
    '--port', String(PORT), '--persist-to', PERSIST, '--env-file', join(dir, 'lab.env'), '--show-interactive-dev-session=false', '--test-scheduled'])
  createServer(client => {
    const upstream = connect(PORT, '127.0.0.1')
    client.pipe(upstream).pipe(client)
    const close = () => { client.destroy(); upstream.destroy() }
    client.on('error', close); upstream.on('error', close)
  }).listen(join(dir, 'lab.sock'))
  const stop = () => { dev.kill('SIGINT'); process.exit(0) }
  process.on('SIGINT', stop); process.on('SIGTERM', stop)
  dev.on('exit', code => process.exit(code ?? 0))
}
