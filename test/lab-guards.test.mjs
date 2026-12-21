// Isolation and scope guards for the public holder lab. Static checks of the source tree; no git.
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, existsSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import { ALLOWED_HOSTS } from '../src/lab/config.ts'
import { CURVES, LAB_BUILD, LAB_PACKAGES, curvesStandIn, installed, present, without } from './packages.mjs'

const walk = dir => readdirSync(dir, {withFileTypes: true}).flatMap(e => e.isDirectory() ? walk(`${dir}/${e.name}`) : [`${dir}/${e.name}`])
const SRC = walk('src')
const LAB = SRC.filter(f => f.startsWith('src/lab/'))
const text = f => readFileSync(f, 'utf8')
const code = f => text(f).replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1')   // comments removed

// Any reference to src/lab as a path: an import, a re-export (export ... from), a dynamic import, or any string or
// template literal naming lab/ (with or without ./, ../ or src/). The public site's own static folder
// (site/public/lab/) is a different thing and is exempt.
export function labPathRefs(text) {
  return [...text.matchAll(/(?<![A-Za-z0-9_-])lab\//g)].filter(m => !text.slice(Math.max(0, m.index - 7), m.index).endsWith('public/'))
    .map(m => text.slice(Math.max(0, m.index - 20), m.index + 24).replace(/\s+/g, ' '))
}
const OUTSIDE = [...SRC.filter(f => !f.startsWith('src/lab/')), ...walk('app/src'), ...walk('scripts')].filter(f => /\.(m?[jt]s|vue|tsx?)$/.test(f))

test('LG1. nothing outside src/lab/ (src/, app/src/, scripts/) names a lab/ path in any form, re-exports included; src/lab/ directly imports only siwe, the chain helpers, app util, its own files and (signature.ts only) @noble/curves', () => {
  // The scan itself catches every spelling, shown on in-memory samples (no offending file is created).
  for (const sample of [`import { x } from '../lab/signature.ts'`, `export { x } from '../lab/signature.ts'`, `export * from "./lab/worker.ts"`,
    'const m = await import(`../lab/${name}.ts`)', `const p = 'src/lab/main.ts'`, `require('lab/pass.ts')`, `import '/lab/x.js'`])
    assert.equal(labPathRefs(sample).length, 1, sample)
  for (const sample of [`readFileSync('site/public/lab/index.html')`, `const collab/x = 1`, `'my-lab/x'`, `const label = 'lab'`])
    assert.deepEqual(labPathRefs(sample), [], sample)
  assert.ok(OUTSIDE.length > 40)
  for (const f of OUTSIDE) assert.deepEqual(labPathRefs(text(f)), [], f)
  const allowed = new Set(['../siwe.ts', '../chain/rpc.ts', '../chain/reader.ts', '../chain/keccak.ts', '../chain/address.ts', '../app/util.ts'])
  const specifiers = f => [...text(f).matchAll(/^\s*(?:import|export)\s[^'"]*?\sfrom\s*['"]([^'"]+)['"]|^\s*import\s*['"]([^'"]+)['"]/gm),
    ...text(f).matchAll(/import\(\s*['"`]([^'"`]+)['"`]\s*\)/g)].map(m => m[1] ?? m[2])
  for (const f of LAB) for (const i of specifiers(f)) {
    if (i.startsWith('./')) { assert.match(i, /^\.\/[a-z0-9]+\.ts$/, `${f}: ${i}`); continue }
    if (i.startsWith('@noble/curves')) { assert.equal(f, 'src/lab/signature.ts', `${f} imports ${i}`); continue }
    assert.ok(allowed.has(i), `${f} imports ${i}`)
  }
  for (const f of LAB) assert.doesNotMatch(text(f), /from ['"]\.\.\/core\.ts['"]|\.\.\/app\/(app|auth|store|scope|agent|mcp|budget)\.ts|\.\.\/(entitlements|membership|worker|mcp)\.ts/, f)
})

test('LG2. src/lab/ names no launchpad, price, pool, quote or swap API in code, and no host outside the allowlist', () => {
  for (const f of LAB) {
    assert.doesNotMatch(text(f), /\bpons\b/i, f)
    assert.doesNotMatch(code(f), /\b(price|prices|quote|pool|pools|swap|getReserves|slot0|creatorFee)\b/i, f)
    for (const m of text(f).matchAll(/https?:\/\/([a-z0-9.-]+)/gi)) {
      const host = m[1].toLowerCase()
      assert.ok(ALLOWED_HOSTS.includes(host) || host === '127.0.0.1', `${f}: host ${host}`)
    }
  }
  assert.deepEqual([...ALLOWED_HOSTS].sort(), ['challenges.cloudflare.com', 'robinhood-mainnet.g.alchemy.com', 'robinhood-testnet.g.alchemy.com',
    'rpc.testnet.chain.robinhood.com'])
})

test('LG3. @noble/curves is imported only by src/lab/signature.ts and, once listed, pinned to exactly 2.5.0 with the approved lockfile integrity', () => {
  for (const f of SRC.filter(f => f !== 'src/lab/signature.ts')) assert.doesNotMatch(text(f), /@noble\/curves/, f)
  const pkg = JSON.parse(text('package.json'))
  const version = pkg.dependencies?.['@noble/curves'] ?? pkg.devDependencies?.['@noble/curves']
  if (version !== undefined) assert.equal(version, '2.5.0', 'the approved exact version, no range')
  if (existsSync('src/lab/signature.ts')) assert.equal(version, '2.5.0', 'signature.ts needs the approved dependency listed')
  if (existsSync('node_modules/@noble/curves/package.json')) {
    assert.equal(JSON.parse(text('node_modules/@noble/curves/package.json')).version, '2.5.0')
    assert.equal(JSON.parse(text('node_modules/@noble/hashes/package.json')).version, '2.5.0')
  }
  const lock = JSON.parse(text('package-lock.json')).packages
  if (lock['node_modules/@noble/curves']) {
    assert.equal(lock['node_modules/@noble/curves'].integrity, 'sha512-5PmvPl+TYtKIANX9oGbLxmwjRI2LDwO4jtu5KdHZxm+jVKpRcs8BGlBj3kZjIPkYnVMyEzEzdSXHtsuhcMuidQ==')
    assert.equal(lock['node_modules/@noble/hashes'].integrity, 'sha512-SJV8dKyHXdSX3YveupF9LGoP5fzCZVsB0uC9m30zc0b3/K6yElQq4VKAaCnw06yr2/sznoE7FrBBFRVtiUi7nA==')
  }
  assert.equal(pkg.devDependencies?.['@noble/curves'], undefined, 'a runtime dependency, not a dev one')
})

test('LG4. migrations-lab/ holds only the lab tables, each counter bounded above, and no lab table appears in the other databases', () => {
  const files = readdirSync('migrations-lab')
  assert.deepEqual(files, ['0001_lab.sql', '0002_lab_status.sql'])
  // Append-only: the first migration is byte for byte the one already applied.
  assert.equal(createHash('sha256').update(readFileSync('migrations-lab/0001_lab.sql')).digest('hex'), '209de1b0c5b87519877b8b7a053fd7f99b7292084ecd387a2c7af25be359d066')
  const status = text('migrations-lab/0002_lab_status.sql')
  assert.deepEqual([...status.matchAll(/CREATE TABLE (\w+)/g)].map(m => m[1]), ['lab_status'])
  assert.doesNotMatch(status, /\b(ALTER|DROP|DELETE|UPDATE|INSERT)\b/, 'the status migration only creates its table')
  const columns = [...status.matchAll(/^\s+(\w+) (?:TEXT|INTEGER)/gm)].map(m => m[1])
  assert.deepEqual(columns, ['job', 'last_success_at', 'last_failure_at', 'consecutive_failures'])
  assert.match(status, /consecutive_failures INTEGER NOT NULL DEFAULT 0 CHECK \(consecutive_failures BETWEEN 0 AND 100000\)/)
  const sql = text('migrations-lab/0001_lab.sql')
  assert.deepEqual([...sql.matchAll(/CREATE TABLE (\w+)/g)].map(m => m[1]), ['lab_challenge', 'lab_issue', 'lab_rpc_spend'])
  assert.match(sql, /count INTEGER NOT NULL CHECK \(count BETWEEN 0 AND 5\)/)
  assert.match(sql, /used INTEGER NOT NULL CHECK \(used BETWEEN 1 AND 200000\)/)
  for (const dir of ['migrations', 'migrations-ledger', 'migrations-control'])
    for (const f of readdirSync(dir)) assert.doesNotMatch(text(`${dir}/${f}`), /\blab_(challenge|issue|rpc_spend|status)\b/, `${dir}/${f}`)
})

// The files the lab may hold (erc1271 only if contract-wallet signatures are ever supported). Edits to other files
// are checked by filesystem checksums at review, not here.
const LAB_FILES = ['challenge.ts', 'config.ts', 'headers.ts', 'holder.ts', 'health.ts', 'limits.ts', 'main.ts', 'pass.ts', 'signature.ts', 'turnstile.ts', 'verifier.ts', 'worker.ts']
const TEST_FILES = ['lab-challenge.test.mjs', 'lab-fixtures.mjs', 'lab-guards.test.mjs', 'lab-holder.test.mjs', 'lab-hv1.test.mjs', 'lab-page.test.mjs', 'lab-pass.test.mjs', 'lab-preview.test.mjs',
  'lab-signature.test.mjs', 'lab-wallet.test.mjs', 'lab-worker.test.mjs', 'lab-wrangler.test.mjs']
// The lab page's own tree (build output in lab/dist is not source and is not listed).
const PAGE_FILES = ['lab/build.mjs', 'lab/dev.mjs', 'lab/fake-node.mjs', 'lab/index.html', 'lab/preview.mjs', 'lab/preview/wallet.css',
  'lab/preview/wallet.js', 'lab/public/_headers', 'lab/public/sample.svg', 'lab/src/App.vue', 'lab/src/Holder.vue',
  'lab/src/Premium.vue', 'lab/src/Simulator.vue', 'lab/src/copy.ts', 'lab/src/env.d.ts', 'lab/src/example.ts', 'lab/src/lab-assets.ts', 'lab/src/main.ts',
  'lab/src/premium/chart.ts', 'lab/src/premium/compare.ts', 'lab/src/premium/dom.ts', 'lab/src/premium/insight.ts',
  'lab/src/premium/sample.ts', 'lab/src/premium/timeline.ts', 'lab/src/sample-alt.ts', 'lab/src/style.css', 'lab/src/turnstile.ts',
  'lab/src/wallet.ts', 'lab/tsconfig.json', 'lab/tsconfig.tools.json', 'lab/vite.config.ts', 'lab/asset-gate.ts']

const labTests = () => readdirSync('test').filter(f => f.startsWith('lab-')).sort()

test('LG5. static allowlist: src/lab/, migrations-lab/, lab/ and test/lab-* hold exactly the planned files, plus wrangler.lab.jsonc', () => {
  const lab = readdirSync('src/lab').sort()
  for (const f of lab) assert.ok(LAB_FILES.includes(f) || f === 'erc1271.ts', `unexpected src/lab/${f}`)
  for (const f of LAB_FILES) assert.ok(lab.includes(f), `missing src/lab/${f}`)
  assert.deepEqual(readdirSync('migrations-lab'), ['0001_lab.sql', '0002_lab_status.sql'])
  const tests = labTests()
  for (const f of tests) assert.ok(TEST_FILES.includes(f) || f === 'lab-erc1271.test.mjs', `unexpected test/${f}`)
  for (const f of TEST_FILES) assert.ok(tests.includes(f), `missing test/${f}`)
  // Build output (lab/dist and a build's own staging folder while it runs) is not source and is not listed. A staging
  // folder whose build is no longer running is a leftover: the next build:lab removes it, and until then this fails.
  for (const name of readdirSync('lab').filter(n => n.startsWith('.lab-build-'))) {
    const pid = Number(/^\.lab-build-([0-9]+)$/.exec(name)?.[1])
    let running = false
    try { process.kill(pid, 0); running = true } catch (error) { running = error.code === 'EPERM' }
    assert.ok(running, `lab/${name} is left over from a build that no longer runs (npm run build:lab removes it)`)
  }
  const page = walk('lab').filter(f => !/^lab\/(dist|\.lab-build-[0-9]+)\//.test(f)).sort()
  // The staging folders are ignored by git as well.
  assert.match(readFileSync('.gitignore', 'utf8'), /^lab\/\.lab-build-\*\/$/m)
  assert.deepEqual(page, [...PAGE_FILES].sort())
  assert.ok(existsSync('wrangler.lab.jsonc'))
  assert.deepEqual(readdirSync('.').filter(f => /^wrangler\.lab/.test(f)), ['wrangler.lab.jsonc'])
})

test('LG5 (installed packages). when anything is installed, every package the lab tests need is: an incomplete install fails instead of hiding tests', {skip: without(LAB_PACKAGES)}, () => {
  if (readdirSync('src/lab').includes('signature.ts')) assert.ok(existsSync('node_modules/@noble/curves'), 'signature.ts without the approved dependency')
  for (const name of LAB_PACKAGES) assert.ok(present(name), `node_modules is there but ${name} is not: the install is incomplete (run npm ci)`)
})

test('LG7. a lab test skips only by the shared rule, when nothing is installed: an incomplete install never skips, and no lab test sets its own skip or catches an import or build error', () => {
  const root = mkdtempSync(join(tmpdir(), 'lab-packages-'))
  try {
    const missing = {none: join(root, 'none'), empty: join(root, 'empty'), dangling: join(root, 'dangling'), part: join(root, 'part')}
    for (const dir of Object.values(missing)) mkdirSync(dir)
    assert.equal(without(CURVES, missing.none), '@noble/curves not installed (run npm ci)')
    assert.equal(without(LAB_BUILD, missing.none), 'vite, @vitejs/plugin-vue, vue not installed (run npm ci)')
    mkdirSync(join(missing.empty, 'node_modules'))
    symlinkSync(join(root, 'gone'), join(missing.dangling, 'node_modules'), 'dir')
    mkdirSync(join(missing.part, 'node_modules/vite'), {recursive: true})
    writeFileSync(join(missing.part, 'node_modules/vite/package.json'), '{}')
    for (const kind of ['empty', 'dangling', 'part']) {
      assert.equal(installed(missing[kind]), true, kind)
      assert.equal(without(CURVES, missing[kind]), false, `${kind}: the test runs, and fails`)
      assert.equal(present(CURVES, missing[kind]), false, kind)
      assert.equal(curvesStandIn(missing[kind]), false, `${kind}: no stand-in`)
    }
    assert.equal(present('vite', missing.part), true)
  } finally { rmSync(root, {recursive: true, force: true}) }
  // In a lab test the word skip (or todo) may appear only as the shared rule's own value: `const x = without(...)` on a
  // line of its own, and `{skip: x}`, `{skip}` or `{skip: without(...)}`. Any other use is refused, whatever it is called on.
  const badSkips = source => {
    const names = [...source.matchAll(/^const (\w+) = without\([^()\n]*\)$/gm)].map(m => m[1])
    const rest = source.replace(/^const \w+ = without\([^()\n]*\)$/gm, '').replace(/\{skip: without\([^()\n]*\)\}/g, '{}')
      .replace(/\{skip(?:: (\w+))?\}/g, (all, name = 'skip') => names.includes(name) ? '{}' : all).replace(/= skip \? null : await import\(/g, '')
    return [...rest.matchAll(/.*\b(?:skip\w*|todo)\b.*/gi)].map(m => m[0].trim())
  }
  // Nor may an error of an import or a build be caught, which is how such an error would turn into a skip.
  const caught = source => /\btry\s*\{(?:(?!\}\s*(?:catch|finally)\b)[\s\S])*?(?:\bimport\s*\(|\brequire\s*\(|build\.mjs)[\s\S]*?\}\s*catch\b|\bimport\s*\([^()\n]*\)\s*\)?\s*\.\s*(?:catch|then)\b/.test(source)
  for (const sample of [`const skip = without('a')\ntest('x', {skip}, f)`, `const noBuild = without(['a', 'b'])\ntest('x', {skip: noBuild}, f)`, `test('x', {skip: without(A)}, f)`])
    assert.deepEqual(badSkips(sample), [], sample)
  for (const sample of [`test('x', {skip: !noble}, f)`, `const skip = without(A) || !noble`, `const noBuild = without(A)\ntest('x', {timeout: 9, skip: noBuild || 1}, f)`,
    `const skip = noble ? false : 'not there'`, `test('x', {skip: without(A) || !noble}, f)`, `test('x', c => c.skip('no build'))`, `test.skip('x', f)`,
    `import { skip as later } from 'node:test'`, `test('x', {skip: missing}, f)`, `test('x', {todo: true}, f)`, `t.todo()`]) assert.notDeepEqual(badSkips(sample), [], sample)
  for (const sample of [`try { noble = await import('x') } catch { }`, `try { a() ; b = await import('x')\n} catch (e) { }`, `try { b = require('x') } catch { }`,
    `const m = await import('x').catch(() => null)`, `const m = await (import('x')).catch(() => null)`]) assert.ok(caught(sample), sample)
  assert.equal(caught(`const m = await import('x')\ntry { m.a() } finally { b() }`), false)
  const files = labTests()
  assert.ok(files.length >= TEST_FILES.length)
  for (const f of files.filter(f => f !== 'lab-guards.test.mjs')) {
    const source = code(`test/${f}`)
    assert.deepEqual(badSkips(source), [], `${f} decides a skip by itself`)
    assert.ok(!caught(source), `${f} catches an error of an import or a build`)
  }
})

test('LG6. committed lab text carries no internal planning label, working-notes path or em dash: every lab source, page, build, deploy, migration and test file', () => {
  // Assembled from parts so this file does not match itself.
  const LABELS = new RegExp(['\\b(T' + 'L[0-9]+', 'H' + 'V1', 'C' + 'L[0-9]+', 'D[0-9]{2,3}', 'D' + 'S-[0-9]+', 'T4' + '-8)\\b', 'Pi' + 'lot', 'do' + 'cs/', '\\bP' + 'M\\b'].join('|'))
  for (const sample of ['T' + 'L6 item', 'see ' + 'do' + 'cs/x.md', 'D' + '108', 'P' + 'M asked']) assert.match(sample, LABELS, sample)
  for (const sample of ['LC12', 'LG4', 'HV-T27', '12 units', 'D1 database']) assert.doesNotMatch(sample, LABELS, sample)
  const files = [...PAGE_FILES, ...readdirSync('src/lab').map(f => `src/lab/${f}`), 'src/assets.ts', ...readdirSync('migrations-lab').map(f => `migrations-lab/${f}`),
    ...readdirSync('deploy').filter(f => f.startsWith('lab')).map(f => `deploy/${f}`), ...labTests().map(f => `test/${f}`), 'test/packages.mjs', 'wrangler.lab.jsonc']
  assert.ok(files.includes('lab/asset-gate.ts') && files.includes('deploy/lab-values.mjs') && files.includes('deploy/lab.production.template.jsonc'))
  for (const f of files) {
    const text = readFileSync(f, 'utf8')
    assert.doesNotMatch(text, LABELS, f)
    assert.ok(!text.includes('\u2014'), `${f} has an em dash`)
  }
})
