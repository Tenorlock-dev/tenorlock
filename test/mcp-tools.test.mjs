// Milestone 2 tool layer without the MCP SDK. Dependency-free: runs on a fresh checkout with no npm install.
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { formatUnits } from '../src/core.ts'
import { tools, NOTICE } from '../src/demo-tools.ts'
import worker from '../src/worker.ts'
import { database } from '../scripts/database.mjs'

const { env } = database()
const rest = async path => (await worker.fetch(new Request('http://localhost' + path), env)).json()
// JSON round trip: node:sqlite rows have a null prototype, and the wire format is JSON anyway.
const strip = ({ notice, display, summary, ...rest }) => { assert.equal(notice, NOTICE); return JSON.parse(JSON.stringify(rest)) }

test('check_affordability equals REST for a shortfall, an exact fit and one unit over', async () => {
  for (const proposal of ['200000000', '150000000', '150000001']) {
    const result = await tools.check_affordability.run(env.DB, { proposal })
    assert.equal(result.isError, undefined)
    assert.deepEqual(strip(result.structuredContent), await rest('/api/v1/demo?proposal=' + proposal))
  }
})

test('the 200 DEMO answer explains the 50 shortfall in text', async () => {
  const result = await tools.check_affordability.run(env.DB, { proposal: '200000000' })
  const data = result.structuredContent
  assert.deepEqual([data.available, data.after, data.shortfall, data.fits], ['150000000', '-50000000', '50000000', false])
  assert.deepEqual(data.display, { unit: 'DEMO', balance: '1000', committed: '700', reserve: '150', available: '150',
    proposal: '200', after: '-50', shortfall: '50' })
  assert.equal(data.summary, result.content[0].text)
  assert.equal(result.content.length, 1)
  assert.equal(result.content[0].text, NOTICE + ' Proposal 200 DEMO does not fit: short by 50 DEMO. ' +
    'Available = balance 1000 DEMO - committed 700 DEMO (5 open obligations) - reserve 150 DEMO = 150 DEMO. ' +
    'After the proposal: -50 DEMO.')
  const fit = await tools.check_affordability.run(env.DB, { proposal: '150000000' })
  assert.match(fit.content[0].text, /Proposal 150 DEMO fits\. 0 DEMO would remain unallocated\./)
})

test('get_commitments equals the REST snapshot without a proposal', async () => {
  const result = await tools.get_commitments.run(env.DB)
  const data = strip(result.structuredContent)
  const full = await rest('/api/v1/demo')
  assert.deepEqual(data, { mode: full.mode, asset: full.asset, decimals: full.decimals, balance: full.balance,
    reserve: full.reserve, obligations: full.obligations, committed: full.committed, available: full.available })
  assert.ok(!('proposal' in data) && !('fits' in data))
  assert.match(result.content[0].text, /5 open obligations total 700 DEMO: Compute reservation 250 DEMO; .*Milestone payable 120 DEMO\. Safety reserve 150 DEMO\. .*= 150 DEMO\./)
})

test('invalid arguments, storage failure and a shortfall are three different outcomes', async () => {
  for (const proposal of [undefined, '', '0', '01', '-1', '1.5', '1e8', ' 200', '9'.repeat(37), 200000000, null, ['200']]) {
    const result = await tools.check_affordability.run(env.DB, { proposal })
    assert.equal(result.isError, true, String(proposal))
    assert.deepEqual(result.structuredContent, { error: 'invalid_proposal' })
  }
  assert.deepEqual((await tools.check_affordability.run(env.DB, undefined)).structuredContent, { error: 'invalid_proposal' })
  const broken = { prepare() { throw new Error('D1 down') } }
  for (const result of [await tools.check_affordability.run(broken, { proposal: '1' }), await tools.get_commitments.run(broken)]) {
    assert.equal(result.isError, true)
    assert.deepEqual(result.structuredContent, { error: 'snapshot_unavailable' })
    assert.doesNotMatch(result.content[0].text, /[0-9]/)
  }
  const shortfall = await tools.check_affordability.run(env.DB, { proposal: '200000000' })
  assert.equal(shortfall.isError, undefined)
})

test('both tools are annotated read-only and describe DEMO as synthetic', () => {
  for (const tool of Object.values(tools)) {
    assert.deepEqual(tool.annotations, { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false })
    assert.match(tool.description, /fictional unit, not dollars/)
    assert.match(tool.description, /Read-only/i)
  }
  assert.match(tools.check_affordability.proposalDescription, /200 DEMO is "200000000"/)
})

test('formatUnits is exact and never rounds', () => {
  const cases = [['0', 6, '0'], ['1', 6, '0.000001'], ['150000000', 6, '150'], ['-50000000', 6, '-50'],
    ['150000001', 6, '150.000001'], ['1000000000000000000', 18, '1'], ['123', 0, '123'],
    ['9'.repeat(40), 18, '9'.repeat(22) + '.' + '9'.repeat(18)]]
  for (const [value, decimals, expected] of cases) assert.equal(formatUnits(value, decimals), expected)
  for (const [value, decimals] of [['01', 6], ['-0', 6], ['1.5', 6], ['', 6], ['1', -1], ['1', 1.5], ['1', 78]])
    assert.throws(() => formatUnits(value, decimals))
})

test('the offline path never imports an MCP package', () => {
  for (const file of ['src/core.ts', 'src/demo.ts', 'src/demo-tools.ts', 'src/worker.ts']) {
    const source = readFileSync(file, 'utf8')
    assert.doesNotMatch(source, /from ['"](agents|@modelcontextprotocol|zod)/, file)
  }
  // worker.ts loads the SDK only through a dynamic import on the /mcp path.
  assert.match(readFileSync('src/worker.ts', 'utf8'), /url\.pathname === '\/mcp'\) return \(await import\('\.\/mcp\.ts'\)\)/)
})
