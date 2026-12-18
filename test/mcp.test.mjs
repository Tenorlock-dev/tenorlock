// Milestone 2 through the official MCP SDK client, in-process against the Worker's /mcp route.
// Needs `npm ci`. On a checkout without node_modules these tests are skipped, never failed.
import test from 'node:test'
import assert from 'node:assert/strict'
import worker from '../src/worker.ts'
import { database } from '../scripts/database.mjs'

let sdk
try { sdk = await import('@modelcontextprotocol/client') } catch { sdk = null }
const skip = sdk ? false : 'MCP SDK not installed (run npm ci)'
const ctx = { waitUntil() {}, passThroughOnException() {} }

async function connect(env) {
  const { Client, StreamableHTTPClientTransport } = sdk
  // Route the client's HTTP requests straight into worker.fetch. Node's Request has no Host header.
  const fetchToWorker = (input, init) => {
    const request = new Request(input, init)
    const headers = new Headers(request.headers)
    headers.set('host', new URL(request.url).host)
    return worker.fetch(new Request(request, { headers }), env, ctx)
  }
  const client = new Client({ name: 'tenorlock-test', version: '0' })
  await client.connect(new StreamableHTTPClientTransport(new URL('http://localhost/mcp'), { fetch: fetchToWorker }))
  return client
}

test('initialize and tools/list through the SDK client', { skip }, async () => {
  const client = await connect(database().env)
  assert.equal(client.getServerVersion().name, 'tenorlock-demo')
  const { tools } = await client.listTools()
  assert.deepEqual(tools.map(t => t.name).sort(), ['check_affordability', 'get_commitments'])
  for (const tool of tools) assert.equal(tool.annotations.readOnlyHint, true)
  assert.deepEqual(tools.find(t => t.name === 'check_affordability').inputSchema.required, ['proposal'])
  await client.close()
})

test('tools/call matches REST byte for byte after removing the notice', { skip }, async () => {
  const { env } = database()
  const client = await connect(env)
  for (const proposal of ['200000000', '150000000']) {
    const result = await client.callTool({ name: 'check_affordability', arguments: { proposal } })
    assert.ok(!result.isError)
    const { notice, display, summary, ...data } = result.structuredContent
    const rest = await (await worker.fetch(new Request('http://localhost/api/v1/demo?proposal=' + proposal), env)).text()
    assert.equal(JSON.stringify(data), rest)
  }
  const commitments = await client.callTool({ name: 'get_commitments', arguments: {} })
  assert.equal(commitments.structuredContent.available, '150000000')
  await client.close()
})

test('invalid argument, storage failure and shortfall stay distinguishable', { skip }, async () => {
  const client = await connect(database().env)
  const shortfall = await client.callTool({ name: 'check_affordability', arguments: { proposal: '200000000' } })
  assert.ok(!shortfall.isError)
  assert.equal(shortfall.structuredContent.fits, false)
  const invalid = await client.callTool({ name: 'check_affordability', arguments: { proposal: '0' } })
  assert.equal(invalid.isError, true)
  assert.deepEqual(invalid.structuredContent, { error: 'invalid_proposal' })
  // A wrong JSON type is rejected by the schema before the tool runs, still as an error result.
  const wrongType = await client.callTool({ name: 'check_affordability', arguments: { proposal: 200000000 } })
  assert.equal(wrongType.isError, true)
  await client.close()
  const broken = await connect({ DB: { prepare() { throw new Error('D1 down') } } })
  const down = await broken.callTool({ name: 'check_affordability', arguments: { proposal: '1' } })
  assert.equal(down.isError, true)
  assert.deepEqual(down.structuredContent, { error: 'snapshot_unavailable' })
  await broken.close()
})

test('/mcp keeps REST routes and their errors unchanged', { skip }, async () => {
  const env = database().env
  assert.equal((await worker.fetch(new Request('http://localhost/api/v1/demo', { method: 'POST' }), env)).status, 405)
  assert.equal((await worker.fetch(new Request('http://localhost/mcp/extra', { method: 'POST' }), env)).status, 405)
})
