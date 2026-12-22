// P7: MCP for agents on the private app, through the official SDK client in-process.
// Parity with the REST mirror, tools/list and annotations, error codes, authentication before the SDK, and the
// local half of the client spike: the client sends the Access service-token headers and the bearer together.
// With nothing installed, the tests that reach the SDK skip (test/packages.mjs); the refusals before it still run.
import test from 'node:test'
import assert from 'node:assert/strict'
import { ALICE } from './app-world.mjs'
import { agentWorld, call, grantsFor, A2 } from './agent-world.mjs'
import { newAgent } from './app-world.mjs'
import { handle } from '../src/app/app.ts'
import { AGENT_TOOLS } from '../src/app/agent.ts'
import { MAX_MCP_BYTES } from '../src/app/http.ts'
import { MCP_CLIENT, MCP_ROUTE, without } from './packages.mjs'

const skip = without([MCP_CLIENT, ...MCP_ROUTE])
const noRoute = without(MCP_ROUTE)
const ORIGIN = 'https://app.tenorlock.example'
const SERVICE = {id: 'synthetic-client-id.access', secret: 'synthetic-client-secret'}

// A stand-in for the Access edge: it requires the service-token headers on every request, removes them and adds
// a signed JWT naming the service identity, as Access does. It records what the client actually sent.
function accessEdge(w, service = 'svc-a.access') {
  const seen = []
  const fetch = async (input, init) => {
    const request = new Request(input, init)
    const headers = new Headers(request.headers)
    seen.push({id: headers.get('cf-access-client-id'), secret: headers.get('cf-access-client-secret'), bearer: headers.get('authorization')})
    if (headers.get('cf-access-client-id') !== SERVICE.id || headers.get('cf-access-client-secret') !== SERVICE.secret)
      return new Response('Forbidden by the Access stand-in', {status: 403})
    headers.delete('cf-access-client-id')
    headers.delete('cf-access-client-secret')
    headers.set('cf-access-jwt-assertion', await w.serviceJwt(service))
    return handle(new Request(request, {headers}), w.env, w.deps, line => w.logs.push(line))
  }
  return {fetch, seen}
}
async function connect(w, token) {
  const sdk = await import('@modelcontextprotocol/client')
  const edge = accessEdge(w)
  const client = new sdk.Client({name: 'tenorlock-scripted', version: '0'})
  await client.connect(new sdk.StreamableHTTPClientTransport(new URL(ORIGIN + '/mcp'), {fetch: edge.fetch,
    requestInit: {headers: {'CF-Access-Client-Id': SERVICE.id, 'CF-Access-Client-Secret': SERVICE.secret, authorization: 'Bearer ' + token}}}))
  return {client, seen: edge.seen}
}
const argsFor = (tool, values) => Object.fromEntries(Object.entries(values).filter(([k]) => tool.params.some(p => p.name === k)))
const rest = (w, token, tool, args) => call(w, token, tool.path + '?' + new URLSearchParams(args))
const raw = (w, headers, body = '{}', method = 'POST') => handle(new Request(ORIGIN + '/mcp', {method, headers: {'content-type': 'application/json',
  accept: 'application/json, text/event-stream', ...headers}, body: method === 'GET' ? undefined : body}), w.env, w.deps, () => {})

test('M1. tools/list shows the granted tools only, each annotated read-only and not destructive', {skip}, async () => {
  const {w, a, token} = await agentWorld()
  const {client, seen} = await connect(w, token)
  assert.equal(client.getServerVersion().name, 'tenorlock')
  const {tools} = await client.listTools()
  assert.deepEqual(tools.map(t => t.name), AGENT_TOOLS.map(t => t.name))
  for (const t of tools) assert.deepEqual([t.annotations.readOnlyHint, t.annotations.destructiveHint, t.annotations.openWorldHint], [true, false, false], t.name)
  assert.deepEqual(tools.find(t => t.name === 'check_affordability').inputSchema.required.sort(), ['asset_id', 'proposal', 'wallet_id'])
  const narrow = await newAgent(w, ALICE, grantsFor([a.wallet], ['get_balances', 'check_affordability']))
  const second = await connect(w, narrow.token)
  assert.deepEqual((await second.client.listTools()).tools.map(t => t.name), ['get_balances', 'check_affordability'])
  // The spike, local half: every request carried both Access service-token headers and the bearer together.
  assert.ok(seen.length >= 2)
  for (const s of [...seen, ...second.seen]) assert.ok(s.id === SERVICE.id && s.secret === SERVICE.secret && /^Bearer tlk_agt_/.test(s.bearer), JSON.stringify(s))
})

test('M2. parity: each tool through MCP returns exactly the REST body, from one snapshot', {skip}, async () => {
  const {w, a, token} = await agentWorld()
  const values = {wallet_id: a.wallet, asset_id: 'USDG', proposal: '800000000', days: '7'}
  await rest(w, token, AGENT_TOOLS[2], argsFor(AGENT_TOOLS[2], values))   // the refresh happens once, before both
  const {client} = await connect(w, token)
  const normal = body => JSON.stringify({...body, ...('assessment_id' in body ? {assessment_id: 'asm_*'} : {})})
  for (const tool of AGENT_TOOLS) {
    const args = argsFor(tool, values)
    const viaRest = await rest(w, token, tool, args)
    const viaMcp = await client.callTool({name: tool.name, arguments: args})
    assert.equal(viaRest.status, 200, tool.name)
    assert.ok(!viaMcp.isError, tool.name)
    assert.equal(normal(viaMcp.structuredContent), normal(viaRest.body), tool.name)
    assert.ok(viaMcp.content[0].text.length > 0)
  }
  const check = await client.callTool({name: 'check_affordability', arguments: argsFor(AGENT_TOOLS[3], values)})
  assert.match(check.content[0].text, /does not fit: the shortfall is 25 /)
  assert.match(check.content[0].text, /Ownership unverified/)
})

test('M3. errors carry the REST code: out of scope, not found, invalid argument; a shortfall is not an error', {skip}, async () => {
  const {w, a, other, token} = await agentWorld()
  const {client} = await connect(w, token)
  const tool = AGENT_TOOLS.find(t => t.name === 'check_affordability')
  for (const args of [{wallet_id: other, asset_id: 'USDG', proposal: '1'}, {wallet_id: 'wal_' + '0'.repeat(32), asset_id: 'USDG', proposal: '1'},
    {wallet_id: a.wallet, asset_id: 'DOGE', proposal: '1'}, {wallet_id: a.wallet, asset_id: 'USDG', proposal: '1.5'}]) {
    const viaRest = await rest(w, token, tool, args)
    const viaMcp = await client.callTool({name: tool.name, arguments: args})
    assert.ok(viaMcp.isError, JSON.stringify(args))
    assert.deepEqual(viaMcp.structuredContent, viaRest.body)
  }
  const unknown = await client.callTool({name: 'get_balances', arguments: {note: 'x'}})
  assert.ok(unknown.isError, 'an unknown argument is refused by the schema')
})

const init = JSON.stringify({jsonrpc: '2.0', id: 1, method: 'initialize', params: {protocolVersion: '2025-06-18', capabilities: {}, clientInfo: {name: 'x', version: '0'}}})
const status = async r => [r.status, (await r.json()).error]

test('M4. authentication and limits run before the SDK: every refusal is the app\'s JSON error', async () => {
  const {w, a, token} = await agentWorld()
  const jwt = await w.serviceJwt('svc-a.access')
  assert.deepEqual(await status(await raw(w, {}, init)), [401, 'unauthenticated'], 'no JWT')
  assert.deepEqual(await status(await raw(w, {'cf-access-jwt-assertion': jwt}, init)), [401, 'unauthenticated'], 'no bearer')
  assert.deepEqual(await status(await raw(w, {authorization: 'Bearer ' + token}, init)), [401, 'unauthenticated'], 'no service token')
  assert.deepEqual(await status(await raw(w, {'cf-access-jwt-assertion': await w.operatorJwt(ALICE)}, init)), [403, 'forbidden_scope'], 'an operator session')
  const get = await raw(w, {'cf-access-jwt-assertion': jwt, authorization: 'Bearer ' + token}, '', 'GET')
  assert.deepEqual([get.status, get.headers.get('allow')], [405, 'POST'])
  const big = await raw(w, {'cf-access-jwt-assertion': jwt, authorization: 'Bearer ' + token}, ' '.repeat(MAX_MCP_BYTES + 1))
  assert.deepEqual(await status(big), [413, 'payload_too_large'])
  const none = await newAgent(w, ALICE, grantsFor([a.wallet], []))
  assert.deepEqual(await status(await raw(w, {'cf-access-jwt-assertion': jwt, authorization: 'Bearer ' + none.token}, init)), [403, 'forbidden_scope'], 'no tool grant')
  assert.ok(w.logs.every(l => !l.includes(token)), 'the bearer is never logged')
})

test('M4 (accepted). the same request with both credentials and a grant is answered, without CORS, until the agent is revoked', {skip: noRoute}, async () => {
  const {w, token, agentId} = await agentWorld()
  const jwt = await w.serviceJwt('svc-a.access')
  const ok = await raw(w, {'cf-access-jwt-assertion': jwt, authorization: 'Bearer ' + token}, init)
  assert.equal(ok.status, 200)
  assert.equal(ok.headers.get('cache-control'), 'no-store')
  assert.equal(ok.headers.get('access-control-allow-origin'), null, 'no CORS: an MCP client is not a browser')
  await w.as(ALICE, 'POST', `/api/v1/agents/item/revoke?id=${agentId}`, {})
  assert.deepEqual(await status(await raw(w, {'cf-access-jwt-assertion': jwt, authorization: 'Bearer ' + token}, init)), [401, 'unauthenticated'], 'revoked')
  assert.ok(w.logs.every(l => !l.includes(token)), 'the bearer is never logged')
})

test('M5. a model-free scripted agent answers the affordability question from its own scope', {skip}, async () => {
  const {w, token} = await agentWorld()
  const {client} = await connect(w, token)
  const {runAgentSteps} = await import('../scripts/p7-agent-steps.mjs')
  const answer = await runAgentSteps(client, {asset: 'USDG', proposal: '800000000'})
  assert.deepEqual(answer.calls.map(c => c.name), ['get_balances', 'get_data_coverage', 'check_affordability'])
  assert.equal(answer.verdict, 'shortfall')
  assert.match(answer.text, /^No\. .*short by 25 USDG/)
  assert.ok(!JSON.stringify(answer).includes(A2), 'nothing outside its grant')
})
