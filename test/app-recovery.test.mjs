// D18 amendments to P4: control-database recovery (A), explicit re-invitation (B), hash records and
// retention (C), and the concurrent deletion and authorization tests. Synthetic data only, no network.
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { d1 } from '../scripts/d1.mjs'
import { WORKSPACE_TABLES, reapplyDeletions } from '../src/app/store.ts'
import { beginRecovery, reconcileControl, confirmReopen, releaseHold, reinviteOperator, pruneControl, listOperatorBlocks, RETENTION_DAYS, RecoveryError } from '../src/app/recovery.ts'
import { ALICE, BOB, world, setup, newAgent, commitmentsPath, full, jittered, backupTo } from './app-world.mjs'

const tmp = () => mkdtempSync(join(tmpdir(), 'tlk-d18-'))
const DAY = 86_400_000
const bindService = (w, workspace, operator, name) =>
  w.env.LEDGER.raw.prepare('INSERT INTO operator_service_tokens (workspace_id, operator_id, access_service_identity, created_at) VALUES (?, ?, ?, ?)')
    .run(workspace, operator, name, '2026-12-18T12:00:00Z')
async function statuses(w, a, token, service = 'svc-a.access') {
  return [(await w.as(ALICE, 'GET', '/api/v1/me')).status, (await w.agent(service, token, commitmentsPath(a.wallet))).status]
}

// ---- A. Control-database recovery ------------------------------------------------------------------------

test('A1. both databases rolled back (the review scenario): the procedure suspends, revokes and holds', async () => {
  const w = world(), dir = tmp()
  const a = await setup(w, ALICE, 'svc-a.access')
  const b = await setup(w, BOB, 'svc-b.access')
  const {agent, token} = await newAgent(w, ALICE, full(a.wallet))           // Monday: credential created
  const controlMonday = backupTo(w.env.CONTROL, dir, 'control')
  w.advance(DAY)
  const ledgerTuesday = backupTo(w.env.LEDGER, dir, 'ledger')                // Tuesday: credential compromised
  w.advance(DAY)
  assert.equal((await w.as(ALICE, 'POST', `/api/v1/agents/${agent.id}/revoke`, {})).status, 200)   // Wednesday
  assert.deepEqual(await statuses(w, a, token), [200, 401])
  w.advance(DAY)
  // Thursday and Friday: control restored to Monday, ledger to Tuesday.
  w.env.CONTROL = d1(controlMonday)
  w.env.LEDGER = d1(ledgerTuesday)
  // Formerly the documented residual (threat model §5): nothing inside the two databases shows this rollback.
  // D33: the checkpoint, outside both, saw the revocation, so CONTROL is behind it and everything is refused.
  assert.deepEqual(await statuses(w, a, token), [503, 503])
  await assert.rejects(reconcileControl(w.env.LEDGER, w.env.CONTROL, {epoch: '2', ledgerCurrent: true, nowMs: w.now, checkpoint: w.env.CHECKPOINT}),
    RecoveryError, 'reconciliation needs beginRecovery first')
  // Step 1: deploy with a new epoch. Everything private is refused at once, operators and agents alike.
  w.env.CONTROL_EPOCH = '2'
  assert.deepEqual(await statuses(w, a, token), [503, 503])
  assert.equal((await w.as(BOB, 'GET', '/api/v1/me')).status, 503)
  // Steps 3 to 6.
  await beginRecovery(w.env.CONTROL, w.env.LEDGER, '2', w.env.CHECKPOINT)
  await assert.rejects(confirmReopen(w.env.CONTROL, w.env.LEDGER, '2', 'owner', w.env.CHECKPOINT), RecoveryError, 'cannot reopen before reconciling')
  const report = await reconcileControl(w.env.LEDGER, w.env.CONTROL, {epoch: '2', nowMs: w.now, checkpoint: w.env.CHECKPOINT})
  assert.equal(report.mode, 'invalidate')
  assert.equal(report.agents_revoked, 1)
  assert.equal(report.service_identities_revoked, 2)
  assert.deepEqual([...report.workspaces_held].sort(), [a.workspace, b.workspace].sort())
  // Still closed until confirmed. The compromised token is already revoked in the ledger, so it gets 401
  // from the credential check, which runs before the suspension check; either way it is refused.
  assert.deepEqual(await statuses(w, a, token), [503, 401], 'still closed until confirmed')
  await assert.rejects(confirmReopen(w.env.CONTROL, w.env.LEDGER, '2', ' ', w.env.CHECKPOINT), RecoveryError, 'needs a name')
  await confirmReopen(w.env.CONTROL, w.env.LEDGER, '2', 'owner', w.env.CHECKPOINT)
  assert.deepEqual(await statuses(w, a, token), [503, 401], 'workspace held; the compromised token is revoked')
  assert.equal(await releaseHold(w.env.CONTROL, a.workspace), true)
  assert.deepEqual(await statuses(w, a, token), [200, 401])
  assert.equal((await w.as(BOB, 'GET', '/api/v1/me')).status, 503, 'Bob stays held until released separately')
  // The old service identity is revoked too. A newly provisioned one with a new agent works.
  const fresh = await newAgent(w, ALICE, full(a.wallet))
  assert.equal((await w.agent('svc-a.access', fresh.token, commitmentsPath(a.wallet))).status, 401)
  bindService(w, a.workspace, a.operator, 'svc-a2.access')
  assert.equal((await w.agent('svc-a2.access', fresh.token, commitmentsPath(a.wallet))).status, 200)
  // The compromised token itself is revoked, not just refused through its old service identity.
  assert.equal((await w.agent('svc-a2.access', token, commitmentsPath(a.wallet))).status, 401)
  assert.ok(w.env.LEDGER.raw.prepare('SELECT revoked_at FROM agents WHERE id = ?').get(agent.id).revoked_at)
})

test('A2. an unplanned rollback of the control database alone is detected and suspends access', async () => {
  const w = world(), dir = tmp()
  const a = await setup(w, ALICE, 'svc-a.access')
  const keep = await newAgent(w, ALICE, full(a.wallet))
  const {agent, token} = await newAgent(w, ALICE, full(a.wallet))
  const before = backupTo(w.env.CONTROL, dir, 'control')
  await w.as(ALICE, 'POST', `/api/v1/agents/${agent.id}/revoke`, {})
  w.env.CONTROL = d1(before)                                                 // no epoch bump: a mistake
  // The ledger saw a later control log position: everything is suspended. (The revoked token itself gets 401,
  // because the ledger still records its revocation; an unaffected credential gets 503.)
  assert.deepEqual(await statuses(w, a, token), [503, 401])
  assert.equal((await w.agent('svc-a.access', keep.token, commitmentsPath(a.wallet))).status, 503)
  // The ledger was not restored, so it still knows the revocation: reconcile in ledger_current mode.
  w.env.CONTROL_EPOCH = '2'
  await beginRecovery(w.env.CONTROL, w.env.LEDGER, '2', w.env.CHECKPOINT)
  const report = await reconcileControl(w.env.LEDGER, w.env.CONTROL, {epoch: '2', ledgerCurrent: true, nowMs: w.now, checkpoint: w.env.CHECKPOINT})
  assert.deepEqual([report.mode, report.revocations_recorded, report.agents_revoked, report.workspaces_held], ['ledger_current', 1, 0, []])
  await confirmReopen(w.env.CONTROL, w.env.LEDGER, '2', 'owner', w.env.CHECKPOINT)
  assert.deepEqual(await statuses(w, a, token), [200, 401])
  assert.equal((await w.agent('svc-a.access', keep.token, commitmentsPath(a.wallet))).status, 200, 'unaffected credentials keep working')
  // Even if the ledger row is later un-revoked by mistake, the control record stays.
  w.env.LEDGER.raw.prepare('UPDATE agents SET revoked_at = NULL').run()
  assert.equal((await w.agent('svc-a.access', token, commitmentsPath(a.wallet))).status, 401)
})

test('A3. a ledger rolled back past a completed recovery is refused until recovered again', async () => {
  const w = world(), dir = tmp()
  const a = await setup(w, ALICE, 'svc-a.access')
  const {token} = await newAgent(w, ALICE, full(a.wallet))
  const oldLedger = backupTo(w.env.LEDGER, dir, 'ledger')
  w.env.CONTROL_EPOCH = '2'
  await beginRecovery(w.env.CONTROL, w.env.LEDGER, '2', w.env.CHECKPOINT)
  await reconcileControl(w.env.LEDGER, w.env.CONTROL, {epoch: '2', ledgerCurrent: true, nowMs: w.now, checkpoint: w.env.CHECKPOINT})
  await confirmReopen(w.env.CONTROL, w.env.LEDGER, '2', 'owner', w.env.CHECKPOINT)
  assert.deepEqual(await statuses(w, a, token), [200, 200])
  w.env.LEDGER = d1(oldLedger)                                               // still carries epoch 1
  assert.deepEqual(await statuses(w, a, token), [503, 503])
})

test('A4. recovery steps refuse to run out of order or backwards', async () => {
  const w = world()
  await setup(w, ALICE, 'svc-a.access')
  await assert.rejects(reconcileControl(w.env.LEDGER, w.env.CONTROL, {epoch: '2', nowMs: w.now, checkpoint: w.env.CHECKPOINT}), RecoveryError, 'begin first')
  await assert.rejects(beginRecovery(w.env.CONTROL, w.env.LEDGER, '1', w.env.CHECKPOINT), RecoveryError, 'epoch must rise')
  await assert.rejects(beginRecovery(w.env.CONTROL, w.env.LEDGER, '02', w.env.CHECKPOINT), RecoveryError, 'canonical number')
  await beginRecovery(w.env.CONTROL, w.env.LEDGER, '3', w.env.CHECKPOINT)
  assert.equal((await w.as(ALICE, 'GET', '/api/v1/me')).status, 503, 'recovering state closes access even before the deploy')
  await reconcileControl(w.env.LEDGER, w.env.CONTROL, {epoch: '3', ledgerCurrent: true, nowMs: w.now, checkpoint: w.env.CHECKPOINT})
  await assert.rejects(confirmReopen(w.env.CONTROL, w.env.LEDGER, '4', 'owner', w.env.CHECKPOINT), RecoveryError, 'only the reconciled epoch')
  await confirmReopen(w.env.CONTROL, w.env.LEDGER, '3', 'owner', w.env.CHECKPOINT)
  assert.equal((await w.as(ALICE, 'GET', '/api/v1/me')).status, 503, 'the deployment still says epoch 1')
  w.env.CONTROL_EPOCH = '3'
  assert.equal((await w.as(ALICE, 'GET', '/api/v1/me')).status, 200)
  delete w.env.CONTROL_EPOCH
  assert.equal((await w.as(ALICE, 'GET', '/api/v1/me')).status, 503, 'no epoch configured: closed')
})

test('A6. a control database rolled back past a recovery is refused even when no record was lost', async () => {
  const w = world(), dir = tmp()
  const a = await setup(w, ALICE, 'svc-a.access')
  const {token} = await newAgent(w, ALICE, full(a.wallet))
  const beforeRecovery = backupTo(w.env.CONTROL, dir, 'control')            // epoch 1, nothing recorded yet
  w.env.CONTROL_EPOCH = '2'
  await beginRecovery(w.env.CONTROL, w.env.LEDGER, '2', w.env.CHECKPOINT)
  await reconcileControl(w.env.LEDGER, w.env.CONTROL, {epoch: '2', ledgerCurrent: true, nowMs: w.now, checkpoint: w.env.CHECKPOINT})
  await confirmReopen(w.env.CONTROL, w.env.LEDGER, '2', 'owner', w.env.CHECKPOINT)
  assert.deepEqual(await statuses(w, a, token), [200, 200])
  w.env.CONTROL = d1(beforeRecovery)                                         // open, epoch 1, same log position
  assert.deepEqual(await statuses(w, a, token), [503, 503])
})

test('A5. a control rollback that lost nothing does not trip the check; one that lost a grant change refuses that agent', async () => {
  const w = world(), dir = tmp()
  const a = await setup(w, ALICE, 'svc-a.access')
  const {agent} = await newAgent(w, ALICE, null)
  await w.as(ALICE, 'POST', `/api/v1/agents/${agent.id}/revoke`, {})
  const {token} = await newAgent(w, ALICE, full(a.wallet))
  const snapshot = backupTo(w.env.CONTROL, dir, 'control')
  const later = await newAgent(w, ALICE, null)                                  // no control write
  w.env.CONTROL = d1(snapshot)
  assert.deepEqual(await statuses(w, a, token), [200, 200])
  // A grant change made after the snapshot is lost with the rollback: that agent alone is refused...
  await w.as(ALICE, 'PUT', `/api/v1/agents/${later.agent.id}/grants`, {grants: full(a.wallet)})
  const before = backupTo(w.env.CONTROL, dir, 'control')
  await w.as(ALICE, 'PUT', `/api/v1/agents/${later.agent.id}/grants`, {grants: [{kind: 'tool', value: 'get_commitments'}]})
  w.env.CONTROL = d1(before)
  // D33: the checkpoint confirmed that grant change, so CONTROL is behind it: every request is suspended, and a
  // grant save cannot start either (it would build on the stale chain).
  assert.equal((await w.agent('svc-a.access', later.token, commitmentsPath(a.wallet))).status, 503)
  assert.equal((await w.agent('svc-a.access', token, commitmentsPath(a.wallet))).status, 503)
  assert.equal((await w.as(ALICE, 'PUT', `/api/v1/agents/${later.agent.id}/grants`, {grants: full(a.wallet)})).status, 503)
  // The ledger was not restored and holds the change, so a ledger-current recovery reopens with the latest grants.
  w.env.CONTROL_EPOCH = '2'
  await beginRecovery(w.env.CONTROL, w.env.LEDGER, '2', w.env.CHECKPOINT)
  assert.equal((await reconcileControl(w.env.LEDGER, w.env.CONTROL, {epoch: '2', ledgerCurrent: true, nowMs: w.now, checkpoint: w.env.CHECKPOINT})).checkpoint, 'covered')
  await confirmReopen(w.env.CONTROL, w.env.LEDGER, '2', 'owner', w.env.CHECKPOINT)
  assert.equal((await w.agent('svc-a.access', later.token, commitmentsPath(a.wallet))).status, 403, 'tools only, no wallet: the latest grants')
  assert.equal((await w.agent('svc-a.access', token, commitmentsPath(a.wallet))).status, 200)
})

test('A7. review finding 1: recovery after a control restore that lost a deletion reopens instead of locking everyone out', async () => {
  const w = world(), dir = tmp()
  const a = await setup(w, ALICE, 'svc-a.access')
  const b = await setup(w, BOB, 'svc-b.access')
  const old = backupTo(w.env.CONTROL, dir, 'control')
  await w.as(BOB, 'POST', '/api/v1/workspace/delete', {workspace_id: b.workspace})
  w.env.CONTROL = d1(old)
  w.env.CONTROL_EPOCH = '2'
  await beginRecovery(w.env.CONTROL, w.env.LEDGER, '2', w.env.CHECKPOINT)
  const report = await reconcileControl(w.env.LEDGER, w.env.CONTROL, {epoch: '2', ledgerCurrent: true, nowMs: w.now, checkpoint: w.env.CHECKPOINT})
  assert.equal(report.records_rederived, 3, 'workspace, operator and service identity re-derived from the ledger mirror')
  await confirmReopen(w.env.CONTROL, w.env.LEDGER, '2', 'owner', w.env.CHECKPOINT)
  assert.equal((await w.as(ALICE, 'GET', '/api/v1/me')).status, 200)
  // Review finding 2: Bob, still invited, stays blocked without a re-invitation.
  assert.equal((await w.as(BOB, 'GET', '/api/v1/me')).status, 401)
  assert.equal(w.env.LEDGER.raw.prepare('SELECT count(*) n FROM operators').get().n, 1)
})

test('A8. review finding 2: an invalidate-mode recovery keeps a deleted operator blocked', async () => {
  const w = world(), dir = tmp()
  const a = await setup(w, ALICE, 'svc-a.access')
  const b = await setup(w, BOB, 'svc-b.access')
  for (let i = 0; i < 3; i++) await newAgent(w, ALICE, full(a.wallet))
  const old = backupTo(w.env.CONTROL, dir, 'control')
  await w.as(BOB, 'POST', '/api/v1/workspace/delete', {workspace_id: b.workspace})
  w.env.CONTROL = d1(old)
  w.env.CONTROL_EPOCH = '2'
  await beginRecovery(w.env.CONTROL, w.env.LEDGER, '2', w.env.CHECKPOINT)
  await reconcileControl(w.env.LEDGER, w.env.CONTROL, {epoch: '2', nowMs: w.now, checkpoint: w.env.CHECKPOINT})
  await confirmReopen(w.env.CONTROL, w.env.LEDGER, '2', 'owner', w.env.CHECKPOINT)
  await releaseHold(w.env.CONTROL, a.workspace)
  assert.equal((await w.as(ALICE, 'GET', '/api/v1/me')).status, 200)
  assert.equal((await w.as(BOB, 'GET', '/api/v1/me')).status, 401)
})

test('A9. review finding 3: a ledger restore cannot bring back a removed grant', async () => {
  const w = world(), dir = tmp()
  const a = await setup(w, ALICE, 'svc-a.access')
  const {agent, token} = await newAgent(w, ALICE, full(a.wallet))
  const old = backupTo(w.env.LEDGER, dir, 'ledger')
  await w.as(ALICE, 'PUT', `/api/v1/agents/${agent.id}/grants`, {grants: [{kind: 'tool', value: 'get_commitments'}]})
  assert.equal((await w.agent('svc-a.access', token, commitmentsPath(a.wallet))).status, 403)
  w.env.LEDGER = d1(old)
  await reapplyDeletions(w.env.LEDGER, w.env.CONTROL, w.now)
  assert.equal((await w.agent('svc-a.access', token, commitmentsPath(a.wallet))).status, 401, 'restored grants are not trusted')
  await w.as(ALICE, 'PUT', `/api/v1/agents/${agent.id}/grants`, {grants: [{kind: 'tool', value: 'get_commitments'}]})
  assert.equal((await w.agent('svc-a.access', token, commitmentsPath(a.wallet))).status, 403, 'saved again: the narrow grant applies')
})

test('A10. review finding 4: a deletion that stopped part-way is finished by reconciliation', async () => {
  const w = world()
  const a = await setup(w, ALICE, 'svc-a.access')
  const {token} = await newAgent(w, ALICE, full(a.wallet))
  w.env.LEDGER.raw.prepare("UPDATE workspaces SET status = 'deleting' WHERE id = ?").run(a.workspace)   // crashed before the purge
  w.env.CONTROL_EPOCH = '2'
  await beginRecovery(w.env.CONTROL, w.env.LEDGER, '2', w.env.CHECKPOINT)
  const report = await reconcileControl(w.env.LEDGER, w.env.CONTROL, {epoch: '2', ledgerCurrent: true, nowMs: w.now, checkpoint: w.env.CHECKPOINT})
  assert.equal(report.unfinished_deletions, 1)
  await confirmReopen(w.env.CONTROL, w.env.LEDGER, '2', 'owner', w.env.CHECKPOINT)
  for (const t of WORKSPACE_TABLES) assert.equal(w.env.LEDGER.raw.prepare(`SELECT count(*) n FROM ${t} WHERE workspace_id = ?`).get(a.workspace).n, 0, t)
  assert.equal((await w.as(ALICE, 'GET', '/api/v1/me')).status, 401)
  assert.equal((await w.agent('svc-a.access', token, commitmentsPath(a.wallet))).status, 401)
})

test('A11. review finding 7: reconciliation works on an empty ledger (no empty batch)', async () => {
  const w = world()
  w.env.CONTROL_EPOCH = '2'
  await beginRecovery(w.env.CONTROL, w.env.LEDGER, '2', w.env.CHECKPOINT)
  const report = await reconcileControl(w.env.LEDGER, w.env.CONTROL, {epoch: '2', nowMs: w.now, checkpoint: w.env.CHECKPOINT})
  assert.deepEqual([report.workspaces_held, report.agents_revoked], [[], 0])
  await confirmReopen(w.env.CONTROL, w.env.LEDGER, '2', 'owner', w.env.CHECKPOINT)
  assert.equal((await w.as(ALICE, 'GET', '/api/v1/me')).status, 200)
})

test('A12. a recovery reopens even when the control log restarts below the old watermark', async () => {
  // Alice is deleted, re-invited and deleted again: the control log has two operator records, the ledger
  // mirror one. After a control restore the re-derived log is shorter than the ledger's old watermark.
  const w = world(), dir = tmp()
  const old = backupTo(w.env.CONTROL, dir, 'control')
  const b = await setup(w, BOB, 'svc-b.access')
  const first = await setup(w, ALICE, 'svc-a.access')
  await w.as(ALICE, 'POST', '/api/v1/workspace/delete', {workspace_id: first.workspace})
  await reinviteOperator(w.env.CONTROL, ALICE.sub, w.now)
  const second = (await w.as(ALICE, 'GET', '/api/v1/me')).body.workspace.id
  await w.as(ALICE, 'POST', '/api/v1/workspace/delete', {workspace_id: second})
  const watermark = w.env.LEDGER.raw.prepare('SELECT deletion_seq FROM control_sync').get().deletion_seq
  w.env.CONTROL = d1(old)
  w.env.CONTROL_EPOCH = '2'
  await beginRecovery(w.env.CONTROL, w.env.LEDGER, '2', w.env.CHECKPOINT)
  const report = await reconcileControl(w.env.LEDGER, w.env.CONTROL, {epoch: '2', ledgerCurrent: true, nowMs: w.now, checkpoint: w.env.CHECKPOINT})
  assert.ok(report.log_position < watermark, `${report.log_position} < ${watermark}`)
  await confirmReopen(w.env.CONTROL, w.env.LEDGER, '2', 'owner', w.env.CHECKPOINT)
  assert.equal((await w.as(BOB, 'GET', '/api/v1/me')).status, 200)
  assert.equal((await w.as(ALICE, 'GET', '/api/v1/me')).status, 401, 'deleted twice, still blocked')
})

test('confirmReopen refuses when reconciliation stopped before recording its epoch', async () => {
  const w = world()
  await setup(w, ALICE, 'svc-a.access')
  w.env.CONTROL_EPOCH = '2'
  await beginRecovery(w.env.CONTROL, w.env.LEDGER, '2', w.env.CHECKPOINT)
  await reconcileControl(w.env.LEDGER, w.env.CONTROL, {epoch: '2', ledgerCurrent: true, nowMs: w.now, checkpoint: w.env.CHECKPOINT})
  w.env.CONTROL.raw.prepare("DELETE FROM control_meta WHERE key = 'reconciled_epoch'").run()   // crashed before its last write
  await assert.rejects(confirmReopen(w.env.CONTROL, w.env.LEDGER, '2', 'owner', w.env.CHECKPOINT), /reconcile this epoch first/)
  assert.equal((await w.as(ALICE, 'GET', '/api/v1/me')).status, 503)
})

test('confirmReopen refuses when the databases still disagree', async () => {
  const w = world()
  await setup(w, ALICE, 'svc-a.access')
  w.env.CONTROL_EPOCH = '2'
  await beginRecovery(w.env.CONTROL, w.env.LEDGER, '2', w.env.CHECKPOINT)
  await reconcileControl(w.env.LEDGER, w.env.CONTROL, {epoch: '2', ledgerCurrent: true, nowMs: w.now, checkpoint: w.env.CHECKPOINT})
  w.env.LEDGER.raw.prepare('UPDATE control_sync SET deletion_seq = deletion_seq + 5').run()
  await assert.rejects(confirmReopen(w.env.CONTROL, w.env.LEDGER, '2', 'owner', w.env.CHECKPOINT), /disagree/)
})

// ---- B. Explicit re-invitation -----------------------------------------------------------------------------

test('B1. a deleted operator stays blocked while invited; re-invitation gives a new empty workspace only', async () => {
  const w = world()
  const a = await setup(w, ALICE, 'svc-a.access')
  const old = await newAgent(w, ALICE, full(a.wallet))
  await w.as(ALICE, 'POST', '/api/v1/workspace/delete', {workspace_id: a.workspace})
  for (let i = 0; i < 2; i++) assert.deepEqual((await w.as(ALICE, 'GET', '/api/v1/me')).body, {error: 'unauthenticated'})
  assert.equal(w.env.LEDGER.raw.prepare('SELECT count(*) n FROM operators').get().n, 0, 'no workspace was provisioned')
  await assert.rejects(reinviteOperator(w.env.CONTROL, BOB.sub, w.now), RecoveryError, 'Bob is not blocked')
  await reinviteOperator(w.env.CONTROL, ALICE.sub, w.now)
  const me = await w.as(ALICE, 'GET', '/api/v1/me')
  assert.equal(me.status, 200)
  assert.notEqual(me.body.workspace.id, a.workspace)
  assert.deepEqual((await w.as(ALICE, 'GET', '/api/v1/wallets')).body.wallets, [])
  // Old credentials stay revoked: the old service identity cannot be bound to the new workspace either.
  const wallet = (await w.as(ALICE, 'POST', '/api/v1/wallets', {address: '0x' + '11'.repeat(20), label: 'New'})).body.id
  const fresh = await newAgent(w, ALICE, full(wallet))
  bindService(w, me.body.workspace.id, me.body.operator.id, 'svc-a.access')
  assert.equal((await w.agent('svc-a.access', fresh.token, commitmentsPath(wallet))).status, 401)
  assert.equal((await w.agent('svc-a.access', old.token, commitmentsPath(a.wallet))).status, 401)
  w.env.LEDGER.raw.prepare("DELETE FROM operator_service_tokens WHERE access_service_identity = 'svc-a.access'").run()
  bindService(w, me.body.workspace.id, me.body.operator.id, 'svc-a3.access')
  assert.equal((await w.agent('svc-a3.access', fresh.token, commitmentsPath(wallet))).status, 200)
  // Deleting again blocks again; a second re-invitation lifts it again.
  await w.as(ALICE, 'POST', '/api/v1/workspace/delete', {workspace_id: me.body.workspace.id})
  assert.equal((await w.as(ALICE, 'GET', '/api/v1/me')).status, 401)
  await reinviteOperator(w.env.CONTROL, ALICE.sub, w.now)
  assert.equal((await w.as(ALICE, 'GET', '/api/v1/me')).status, 200)
})

test('B2. a ledger restore cannot bring back a deleted operator either', async () => {
  const w = world(), dir = tmp()
  const a = await setup(w, ALICE, 'svc-a.access')
  const before = backupTo(w.env.LEDGER, dir, 'ledger')
  await w.as(ALICE, 'POST', '/api/v1/workspace/delete', {workspace_id: a.workspace})
  w.env.LEDGER = d1(before)
  assert.equal((await w.as(ALICE, 'GET', '/api/v1/me')).status, 401)
})

// ---- C. What the control database holds, and for how long --------------------------------------------------

test('C1. control records hold hashes of IDs only: no email, no raw ID, sub or Client ID', async () => {
  const w = world()
  const a = await setup(w, ALICE, 'svc-a.access')
  const {agent} = await newAgent(w, ALICE, full(a.wallet))
  await w.as(ALICE, 'POST', `/api/v1/agents/${agent.id}/revoke`, {})
  await w.as(ALICE, 'POST', '/api/v1/workspace/delete', {workspace_id: a.workspace})
  await reinviteOperator(w.env.CONTROL, ALICE.sub, w.now)
  const dump = JSON.stringify(['deletion_ledger', 'control_meta', 'holds', 'reinvitations'].map(t => w.env.CONTROL.raw.prepare(`SELECT * FROM ${t}`).all()))
  for (const value of [ALICE.email, 'alice', ALICE.sub, a.workspace, a.operator, agent.id, 'svc-a.access', a.wallet])
    assert.ok(!dump.toLowerCase().includes(value.toLowerCase()), `control database contains ${value}`)
  assert.deepEqual(w.env.CONTROL.raw.prepare('SELECT DISTINCT kind FROM deletion_ledger ORDER BY kind').all().map(r => r.kind),
    ['agent_token', 'operator', 'service_identity', 'workspace'])
})

test('C2. pruning removes records past retention but keeps operator blocks and the log position', async () => {
  const w = world()
  const a = await setup(w, ALICE, 'svc-a.access')
  const b = await setup(w, BOB, 'svc-b.access')
  const {agent} = await newAgent(w, BOB, null)
  await w.as(BOB, 'POST', `/api/v1/agents/${agent.id}/revoke`, {})
  await w.as(ALICE, 'POST', '/api/v1/workspace/delete', {workspace_id: a.workspace})
  const count = () => w.env.CONTROL.raw.prepare('SELECT count(*) n FROM deletion_ledger').get().n
  const before = count()
  assert.deepEqual(await pruneControl(w.env.CONTROL, w.now), {deletions: 0, reinvitations: 0}, 'nothing is old yet')
  w.advance((RETENTION_DAYS + 1) * DAY)
  const pruned = await pruneControl(w.env.CONTROL, w.now)
  assert.ok(pruned.deletions >= 2)
  assert.equal((await listOperatorBlocks(w.env.CONTROL)).length, 1, 'the operator block stays until re-invitation')
  assert.ok(count() < before && count() >= 1, 'the newest record is never pruned')
  assert.equal((await w.as(BOB, 'GET', `/api/v1/obligations/${b.obligation}`)).status, 200, 'the log position did not move backwards')
  assert.equal((await w.as(ALICE, 'GET', '/api/v1/me')).status, 401, 'still blocked')
  // After re-invitation and another retention period, the superseded block and its re-invitation go too.
  await reinviteOperator(w.env.CONTROL, ALICE.sub, w.now)
  w.advance((RETENTION_DAYS + 1) * DAY)
  await newAgent(w, BOB, null).then(x => w.as(BOB, 'POST', `/api/v1/agents/${x.agent.id}/revoke`, {}))   // a newer record
  const again = await pruneControl(w.env.CONTROL, w.now)
  assert.deepEqual(again, {deletions: 2, reinvitations: 1})
  assert.deepEqual(await listOperatorBlocks(w.env.CONTROL), [])
})

// ---- Concurrent deletion and authorization (D18) ----------------------------------------------------------

const SEEDS = [1, 7, 42, 99, 1234, 31337, 65521, 271828]
const ALLOWED = new Set([200, 401, 403, 404, 503])
function jitterWorld(seed) {
  const w = world()
  w.env.LEDGER = jittered(w.env.LEDGER, seed)
  w.env.CONTROL = jittered(w.env.CONTROL, seed * 31 + 7)
  return w
}
const noWorkspaceRows = (w, workspace) => WORKSPACE_TABLES.every(t =>
  w.env.LEDGER.raw.prepare(`SELECT count(*) n FROM ${t} WHERE workspace_id = ?`).get(workspace).n === 0) &&
  w.env.LEDGER.raw.prepare('SELECT count(*) n FROM workspaces WHERE id = ?').get(workspace).n === 0

test('K1. workspace deletion racing agent authentication: later requests are denied, nothing survives', async () => {
  for (const seed of SEEDS) {
    const w = jitterWorld(seed)
    const a = await setup(w, ALICE, 'svc-a.access')
    const {token} = await newAgent(w, ALICE, full(a.wallet))
    const reads = Array.from({length: 12}, () => w.agent('svc-a.access', token, commitmentsPath(a.wallet)))
    const [deleted, ...results] = await Promise.all([w.as(ALICE, 'POST', '/api/v1/workspace/delete', {workspace_id: a.workspace}), ...reads])
    assert.equal(deleted.status, 200, `seed ${seed}`)
    for (const r of results) {
      assert.ok(ALLOWED.has(r.status), `seed ${seed}: ${r.status} ${JSON.stringify(r.body)}`)
      if (r.status === 200) assert.deepEqual(r.body.commitments.map(c => c.id), [a.obligation])
    }
    assert.equal((await w.agent('svc-a.access', token, commitmentsPath(a.wallet))).status, 401, `seed ${seed}`)
    assert.equal((await w.as(ALICE, 'GET', '/api/v1/me')).status, 401, `seed ${seed}`)
    assert.ok(noWorkspaceRows(w, a.workspace), `seed ${seed}: rows survived`)
  }
})

test('K2. revocation racing agent authentication: every request after the revocation is denied', async () => {
  for (const seed of SEEDS) {
    const w = jitterWorld(seed)
    const a = await setup(w, ALICE, 'svc-a.access')
    const {agent, token} = await newAgent(w, ALICE, full(a.wallet))
    const reads = Array.from({length: 12}, () => w.agent('svc-a.access', token, commitmentsPath(a.wallet)))
    const [revoked, ...results] = await Promise.all([w.as(ALICE, 'POST', `/api/v1/agents/${agent.id}/revoke`, {}), ...reads])
    assert.equal(revoked.status, 200)
    for (const r of results) assert.ok(r.status === 200 || r.status === 401, `seed ${seed}: ${r.status}`)
    for (let i = 0; i < 3; i++) assert.equal((await w.agent('svc-a.access', token, commitmentsPath(a.wallet))).status, 401, `seed ${seed}`)
  }
})

test('K3. grant removal racing agent reads: every read after the change is denied', async () => {
  for (const seed of SEEDS) {
    const w = jitterWorld(seed)
    const a = await setup(w, ALICE, 'svc-a.access')
    const {agent, token} = await newAgent(w, ALICE, full(a.wallet))
    const reads = Array.from({length: 12}, () => w.agent('svc-a.access', token, commitmentsPath(a.wallet)))
    const [changed, ...results] = await Promise.all([w.as(ALICE, 'PUT', `/api/v1/agents/${agent.id}/grants`, {grants: []}), ...reads])
    assert.equal(changed.status, 200)
    // A read in flight while the grant version changes may get 401 (refused, the safe direction).
    for (const r of results) assert.ok([200, 401, 403].includes(r.status), `seed ${seed}: ${r.status}`)
    assert.equal((await w.agent('svc-a.access', token, commitmentsPath(a.wallet))).status, 403, `seed ${seed}`)
    // Removing only the wallet grant, with the tool kept, is denied too.
    await w.as(ALICE, 'PUT', `/api/v1/agents/${agent.id}/grants`, {grants: [{kind: 'tool', value: 'get_commitments'}]})
    assert.equal((await w.agent('svc-a.access', token, commitmentsPath(a.wallet))).status, 403)
  }
})

test('K4. operator writes racing workspace deletion never recreate a row', async () => {
  for (const seed of SEEDS) {
    const w = jitterWorld(seed)
    const a = await setup(w, ALICE, 'svc-a.access')
    const {agent} = await newAgent(w, ALICE, null)
    const writes = [
      ...Array.from({length: 4}, (_, i) => w.as(ALICE, 'POST', '/api/v1/wallets', {address: '0x' + String(i + 2).repeat(40), label: `W${i}`})),
      ...Array.from({length: 3}, (_, i) => w.as(ALICE, 'POST', '/api/v1/agents', {name: `Racer ${i}`})),
      w.as(ALICE, 'PUT', `/api/v1/agents/${agent.id}/grants`, {grants: [{kind: 'tool', value: 'get_balances'}]}),
      w.as(ALICE, 'PATCH', `/api/v1/wallets/${a.wallet}`, {label: 'Renamed'}),
      w.as(ALICE, 'PUT', '/api/v1/workspace/reviewed', {})
    ]
    const [deleted, ...results] = await Promise.all([w.as(ALICE, 'POST', '/api/v1/workspace/delete', {workspace_id: a.workspace}), ...writes])
    assert.equal(deleted.status, 200, `seed ${seed}`)
    for (const r of results) assert.ok(ALLOWED.has(r.status) || r.status === 201, `seed ${seed}: ${r.status} ${JSON.stringify(r.body)}`)
    assert.ok(noWorkspaceRows(w, a.workspace), `seed ${seed}: a write recreated a row`)
    assert.equal(w.env.LEDGER.raw.prepare('SELECT count(*) n FROM operators').get().n, 0, `seed ${seed}`)
  }
})

test('K5. sign-in racing deletion never provisions a new workspace for the deleted operator', async () => {
  for (const seed of SEEDS) {
    const w = jitterWorld(seed)
    const a = await setup(w, ALICE, 'svc-a.access')
    const signIns = Array.from({length: 8}, () => w.as(ALICE, 'GET', '/api/v1/me'))
    const [deleted, ...results] = await Promise.all([w.as(ALICE, 'POST', '/api/v1/workspace/delete', {workspace_id: a.workspace}), ...signIns])
    assert.equal(deleted.status, 200)
    for (const r of results) assert.ok(ALLOWED.has(r.status), `seed ${seed}: ${r.status}`)
    assert.equal(w.env.LEDGER.raw.prepare('SELECT count(*) n FROM operators').get().n, 0, `seed ${seed}: an operator was provisioned`)
    assert.equal((await w.as(ALICE, 'GET', '/api/v1/me')).status, 401)
  }
})

test('K6. a grant change whose workspace is deleted right after its write returns 404, never an empty 200', async () => {
  const w = world()
  const a = await setup(w, ALICE, 'svc-a.access')
  const {agent} = await newAgent(w, ALICE, null)
  const real = w.env.LEDGER
  let armed = true
  // The deletion wins in the gap between the grant write and the re-read that builds the response.
  w.env.LEDGER = Object.assign(Object.create(real), {async batch(list) {
    const out = await real.batch(list)
    if (armed && list.length > 2) { armed = false; real.raw.prepare('DELETE FROM agent_grants WHERE agent_id = ?').run(agent.id); real.raw.prepare('DELETE FROM agents WHERE id = ?').run(agent.id) }
    return out
  }})
  const r = await w.as(ALICE, 'PUT', `/api/v1/agents/${agent.id}/grants`, {grants: full(a.wallet)})
  assert.equal(armed, false, 'the gap was hit')
  assert.equal(r.status, 404)
})
