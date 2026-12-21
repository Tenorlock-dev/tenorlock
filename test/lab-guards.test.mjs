// Isolation and scope guards for the public holder lab. Static checks of the source tree; no git.
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync, existsSync } from 'node:fs'
import { ALLOWED_HOSTS } from '../src/lab/config.ts'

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
  assert.deepEqual(files, ['0001_lab.sql'])
  const sql = text('migrations-lab/0001_lab.sql')
  assert.deepEqual([...sql.matchAll(/CREATE TABLE (\w+)/g)].map(m => m[1]), ['lab_challenge', 'lab_issue', 'lab_rpc_spend'])
  assert.match(sql, /count INTEGER NOT NULL CHECK \(count BETWEEN 0 AND 5\)/)
  assert.match(sql, /used INTEGER NOT NULL CHECK \(used BETWEEN 1 AND 200000\)/)
  for (const dir of ['migrations', 'migrations-ledger', 'migrations-control'])
    for (const f of readdirSync(dir)) assert.doesNotMatch(text(`${dir}/${f}`), /\blab_(challenge|issue|rpc_spend)\b/, `${dir}/${f}`)
})

// The files the lab may hold (erc1271 only if contract-wallet signatures are ever supported). Edits to other files
// are checked by filesystem checksums at review, not here.
const LAB_FILES = ['challenge.ts', 'config.ts', 'headers.ts', 'holder.ts', 'limits.ts', 'main.ts', 'pass.ts', 'signature.ts', 'turnstile.ts', 'verifier.ts', 'worker.ts']
const TEST_FILES = ['lab-challenge.test.mjs', 'lab-fixtures.mjs', 'lab-guards.test.mjs', 'lab-holder.test.mjs', 'lab-hv1.test.mjs', 'lab-page.test.mjs', 'lab-pass.test.mjs', 'lab-preview.test.mjs',
  'lab-signature.test.mjs', 'lab-wallet.test.mjs', 'lab-worker.test.mjs', 'lab-wrangler.test.mjs']
// The lab page's own tree (build output in lab/dist is not source and is not listed).
const PAGE_FILES = ['lab/build.mjs', 'lab/dev.mjs', 'lab/fake-node.mjs', 'lab/index.html', 'lab/preview.mjs', 'lab/preview/wallet.css',
  'lab/preview/wallet.js', 'lab/public/_headers', 'lab/public/sample.svg', 'lab/src/App.vue', 'lab/src/Holder.vue',
  'lab/src/Premium.vue', 'lab/src/Simulator.vue', 'lab/src/copy.ts', 'lab/src/env.d.ts', 'lab/src/example.ts', 'lab/src/main.ts',
  'lab/src/premium/chart.ts', 'lab/src/premium/compare.ts', 'lab/src/premium/dom.ts', 'lab/src/premium/insight.ts',
  'lab/src/premium/sample.ts', 'lab/src/premium/timeline.ts', 'lab/src/sample-alt.ts', 'lab/src/style.css', 'lab/src/turnstile.ts',
  'lab/src/wallet.ts', 'lab/tsconfig.json', 'lab/vite.config.ts']

test('LG5. static allowlist: src/lab/, migrations-lab/, lab/ and test/lab-* hold exactly the planned files, plus wrangler.lab.jsonc', () => {
  const lab = readdirSync('src/lab').sort()
  for (const f of lab) assert.ok(LAB_FILES.includes(f) || f === 'erc1271.ts', `unexpected src/lab/${f}`)
  for (const f of LAB_FILES) assert.ok(lab.includes(f), `missing src/lab/${f}`)
  if (lab.includes('signature.ts')) assert.ok(existsSync('node_modules/@noble/curves'), 'signature.ts without the approved dependency')
  assert.deepEqual(readdirSync('migrations-lab'), ['0001_lab.sql'])
  const tests = readdirSync('test').filter(f => f.startsWith('lab-')).sort()
  for (const f of tests) assert.ok(TEST_FILES.includes(f) || f === 'lab-erc1271.test.mjs', `unexpected test/${f}`)
  for (const f of TEST_FILES) assert.ok(tests.includes(f), `missing test/${f}`)
  const page = walk('lab').filter(f => !f.startsWith('lab/dist/')).sort()
  assert.deepEqual(page, [...PAGE_FILES].sort())
  assert.ok(existsSync('wrangler.lab.jsonc'))
  assert.deepEqual(readdirSync('.').filter(f => /^wrangler\.lab/.test(f)), ['wrangler.lab.jsonc'])
})
