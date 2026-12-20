// Regression tests for the P4 mutation survivors judged to be real gaps (found by a
// mutation testing rerun). Each test names the mutation it kills. All pass on the code as it was:
// they pin existing behaviour, they do not change it.
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { d1 } from '../scripts/d1.mjs'
import { reapplyDeletions } from '../src/app/store.ts'
import { deletionStatements, hashAll } from '../src/app/control.ts'
import { issueScope } from '../src/app/scope.ts'
import { TOOLS } from '../src/app/agent.ts'
import { beginRecovery, reconcileControl, confirmReopen, releaseHold, reinviteOperator, pruneControl, listOperatorBlocks, RETENTION_DAYS } from '../src/app/recovery.ts'
import { ALICE, BOB, world, setup, newAgent, commitmentsPath, full, backupTo } from './app-world.mjs'

const tmp = () => mkdtempSync(join(tmpdir(), 'tlk-prop-'))
const DAY = 86_400_000
const recover = async (w, epoch, ledgerCurrent) => {
  w.env.CONTROL_EPOCH = epoch
  await beginRecovery(w.env.CONTROL, w.env.LEDGER, epoch, w.k.access)
  const report = await reconcileControl(w.env.LEDGER, w.env.CONTROL, {epoch, ledgerCurrent, nowMs: w.now, checkpoint: w.k.access})
  await confirmReopen(w.env.CONTROL, w.env.LEDGER, epoch, 'owner', w.k.access)
  return report
}
const INIT = JSON.stringify({jsonrpc: '2.0', id: 1, method: 'initialize', params: {protocolVersion: '2025-06-18', capabilities: {}, clientInfo: {name: 'x', version: '0'}}})

test('I02: the INVITED_OPERATORS list itself is compared case-insensitively', async () => {
  const w = world()
  w.env.INVITED_OPERATORS = ALICE.email.toUpperCase()
  assert.equal((await w.as(ALICE, 'GET', '/api/v1/me')).status, 200)
})

test('I05: a re-invited operator drops out of listOperatorBlocks at once (before any pruning)', async () => {
  const w = world()
  const a = await setup(w, ALICE, 'svc-a.access')
  await w.as(ALICE, 'POST', '/api/v1/workspace/delete', {workspace_id: a.workspace})
  assert.equal((await listOperatorBlocks(w.env.CONTROL)).length, 1)
  await reinviteOperator(w.env.CONTROL, ALICE.sub, w.now)
  assert.deepEqual(await listOperatorBlocks(w.env.CONTROL), [])
})

test('S06, S08: a workspace marked deleting is refused to its operator and agents even with no control record', async () => {
  const w = world()
  const a = await setup(w, ALICE, 'svc-a.access')
  const {token} = await newAgent(w, ALICE, full(a.wallet))
  w.env.LEDGER.raw.prepare("UPDATE workspaces SET status = 'deleting' WHERE id = ?").run(a.workspace)
  assert.equal(w.env.CONTROL.raw.prepare('SELECT count(*) n FROM deletion_ledger').get().n, 0)
  assert.equal((await w.as(ALICE, 'GET', '/api/v1/me')).status, 401)
  assert.equal((await w.agent('svc-a.access', token, commitmentsPath(a.wallet))).status, 401)
})

test('W07: operator writes are audited and logged as the operator, never as an agent', async () => {
  const w = world()
  const a = await setup(w, ALICE, 'svc-a.access')
  const actors = w.env.LEDGER.raw.prepare('SELECT actor FROM audit_events WHERE workspace_id = ?').all(a.workspace).map(r => r.actor)
  assert.ok(actors.length > 0)
  assert.ok(actors.every(x => x === 'operator:' + a.operator), actors.join())
  assert.ok(w.logs.map(l => JSON.parse(l)).filter(e => e.route?.startsWith('POST /api/v1/wallets')).every(e => e.agent_ref === undefined || e.agent_ref === null))
})

test('R04, R05: /mcp applies the per-address limit before authentication and the per-agent limit after it', async () => {
  const w = world()
  const a = await setup(w, ALICE, 'svc-a.access')
  const {agent, token} = await newAgent(w, ALICE, [...full(a.wallet), {kind: 'tool', value: 'get_balances'}])
  const post = async () => w.call('POST', '/mcp', {raw: INIT, headers: {'content-type': 'application/json', accept: 'application/json, text/event-stream',
    'cf-connecting-ip': '192.0.2.77', 'cf-access-jwt-assertion': await w.serviceJwt('svc-a.access'), authorization: 'Bearer ' + token}})
  w.counts.set('agt:' + agent.id, 1e9)
  const limited = await post()
  assert.deepEqual([limited.status, limited.body, limited.headers.get('retry-after')], [429, {error: 'rate_limited'}, '60'], 'per agent')
  w.counts.delete('agt:' + agent.id)
  w.counts.set('ip:192.0.2.77', 1e9)
  const jwks = w.jwksCalls.n
  const byIp = await post()
  assert.deepEqual([byIp.status, byIp.body], [429, {error: 'rate_limited'}], 'per address')
  assert.equal(w.counts.get('agt:' + agent.id), undefined, 'refused before authentication')
  assert.equal(w.jwksCalls.n, jwks)
})

test('C04: PUT and PATCH operator writes need the app Origin and X-Tenorlock-Request too', async () => {
  const w = world()
  const a = await setup(w, ALICE, 'svc-a.access')
  const {agent} = await newAgent(w, ALICE, null)
  const token = await w.operatorJwt(ALICE)
  for (const [method, path, body] of [['PATCH', `/api/v1/wallets/item?id=${a.wallet}`, {label: 'Changed'}],
    ['PUT', `/api/v1/agents/item/grants?id=${agent.id}`, {grants: full(a.wallet)}], ['PUT', '/api/v1/workspace/reviewed', {}]]) {
    const r = await w.call(method, path, {token, raw: JSON.stringify(body), headers: {'content-type': 'application/json'}})
    assert.deepEqual([r.status, r.body], [403, {error: 'csrf_rejected'}], `${method} ${path}`)
  }
  assert.equal((await w.as(ALICE, 'GET', `/api/v1/wallets/item?id=${a.wallet}`)).body.label, 'Treasury')
})

test('E04: a deployment without CONTROL_EPOCH is 503 before any key fetch, even for a garbage token', async () => {
  const w = world()
  delete w.env.CONTROL_EPOCH
  const jwks = w.jwksCalls.n
  const r = await w.call('GET', '/api/v1/me', {token: 'garbage'})
  assert.deepEqual([r.status, r.body], [503, {error: 'auth_unavailable'}])
  assert.equal(w.jwksCalls.n, jwks)
})

test('E10: a ledger without its control_sync row is 503 auth_unavailable, not a 500', async () => {
  const w = world()
  await setup(w, ALICE, 'svc-a.access')
  w.env.LEDGER.raw.prepare('DELETE FROM control_sync').run()
  const r = await w.as(ALICE, 'GET', '/api/v1/me')
  assert.deepEqual([r.status, r.body], [503, {error: 'auth_unavailable'}])
})

test('M05: a re-invitation the control database still holds survives reconciliation', async () => {
  const w = world()
  const a = await setup(w, ALICE, 'svc-a.access')
  await w.as(ALICE, 'POST', '/api/v1/workspace/delete', {workspace_id: a.workspace})
  await reinviteOperator(w.env.CONTROL, ALICE.sub, w.now)
  await recover(w, '2', true)
  assert.equal((await w.as(ALICE, 'GET', '/api/v1/me')).status, 200)
})

test('M06: reapplyDeletions after a ledger restore gives the ledger mirror every control record back', async () => {
  const w = world(), dir = tmp()
  const a = await setup(w, ALICE, 'svc-a.access')
  await newAgent(w, ALICE, null)
  const ledgerBefore = backupTo(w.env.LEDGER, dir, 'ledger')
  await w.as(ALICE, 'POST', '/api/v1/workspace/delete', {workspace_id: a.workspace})
  w.env.LEDGER = d1(ledgerBefore)
  await reapplyDeletions(w.env.LEDGER, w.env.CONTROL, w.now)
  const rows = (db, table) => db.raw.prepare(`SELECT kind, subject_hash FROM ${table} ORDER BY kind, subject_hash`).all().map(r => `${r.kind}:${r.subject_hash}`)
  assert.deepEqual(rows(w.env.LEDGER, 'deleted_subjects'), rows(w.env.CONTROL, 'deletion_ledger'))
})

test('M17: releaseHold reports false when nothing was held', async () => {
  const w = world()
  const a = await setup(w, ALICE, 'svc-a.access')
  assert.equal(await releaseHold(w.env.CONTROL, a.workspace), false)
})

test('M18: a ledger-current recovery copies grant versions, so an agent whose grant change the control restore lost works again', async () => {
  const w = world(), dir = tmp()
  const a = await setup(w, ALICE, 'svc-a.access')
  const {agent, token} = await newAgent(w, ALICE, full(a.wallet))
  const before = backupTo(w.env.CONTROL, dir, 'control')
  assert.equal((await w.as(ALICE, 'PUT', `/api/v1/agents/item/grants?id=${agent.id}`, {grants: full(a.wallet)})).status, 200)
  w.env.CONTROL = d1(before)
  // The checkpoint sees CONTROL behind it, so everything is suspended (503), not only this agent (401).
  assert.equal((await w.agent('svc-a.access', token, commitmentsPath(a.wallet))).status, 503, 'refused before recovery')
  await recover(w, '2', true)   // the ledger still holds the change (its chain position equals the checkpoint's)
  assert.equal((await w.agent('svc-a.access', token, commitmentsPath(a.wallet))).status, 200)
})

test('G05: a grant save after a ledger restore outnumbers the control version, so a second restore cannot revive a removed grant', async () => {
  const w = world(), dir = tmp()
  const a = await setup(w, ALICE, 'svc-a.access')
  const {agent, token} = await newAgent(w, ALICE, full(a.wallet))                       // version 1, wallet granted
  const v1 = backupTo(w.env.LEDGER, dir, 'ledger')
  await w.as(ALICE, 'PUT', `/api/v1/agents/item/grants?id=${agent.id}`, {grants: full(a.wallet)})  // version 2, wallet granted
  const v2 = backupTo(w.env.LEDGER, dir, 'ledger')
  w.env.LEDGER = d1(v1)                                                                 // ledger restore: refused
  assert.equal((await w.agent('svc-a.access', token, commitmentsPath(a.wallet))).status, 401)
  await w.as(ALICE, 'PUT', `/api/v1/agents/item/grants?id=${agent.id}`, {grants: [{kind: 'tool', value: 'get_commitments'}]})   // wallet removed
  assert.equal((await w.agent('svc-a.access', token, commitmentsPath(a.wallet))).status, 403)
  w.env.LEDGER = d1(v2)                                                                 // a second restore, to the backup with the wallet
  assert.equal((await w.agent('svc-a.access', token, commitmentsPath(a.wallet))).status, 401)
})

test('D04: a deletion whose purge failed is still finished after a control restore that lost its record', async () => {
  const w = world(), dir = tmp()
  const a = await setup(w, ALICE, 'svc-a.access')
  await setup(w, BOB, 'svc-b.access')
  const controlBefore = backupTo(w.env.CONTROL, dir, 'control')
  const batch = w.env.LEDGER.batch.bind(w.env.LEDGER)
  let n = 0   // the deletion's second ledger batch is the purge (the first marks the workspace 'deleting')
  w.env.LEDGER.batch = async statements => { if (n++ === 1) throw new Error('purge interrupted'); return batch(statements) }
  assert.notEqual((await w.as(ALICE, 'POST', '/api/v1/workspace/delete', {workspace_id: a.workspace})).status, 200)
  w.env.CONTROL = d1(controlBefore)
  const report = await recover(w, '2', true)
  assert.equal(report.unfinished_deletions, 1)
  assert.equal((await w.as(ALICE, 'GET', '/api/v1/me')).status, 401)
})

test('D07: reapplyDeletions re-revokes a service identity the control database lists', async () => {
  const w = world()
  await setup(w, ALICE, 'svc-a.access')
  await w.env.CONTROL.batch(deletionStatements(w.env.CONTROL, await hashAll([{kind: 'service_identity', subject: 'svc-a.access'}]), '2026-12-18T12:00:00Z'))
  const result = await reapplyDeletions(w.env.LEDGER, w.env.CONTROL, w.now)
  assert.equal(result.service_identities, 1)
  assert.ok(w.env.LEDGER.raw.prepare("SELECT revoked_at FROM operator_service_tokens WHERE access_service_identity = 'svc-a.access'").get().revoked_at)
})

test('K03: get_balances for a workspace deleted after authentication is 404, never an empty 200', async () => {
  const w = world()
  const a = await setup(w, ALICE, 'svc-a.access')
  const {agent} = await newAgent(w, ALICE, null)
  const ctx = {db: w.env.LEDGER, receiptKeys: w.env.RECEIPT_KEYS, scope: issueScope(a.workspace, null, agent.id), wallets: new Set([a.wallet]),
    nowMs: w.now, refresh: async () => ({})}
  await w.as(ALICE, 'POST', '/api/v1/workspace/delete', {workspace_id: a.workspace})
  await assert.rejects(TOOLS.get_balances.run(ctx, {}), e => e.status === 404)
})

test('P01, P04: retention is 120 days; a record 119 days old is kept', async () => {
  assert.equal(RETENTION_DAYS, 120)
  const w = world()
  await setup(w, BOB, 'svc-b.access')
  const first = await newAgent(w, BOB, null), second = await newAgent(w, BOB, null)
  await w.as(BOB, 'POST', `/api/v1/agents/item/revoke?id=${first.agent.id}`, {})
  w.advance(119 * DAY)
  await w.as(BOB, 'POST', `/api/v1/agents/item/revoke?id=${second.agent.id}`, {})   // a newer record, so the first is not the newest
  assert.equal((await pruneControl(w.env.CONTROL, w.now)).deletions, 0)
})

test('P05: pruning an old re-invitation never removes a later block of the same operator', async () => {
  const w = world()
  const a = await setup(w, ALICE, 'svc-a.access')
  await setup(w, BOB, 'svc-b.access')
  await w.as(ALICE, 'POST', '/api/v1/workspace/delete', {workspace_id: a.workspace})
  await reinviteOperator(w.env.CONTROL, ALICE.sub, w.now)
  w.advance((RETENTION_DAYS + 1) * DAY)
  const second = (await w.as(ALICE, 'GET', '/api/v1/me')).body.workspace.id
  await w.as(ALICE, 'POST', '/api/v1/workspace/delete', {workspace_id: second})
  const {agent} = await newAgent(w, BOB, null)
  await w.as(BOB, 'POST', `/api/v1/agents/item/revoke?id=${agent.id}`, {})   // a newer record
  await pruneControl(w.env.CONTROL, w.now)
  assert.equal((await w.as(ALICE, 'GET', '/api/v1/me')).status, 401, 'deleted again, still blocked')
  assert.equal((await listOperatorBlocks(w.env.CONTROL)).length, 1)
})
