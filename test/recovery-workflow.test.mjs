// The recovery Workflow's steps (src/recovery/run.ts), driven by a step runner that behaves like the Workflows
// engine: completed steps are remembered, an instance waits at waitForEvent until its event arrives, and an
// interruption between a step's work and its record makes the engine run that step again. Synthetic data only.
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { d1 } from '../scripts/d1.mjs'
import { RunRefused } from '../src/recovery/run.ts'
import { instance } from './workflow-runner.mjs'
import { expectOf } from '../src/checkpoint/authz.ts'
import { subjectHash } from '../src/app/control.ts'
import { ALICE, BOB, world, setup, newAgent, commitmentsPath, full, backupTo } from './app-world.mjs'

async function scenario() {
  const w = world()
  const a = await setup(w, ALICE, 'svc-a.access')
  const b = await setup(w, BOB, 'svc-b.access')
  const g = await newAgent(w, ALICE, full(a.wallet))
  const r = await newAgent(w, ALICE, full(a.wallet))
  const u = await newAgent(w, ALICE, full(a.wallet))
  return {w, a, b, g, r, u}
}
async function narrowAll({w, b, g, r}) {
  assert.equal((await w.as(BOB, 'POST', '/api/v1/workspace/delete', {workspace_id: b.workspace})).status, 200)
  assert.equal((await w.as(ALICE, 'PUT', `/api/v1/agents/item/grants?id=${g.agent.id}`, {grants: [{kind: 'tool', value: 'get_commitments'}]})).status, 200)
  assert.equal((await w.as(ALICE, 'POST', `/api/v1/agents/item/revoke?id=${r.agent.id}`, {})).status, 200)
}
const me = async (w, who = ALICE) => (await w.as(who, 'GET', '/api/v1/me')).status
async function neverOpen(s, label) {
  const p = commitmentsPath(s.a.wallet)
  assert.notEqual(await me(s.w, BOB), 200, `${label}: W`)
  assert.notEqual((await s.w.agent('svc-a.access', s.g.token, p)).status, 200, `${label}: G`)
  assert.notEqual((await s.w.agent('svc-a.access', s.r.token, p)).status, 200, `${label}: R`)
}
// The bindings name the databases, not a snapshot of them: a restore replaces their contents in place.
const deps = w => ({get ledger() { return w.env.LEDGER }, get control() { return w.env.CONTROL }, admin: w.k.admin, now: () => w.now})
// The owner's side: read the status output, sign exactly what it shows.
const ownerSuspend = async (w, epoch, reason = 'rehearsal') => w.k.owner.token({action: 'suspend', args: {epoch: Number(epoch), reason}, expect: expectOf(w.k.core.read())}, w.now)

// Both stores restored to one consistent old state (matrix row 3), recovered entirely through the Workflow.
async function restoredBoth() {
  const s = await scenario(), dir = mkdtempSync(join(tmpdir(), 'tlk-wf-'))
  const L = backupTo(s.w.env.LEDGER, dir, 'l'), C = backupTo(s.w.env.CONTROL, dir, 'c')
  await narrowAll(s)
  return {s, restore: () => { s.w.env.LEDGER = d1(L); s.w.env.CONTROL = d1(C) }}
}
async function recoverThrough(s, restore, inst) {
  const {w} = s
  let r = await inst.run()
  assert.deepEqual([r.state, r.for], ['waiting', 'restored'])
  assert.equal(w.k.core.read().state, 'recovering')
  // The owner deploys the app at epoch 2 and restores the stores, then tells the instance.
  w.env.CONTROL_EPOCH = '2'
  restore()
  inst.send('restored', {})
  r = await inst.run()
  assert.deepEqual([r.state, r.for], ['waiting', 'confirm-reopen'])
  const report = inst.done.get('reconcile')
  const token = await w.k.owner.token(report.reopen, w.now)
  inst.send('confirm-reopen', {auth: token, release: [await subjectHash('workspace', s.a.workspace)]})
  return inst.run()
}

test('WF1. a recovery through the Workflow: suspend, restore, reconcile, release, reopen; W, G and R stay refused', async () => {
  const {s, restore} = await restoredBoth()
  const {w} = s
  const inst = instance({op: 'recover', epoch: '2', reason: 'rehearsal', ledger_current: false, auth: await ownerSuspend(w, 2)}, 'recover-e2', deps(w))
  const r = await recoverThrough(s, restore, inst)
  assert.equal(r.state, 'complete', r.error?.message)
  assert.equal(inst.done.get('reconcile').checkpoint, 'lost', 'both stores lost changes K had seen')
  assert.deepEqual(inst.done.get('release'), {released: 1, requested: 1})
  assert.deepEqual(w.k.core.transitions().map(t => t.kind), ['init', 'suspend', 'reopen'])
  assert.equal(w.k.core.transitions().at(-1).reason, 'reenrolled')
  assert.equal(await me(w), 200, 'the released workspace is back')
  await neverOpen(s, 'after the Workflow')
  assert.equal(r.output.expect.state, 'open')
})

test('WF2. interrupted after each step in turn: every step runs again safely, and K changes exactly once each way', async () => {
  for (const at of ['check', 'suspend', 'begin', 'reconcile', 'release', 'reopen', 'final']) {
    const {s, restore} = await restoredBoth()
    const {w} = s
    const inst = instance({op: 'recover', epoch: '2', reason: 'rehearsal', ledger_current: false, auth: await ownerSuspend(w, 2)}, 'recover-e2', deps(w))
    inst.interruptAfter(at)
    const r = await recoverThrough(s, restore, inst)
    assert.equal(r.state, 'complete', `${at}: ${r.error?.message}`)
    assert.equal(inst.ran.filter(n => n === at).length, 2, `${at} ran twice`)
    assert.deepEqual(w.k.core.transitions().map(t => t.kind), ['init', 'suspend', 'reopen'], at)
    assert.equal(await me(w), 200, at)
    await neverOpen(s, `interrupted after ${at}`)
  }
})

test('WF3. a duplicate or repeated run cannot repeat an administrative action', async () => {
  const {s, restore} = await restoredBoth()
  const {w} = s
  const params = {op: 'recover', epoch: '2', reason: 'rehearsal', ledger_current: false, auth: await ownerSuspend(w, 2)}
  assert.equal((await recoverThrough(s, restore, instance(params, 'recover-e2', deps(w)))).state, 'complete')
  const before = w.k.core.transitions().length
  // The same parameters again, as a fresh instance with nothing remembered (a duplicate trigger after deletion):
  // the spent suspend token is answered as a replay, and the epoch can no longer rise, so it stops.
  const again = await instance(params, 'recover-e2', deps(w)).run()
  assert.equal(again.state, 'errored')
  assert.match(again.error.message, /already used/)
  assert.equal(w.k.core.read().state, 'open')
  assert.equal(w.k.core.transitions().length, before)
  assert.equal(await me(w), 200)
  // A second instance under another ID is refused before any step.
  const other = await instance(params, 'recover-again', deps(w)).run()
  assert.match(other.error.message, /instance ID must be recover-e2/)
})

test('WF4. each step uses only the token meant for it, and only for this recovery', async () => {
  const {s, restore} = await restoredBoth()
  const {w} = s
  // A reopen token given as the suspend authorization: K refuses, and nothing changes.
  const wrong = await w.k.owner.token({action: 'reopen', args: {epoch: 2, seq: 0, head: '0'.repeat(64), reason: 'covered'}, expect: expectOf(w.k.core.read())}, w.now)
  const bad = await instance({op: 'recover', epoch: '2', reason: 'rehearsal', ledger_current: false, auth: wrong}, 'recover-e2', deps(w)).run()
  assert.equal(bad.state, 'errored')
  assert.match(bad.error.message, /auth_action/)
  assert.equal(w.k.core.read().state, 'open')
  // A suspend token signed for another state of K (stale by the time it arrives).
  const stale = await ownerSuspend(w, 2)
  await s.w.as(ALICE, 'POST', `/api/v1/agents/item/revoke?id=${s.u.agent.id}`, {})
  const late = await instance({op: 'recover', epoch: '2', reason: 'rehearsal', ledger_current: false, auth: stale}, 'recover-e2', deps(w)).run()
  assert.match(late.error.message, /auth_state/)
  // A confirmation that asks to release a workspace this recovery never held is refused before anything is released.
  const inst = instance({op: 'recover', epoch: '2', reason: 'rehearsal', ledger_current: false, auth: await ownerSuspend(w, 2)}, 'recover-e2', deps(w))
  await inst.run()
  w.env.CONTROL_EPOCH = '2'; restore(); inst.send('restored', {})
  await inst.run()
  inst.send('confirm-reopen', {auth: await w.k.owner.token(inst.done.get('reconcile').reopen, w.now), release: ['f'.repeat(64)]})
  const r = await inst.run()
  assert.match(r.error.message, /not one this recovery held/)
  assert.equal(w.k.core.read().state, 'recovering')
  for (const p of [{op: 'recover', epoch: '02', reason: 'rehearsal', ledger_current: false, auth: 'x'}, {op: 'delete'}, {op: 'status'}])
    assert.equal((await instance(p, 'recover-e2', deps(w)).run()).error?.constructor, RunRefused, JSON.stringify(p))
})

test('WF5. what the Workflow stores holds no token, ID, address or email: counts, positions and hashes only', async () => {
  const {s, restore} = await restoredBoth()
  const {w} = s
  const inst = instance({op: 'recover', epoch: '2', reason: 'rehearsal', ledger_current: false, auth: await ownerSuspend(w, 2)}, 'recover-e2', deps(w))
  assert.equal((await recoverThrough(s, restore, inst)).state, 'complete')
  const outputs = JSON.stringify([...inst.done].filter(([name]) => !['restored', 'confirm-reopen'].includes(name)))
  for (const needle of ['wsp_', 'agt_', 'wal_', 'opr_', '@', '0x', 'tlk_', s.a.workspace, s.b.workspace])
    assert.ok(!outputs.includes(needle), needle)
  assert.doesNotMatch(outputs, /[A-Za-z0-9_-]{40,}\.[A-Za-z0-9_-]{86}/, 'no token')
  // The status operation: what the owner reads before signing.
  const st = await instance({op: 'status'}, 'status-after', deps(w)).run()
  assert.deepEqual(st.output.expect, expectOf(w.k.core.read()))
  assert.equal(st.output.control.state, 'open')
})

test('WF6. a change left in flight is resolved through the Workflow, once', async () => {
  const s = await scenario(), {w} = s
  w.env.CONTROL.batch = async () => { throw new Error('D1 unavailable') }
  w.k.faults.fail.add('abort')
  await w.as(ALICE, 'POST', `/api/v1/agents/item/revoke?id=${s.r.agent.id}`, {})
  delete w.env.CONTROL.batch
  w.k.faults.fail.clear()
  const k = w.k.core.read()
  assert.ok(k.pending, 'a change is in flight')
  const auth = await w.k.owner.token({action: 'resolve', args: {id: k.pending.id, outcome: 'abort'}, expect: expectOf(k)}, w.now)
  const inst = instance({op: 'resolve', no_restore_since: true, auth}, `resolve-${k.pending.id}`, deps(w))
  inst.interruptAfter('resolve')
  const r = await inst.run()
  assert.equal(r.state, 'complete', r.error?.message)
  assert.equal(w.k.core.read().pending, null)
  assert.deepEqual(w.k.core.transitions().map(t => t.kind), ['init', 'resolve'])
})
