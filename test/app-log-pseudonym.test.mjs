// Workspace and agent IDs in the app's own log lines are keyed pseudonyms (HMAC-SHA-256 under LOG_PSEUDONYM_KEY).
// Internal IDs stay in the ledger's audit records. Synthetic data only.
import test from 'node:test'
import assert from 'node:assert/strict'
import { ALICE, BOB, LOG_KEY, world, setup, newAgent, commitmentsPath, full } from './app-world.mjs'
import { LOG_FIELDS, logKey, pseudonym, pseudonymLine } from '../src/app/log.ts'

const REF = /^p_[0-9a-f]{32}$/
async function traffic(w) {
  const a = await setup(w, ALICE, 'svc-a.access')
  const b = await setup(w, BOB, 'svc-b.access')
  const {agent, token} = await newAgent(w, ALICE, full(a.wallet))
  for (let i = 0; i < 2; i++) await w.agent('svc-a.access', token, commitmentsPath(a.wallet))
  await w.call('POST', '/mcp', {token: await w.serviceJwt('svc-a.access'), bearer: token, raw: '[]', headers: {'content-type': 'application/json'}})
  await w.as(ALICE, 'GET', '/api/v1/me')
  return {a, b, agent, token}
}

test('LP1. log lines carry keyed references, never workspace or agent IDs, and the audit keeps the IDs', async () => {
  const w = world()
  const {a, b, agent} = await traffic(w)
  const text = w.logs.join('\n')
  for (const id of [a.workspace, b.workspace, agent.id, a.operator]) assert.ok(!text.includes(id), 'no internal ID in any log line')
  const lines = w.logs.map(l => JSON.parse(l))
  for (const line of lines) {
    assert.ok(Object.keys(line).every(k => LOG_FIELDS.includes(k)))
    assert.ok(!('workspace_id' in line) && !('agent_id' in line))
    for (const k of ['workspace_ref', 'agent_ref']) if (line[k] !== undefined && line[k] !== null) assert.match(line[k], REF)
  }
  const key = await logKey(LOG_KEY)
  const ws = await pseudonym(key, 'workspace', a.workspace), ag = await pseudonym(key, 'agent', agent.id)
  const agentLines = lines.filter(l => l.agent_ref === ag)
  assert.ok(agentLines.length >= 3, 'stable: the same agent has the same reference on every line')
  assert.ok(agentLines.every(l => l.workspace_ref === ws))
  assert.notEqual(await pseudonym(key, 'agent', a.workspace), ws, 'kinds are separated')
  assert.ok(lines.some(l => l.workspace_ref === ws && l.agent_ref === null), 'operator lines: workspace only')
  // The audit records still hold internal IDs, for the workspace's operator and the owner.
  const audit = w.env.LEDGER.raw.prepare('SELECT workspace_id FROM audit_events WHERE workspace_id = ?').all(a.workspace)
  assert.ok(audit.length > 0)
})

test('LP2. another key gives unrelated references; a missing or malformed key gives none, never the ID', async () => {
  const id = 'wsp_' + 'a'.repeat(32)
  const k1 = await logKey(LOG_KEY), k2 = await logKey(Buffer.from(new Uint8Array(32).fill(52)).toString('base64url'))
  assert.notEqual(await pseudonym(k1, 'workspace', id), await pseudonym(k2, 'workspace', id))
  for (const bad of [undefined, '', 'short', 'x'.repeat(42), '!'.repeat(43), 'a'.repeat(200), 42, Buffer.from(new Uint8Array(31)).toString('base64url')]) {
    assert.equal(await logKey(bad), null, String(bad))
    const line = JSON.parse(await pseudonymLine({request_id: 'r', route: 'GET /x', status: 200, workspace_id: id, agent_id: 'agt_' + 'b'.repeat(32)}, bad))
    assert.deepEqual([line.workspace_ref, line.agent_ref], [null, null])
    assert.ok(!JSON.stringify(line).includes('a'.repeat(32)) && !JSON.stringify(line).includes('b'.repeat(32)))
  }
  const w = world()
  delete w.env.LOG_PSEUDONYM_KEY
  const {a, agent} = await traffic(w)
  const text = w.logs.join('\n')
  assert.ok(!text.includes(a.workspace) && !text.includes(agent.id))
  assert.ok(w.logs.map(l => JSON.parse(l)).some(l => l.status === 200 && l.workspace_ref === null), 'requests still served')
})
