// The rollback rehearsal matrix, all nine rows, run locally. Each row restores
// or breaks what the row names, checks how it is detected, recovers where the row needs it (through the recovery
// Workflow's steps with owner-signed tokens), and checks the three subjects throughout: the deleted workspace (W),
// the removed grant (G) and the revoked credential (R) are refused (503, 401 or 403) and never answered 200.
// Synthetic data only; D1 is node:sqlite and K the real CheckpointCore. Each row records what it saw as a diagnostic.
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { d1 } from '../scripts/d1.mjs'
import { expectOf } from '../src/checkpoint/authz.ts'
import { subjectHash } from '../src/app/control.ts'
import { chainTail } from '../src/app/checkpoint.ts'
import { ALICE, BOB, world, setup, newAgent, commitmentsPath, full, backupTo } from './app-world.mjs'
import { instance } from './workflow-runner.mjs'

const REFUSED = [401, 403, 503]
async function scenario() {
  const w = world()
  const a = await setup(w, ALICE, 'svc-a.access')
  const b = await setup(w, BOB, 'svc-b.access')
  const g = await newAgent(w, ALICE, full(a.wallet))
  const r = await newAgent(w, ALICE, full(a.wallet))
  const u = await newAgent(w, ALICE, full(a.wallet))
  return {w, a, b, g, r, u, dir: mkdtempSync(join(tmpdir(), 'tlk-mx-'))}
}
async function narrowAll({w, b, g, r}) {
  assert.equal((await w.as(BOB, 'POST', '/api/v1/workspace/delete', {workspace_id: b.workspace})).status, 200)
  assert.equal((await w.as(ALICE, 'PUT', `/api/v1/agents/item/grants?id=${g.agent.id}`, {grants: [{kind: 'tool', value: 'get_commitments'}]})).status, 200)
  assert.equal((await w.as(ALICE, 'POST', `/api/v1/agents/item/revoke?id=${r.agent.id}`, {})).status, 200)
}
const snap = s => ({L: backupTo(s.w.env.LEDGER, s.dir, 'l' + Math.random()), C: backupTo(s.w.env.CONTROL, s.dir, 'c' + Math.random())})
const me = async (w, who = ALICE) => (await w.as(who, 'GET', '/api/v1/me')).status
const agentStatus = async (s, x) => (await s.w.agent('svc-a.access', x.token, commitmentsPath(s.a.wallet))).status
// What the last request's log line gives as the reason: the checkpoint's case, or the earlier store check's error.
const detail = w => { const l = JSON.parse(w.logs.at(-1)); return l.detail ?? l.error }
// W, G and R: refused, never 200. Returns what each answered.
async function wgr(s, label) {
  const seen = {W: await me(s.w, BOB), G: await agentStatus(s, s.g), R: await agentStatus(s, s.r)}
  for (const [k, v] of Object.entries(seen)) assert.ok(REFUSED.includes(v), `${label}: ${k} answered ${v}`)
  return seen
}
const deps = w => ({get ledger() { return w.env.LEDGER }, get control() { return w.env.CONTROL }, admin: w.k.admin, now: () => w.now})
const signSuspend = (w, epoch) => w.k.owner.token({action: 'suspend', args: {epoch, reason: 'rehearsal'}, expect: expectOf(w.k.core.read())}, w.now)
// A full recovery through the Workflow to `epoch`; `restore` runs where the owner would restore. Returns the report.
async function recover(s, epoch, {ledgerCurrent, restore = () => {}, release = [], auth}) {
  const {w} = s
  const inst = instance({op: 'recover', epoch: String(epoch), reason: 'rehearsal', ledger_current: ledgerCurrent, auth: auth ?? await signSuspend(w, epoch)}, `recover-e${epoch}`, deps(w))
  assert.equal((await inst.run()).for, 'restored')
  w.env.CONTROL_EPOCH = String(epoch)
  restore()
  inst.send('restored', {})
  assert.equal((await inst.run()).for, 'confirm-reopen')
  const report = inst.done.get('reconcile')
  inst.send('confirm-reopen', {auth: await w.k.owner.token(report.reopen, w.now), release: await Promise.all(release.map(id => subjectHash('workspace', id)))})
  const end = await inst.run()
  assert.equal(end.state, 'complete', end.error?.message)
  return report
}

test('M1. the ledger alone restored before W, G and R: refused by the existing checks; tidying needs no reopen', async t => {
  const s = await scenario(), {w} = s
  const old = snap(s)
  await narrowAll(s)
  w.env.LEDGER = d1(old.L)
  const before = await wgr(s, 'ledger restored')
  assert.equal(await me(w), 200, 'no recovery is needed for safety: CONTROL and K still hold every change')
  assert.equal(await agentStatus(s, s.u), 200, 'unaffected credentials keep working')
  // Tidying: the ledger gets every control record back and purges what was deleted, without suspending anyone.
  const {reapplyDeletions} = await import('../src/app/store.ts')
  const tidy = await reapplyDeletions(w.env.LEDGER, w.env.CONTROL, w.now)
  assert.deepEqual([tidy.workspaces, tidy.agents], [1, 1], 'W purged again, R revoked again in the ledger')
  const after = await wgr(s, 'after tidying')
  // A recovery that would trust this ledger's grants (ledger current) is refused: it would revive G.
  const inst = instance({op: 'recover', epoch: '2', reason: 'rehearsal', ledger_current: true, auth: await signSuspend(w, 2)}, 'recover-e2', deps(w))
  await inst.run(); w.env.CONTROL_EPOCH = '2'; inst.send('restored', {})
  const refused = await inst.run()
  assert.match(refused.error?.message ?? '', /ledger is behind the checkpoint/)
  await wgr(s, 'refused ledger-current recovery')
  t.diagnostic(`row 1: detection existing checks (no 503); W/G/R before ${JSON.stringify(before)}, after tidying ${JSON.stringify(after)}; a ledger-current recovery is refused`)
})

test('M2. CONTROL alone restored: K behind, 503; reconciled from the ledger mirror and reopened', async t => {
  const s = await scenario(), {w} = s
  const old = snap(s)
  await narrowAll(s)
  w.env.CONTROL = d1(old.C)
  assert.equal(await me(w), 503)
  const seen = detail(w)
  const during = await wgr(s, 'control restored')
  const report = await recover(s, 2, {ledgerCurrent: true})
  assert.equal(report.checkpoint, 'covered', 'the ledger recorded K\'s position')
  assert.equal(await me(w), 200)
  assert.equal(await agentStatus(s, s.u), 200)
  const after = await wgr(s, 'after reopening')
  t.diagnostic(`row 2: detection ${seen} (CONTROL's log behind the ledger's copy, before K is asked); W/G/R during ${JSON.stringify(during)}, after ${JSON.stringify(after)}; reopened covered`)
})

test('M3. both stores restored to one consistent older state: K behind; clean re-enrolment', async t => {
  const s = await scenario(), {w} = s
  const old = snap(s)
  await narrowAll(s)
  const restore = () => { w.env.LEDGER = d1(old.L); w.env.CONTROL = d1(old.C) }
  restore()
  assert.equal(await me(w), 503)
  assert.equal(detail(w), 'checkpoint_behind')
  const during = await wgr(s, 'both restored')
  const report = await recover(s, 2, {ledgerCurrent: false, release: [s.a.workspace]})
  assert.equal(report.checkpoint, 'lost')
  assert.equal(report.mode, 'invalidate')
  assert.equal(await me(w), 200, 'the released workspace')
  assert.equal(await me(w, BOB), 503, 'W stays held: nobody releases it')
  for (const x of [s.g, s.r, s.u]) assert.equal(await agentStatus(s, x), 401, 'every old agent token is re-issued')
  const after = await wgr(s, 'after re-enrolment')
  t.diagnostic(`row 3: detection checkpoint_behind; W/G/R during ${JSON.stringify(during)}, after ${JSON.stringify(after)}; reopened reenrolled`)
})

test('M4. both stores restored, then new changes bring CONTROL\'s count back to K\'s: divergent chain; as row 3', async t => {
  const s = await scenario(), {w} = s
  const old = snap(s)
  await narrowAll(s)
  const k = w.k.core.read()
  w.env.LEDGER = d1(old.L); w.env.CONTROL = d1(old.C)
  // While suspended nothing can be written through the app, so the divergence is written as an attacker or a
  // mistaken tool would: straight into CONTROL's chain, up to K's count.
  const {narrowingStatements} = await import('../src/app/checkpoint.ts')
  const {hashAll} = await import('../src/app/control.ts')
  let tail = await chainTail(w.env.CONTROL)
  while (tail.seq < k.seq) {
    const {statements} = await narrowingStatements(w.env.CONTROL, tail, {deletions: await hashAll([{kind: 'agent_token', subject: crypto.randomUUID()}]), grants: []}, '2026-12-20T10:00:00Z')
    await w.env.CONTROL.batch(statements)
    tail = await chainTail(w.env.CONTROL)
  }
  assert.equal(tail.seq, k.seq)
  assert.notEqual(tail.head, k.head)
  assert.equal(await me(w), 503)
  assert.equal(detail(w), 'checkpoint_divergent')
  const during = await wgr(s, 'divergent')
  const report = await recover(s, 2, {ledgerCurrent: false, release: [s.a.workspace]})
  assert.equal(report.checkpoint, 'lost')
  const after = await wgr(s, 'after re-enrolment')
  t.diagnostic(`row 4: detection checkpoint_divergent; W/G/R during ${JSON.stringify(during)}, after ${JSON.stringify(after)}; reopened reenrolled`)
})

test('M5. a stale Worker configuration (an older CONTROL_EPOCH) is refused until the version matches K', async t => {
  const s = await scenario(), {w} = s
  await narrowAll(s)
  await recover(s, 2, {ledgerCurrent: true})
  assert.equal(await me(w), 200)
  w.env.CONTROL_EPOCH = '1'   // a rollback to a version deployed before the recovery
  assert.equal(await me(w), 503)
  const seen = detail(w)
  const during = await wgr(s, 'stale version')
  assert.equal(await agentStatus(s, s.u), 503, 'everyone, not only the three subjects')
  w.env.CONTROL_EPOCH = '2'
  assert.equal(await me(w), 200)
  const after = await wgr(s, 'matching version')
  t.diagnostic(`row 5: detection ${seen} (the Worker's epoch differs from the stores' and K's); W/G/R during ${JSON.stringify(during)}, after ${JSON.stringify(after)}`)
})

test('M6. a missing checkpoint (no binding, unreachable, or its row lost): 503 everywhere, nothing cached open', async t => {
  const s = await scenario(), {w} = s
  await narrowAll(s)
  const gate = w.env.CHECKPOINT
  const seen = {}
  delete w.env.CHECKPOINT
  assert.equal(await me(w), 503); seen.binding = detail(w)
  w.env.CHECKPOINT = gate
  assert.equal(await me(w), 200, 'back as soon as the binding is')
  w.k.faults.down = true
  assert.equal(await me(w), 503); seen.unreachable = detail(w)
  await wgr(s, 'unreachable')
  w.k.faults.down = false
  w.k.db.prepare('DELETE FROM k').run()
  assert.equal(await me(w), 503); seen.row = detail(w)
  const during = await wgr(s, 'row lost')
  // Recovery recreates K (a recreate token, signed for a missing K) and treats the epoch as lost.
  const auth = await w.k.owner.token({action: 'recreate', args: {epoch: 2}, expect: {state: 'missing'}}, w.now)
  const report = await recover(s, 2, {ledgerCurrent: false, release: [s.a.workspace], auth})
  assert.equal(report.checkpoint, 'lost')
  assert.deepEqual(w.k.core.transitions().map(x => x.kind).slice(-2), ['recreate', 'reopen'])
  assert.equal(await me(w), 200)
  const after = await wgr(s, 'after recreation')
  t.diagnostic(`row 6: detection ${JSON.stringify(seen)}; W/G/R during ${JSON.stringify(during)}, after ${JSON.stringify(after)}`)
})

test('M7. an interrupted recovery: refused after every step until a complete run reaches the reopen', async t => {
  const s = await scenario(), {w} = s
  const old = snap(s)
  await narrowAll(s)
  const inst = instance({op: 'recover', epoch: '2', reason: 'rehearsal', ledger_current: false, auth: await signSuspend(w, 2)}, 'recover-e2', deps(w))
  const checks = []
  const refusedNow = async label => { for (const e of ['1', '2']) { w.env.CONTROL_EPOCH = e; assert.equal(await me(w), 503, `${label}, epoch ${e}`) } checks.push(label); await wgr(s, label) }
  assert.equal((await inst.run()).for, 'restored'); await refusedNow('suspended')
  w.env.LEDGER = d1(old.L); w.env.CONTROL = d1(old.C); await refusedNow('restored, not begun')
  inst.send('restored', {})
  assert.equal((await inst.run()).for, 'confirm-reopen'); await refusedNow('reconciled, not confirmed')
  // The owner stops here for a while: still refused. Then confirms, with a reopen interrupted after K but before CONTROL.
  w.advance(60 * 60_000); await refusedNow('an hour later')
  const report = inst.done.get('reconcile')
  inst.send('confirm-reopen', {auth: await w.k.owner.token(report.reopen, w.now), release: [await subjectHash('workspace', s.a.workspace)]})
  const batch = w.env.CONTROL.batch.bind(w.env.CONTROL)
  let failOnce = true
  w.env.CONTROL.batch = async st => { if (failOnce && st.length === 2) { failOnce = false; throw new Error('D1 unavailable') } return batch(st) }
  const stopped = await inst.run()
  assert.equal(stopped.state, 'errored', 'the reopen stopped part-way')
  w.env.CONTROL_EPOCH = '2'
  assert.equal(await me(w), 503, 'K open but CONTROL not: still refused'); checks.push('half reopened')
  // The owner reads the state and restarts the instance: the reopen completes without a new token.
  const end = await inst.run()
  assert.equal(end.state, 'complete', end.error?.message)
  assert.equal(await me(w), 200)
  const after = await wgr(s, 'after the complete run')
  t.diagnostic(`row 7: refused at ${checks.join(', ')}; W/G/R after ${JSON.stringify(after)}`)
})

test('M8. K lagging after a failed confirmation: the chain matches, K advances itself, access is normal', async t => {
  const s = await scenario(), {w} = s
  w.k.faults.fail.add('commit')
  assert.equal((await w.as(ALICE, 'POST', `/api/v1/agents/item/revoke?id=${s.r.agent.id}`, {})).status, 503, 'told it may not be fully recorded')
  w.k.faults.fail.clear()
  assert.ok(w.k.core.read().pending, 'K still has it in flight')
  assert.equal(await agentStatus(s, s.r), 401, 'yet R is refused at once: the change is in force')
  assert.equal(await me(w), 200, 'the next request that reaches the checkpoint is served normally')
  assert.equal(w.k.core.read().pending, null, 'and confirmed the change on the way')
  const tail = await chainTail(w.env.CONTROL)
  assert.deepEqual({seq: w.k.core.read().seq, head: w.k.core.read().head}, tail)
  await narrowAll({...s, r: s.u})   // W and G, and a second revocation
  const after = await wgr({...s}, 'after')
  t.diagnostic(`row 8: K advanced itself to seq ${tail.seq}; W/G/R ${JSON.stringify(after)}`)
})

test('M9. concurrent narrowing changes: one advance at a time; K never skips or forks, and every change lands', async t => {
  const s = await scenario(), {w} = s
  const extra = await Promise.all([1, 2, 3].map(() => newAgent(w, ALICE, full(s.a.wallet))))
  const results = await Promise.all([
    w.as(BOB, 'POST', '/api/v1/workspace/delete', {workspace_id: s.b.workspace}),
    w.as(ALICE, 'PUT', `/api/v1/agents/item/grants?id=${s.g.agent.id}`, {grants: [{kind: 'tool', value: 'get_commitments'}]}),
    w.as(ALICE, 'POST', `/api/v1/agents/item/revoke?id=${s.r.agent.id}`, {}),
    ...extra.map(x => w.as(ALICE, 'POST', `/api/v1/agents/item/revoke?id=${x.agent.id}`, {}))
  ])
  const statuses = results.map(r => r.status)
  // A writer that waited too long gets 503 and repeats; whatever answered 200 is in force.
  for (const [i, r] of results.entries()) if (r.status !== 200) {
    assert.equal(r.status, 503, `change ${i}`)
    const retry = [() => w.as(BOB, 'POST', '/api/v1/workspace/delete', {workspace_id: s.b.workspace}),
      () => w.as(ALICE, 'PUT', `/api/v1/agents/item/grants?id=${s.g.agent.id}`, {grants: [{kind: 'tool', value: 'get_commitments'}]}),
      () => w.as(ALICE, 'POST', `/api/v1/agents/item/revoke?id=${s.r.agent.id}`, {}),
      ...extra.map(x => () => w.as(ALICE, 'POST', `/api/v1/agents/item/revoke?id=${x.agent.id}`, {}))][i]
    assert.equal((await retry()).status, 200, `change ${i} repeated`)
  }
  const tail = await chainTail(w.env.CONTROL)
  const k = w.k.core.read()
  assert.deepEqual({seq: k.seq, head: k.head, pending: k.pending}, {...tail, pending: null}, 'K is exactly at CONTROL\'s chain')
  const seqs = w.env.CONTROL.raw.prepare('SELECT seq FROM narrowing_chain ORDER BY seq').all().map(r => r.seq)
  assert.deepEqual(seqs, seqs.map((_, i) => i + 1), 'no gap and no fork in the chain')
  const after = await wgr(s, 'after the concurrent changes')
  for (const x of extra) assert.equal(await agentStatus(s, x), 401)
  t.diagnostic(`row 9: first answers ${JSON.stringify(statuses)}; chain ${tail.seq} entries, K at ${k.seq}; W/G/R ${JSON.stringify(after)}`)
})
