// The agent onboarding guide in the dashboard: its facts follow the agent interface as built, its copyable
// examples hold placeholders only, and an agent's status is read from the API, never inferred from creating a token.
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { ALICE } from './app-world.mjs'
import { agentWorld, call } from './agent-world.mjs'
import { TOOLS } from '../src/app/agent.ts'
import { MAX_AGENT_DAYS as SERVER_MAX_DAYS } from '../src/app/tokens.ts'
import { AGENT_TOOLS, ENV, FAILURES, MAX_AGENT_DAYS, NEEDS_OWNER, SAMPLE_INSTRUCTION, mcpCallExample, mcpConfigExample, restExamples,
  agentState } from '../app/src/lib/agentGuide.ts'
import { toBaseUnits } from '../app/src/lib/amounts.ts'

const appSource = () => readdirSync(new URL('../src/app/', import.meta.url)).filter(f => f.endsWith('.ts'))
  .map(f => readFileSync(new URL('../src/app/' + f, import.meta.url), 'utf8')).join('\n')

test('G1. the guide lists exactly the server\'s six tools, with their REST routes', () => {
  assert.deepEqual(AGENT_TOOLS.map(t => t.id).sort(), Object.keys(TOOLS).sort())
  for (const t of AGENT_TOOLS) assert.equal(t.rest, TOOLS[t.id].path, t.id)
  // Only the two assessment tools may read the chain.
  assert.deepEqual(AGENT_TOOLS.filter(t => t.chain).map(t => t.id), ['get_available_funds', 'check_affordability'])
})

test('G2. every error code the guide explains is one the app actually returns', () => {
  const src = appSource()
  for (const f of FAILURES.filter(f => f.code)) assert.ok(src.includes(`'${f.code}'`), `${f.code} is not an error code of the app`)
  // Every snake_case code named in a row's text is checked too, not only its primary code.
  for (const f of FAILURES) for (const named of f.sign.match(/\b[a-z]+(?:_[a-z]+)+\b/g) ?? [])
    assert.ok(src.includes(`'${named}'`), `${named} (in "${f.sign}") is not an error code of the app`)
  assert.equal(MAX_AGENT_DAYS, SERVER_MAX_DAYS)
})

test('G3. copyable examples hold placeholders only: no host, wallet ID, address or credential', () => {
  const all = [mcpConfigExample(), restExamples(), mcpCallExample(), SAMPLE_INSTRUCTION].join('\n')
  assert.doesNotMatch(all, /tlk_agt_[A-Za-z0-9]/, 'an agent token')
  assert.doesNotMatch(all, /wal_[0-9a-f]{8}/, 'a wallet ID')
  assert.doesNotMatch(all, /0x[0-9a-fA-F]{40}/, 'an address')
  assert.doesNotMatch(all, /https?:\/\/(?!<)/, 'a real URL')
  assert.doesNotMatch(all, /tenorlock\.com|workers\.dev|cloudflareaccess|127\.0\.0\.1|localhost/i)
  // The secrets are named environment variables in the shell examples, never inline values.
  for (const name of [ENV.clientId, ENV.clientSecret, ENV.token]) assert.ok(restExamples().includes('$' + name), name)
  assert.match(mcpConfigExample(), /"Authorization": "Bearer <agent-token>"/)
  assert.ok(JSON.parse(mcpConfigExample()), 'the MCP example is valid JSON')
  // The MCP call example carries the Accept header the server requires and no Origin.
  assert.match(mcpCallExample(), /Accept: application\/json, text\/event-stream/)
  assert.doesNotMatch(mcpCallExample(), /Origin/i)
})

test('G4. the base-unit example in the guide is the exact conversion', () => {
  assert.deepEqual(toBaseUnits('300', 'USDG'), {ok: true, value: '300000000'})
  assert.ok(restExamples().includes('proposal=300000000'))
  assert.ok(SAMPLE_INSTRUCTION.includes('300 USDG is 300000000'))
})

test('G5. an agent\'s status comes from its record, and creating a token is never "connected"', () => {
  const now = Date.parse('2026-12-20T12:00:00Z')
  const base = {expires_at: '2027-01-19T12:00:00Z', revoked_at: null, last_used_at: null,
    grants: [{kind: 'wallet', value: 'wal_x'}, {kind: 'tool', value: 'check_affordability'}]}
  assert.equal(agentState(base, now).state, 'not_connected')
  assert.match(agentState(base, now).text, /Creating a token does not connect an agent/)
  assert.equal(agentState({...base, last_used_at: '2026-12-20T11:00:00Z'}, now).state, 'accepted')
  assert.equal(agentState({...base, grants: [{kind: 'tool', value: 'get_balances'}]}, now).state, 'no_grants')
  assert.equal(agentState({...base, grants: []}, now).state, 'no_grants')
  assert.equal(agentState({...base, revoked_at: '2026-12-20T10:00:00Z', last_used_at: '2026-12-20T09:00:00Z'}, now).state, 'revoked')
  assert.equal(agentState({...base, expires_at: '2026-12-20T11:59:59Z'}, now).state, 'expired')
  assert.match(agentState({...base, expires_at: '2026-12-23T12:00:00Z'}, now).text, /Expires in 3 day\(s\)/)
  assert.doesNotMatch(agentState(base, now).text, /Expires in/)
})

test('G6. against the real API: not connected until an agent request is accepted; then accepted; revoked after revoking', async () => {
  const {w, a, token, agentId} = await agentWorld()
  const record = async () => (await w.as(ALICE, 'GET', '/api/v1/agents')).body.agents.find(x => x.id === agentId)
  assert.equal(agentState(await record(), w.now).state, 'not_connected', 'creating and granting is not a connection')
  // A refused request (bad bearer) is not a connection either.
  assert.equal((await call(w, 'tlk_agt_' + 'x'.repeat(43), '/api/v1/agent/balances')).status, 401)
  assert.equal(agentState(await record(), w.now).state, 'not_connected')
  // The guide's first step, then its first check, exactly as the examples describe them.
  const balances = await call(w, token, '/api/v1/agent/balances')
  assert.equal(balances.status, 200)
  assert.deepEqual(balances.body.wallets.map(x => x.wallet_id), [a.wallet])
  const check = await call(w, token, `/api/v1/agent/check?wallet_id=${a.wallet}&asset_id=USDG&proposal=300000000`)
  assert.equal(check.status, 200, JSON.stringify(check.body))
  assert.equal(check.body.proposal, '300000000')
  assert.equal(check.body.execution_authorized, false)
  assert.equal(check.body.ownership, 'unverified')
  assert.equal(agentState(await record(), w.now).state, 'accepted')
  assert.equal((await w.as(ALICE, 'POST', `/api/v1/agents/item/revoke?id=${agentId}`, {})).status, 200)
  assert.equal(agentState(await record(), w.now).state, 'revoked')
  assert.equal((await call(w, token, '/api/v1/agent/balances')).status, 401, 'as the guide says, a revoked token is refused at once')
})

test('G7. the guide\'s failure meanings match the API: ungranted wallet, unknown wallet, bad proposal', async () => {
  const {w, other, token} = await agentWorld()
  const ungranted = await call(w, token, `/api/v1/agent/check?wallet_id=${other}&asset_id=USDG&proposal=1`)
  assert.deepEqual([ungranted.status, ungranted.body.error], [403, 'forbidden_scope'])
  const unknown = await call(w, token, `/api/v1/agent/check?wallet_id=wal_${'0'.repeat(32)}&asset_id=USDG&proposal=1`)
  assert.deepEqual([unknown.status, unknown.body.error], [404, 'not_found'])
  const human = await call(w, token, `/api/v1/agent/balances?wallet_id=${other}&extra=1`)
  assert.deepEqual([human.status, human.body.error], [400, 'invalid_request'])
  for (const code of ['forbidden_scope', 'not_found', 'invalid_request']) assert.ok(FAILURES.some(f => f.code === code), code)
})

test('G8. the guide marks what needs the owner, and the dashboard never takes a credential as input', () => {
  for (const topic of [/service token/i, /duration|renewal/i, /deliver/i, /host/i, /rate limits/i, /recovery/i, /Partner access/i])
    assert.ok(NEEDS_OWNER.some(n => topic.test(n)), String(topic))
  const guide = readFileSync(new URL('../app/src/components/AgentGuide.vue', import.meta.url), 'utf8')
  const view = readFileSync(new URL('../app/src/views/AgentsView.vue', import.meta.url), 'utf8')
  for (const src of [guide, view]) {
    assert.doesNotMatch(src, /type="password"/)
    assert.doesNotMatch(src, /v-model="[^"]*(secret|clientId|client_id|bearer)/i, 'no field for a credential')
  }
  assert.doesNotMatch(guide, /api\.(get|post|put|patch)/, 'the guide makes no request of its own')
})
