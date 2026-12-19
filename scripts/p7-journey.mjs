// P7: the 10-step journey, scripted, against the local stack from scripts/p7-local.mjs (workerd, the fixture chain
// and the Access stand-in, all on 127.0.0.1). Synthetic data only; nothing reaches another host.
//
//   node scripts/p7-local.mjs           (in one terminal, on a fresh state folder)
//   node scripts/p7-journey.mjs         (in another)
//
// The operator steps use the same API routes and bodies as the dashboard; the agent steps use the MCP SDK client
// with the service-token headers, through the stand-in, and no model. Exit code 0 only if every check holds.
import assert from 'node:assert/strict'
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client'
import { runAgentSteps } from './p7-agent-steps.mjs'

// The stand-in's synthetic service token, as printed by scripts/p7-local.mjs.
const SERVICE = {id: 'synthetic-client-id.access', secret: 'synthetic-client-secret'}

const O = process.env.P7_ORIGIN ?? 'http://127.0.0.1:8788'
const ADDRESS = '0xabCDeF0123456789AbcdEf0123456789aBCDEF01'
const WRITE = {'content-type': 'application/json', 'x-tenorlock-request': '1', origin: O}
const results = []
const step = (n, text) => { results.push(`${n}. ${text}`); console.log(`ok ${n}. ${text}`) }
async function api(method, path, body) {
  const r = await fetch(O + path, {method, headers: body === undefined ? {} : WRITE, body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body)})
  const json = await r.json()
  if (r.status >= 300) throw new Error(`${method} ${path}: ${r.status} ${JSON.stringify(json)}`)
  return json
}
const agentHeaders = token => ({'CF-Access-Client-Id': SERVICE.id, 'CF-Access-Client-Secret': SERVICE.secret, authorization: 'Bearer ' + token})

// 1. Sign in (the stand-in signs a JWT for the invited synthetic operator).
const me = await api('GET', '/api/v1/me')
step(1, `signed in as ${me.operator.email}, workspace ${me.workspace.id}`)

// 2. Watch a wallet.
const wallet = await api('POST', '/api/v1/wallets', {address: ADDRESS, label: 'Synthetic treasury'})
assert.equal(wallet.ownership ?? 'unverified', 'unverified')
step(2, `watching ${ADDRESS}, ownership unverified`)

// 3. Read balances from the fixture chain.
const observed = await api('POST', `/api/v1/wallets/item/observe?id=${wallet.id}`, {})
const usdgRow = observed.observations.find(o => o.asset_id.endsWith('802F') || o.asset_id === 'USDG' || /erc20/.test(o.asset_id))
assert.equal(usdgRow.amount, '2500000000')
step(3, `balance read: 2,500 USDG (${observed.observations.length} assets observed)`)

// 4. Declare obligations: 700 by hand; 300 unfunded and one escrow-funded (200) by import.
await api('POST', '/api/v1/obligations', {wallet_id: wallet.id, asset_id: 'USDG', category: 'debt', funding: 'unfunded', outstanding: '700000000',
  due_at: '2026-12-24', label: 'Synthetic vendor invoice', counterparty: 'Synthetic vendor'})
const doc = {schema: 'tenorlock.obligations/v1', source: {namespace: 'acme-ap', generated_at: '2026-12-19T00:00:00Z'}, chain_id: 46630, obligations: [
  {source_id: 'inv-1042', wallet: ADDRESS, asset: 'USDG', category: 'debt', funding: 'unfunded', status: 'open', outstanding: '300', due_at: '2026-12-28', label: 'Synthetic hosting invoice'},
  {source_id: 'inv-1043', wallet: ADDRESS, asset: 'USDG', category: 'debt', funding: 'escrow_funded', escrow_funded_amount: '200', status: 'open', outstanding: '0', due_at: '2026-12-30', label: 'Synthetic escrowed contractor fee'}]}
const preview = await api('POST', '/api/v1/imports', JSON.stringify(doc))
assert.deepEqual(preview.rows.map(r => r.action), ['create', 'create'])
const applied = await api('POST', `/api/v1/imports/item/apply?id=${preview.id}`, {content_sha256: preview.content_sha256, base_ledger_version: preview.base_ledger_version, resolutions: []})
assert.equal(applied.status, 'applied')
step(4, 'obligations: 700 by hand, 300 and an escrow-funded 200 by import (previewed, then applied)')

// 5. Reserve.
await api('PUT', `/api/v1/reserves/item?wallet=${wallet.id}&asset=USDG`, {amount: '500000000'})
step(5, 'reserve 500 USDG')

// 6. Explain a 1,200 USDG proposal: 2,500 - (700 + 300) - 500 = 1,000 available, short by 200; the escrow row excluded.
const a = await api('GET', `/api/v1/assess?wallet=${wallet.id}&asset=USDG&proposal=1200000000`)
assert.deepEqual([a.balance, a.obligations, a.reserve, a.available, a.proposal, a.arithmetic_result, a.shortfall, a.execution_authorized],
  ['2500000000', '1000000000', '500000000', '1000000000', '1200000000', 'shortfall', '200000000', false])
assert.equal(a.excluded.length, 1)
assert.equal(a.excluded[0].reason, 'escrow_funded')
const own = await api('POST', '/api/v1/assess/replay', {receipt: a.replay_receipt})
const {assessment_id: _i, replay_receipt: _r, ...figures} = a
assert.deepEqual(own.replayed, figures)
step(6, 'explain: 1,000 available, 1,200 is short by 200, escrow excluded, execution not authorized; its own receipt replays')

// 7. Register an agent: all six tools on this wallet.
const exp = new Date(Date.now() + 7 * 864e5).toISOString().slice(0, 19) + 'Z'
const agent = await api('POST', '/api/v1/agents', {name: 'Synthetic payables agent', expires_at: exp})
const tools = ['get_balances', 'get_commitments', 'get_available_funds', 'check_affordability', 'get_commitment_schedule', 'get_data_coverage']
await api('PUT', `/api/v1/agents/item/grants?id=${agent.agent.id}`, {grants: [{kind: 'wallet', value: wallet.id}, ...tools.map(value => ({kind: 'tool', value}))]})
step(7, `agent ${agent.agent.id} registered, token shown once, six tools on one wallet`)

// 8. The agent connects over MCP, through the stand-in, with the service-token headers and its bearer.
const client = new Client({name: 'tenorlock-scripted', version: '0'})
await client.connect(new StreamableHTTPClientTransport(new URL(O + '/mcp'), {requestInit: {headers: agentHeaders(agent.token)}}))
const listed = (await client.listTools()).tools
assert.deepEqual(listed.map(t => t.name).sort(), [...tools].sort())
assert.ok(listed.every(t => t.annotations.readOnlyHint === true && t.annotations.destructiveHint === false))
step(8, 'agent connected over MCP: six tools, all read-only')

// 9. The agent asks, with no model.
const steps = await runAgentSteps(client, {asset: 'USDG', proposal: '1200000000'})
assert.deepEqual(steps.calls.map(c => c.name), ['get_balances', 'get_data_coverage', 'check_affordability'])
assert.match(steps.text, /short by 200 USDG/)
await client.close()
step(9, `agent answer: "${steps.text.slice(0, 70)}..."`)

// 10. The operator replays the agent's receipt and gets the agent's figures.
const replay = await api('POST', '/api/v1/assess/replay', {receipt: steps.receipt})
assert.deepEqual([replay.replayed.available, replay.replayed.shortfall, replay.replayed.arithmetic_result], ['1000000000', '200000000', 'shortfall'])
step(10, 'operator replayed the agent receipt: same figures (1,000 available, short by 200)')

// Revocation takes effect on the next request; a browser Origin is refused on /mcp.
await api('POST', `/api/v1/agents/item/revoke?id=${agent.agent.id}`, {})
const init = JSON.stringify({jsonrpc: '2.0', id: 1, method: 'initialize', params: {protocolVersion: '2025-06-18', capabilities: {}, clientInfo: {name: 'x', version: '0'}}})
const after = await fetch(O + '/mcp', {method: 'POST', headers: {'content-type': 'application/json', accept: 'application/json, text/event-stream', ...agentHeaders(agent.token)}, body: init})
assert.deepEqual([after.status, await after.json()], [401, {error: 'unauthenticated'}])
const rest = await fetch(`${O}/api/v1/agent/balances`, {headers: agentHeaders(agent.token)})
assert.equal(rest.status, 401)
step('R', 'after revocation the next MCP and REST requests are 401')
const browser = await fetch(O + '/mcp', {method: 'POST', headers: {'content-type': 'application/json', origin: 'https://evil.example', ...agentHeaders(agent.token)}, body: init})
assert.deepEqual([browser.status, await browser.json()], [403, {error: 'csrf_rejected'}])
step('O', 'a browser Origin on /mcp is 403 csrf_rejected')
console.log(`\nJourney passed: ${results.length} checks.`)
