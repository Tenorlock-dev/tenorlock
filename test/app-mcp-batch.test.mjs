// Private /mcp takes one JSON-RPC message per HTTP POST. A top-level array is refused with 400
// batch_not_supported after the Origin check, both rate limits, authentication, the grant lookup and the body
// limit, and before the MCP SDK: no tool runs, nothing refreshes, no RPC request leaves and nothing is written.
// The refusals need no SDK (the SDK is never loaded for them); the single-message checks do, and skip
// with nothing installed (test/packages.mjs).
import test from 'node:test'
import assert from 'node:assert/strict'
import { ALICE } from './app-world.mjs'
import { agentWorld, grantsFor } from './agent-world.mjs'
import { newAgent } from './app-world.mjs'
import { handle } from '../src/app/app.ts'
import { TOOLS } from '../src/app/agent.ts'
import { MAX_MCP_BYTES } from '../src/app/http.ts'
import { MCP_CLIENT, MCP_ROUTE, without } from './packages.mjs'

const skip = without([MCP_CLIENT, ...MCP_ROUTE])
const noRoute = without(MCP_ROUTE)
const ORIGIN = 'https://app.tenorlock.example'
const post = (w, headers, body) => handle(new Request(ORIGIN + '/mcp', {method: 'POST', headers: {'content-type': 'application/json',
  accept: 'application/json, text/event-stream', ...headers}, body}), w.env, w.deps, () => {})
const msg = (id, method, params = {}) => ({jsonrpc: '2.0', id, method, params})
const INIT = msg(1, 'initialize', {protocolVersion: '2025-11-25', capabilities: {}, clientInfo: {name: 'x', version: '0'}})
const NOTE = {jsonrpc: '2.0', method: 'notifications/initialized'}
const RESPONSE = {jsonrpc: '2.0', id: 7, result: {}}

// Everything either database holds, so "nothing was written" is a comparison, not a guess.
const dump = w => JSON.stringify([w.env.LEDGER.raw, w.env.CONTROL.raw].map(db =>
  db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").all().map(({name}) => [name, db.prepare(`SELECT * FROM "${name}"`).all()])))
function spyTools() {
  const calls = []
  const saved = Object.fromEntries(Object.entries(TOOLS).map(([name, t]) => [name, t.run]))
  for (const [name, t] of Object.entries(TOOLS)) t.run = (...args) => { calls.push(name); return saved[name](...args) }
  return {calls, restore: () => { for (const [name, t] of Object.entries(TOOLS)) t.run = saved[name] }}
}

async function ready() {
  const {w, a, rpc, token} = await agentWorld()
  const headers = {'cf-access-jwt-assertion': await w.serviceJwt('svc-a.access'), authorization: 'Bearer ' + token}
  // Warm up through REST, so the hourly last_used_at stamp is already written and any later write would show.
  assert.equal((await w.agent('svc-a.access', token, `/api/v1/agent/balances?wallet_id=${a.wallet}`)).status, 200)
  return {w, a, rpc, token, headers}
}
const call = (id, name, args) => msg(id, 'tools/call', {name, arguments: args})

test('MB1. every top-level array is 400 batch_not_supported, and nothing runs, refreshes, leaves or is written', async () => {
  const {w, a, rpc, headers} = await ready()
  const funds = call(2, 'get_available_funds', {wallet_id: a.wallet, asset_id: 'USDG'})
  const pad = n => ' '.repeat(Math.max(0, n))
  const near = (() => { const body = JSON.stringify([funds]); return body.slice(0, -1) + pad(MAX_MCP_BYTES - body.length) + ']' })()
  assert.equal(new TextEncoder().encode(near).length, MAX_MCP_BYTES, 'exactly at the body limit')
  const cases = {
    empty: '[]',
    'empty with JSON whitespace first': ' \t\r\n[]',
    'single request': JSON.stringify([INIT]),
    'single tool call': JSON.stringify([funds]),
    'single notification': JSON.stringify([NOTE]),
    'single response': JSON.stringify([RESPONSE]),
    'mixed request, notification and response': JSON.stringify([INIT, NOTE, RESPONSE, funds]),
    'many tool calls': JSON.stringify(Array.from({length: 200}, (_, i) => call(i + 10, 'check_affordability', {wallet_id: a.wallet, asset_id: 'USDG', proposal: '1'}))),
    'malformed array': '[{"jsonrpc": "2.0", "id": 1,',
    'near the body limit': near
  }
  w.advance(61_000)   // the observation is now stale: a tool call that ran would refresh it and send RPC requests
  const spy = spyTools()
  try {
    const before = dump(w), sent = rpc.requests.length
    for (const [name, body] of Object.entries(cases)) {
      const r = await post(w, headers, body)
      assert.deepEqual([r.status, await r.json()], [400, {error: 'batch_not_supported'}], name)
      assert.equal(r.headers.get('cache-control'), 'no-store', name)
    }
    assert.deepEqual(spy.calls, [], 'no tool ran')
    assert.equal(rpc.requests.length, sent, 'no RPC request')
    assert.equal(dump(w), before, 'nothing written in either database')
  } finally { spy.restore() }
})

test('MB2. the earlier checks keep their order: Origin, authentication, grants and the body limit come before the array check', async () => {
  const {w, a, headers} = await ready()
  const status = async r => [r.status, (await r.json()).error]
  assert.deepEqual(await status(await post(w, {...headers, origin: ORIGIN}, '[]')), [403, 'csrf_rejected'], 'Origin first')
  assert.deepEqual(await status(await post(w, {}, '[]')), [401, 'unauthenticated'], 'no credentials')
  assert.deepEqual(await status(await post(w, {'cf-access-jwt-assertion': headers['cf-access-jwt-assertion']}, '[]')), [401, 'unauthenticated'], 'no bearer')
  const none = await newAgent(w, ALICE, grantsFor([a.wallet], []))
  assert.deepEqual(await status(await post(w, {...headers, authorization: 'Bearer ' + none.token}, '[]')), [403, 'forbidden_scope'], 'no tool grant')
  assert.deepEqual(await status(await post(w, headers, '[' + ' '.repeat(MAX_MCP_BYTES) + ']')), [413, 'payload_too_large'], 'body limit')
  // The rate limiters still count a refused array, like any other request.
  const before = w.counts.get('agt:' + (await w.env.LEDGER.raw.prepare('SELECT id FROM agents ORDER BY created_at LIMIT 1').get()).id) ?? 0
  await post(w, headers, '[]')
  const after = w.counts.get('agt:' + (await w.env.LEDGER.raw.prepare('SELECT id FROM agents ORDER BY created_at LIMIT 1').get()).id) ?? 0
  assert.equal(after, before + 1)
})

test('MB3. single messages still work: a request answers, a notification and a response are accepted with 202', {skip: noRoute}, async () => {
  const {w, a, headers} = await ready()
  const init = await post(w, headers, JSON.stringify(INIT))
  assert.equal(init.status, 200)
  for (const [name, body] of [['notification', NOTE], ['response', RESPONSE]]) {
    const r = await post(w, headers, JSON.stringify(body))
    assert.equal(r.status, 202, name)
  }
  const funds = await post(w, headers, JSON.stringify(call(3, 'get_available_funds', {wallet_id: a.wallet, asset_id: 'USDG'})))
  assert.equal(funds.status, 200)
  const text = await funds.text()
  assert.match(text, /"available"/)
})

test('MB4. the SDK client still connects, lists the six tools and calls one (one message per POST)', {skip}, async () => {
  const {w, a, headers} = await ready()
  const fetch = async (input, init) => {
    const request = new Request(input, init)
    const h = new Headers(request.headers)
    for (const [k, v] of Object.entries(headers)) h.set(k, v)
    if (request.method === 'POST') assert.ok(!/^\s*\[/.test(await request.clone().text()), 'the SDK never sends an array')
    return handle(new Request(request, {headers: h}), w.env, w.deps, () => {})
  }
  const sdk = await import('@modelcontextprotocol/client')
  const client = new sdk.Client({name: 'tenorlock-scripted', version: '0'})
  await client.connect(new sdk.StreamableHTTPClientTransport(new URL(ORIGIN + '/mcp'), {fetch}))
  assert.equal((await client.listTools()).tools.length, 6)
  const r = await client.callTool({name: 'get_available_funds', arguments: {wallet_id: a.wallet, asset_id: 'USDG'}})
  assert.notEqual(r.isError, true)
  await client.close()
})
