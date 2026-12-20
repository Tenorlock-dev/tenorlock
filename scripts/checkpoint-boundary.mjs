// Emulated check: the app's checkpoint binding cannot reach an administrative method, in workerd.
// It starts the real tenorlock-checkpoint Worker together with a small probe Worker in one `wrangler dev --local`
// session. The probe declares the app's CHECKPOINT binding copied from wrangler.app.jsonc (so it is exactly the
// app's shape), plus, as a positive control, a binding to the RecoveryAdmin entrypoint. It calls every method on
// both and prints what happened. Everything is local: a scratch folder, 127.0.0.1, no account, no network.
//
//   node scripts/checkpoint-boundary.mjs [--port 8830]
//
// Pass: on the app's binding read and init work, and suspend, reopen, recreate, resolve and transitions all fail;
// on RecoveryAdmin, suspend without a token, with a token from another key, and with a token for another scope all
// fail, and suspend with a valid owner-signed token works (the control), after which the app's read shows K
// recovering; the same token sent again changes nothing. The key is disposable, made for this run in memory only;
// the checkpoint runs with a copy of its config that adds the three variables (as the G2c kinds render them).
import { spawn } from 'node:child_process'
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parseJsonc } from './deploy-lint.mjs'
import { ADMIN_ONLY } from '../src/checkpoint/surface.ts'
import { generateKeyPairSync } from 'node:crypto'
import { claimsFor, sign } from '../src/checkpoint/authz.ts'

const ROOT = new URL('..', import.meta.url).pathname
const args = process.argv.slice(2)
const port = Number(args.includes('--port') ? args[args.indexOf('--port') + 1] : 8830)
const dir = mkdtempSync(join(tmpdir(), 'tlk-boundary-'))
const app = parseJsonc(readFileSync(join(ROOT, 'wrangler.app.jsonc'), 'utf8'))
const gate = app.services.find(s => s.binding === 'CHECKPOINT')
if (!gate) { console.error('wrangler.app.jsonc has no CHECKPOINT service binding'); process.exit(1) }

// A disposable owner key, and the tokens the probe sends (all for the state a fresh K is in after init).
const owner = () => { const {privateKey, publicKey} = generateKeyPairSync('ed25519'); return {pub: publicKey.export({format: 'jwk'}).x, key: privateKey.toCryptoKey({name: 'Ed25519'}, false, ['sign'])} }
const real = owner(), other = owner()
const SCOPE = {env: 'rehearsal', checkpoint: 'tenorlock-checkpoint'}
const request = {action: 'suspend', args: {epoch: 2, reason: 'rehearsal'}, expect: {state: 'open', epoch: 1, seq: 0, head: '0'.repeat(64), pending: null}}
const tokens = {
  good: await sign(real.key, claimsFor(SCOPE, request, Date.now())),
  otherKey: await sign(other.key, claimsFor(SCOPE, request, Date.now())),
  otherScope: await sign(real.key, claimsFor({...SCOPE, env: 'staging'}, request, Date.now()))
}
const ck = parseJsonc(readFileSync(join(ROOT, 'wrangler.checkpoint.jsonc'), 'utf8'))
writeFileSync(join(dir, 'checkpoint.jsonc'), JSON.stringify({...ck, main: join(ROOT, ck.main),
  vars: {RECOVERY_PUBLIC_KEY: real.pub, RECOVERY_SCOPE: SCOPE.env, CHECKPOINT_ID: SCOPE.checkpoint}}))

writeFileSync(join(dir, 'probe.js'), `
const TOKENS = ${JSON.stringify(tokens)}
const ADMIN_ONLY = ${JSON.stringify(ADMIN_ONLY)}
export default {
  async fetch(request, env) {
    const out = []
    const call = async (label, binding, method, ...a) => {
      try { const r = await binding[method](...a); out.push({label, ok: true, result: Array.isArray(r) ? r.map(t => t.kind) : r && {epoch: r.epoch, state: r.state, seq: r.seq, replayed: r.replayed}}) }
      catch (e) { out.push({label, ok: false, error: String(e && e.message).slice(0, 140)}) }
    }
    await call('app.read', env.CHECKPOINT, 'read')
    await call('app.init', env.CHECKPOINT, 'init')
    for (const m of ADMIN_ONLY) await call('app.' + m, env.CHECKPOINT, m, 2, m === 'reopen' ? 0 : 'incident', '0'.repeat(64), 'covered')
    await call('app.read (after the attempts)', env.CHECKPOINT, 'read')
    await call('admin.suspend, no token', env.ADMIN, 'suspend', 2, 'rehearsal')
    await call('admin.suspend, another key', env.ADMIN, 'suspend', 2, 'rehearsal', TOKENS.otherKey)
    await call('admin.suspend, another scope', env.ADMIN, 'suspend', 2, 'rehearsal', TOKENS.otherScope)
    await call('app.read (after the refusals)', env.CHECKPOINT, 'read')
    await call('admin.suspend (control, signed)', env.ADMIN, 'suspend', 2, 'rehearsal', TOKENS.good)
    await call('app.read (after the control)', env.CHECKPOINT, 'read')
    await call('admin.suspend, same token again', env.ADMIN, 'suspend', 2, 'rehearsal', TOKENS.good)
    await call('admin.transitions', env.ADMIN, 'transitions')
    return Response.json(out)
  }
}`)
writeFileSync(join(dir, 'probe.jsonc'), JSON.stringify({
  name: 'tenorlock-boundary-probe', main: 'probe.js', compatibility_date: app.compatibility_date,
  services: [{...gate}, {binding: 'ADMIN', service: 'tenorlock-checkpoint', entrypoint: 'RecoveryAdmin'}]
}))

const env = {...process.env, WRANGLER_SEND_METRICS: 'false', CLOUDFLARE_ACCOUNT_ID: '', CLOUDFLARE_API_TOKEN: ''}
const dev = spawn('npx', ['wrangler', 'dev', '-c', join(dir, 'probe.jsonc'), '-c', join(dir, 'checkpoint.jsonc'), '--local',
  '--persist-to', join(dir, 'state'), '--port', String(port), '--ip', '127.0.0.1', '--show-interactive-dev-session=false'], {cwd: ROOT, env, detached: true})
let log = ''
dev.stdout.on('data', d => { log += d }); dev.stderr.on('data', d => { log += d })
const stop = () => { try { process.kill(-dev.pid, 'SIGTERM') } catch {} }
let code = 1
try {
  for (let i = 0; i < 120 && !/Ready on/.test(log); i++) await new Promise(r => setTimeout(r, 500))
  if (!/Ready on/.test(log)) throw new Error('wrangler dev did not start:\n' + log.slice(-2000))
  const results = await (await fetch(`http://127.0.0.1:${port}/`)).json()
  for (const r of results) console.log(`${r.ok ? 'ok  ' : 'FAIL'} ${r.label}${r.ok ? ' ' + JSON.stringify(r.result) : ': ' + r.error}`)
  const by = Object.fromEntries(results.map(r => [r.label, r]))
  const pass = by['app.read'].ok && by['app.init'].ok
    && ADMIN_ONLY.every(m => !by['app.' + m].ok)
    && by['app.read (after the attempts)'].result?.state === 'open'
    && ['no token', 'another key', 'another scope'].every(l => !by['admin.suspend, ' + l].ok)
    && by['app.read (after the refusals)'].result?.state === 'open'
    && by['admin.suspend (control, signed)'].ok
    && by['app.read (after the control)'].result?.state === 'recovering'
    && by['admin.suspend, same token again'].result?.replayed === true
    && JSON.stringify(by['admin.transitions'].result) === JSON.stringify(['init', 'suspend'])
  console.log(pass ? '\nboundary: pass (the app binding reached no administrative method; RecoveryAdmin needed a valid owner signature, once)' : '\nboundary: FAIL')
  code = pass ? 0 : 1
} catch (e) {
  console.error(String(e.message))
} finally {
  stop()
  await new Promise(r => setTimeout(r, 1000))
  rmSync(dir, {recursive: true, force: true})
}
process.exit(code)
