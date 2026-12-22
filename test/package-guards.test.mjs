// The rule for tests that need an installed package (test/packages.mjs), checked for every test file: with nothing
// installed they skip with a reason naming the packages; with anything installed they run, and a missing or broken
// package fails. No test decides that by trying an import, which would hide a broken install or a broken module.
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { TEST_PACKAGES, catchesImport, ownSkips, present, without } from './packages.mjs'

const dir = new URL('./', import.meta.url)
const code = f => readFileSync(new URL(f, dir), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1')   // comments removed
// The rule itself and the two files that hold samples of what it refuses.
const RULE = ['packages.mjs', 'package-guards.test.mjs', 'lab-guards.test.mjs']
const FILES = readdirSync(dir, {recursive: true}).filter(f => f.endsWith('.mjs') && !RULE.includes(f)).sort()
// The pieces that use the word for something other than a package, or join such a reason with the shared rule, exactly as
// written.
const ALLOWED = {
  'app-chain.test.mjs': ['skipped_reason'],
  'app-rpc-budget.test.mjs': ['skipped_reason'],
  'agent-curl.test.mjs': [`const skip = CURL && BASH ? false : 'curl or bash is not installed'\n`, 'const mcpSkip = skip || without(MCP_ROUTE)\n', '{skip}', '{skip: mcpSkip}'],
  'attention.test.mjs': [`group, 'todo')`, `['todo', 'unchecked', 'upcoming', 'info']`],
  'dashboard.test.mjs': ['skipToMain'],
  'design-tokens.test.mjs': [`{skip: siteShared.length ? false : 'no website copy in the shared names'}`],
  'onboarding.test.mjs': ['skipped_reason'],
  'outcomes.test.mjs': ['skipped_reason', `'skipped'`]
}
// Asking the disk or the resolver about a package, other than through the rule.
const asksItself = source => /\b(?:existsSync|statSync|lstatSync|accessSync|access|stat)\((?:[^()]|\((?:[^()]*\))?)*?node_modules|\bcreateRequire\b|\btry\s*\{[^}]*import\.meta\.resolve|\bimport\s*\{[^}]*\b(?:present|installed)\b[^}]*\}\s*from\s*['"]\.{1,2}\/packages\.mjs['"]|\*\s*as\s+\w+\s+from\s*['"]\.{1,2}\/packages\.mjs|\bimport\s*\(\s*['"]\.{1,2}\/packages\.mjs/.test(source)
// The packages a file loads by name.
const packagesOf = source => [...source.matchAll(/(?:\bimport\s*\(\s*|^(?:import|export)\s[^'"`;=()]*|\b(?:require(?:\.resolve)?|import\.meta\.resolve)\(\s*)['"]((?:@[\w.-]+\/)?[\w-][\w.-]*)(?:\/[^'"]*)?['"]/gm)].map(m => m[1]).filter(name => !name.startsWith('node:'))

test('PG1. when anything is installed, every package the tests need is: an incomplete install fails instead of hiding tests', {skip: without(TEST_PACKAGES)}, () => {
  for (const name of TEST_PACKAGES) assert.ok(present(name), `node_modules is there but ${name} is not: the install is incomplete (run npm ci)`)
})

test('PG2. every test file skips for a package only by the shared rule, and none catches an import or build error', () => {
  for (const sample of [`let sdk\ntry { sdk = await import('x') } catch { sdk = null }`, `let no = false\ntry { await import('x'); await import('y') } catch { no = 'x not installed' }`,
    `if (!skip) { try { await import('x') } catch { later = 'x not installed' } }`,
    `const [sdk] = await Promise.allSettled([import('x')])`, `await Promise.all([import('x'), import('y')]).catch(() => [])`, `await import(url(out).href).catch(() => null)`,
    `const no = await import('x').then(() => false, () => 'x not installed')`, `const load = () => import('x')\ntry { x = await load() } catch { x = null }`,
    `try { try { a() } catch { } x = await import('x') } catch { x = null }`, String.raw`try { a.match(/\{/); x = await import('x') } catch { x = null }`,
    `const x = await import('x')\n  .then(m => m.default)\n  .catch(() => null)`, `const x = await import('x').then(m => {\n  return m.a\n}).catch(() => null)`,
    `try {\n  assert.match(css, /a[^}]+/)\n  x = await import('x')\n} catch { x = null }`, `await Promise.allSettled([\n  import('x'),\n  import('y')\n])`,
    `try {\n  const { a } = await import('x')\n  try { b = await a() } finally { c() }\n  assert.match(b, /d\\{[^}]*e/)\n} catch { b = null }`,
    `const x = await import('x').then(m => /\\{[^}]+\\}/.exec(m.css)[0], () => null)`, `const x = await import('x').then(m => m.a + '(', () => null)`]) assert.ok(catchesImport(sample), sample)
  for (const sample of [`try { a = await import('x') } finally { b() }\ntry { JSON.parse('{') } catch { bad = true }`, `const load = () => import('x').then(m => m.default)`,
    `const x = await import('x').then(m => m.a + ', ')`, `const x = await import('x').then(\n  m => m.default,\n)`,
    `const { f } = await import('./x.ts'); const error = await f().catch(e => e)`, `const load = () => import('./x.ts')\ntry { await store.load() } catch (e) { error = e }`])
    assert.equal(catchesImport(sample), false, sample)
  for (const sample of [`const skip = sdk ? false : 'x not installed'`, `test('a skip', {skip: vueSkip}, f)`, `const vueSkip = without(VUE) || late\ntest('x', {skip: vueSkip}, f)`,
    `let vueSkip = without(VUE)\ntest('x', {skip: vueSkip}, f)`,
    `const skipSigning = !noble\nif (skipSigning) return`, `test('x', skipUnless(vue), f)`,
    `const skip = without(VUE)\n  || late\ntest('x', {skip}, f)`]) assert.notDeepEqual(ownSkips(sample), [], sample)
  for (const sample of [`const vueSkip = without(VUE)\ntest('a page cannot skip a step', {skip: vueSkip}, f)`, `const skip = without([A, ...B])\ntest('x', { skip }, f)`,
    `const skip = without([\n  A, ...B\n]) \ntest('x', {skip}, f)`])
    assert.deepEqual(ownSkips(sample), [], sample)
  for (const sample of [`if (!existsSync('node_modules/vue')) return`, `import { present, without } from './packages.mjs'`, `import * as rule from './packages.mjs'`,
    `const {present} = await import('./packages.mjs')`, `const require = createRequire(import.meta.url)`, `try { import.meta.resolve('vue') } catch { no = true }`,
    `await access(new URL(\n  '../node_modules/vue', import.meta.url))`,
    `if (!existsSync(join(ROOT, 'node_modules', 'vue'))) return`]) assert.ok(asksItself(sample), sample)
  assert.ok(!asksItself(`assert.ok(existsSync('lab/dist'))\nconst outside = ['node_modules', '.git']`))
  assert.ok(FILES.length > 80 && Object.keys(ALLOWED).every(f => FILES.includes(f)), `${FILES.length} files`)
  for (const f of FILES) {
    const source = code(f)
    for (const piece of ALLOWED[f] ?? []) assert.ok(source.includes(piece), `${f} no longer has the allowed piece ${piece.trim()}`)
    assert.deepEqual(ownSkips(source, ALLOWED[f]), [], `${f} decides a skip by itself. Use const x = without(...) with {skip: x}, or list a piece about something else in ALLOWED`)
    assert.equal(catchesImport(source), false, `${f} catches an error of an import or a build`)
    assert.ok(!asksItself(source), `${f} looks for a package by itself`)
  }
  assert.equal(catchesImport(code('packages.mjs')), false, 'the shared rule itself asks only the disk')
})

test('PG3. every package a test file loads by name is on the list that PG1 checks', () => {
  assert.deepEqual(packagesOf(`import a from 'node:fs'\nimport { b } from '@x/y/z.js'\nconst c = await import('vue/compiler-sfc')\nimport d from './e.mjs'\nimport {\n  f\n} from 'g'\nexport { h } from 'i/j'\nconst k = Promise.resolve('l')`), ['@x/y', 'vue', 'g', 'i'])
  const loaded = FILES.flatMap(f => packagesOf(code(f)).map(name => [f, name]))
  assert.ok(new Set(loaded.map(([, name]) => name)).size >= 5, 'the scan finds the packages')
  for (const [f, name] of loaded) assert.ok(TEST_PACKAGES.includes(name), `${f} loads ${name}, which is not in TEST_PACKAGES`)
})
