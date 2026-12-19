// D35 item 5, emulated: the app's checkpoint binding cannot reach an administrative method, in workerd.
// It starts the real tenorlock-checkpoint Worker together with a small probe Worker in one `wrangler dev --local`
// session. The probe declares the app's CHECKPOINT binding copied from wrangler.app.jsonc (so it is exactly the
// app's shape), plus, as a positive control, a binding to the RecoveryAdmin entrypoint. It calls every method on
// both and prints what happened. Everything is local: a scratch folder, 127.0.0.1, no account, no network.
//
//   node scripts/checkpoint-boundary.mjs [--port 8830]
//
// Pass: on the app's binding read and init work, and suspend, reopen, recreate, resolve and transitions all fail;
// on RecoveryAdmin suspend works (the control), after which the app's read shows K recovering.
import { spawn } from 'node:child_process'
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parseJsonc } from './deploy-lint.mjs'
import { ADMIN_ONLY } from '../src/checkpoint/surface.ts'

const ROOT = new URL('..', import.meta.url).pathname
const args = process.argv.slice(2)
const port = Number(args.includes('--port') ? args[args.indexOf('--port') + 1] : 8830)
const dir = mkdtempSync(join(tmpdir(), 'tlk-boundary-'))
const app = parseJsonc(readFileSync(join(ROOT, 'wrangler.app.jsonc'), 'utf8'))
const gate = app.services.find(s => s.binding === 'CHECKPOINT')
if (!gate) { console.error('wrangler.app.jsonc has no CHECKPOINT service binding'); process.exit(1) }

writeFileSync(join(dir, 'probe.js'), `
const ADMIN_ONLY = ${JSON.stringify(ADMIN_ONLY)}
export default {
  async fetch(request, env) {
    const out = []
    const call = async (label, binding, method, ...a) => {
      try { const r = await binding[method](...a); out.push({label, ok: true, result: r && {epoch: r.epoch, state: r.state, seq: r.seq}}) }
      catch (e) { out.push({label, ok: false, error: String(e && e.message).slice(0, 140)}) }
    }
    await call('app.read', env.CHECKPOINT, 'read')
    await call('app.init', env.CHECKPOINT, 'init')
    for (const m of ADMIN_ONLY) await call('app.' + m, env.CHECKPOINT, m, 2, m === 'reopen' ? 0 : 'incident', '0'.repeat(64), 'covered')
    await call('app.read (after the attempts)', env.CHECKPOINT, 'read')
    await call('admin.suspend (control)', env.ADMIN, 'suspend', 2, 'rehearsal')
    await call('app.read (after the control)', env.CHECKPOINT, 'read')
    return Response.json(out)
  }
}`)
writeFileSync(join(dir, 'probe.jsonc'), JSON.stringify({
  name: 'tenorlock-boundary-probe', main: 'probe.js', compatibility_date: app.compatibility_date,
  services: [{...gate}, {binding: 'ADMIN', service: 'tenorlock-checkpoint', entrypoint: 'RecoveryAdmin'}]
}))

const env = {...process.env, WRANGLER_SEND_METRICS: 'false', CLOUDFLARE_ACCOUNT_ID: '', CLOUDFLARE_API_TOKEN: ''}
const dev = spawn('npx', ['wrangler', 'dev', '-c', join(dir, 'probe.jsonc'), '-c', join(ROOT, 'wrangler.checkpoint.jsonc'), '--local',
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
    && by['admin.suspend (control)'].ok
    && by['app.read (after the control)'].result?.state === 'recovering'
  console.log(pass ? '\nboundary: pass (the app binding reached no administrative method; RecoveryAdmin did)' : '\nboundary: FAIL')
  code = pass ? 0 : 1
} catch (e) {
  console.error(String(e.message))
} finally {
  stop()
  await new Promise(r => setTimeout(r, 1000))
  rmSync(dir, {recursive: true, force: true})
}
process.exit(code)
