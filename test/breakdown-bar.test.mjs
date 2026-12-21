// The breakdown bar on Explain: one test per case of the design's bar rules. Shares are integers in thousandths
// of the track, computed from the atomic strings with BigInt, and always sum to exactly 1000.
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { breakdownBar, segmentWidths, overflowWidth, OVERFLOW_CAP } from '../app/src/lib/bar.ts'

// A determinate assessment with these atomic amounts (balance, owed split into obligations, reserve, proposal).
function a({balance, owed = [], reserve = '0', proposal = null, reliability = 'determinate'}) {
  return {reliability, balance, reserve, proposal, included: owed.map((v, i) => ({id: 'o' + i, outstanding: v}))}
}
const kinds = bar => bar.segments.map(s => s.kind)
const shares = bar => Object.fromEntries(bar.segments.map(s => [s.kind, s.share]))
const total = bar => bar.segments.reduce((n, s) => n + s.share, 0)
function wellFormed(bar) {
  assert.equal(total(bar), 1000, 'the shares sum to exactly 1000')
  for (const s of bar.segments) assert.ok(Number.isInteger(s.share) && s.share >= 0, `${s.kind} share ${s.share}`)
  assert.ok(Number.isInteger(bar.overflow) && bar.overflow >= 0 && bar.overflow <= OVERFLOW_CAP)
}

test('BB1. determinate fits: owed, reserve and free sum to 1000; the proposal sits inside free', () => {
  const bar = breakdownBar(a({balance: '5000', owed: ['1000', '500'], reserve: '1000', proposal: '500'}))
  wellFormed(bar)
  assert.deepEqual(kinds(bar), ['owed', 'reserve', 'proposal', 'free'])
  assert.deepEqual(shares(bar), {owed: 300, reserve: 200, proposal: 100, free: 400})
  assert.equal(bar.overflow, 0)
  assert.deepEqual(kinds(breakdownBar(a({balance: '5000', owed: ['1500'], reserve: '1000'}))), ['owed', 'reserve', 'free'], 'no proposal, no proposal segment')
})

test('BB2. determinate shortfall (proposal): free has zero width; the overshoot is past the track, capped at a third', () => {
  const bar = breakdownBar(a({balance: '5000', owed: ['1500'], reserve: '1000', proposal: '3100'}))
  wellFormed(bar)
  assert.deepEqual(shares(bar), {owed: 300, reserve: 200, proposal: 500})
  assert.ok(!kinds(bar).includes('free'))
  assert.equal(bar.overflow, 120)  // 600 over a balance of 5000
  assert.equal(breakdownBar(a({balance: '5000', owed: ['1500'], reserve: '1000', proposal: '50000'})).overflow, OVERFLOW_CAP)
})

test('BB3. commitments exceed the balance, owed alone above it: owed clamped to the track, hatched overflow, nothing else inside', () => {
  const bar = breakdownBar(a({balance: '1000', owed: ['1200'], reserve: '300'}))
  wellFormed(bar)
  assert.deepEqual(shares(bar), {owed: 1000})
  assert.equal(bar.overflow, 333)  // 500 over 1000 is half the track, capped at a third
  assert.equal(breakdownBar(a({balance: '1000', owed: ['1100']})).overflow, 100)
})

test('BB4. commitments exceed the balance, owed within it: owed in full, reserve clamped, overflow, no free', () => {
  const bar = breakdownBar(a({balance: '1000000000', owed: ['800000000'], reserve: '400000000'}))
  wellFormed(bar)
  assert.deepEqual(shares(bar), {owed: 800, reserve: 200})
  assert.equal(bar.overflow, 200)
})

test('BB5. unavailable: no bar', () => {
  assert.equal(breakdownBar(a({balance: '5000', owed: ['1500'], reserve: '1000', reliability: 'unavailable'})), null)
  assert.equal(breakdownBar({reliability: 'unavailable', balance: null, reserve: null, proposal: null, included: []}), null)
})

test('BB6. indeterminate: no bar, whatever the figures', () => {
  assert.equal(breakdownBar(a({balance: '5000', owed: ['1500'], reserve: '1000', reliability: 'indeterminate'})), null)
})

test('BB7. zero balance: no bar, since no proportions exist', () => {
  assert.equal(breakdownBar(a({balance: '0', owed: ['1500'], reserve: '1000'})), null)
  assert.equal(breakdownBar(a({balance: '0'})), null)
})

test('BB8. zero commitments: no owed segment, reserve and free only', () => {
  const bar = breakdownBar(a({balance: '4000', reserve: '1000'}))
  wellFormed(bar)
  assert.deepEqual(shares(bar), {reserve: 250, free: 750})
  assert.deepEqual(shares(breakdownBar(a({balance: '4000', owed: ['0', '0'], reserve: '1000'}))), {reserve: 250, free: 750})
})

test('BB9. a reserve set to 0 draws no reserve segment; an unset reserve is no bar at all', () => {
  const bar = breakdownBar(a({balance: '4000', owed: ['1000'], reserve: '0'}))
  wellFormed(bar)
  assert.deepEqual(shares(bar), {owed: 250, free: 750})
  assert.equal(breakdownBar({...a({balance: '4000', owed: ['1000']}), reserve: null}), null)
  assert.equal(breakdownBar({...a({balance: '4000', owed: ['1000']}), reserve: undefined}), null)
})

test('BB10. a positive amount under one thousandth is drawn 2 px wide, taken from the largest segment; a zero is never drawn', () => {
  const bar = breakdownBar(a({balance: '1000000', owed: ['1'], reserve: '0', proposal: '0'}))
  wellFormed(bar)
  assert.deepEqual(bar.segments, [{kind: 'owed', share: 0, tiny: true}, {kind: 'free', share: 1000, tiny: false}])
  assert.deepEqual(segmentWidths(bar), ['2px', 'calc(100.0% - 2px)'])
  const two = breakdownBar(a({balance: '10000000', owed: ['1'], reserve: '2', proposal: '7000000'}))
  wellFormed(two)
  assert.deepEqual(segmentWidths(two), ['2px', '2px', 'calc(70.0% - 4px)', '30.0%'])
  assert.deepEqual(segmentWidths(breakdownBar(a({balance: '5000', owed: ['1500'], reserve: '1000', proposal: '500'}))), ['30.0%', '20.0%', '10.0%', '40.0%'])
})

test('BB11. very large values (36-digit inputs, a 78-digit balance) take the same BigInt path without precision loss', () => {
  const balance = ((1n << 256n) - 1n).toString()
  assert.equal(balance.length, 78)
  const big = '9'.repeat(36)
  const bar = breakdownBar(a({balance, owed: [big, big], reserve: big, proposal: big}))
  wellFormed(bar)
  assert.deepEqual(shares(bar), {owed: 0, reserve: 0, proposal: 0, free: 1000})
  assert.ok(bar.segments.slice(0, 3).every(s => s.tiny))
  // 36-digit amounts against a balance of their own size: exact thirds of a 37-digit number.
  const third = '3'.repeat(36)
  const exact = breakdownBar(a({balance: '9'.repeat(36), owed: [third], reserve: third, proposal: third}))
  wellFormed(exact)
  assert.deepEqual(shares(exact), {owed: 334, reserve: 333, proposal: 333})
  // Excess on 36 digits is capped, never overflowing a float.
  assert.equal(breakdownBar(a({balance: '1', owed: [big]})).overflow, OVERFLOW_CAP)
})

test('BB12. rounding: uneven floors still sum to exactly 1000, leftovers go to the largest remainders, ties in segment order', () => {
  const thirds = breakdownBar(a({balance: '3', owed: ['1'], reserve: '1'}))
  assert.deepEqual(shares(thirds), {owed: 334, reserve: 333, free: 333})
  const seven = breakdownBar(a({balance: '7', owed: ['1', '1'], reserve: '3'}))
  wellFormed(seven)
  assert.deepEqual(shares(seven), {owed: 286, reserve: 428, free: 286})  // 285.7, 428.6, 285.7
  for (let b = 1n; b <= 61n; b += 3n) for (let o = 0n; o <= b; o += 5n) {
    const bar = breakdownBar(a({balance: String(b), owed: [String(o)], reserve: String((b - o) / 2n), proposal: String((b - o) / 3n)}))
    wellFormed(bar)
  }
  assert.equal(overflowWidth({segments: [], overflow: 333, overflowTiny: false}), '33.3%')
})

test('BB13. exact arithmetic only, malformed amounts draw nothing, and the bar on Explain carries no figure', () => {
  const lib = readFileSync(new URL('../app/src/lib/bar.ts', import.meta.url), 'utf8')
  assert.doesNotMatch(lib, /parseFloat|parseInt|Number\((?:a|o|v)\b|\bMath\.(?:round|ceil)\b/)
  for (const bad of ['1.5', '-1', '01', '1e3', '', 'x']) {
    assert.equal(breakdownBar(a({balance: '1000', owed: [bad], reserve: '0'})), null, bad)
    assert.equal(breakdownBar(a({balance: bad, owed: ['1'], reserve: '0'})), null, bad)
    assert.equal(breakdownBar(a({balance: '1000', owed: ['1'], reserve: '0', proposal: bad})), null, bad)
  }
  const view = readFileSync(new URL('../app/src/views/ExplainView.vue', import.meta.url), 'utf8')
  const el = view.slice(view.indexOf('<div v-if="bar"'), view.indexOf('</div>', view.indexOf('</div>', view.indexOf('<div v-if="bar"')) + 1) + 6)
  assert.match(el, /^<div v-if="bar" [^>]*aria-hidden="true"/)
  assert.doesNotMatch(el, /\{\{|title=|aria-label/, 'no number, label or tooltip')
})

test('BB14. an excess under one thousandth is drawn past the track at the 2 px minimum, never hidden; none, none drawn', () => {
  const bar = breakdownBar(a({balance: '1000000', owed: ['999999'], reserve: '2'}))
  wellFormed(bar)
  assert.deepEqual([bar.overflow, bar.overflowTiny], [0, true])
  assert.equal(overflowWidth(bar), '2px')
  const exact = breakdownBar(a({balance: '1000', owed: ['1000']}))
  assert.deepEqual([exact.overflow, exact.overflowTiny], [0, false])
  const big = breakdownBar(a({balance: '1000', owed: ['1100']}))
  assert.deepEqual([big.overflow, big.overflowTiny, overflowWidth(big)], [100, false, '10.0%'])
  const view = readFileSync(new URL('../app/src/views/ExplainView.vue', import.meta.url), 'utf8')
  assert.match(view, /<span v-if="bar\.overflow \|\| bar\.overflowTiny" class="bar-over /)
})
