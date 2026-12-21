// The holder lab page (free simulator, comparison, timeline and export): the build keeps gated code out of the public bundle, the page loads
// nothing from elsewhere, the draft copy keeps its rules, and the free simulator has no network code. Builds the
// page into a temporary folder with lab/build.mjs (local Vite, no network); with nothing installed, only the tests of
// that build skip.
import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, posix } from 'node:path'
import { LAB_BUILD, without } from './packages.mjs'

const out = mkdtempSync(join(tmpdir(), 'lab-build-'))
const noBuild = without(LAB_BUILD)
const built = noBuild ? null : spawnSync(process.execPath, ['lab/build.mjs', out], {encoding: 'utf8', env: {...process.env, NO_COLOR: '1'}})
test.after(() => rmSync(out, {recursive: true, force: true}))
const read = p => readFileSync(p, 'utf8')
// Source without comments (// line comments, /* */ blocks and <!-- --> in templates).
const code = p => read(p).replace(/\/\*[\s\S]*?\*\//g, '').replace(/<!--[\s\S]*?-->/g, '').replace(/(^|[^:'"`])\/\/.*$/gm, '$1')
// What a reader sees: string literals in .ts files, the template part of .vue files, all of index.html.
const shown = p => p.endsWith('.html') ? read(p) : p.endsWith('.vue') ? (/<template>([\s\S]*)<\/template>/.exec(read(p)) ?? ['', ''])[1]
  : [...code(p).matchAll(/'((?:[^'\\\n]|\\.)*)'|`((?:[^`\\]|\\.)*)`/g)].map(m => m[1] ?? m[2]).join('\n')
const walk = dir => readdirSync(dir, {withFileTypes: true}).flatMap(e => e.isDirectory() ? walk(`${dir}/${e.name}`) : [`${dir}/${e.name}`])
const SRC = walk('lab/src')
const publicFiles = () => [join(out, 'index.html'), ...readdirSync(join(out, 'assets')).map(f => join(out, 'assets', f))]
const GATED_MARKERS = ['tenorlock-lab-gated', 'delta_available', 'left_after', 'scenario-lab.csv', 'Export CSV', 'Balance falls']

test('LB1. the build puts the gated modules only under premium/, as lower-case single files, and none of their code in the public bundle', {skip: noBuild}, () => {
  assert.equal(built.status, 0, built.stderr)
  assert.deepEqual(readdirSync(join(out, 'premium')).sort(), ['compare.js', 'timeline.js'])
  const pub = publicFiles().map(read).join('\n')
  for (const m of GATED_MARKERS) assert.ok(!pub.includes(m), `public bundle holds ${m}`)
  const compare = read(join(out, 'premium/compare.js')), timeline = read(join(out, 'premium/timeline.js'))
  assert.ok(compare.includes('tenorlock-lab-gated:compare') && compare.includes('delta_available'))
  assert.ok(timeline.includes('tenorlock-lab-gated:timeline') && timeline.includes('left_after') && timeline.includes('scenario-lab.csv'))
  for (const f of readdirSync(join(out, 'premium'))) assert.equal(f, f.toLowerCase())
  // The page refers to them only as URLs loaded later.
  assert.ok(pub.includes('/premium/compare.js') && pub.includes('/premium/timeline.js'))
  for (const p of [compare, timeline]) assert.doesNotMatch(p, /^import\s|from\s*["']/m, 'gated modules are self-contained')
})

test('LB2. the page has no inline script or style, no eval, no data: URL, and names no outside origin except the Turnstile widget', {skip: noBuild}, () => {
  const html = read(join(out, 'index.html'))
  assert.doesNotMatch(html, /<script(?![^>]*\bsrc=)[^>]*>/i)
  assert.doesNotMatch(html, /<style|\sstyle=|\son[a-z]+=/i)
  const all = [...publicFiles(), join(out, 'premium/compare.js'), join(out, 'premium/timeline.js')].map(read).join('\n')
  assert.doesNotMatch(all, /\beval\(|new Function\(|data:(image|text|application)/)
  const origins = new Set([...all.matchAll(/https?:\/\/[a-z0-9.-]+/gi)].map(m => m[0].toLowerCase()))
  // Only the Turnstile widget is ever loaded. The other two are inert strings inside the Vue runtime (an SVG
  // namespace and the error-reference link in its messages); nothing fetches them, and the CSP would refuse it.
  for (const o of origins) assert.ok(['https://challenges.cloudflare.com', 'http://www.w3.org', 'https://vuejs.org'].includes(o), `outside origin ${o}`)
  assert.doesNotMatch(all, /(src|href)\s*[:=]\s*["'`]https?:\/\/(?!challenges\.cloudflare\.com)/)
  assert.deepEqual(readdirSync(out).sort(), ['_headers', 'assets', 'index.html', 'premium', 'sample.svg'])
})

const FORBIDDEN = /\b(metamask|coinbase|rabby|rainbow|phantom|trust ?wallet|ledger|trezor|walletconnect|zerion|okx|binance|uniswap|robinhood|pons|usdg|usdc|usdt|eth|ether|bitcoin|btc|audit(ed|s)?|partner(s|ship)?|buy|buying|invest(ment|ing)?|profit|guarantee[ds]?|yield|returns)\b/i
const COPY_FILES = SRC.filter(f => /\/(copy\.ts|[A-Z][A-Za-z]+\.vue)$/.test(f) || f.includes('/premium/')).concat('lab/index.html')
test('LB3. the draft copy: no wallet brand, venue, token name or ticker, no audit, partnership or buying claim; finality stated; placeholders marked', () => {
  const text = COPY_FILES.map(shown).join('\n')
  assert.ok(text.length > 3000, 'copy extracted')
  // The one approved disclaimer that names a forbidden word is removed only when it is a whole string, never a part.
  const NOT_A_BENEFIT = 'Holding gives no share, profit, vote or special treatment, and changes no figure.'
  const strip = t => t.split('\n').filter(line => line !== NOT_A_BENEFIT).join('\n')
  assert.ok(text.split('\n').includes(NOT_A_BENEFIT), 'not-a-benefit line present')
  for (const f of COPY_FILES) assert.doesNotMatch(strip(shown(f)), FORBIDDEN, f)
  assert.match(text, /A recent transfer counts only once it is finalized/)
  assert.doesNotMatch(text, /recent purchase/)
  assert.match(text, /\[Draft wording, pending the final copy and legal review\]/)
  assert.match(text, /\[name pending\]/)
  for (const p of ['[Token and risk disclosure pending legal review]', '[Contract identification pending]', '[Privacy page link pending]',
    '[How holders get the token: wording pending]', '[fact pending: provider name]',
    '[fact pending: network and chain ID]', '[fact pending: address]']) assert.ok(text.includes(p), p)
  // The privacy short form names both legs (the lab server first) and never claims the address is not stored.
  assert.ok(text.includes('To check a holding, your wallet address is sent to TENORLOCK\'s lab server, which prepares the message you sign, and after you sign, to [fact pending: provider name], the blockchain data provider that reads the balance. TENORLOCK keeps a keyed code made from the address, not the address itself, and an hourly cleanup deletes it from the third day after the check. Details: [privacy page link].'))
  assert.ok(text.includes('A successful check sets one strictly necessary cookie for at most a day. It carries the keyed code, never your address, and unlocks these features in this browser and nothing else.'))
  assert.doesNotMatch(text, /does not store your (wallet )?address/i)
  // The site links stay markers until the site's address is decided: no guessed URL.
  assert.match(code('lab/src/copy.ts'), /export const SITE_ORIGIN = ''\n/)
  assert.ok(text.includes('Signing grants no permission to spend or move anything.'))
  assert.ok(text.includes('TENORLOCK never asks for your recovery phrase or private key.'))
  assert.ok(text.includes('The simulator runs in this browser: the numbers you type are not sent anywhere.'))
  assert.doesNotMatch(text, /costs nothing|We keep no wallet address|nothing you enter is sent/)
  // The holder section renders the placeholders and the safety line.
  const holder = read('lab/src/Holder.vue')
  assert.match(holder, /T\.placeholders/)
  assert.match(holder, /T\.safety/)
  assert.match(holder, /T\.privacy/)
  for (const s of ['T.links', 'T.notBenefit', 'T.identity', ':href="SITE_ORIGIN + l.path"']) assert.ok(holder.includes(s), s)
  assert.doesNotMatch(text, /\u2014/, 'no em dash')
  assert.doesNotMatch(text, /\bD[0-9]{2,3}\b|docs\//, 'no decision numbers or plan paths')
})

test('LB4. the free simulator makes no network call and needs no wallet; the wallet code asks for no chain switch, transaction, key or phrase', () => {
  for (const f of ['lab/src/Simulator.vue', 'lab/src/example.ts', 'lab/src/App.vue'])
    assert.doesNotMatch(code(f), /fetch\(|XMLHttpRequest|WebSocket|sendBeacon|EventSource|document\.cookie|localStorage|sessionStorage/, f)
  // The words "recovery phrase" and "private key" may appear only as display strings in copy.ts (the safety line);
  // anywhere else, and in copy.ts outside its string literals, they are refused.
  const noStrings = p => code(p).replace(/'(?:[^'\\\n]|\\.)*'|`(?:[^`\\]|\\.)*`/g, "''")
  for (const f of SRC) {
    const scanned = f === 'lab/src/copy.ts' ? noStrings(f) : code(f)
    assert.doesNotMatch(scanned, /wallet_switchEthereumChain|wallet_addEthereumChain|eth_sendTransaction|eth_signTypedData|['"]eth_sign['"]|privateKey|private key|mnemonic|seed phrase|recovery phrase/i, f)
    assert.doesNotMatch(code(f), /innerHTML|outerHTML|insertAdjacentHTML|v-html|document\.write/, f)
    assert.doesNotMatch(code(f), /localStorage|sessionStorage|indexedDB|document\.cookie/, f)
  }
  assert.match(read('lab/src/copy.ts'), /recovery phrase or private key/)
  // The simulator reuses the dashboard's engine by import, never a copy.
  assert.match(read('lab/src/Simulator.vue'), /from '\.\.\/\.\.\/app\/src\/lib\/scenarios\.ts'/)
  assert.match(read('lab/src/example.ts'), /from '\.\.\/\.\.\/app\/src\/lib\/amounts\.ts'/)
})

test('LB5. the look: design tokens copied (same values) from the coming-soon stylesheet, nothing imported across trees', () => {
  const tokens = css => Object.fromEntries([...css.matchAll(/^\s*(--[a-z-]+):\s*([^;]+);/gm)].map(m => [m[1], m[2].trim()]))
  const lab = tokens(read('lab/src/style.css')), site = tokens(read('coming-soon/public/assets/site.css'))
  assert.ok(Object.keys(lab).length >= 10)
  for (const [k, v] of Object.entries(lab)) assert.equal(v, site[k], k)
  for (const f of SRC) assert.doesNotMatch(code(f), /coming-soon|site\/|@import|url\(/, f)
  assert.doesNotMatch(code('lab/vite.config.ts') + code('lab/build.mjs'), /coming-soon|site\//)
})

test('LB6. from app/, the lab imports only app/src/lib/scenarios.ts and app/src/lib/amounts.ts (read-only); nothing else crosses trees', () => {
  const ALLOWED = new Set(['app/src/lib/scenarios.ts', 'app/src/lib/amounts.ts', 'src/core.ts', 'src/assets.ts'])
  // src/assets.ts only for its type: the lab's own registry mirrors its shape, and nothing else of it is imported.
  // Any mention of that module as a specifier (an import or re-export over any number of lines, or a dynamic import)
  // counts, and the only one allowed is the single type import in lab/src/lab-assets.ts.
  // Quotes of every kind count, backticks included; the patterns are checked on samples first.
  const ASSETS_SPEC = /['"`][^'"`]*src\/assets(\.ts)?['"`]/g
  const SPEC = /(?:from|import)\s*\(?\s*['"`]([^'"`]+)['"`]/g
  for (const sample of ["import { ASSETS } from '../../src/assets.ts'", 'export { ASSETS } from "../../src/assets.ts"', 'await import(`../../src/assets.ts`)',
    "import {\n  ASSETS\n} from '../../src/assets'"]) assert.equal([...sample.matchAll(ASSETS_SPEC)].length, 1, sample)
  assert.deepEqual([...'const m = await import(`../../src/core.ts`)'.matchAll(SPEC)].map(m => m[1]), ['../../src/core.ts'])
  // Every dynamic import is one of the gated URL forms: nothing computed from a path can be loaded.
  for (const f of SRC) {
    const all = [...code(f).matchAll(/\bimport\s*\(/g)].length
    // code() has already dropped the bundler hint comment, so the gated form is import(COMPARE_URL) or import(TIMELINE_URL).
    const gated = [...code(f).matchAll(/import\(\s*(?:\/\*[^*]*\*\/\s*)?(COMPARE|TIMELINE)_URL\s*\)/g)].length
    assert.equal(all, gated, `${f} has a dynamic import other than the gated URLs`)
  }
  // Every string literal in the raw text (comments included, so nothing code() drops can hide one) that resolves to
  // the registry counts, whatever its spelling ('./', '//', with or without .ts); a glob import is never allowed.
  const resolvesToRegistry = (f, spec) => /^src\/assets(\.ts)?$/.test(posix.normalize(posix.join(posix.dirname(f), spec)))
  for (const [spec, hit] of [['../../src/assets.ts', true], ['../../src/./assets.ts', true], ['../../src//assets.ts', true], ['../../src/assets', true],
    ['../../src/core.ts', false], ['./lab-assets.ts', false]]) assert.equal(resolvesToRegistry('lab/src/lab-assets.ts', spec), hit, spec)
  for (const f of SRC) {
    assert.doesNotMatch(read(f), /import\.meta\.glob/, `${f} uses a glob import`)
    const uses = [...read(f).matchAll(/['"`]([^'"`\n]+)['"`]/g)].filter(m => resolvesToRegistry(f, m[1])).length
    if (f !== 'lab/src/lab-assets.ts') { assert.equal(uses, 0, `${f} imports src/assets.ts`); continue }
    assert.equal(uses, 1)
    assert.match(code(f), /^import type \{ Asset \} from '\.\.\/\.\.\/src\/assets\.ts'$/m)
  }
  const seen = new Set()
  for (const f of SRC) for (const m of code(f).matchAll(SPEC)) {
    const spec = m[1]
    if (!spec.startsWith('.')) { assert.ok(['vue'].includes(spec), `${f} imports package ${spec}`); continue }
    const target = join(f, '..', spec).replace(/\\/g, '/')
    if (target.startsWith('lab/')) continue
    assert.ok(ALLOWED.has(target), `${f} imports ${target}`)
    seen.add(target)
  }
  assert.deepEqual([...seen].sort(), [...ALLOWED].sort())
  // Dynamic imports load only the gated URLs: exactly the two, both in Premium.vue (this check matched nothing before,
  // because code() drops the bundler hint comment its pattern required).
  const dynamic = SRC.flatMap(f => [...code(f).matchAll(/import\(\s*(?:\/\*[^*]*\*\/\s*)?([A-Za-z_$][\w$]*)\s*\)/g)].map(m => [f, m[1]]))
  assert.deepEqual(dynamic, [['lab/src/Premium.vue', 'COMPARE_URL'], ['lab/src/Premium.vue', 'TIMELINE_URL']])
  assert.match(read('lab/src/Premium.vue'), /import\(\/\* @vite-ignore \*\/ COMPARE_URL\), import\(\/\* @vite-ignore \*\/ TIMELINE_URL\)/)
})

test('LB7. what the visitor can see or download names no asset or ticker: every amount message and both exports', async () => {
  const { buildInput, labAmount, UNIT_LABEL } = await import('../lab/src/example.ts')
  const { AMOUNT_TEXT, EXPORT_NOTICE, SIMULATOR } = await import('../lab/src/copy.ts')
  const { labCsv, labJson } = await import('../lab/src/premium/timeline.ts')
  for (const [code, text] of Object.entries(AMOUNT_TEXT)) assert.doesNotMatch(text, FORBIDDEN, code)
  // Each engine refusal maps to the lab's own text.
  for (const [typed, code] of [['1.1234567', 'excess_precision'], ['-5', 'signed_amount'], ['1e5', 'exponent_not_allowed'],
    ['1,000', 'ambiguous_separator'], ['abc', 'invalid_amount'], ['9'.repeat(90), 'amount_out_of_range']]) {
    const r = labAmount(typed)
    assert.deepEqual([r.ok, r.code, r.message], [false, code, AMOUNT_TEXT[code]], typed)
  }
  const form = {balance: '5000', reserve: '500', planned: '1000', fallPercent: '10', rows: [{amount: '1200', due: '2027-01-10', kind: 'promise'}]}
  const built = buildInput(form, '2026-12-21T00:00:00Z')
  assert.equal(built.ok, true)
  assert.equal(built.input.baseline.asset, UNIT_LABEL)
  for (const bad of ['1.1234567', '-1', 'abc']) {
    const r = buildInput({...form, balance: bad}, '2026-12-21T00:00:00Z')
    assert.equal(r.ok, false); assert.doesNotMatch(r.message, FORBIDDEN)
  }
  const csv = labCsv(built.input, 'with_whatif', EXPORT_NOTICE), json = labJson(built.input, 'with_whatif', EXPORT_NOTICE)
  for (const out of [csv, json]) {
    assert.doesNotMatch(out, FORBIDDEN)
    assert.doesNotMatch(out, /of your records|copy of your/i)
  }
  assert.equal(csv.split('\n')[0], `"${EXPORT_NOTICE}"`)
  assert.match(csv, /^unit,units$/m)
  assert.match(csv, /^decimals,6$/m)
  assert.equal(JSON.parse(json).notice, EXPORT_NOTICE)
  assert.equal(JSON.parse(json).unit, 'units')
  assert.match(EXPORT_NOTICE, /Computed in this browser from numbers you typed/)
  // Empty reserve: refused, never silently zero.
  const empty = buildInput({...form, reserve: '  '}, '2026-12-21T00:00:00Z')
  assert.deepEqual(empty, {ok: false, field: 'reserve', message: SIMULATOR.noReserve})
  assert.equal(SIMULATOR.noReserve, 'Enter 0 if you keep no reserve.')
  assert.equal(buildInput({...form, reserve: '0'}, '2026-12-21T00:00:00Z').input.baseline.input.reserve, '0')
  for (const f of SRC) assert.doesNotMatch(code(f), /(?<!\bT)\.notice\b|HYPOTHETICAL_NOTICE/, `${f} shows the engine notice`)
})

test('LB7 (built bundles). the built bundles name no asset or ticker', {skip: noBuild}, async () => {
  const { HYPOTHETICAL_NOTICE } = await import('../app/src/lib/scenarios.ts')
  // The built bundles carry no asset table of the engine's: the lab build swaps in its own registry (units only).
  const bundles = [...readdirSync(join(out, 'assets')).filter(f => f.endsWith('.js')).map(f => join(out, 'assets', f)),
    join(out, 'premium/compare.js'), join(out, 'premium/timeline.js')]
  for (const f of bundles) {
    const text = read(f)
    assert.doesNotMatch(text, /symbol:\s*[`'"][A-Z]{2,6}[`'"]/, `${f}: an asset table with a ticker`)
    // The approved not-a-benefit disclaimer is removed only as a whole quoted string, never as part of one.
    const NOT_A_BENEFIT = 'Holding gives no share, profit, vote or special treatment, and changes no figure.'
    assert.doesNotMatch(['`', '"', "'"].reduce((t, q) => t.split(q + NOT_A_BENEFIT + q).join('""'), text), FORBIDDEN, f)
    // The engine attaches its dashboard notice to every result; the lab never reads that field, so the literal may
    // sit in a bundle but nowhere else.
    assert.doesNotMatch(text.split(HYPOTHETICAL_NOTICE).join(''), /of your records/, f)
  }
})

test('LB8. the comparison: every row carries the planned payment when there is one; without one, each row says whether the payments and reserve fit; no row repeats another', async () => {
  const { buildInput } = await import('../lab/src/example.ts')
  const { comparisonRows, NOTE, REMAINING_HEADER } = await import('../lab/src/premium/compare.ts')
  const form = {balance: '5000', reserve: '500', planned: '1000', fallPercent: '', rows: [{amount: '1200', due: '2027-01-10', kind: 'promise'}]}
  const rows = comparisonRows(buildInput(form, '2026-12-21T00:00:00Z').input)
  const byName = Object.fromEntries(rows.map(r => [r.name, r]))
  // 5000 - 500 - 1200 = 3300 available; the planned 1000 leaves 2300. With no fall of its own, "Your what-if" is
  // the balance unchanged, so no separate "Balance unchanged" row repeats it.
  assert.equal(byName['Your what-if'].remaining, '2300000000')
  assert.equal(byName['Balance unchanged'], undefined)
  assert.equal(byName['Balance falls 50%'].result, 'Does not fit')
  // Break-even: 5000 x (1 - f) >= 2700, so f <= 46% exactly (4600 bps).
  assert.equal(byName['At the break-even fall (46.00%)'].result, 'Fits')
  const withFall = Object.fromEntries(comparisonRows(buildInput({...form, fallPercent: '10'}, '2026-12-21T00:00:00Z').input).map(r => [r.name, r]))
  assert.equal(withFall['Balance unchanged'].remaining, '2300000000')
  assert.equal(withFall['Balance unchanged'].result, 'Fits')
  assert.match(NOTE, /applies the planned payment, if you entered one/)
  // Without a planned payment, "Fits" is about the payments and the reserve: 3300 left fits, a 70% fall does not.
  const none = comparisonRows(buildInput({...form, planned: ''}, '2026-12-21T00:00:00Z').input)
  for (const r of none) { assert.equal(r.remaining, r.available); assert.equal(r.result, BigInt(r.remaining) >= 0n ? 'Fits' : 'Does not fit') }
  assert.equal(Object.fromEntries(none.map(r => [r.name, r]))['Your what-if'].result, 'Fits')
  assert.equal(REMAINING_HEADER, 'Left after payments (and the planned payment, if any)')
  assert.match(read('lab/src/premium/compare.ts'), /\['Scenario', 'Result', REMAINING_HEADER, 'Available', 'Change in available'\]/)
  assert.doesNotMatch(read('lab/src/premium/compare.ts'), /Left after the planned payment'|No planned payment/)
  assert.match(NOTE, /"Fits" means your payments, your reserve and the planned payment \(if any\) are covered/)
})


// Fails on any built file that carries metadata of the engine's real registry.
async function assertNoRealAsset(files) {
  const { ASSETS } = await import('../src/assets.ts')
  assert.equal(ASSETS.length, 2, 'the registry this test protects against')
  const markers = ['usdg', '0x7e955252e15c84f5768b83c41a71f9eba181802f', '7e955252e15c84f5768b83c41a71f9eba181802f', 'eip155', 'slip44', ':46630',
    ...ASSETS.flatMap(a => [a.assetId.toLowerCase(), ...(a.contract ? [a.contract.toLowerCase(), a.contract.slice(2).toLowerCase()] : [])])]
  for (const f of files) {
    const lower = readFileSync(f).toString('latin1').toLowerCase()
    for (const m of markers) assert.ok(!lower.includes(m), `${f} carries ${m}`)
    for (const a of ASSETS) assert.doesNotMatch(lower, new RegExp(`\\b${a.symbol.toLowerCase()}\\b`), `${f} names ${a.symbol}`)
  }
}

test('LB9. no real asset metadata in any built lab file: no symbol, asset id or contract address of the engine registry, in any letter case', {skip: noBuild}, async () => {
  // The test's own fresh build.
  const files = walk(out)
  assert.ok(files.some(f => f.endsWith('.js')) && files.some(f => f.includes('/premium/')), 'the build produced bundles')
  await assertNoRealAsset(files)
})

test('LB9 (registry swap). the lab build swaps in its own registry and the engine keeps the real one; an existing lab/dist carries no real asset metadata', async () => {
  const { ASSETS } = await import('../src/assets.ts')
  // The checked build in lab/dist, when one exists (npm run build:lab): reading it needs no package.
  await assertNoRealAsset(existsSync('lab/dist') ? walk('lab/dist') : [])
  // The swap is the lab build's, never the engine's: core still reads the real registry and the lab module mirrors its shape.
  const core = read('src/core.ts'), config = read('lab/vite.config.ts'), lab = await import('../lab/src/lab-assets.ts')
  assert.match(core, /^import \{ ASSETS, type Asset \} from '\.\/assets\.ts'$/m)
  assert.match(config, /if \(source === '\.\/assets\.ts'\) \{ swapped = true; return LAB_ASSETS \}/)
  assert.match(config, /plugins: \[labAssets\(\), vue\(\)\]/)
  assert.match(read('lab/build.mjs'), /plugins: \[labAssets\(\)\]/)
  // The whole finished output folder is gated too, so index.html and the public/ copies cannot slip through (LB11).
  assert.match(read('lab/build.mjs'), /gateOutput\(staging, out\)/)
  assert.deepEqual(lab.ASSETS.map(a => Object.keys(a).sort()), [Object.keys(ASSETS[0]).sort()])
  assert.deepEqual([lab.ASSETS.length, lab.ASSETS[0].decimals, lab.ASSETS[0].symbol, lab.ASSETS[0].contract], [1, 6, 'units', null])
  assert.ok(Object.isFrozen(lab.ASSETS) && Object.isFrozen(lab.ASSETS[0]))
})

test('LB10. the lab computes the same with its own registry as with the engine\'s: every visible figure, sentence, export and the sample', () => {
  // A child process loads the lab with src/assets.ts replaced by lab/src/lab-assets.ts for src/core.ts, as the lab
  // build does, through a Node resolve hook (no dependency). Both runs print the same JSON of what the visitor sees.
  const probe = `
    const ex = await import('./lab/src/example.ts'), ins = await import('./lab/src/premium/insight.ts')
    const cmp = await import('./lab/src/premium/compare.ts'), tl = await import('./lab/src/premium/timeline.ts')
    const sample = await import('./lab/src/premium/sample.ts'), core = await import('./src/core.ts'), copy = await import('./lab/src/copy.ts')
    const asOf = '2027-01-04T00:00:00Z', base = ex.exampleForm(Date.parse(asOf))
    const forms = [base, {...base, planned: '9000', fallPercent: '20'}, {...base, planned: '', fallPercent: '0'},
      {...base, balance: '0.000001', reserve: '0', planned: '0.000001', rows: [{amount: '123456789.123456', due: '2027-01-01', kind: 'debt'}]}]
    const out = {registry: core.ASSETS.map(a => a.assetId), asset: ex.ASSET.id, runs: [], sample: sample.renderSample()}
    for (const form of forms) {
      const b = ex.buildInput(form, asOf)
      if (!b.ok) { out.runs.push(b); continue }
      const run = {units: ex.units(b.input.baseline.input.observation.amount), rows: cmp.comparisonRows(b.input), breakEven: ins.breakEvenFall(b.input)}
      for (const basis of ['as_entered', 'with_whatif']) {
        const t = ins.timelineFor(b.input, basis)
        run[basis] = {t, start: ins.startSentence(t, 6), head: tl.headlineFor(b.input, basis),
          csv: ins.labCsv(b.input, basis, copy.EXPORT_NOTICE), json: ins.labJson(b.input, basis, copy.EXPORT_NOTICE)}
      }
      out.runs.push(run)
    }
    for (const bad of ['1.1234567', '-1', 'abc', '1e5']) out.runs.push(ex.buildInput({...base, balance: bad}, asOf))
    process.stdout.write(JSON.stringify(out, (k, v) => typeof v === 'bigint' ? 'big:' + v : v))
  `
  const hooks = `export async function resolve(spec, ctx, next) {
    if (spec === './assets.ts' && ctx.parentURL && ctx.parentURL.endsWith('/src/core.ts')) return next(new URL('../lab/src/lab-assets.ts', ctx.parentURL).href, ctx)
    return next(spec, ctx)
  }`
  const register = `import { register } from 'node:module'; register('data:text/javascript,' + encodeURIComponent(${JSON.stringify(hooks)}))`
  const run = swapped => {
    const r = spawnSync(process.execPath, [...(swapped ? ['--import', 'data:text/javascript,' + encodeURIComponent(register)] : []),
      '--input-type=module', '-e', probe], {encoding: 'utf8', timeout: 60_000})
    assert.equal(r.status, 0, r.stderr)
    return JSON.parse(r.stdout)
  }
  const engine = run(false), lab = run(true)
  assert.deepEqual(engine.registry, ['eip155:46630/slip44:60', 'eip155:46630/erc20:0x7E955252E15c84f5768B83c41a71F9eba181802F'])
  assert.deepEqual([lab.registry, lab.asset], [['lab:units'], 'lab:units'], 'the child really ran on the lab registry')
  assert.equal(engine.runs.filter(r => r.rows).length, 4, 'every form computed')
  assert.deepEqual(lab.runs, engine.runs)
  assert.deepEqual(lab.sample, engine.sample)
  assert.ok(!JSON.stringify(lab).toLowerCase().includes('usdg'))
})

test('LB11. the build gate: a lab build whose output carries any real asset marker leaves nothing behind and the previous output untouched; a clean one replaces it', async () => {
  const { realAssetMarker, gateOutput, assertNoAssetMarker, markersFor, removeStaleStaging } = await import('../lab/asset-gate.ts')
  const { ASSETS, CHAIN_ID } = await import('../src/assets.ts')
  // Every kind of marker, in any letter case: symbols as words, asset ids, their CAIP parts and the chain, contracts.
  for (const leak of ['USDG', 'usdg', 'eth', 'EIP155:', 'eip155', 'SLIP44', `:${CHAIN_ID}`, ...ASSETS.map(a => a.assetId.toUpperCase()),
    ASSETS[1].contract, ASSETS[1].contract.slice(2).toUpperCase()])
    assert.ok(realAssetMarker(`x ${leak} y`), leak)
  // The chain id in any written form: bare, after a colon, a space or an equals sign, in JSON, or in hex.
  for (const leak of ['chainId: 46630', '"chainId":46630', '?chainId=46630', 'chain 46630.', '0xB626', 'id=0xb626',
    // BigInt literals, numeric separators, the spelled-out standards, and a long symbol inside an identifier.
    'const chain = 46630n', 'c=0xB626n;', '46_630', '4663_0', '0xb_626', 'SLIP-44', 'slip_44', 'EIP-155', 'isUsdgPass', 'USDGx'])
    assert.ok(realAssetMarker(leak), leak)
  for (const clean of ['units', 'lab:units', 'method', 'eth_chainId', 'Chain ID', 'x:466301', '146630', '0xb6260', '46630_1', 'ethics', 'Ethereum'])
    assert.equal(realAssetMarker(clean), null, clean)
  // Symbols are matched literally: a symbol with regex characters neither breaks the gate nor matches loosely.
  const dotted = markersFor([{assetId: 'x:1/y', chainId: 7, kind: 'native', contract: null, symbol: 'USD.e', decimals: 6}])
  assert.ok(dotted('pay USD.e now') && !dotted('pay USDxe now'))
  // A text can be refused before it is written anywhere (the sample is checked before it reaches the source tree).
  assert.throws(() => assertNoAssetMarker('sample.svg', '<title>USDG</title>'), /lab build: sample\.svg carries an asset symbol/)
  assert.doesNotThrow(() => assertNoAssetMarker('sample.svg', '<title>units</title>'))
  const root = mkdtempSync(join(tmpdir(), 'lab-gate-'))
  try {
    const out = join(root, 'dist')
    const writeTree = (dir, files) => { for (const [p, text] of Object.entries(files)) { mkdirSync(dirname(join(dir, p)), {recursive: true}); writeFileSync(join(dir, p), text) } }
    writeTree(out, {'index.html': 'previous good build'})
    // A leak anywhere, even in a nested public copy, fails the gate: the staged output is removed and lab/dist stays as it was.
    const staged = join(root, 'stage-1', 'dist')
    writeTree(staged, {'index.html': '<p>ok</p>', 'premium/compare.js': 'ok', 'img/sample.svg': '<title>USDG</title>'})
    assert.throws(() => gateOutput(staged, out), /img\/sample\.svg carries/)
    assert.ok(!existsSync(staged), 'the leaking output is gone')
    assert.deepEqual(readdirSync(out), ['index.html'])
    assert.equal(readFileSync(join(out, 'index.html'), 'utf8'), 'previous good build')
    // The swap keeps the previous output until the new one is in place: a rename that fails puts it back.
    const failing = join(root, 'stage-0', 'dist')
    writeTree(failing, {'index.html': 'next'})
    let calls = 0
    const rename = (from, to) => { calls++; if (to === out && from === failing) throw new Error('EBUSY'); renameSync(from, to) }
    assert.throws(() => gateOutput(failing, out, {rename}), /EBUSY/)
    assert.ok(calls >= 2)
    assert.equal(readFileSync(join(out, 'index.html'), 'utf8'), 'previous good build')
    assert.ok(!existsSync(join(root, 'stage-0', 'replaced')), 'the previous output was moved back, not left aside')
    // A clean output replaces the previous one whole.
    const clean = join(root, 'stage-2', 'dist')
    writeTree(clean, {'index.html': 'new', 'premium/timeline.js': 'ok'})
    gateOutput(clean, out)
    assert.ok(!existsSync(join(root, 'stage-2', 'replaced')), 'the replaced output is deleted after a good swap')
    assert.ok(!existsSync(clean))
    assert.equal(readFileSync(join(out, 'index.html'), 'utf8'), 'new')
    assert.ok(existsSync(join(out, 'premium/timeline.js')))
  } finally { rmSync(root, {recursive: true, force: true}) }
  // A staging folder left by a build that no longer runs is removed at the next build's start; a running one is kept.
  const parent = mkdtempSync(join(tmpdir(), 'lab-stale-'))
  try {
    const dead = spawnSync(process.execPath, ['-e', '0']).pid
    for (const pid of [dead, process.pid]) mkdirSync(join(parent, `.lab-build-${pid}`, 'dist'), {recursive: true})
    mkdirSync(join(parent, 'dist'))
    removeStaleStaging(parent)
    assert.deepEqual(readdirSync(parent).sort(), [`.lab-build-${process.pid}`, 'dist'])
  } finally { rmSync(parent, {recursive: true, force: true}) }
  assert.match(read('lab/build.mjs'), /removeStaleStaging\(dirname\(out\)\)\nconst stagingRoot/)
  // build.mjs never writes the output folder directly: it builds into a staging folder and only the gate moves it.
  const build = read('lab/build.mjs')
  assert.match(build, /gateOutput\(staging, out\)/)
  assert.doesNotMatch(build, /outDir: out\b|outDir: join\(out,/)
  assert.match(build, /catch \(error\) \{\n  rmSync\(stagingRoot, \{recursive: true, force: true\}\)/)
  // The sample is checked before it is written into the source tree, and an interrupted build cleans up after itself.
  assert.ok(build.indexOf("assertNoAssetMarker('sample.svg', sample.svg)") < build.indexOf("writeIfChanged(join(root, 'public/sample.svg')"))
  assert.ok(build.indexOf("assertNoAssetMarker('sample-alt.ts', alt)") < build.indexOf("writeIfChanged(join(root, 'src/sample-alt.ts')"))
  assert.match(build, /for \(const signal of \['SIGINT', 'SIGTERM', 'SIGHUP'\]\) process\.once\(signal, \(\) => \{ rmSync\(stagingRoot, \{recursive: true, force: true\}\); process\.exit\(1\) \}\)/)
  // The gate is type-checked by npm run check (the page's tsconfig has no Node types, so it has its own).
  assert.deepEqual(JSON.parse(read('lab/tsconfig.tools.json')).include, ['asset-gate.ts', 'vite.config.ts'])
  assert.match(JSON.parse(read('package.json')).scripts.check, /tsc --noEmit -p lab\/tsconfig\.tools\.json/)
  // The plugin's own scan uses the same markers.
  assert.match(read('lab/vite.config.ts'), /import \{ realAssetMarker \} from '\.\/asset-gate\.ts'/)
})

test('LB12. end to end: a real lab build whose public files carry a BigInt chain id fails, and its output folder keeps what it had', {skip: noBuild}, () => {
  // A scratch copy of exactly what the build reads (lab without its output, the engine, the app helpers it imports),
  // with the dependencies linked, so a file can be planted without touching the repository.
  const root = mkdtempSync(join(tmpdir(), 'lab-e2e-'))
  try {
    for (const d of ['src', 'app/src']) cpSync(d, join(root, d), {recursive: true})
    cpSync('lab', join(root, 'lab'), {recursive: true, filter: p => !/[/\\](dist|\.lab-build-[0-9]+)([/\\]|$)/.test(p)})
    cpSync('package.json', join(root, 'package.json'))
    symlinkSync(join(process.cwd(), 'node_modules'), join(root, 'node_modules'), 'dir')
    writeFileSync(join(root, 'lab/public/planted.js'), 'export const chain = 46630n\n')
    const out = join(root, 'out')
    mkdirSync(out)
    writeFileSync(join(out, 'index.html'), 'previous good build')
    const r = spawnSync(process.execPath, [join(root, 'lab/build.mjs'), out], {cwd: root, encoding: 'utf8'})
    assert.equal(r.status, 1, r.stdout + r.stderr)
    assert.match(r.stderr, /lab build: planted\.js carries a chain id/)
    assert.deepEqual(readdirSync(out), ['index.html'])
    assert.equal(readFileSync(join(out, 'index.html'), 'utf8'), 'previous good build')
    assert.deepEqual(readdirSync(root).filter(n => n.startsWith('.lab-build-')), [], 'no staging folder left')
  } finally { rmSync(root, {recursive: true, force: true}) }
})
