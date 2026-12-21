// A local product preview of the holder lab, for a walkthrough in a browser with no real wallet. Linux only.
//
//   npm run build:lab && node lab/preview.mjs      then open http://127.0.0.1:8790
//
// What runs: the real lab Worker (src/lab/main.ts) under `wrangler dev --local`, with the emulated D1 database and a
// fake chain node, inside a fresh network namespace (unshare -rn) that has only its own loopback, exactly as in
// lab/dev.mjs. Here wrangler speaks plain http, because a browser accepts http on 127.0.0.1 without a certificate.
//
// Outside the namespace, a small HTTP server on 127.0.0.1 passes every request through to the Worker and adds two
// preview-only things, neither of which exists in the lab build or in production:
// - The synthetic test wallet: lab/preview/wallet.js and wallet.css, served under /__preview/ and linked into the
//   page's HTML on the way out. It is an EIP-6963 provider with two accounts whose keys are generated here at
//   startup, kept in this process only and gone when it stops. The page never sees a key: the wallet asks
//   /__preview/sign, which signs only for those two accounts.
// - The Origin header: the browser sends http://127.0.0.1:8790, while the Worker's LAB_ORIGIN must be an https
//   origin (ERC-4361 needs an https URI). Exactly that one origin is rewritten to https://127.0.0.1:8790; any other
//   is passed unchanged, so the Worker's own origin check still refuses it. The request goes on with Host
//   localhost:8790: wrangler's dev proxy rewrites any header naming the request's own host back to http, and a
//   different (equally local) host name keeps it from touching the Origin. The Worker's local-stub rule accepts
//   both localhost and 127.0.0.1 as the request host.
//
// Accounts: "Account 1" holds exactly the threshold of the synthetic token (unlocks); "Account 2" holds one base
// unit less (below_threshold). Everything is synthetic; nothing reaches the network.
import { spawn, spawnSync } from 'node:child_process'
import { createServer, connect } from 'node:net'
import { createServer as createHttp, request as httpRequest } from 'node:http'
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs'
import { randomBytes } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { secp256k1 } from '@noble/curves/secp256k1.js'
import { keccak256 } from '../src/chain/keccak.ts'
import { toChecksumAddress } from '../src/chain/address.ts'
import { personalMessageDigest } from '../src/siwe.ts'
import { SECURITY_HEADERS } from '../src/lab/headers.ts'
import { fakeNode } from './fake-node.mjs'

export const PORT = 8790
const RPC_PORT = 8545
export const BROWSER_ORIGIN = `http://127.0.0.1:${PORT}`
export const LAB_ORIGIN = `https://127.0.0.1:${PORT}`
export const MARKER = 'tenorlock-preview-wallet'
const TOKEN = '0x7e57000000000000000000000000000000000001'   // synthetic; its checksum form has no capitals
const THRESHOLD = 1000n * 10n ** 18n                       // synthetic
const PERSIST = '.wrangler/state-preview'                  // apart from the app's and from dev:lab's
const HERE = fileURLToPath(new URL('.', import.meta.url))
const KEEP = /^(PATH|HOME|TMPDIR|LANG|NODE_[A-Z0-9_]+)$/
const env = {...Object.fromEntries(Object.entries(process.env).filter(([k]) => KEEP.test(k))), WRANGLER_SEND_METRICS: 'false', CI: '1'}
const run = (cmd, args, opts = {}) => spawn(cmd, args, {stdio: 'inherit', env, ...opts})

// ---- The preview's own parts, exported for test/lab-preview.test.mjs ----------------------------------------

const hex = bytes => Buffer.from(bytes).toString('hex')

// Two synthetic accounts with keys made now, at random: never a fixture, never a real wallet.
export function makeAccounts() {
  return [['holder', 'Account 1 (holds enough)'], ['below', 'Account 2 (holds too little)']].map(([role, label]) => {
    const secret = secp256k1.utils.randomSecretKey()
    const address = toChecksumAddress('0x' + hex(keccak256(secp256k1.getPublicKey(secret, false).slice(1))).slice(-40))
    return {role, label, address, secret}
  })
}

// personal_sign for one of those accounts: the EIP-191 digest of the UTF-8 text, 65 bytes r || s || v.
export function signPersonal(account, dataHex) {
  if (typeof dataHex !== 'string' || !/^0x([0-9a-fA-F]{2}){1,2000}$/.test(dataHex)) throw new Error('bad data')
  const text = Buffer.from(dataHex.slice(2), 'hex').toString('utf8')
  const rec = secp256k1.sign(personalMessageDigest(text), account.secret, {prehash: false, format: 'recovered'})
  return '0x' + hex(rec.slice(1)) + (27 + rec[0]).toString(16)
}

// The request headers sent on to the Worker: only the preview's own http origin becomes its https form.
export function forwardHeaders(headers) {
  const out = {...headers}
  delete out['accept-encoding']   // plain bodies, so the page's HTML can be read
  if (out.origin === BROWSER_ORIGIN) out.origin = LAB_ORIGIN
  out.host = `localhost:${PORT}`
  return out
}

// Links the wallet into the page's HTML (same-origin files, so the lab's CSP allows them unchanged).
export function injectWallet(html) {
  const tags = '<link rel="stylesheet" href="/__preview/wallet.css">\n<script type="module" src="/__preview/wallet.js"></script>\n'
  if (!html.includes('</head>') || html.includes('/__preview/')) throw new Error('unexpected page')
  return html.replace('</head>', tags + '</head>')
}

const send = (res, status, type, body, extra = {}) => {
  res.writeHead(status, {...SECURITY_HEADERS, 'content-type': type, 'cache-control': 'no-store', ...extra})
  res.end(body)
}

// The outer server: /__preview/* is answered here; everything else goes to the Worker through `upstream`
// (http.request options, normally a Unix socket into the namespace).
export function previewHandler({accounts, upstream, files = HERE}) {
  return (req, res) => {
    const path = new URL(req.url, BROWSER_ORIGIN).pathname
    if (path.startsWith('/__preview/')) return previewRoute(req, res, path, accounts, files)
    const page = req.method === 'GET' && (path === '/' || path === '/index.html')
    const out = httpRequest({...upstream, path: req.url, method: req.method, headers: forwardHeaders(req.headers)}, up => {
      const headers = {...up.headers}
      if (!page || up.statusCode !== 200 || !String(headers['content-type']).startsWith('text/html')) {
        res.writeHead(up.statusCode, headers)
        return up.pipe(res)
      }
      const chunks = []
      up.on('data', c => chunks.push(c))
      up.on('end', () => {
        delete headers['content-length']; delete headers['etag']
        res.writeHead(200, headers)
        res.end(injectWallet(Buffer.concat(chunks).toString('utf8')))
      })
    })
    out.on('error', () => { if (!res.headersSent) send(res, 502, 'text/plain; charset=utf-8', 'The lab Worker is not answering yet.\n') })
    req.pipe(out)
  }
}

function previewRoute(req, res, path, accounts, files) {
  if (req.method === 'GET' && path === '/__preview/wallet.js') return send(res, 200, 'text/javascript; charset=utf-8', readFileSync(join(files, 'preview/wallet.js')))
  if (req.method === 'GET' && path === '/__preview/wallet.css') return send(res, 200, 'text/css; charset=utf-8', readFileSync(join(files, 'preview/wallet.css')))
  if (req.method === 'GET' && path === '/__preview/accounts')
    return send(res, 200, 'application/json', JSON.stringify(accounts.map(({role, label, address}) => ({role, label, address}))))
  if (req.method === 'POST' && path === '/__preview/sign') {
    let body = ''
    req.on('data', c => { body += c; if (body.length > 8192) req.destroy() })
    req.on('end', () => {
      try {
        const {address, data} = JSON.parse(body)
        const account = accounts.find(a => typeof address === 'string' && a.address.toLowerCase() === address.toLowerCase())
        if (!account) return send(res, 403, 'application/json', '{"error":"not a preview account"}')
        send(res, 200, 'application/json', JSON.stringify({signature: signPersonal(account, data)}))
      } catch { send(res, 400, 'application/json', '{"error":"bad request"}') }
    })
    return
  }
  send(res, 404, 'application/json', '{"error":"not found"}')
}

// ---- Running it -------------------------------------------------------------------------------------------

function outer() {
  const accounts = makeAccounts()
  const dir = mkdtempSync(join(tmpdir(), 'tenorlock-preview-'))
  const key = () => randomBytes(32).toString('base64url')
  writeFileSync(join(dir, 'lab.env'), [
    `LAB_ORIGIN=${LAB_ORIGIN}`, 'LAB_CHAIN_ID=46630', `TOKEN_ADDRESS=${TOKEN}`, 'TOKEN_DECIMALS=18', `HOLDER_THRESHOLD=${THRESHOLD}`,
    'HOLDER_UNLOCK=on', 'TURNSTILE_MODE=local_stub',
    `LAB_RPC_URL=http://127.0.0.1:${RPC_PORT}/`, `LAB_PASS_KEYS=preview:${key()}`, `LAB_ADDRESS_KEY=${key()}`,
    `TURNSTILE_SECRET=local-${randomBytes(8).toString('hex')}`, ''].join('\n'), {mode: 0o600})
  const below = accounts.filter(a => a.role === 'below').map(a => a.address).join(',')
  writeFileSync(join(dir, 'options.json'), JSON.stringify({below, finality: ''}))
  const inner = run('unshare', ['-rn', process.execPath, fileURLToPath(import.meta.url), '--inner', dir])
  const server = createHttp(previewHandler({accounts, upstream: {socketPath: join(dir, 'lab.sock')}}))
    .listen(PORT, '127.0.0.1', () => {
      console.log(`[preview] open ${BROWSER_ORIGIN}  (wait for wrangler's "Ready" line)`)
      for (const a of accounts) console.log(`[preview] ${a.label}: ${a.address}`)
    })
  const stop = () => { server.close(); inner.kill('SIGINT'); rmSync(dir, {recursive: true, force: true}) }
  process.on('SIGINT', () => { stop(); process.exit(0) })
  process.on('SIGTERM', () => { stop(); process.exit(0) })
  inner.on('exit', code => { server.close(); rmSync(dir, {recursive: true, force: true}); process.exit(code ?? 0) })
}

function innerNamespace(dir) {
  // Inside the namespace: loopback only.
  spawnSync('ip', ['link', 'set', 'lo', 'up'], {stdio: 'inherit'})
  fakeNode({...JSON.parse(readFileSync(join(dir, 'options.json'), 'utf8')), port: RPC_PORT, token: TOKEN, threshold: THRESHOLD})
  const migrate = spawnSync('npx', ['wrangler', 'd1', 'migrations', 'apply', 'LAB', '--local', '-c', 'wrangler.lab.jsonc', '--persist-to', PERSIST], {stdio: 'inherit', env})
  if (migrate.status !== 0) process.exit(migrate.status ?? 1)
  const dev = run('npx', ['wrangler', 'dev', '-c', 'wrangler.lab.jsonc', '--local', '--local-protocol', 'http', '--ip', '127.0.0.1',
    '--port', String(PORT), '--persist-to', PERSIST, '--env-file', join(dir, 'lab.env'), '--show-interactive-dev-session=false'])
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

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  if (process.argv[2] === '--inner') innerNamespace(process.argv[3])
  else outer()
}
