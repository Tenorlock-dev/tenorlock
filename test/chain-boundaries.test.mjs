// Which part of the program can reach which other part, followed through every import, not only the first one.
// Types count as well: a file that needs only a type of another part still depends on it.
import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { posix } from 'node:path'

const root = new URL('../', import.meta.url)
const text = f => readFileSync(new URL(f, root), 'utf8')
const folder = dir => readdirSync(new URL(dir, root)).filter(f => /\.ts$/.test(f)).map(f => `${dir}/${f}`)

// Every module a source text names: import, export from, import for its effect only, dynamic import and require.
export function named(source) {
  const code = source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
  const dynamic = [...code.matchAll(/\b(?:import|require)\s*\(\s*([^)]*)\)/g)].map(m => /^(['"`])([^'"`$]+)\1\s*$/.exec(m[1])?.[2] ?? '(computed)')
  return [...[...code.matchAll(/^\s*(?:import|export)\b[^'"`;()]*?\bfrom\s*['"]([^'"]+)['"]/gm), ...code.matchAll(/^\s*import\s*['"]([^'"]+)['"]/gm)].map(m => m[1]), ...dynamic]
}
function reach(...starts) {
  const seen = new Set(), queue = [...starts]
  while (queue.length) {
    const file = queue.pop()
    if (seen.has(file)) continue
    seen.add(file)
    for (const name of named(text(file))) {
      assert.notEqual(name, '(computed)', `${file}: an import whose target cannot be read`)
      if (!name.startsWith('.')) { seen.add(name); continue }
      const target = posix.join(posix.dirname(file), name)
      assert.ok(existsSync(new URL(target, root)), `${file} names ${target}, which does not exist`)
      queue.push(target)
    }
  }
  return [...seen].sort()
}
const none = (files, pattern, why) => assert.deepEqual(files.filter(f => pattern.test(f)), [], why)
const ACCESS = /^src\/(entitlements|membership|siwe)\.ts$|^src\/lab\//

test('BD1. the search finds every spelling of an import and stops at one it cannot read', () => {
  assert.deepEqual(named(`import a from './a.ts'\nimport {\n  b,\n  type C\n} from "./b.ts"\nimport type { D } from './d.ts'\nexport * from './e.ts'\nexport { f } from './f.ts'\nimport './g.ts'
const h = await import('./h.ts')\nrequire("./i.ts")\n// import x from './no.ts'\n/* import './no.ts' */`).sort(), ['./a.ts', './b.ts', './d.ts', './e.ts', './f.ts', './g.ts', './h.ts', './i.ts'])
  for (const hidden of ['import(name)', 'await import(`./${name}.ts`)', "import('./a' + b)"]) assert.deepEqual(named(hidden), ['(computed)'], hidden)
})

test('BD2. the rules, the records and the what-if figures reach nothing but the engine and each other', () => {
  const engine = ['src/assets.ts', 'src/core.ts']
  assert.deepEqual(reach('src/core.ts'), engine)
  assert.deepEqual(reach('src/claims.ts'), ['src/claims.ts', ...engine].sort())
  assert.deepEqual(reach('src/repeats.ts'), ['src/claims.ts', ...engine, 'src/repeats.ts'].sort())
  assert.deepEqual(reach('src/records.ts'), ['src/claims.ts', ...engine, 'src/records.ts', 'src/repeats.ts'].sort())
  assert.deepEqual(reach('src/scenarios.ts'), ['src/claims.ts', ...engine, 'src/scenarios.ts'].sort())
})

test('BD3. the shared balance reader knows no asset, no user and no part that uses it', () => {
  assert.deepEqual(reach('src/chain/balance.ts'), ['src/chain/balance.ts', 'src/chain/networks.ts', 'src/chain/rpc.ts'])
  assert.doesNotMatch(text('src/chain/balance.ts'), /\bfetch\s*\(|https?:|process\.|\benv\b/, 'it opens no connection of its own and names no host')
})

test('BD4. the holder check reaches no records, no register and no plan', () => {
  const files = reach(...folder('src/lab'))
  none(files, /^src\/(claims|records|scenarios|import|csv|entitlements|membership|demo|demo-tools|mcp|worker)\.ts$|^src\/(local-mcp|public-mcp|checkpoint|recovery)\/|^app\//, 'holder check')
  none(files.filter(f => f !== 'src/app/util.ts'), /^src\/app\//, 'holder check')
})

test('BD5. the tools for AI apps reach no holder check, no plan and no sign-in', () => {
  const local = existsSync(new URL('src/local-mcp', root)) ? folder('src/local-mcp') : []
  const files = reach('packages/mcp/main.ts', ...local, ...folder('src/public-mcp'))
  none(files, ACCESS, 'tools for AI apps')
  none(files, /^src\/app\/|^app\//, 'tools for AI apps')
  // Of the chain they reach the shared reader, the address check and the transport, but not the reader of the hosted app or a signature.
  assert.deepEqual(files.filter(f => f.startsWith('src/chain/')), ['src/chain/address.ts', 'src/chain/balance.ts', 'src/chain/keccak.ts', 'src/chain/networks.ts', 'src/chain/rpc.ts', 'src/chain/transfers.ts'])
})

test('BD7. one file of the tools for AI apps opens connections, and check_payment reaches no network at all', () => {
  const files = reach('packages/mcp/main.ts', ...folder('src/local-mcp')).filter(f => /\.ts$/.test(f) && f !== 'src/chain/rpc.ts')      // the transport is given its connection
  assert.ok(files.includes('src/public-mcp/check-payment.ts') && files.includes('src/chain/balance.ts'))
  assert.doesNotMatch(text('src/chain/rpc.ts'), /(?<![.\w])fetch\s*\(/)
  const network = /\bfetch\b|\bWebSocket\b|\bEventSource\b|\bXMLHttpRequest\b|['"](?:node:)?(?:net|dns|http|https|http2|tls|dgram|child_process|worker_threads|inspector)(?:\/promises)?['"]/
  for (const planted of ['await fetch(x)', "import 'node:http'", "from 'net'", 'new WebSocket(x)', "from 'node:dns/promises'"]) assert.match(planted, network)
  assert.deepEqual(files.filter(f => network.test(text(f))), ['src/local-mcp/network.ts'])
  assert.deepEqual(folder('src/local-mcp').filter(f => named(text(f)).some(n => /chain\/rpc\.ts$/.test(n))), ['src/local-mcp/network.ts'])
  assert.deepEqual(named(text('src/local-mcp/networks.ts')), ['../chain/balance.ts'], 'the table is data')
  none(reach(...folder('src/public-mcp')), /^src\/(chain|local-mcp)\//, 'check_payment')
})

test('BD6. plans are read by the hosted app only, and the figures never ask for one', () => {
  for (const f of ['src/core.ts', 'src/claims.ts', 'src/records.ts', 'src/scenarios.ts', 'src/import.ts', 'src/app/register.ts', 'src/app/receipt.ts', 'src/app/agent.ts', 'src/app/observe.ts'])
    none(reach(f), ACCESS, f)
})
