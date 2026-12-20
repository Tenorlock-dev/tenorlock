// The recovery checkpoint (a SQLite Durable Object in the tenorlock-checkpoint Worker), tested through the
// real CheckpointCore on node:sqlite. Synthetic data only, no network. Each scenario checks the three things the
// owner named: a deleted workspace (W), a removed grant (G) and a revoked credential (R) stay inaccessible.
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { d1 } from '../scripts/d1.mjs'
import { CheckpointCore, GENESIS } from '../src/checkpoint/core.ts'
import { assess, chainTail, narrowingStatements, PENDING_GRACE_MS } from '../src/app/checkpoint.ts'
import { beginRecovery, reconcileControl, confirmReopen, releaseHold, resolvePending, suspendCheckpoint, RecoveryError } from '../src/app/recovery.ts'
import { hashAll } from '../src/app/control.ts'
import { APP_METHODS, ADMIN_METHODS, ADMIN_ONLY } from '../src/checkpoint/surface.ts'
import { claimsFor, expectOf } from '../src/checkpoint/authz.ts'
import { TEST_SCOPE } from './checkpoint-fake.mjs'
import { parseJsonc } from '../scripts/deploy-lint.mjs'
import { ALICE, BOB, world, setup, newAgent, commitmentsPath, full, backupTo } from './app-world.mjs'

const tmp = () => mkdtempSync(join(tmpdir(), 'tlk-d33-'))
const H = c => c.repeat(64)
const core = () => { const db = new DatabaseSync(':memory:'); return new CheckpointCore((q, ...p) => /^\s*SELECT/i.test(q) ? db.prepare(q).all(...p) : (db.prepare(q).run(...p), [])) }
// An authorization the core accepts for exactly this call (the signature is checked before the core, in admit).
const SC = TEST_SCOPE
let digestN = 0
const ok = (k, action, args, now) => ({claims: claimsFor(SC, {action, args, expect: expectOf(k.read())}, now), digest: String(++digestN).padStart(64, '0')})
const sus = (k, epoch, reason, now) => k.suspend(epoch, reason, now, ok(k, 'suspend', {epoch, reason}, now), SC)
const reo = (k, epoch, seq, head, reason, now) => k.reopen(epoch, seq, head, reason, now, ok(k, 'reopen', {epoch, seq, head, reason}, now), SC)
const intent = (base_seq, base_head, target_seq, target_head) => ({id: crypto.randomUUID(), base_seq, base_head, target_seq, target_head})
const lastLog = w => JSON.parse(w.logs.at(-1))
const me = async (w, who = ALICE) => (await w.as(who, 'GET', '/api/v1/me')).status
const read = async (w, s, token) => (await w.agent(s, token, commitmentsPath((await w.as(ALICE, 'GET', '/api/v1/wallets')).body.wallets?.[0]?.id ?? 'wal_' + '0'.repeat(32)))).status

// A world with the three subjects: Bob's workspace deleted (W), an agent whose wallet grant was removed (G), and
// a revoked agent (R), plus an unaffected agent (U).
async function scenario() {
  const w = world()
  const a = await setup(w, ALICE, 'svc-a.access')
  const b = await setup(w, BOB, 'svc-b.access')
  const g = await newAgent(w, ALICE, full(a.wallet))
  const r = await newAgent(w, ALICE, full(a.wallet))
  const u = await newAgent(w, ALICE, full(a.wallet))
  return {w, a, b, g, r, u}
}
async function narrowAll(s) {
  const {w, a, b, g, r} = s
  assert.equal((await w.as(BOB, 'POST', '/api/v1/workspace/delete', {workspace_id: b.workspace})).status, 200)
  assert.equal((await w.as(ALICE, 'PUT', `/api/v1/agents/item/grants?id=${g.agent.id}`, {grants: [{kind: 'tool', value: 'get_commitments'}]})).status, 200)
  assert.equal((await w.as(ALICE, 'POST', `/api/v1/agents/item/revoke?id=${r.agent.id}`, {})).status, 200)
  void a
}
const path = s => commitmentsPath(s.a.wallet)
async function neverOpen(s, label) {
  const {w, g, r} = s
  assert.notEqual(await me(w, BOB), 200, `${label}: W`)
  assert.notEqual((await w.agent('svc-a.access', g.token, path(s))).status, 200, `${label}: G`)
  assert.notEqual((await w.agent('svc-a.access', r.token, path(s))).status, 200, `${label}: R`)
}

// ---- The checkpoint itself ----

test('CK1. the core: init once at the start, forward-only commits, one change in flight, monotonic epochs', () => {
  const k = core()
  assert.equal(k.read(), null)
  assert.deepEqual(k.init(1), {epoch: 1, state: 'open', seq: 0, head: GENESIS, pending: null})
  assert.throws(() => k.init(2), /checkpoint_exists/)
  const i1 = intent(0, GENESIS, 2, H('a'))
  assert.throws(() => k.begin({...i1, base_seq: 1}, 1, 3), /checkpoint_base/)
  assert.throws(() => k.begin(i1, 2, 3), /checkpoint_epoch/)
  assert.throws(() => k.begin({...i1, target_seq: 0}, 1, 3), /checkpoint_invalid/)
  k.begin(i1, 1, 3)
  assert.throws(() => k.begin(intent(0, GENESIS, 1, H('b')), 1, 4), /checkpoint_pending/, 'one change in flight')
  assert.throws(() => k.commit(crypto.randomUUID(), 5), /checkpoint_not_pending/)
  assert.deepEqual(k.commit(i1.id, 5), {epoch: 1, state: 'open', seq: 2, head: H('a'), pending: null})
  assert.throws(() => k.commit(i1.id, 6), /checkpoint_not_pending/, 'commits once')
  const i2 = intent(2, H('a'), 3, H('c'))
  k.begin(i2, 1, 7)
  assert.equal(k.abort(i2.id, 8).seq, 2, 'abort leaves the position')
  // Suspension: higher epochs only; repeating it is a no-op; nothing narrows while recovering.
  assert.throws(() => sus(k, 1, 'restore', 9), /checkpoint_epoch/)
  assert.equal(sus(k, 2, 'restore', 9).state, 'recovering')
  assert.equal(sus(k, 2, 'restore', 10).epoch, 2)
  assert.throws(() => k.begin(intent(2, H('a'), 3, H('c')), 2, 11), /checkpoint_recovering/)
  assert.throws(() => reo(k, 3, 5, H('d'), 'covered', 12), /checkpoint_not_recovering/)
  assert.throws(() => reo(k, 2, 5, H('d'), 'because', 12), /checkpoint_invalid/, 'reasons are codes, never free text')
  assert.deepEqual(reo(k, 2, 5, H('d'), 'covered', 12), {epoch: 2, state: 'open', seq: 5, head: H('d'), pending: null})
  assert.deepEqual(reo(k, 2, 5, H('d'), 'covered', 13).seq, 5, 'repeating a completed reopen is a no-op')
  assert.throws(() => reo(k, 2, 6, H('e'), 'covered', 13), /checkpoint_not_recovering/, 'but it cannot move an open checkpoint')
  assert.deepEqual(k.transitions().map(t => [t.kind, t.epoch, t.reason]), [['init', 1, 'genesis'], ['suspend', 2, 'restore'], ['reopen', 2, 'covered']])
})

test('CK2. the gate decision: every mismatch is refused, a change in flight only within the grace period', () => {
  const open = {epoch: 1, state: 'open', seq: 4, head: H('a'), pending: null}
  const at = (seq, head) => ({seq, head})
  assert.deepEqual(assess(open, at(4, H('a')), 1, 0), {ok: true})
  for (const [k, tail, detail] of [
    [null, at(0, GENESIS), 'checkpoint_missing'],
    [{...open, head: 'x'}, at(4, H('a')), 'checkpoint_invalid'],
    [{...open, state: 'recovering'}, at(4, H('a')), 'checkpoint_recovering'],
    [{...open, epoch: 2}, at(4, H('a')), 'checkpoint_epoch'],
    [open, at(3, H('z')), 'checkpoint_behind'],
    [open, at(5, H('b')), 'checkpoint_ahead'],
    [open, at(4, H('b')), 'checkpoint_divergent']
  ]) assert.deepEqual(assess(k, tail, 1, 0), {ok: false, detail})
  const pending = {...open, pending: {id: 'p', base_seq: 4, base_head: H('a'), target_seq: 6, target_head: H('c'), at: 1000}}
  assert.deepEqual(assess(pending, at(6, H('c')), 1, 1000), {commit: 'p'})
  assert.deepEqual(assess(pending, at(4, H('a')), 1, 1000 + PENDING_GRACE_MS - 1), {ok: true})
  assert.deepEqual(assess(pending, at(4, H('a')), 1, 1000 + PENDING_GRACE_MS), {ok: false, detail: 'checkpoint_pending'})
  assert.deepEqual(assess(pending, at(3, H('z')), 1, 1000), {ok: false, detail: 'checkpoint_behind'})
  assert.deepEqual(assess(pending, at(6, H('x')), 1, 1000), {ok: false, detail: 'checkpoint_divergent'})
})

test('CK3. the checkpoint holds positions and hashes only, never records', async () => {
  const s = await scenario()
  await narrowAll(s)
  const cols = s.w.k.db.prepare("SELECT name FROM pragma_table_info('k')").all().map(c => c.name)
  assert.deepEqual(cols, ['id', 'epoch', 'state', 'seq', 'head', 'p_id', 'p_base_seq', 'p_base_head', 'p_target_seq', 'p_target_head', 'p_at', 'changed_at'])
  const dump = JSON.stringify([s.w.k.db.prepare('SELECT * FROM k').all(), s.w.k.db.prepare('SELECT * FROM transitions').all()])
  for (const secret of [s.a.workspace, s.b.workspace, s.g.agent.id, s.r.agent.id, ALICE.email, ALICE.sub, s.a.wallet, 'svc-a.access'])
    assert.ok(!dump.includes(secret), 'no identifier in the checkpoint')
  const k = s.w.k.core.read()
  assert.deepEqual(await chainTail(s.w.env.CONTROL), {seq: k.seq, head: k.head})
})

// ---- Simultaneous ledger and control rollback ----

test('CK4. both stores restored to one consistent old state: detected, refused, and only clean re-enrolment reopens', async () => {
  const s = await scenario(), {w} = s, dir = tmp()
  const ledgerOld = backupTo(w.env.LEDGER, dir, 'ledger'), controlOld = backupTo(w.env.CONTROL, dir, 'control')
  await narrowAll(s)
  w.env.LEDGER = d1(ledgerOld)
  w.env.CONTROL = d1(controlOld)
  // The stores agree with each other, and with the Worker's epoch: only the checkpoint knows.
  assert.equal(await me(w), 503)
  assert.equal(lastLog(w).detail, 'checkpoint_behind')
  assert.deepEqual((await w.as(ALICE, 'GET', '/api/v1/me')).body, {error: 'auth_unavailable'}, 'the case is logged, not disclosed')
  assert.equal((await w.agent('svc-a.access', s.u.token, path(s))).status, 503, 'unaffected credentials too')
  await neverOpen(s, 'before recovery')
  assert.equal((await w.as(ALICE, 'POST', `/api/v1/agents/item/revoke?id=${s.u.agent.id}`, {})).status, 503, 'no narrowing write builds on the old chain')
  w.env.CONTROL_EPOCH = '2'
  await beginRecovery(w.env.CONTROL, w.env.LEDGER, '2', w.k.access)
  await assert.rejects(reconcileControl(w.env.LEDGER, w.env.CONTROL, {epoch: '2', ledgerCurrent: true, nowMs: w.now, checkpoint: w.k.access}), /cannot be rebuilt/)
  const tailBefore = await chainTail(w.env.CONTROL)
  const report = await reconcileControl(w.env.LEDGER, w.env.CONTROL, {epoch: '2', nowMs: w.now, checkpoint: w.k.access})
  assert.equal(report.checkpoint, 'lost')
  assert.equal(report.mode, 'invalidate')
  // Recovery's own revocations and grant versions extend CONTROL's chain, so a later restore that loses them is
  // detected too; the checkpoint reopens at that extended position.
  const tailAfter = await chainTail(w.env.CONTROL)
  assert.ok(tailAfter.seq >= tailBefore.seq + report.revocations_recorded, `${tailAfter.seq} >= ${tailBefore.seq} + ${report.revocations_recorded}`)
  await confirmReopen(w.env.CONTROL, w.env.LEDGER, '2', 'owner', w.k.access)
  assert.deepEqual(w.k.core.transitions().at(-1).reason, 'reenrolled')
  assert.deepEqual({seq: w.k.core.read().seq, head: w.k.core.read().head}, tailAfter)
  await neverOpen(s, 'after reopening')
  assert.equal(await me(w), 503, 'every workspace is held until the owner confirms it should exist')
  assert.equal(await releaseHold(w.env.CONTROL, s.a.workspace), true)
  assert.equal(await me(w), 200)
  assert.equal(await me(w, BOB), 503, 'the deleted workspace, revived by the restore, stays held: nobody releases it')
  for (const x of [s.g, s.r, s.u]) assert.equal((await w.agent('svc-a.access', x.token, path(s))).status, 401, 'every old agent token is re-issued')
})

test('CK5. both stores restored and then advanced to the checkpoint\'s count: the chain diverges and is refused', async () => {
  const s = await scenario(), {w} = s, dir = tmp()
  const ledgerOld = backupTo(w.env.LEDGER, dir, 'ledger'), controlOld = backupTo(w.env.CONTROL, dir, 'control')
  assert.equal((await w.as(ALICE, 'POST', `/api/v1/agents/item/revoke?id=${s.r.agent.id}`, {})).status, 200)
  const k = w.k.core.read()
  w.env.LEDGER = d1(ledgerOld)
  w.env.CONTROL = d1(controlOld)
  // Someone writes CONTROL's chain directly to the same count (another change, same length): never accepted.
  const tail = await chainTail(w.env.CONTROL)
  const {statements, target} = await narrowingStatements(w.env.CONTROL, tail, {deletions: await hashAll([{kind: 'agent_token', subject: s.u.agent.id}]), grants: []}, '2026-12-18T13:00:00Z')
  await w.env.CONTROL.batch(statements)
  assert.equal(target.seq, k.seq)
  assert.notEqual(target.head, k.head)
  assert.equal((await w.agent('svc-a.access', s.r.token, path(s))).status, 503)
  assert.equal(lastLog(w).detail, 'checkpoint_divergent')
  assert.equal(await me(w), 503)
})

test('CK6. a single store restored: CONTROL alone reconciles from the ledger; the ledger alone needs no recovery', async () => {
  const s = await scenario(), {w} = s, dir = tmp()
  const controlOld = backupTo(w.env.CONTROL, dir, 'control')
  await narrowAll(s)
  const ledgerNow = backupTo(w.env.LEDGER, dir, 'ledger-now')
  w.env.CONTROL = d1(controlOld)
  assert.equal(await me(w), 503)
  await neverOpen(s, 'control restored')
  w.env.CONTROL_EPOCH = '2'
  await beginRecovery(w.env.CONTROL, w.env.LEDGER, '2', w.k.access)
  const report = await reconcileControl(w.env.LEDGER, w.env.CONTROL, {epoch: '2', ledgerCurrent: true, nowMs: w.now, checkpoint: w.k.access})
  assert.equal(report.checkpoint, 'covered', 'the ledger recorded the checkpoint\'s position')
  await confirmReopen(w.env.CONTROL, w.env.LEDGER, '2', 'owner', w.k.access)
  assert.equal(await me(w), 200)
  assert.equal((await w.agent('svc-a.access', s.u.token, path(s))).status, 200, 'unaffected credentials keep working')
  await neverOpen(s, 'after a ledger-current recovery')
  // Now the ledger alone goes back (to before the recovery): CONTROL and the checkpoint still hold every change.
  const s2 = await scenario(), dir2 = tmp()
  const ledgerOld = backupTo(s2.w.env.LEDGER, dir2, 'ledger')
  await narrowAll(s2)
  s2.w.env.LEDGER = d1(ledgerOld)
  await neverOpen(s2, 'ledger restored')
  void ledgerNow
})

// ---- Interrupted checkpoint updates ----

test('CK7. a confirmation lost after CONTROL was written: the change is in force, and the next request confirms it', async () => {
  const s = await scenario(), {w} = s
  w.k.faults.fail.add('commit')
  assert.equal((await w.as(ALICE, 'POST', `/api/v1/agents/item/revoke?id=${s.r.agent.id}`, {})).status, 503, 'the writer is told')
  w.k.faults.fail.delete('commit')
  assert.ok(w.k.core.read().pending, 'left in flight')
  assert.equal((await w.agent('svc-a.access', s.r.token, path(s))).status, 401, 'R is refused at once')
  assert.equal((await w.agent('svc-a.access', s.u.token, path(s))).status, 200)
  assert.equal(w.k.core.read().pending, null, 'confirmed by the next request that reached the gate')
  assert.deepEqual(await chainTail(w.env.CONTROL), {seq: w.k.core.read().seq, head: w.k.core.read().head})
  assert.ok(w.env.LEDGER.raw.prepare('SELECT revoked_at FROM agents WHERE id = ?').get(s.r.agent.id).revoked_at, 'the ledger was written too')
  // A confirmation applied whose reply was lost: the writer is told 503, and nothing is out of step.
  w.k.faults.after = 'commit'
  assert.equal((await w.as(ALICE, 'PUT', `/api/v1/agents/item/grants?id=${s.g.agent.id}`, {grants: [{kind: 'tool', value: 'get_commitments'}]})).status, 503)
  assert.equal((await w.agent('svc-a.access', s.g.token, path(s))).status, 403, 'G is in force')
  assert.equal((await w.agent('svc-a.access', s.u.token, path(s))).status, 200)
})

test('CK8. a CONTROL write that failed is withdrawn; a writer that stopped refuses everything after the grace period', async () => {
  const s = await scenario(), {w} = s
  const batch = w.env.CONTROL.batch.bind(w.env.CONTROL)
  w.env.CONTROL.batch = async () => { throw new Error('D1 unavailable') }
  assert.equal((await w.as(ALICE, 'POST', `/api/v1/agents/item/revoke?id=${s.r.agent.id}`, {})).status, 503)
  w.env.CONTROL.batch = batch
  assert.equal(w.k.core.read().pending, null, 'withdrawn: CONTROL was still at the base')
  assert.equal((await w.agent('svc-a.access', s.r.token, path(s))).status, 200, 'nothing was revoked')
  assert.equal((await w.as(ALICE, 'POST', `/api/v1/agents/item/revoke?id=${s.r.agent.id}`, {})).status, 200, 'and it can be repeated')
  // A writer that announced a change and stopped before CONTROL (an isolate lost mid-request).
  const tail = await chainTail(w.env.CONTROL)
  const stale = {id: crypto.randomUUID(), base_seq: tail.seq, base_head: tail.head, target_seq: tail.seq + 1, target_head: H('e')}
  w.k.core.begin(stale, 1, w.now)
  assert.equal((await w.agent('svc-a.access', s.u.token, path(s))).status, 200, 'within the grace period, reads go on')
  w.advance(PENDING_GRACE_MS)
  assert.equal((await w.agent('svc-a.access', s.u.token, path(s))).status, 503)
  assert.equal(lastLog(w).detail, 'checkpoint_pending')
  assert.equal(await me(w), 503)
  assert.equal((await w.as(ALICE, 'POST', `/api/v1/agents/item/revoke?id=${s.g.agent.id}`, {})).status, 503, 'and no other change starts')
  await assert.rejects(resolvePending(w.env.CONTROL, w.k.access, {noRestoreSince: false}), RecoveryError)
  assert.equal(await resolvePending(w.env.CONTROL, w.k.access, {noRestoreSince: true}), 'withdrawn')
  assert.equal((await w.agent('svc-a.access', s.u.token, path(s))).status, 200)
  assert.deepEqual(w.k.core.transitions().at(-1), {kind: 'resolve', epoch: 1, seq: tail.seq, reason: 'abort', at: w.now})
})

test('CK9. a writer that stopped after writing CONTROL: the next request confirms it, even after the grace period', async () => {
  const s = await scenario(), {w} = s
  const tail = await chainTail(w.env.CONTROL)
  const {statements, target} = await narrowingStatements(w.env.CONTROL, tail, {deletions: await hashAll([{kind: 'agent_token', subject: s.r.agent.id}]), grants: []}, '2026-12-18T13:00:00Z')
  w.k.core.begin({id: crypto.randomUUID(), base_seq: tail.seq, base_head: tail.head, target_seq: target.seq, target_head: target.head}, 1, w.now)
  await w.env.CONTROL.batch(statements)
  w.advance(PENDING_GRACE_MS * 2)
  assert.equal((await w.agent('svc-a.access', s.r.token, path(s))).status, 401)
  assert.equal(w.k.core.read().seq, target.seq)
  assert.equal((await w.agent('svc-a.access', s.u.token, path(s))).status, 200)
})

test('CK10. concurrent narrowing changes: the checkpoint never skips or forks, and each change lands', async () => {
  const s = await scenario(), {w} = s
  const extra = await Promise.all(Array.from({length: 4}, () => newAgent(w, ALICE, full(s.a.wallet))))
  const results = await Promise.all([
    ...extra.map(x => w.as(ALICE, 'POST', `/api/v1/agents/item/revoke?id=${x.agent.id}`, {})),
    w.as(ALICE, 'PUT', `/api/v1/agents/item/grants?id=${s.g.agent.id}`, {grants: []}),
    w.as(BOB, 'POST', '/api/v1/workspace/delete', {workspace_id: s.b.workspace})
  ])
  assert.deepEqual(results.map(r => r.status), [200, 200, 200, 200, 200, 200])
  const k = w.k.core.read()
  assert.equal(k.pending, null)
  assert.deepEqual(await chainTail(w.env.CONTROL), {seq: k.seq, head: k.head})
  for (const x of extra) assert.equal((await w.agent('svc-a.access', x.token, path(s))).status, 401)
  assert.equal((await w.agent('svc-a.access', s.u.token, path(s))).status, 200)
})

// ---- Stale application configuration ----

test('CK11. stale configuration: a Worker version whose epoch differs from the checkpoint is refused, even with matching stores', async () => {
  const s = await scenario(), {w} = s, dir = tmp()
  const ledgerOld = backupTo(w.env.LEDGER, dir, 'ledger'), controlOld = backupTo(w.env.CONTROL, dir, 'control')
  await narrowAll(s)
  w.env.CONTROL_EPOCH = '2'
  await beginRecovery(w.env.CONTROL, w.env.LEDGER, '2', w.k.access)
  await reconcileControl(w.env.LEDGER, w.env.CONTROL, {epoch: '2', ledgerCurrent: true, nowMs: w.now, checkpoint: w.k.access})
  await confirmReopen(w.env.CONTROL, w.env.LEDGER, '2', 'owner', w.k.access)
  assert.equal(await me(w), 200)
  // The Worker is rolled back to its epoch-1 version and both stores to their epoch-1 state: all three agree.
  w.env.CONTROL_EPOCH = '1'
  w.env.LEDGER = d1(ledgerOld)
  w.env.CONTROL = d1(controlOld)
  assert.equal(await me(w), 503)
  assert.equal(lastLog(w).detail, 'checkpoint_epoch')
  await neverOpen(s, 'stale configuration')
  // A version deployed with a higher epoch than the checkpoint's (no suspension first) is refused as well.
  const t = await scenario()
  t.w.env.CONTROL_EPOCH = '5'
  t.w.env.CONTROL.raw.prepare("UPDATE control_meta SET value = '5' WHERE key = 'epoch'").run()
  t.w.env.LEDGER.raw.prepare("UPDATE control_sync SET epoch = '5'").run()
  assert.equal(await me(t.w), 503)
  assert.equal(lastLog(t.w).detail, 'checkpoint_epoch')
})

// ---- Checkpoint unavailability ----

test('CK12. checkpoint unavailable, missing or malformed: every private route is refused, and nothing is written', async () => {
  const s = await scenario(), {w} = s
  const counts = () => JSON.stringify([w.env.CONTROL.raw.prepare('SELECT (SELECT count(*) FROM deletion_ledger), (SELECT count(*) FROM narrowing_chain), (SELECT count(*) FROM grant_versions)').get(),
    w.env.LEDGER.raw.prepare('SELECT (SELECT count(*) FROM agents WHERE revoked_at IS NOT NULL), (SELECT count(*) FROM audit_events)').get()])
  const before = counts()
  const all = async () => [await me(w), (await w.agent('svc-a.access', s.u.token, path(s))).status,
    (await w.as(ALICE, 'POST', `/api/v1/agents/item/revoke?id=${s.r.agent.id}`, {})).status,
    (await w.call('POST', '/mcp', {token: await w.serviceJwt('svc-a.access'), bearer: s.u.token, raw: '{}', headers: {'content-type': 'application/json'}})).status]
  w.k.faults.down = true
  assert.deepEqual(await all(), [503, 503, 503, 503], 'unreachable')
  assert.equal(lastLog(w).detail, 'checkpoint_unavailable')
  w.k.faults.down = false
  w.k.faults.fail.add('begin')
  assert.equal((await w.as(ALICE, 'POST', `/api/v1/agents/item/revoke?id=${s.r.agent.id}`, {})).status, 503, 'a narrowing write refused before CONTROL')
  w.k.faults.fail.delete('begin')
  const binding = w.env.CHECKPOINT
  delete w.env.CHECKPOINT
  assert.deepEqual(await all(), [503, 503, 503, 503], 'no binding')
  w.env.CHECKPOINT = {read: binding.read}
  assert.deepEqual(await all(), [503, 503, 503, 503], 'a binding that is not the app gate')
  assert.equal(lastLog(w).detail, 'checkpoint_unavailable')
  w.env.CHECKPOINT = {...binding, read: async () => ({epoch: '1', state: 'open', seq: 0, head: GENESIS, pending: null})}
  assert.equal(await me(w), 503, 'malformed')
  assert.equal(lastLog(w).detail, 'checkpoint_invalid')
  // A checkpoint with no row while CONTROL has history: never recreated by a request.
  w.env.CHECKPOINT = binding
  w.k.db.prepare('DELETE FROM k').run()
  assert.deepEqual(await all(), [503, 503, 503, 503], 'missing')
  assert.equal(w.k.core.read(), null)
  assert.equal(counts(), before, 'no record, chain row, grant version, revocation or audit event was written')
  await neverOpen(s, 'checkpoint missing')
})

test('CK13. first use: a checkpoint is created only with an empty chain at epoch 1', async () => {
  const w = world()
  assert.equal(w.k.core.read(), null)
  await setup(w, ALICE, 'svc-a.access')
  assert.deepEqual(w.k.core.read(), {epoch: 1, state: 'open', seq: 0, head: GENESIS, pending: null})
  const v = world()
  v.env.CONTROL_EPOCH = '2'
  v.env.CONTROL.raw.prepare("UPDATE control_meta SET value = '2' WHERE key = 'epoch'").run()
  v.env.LEDGER.raw.prepare("UPDATE control_sync SET epoch = '2'").run()
  assert.equal(await me(v), 503, 'not at another epoch')
  assert.equal(v.k.core.read(), null)
})

// Unsigned first use must never recreate a lost checkpoint. Storage loss is the Durable Object's tables emptied
// (what a wiped or replaced object looks like); a restart is a new CheckpointCore over the same storage.
const wipeK = w => { for (const t of ['k', 'transitions', 'used_nonces']) w.k.db.prepare(`DELETE FROM ${t}`).run() }
const restart = w => new CheckpointCore((q, ...p) => /^\s*SELECT/i.test(q) ? w.k.db.prepare(q).all(...p) : (w.k.db.prepare(q).run(...p), []))

test('CK13b. a lost checkpoint is never set up again without a signature: storage loss, restart, restored CONTROL', async () => {
  // (a) Storage lost after a narrowing change: 503 checkpoint_missing on every request, before and after a restart.
  const w = world()
  const a = await setup(w, ALICE, 'svc-a.access')
  const x = await newAgent(w, ALICE, full(a.wallet))
  assert.equal((await w.as(ALICE, 'POST', `/api/v1/agents/item/revoke?id=${x.agent.id}`, {})).status, 200)
  wipeK(w)
  for (let i = 0; i < 3; i++) { assert.equal(await me(w), 503); assert.equal(lastLog(w).detail, 'checkpoint_missing') }
  assert.equal(restart(w).read(), null, 'a restarted object over the same storage still has no K')
  assert.equal(await me(w), 503)
  assert.equal(w.k.core.read(), null)
  assert.deepEqual(w.k.core.transitions(), [], 'no init was recorded')
  assert.ok(!w.k.calls.includes('init') || w.k.calls.lastIndexOf('init') < w.k.calls.lastIndexOf('commit'), 'the app never asked to set K up after the loss')

  // (b) K lost and CONTROL's chain back at its start, as after a restore to before the first narrowing change
  // (the chain is emptied directly, so the case does not depend on what setup writes). The deletion log check
  // cannot see it, since the change only narrowed a grant. The ledger's mark of the chain is past the start.
  const v = world()
  const b = await setup(v, ALICE, 'svc-a.access')
  const g = await newAgent(v, ALICE, full(b.wallet))
  assert.equal((await v.as(ALICE, 'PUT', `/api/v1/agents/item/grants?id=${g.agent.id}`, {grants: [{kind: 'tool', value: 'get_commitments'}]})).status, 200)
  assert.ok(v.env.LEDGER.raw.prepare('SELECT chain_seq FROM control_sync').get().chain_seq > 0, 'the ledger recorded the change')
  wipeK(v)
  v.env.CONTROL.raw.prepare('DELETE FROM narrowing_chain').run()
  assert.equal((await chainTail(v.env.CONTROL)).seq, 0, 'CONTROL looks never used')
  assert.equal(await me(v), 503)
  assert.equal(lastLog(v).detail, 'checkpoint_missing')
  assert.equal(v.k.core.read(), null, 'K was not set up again')
  assert.equal((await v.agent('svc-a.access', g.token, commitmentsPath(b.wallet))).status, 503, 'the removed grant is not revived')

  // (c) An empty K with every other sign of first use but a later epoch is refused too (CK13), and only a
  // signed recreate brings K back (row 6 of the rollback matrix, M6).
})

// ---- Repeated and interrupted recovery ----

test('CK14. recovery repeated, and interrupted at every step: refused throughout, and each step can be run again', async () => {
  const s = await scenario(), {w} = s
  await narrowAll(s)
  const steps = {
    suspend: () => suspendCheckpoint(w.k.access, '2', 'incident'),
    begin: () => beginRecovery(w.env.CONTROL, w.env.LEDGER, '2', w.k.access),
    reconcile: () => reconcileControl(w.env.LEDGER, w.env.CONTROL, {epoch: '2', ledgerCurrent: true, nowMs: w.now, checkpoint: w.k.access})
  }
  for (const name of ['suspend', 'begin', 'reconcile']) {
    await steps[name]()
    for (const epoch of ['1', '2']) {
      w.env.CONTROL_EPOCH = epoch
      assert.equal(await me(w), 503, `after ${name}, epoch ${epoch}`)
      assert.equal((await w.agent('svc-a.access', s.u.token, path(s))).status, 503)
    }
    await steps[name]()   // repeating a step changes nothing
  }
  await assert.rejects(suspendCheckpoint(w.k.access, '1'), RecoveryError, 'never lowered')
  // The confirmation stops after the checkpoint reopened but before CONTROL did.
  w.env.CONTROL_EPOCH = '2'
  const batch = w.env.CONTROL.batch.bind(w.env.CONTROL)
  w.env.CONTROL.batch = async () => { throw new Error('D1 unavailable') }
  await assert.rejects(confirmReopen(w.env.CONTROL, w.env.LEDGER, '2', 'owner', w.k.access))
  w.env.CONTROL.batch = batch
  assert.equal(w.k.core.read().state, 'open')
  assert.equal(await me(w), 503, 'CONTROL still recovering')
  await confirmReopen(w.env.CONTROL, w.env.LEDGER, '2', 'owner', w.k.access)
  assert.equal(await me(w), 200)
  await neverOpen(s, 'after the first recovery')
  // A second recovery right after, to epoch 3, with the checkpoint lost meanwhile: recreated, and treated as lost.
  w.k.db.prepare('DELETE FROM k').run()
  assert.equal(await me(w), 503)
  w.env.CONTROL_EPOCH = '3'
  await beginRecovery(w.env.CONTROL, w.env.LEDGER, '3', w.k.access)
  assert.deepEqual(w.k.core.transitions().at(-1), {kind: 'recreate', epoch: 3, seq: 0, reason: 'missing', at: w.now})
  await assert.rejects(reconcileControl(w.env.LEDGER, w.env.CONTROL, {epoch: '3', ledgerCurrent: true, nowMs: w.now, checkpoint: w.k.access}), /cannot be rebuilt/)
  assert.equal((await reconcileControl(w.env.LEDGER, w.env.CONTROL, {epoch: '3', nowMs: w.now, checkpoint: w.k.access})).checkpoint, 'lost')
  assert.equal((await reconcileControl(w.env.LEDGER, w.env.CONTROL, {epoch: '3', nowMs: w.now, checkpoint: w.k.access})).checkpoint, 'lost', 'stays lost')
  await confirmReopen(w.env.CONTROL, w.env.LEDGER, '3', 'owner', w.k.access)
  await releaseHold(w.env.CONTROL, s.a.workspace)
  assert.equal(await me(w), 200)
  await neverOpen(s, 'after the second recovery')
  assert.equal((await w.agent('svc-a.access', s.u.token, path(s))).status, 401, 're-enrolment: old agent tokens are re-issued')
  assert.deepEqual(w.k.core.transitions().map(t => t.kind), ['init', 'suspend', 'reopen', 'recreate', 'reopen'])
})

test('CK15. a lost epoch cannot be reopened by skipping re-enrolment', async () => {
  const s = await scenario(), {w} = s, dir = tmp()
  const ledgerOld = backupTo(w.env.LEDGER, dir, 'ledger'), controlOld = backupTo(w.env.CONTROL, dir, 'control')
  await narrowAll(s)
  w.env.LEDGER = d1(ledgerOld)
  w.env.CONTROL = d1(controlOld)
  w.env.CONTROL_EPOCH = '2'
  await beginRecovery(w.env.CONTROL, w.env.LEDGER, '2', w.k.access)
  // Even with recovery_runs edited to claim a ledger-current run, the epoch stays lost.
  w.env.CONTROL.raw.prepare("INSERT INTO recovery_runs (epoch, lost, mode) VALUES ('2', 0, 'ledger_current')").run()
  w.env.CONTROL.raw.prepare("INSERT INTO control_meta (key, value) VALUES ('reconciled_epoch', '2') ON CONFLICT (key) DO UPDATE SET value = '2'").run()
  await assert.rejects(reconcileControl(w.env.LEDGER, w.env.CONTROL, {epoch: '2', ledgerCurrent: true, nowMs: w.now, checkpoint: w.k.access}), /cannot be rebuilt/)
  // A complete re-enrolment run, then the recorded mode is edited afterwards: the reopen still refuses.
  await reconcileControl(w.env.LEDGER, w.env.CONTROL, {epoch: '2', nowMs: w.now, checkpoint: w.k.access})
  w.env.CONTROL.raw.prepare("UPDATE recovery_runs SET mode = 'ledger_current'").run()
  await assert.rejects(confirmReopen(w.env.CONTROL, w.env.LEDGER, '2', 'owner', w.k.access), /changes were lost/)
  assert.equal(w.k.core.read().state, 'recovering')
  await neverOpen(s, 'refused reopen')
})

// ---- Recovery-only privileges at the checkpoint boundary ----

// The public methods each class in src/checkpoint/worker.ts defines, read from the source (workerd classes cannot
// be imported under Node). Comments are removed first.
function methodsOf(className) {
  const src = readFileSync(new URL('../src/checkpoint/worker.ts', import.meta.url), 'utf8').replace(/\/\/.*$/gm, '')
  const start = src.indexOf(`export class ${className} `)
  assert.ok(start >= 0, `${className} exists`)
  const body = src.slice(src.indexOf('{', start) + 1, src.indexOf('\n}', start))
  return [...body.matchAll(/^  (?:async )?([A-Za-z_]\w*)\(/gm)].map(m => m[1]).filter(m => m !== 'constructor').sort()
}

test('CK16. the app cannot reach administrative checkpoint methods; recovery refuses the app binding', async () => {
  // The two entrypoints define exactly their lists, plus a fetch that answers 404.
  assert.deepEqual(methodsOf('AppGate'), [...APP_METHODS, 'fetch'].sort())
  assert.deepEqual(methodsOf('RecoveryAdmin'), [...ADMIN_METHODS, 'fetch'].sort())
  assert.deepEqual([...ADMIN_ONLY].sort(), ['recreate', 'reopen', 'resolve', 'suspend', 'transitions'])
  for (const m of ADMIN_ONLY) assert.ok(!APP_METHODS.includes(m), m)
  // The app binds AppGate by service binding, and holds no Durable Object binding that could reach the class.
  const app = parseJsonc(readFileSync(new URL('../wrangler.app.jsonc', import.meta.url), 'utf8'))
  assert.deepEqual(app.services, [{binding: 'CHECKPOINT', service: 'tenorlock-checkpoint', entrypoint: 'AppGate'}])
  assert.equal(app.durable_objects, undefined)
  // No module of the request path names the administrative entrypoint (recovery.ts holds the steps the recovery
  // Worker runs, and only it may).
  for (const f of readdirSync(new URL('../src/app/', import.meta.url)).filter(f => f !== 'recovery.ts'))
    assert.doesNotMatch(readFileSync(new URL(`../src/app/${f}`, import.meta.url), 'utf8'), /RecoveryAdmin/, f)

  const s = await scenario()
  const {w} = s
  await narrowAll(s)
  // The app's binding has no administrative method at all.
  for (const m of ADMIN_ONLY) assert.equal(typeof w.env.CHECKPOINT[m], 'undefined', m)
  // Every recovery step refuses it before doing anything, and K is unchanged, even with the owner's authorizer.
  const appAccess = {admin: w.env.CHECKPOINT, authorize: w.k.authorize}
  const before = structuredClone(w.k.core.read())
  const transitions = w.k.core.transitions().length
  for (const [name, step] of [
    ['suspend', () => suspendCheckpoint(appAccess, '2', 'incident')],
    ['begin', () => beginRecovery(w.env.CONTROL, w.env.LEDGER, '2', appAccess)],
    ['reconcile', () => reconcileControl(w.env.LEDGER, w.env.CONTROL, {epoch: '2', nowMs: w.now, checkpoint: appAccess})],
    ['reopen', () => confirmReopen(w.env.CONTROL, w.env.LEDGER, '1', 'owner', appAccess)],
    ['resolve', () => resolvePending(w.env.CONTROL, appAccess, {noRestoreSince: true})]
  ]) await assert.rejects(step(), /not the recovery entrypoint/, name)
  assert.deepEqual(w.k.core.read(), before)
  assert.equal(w.k.core.transitions().length, transitions)

  // Once suspended through the admin entrypoint, nothing the app can do reopens K: requests and narrowing writes
  // are refused, and K stays recovering.
  await suspendCheckpoint(w.k.access, '2', 'incident')
  assert.equal(await me(w), 503)
  assert.equal((await w.as(ALICE, 'POST', `/api/v1/agents/item/revoke?id=${s.u.agent.id}`, {})).status, 503)
  assert.equal(w.k.core.read().state, 'recovering')
  await neverOpen(s, 'suspended')
  // The calls the app made were to its own methods only.
  const appCalls = new Set(w.k.calls.slice(w.k.calls.lastIndexOf('suspend') + 1))
  for (const m of appCalls) assert.ok(APP_METHODS.includes(m), m)
})
