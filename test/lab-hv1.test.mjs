// The holder-value round of the lab page: the link to the homepage line, term explanations, unambiguous result labels,
// the example button, the holder headline, the exact break-even fall, the running-balance chart, the timeline basis,
// the comparison without duplicates, exports in human units, the static locked-state sample and the holder section's
// order. Pure checks plus one local build into a temporary folder (no network); with nothing installed, only the tests
// of that build skip.
import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { KEYS, world, THRESHOLD, cookieOf } from './lab-fixtures.mjs'
import { LAB_BUILD, without } from './packages.mjs'

const read = p => readFileSync(p, 'utf8')
const code = p => read(p).replace(/\/\*[\s\S]*?\*\//g, '').replace(/<!--[\s\S]*?-->/g, '').replace(/(^|[^:'"`])\/\/.*$/gm, '$1')
const walk = dir => readdirSync(dir, {withFileTypes: true}).flatMap(e => e.isDirectory() ? walk(`${dir}/${e.name}`) : [`${dir}/${e.name}`])
const template = p => (/<template>([\s\S]*)<\/template>/.exec(read(p)) ?? ['', ''])[1]

const { buildInput, exampleForm, EXAMPLE, units } = await import('../lab/src/example.ts')
// The free example on fixed dates (the numbers "Try an example" fills in).
const EXAMPLE_FIXED = exampleForm(Date.parse('2027-01-04T00:00:00Z'))
const copy = await import('../lab/src/copy.ts')
const insight = await import('../lab/src/premium/insight.ts')
const { simulate, dueTimeline } = await import('../app/src/lib/scenarios.ts')
const AS_OF = '2026-12-21T00:00:00Z'
const inputAt = (form, asOf) => { const b = buildInput(form, asOf); assert.equal(b.ok, true, JSON.stringify(b)); return b.input }
const input = (form) => inputAt(form, AS_OF)
// The checked-in sample, read before this file's build runs.
const CHECKED_IN = {svg: read('lab/public/sample.svg'), alt: read('lab/src/sample-alt.ts')}
const form = (over = {}) => ({balance: '5000', reserve: '500', planned: '1000', fallPercent: '',
  rows: [{amount: '1200', due: '2027-01-10', kind: 'promise'}], ...over})

// ---- Understanding and the free tool ----------------------------------------------------------------------

test('HV-T1. the first screen carries the homepage line byte for byte, plus the lab sentence', () => {
  const description = /<meta name="description" content="([^"]*)">/.exec(read('coming-soon/public/index.html'))[1]
  assert.equal(copy.HOMEPAGE_LINE, description)
  assert.equal(copy.INTRO.link, description)
  const app = template('lab/src/App.vue')
  const hero = app.slice(app.indexOf('class="hero"'), app.indexOf('</section>'))
  assert.ok(hero.indexOf('INTRO.link') > hero.indexOf('INTRO.title'), 'under the lab heading')
  assert.match(hero, /INTRO\.labLine/)
  assert.ok(hero.indexOf('INTRO.link') < hero.indexOf('INTRO.lede'))
})

test('HV-T2. reserve, type, planned payment and balance fall each have a visible one-line explanation next to the field', () => {
  const sim = template('lab/src/Simulator.vue')
  const E = copy.SIMULATOR.explain
  assert.equal(E.reserve, 'Money you want to keep untouched. It is set aside before anything counts as available.')
  assert.equal(E.kind, 'Promise: something you have committed to pay. Debt: money owed under a loan or credit. Both count the same in this arithmetic; the type is a label for you.')
  assert.equal(E.planned, 'A new payment you are thinking of making now.')
  assert.equal(E.fall, 'A what-if drop in your balance, in percent.')
  for (const [key, field] of [['reserve', 'reserve'], ['planned', 'planned'], ['fall', 'fall']]) {
    assert.match(sim, new RegExp(`<p id="${field}-help" class="help">\\{\\{ T\\.explain\\.${key} \\}\\}</p>`))
    assert.match(sim, new RegExp(`id="${field}"[^>]*aria-describedby="${field}-help ${field}-error"`))
  }
  assert.match(sim, /<p id="kind-help" class="help">\{\{ T\.explain\.kind \}\}<\/p>/)
  assert.match(sim, /<select [^>]*aria-describedby="kind-help"/)
  assert.doesNotMatch(read('lab/src/style.css'), /\.help\s*\{[^}]*(display:\s*none|position:\s*absolute)/)
})

test('HV-T3. the type explanation is true: every payment as "promise" or as "debt" gives identical figures', () => {
  const rows = kind => [{amount: '1200', due: '2027-01-10', kind}, {amount: '800.5', due: '2027-01-02', kind}, {amount: '3000', due: '2027-02-01', kind}]
  for (const over of [{}, {fallPercent: '30'}, {planned: '9000'}]) {
    const run = kind => {
      const i = input(form({...over, rows: rows(kind)}))
      const r = simulate(i.baseline, i.changes)
      const strip = a => Object.fromEntries(['balance', 'obligations', 'reserve', 'available', 'remaining', 'arithmetic_result'].map(k => [k, a[k]]))
      return {baseline: strip(r.baseline), scenario: strip(r.scenario), timeline: dueTimeline(r).points.map(p => [p.due_at, p.left_after]),
        be: insight.breakEvenFall(i), t: insight.timelineFor(i, 'with_whatif').points.map(p => p.left_after)}
    }
    assert.deepEqual(run('promise'), run('debt'))
  }
})

test('HV-T4. the result table says "Without the what-if", "With the what-if" and "Difference"; no "Now" header remains', () => {
  const sim = template('lab/src/Simulator.vue')
  assert.equal(copy.SIMULATOR.without, 'Without the what-if')
  assert.equal(copy.SIMULATOR.withWhatIf, 'With the what-if')
  assert.equal(copy.SIMULATOR.remaining, 'Left after payments (and the planned payment, if any)')
  assert.equal(copy.SIMULATOR.noPlannedIncluded, 'no planned payment included')
  assert.match(sim, /<th scope="col">\{\{ T\.without \}\}<\/th><th scope="col">\{\{ T\.withWhatIf \}\}<\/th><th scope="col">\{\{ T\.difference \}\}<\/th>/)
  assert.match(sim, /key === 'remaining'" class="cell-note">\{\{ T\.noPlannedIncluded \}\}/)
  assert.ok(!('now' in copy.SIMULATOR) && !('whatIf' in copy.SIMULATOR))
  for (const f of walk('lab/src')) assert.doesNotMatch(read(f), /['"`>]Now['"`<]/, f)
  assert.match(copy.SIMULATOR.fits, /fits/)
})

test('HV-T5. "Try an example" fills the form with due dates after today, and asks first once the visitor has typed', () => {
  for (const today of [Date.parse('2026-12-21T23:59:59Z'), Date.parse('2027-02-28T00:00:00Z'), Date.now()]) {
    const f = exampleForm(today)
    const day = new Date(today).toISOString().slice(0, 10)
    assert.equal(f.rows.length, 4)
    for (const r of f.rows) assert.ok(r.due > day, `${r.due} after ${day}`)
    assert.deepEqual([f.balance, f.reserve, f.planned, f.fallPercent], ['18500', '1500', '2400', '10'])
    assert.equal(buildInput(f, new Date(today).toISOString().slice(0, 19) + 'Z').ok, true)
  }
  const sim = read('lab/src/Simulator.vue')
  assert.match(sim, /if \(typed\.value && !window\.confirm\(T\.exampleConfirm\)\) return/)
  assert.match(sim, /Object\.assign\(form, exampleForm\(Date\.now\(\)\)\)/)
  assert.match(sim, /@input="onInput" @change="onInput"/)
  assert.match(sim, /<button type="button" class="pill" @click="tryExample">\{\{ T\.example \}\}<\/button>/)
  assert.equal(copy.SIMULATOR.example, 'Try an example')
  // It belongs to the page: the preview wallet no longer fills anything.
  assert.doesNotMatch(read('lab/preview/wallet.js'), /Fill example|set\('balance'/)
})

test('HV-T6. the free tool keeps its power: verdict and the three figures with their difference, no wallet and no request', () => {
  const i = input(form({fallPercent: '10'}))
  const r = simulate(i.baseline, i.changes)
  // 5000 - 500 - 1200 = 3300; a 10% fall takes 500, the planned 1000 leaves 1800.
  assert.deepEqual([r.baseline.available, r.scenario.available, r.delta.available, r.scenario.remaining, r.scenario.arithmetic_result],
    ['3300000000', '2800000000', '-500000000', '1800000000', 'fits'])
  const sim = code('lab/src/Simulator.vue')
  assert.doesNotMatch(sim, /\bfetch\(|XMLHttpRequest|sendBeacon|WebSocket|premium/)
})

// ---- Holder features ----------------------------------------------------------------------------------------

const brute = i => { let best = -1; for (let b = 0; b <= 10_000; b++) if (insight.fitsAtBps(i, b)) best = b; return best }
test('HV-T7. the break-even search returns the largest whole bps that fits, against a brute-force scan of all 10,001 values', () => {
  const cases = [
    ['fits at 100%', form({balance: '5000', reserve: '0', planned: '', rows: []}), {kind: 'all'}],
    ['fails at 0%', form({planned: '4000'}), {kind: 'none'}],
    // 5000 x (1 - f) >= 2700 holds exactly at 4600 bps: an exact boundary.
    ['exact boundary', form(), {kind: 'bps', bps: 4600}],
    // A margin of one base unit: 5000 - 500 - 1200 - 3299.999999 = 0.000001 left at 0%.
    ['1 base unit margin', form({planned: '3299.999999'}), {kind: 'bps', bps: 0}],
    ['example', EXAMPLE_FIXED, {kind: 'bps', bps: 1621}],
    ['odd numbers', form({balance: '12345.678901', reserve: '17.5', planned: '333.333333', rows: [{amount: '9000.000001', due: '2027-03-01', kind: 'debt'}]}), null]
  ]
  for (const [name, f, expected] of cases) {
    const i = input(f)
    const got = insight.breakEvenFall(i)
    const b = brute(i)
    const want = b === -1 ? {kind: 'none'} : b === 10_000 ? {kind: 'all'} : {kind: 'bps', bps: b}
    assert.deepEqual(got, want, name)
    if (expected) assert.deepEqual(got, expected, name)
  }
  // It ignores the visitor's own fall and uses the planned payment.
  assert.deepEqual(insight.breakEvenFall(input(form({fallPercent: '90'}))), {kind: 'bps', bps: 4600})
  assert.deepEqual(insight.breakEvenFall(input(form({planned: ''}))), {kind: 'bps', bps: 6600})
})

test('HV-T8. the percent text comes from integer bps with no float formatting', () => {
  for (const [bps, text] of [[2162, '21.62%'], [0, '0.00%'], [5, '0.05%'], [99, '0.99%'], [100, '1.00%'], [1621, '16.21%'], [10_000, '100.00%']])
    assert.equal(insight.bpsPercent(bps), text)
  for (const bad of [-1, 10_001, 1.5, NaN]) assert.throws(() => insight.bpsPercent(bad))
  const src = read('lab/src/premium/insight.ts')
  const fn = src.slice(src.indexOf('export function bpsPercent'), src.indexOf('\n}\n', src.indexOf('export function bpsPercent')))
  assert.doesNotMatch(fn, /toFixed|toPrecision|\/\s*100\b|parseFloat|Number\(/)
})

test('HV-T9. stops-fitting and run-out dates: never, a first date, already at the start (dated today), overdue rows, same-day payments; on both bases', () => {
  const facts = (f, basis, asOf = AS_OF) => insight.factsOf(insight.timelineFor(inputAt(f, asOf), basis))
  // Never: 3300 left after the only payment.
  assert.deepEqual(facts(form(), 'as_entered'), {stops: {kind: 'never'}, runOut: null})
  // A first date: 5000 - 500 = 4500; 3000 on 01-10 leaves 1500, 2000 on 01-20 cuts into the reserve (-500), and
  // 1000 more on 02-01 takes the balance below zero (-1500 left after reserve, under minus the 500 reserve).
  const rows = [{amount: '3000', due: '2027-01-10', kind: 'promise'}, {amount: '2000', due: '2027-01-20', kind: 'debt'}, {amount: '1000', due: '2027-02-01', kind: 'promise'}]
  assert.deepEqual(facts(form({rows}), 'as_entered'), {stops: {kind: 'date', date: '2027-01-20'}, runOut: '2027-02-01'})
  // With the what-if: a 20% fall (-1000) and the planned 1000 due today: 2500 at the start, 01-10 leaves -500.
  assert.deepEqual(facts(form({rows, fallPercent: '20'}), 'with_whatif'), {stops: {kind: 'date', date: '2027-01-10'}, runOut: '2027-01-20'})
  // Already at the start: the reserve is above the balance. The date is the as-of date, never a payment's date,
  // with one future payment or none.
  assert.deepEqual(facts(form({reserve: '6000'}), 'as_entered'), {stops: {kind: 'already', date: '2026-12-21'}, runOut: null})
  assert.deepEqual(facts(form({balance: '400', reserve: '500', rows: [{amount: '100', due: '2027-03-01', kind: 'debt'}]}), 'as_entered', '2026-12-21T09:30:00Z'),
    {stops: {kind: 'already', date: '2026-12-21'}, runOut: null})
  assert.deepEqual(facts(form({reserve: '6000', rows: []}), 'with_whatif'), {stops: {kind: 'already', date: '2026-12-21'}, runOut: null})
  // Overdue rows count as due today for these dates (never a date in the past); the table keeps the typed date.
  const overdue = [{amount: '2000', due: '2026-12-01', kind: 'debt'}, {amount: '10', due: '2027-01-01', kind: 'promise'}]
  const od = insight.timelineFor(inputAt(form({balance: '1000', reserve: '0', planned: '', rows: overdue}), '2026-12-21T09:30:00Z'), 'as_entered')
  assert.deepEqual(insight.factsOf(od), {stops: {kind: 'date', date: '2026-12-21'}, runOut: '2026-12-21'})
  assert.deepEqual([od.points[0].date, od.points[0].overdue], ['2026-12-01', true])
  // A payment due today is not overdue: a typed date means the end of that UTC day.
  const today = insight.timelineFor(inputAt(form({rows: [{amount: '100', due: '2026-12-21', kind: 'debt'}]}), '2026-12-21T23:30:00Z'), 'with_whatif')
  assert.deepEqual(today.points.map(p => [p.label, p.date, p.overdue]), [['Planned payment (today)', '2026-12-21', false], ['Payment 1', '2026-12-21', false]])
  assert.equal(buildInput(form(), AS_OF).input.baseline.input.obligations[0].dueAt, '2027-01-10T23:59:59Z')
  // Same-day payments: two on one day, the second crosses.
  const same = [{amount: '4000', due: '2027-01-10', kind: 'promise'}, {amount: '600', due: '2027-01-10', kind: 'debt'}]
  assert.deepEqual(facts(form({rows: same}), 'as_entered'), {stops: {kind: 'date', date: '2027-01-10'}, runOut: null})
  // With the planned 1000 due today: 3500 left, then 01-10 crosses the reserve and zero on the same day.
  assert.deepEqual(facts(form({rows: same}), 'with_whatif'), {stops: {kind: 'date', date: '2027-01-10'}, runOut: '2027-01-10'})
  // A missing balance or reserve shows the engine's error, never "0".
  const broken = input(form())
  broken.baseline.input.observation.amount = null
  // The engine refuses a missing balance outright; nothing comes back as a number.
  assert.throws(() => insight.timelineFor(broken, 'as_entered'), /invalid_amount|baseline_unavailable/)
  assert.throws(() => insight.breakEvenFall(broken), /invalid_amount|baseline_unavailable/)
  const noReserve = input(form())
  noReserve.baseline.input.reserve = null
  assert.throws(() => insight.timelineFor(noReserve, 'with_whatif'), e => e.code === 'baseline_unavailable')
  assert.throws(() => insight.breakEvenFall(noReserve), e => e.code === 'baseline_unavailable')
  assert.match(read('lab/src/premium/timeline.ts'), /The engine could not compute this \(\$\{error instanceof ScenarioError \? error\.code/)
})

test('HV-T10. the timeline basis: "As entered" is dueTimeline on the baseline; "With your what-if" adds the fall and "Planned payment (today)"', () => {
  const i = input(form({fallPercent: '10', rows: [{amount: '1200', due: '2027-01-10', kind: 'promise'}, {amount: '700', due: '2026-12-30', kind: 'debt'}]}))
  const plain = insight.timelineFor(i, 'as_entered')
  const engine = dueTimeline(simulate(i.baseline, []))
  assert.equal(plain.start, engine.start)
  assert.deepEqual(plain.points.map(p => [p.date, p.amount, p.left_after]), engine.points.map(p => [p.due_at.slice(0, 10), p.outstanding, p.left_after]))
  assert.equal(plain.points.some(p => p.label === insight.PLANNED_LABEL), false)
  const what = insight.timelineFor(i, 'with_whatif')
  assert.equal(what.fallBps, 1000)
  assert.equal(what.balance, '4500000000')
  assert.deepEqual(what.points[0], {id: 'hyp_2', label: 'Planned payment (today)', date: '2026-12-21', overdue: false, amount: '1000000000',
    left_after: '3000000000', balance_after: '3500000000'})
  // The start sentence adds up: 18,500 minus 1,500 = 17,000.
  const ex = input(EXAMPLE_FIXED)
  assert.equal(insight.startSentence(insight.timelineFor(ex, 'as_entered'), 6),
    'Starting from 18,500 minus the 1,500 reserve = 17,000. No balance fall applied. The planned payment is not included. No income assumed.')
  assert.equal(insight.startSentence(insight.timelineFor(ex, 'with_whatif'), 6),
    'Starting from 16,650 (your 18,500 balance less a 10% fall) minus the 1,500 reserve = 15,150. Your balance fall is applied. The planned payment is included as a payment due today. No income assumed.')
  for (const basis of ['as_entered', 'with_whatif']) {
    const t = insight.timelineFor(ex, basis)
    assert.equal(BigInt(t.balance) - BigInt(t.reserve), BigInt(t.start))
    let left = BigInt(t.start)
    for (const p of t.points) { left -= BigInt(p.amount); assert.equal(BigInt(p.left_after), left); assert.equal(BigInt(p.balance_after), left + BigInt(t.reserve)) }
  }
  // The headline, chart and table follow the basis; the break-even fall states its own basis.
  const tl = read('lab/src/premium/timeline.ts')
  assert.match(tl, /\['as_entered', 'As entered'\], \['with_whatif', 'With your what-if'\]/)
  assert.match(tl, /timelineFor\(input, basis\)/)
  assert.match(tl, /labCsv\(input, basis, EXPORT_NOTICE\)/)
  assert.equal(insight.MARGIN_BASIS, 'The break-even fall includes the planned payment, if you entered one, and ignores your own what-if fall.')
})

class FakeNode {
  constructor(name, ns) { this.name = name; this.ns = ns; this.attrs = {}; this.children = [] }
  setAttribute(k, v) { this.attrs[k] = String(v) }
  append(...c) { this.children.push(...c) }
  get text() { return this.children.map(c => typeof c.data === 'string' ? c.data : c.text).join('') }
}
test('HV-T11. the chart is built with DOM APIs, has role img, a title and a desc, and prints only exact figures', async () => {
  const src = read('lab/src/premium/chart.ts')
  assert.doesNotMatch(code('lab/src/premium/chart.ts'), /innerHTML|outerHTML|insertAdjacentHTML|style=|setAttribute\(\s*['"]style|\.style\b/)
  assert.match(src, /document\.createElementNS\(SVG_NS, tag\)/)
  assert.match(src, /document\.createTextNode\(c\)/)
  const { chartSvg, domSvg } = await import('../lab/src/premium/chart.ts')
  globalThis.document = {createElementNS: (ns, tag) => new FakeNode(tag, ns), createTextNode: data => ({data})}
  try {
    const i = input(form({rows: [{amount: '2999.75', due: '2027-01-10', kind: 'promise'}, {amount: '2000', due: '2027-01-20', kind: 'debt'}, {amount: '1000', due: '2027-02-01', kind: 'promise'}]}))
    const t = insight.timelineFor(i, 'as_entered'), facts = insight.factsOf(t)
    const fmt = b => insight.shown(b, 6)
    const svg = chartSvg(domSvg, t, facts, {fmt, title: 'Balance over time', desc: 'Words'})
    assert.equal(svg.ns, 'http://www.w3.org/2000/svg')
    assert.equal(svg.attrs.role, 'img')
    assert.deepEqual(svg.children.slice(0, 2).map(c => [c.name, c.text]), [['title', 'Balance over time'], ['desc', 'Words']])
    const all = []; const visit = n => { all.push(n); for (const c of n.children ?? []) if (c instanceof FakeNode) visit(c) }; visit(svg)
    for (const n of all) assert.equal('style' in n.attrs, false)
    const texts = all.filter(n => n.name === 'text').map(n => n.text)
    assert.ok(texts.includes(`Reserve ${fmt(t.reserve)}`) && texts.includes('Reserve 500'))
    assert.ok(texts.includes('Balance 5,000') && texts.includes('Zero'))
    assert.ok(texts.includes('Below the reserve on 2027-01-20') && texts.includes('Below zero on 2027-02-01'))
    // Dates are removed first, so every remaining figure must be one of the exact formatted amounts.
    for (const n of texts) for (const figure of n.replace(/\b\d{4}-\d{2}-\d{2}\b/g, '').match(/[0-9][0-9,]*(\.[0-9]+)?/g) ?? [])
      assert.ok([t.balance, t.reserve, ...t.points.map(p => p.balance_after)].map(fmt).includes(figure), `${figure} in "${n}"`)
    assert.equal(all.filter(n => n.name === 'circle').length, 2, 'the reserve and zero crossings are marked')
    // The page's figure format and this one agree.
    for (const b of ['0', '1', '-1500000000', '18500000000', '1234567890123', '500000']) assert.equal(fmt(b), units(b))
  } finally { delete globalThis.document }
})

test('HV-T12. no comparison duplicate: a 10% what-if has no "Balance falls 10%" row, names its fall, and the break-even row is there', async () => {
  const { comparisonRows } = await import('../lab/src/premium/compare.ts')
  const rows = comparisonRows(input(form({fallPercent: '10'})))
  const names = rows.map(r => r.name)
  assert.deepEqual(names, ['Your what-if (balance falls 10%)', 'Balance unchanged', 'Balance falls 25%', 'Balance falls 50%', 'At the break-even fall (46.00%)'])
  const atBe = rows.at(-1)
  assert.equal(atBe.remaining, '0')
  assert.equal(atBe.result, 'Fits')
  assert.equal(comparisonRows(input(form({fallPercent: '25'}))).filter(r => r.name === 'Balance falls 25%').length, 0)
  assert.equal(comparisonRows(input(form({planned: '4000'}))).some(r => r.name.startsWith('At the break-even')), false)
  assert.equal(comparisonRows(input(form({planned: '4000'})))[0].result, 'Does not fit')
})

test('HV-A4. the break-even row never repeats a row already shown: it tags the equal row instead', async () => {
  const { comparisonRows, BREAK_EVEN_TAG } = await import('../lab/src/premium/compare.ts')
  // 10000 x (1 - f) >= 7500: break-even 25% exactly, a fixed fall.
  const fixed = comparisonRows(input(form({balance: '10000', reserve: '0', planned: '', rows: [{amount: '7500', due: '2027-01-10', kind: 'debt'}]})))
  assert.deepEqual(fixed.map(r => r.name), ['Your what-if', 'Balance falls 10%', 'Balance falls 25%' + BREAK_EVEN_TAG, 'Balance falls 50%'])
  // The visitor's own fall equals the break-even fall: 4000 x (1 - f) >= 3000 at 25%.
  const own = comparisonRows(input(form({balance: '4000', reserve: '0', planned: '', fallPercent: '25', rows: [{amount: '3000', due: '2027-01-10', kind: 'debt'}]})))
  assert.deepEqual(own.map(r => r.name), ['Your what-if (balance falls 25%) (the break-even fall)', 'Balance unchanged', 'Balance falls 10%', 'Balance falls 50%'])
  // Break-even at 0%: the unchanged balance row is the break-even row.
  const zero = comparisonRows(input(form({planned: '3299.999999', fallPercent: '10'})))
  assert.ok(zero.some(r => r.name === 'Balance unchanged' + BREAK_EVEN_TAG))
  for (const rows of [fixed, own, zero]) {
    const keys = rows.map(r => [r.available, r.remaining, r.delta_available].join('|'))
    assert.equal(new Set(keys).size, keys.length, 'no two rows with the same figures')
  }
})

test('HV-F7. the chart legend fits: one line per crossing, the picture grows to hold them, and each line fits the width', async () => {
  const { chartSvg, markupSvg, legendLines, plotHeight, WIDTH, LEGEND_LINE, PLOT_HEIGHT } = await import('../lab/src/premium/chart.ts')
  const both = {stops: {kind: 'already', date: '2026-12-21'}, runOut: '2027-02-01'}
  assert.deepEqual(legendLines(both), ['Below the reserve from the start (2026-12-21)', 'Below zero on 2027-02-01'])
  assert.equal(plotHeight(both), PLOT_HEIGHT + 2 * LEGEND_LINE)
  assert.equal(plotHeight({stops: {kind: 'never'}, runOut: null}), PLOT_HEIGHT + LEGEND_LINE)
  // 11 px bold text runs under 7 units a character in system fonts; every line fits the 344 units between margins.
  for (const line of legendLines(both)) assert.ok(line.length * 7 <= WIDTH - 16, line)
  const rows = [{amount: '3000', due: '2027-01-10', kind: 'promise'}, {amount: '2000', due: '2027-01-20', kind: 'debt'}, {amount: '1000', due: '2027-02-01', kind: 'promise'}]
  const t = insight.timelineFor(input(form({reserve: '6000', rows})), 'as_entered'), facts = insight.factsOf(t)
  const svg = chartSvg(markupSvg, t, facts, {fmt: b => insight.shown(b, 6), title: 'x', desc: 'y'}).markup
  const box = Number(/viewBox="0 0 360 (\d+)"/.exec(svg)[1])
  const ys = [...svg.matchAll(/class="chart-legend" x="8" y="([\d.]+)"/g)].map(m => Number(m[1]))
  assert.equal(ys.length, 2)
  for (const y of ys) assert.ok(y + 3 <= box, `legend line at ${y} inside ${box}`)
  // "already": the start point is marked.
  assert.match(svg, /<circle class="chart-mark" cx="8" /)
})

test('HV-F10. no announcement while typing; one announcement when the basis changes', () => {
  const premium = read('lab/src/Premium.vue')
  assert.match(premium, /const statusText = computed\(\(\) => phase\.value === 'loading' \? T\.loading : phase\.value === 'failed' \? T\.failed : ''\)/)
  assert.match(template('lab/src/Premium.vue'), /<p v-if="phase === 'ready' && !input" class="note">\{\{ T\.needInput \}\}<\/p>/)
  const tl = read('lab/src/premium/timeline.ts')
  assert.equal((tl.match(/role: 'status'/g) ?? []).length, 1, 'one status node in the timeline module')
  assert.match(tl, /status\.textContent = `\$\{label\}\. \$\{headlineFor\(input, value\)\.join\(' '\)\}`/)
  assert.doesNotMatch(tl.slice(tl.indexOf('const render = ()'), tl.indexOf('const radios')), /status\.textContent/, 'rendering for a new input announces nothing')
})

test('HV-T13. exports: human units only, a round trip to base units, unit and decimals lines, the notice first, the formula guard', () => {
  const i = input({...EXAMPLE_FIXED, rows: [...EXAMPLE_FIXED.rows, {amount: '0.000001', due: '2027-03-01', kind: 'debt'}, {amount: '12.5', due: '2027-03-02', kind: 'promise'}]})
  const N = copy.EXPORT_NOTICE
  for (const basis of ['as_entered', 'with_whatif']) {
    const csv = insight.labCsv(i, basis, N), json = JSON.parse(insight.labJson(i, basis, N))
    const lines = csv.trimEnd().split('\n')
    assert.equal(lines[0], `"${N}"`)
    assert.deepEqual(lines.slice(1, 3), ['unit,units', 'decimals,6'])
    assert.equal(lines[3], 'amounts,"Amounts are in units with up to 6 decimal places, not in base units."')
    assert.equal(json.notice, N); assert.equal(Object.keys(json)[0], 'hypothetical'); assert.equal(json.unit, 'units'); assert.equal(json.decimals, 6)
    const t = insight.timelineFor(i, basis)
    const base = [t.balance, t.reserve, t.start, ...t.points.flatMap(p => [p.amount, p.left_after, p.balance_after])]
    const human = [json.balance, json.reserve, json.start_after_reserve, ...json.timeline.flatMap(p => [p.amount, p.left_after_reserve, p.balance_after])]
    const toBase = h => { const [w, f = ''] = h.replace('-', '').split('.'); const v = BigInt(w) * 10n ** 6n + BigInt(f.padEnd(6, '0')); return String(h.startsWith('-') ? -v : v) }
    assert.deepEqual(human.map(toBase), base)
    for (const h of human) {
      assert.match(h, /^-?(0|[1-9][0-9]*)(\.[0-9]{1,6})?$/)
      assert.ok(h.replace(/[-.]/g, '').length <= insight.shown(toBase(h), 6).replace(/[^0-9]/g, '').length, h)
      assert.ok(csv.includes(h))
    }
    assert.doesNotMatch(csv, /[0-9]{11,}/, 'no base-unit integers')
    assert.equal(json.basis, basis)
    // 18500 x (1 - f) >= 1500 + 11600.000001 + 12.5 + 2400: f <= 16.1486...%, so 1614 bps.
    assert.equal(json.break_even_bps, 1614); assert.equal(json.break_even_percent, '16.14%')
    assert.match(csv, /^break_even,bps,1614,16\.14%$/m)
    assert.match(csv, new RegExp(`^basis,${basis}$`, 'm'))
  }
  // The formula guard holds for any cell that starts like a formula and is not a number.
  const evil = insight.labCsv(i, 'as_entered', '=HYPERLINK("x")')
  assert.equal(evil.split('\n')[0], `"'=HYPERLINK(""x"")"`)
  assert.match(insight.labCsv(input(form({reserve: '6000'})), 'as_entered', N), /^start_after_reserve,-1000$/m)
})

test('HV-T14. the headline covers every case in plain words, names its basis, and never states advice, a price or an instruction', () => {
  const H = insight.headlineOf
  const cases = [
    [{stops: {kind: 'never'}, runOut: null}, {kind: 'bps', bps: 2162}, {basis: 'as_entered', planned: false},
      ['Without your what-if, your plan stays within your reserve through every payment you entered.', 'It survives a balance fall of up to 21.62%.', null]],
    [{stops: {kind: 'date', date: '2027-01-20'}, runOut: '2027-02-01'}, {kind: 'none'}, {basis: 'with_whatif', planned: true},
      ['With your what-if, your plan stays within your reserve until 2027-01-20.', 'With the planned payment, it does not fit even with no balance fall.', 'With your what-if, your balance would run out on 2027-02-01.']],
    [{stops: {kind: 'already', date: '2026-12-21'}, runOut: null}, {kind: 'all'}, {basis: 'as_entered', planned: false},
      ['Without your what-if, your plan already cuts into your reserve today (2026-12-21).', 'It fits even if the balance falls to zero.', null]],
    [{stops: {kind: 'date', date: '2027-02-13'}, runOut: null}, {kind: 'bps', bps: 324}, {basis: 'with_whatif', planned: true, voice: 'sample'},
      ['With the what-if, the sample plan stays within the reserve until 2027-02-13.', 'With the planned payment, it survives a balance fall of up to 3.24%.', null]]
  ]
  for (const [facts, be, options, [stops, margin, runOut]] of cases) assert.deepEqual(H(facts, be, options), {stops, margin, runOut})
  const words = cases.flatMap(([f, b, o]) => Object.values(H(f, b, o))).join(' ') + insight.MARGIN_BASIS + insight.MARGIN_BASIS_SAMPLE
  assert.doesNotMatch(words, /\b(should|recommend|advise|buy|sell|price|invest|must|we suggest)\b/i)
  // The sample voice never says "your".
  assert.doesNotMatch(Object.values(H(cases[3][0], cases[3][1], cases[3][2])).join(' ') + insight.MARGIN_BASIS_SAMPLE, /\byour?\b/i)
})

test('HV-F1. the stressed case: a planned payment of 9,000 and a 20% fall open on "With your what-if", and no unqualified "stays within" sits next to "does not fit"', async () => {
  const { headlineFor } = await import('../lab/src/premium/timeline.ts')
  // A stressed case from the walkthrough: the example with a planned 9,000 and a 20% fall.
  const stressed = input({...EXAMPLE_FIXED, planned: '9000', fallPercent: '20'})
  assert.equal(insight.hasWhatIf(stressed), true)
  assert.equal(insight.defaultBasis(stressed), 'with_whatif')
  assert.equal(insight.defaultBasis(input(form({planned: '', fallPercent: ''}))), 'as_entered')
  assert.equal(insight.defaultBasis(input(form({planned: '', fallPercent: '5'}))), 'with_whatif')
  assert.equal(insight.defaultBasis(input(form({planned: '0', fallPercent: ''}))), 'as_entered')
  const open = headlineFor(stressed, insight.defaultBasis(stressed))
  assert.match(open[0], /^With your what-if, your plan /)
  assert.match(open[1], /^With the planned payment, it does not fit even with no balance fall\.$/)
  // 14,800 after the fall, less the reserve and the planned 9,000: 4,300; the payments of 01-09 and 01-16 take it to
  // -700, so the plan with the what-if stops fitting on 01-16. Never "through every payment".
  assert.equal(open[0], 'With your what-if, your plan stays within your reserve until 2027-01-16.')
  // Every case and basis: a "stays within" sentence always names its basis, and a "does not fit" names the
  // planned payment when there is one.
  for (const f of [{...EXAMPLE_FIXED, planned: '9000', fallPercent: '20'}, {...EXAMPLE_FIXED, planned: '6000'}, form({planned: '6000'}), form({planned: '3000', fallPercent: '0'}), EXAMPLE_FIXED, form({planned: ''})])
    for (const basis of ['as_entered', 'with_whatif']) {
      const [stops, margin] = headlineFor(input(f), basis)
      assert.match(stops, basis === 'as_entered' ? /^Without your what-if, / : /^With your what-if, /)
      if (/does not fit/.test(margin) && f.planned.trim() && f.planned !== '0') assert.match(margin, /^With the planned payment, /)
    }
  const tl = read('lab/src/premium/timeline.ts')
  assert.match(tl, /const basis = \(\) => chosen \?\? defaultBasis\(input\)/)
})

// ---- Gate and bundle -------------------------------------------------------------------------------------

const out = mkdtempSync(join(tmpdir(), 'lab-hv1-'))
const noBuild = without(LAB_BUILD)
const built = noBuild ? null : spawnSync(process.execPath, ['lab/build.mjs', out], {encoding: 'utf8', env: {...process.env, NO_COLOR: '1'}})
test.after(() => rmSync(out, {recursive: true, force: true}))

test('HV-T15. no holder logic in the public bundle: the new markers are only under premium/', {skip: noBuild}, () => {
  assert.equal(built.status, 0, built.stderr)
  const pub = readdirSync(join(out, 'assets')).map(f => read(join(out, 'assets', f))).join('\n') + read(join(out, 'index.html'))
  const timeline = read(join(out, 'premium/timeline.js')), compare = read(join(out, 'premium/compare.js'))
  // The sample's alt text (public, static words) repeats the headline sentences, so they are not markers here.
  const markers = ['tenorlock-lab-gated:insight', 'tenorlock-lab-gated:chart', 'Planned payment (today)', 'At the break-even fall', 'Below the reserve on', 'break_even_bps']
  for (const m of markers) assert.ok(!pub.includes(m), `public bundle holds ${m}`)
  for (const m of ['tenorlock-lab-gated:insight', 'tenorlock-lab-gated:chart', 'survives a balance fall of up to', 'Planned payment (today)', 'break_even_bps'])
    assert.ok(timeline.includes(m), `timeline.js lacks ${m}`)
  assert.ok(compare.includes('At the break-even fall') && compare.includes('balance_shock_bps'))
  assert.deepEqual(readdirSync(join(out, 'premium')).sort(), ['compare.js', 'timeline.js'])
})

test('HV-T15 (sources). no public source file uses a holder function or reaches premium/', () => {
  // Minified bundles keep no source names, so the names are checked in the public source files only, and no public
  // source file reaches premium/ by any import spelling (static, dynamic, relative or through ../).
  for (const name of ['breakEvenFall', 'fitsAtBps', 'factsOf', 'headlineOf', 'timelineFor', 'chartSvg', 'renderSample'])
    for (const f of walk('lab/src').filter(f => !f.includes('/premium/'))) assert.ok(!code(f).includes(name), `${f} uses ${name}`)
  for (const f of walk('lab/src').filter(f => !f.includes('/premium/')))
    assert.doesNotMatch(code(f), /(?:from|import)\s*\(?\s*['"`][^'"`]*\bpremium\//, f)
})

// The sample served from a file: an assets fake that knows only that file answers 404 otherwise, and the Worker's
// headers lock the SVG down.
async function checkSampleServed(file) {
  const files = world({env: {ASSETS: {async fetch(request) {
    const path = new URL(request.url).pathname
    return path === '/sample.svg' ? new Response(read(file), {headers: {'content-type': 'image/svg+xml'}}) : new Response('missing', {status: 404})
  }}}})
  const sample = await files.call('/sample.svg', {method: 'GET'})
  assert.equal(sample.status, 200)
  assert.equal(await sample.text(), CHECKED_IN.svg)
  assert.match(sample.headers.get('content-security-policy') ?? '', /default-src 'none'/)
  assert.equal(sample.headers.get('x-content-type-options'), 'nosniff')
  assert.equal((await files.call('/no-such-file.svg', {method: 'GET'})).status, 404)
}

test('HV-T16. both gated files are 404 without a pass and 200 with one; the sample is a public static file; no new route', async () => {
  const w = world()
  w.rpc.hold(KEYS[0].address, THRESHOLD)
  for (const p of ['/premium/compare.js', '/premium/timeline.js', '/premium/insight.js', '/premium/chart.js'])
    assert.equal((await w.call(p, {method: 'GET'})).status, 404, p)
  const {response} = await w.signIn(KEYS[0])
  const cookie = cookieOf(response)
  for (const p of ['/premium/compare.js', '/premium/timeline.js']) assert.equal((await w.call(p, {method: 'GET', headers: {cookie}})).status, 200, p)
  assert.equal((await w.call('/sample.svg', {method: 'GET'})).status, 200)
  await checkSampleServed('lab/public/sample.svg')
  const worker = read('src/lab/worker.ts')
  const routes = /const ROUTES[^{]*\{([^}]*)\}/.exec(worker)[1]
  for (const m of routes.matchAll(/'([^']+)'\s*:/g)) assert.match(m[1], /^\/api\/lab\//)
  assert.match(read('lab/src/Premium.vue'), /const COMPARE_URL = '\/premium\/compare\.js'\nconst TIMELINE_URL = '\/premium\/timeline\.js'/)
})

test('HV-T16 (built sample). the sample of the real build is served as a public static file', {skip: noBuild}, async () => {
  await checkSampleServed(join(out, 'sample.svg'))
})

test('HV-T17. the sample is static, holds no script, matches a fresh rendering of the checked-in files, and shows a crossing with its date and the break-even fall', async () => {
  const { renderSample, sampleAltModule, SAMPLE_AS_OF, SAMPLE_FORM, SAMPLE_BASIS } = await import('../lab/src/premium/sample.ts')
  const fresh = renderSample()
  // The checked-in files, read as they are: test builds go to a temporary folder and never rewrite them.
  assert.equal(CHECKED_IN.svg, fresh.svg, 'lab/public/sample.svg is stale: run npm run build:lab')
  assert.equal(CHECKED_IN.alt, sampleAltModule(fresh), 'lab/src/sample-alt.ts is stale: run npm run build:lab')
  assert.match(read('lab/build.mjs'), /if \(!process\.argv\[2\]\) \{\n  const sample = renderSample\(\)/)
  assert.doesNotMatch(fresh.svg, /<script|<foreignObject|\son[a-z]+=|javascript:|href=|style=|<style/i)
  // What it shows: with the what-if, the plan stops fitting on a marked date, and the break-even fall (3.24%) is
  // smaller than the what-if's 10%.
  assert.equal(SAMPLE_BASIS, 'with_whatif')
  assert.match(fresh.svg, />With the what-if, the sample plan stays within<\/text><text[^>]*>the reserve until 2027-02-13\.</)
  assert.match(fresh.svg, /survives a balance<\/text><text[^>]*>fall of up to 3\.24%\./)
  assert.match(fresh.svg, /<circle class="chart-mark" /)
  assert.match(fresh.svg, />Below the reserve on 2027-02-13</)
  assert.equal(insight.breakEvenFall(input(SAMPLE_FORM)).bps, 324)
  // No "your" anywhere in the picture or its alt text, and no repeated label: the figcaption carries it.
  for (const text of [fresh.svg, fresh.alt]) { assert.doesNotMatch(text, /\byour?\b/i); assert.doesNotMatch(text, /Not your numbers|Sample:/) }
  const holder = template('lab/src/Holder.vue')
  assert.match(holder, /<img src="\/sample\.svg" :alt="SAMPLE_ALT"[^>]*>\s*<figcaption>\{\{ SAMPLE\.label \}\}<\/figcaption>/)
  assert.equal(copy.SAMPLE.label, 'Sample: what holders see, on sample numbers. Not your numbers. Example dates.')
  assert.equal(SAMPLE_AS_OF, '2027-01-04T00:00:00Z')
  // The free example is unchanged and still fits.
  assert.deepEqual(EXAMPLE.rows.map(r => r.days), [5, 12, 26, 40])
  const ex = input(EXAMPLE_FIXED)
  assert.equal(simulate(ex.baseline, ex.changes).scenario.arithmetic_result, 'fits')
  // The sample module is in no bundle: only build.mjs and the tests import it.
  for (const f of walk('lab/src')) if (!f.endsWith('premium/sample.ts')) assert.doesNotMatch(code(f), /sample\.ts/, f)
  const alt = await import('../lab/src/sample-alt.ts')
  assert.equal(alt.SAMPLE_ALT, fresh.alt)
})

test('HV-T17 (built sample). the build ships the checked-in sample and rewrites neither checked-in file', {skip: noBuild}, () => {
  assert.equal(read('lab/public/sample.svg'), CHECKED_IN.svg, 'the test build rewrote the checked-in sample')
  assert.equal(read('lab/src/sample-alt.ts'), CHECKED_IN.alt, 'the test build rewrote the checked-in alt text')
  assert.equal(read(join(out, 'sample.svg')), CHECKED_IN.svg)
})

test('HV-T18. CSP and headers stay as they were: no relaxation in _headers or the Worker headers', () => {
  const headers = read('lab/public/_headers')
  assert.match(headers, /script-src 'self' https:\/\/challenges\.cloudflare\.com; frame-src https:\/\/challenges\.cloudflare\.com; style-src 'self'; img-src 'self';/)
  assert.doesNotMatch(headers + read('src/lab/headers.ts'), /unsafe-inline|unsafe-eval|data:|blob:/)
})

// ---- Holder section and copy ----------------------------------------------------------------------------

test('HV-T19. the locked holder section: lede, sample, summary, the safety sentence, one details with privacy and placeholders, then the button', () => {
  const t = template('lab/src/Holder.vue')
  const at = s => { const i = t.indexOf(s); assert.ok(i >= 0, s); return i }
  const order = [at('T.lede'), at('class="sample"'), at('T.summary'), at('<p><strong>{{ T.safety }}</strong></p>'), at('<details'), at('T.start')]
  assert.deepEqual([...order].sort((a, b) => a - b), order)
  const details = t.slice(at('<details'), at('</details>'))
  assert.equal(t.split('<details').length, 2, 'one details element')
  for (const s of ['T.privacy', 'T.placeholders', 'T.links', 'T.notBenefit', 'T.identity', 'T.how', 'T.finality', 'T.cookie']) assert.ok(details.includes(s), s)
  const outside = t.replace(details, '')
  assert.ok(!outside.includes('T.privacy') && !outside.includes('T.placeholders') && !outside.includes('T.links'))
  assert.ok(outside.indexOf('<p><strong>{{ T.safety }}</strong></p>') >= 0, 'safety visible without opening')
  // All six holder features are named: stops fitting, largest fall, chart, comparison, timeline, export.
  assert.equal(copy.HOLDER.lede, 'Holders can see when a plan stops fitting, how large a fall it survives, a chart of the balance over time, a scenario comparison and a due-date timeline, plus an export.')
  for (const f of ['stops fitting', 'how large a fall', 'a chart of the balance', 'a scenario comparison', 'a due-date timeline', 'an export'])
    assert.ok(copy.HOLDER.lede.includes(f), f)
  // The pass is not re-checked by a page already open: the wording says so.
  assert.equal(copy.HOLDER.unlocked, 'Holder features are unlocked in this browser for up to a day. An open page can keep the holder views it has loaded until it is reloaded.')
  assert.deepEqual(copy.HOLDER.summary, ['Checking asks for one signature of a plain-text message. It moves nothing.',
    'Your wallet address is sent to TENORLOCK\'s lab server and to a blockchain data provider.'])
  assert.equal(copy.HOLDER.safety, 'Signing grants no permission to spend or move anything. TENORLOCK never asks for your recovery phrase or private key.')
  assert.match(copy.HOLDER.detailsHint, /How checking works, privacy and what holding means/)
  assert.match(t, /<figure v-if="!unlocked\(\)" class="sample">/)
})

test('HV-T20. copy fixes: "[Contract identification pending]", no "Official" anywhere in the lab, the limit text says passes', () => {
  assert.ok(copy.HOLDER.links.some(l => l.pending === '[Contract identification pending]'))
  for (const f of [...walk('lab/src'), 'lab/index.html']) assert.doesNotMatch(read(f), /Official/i, f)
  assert.equal(copy.STATE_TEXT.limit, 'Too many passes for this account today (UTC). Please try again tomorrow.')
})

const FORBIDDEN = /\b(metamask|coinbase|rabby|rainbow|phantom|trust ?wallet|ledger|trezor|walletconnect|zerion|okx|binance|uniswap|robinhood|pons|usdg|usdc|usdt|eth|ether|bitcoin|btc|audit(ed|s)?|partner(s|ship)?|buy|buying|invest(ment|ing)?|profit|guarantee[ds]?|yield|returns|price)\b/i
test('HV-T21. wording scan of the new copy and the sample: no ticker, token name, wallet brand, venue, buying or claim words; no em dash', () => {
  const words = [copy.HOMEPAGE_LINE, copy.INTRO.labLine, ...Object.values(copy.SIMULATOR.explain), copy.SIMULATOR.example, copy.SIMULATOR.exampleConfirm,
    copy.HOLDER.lede, ...copy.HOLDER.summary, copy.HOLDER.detailsLabel, copy.HOLDER.detailsHint, ...Object.values(copy.SAMPLE), insight.MARGIN_BASIS,
    insight.EXPORT_UNIT_NOTE, read('lab/public/sample.svg'), read('lab/src/sample-alt.ts')]
  for (const w of words) assert.doesNotMatch(w, FORBIDDEN, w)
  for (const f of [...walk('lab/src'), 'lab/public/sample.svg', 'lab/build.mjs']) assert.doesNotMatch(read(f), /\u2014/, f)
})

test('HV-T21 (built lab). wording scan of the gated modules and the sample as built', {skip: noBuild}, () => {
  const shipped = [join(out, 'premium/compare.js'), join(out, 'premium/timeline.js'), join(out, 'sample.svg')].map(read).join('\n')
  assert.doesNotMatch(shipped, /\b(robinhood|metamask|uniswap|buy now|audited|partnership)\b/i)
})

test('HV-T22. the details element is native and its summary names what is inside', () => {
  const t = template('lab/src/Holder.vue')
  assert.match(t, /<details class="details">\s*<summary>\{\{ T\.detailsLabel \}\}<\/summary>/)
  assert.equal(copy.HOLDER.detailsLabel, 'How checking works, privacy and what holding means')
  assert.doesNotMatch(read('lab/src/style.css'), /details[^{]*\{[^}]*display:\s*none/)
})

test('HV-T23 to HV-T25 (static part). under 560 px tables stack into labelled rows, payment fields stack, the chart scales to its box', () => {
  const css = read('lab/src/style.css')
  const narrow = css.slice(css.indexOf('@media (max-width: 560px)'))
  assert.match(narrow, /\.row \{ grid-template-columns: minmax\(0, 1fr\); \}/)
  assert.match(narrow, /table\.stack td::before \{ content: attr\(data-label\)/)
  assert.match(css, /\.chart \{ display: block; width: 100%; height: auto;/)
  assert.match(read('lab/src/premium/dom.ts'), /el\('td', \{'data-label': head\[i \+ 1\]\}, c\)/)
  for (const col of ['T.without', 'T.withWhatIf', 'T.difference']) assert.match(template('lab/src/Simulator.vue'), new RegExp(`:data-label="${col.replace('.', '\\.')}"`))
})

test('HV-A6. an impossible due date is refused at the form, so the engine never receives one', () => {
  const base = {...EXAMPLE_FIXED, rows: [{amount: '100', due: '2027-02-30', kind: 'promise'}]}
  for (const due of ['2027-02-30', '2027-04-31', '2027-13-01', '2027-00-10', '2026-02-29']) {
    const r = buildInput({...base, rows: [{...base.rows[0], due}]}, '2027-01-04T00:00:00Z')
    assert.deepEqual([r.ok, r.field, r.message], [false, 'row-0-due', 'Choose a due date.'], due)
  }
  assert.equal(buildInput({...base, rows: [{...base.rows[0], due: '2028-02-29'}]}, '2027-01-04T00:00:00Z').ok, true, 'a real leap day')
})

test('HV-T25. the reserve label sits at the left end of its line, away from crossing marks at the right', () => {
  const src = read('lab/src/premium/chart.ts')
  assert.match(src, /text\('chart-label', \[LEFT \+ 2, reserveY - 4\], `Reserve \$\{words\.fmt\(t\.reserve\)\}`, 'start', HOT\)/)
  const svg = CHECKED_IN.svg
  const label = /<text class="chart-label" x="([0-9.]+)"[^>]*>Reserve 1,500<\/text>/.exec(svg)
  const mark = /<circle class="chart-mark" cx="([0-9.]+)"/.exec(svg)
  assert.ok(label && mark, 'label and crossing mark present')
  assert.ok(Number(label[1]) + 90 < Number(mark[1]), 'the label ends well before the crossing mark')
})

test('HV-T27. the unlocked wording is true: the holder views live only in the open page, so nothing of them survives a reload, and only the holder panel opens them', () => {
  const holder = read('lab/src/Holder.vue'), app = read('lab/src/App.vue'), premium = read('lab/src/Premium.vue')
  const script = p => (/<script[^>]*>([\s\S]*?)<\/script>/.exec(p) ?? ['', ''])[1]
  // The views exist only while the page's own flag is on. The flag is plain page memory: it starts off at every load.
  assert.match(script(app), /\nconst unlocked = ref\(false\)\n/)
  assert.equal([...app.matchAll(/\bunlocked\b/g)].length, 4, 'declared, the holder panel event and its setter, read by the views: nothing else')
  assert.match(app, /<Holder @unlocked="unlocked = \$event" \/>/)
  assert.match(app, /<Premium v-if="unlocked" :input="input" \/>/)
  // Nothing on the page keeps the flag or the views across a reload: no browser storage, no worker, no history state,
  // in any lab source file or the page itself. A reload starts from the flag off; only a new check can open the views.
  const files = [...readdirSync('lab/src').filter(f => /\.(vue|ts)$/.test(f)).map(f => `lab/src/${f}`), 'lab/index.html']
  assert.ok(files.length > 5 && files.includes('lab/src/Premium.vue') && files.includes('lab/src/main.ts'), files.join())
  for (const file of files)
    assert.doesNotMatch(read(file), /localStorage|sessionStorage|indexedDB|document\.cookie|caches\.|serviceWorker|history\.(push|replace)State|window\.name/, file)
  // Only the holder panel opens the views, and only from a check: the check's result, the pass probe on load, and sign-out
  // (which closes them). Any emit, in any quoting, counts: exactly these three exist.
  assert.equal([...holder.matchAll(/\bemit\s*\(/g)].length, 3)
  const emits = [...holder.matchAll(/\bemit\s*\(\s*['"`]unlocked['"`]\s*,\s*([^)]+)\)/g)].map(m => m[1])
  assert.deepEqual(emits, ["next === 'holder'", 'true', 'false'])
  assert.doesNotMatch(premium, /\bemit\s*\(/)
  // "Can keep" covers the earlier closes (sign-out, and the sign-out a disconnect or account switch triggers): the
  // sentence promises nothing about them, so they are not pinned here (HV-T19 pins the text).
})
