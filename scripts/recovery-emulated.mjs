// Emulated check: the recovery Workflow in workerd's local Workflows engine, against the real checkpoint Worker.
// One `wrangler dev --local` session runs tenorlock-checkpoint (with a disposable public key and the rehearsal
// scope) and a probe Worker that hosts RecoveryWorkflow from src/recovery/workflow.ts with local D1 databases
// migrated from migrations-ledger and migrations-control. The probe's fetch handler only starts instances, sends
// events and reads state, as the owner would with `wrangler workflows`. The engine is stopped and started again
// while an instance waits, to show the wait and the remembered steps survive a restart. Everything is local: a
// scratch folder, 127.0.0.1, no account, no network. The key lives in memory for this run only.
//
//   node scripts/recovery-emulated.mjs [--port 8840]
//
// Pass: a status instance reports K; a recovery waits at 'restored' with K suspended; a second instance with the
// same ID is refused; after a restart the instance still waits and continues; it waits at 'confirm-reopen'; a
// reopen token for the wrong state stops nothing open (the instance errors, K stays recovering); a new instance
// cannot be started for the same epoch; K's transitions are exactly init, suspend, reopen after a correct run;
// no instance output contains a token.
import { spawn, execFileSync } from 'node:child_process'
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { generateKeyPairSync } from 'node:crypto'
import { parseJsonc } from './deploy-lint.mjs'
import { claimsFor, sign } from '../src/checkpoint/authz.ts'

const ROOT = new URL('..', import.meta.url).pathname.replace(/\/$/, '')
const args = process.argv.slice(2)
const port = Number(args.includes('--port') ? args[args.indexOf('--port') + 1] : 8840)
const dir = mkdtempSync(join(tmpdir(), 'tlk-wf-'))
const SCOPE = {env: 'rehearsal', checkpoint: 'tenorlock-checkpoint'}
const {privateKey, publicKey} = generateKeyPairSync('ed25519')
const key = privateKey.toCryptoKey({name: 'Ed25519'}, false, ['sign'])
const token = request => sign(key, claimsFor(SCOPE, request, Date.now()))

const ck = parseJsonc(readFileSync(join(ROOT, 'wrangler.checkpoint.jsonc'), 'utf8'))
writeFileSync(join(dir, 'checkpoint.jsonc'), JSON.stringify({...ck, main: join(ROOT, ck.main),
  vars: {RECOVERY_PUBLIC_KEY: publicKey.export({format: 'jwk'}).x, RECOVERY_SCOPE: SCOPE.env, CHECKPOINT_ID: SCOPE.checkpoint}}))
const rec = parseJsonc(readFileSync(join(ROOT, 'wrangler.recovery.jsonc'), 'utf8'))
writeFileSync(join(dir, 'probe.ts'), `
export { RecoveryWorkflow } from ${JSON.stringify(join(ROOT, 'src/recovery/workflow.ts'))}
const json = (v, status = 200) => Response.json(v, {status})
export default {
  async fetch(request, env) {
    const url = new URL(request.url), body = request.method === 'POST' ? await request.json() : {}
    try {
      if (url.pathname === '/init') return json(await env.CHECKPOINT.init())
      if (url.pathname === '/k') return json({k: await env.ADMIN.read(), transitions: (await env.ADMIN.transitions()).map(t => t.kind)})
      if (url.pathname === '/create') { const i = await env.RECOVERY.create({id: body.id, params: body.params}); return json({id: i.id}) }
      if (url.pathname === '/event') { await (await env.RECOVERY.get(body.id)).sendEvent({type: body.type, payload: body.payload}); return json({sent: true}) }
      if (url.pathname === '/status') return json(await (await env.RECOVERY.get(url.searchParams.get('id'))).status())
    } catch (e) { return json({error: String(e && e.message).slice(0, 200)}, 409) }
    return new Response(null, {status: 404})
  }
}`)
const probe = {name: 'tenorlock-recovery-probe', main: 'probe.ts', compatibility_date: rec.compatibility_date,
  workflows: [{name: 'tenorlock-recovery-probe', binding: 'RECOVERY', class_name: 'RecoveryWorkflow'}],
  d1_databases: [
    {...rec.d1_databases.find(b => b.binding === 'LEDGER'), migrations_dir: join(ROOT, 'migrations-ledger')},
    {...rec.d1_databases.find(b => b.binding === 'CONTROL'), migrations_dir: join(ROOT, 'migrations-control')}],
  services: [...rec.services, {binding: 'CHECKPOINT', service: 'tenorlock-checkpoint', entrypoint: 'AppGate'}]}
writeFileSync(join(dir, 'probe.jsonc'), JSON.stringify(probe))

const env = {...process.env, WRANGLER_SEND_METRICS: 'false', CLOUDFLARE_ACCOUNT_ID: '', CLOUDFLARE_API_TOKEN: '', CI: '1'}
const state = join(dir, 'state')
for (const db of ['LEDGER', 'CONTROL'])
  execFileSync('npx', ['wrangler', 'd1', 'migrations', 'apply', db, '--local', '--persist-to', state, '-c', join(dir, 'probe.jsonc')], {cwd: ROOT, env, stdio: 'pipe'})

let dev = null, log = ''
async function start() {
  log = ''
  dev = spawn('npx', ['wrangler', 'dev', '-c', join(dir, 'probe.jsonc'), '-c', join(dir, 'checkpoint.jsonc'), '--local',
    '--persist-to', state, '--port', String(port), '--ip', '127.0.0.1', '--show-interactive-dev-session=false'], {cwd: ROOT, env, detached: true})
  dev.stdout.on('data', d => { log += d }); dev.stderr.on('data', d => { log += d })
  for (let i = 0; i < 120 && !/Ready on/.test(log); i++) await new Promise(r => setTimeout(r, 500))
  if (!/Ready on/.test(log)) throw new Error('wrangler dev did not start:\n' + log.slice(-2000))
}
async function stop() {
  if (!dev) return
  const exited = new Promise(r => dev.once('exit', r))
  try { process.kill(-dev.pid, 'SIGTERM') } catch {}
  await Promise.race([exited, new Promise(r => setTimeout(r, 5000))])
  dev = null
}
const base = `http://127.0.0.1:${port}`
const get = async path => (await fetch(base + path)).json()
const post = async (path, body) => { const r = await fetch(base + path, {method: 'POST', body: JSON.stringify(body)}); return {status: r.status, ...(await r.json())} }
// Waits until the instance is no longer running (complete or errored), or, when `steps` is given, is waiting after
// that many recorded outputs (steps and received events): the local engine reports a waiting instance as running.
async function settle(id, steps) {
  for (let i = 0; i < 60; i++) {
    const s = await get('/status?id=' + id)
    if (!['queued', 'running'].includes(s.status)) return s
    if (steps !== undefined && (s.__LOCAL_DEV_STEP_OUTPUTS ?? []).length === steps) return {...s, status: 'waiting'}
    await new Promise(r => setTimeout(r, 250))
  }
  throw new Error(`instance ${id} did not settle: ${JSON.stringify(await get("/status?id=" + id)).slice(-600)}\n${log.slice(-1500)}`)
}

const checks = []
const check = (label, ok, seen) => { checks.push({label, ok: !!ok}); console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}${seen === undefined ? '' : ' ' + JSON.stringify(seen)}`) }
const outputs = []
let code = 1
try {
  await start()
  await post('/init', {})
  const s1 = await post('/create', {id: 'status-before', params: {op: 'status'}})
  const st = await settle('status-before'); outputs.push(st)
  check('a status instance reports K open at epoch 1', st.status === 'complete' && st.output?.expect?.state === 'open' && st.output.expect.epoch === 1, {created: s1.id, status: st.status})

  const suspend = await token({action: 'suspend', args: {epoch: 2, reason: 'rehearsal'}, expect: st.output.expect})
  await post('/create', {id: 'recover-e2', params: {op: 'recover', epoch: '2', reason: 'rehearsal', ledger_current: true, auth: suspend}})
  let r = await settle('recover-e2', 2)
  let k = await get('/k')
  check('the recovery waits at restored, with K suspended at epoch 2', r.status === 'waiting' && k.k.state === 'recovering' && k.k.epoch === 2, {status: r.status, k: k.k.state})
  const dup = await post('/create', {id: 'recover-e2', params: {op: 'recover', epoch: '2', reason: 'rehearsal', ledger_current: true, auth: suspend}})
  check('a second instance with the same ID is refused', dup.status === 409, dup.error)
  const wrongId = await post('/create', {id: 'recover-e2-again', params: {op: 'recover', epoch: '2', reason: 'rehearsal', ledger_current: true, auth: suspend}})
  const w = await settle('recover-e2-again')
  check('an instance under another ID stops at its first step, and K is unchanged', w.status === 'errored' && (await get('/k')).transitions.length === 2, {created: wrongId.status, status: w.status, error: w.error?.message})

  await stop(); await start()
  r = await settle('recover-e2', 2)
  check('after the engine restarts the instance still waits at restored', r.status === 'waiting', r.status)
  await post('/event', {id: 'recover-e2', type: 'restored', payload: {}})
  r = await settle('recover-e2', 5)
  check('after restored it waits at confirm-reopen', r.status === 'waiting', r.status)

  await post('/create', {id: 'status-during', params: {op: 'status'}})
  const during = await settle('status-during'); outputs.push(during)
  const tail = {seq: during.output.control.chain_seq, head: during.output.control.chain_head}
  const reopen = {action: 'reopen', args: {epoch: 2, seq: tail.seq, head: tail.head, reason: 'covered'}, expect: during.output.expect}
  // A reopen token signed for another state (K open, as it was before) is refused by K: the instance stops.
  const stale = await token({...reopen, expect: st.output.expect})
  await stop(); await start()
  await post('/event', {id: 'recover-e2', type: 'confirm-reopen', payload: {auth: stale, release: []}})
  r = await settle('recover-e2'); outputs.push(r)
  k = await get('/k')
  check('a reopen token for another state stops the instance and K stays recovering', r.status === 'errored' && k.k.state === 'recovering', {status: r.status, k: k.k.state})

  // The owner reads the stopped instance, deletes it (here: a new epoch is the platform's way to start again), and
  // runs the confirmation in a fresh instance for epoch 3, with tokens for the state K is really in.
  await post('/create', {id: 'status-after-error', params: {op: 'status'}})
  const now = await settle('status-after-error'); outputs.push(now)
  const suspend3 = await token({action: 'suspend', args: {epoch: 3, reason: 'rehearsal'}, expect: now.output.expect})
  await post('/create', {id: 'recover-e3', params: {op: 'recover', epoch: '3', reason: 'rehearsal', ledger_current: true, auth: suspend3}})
  await settle('recover-e3', 2)
  await post('/event', {id: 'recover-e3', type: 'restored', payload: {}})
  await settle('recover-e3', 5)
  await post('/create', {id: 'status-e3', params: {op: 'status'}})
  const e3 = await settle('status-e3'); outputs.push(e3)
  const good = await token({action: 'reopen', args: {epoch: 3, seq: e3.output.control.chain_seq, head: e3.output.control.chain_head, reason: 'covered'}, expect: e3.output.expect})
  await post('/event', {id: 'recover-e3', type: 'confirm-reopen', payload: {auth: good, release: []}})
  r = await settle('recover-e3'); outputs.push(r)
  k = await get('/k')
  check('the complete run reopens K at epoch 3', r.status === 'complete' && k.k.state === 'open' && k.k.epoch === 3, {status: r.status, k: k.k.state, epoch: k.k.epoch})
  check('K changed only by signed transitions, each once', JSON.stringify(k.transitions) === JSON.stringify(['init', 'suspend', 'suspend', 'reopen']), k.transitions)
  // The same confirmation again cannot reopen twice: K answers the used token as a replay, without a transition.
  await post('/create', {id: 'recover-e3', params: {op: 'recover', epoch: '3', reason: 'rehearsal', ledger_current: true, auth: suspend3}})
  check('the epoch 3 recovery cannot be started again', (await get('/k')).transitions.length === 4)
  // What the engine keeps: each step's output, each received event, the instance's output and error. Tokens may
  // appear only in received events (the platform stores event payloads); never in a step's output or the result.
  const tokens = [suspend, stale, suspend3, good].flatMap(t => t.split('.'))
  const holds = v => { const text = JSON.stringify(v ?? null); return tokens.some(t => text.includes(t)) }
  // The local engine records a received event as its payload: {} for restored, {auth, release} for confirm-reopen.
  const isEvent = o => o && typeof o === 'object' && (Object.keys(o).length === 0 || Object.keys(o).sort().join() === 'auth,release')
  const kept = outputs.flatMap(o => [o.output, o.error, ...(o.__LOCAL_DEV_STEP_OUTPUTS ?? []).filter(x => !isEvent(x))])
  const events = outputs.flatMap(o => (o.__LOCAL_DEV_STEP_OUTPUTS ?? []).filter(isEvent))
  check('no step output, instance output or error contains a token', !kept.some(holds))
  console.log(`note received events stored by the engine: ${events.length}, holding a token: ${events.filter(holds).length} (deleted with the instance, per the runbook)`)
  const pass = checks.every(c => c.ok)
  console.log(pass ? '\nrecovery workflow (emulated): pass' : '\nrecovery workflow (emulated): FAIL')
  code = pass ? 0 : 1
} catch (e) {
  console.error(String(e.message))
} finally {
  await stop()
  rmSync(dir, {recursive: true, force: true})
}
process.exit(code)
