// Signed amounts on screen: a genuinely negative amount is written with a true minus sign (U+2212) and its exact digits.
// Zero never carries a sign, a positive amount never gains one, and a shortfall stays a positive amount with words.
// Only the glyph is presentation: API values, receipts and exports keep the ASCII signed string.
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { MINUS, show, signed } from '../app/src/lib/amounts.ts'
import { explain } from '../app/src/lib/explain.ts'
import { exportCsv, exportJson } from '../app/src/lib/scenarios.ts'

const USDG = 'USDG'
// The amount text a row shows with its operator column, as the Explain table renders it.
const rowText = line => (line.sign ? line.sign + ' ' : '') + line.label + ' ' + line.amount

test('SA1. a negative amount gets U+2212 and its exact digits, with grouping and fraction kept', () => {
  assert.equal(MINUS, '\u2212')
  assert.equal(signed('-200000000', USDG), '\u2212200 USDG')
  assert.equal(signed('-1234500000', USDG), '\u22121,234.5 USDG')
  assert.doesNotMatch(signed('-200000000', USDG), /-/, 'no ASCII hyphen-minus')
  // The digits are the API string's, with grouping only.
  assert.equal(signed('-1234500000', USDG).slice(1).replace(/,/g, ''), show('1234500000', USDG).replace(/,/g, ''))
  assert.equal(signed('-1234500000', USDG, {symbol: false}), '\u22121,234.5')
})

test('SA2. zero is "0", whatever sign it arrives with; a positive amount carries no sign; a missing one keeps its word', () => {
  assert.equal(signed('0', USDG), '0 USDG')
  assert.equal(signed('-0', USDG), '0 USDG')
  for (const v of ['1', '200000000', '1234500000']) assert.equal(signed(v, USDG), show(v, USDG))
  assert.doesNotMatch(signed('200000000', USDG), /[+\u2212-]/)
  assert.equal(signed(null, USDG), 'Unknown')
  assert.equal(signed(undefined, USDG), 'Unknown')
  // A malformed amount is still refused loudly, never shown.
  assert.throws(() => signed('-1.5', USDG))
  assert.throws(() => signed('--1', USDG))
  assert.throws(() => signed('-000', USDG))
  assert.throws(() => signed('-01', USDG))
})

test('SA3. 18-decimal and 36-digit amounts lose no precision', () => {
  assert.equal(signed('-1', 'ETH'), '\u22120.000000000000000001 ETH')
  const big = '123456789012345678901234567890123456'
  assert.equal(signed('-' + big, 'ETH'), '\u2212' + show(big, 'ETH'))
  assert.equal(signed('-' + big, USDG), '\u2212123,456,789,012,345,678,901,234,567,890.123456 USDG')
})

const exceeding = {
  wallet_id: 'w', asset: 'USDG', asset_id: USDG, chain_id: 46630, reliability: 'determinate', reasons: [], warnings: [],
  arithmetic_result: 'shortfall', balance: '1000000000', reserve: '200000000', available: '-200000000', proposal: null, remaining: null, shortfall: '200000000',
  included: [{id: 'o1', source_ns: 'manual', source_id: 's', outstanding: '1000000000', category: 'savings', due_at: '2026-12-31T23:59:59Z'}],
  excluded: [], freshness: 'current', observation_age_seconds: 5, as_of: '2026-12-21T10:00:00Z', observation: null,
  coverage_detail: {included_count: 1, pending_conflicts: 0, register_reviewed_at: null}, last_known: null, notice: '', execution_authorized: false
}

test('SA4. commitments exceeding the balance: "= Available −200 USDG" once, no double negative, the headline stays positive with words', () => {
  const model = explain(exceeding)
  assert.equal(model.headline, 'Obligations and the reserve exceed the balance by 200 USDG.')
  const available = model.lines.find(l => l.label === 'Available')
  assert.equal(rowText(available), '= Available \u2212200 USDG')
  assert.equal([...rowText(available)].filter(c => c === '\u2212').length, 1)
  // A deduction row carries the minus before its label and a non-negative amount, so "− −200" cannot appear.
  for (const line of model.lines.filter(l => l.sign === '\u2212')) assert.doesNotMatch(line.amount, /^[\u2212-]/, line.label)
  for (const line of model.lines) assert.doesNotMatch(rowText(line), /\u2212\s*\u2212|-\d/, line.label)
  // A proposal that does not fit: Remaining is never shown, and the shortfall row is positive.
  const short = explain({...exceeding, available: '300000000', proposal: '500000000', shortfall: '200000000'})
  assert.deepEqual(short.lines.slice(-2).map(rowText), ['\u2212 Proposal 500 USDG', '= Shortfall 200 USDG'])
  assert.equal(explain({...exceeding, arithmetic_result: 'fits', available: '0', shortfall: null}).lines.find(l => l.label === 'Available').amount, '0 USDG')
})

test('SA5. Explain and Scenarios share the one formatter', () => {
  const view = readFileSync(new URL('../app/src/views/ScenariosView.vue', import.meta.url), 'utf8')
  assert.match(view, /import \{[^}]*\bsigned as signedAmount\b[^}]*\} from '\.\.\/lib\/amounts\.ts'/)
  assert.match(view, /const signed = \(v: string \| null\) => signedAmount\(v, asset\.value\)/)
  assert.doesNotMatch(view, /'\u2212'|\\u2212/, 'no local minus sign')
  const lib = readFileSync(new URL('../app/src/lib/explain.ts', import.meta.url), 'utf8')
  assert.match(lib, /label: 'Available', amount: signed\(a\.available, asset\)/)
  assert.equal(explain(exceeding).lines.find(l => l.label === 'Available').amount, signed('-200000000', USDG))
})

test('SA6. exports keep the ASCII signed string', () => {
  const figures = {balance: '1000000000', obligations: '1000000000', reserve: '200000000', available: '-200000000', remaining: null, reliability: 'determinate', reasons: [], arithmetic_result: 'shortfall'}
  const result = {as_of: '2026-12-21T10:00:00Z', asset: 'USDG', decimals: 6, changes: [], baseline: figures, scenario: figures,
    delta: {balance: '0', obligations: '0', reserve: '0', available: '0', remaining: null}}
  for (const text of [exportCsv(result), exportJson(result)]) {
    assert.match(text, /-200000000/)
    assert.doesNotMatch(text, /\u2212/)
  }
})
