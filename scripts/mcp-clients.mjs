// MCP client behaviour probe: what /mcp accepts and refuses, by client behaviour, against the local stack
// from scripts/p7-local.mjs (workerd, the fixture chain and the Access stand-in, all on 127.0.0.1). Synthetic
// data only; nothing reaches another host. Run after scripts/p7-journey.mjs on the same state, which leaves a
// watched wallet; this script registers its own agent and revokes it at the end.
//
//   node scripts/mcp-clients.mjs [--json out.json]
import { writeFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client'

const SERVICE = {id: 'synthetic-client-id.access', secret: 'synthetic-client-secret'}
const O = process.env.P7_ORIGIN ?? 'http://127.0.0.1:8788'
const MCP = O + '/mcp'
const WRITE = {'content-type': 'application/json', 'x-tenorlock-request': '1', origin: O}
const args = process.argv.slice(2)
const jsonOut = args.includes('--json') ? args[args.indexOf('--json') + 1] : null
async function api(method, path, body) {
  const r = await fetch(O + path, {method, headers: body === undefined ? {} : WRITE, body: body === undefined ? undefined : JSON.stringify(body)})
  const json = await r.json()
  if (r.status >= 300) throw new Error(`${method} ${path}: ${r.status} ${JSON.stringify(json)}`)
  return json
}

const wallets = (await api('GET', '/api/v1/wallets')).wallets
if (!wallets?.length) throw new Error('no watched wallet: run scripts/p7-journey.mjs on this state first')
const exp = new Date(Date.now() + 864e5).toISOString().slice(0, 19) + 'Z'
const agent = await api('POST', '/api/v1/agents', {name: 'Synthetic client probe', expires_at: exp})
await api('PUT', `/api/v1/agents/item/grants?id=${agent.agent.id}`, {grants: [{kind: 'wallet', value: wallets[0].id}, {kind: 'tool', value: 'get_balances'}]})
const perimeter = {'CF-Access-Client-Id': SERVICE.id, 'CF-Access-Client-Secret': SERVICE.secret}
const bearer = {authorization: 'Bearer ' + agent.token}
const both = {...perimeter, ...bearer}
const ACCEPT_BOTH = 'application/json, text/event-stream'
const init = (version = '2025-06-18') => JSON.stringify({jsonrpc: '2.0', id: 1, method: 'initialize',
  params: {protocolVersion: version, capabilities: {}, clientInfo: {name: 'probe', version: '0'}}})

const results = []
async function probe(label, client, method, headers, body) {
  const r = await fetch(MCP, {method, headers, body})
  const text = await r.text()
  let detail = text.slice(0, 160)
  try { const j = JSON.parse(text); detail = j.error ? JSON.stringify(j.error).slice(0, 160) : j.result?.protocolVersion ? `protocolVersion ${j.result.protocolVersion}` : detail } catch {}
  const m = /"protocolVersion":"([^"]+)"/.exec(text)
  if (m) detail = `protocolVersion ${m[1]}`
  results.push({label, client, method, status: r.status, content_type: r.headers.get('content-type'), acao: r.headers.get('access-control-allow-origin'), detail})
}

// 1. The MCP SDK client (Node), as an agent would run it: record every request it sends and every answer.
const seen = []
const recording = async (input, init) => {
  const request = new Request(input, init)
  const r = await fetch(request)
  seen.push({method: request.method, origin: request.headers.get('origin'), accept: request.headers.get('accept'),
    version: request.headers.get('mcp-protocol-version'), session: request.headers.get('mcp-session-id'), status: r.status})
  return r
}
const client = new Client({name: 'tenorlock-probe', version: '0'})
await client.connect(new StreamableHTTPClientTransport(new URL(MCP), {requestInit: {headers: both}, fetch: recording}))
const tools = (await client.listTools()).tools.map(t => t.name)
const called = await client.callTool({name: 'get_balances', arguments: {}})
await client.close()
results.push({label: 'SDK client: initialize, tools/list, tools/call, close', client: '@modelcontextprotocol/client (Node)', method: 'POST (and any others it sends)',
  status: called.isError ? 'tool error' : 'ok', content_type: null, acao: null, detail: `tools ${tools.join(',')}; requests ${JSON.stringify(seen)}`})

// 2. Raw HTTP clients, each behaviour on its own.
const json = {'content-type': 'application/json'}
await probe('POST initialize, Accept both (as the spec requires)', 'Node fetch', 'POST', {...both, ...json, accept: ACCEPT_BOTH}, init())
await probe('POST initialize, Accept application/json only', 'Node fetch', 'POST', {...both, ...json, accept: 'application/json'}, init())
await probe('POST initialize, Accept text/event-stream only', 'Node fetch', 'POST', {...both, ...json, accept: 'text/event-stream'}, init())
await probe('POST initialize, no Accept', 'Node fetch', 'POST', {...both, ...json}, init())
await probe('POST initialize, protocol 2025-03-26', 'Node fetch', 'POST', {...both, ...json, accept: ACCEPT_BOTH}, init('2025-03-26'))
await probe('POST initialize, protocol 2024-11-05', 'Node fetch', 'POST', {...both, ...json, accept: ACCEPT_BOTH}, init('2024-11-05'))
await probe('POST a JSON-RPC batch (array)', 'Node fetch', 'POST', {...both, ...json, accept: ACCEPT_BOTH, 'mcp-protocol-version': '2025-06-18'},
  JSON.stringify([{jsonrpc: '2.0', id: 1, method: 'tools/list'}, {jsonrpc: '2.0', id: 2, method: 'tools/list'}]))
await probe('GET (open a server-to-client SSE stream)', 'Node fetch', 'GET', {...both, accept: 'text/event-stream'})
await probe('DELETE (end a session)', 'Node fetch', 'DELETE', both)
await probe('POST with a browser Origin (another site)', 'Node fetch', 'POST', {...both, ...json, accept: ACCEPT_BOTH, origin: 'https://evil.example'}, init())
await probe('POST with the app\'s own Origin', 'Node fetch', 'POST', {...both, ...json, accept: ACCEPT_BOTH, origin: O}, init())
await probe('POST with Origin: null (sandboxed page, file://)', 'Node fetch', 'POST', {...both, ...json, accept: ACCEPT_BOTH, origin: 'null'}, init())
await probe('POST without the service token (bearer only)', 'Node fetch', 'POST', {...bearer, ...json, accept: ACCEPT_BOTH}, init())
await probe('POST without the bearer (service token only)', 'Node fetch', 'POST', {...perimeter, ...json, accept: ACCEPT_BOTH}, init())
await probe('POST to /sse (the older HTTP+SSE transport)', 'Node fetch', 'GET', {...both, accept: 'text/event-stream'}).then(() => {})
results.at(-1).label = 'GET /mcp again with Accept text/event-stream (legacy clients open this first)'
{
  const r = await fetch(O + '/sse', {headers: {...both, accept: 'text/event-stream'}})
  results.push({label: 'GET /sse (the older HTTP+SSE transport endpoint)', client: 'Node fetch', method: 'GET', status: r.status, content_type: r.headers.get('content-type'), acao: null, detail: (await r.text()).slice(0, 80)})
}

// 3. curl, a different HTTP stack: the same initialize as 2, and once with an Origin.
const curl = extra => {
  const out = execFileSync('curl', ['-s', '-o', '/dev/null', '-w', '%{http_code} %{content_type}', '-X', 'POST', MCP,
    ...Object.entries({...both, 'content-type': 'application/json', accept: ACCEPT_BOTH, ...extra}).flatMap(([k, v]) => ['-H', `${k}: ${v}`]), '--data-binary', init()], {encoding: 'utf8'})
  const [status, ...ct] = out.split(' ')
  return {status: Number(status), content_type: ct.join(' ') || null}
}
results.push({label: 'POST initialize', client: 'curl', method: 'POST', ...curl({}), acao: null, detail: ''})
results.push({label: 'POST initialize with Origin https://evil.example', client: 'curl', method: 'POST', ...curl({origin: 'https://evil.example'}), acao: null, detail: ''})

await api('POST', `/api/v1/agents/item/revoke?id=${agent.agent.id}`, {})
for (const r of results) console.log(`${String(r.status).padEnd(10)} ${r.client.padEnd(36)} ${r.label}${r.detail ? '  [' + r.detail.slice(0, 200) + ']' : ''}`)
if (jsonOut) writeFileSync(jsonOut, JSON.stringify(results, null, 2) + '\n')
