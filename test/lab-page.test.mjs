// The holder lab page (free simulator, comparison, timeline and export): the build keeps gated code out of the public bundle, the page loads
// nothing from elsewhere, the draft copy keeps its rules, and the free simulator has no network code. Builds the
// page into a temporary folder with lab/build.mjs (local Vite, no network).
import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const out = mkdtempSync(join(tmpdir(), 'lab-build-'))
const built = spawnSync(process.execPath, ['lab/build.mjs', out], {encoding: 'utf8', env: {...process.env, NO_COLOR: '1'}})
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

test('LB1. the build puts the gated modules only under premium/, as lower-case single files, and none of their code in the public bundle', () => {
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

test('LB2. the page has no inline script or style, no eval, no data: URL, and names no outside origin except the Turnstile widget', () => {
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
  const ALLOWED = new Set(['app/src/lib/scenarios.ts', 'app/src/lib/amounts.ts', 'src/core.ts'])
  const seen = new Set()
  for (const f of SRC) for (const m of code(f).matchAll(/(?:from|import)\s*\(?\s*['"]([^'"]+)['"]/g)) {
    const spec = m[1]
    if (!spec.startsWith('.')) { assert.ok(['vue'].includes(spec), `${f} imports package ${spec}`); continue }
    const target = join(f, '..', spec).replace(/\\/g, '/')
    if (target.startsWith('lab/')) continue
    assert.ok(ALLOWED.has(target), `${f} imports ${target}`)
    seen.add(target)
  }
  assert.deepEqual([...seen].sort(), [...ALLOWED].sort())
  // Dynamic imports load only the gated URLs.
  for (const f of SRC) for (const m of code(f).matchAll(/import\(\s*\/\*[^*]*\*\/\s*([A-Z_]+)\s*\)/g)) assert.match(m[1], /^(COMPARE|TIMELINE)_URL$/)
})

test('LB7. what the visitor can see or download names no asset or ticker: every amount message, both exports and the built bundles', async () => {
  const { buildInput, labAmount, UNIT_LABEL } = await import('../lab/src/example.ts')
  const { AMOUNT_TEXT, EXPORT_NOTICE, SIMULATOR } = await import('../lab/src/copy.ts')
  const { labCsv, labJson } = await import('../lab/src/premium/timeline.ts')
  const { HYPOTHETICAL_NOTICE } = await import('../app/src/lib/scenarios.ts')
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
  // The built bundles: the only hits are the two symbol fields of the engine's asset table (data, never shown).
  const bundles = [...readdirSync(join(out, 'assets')).filter(f => f.endsWith('.js')).map(f => join(out, 'assets', f)),
    join(out, 'premium/compare.js'), join(out, 'premium/timeline.js')]
  for (const f of bundles) {
    let assetFields = 0
    const text = read(f).replace(/symbol:\s*[`'"][A-Z]{2,6}[`'"]/g, () => { assetFields++; return 'symbol:""' })
    assert.equal(assetFields, 2, `${f}: only the engine's two-entry asset table carries symbols`)
    // The approved not-a-benefit disclaimer is removed only as a whole quoted string, never as part of one.
    const NOT_A_BENEFIT = 'Holding gives no share, profit, vote or special treatment, and changes no figure.'
    assert.doesNotMatch(['`', '"', "'"].reduce((t, q) => t.split(q + NOT_A_BENEFIT + q).join('""'), text), FORBIDDEN, f)
    // The engine attaches its dashboard notice to every result; the lab never reads that field, so the literal may
    // sit in a bundle but nowhere else.
    assert.doesNotMatch(text.split(HYPOTHETICAL_NOTICE).join(''), /of your records/, f)
  }
  for (const f of SRC) assert.doesNotMatch(code(f), /(?<!\bT)\.notice\b|HYPOTHETICAL_NOTICE/, `${f} shows the engine notice`)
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

