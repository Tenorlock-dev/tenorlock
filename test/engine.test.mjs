// The domain engine. Pure functions only: no Worker, no database, no npm packages.
import test from 'node:test'
import assert from 'node:assert/strict'
import {
  ASSETS, MAX_UINT256, DomainError, findAsset, parseAtomic, parseHumanAmount, parseDueDate, parseInstant, formatUnits,
  checkObligation, transition, fundEscrow, freshnessOf, assessWallet, presentAssessment, coverageReport, REASONS,
  formatAmount, displayAmounts
} from '../src/core.ts'

const ETH = 'eip155:46630/slip44:60'
const USDG = 'eip155:46630/erc20:0x7E955252E15c84f5768B83c41a71F9eba181802F'
const AS_OF = '2026-12-18T12:00:00Z'
const code = (fn, expected, field) => assert.throws(fn, e => e instanceof DomainError && e.code === expected &&
  (field === undefined || e.field === field), `expected ${expected}`)

// --- Fixtures -------------------------------------------------------------------------------------
const usd = n => parseHumanAmount(n, 6)
const ob = (id, outstanding, extra = {}) => ({id, walletId: 'wal_1', assetId: USDG, category: 'debt', funding: 'unfunded',
  status: 'open', outstanding, dueAt: '2026-12-25T23:59:59Z', ...extra})
const observed = (amount, blockTime = '2026-12-18T11:59:56Z', extra = {}) =>
  ({id: 'obs_1', walletId: 'wal_1', assetId: USDG, status: 'ok', amount, blockTime, ...extra})
const brief = (extra = {}) => ({asOf: AS_OF, walletId: 'wal_1', assetId: USDG, assetStatus: 'docs_listed', pendingConflicts: 0, observation: observed(usd('1000')),
  reserve: usd('150'), proposal: usd('100'),
  obligations: [ob('o1', usd('250')), ob('o2', usd('150')), ob('o3', usd('100')), ob('o4', usd('80')), ob('o5', usd('120'))],
  ...extra})

// --- Property tests: a small seeded generator and an oracle that never uses BigInt ------------------
function rng(seed) { let s = seed >>> 0; return () => { s ^= s << 13; s >>>= 0; s ^= s >>> 17; s ^= s << 5; s >>>= 0; return s / 2 ** 32 } }
const digits = (r, max) => { const n = 1 + Math.floor(r() * max); let s = String(1 + Math.floor(r() * 9)); while (s.length < n) s += Math.floor(r() * 10); return r() < 0.05 ? '0' : s }
const cmp = (a, b) => a.length !== b.length ? a.length - b.length : a < b ? -1 : a > b ? 1 : 0
const addU = (a, b) => { let out = '', c = 0; for (let i = a.length - 1, j = b.length - 1; i >= 0 || j >= 0 || c; i--, j--) { const t = (+a[i] || 0) + (+b[j] || 0) + c; out = (t % 10) + out; c = t > 9 ? 1 : 0 } return out.replace(/^0+(?=.)/, '') }
const subU = (a, b) => { let out = '', c = 0; for (let i = a.length - 1, j = b.length - 1; i >= 0; i--, j--) { let t = +a[i] - (+b[j] || 0) - c; c = t < 0 ? 1 : 0; out = (t + 10 * c) + out } return out.replace(/^0+(?=.)/, '') }
const sub = (a, b) => { // signed decimal strings
  const na = a.startsWith('-'), nb = b.startsWith('-'), x = na ? a.slice(1) : a, y = nb ? b.slice(1) : b
  if (na !== nb) return (na ? '-' : '') + addU(x, y)
  const [big, small, neg] = cmp(x, y) >= 0 ? [x, y, na] : [y, x, !na]
  const r = subU(big, small); return r === '0' ? '0' : (neg ? '-' : '') + r
}

test('property: balance - obligations - reserve - proposal is exact up to 36-digit inputs', () => {
  const r = rng(46630)
  for (let i = 0; i < 400; i++) {
    const balance = i % 7 === 0 ? String(MAX_UINT256) : digits(r, i % 3 ? 36 : 78).slice(0, 77)
    const rows = Array.from({length: 1 + Math.floor(r() * 6)}, (_, k) => ob('o' + k, digits(r, 36).replace(/^0$/, '1')))
    const reserve = digits(r, 36), proposal = digits(r, 36)
    const a = assessWallet(brief({observation: observed(balance), reserve, proposal, obligations: rows}))
    let expected = balance
    for (const row of rows) expected = sub(expected, row.outstanding)
    expected = sub(expected, reserve)
    assert.equal(a.available, expected)
    assert.equal(a.remaining, sub(expected, proposal))
    assert.equal(a.shortfall, a.remaining.startsWith('-') ? a.remaining.slice(1) : '0')
    assert.equal(a.arithmetic_result, a.remaining.startsWith('-') ? 'shortfall' : 'fits')
    assert.equal(a.obligations, rows.reduce((s, row) => addU(s, row.outstanding), '0'))
  }
})

test('property: ETH (18) and USDG (6) round-trip exactly between human and atomic units', () => {
  const r = rng(7)
  for (const {decimals} of ASSETS) for (let i = 0; i < 500; i++) {
    const atomic = digits(r, 36)
    const human = formatUnits(atomic, decimals)
    assert.equal(parseHumanAmount(human, decimals), atomic)
    assert.equal(formatUnits(parseHumanAmount(human, decimals), decimals), human)
  }
})

// --- Fixed vectors ------------------------------------------------------------------------------------
test('the brief example: 1000 balance, 700 obligations, 150 reserve, 100 proposal leave 50 and fit', () => {
  const a = assessWallet(brief())
  assert.deepEqual([a.balance, a.obligations, a.reserve, a.available, a.proposal, a.remaining, a.shortfall, a.arithmetic_result],
    ['1000000000', '700000000', '150000000', '150000000', '100000000', '50000000', '0', 'fits'])
  assert.equal(a.reliability, 'determinate')
  assert.deepEqual(a.reasons, [])
  assert.equal(a.freshness, 'current')
  assert.equal(a.observation_age_seconds, 4)
  assert.deepEqual([a.asset, a.asset_id, a.decimals, a.chain_id, a.coverage, a.execution_authorized], ['USDG', USDG, 6, 46630, 'operator_declared', false])
  assert.equal(a.included.length, 5)
  assert.match(a.notice, /Not a statement of solvency/)
  assert.equal(assessWallet(brief({proposal: usd('200')})).shortfall, usd('50'))
})

test('without a proposal the result is what is available, and a deficit stays visible', () => {
  const a = assessWallet(brief({proposal: undefined}))
  assert.deepEqual([a.proposal, a.remaining, a.arithmetic_result], [null, '150000000', 'fits'])
  const deficit = assessWallet(brief({proposal: null, observation: observed(usd('500'))}))
  assert.deepEqual([deficit.available, deficit.shortfall, deficit.arithmetic_result], ['-350000000', '350000000', 'shortfall'])
})

test('assets: the registry holds testnet ETH and USDG only', () => {
  assert.deepEqual(ASSETS.map(a => [a.symbol, a.decimals, a.assetId]), [['ETH', 18, ETH], ['USDG', 6, USDG]])
  assert.equal(findAsset('USDG').assetId, USDG)
  assert.equal(findAsset(USDG.toLowerCase()).symbol, 'USDG')
  for (const bad of ['usdg', 'DEMO', 'eip155:1/slip44:60', 'eip155:46630/erc20:0x5fc5360D0000000000000000000000000000d168', null, 3])
    code(() => findAsset(bad), 'unknown_asset')
  assert.throws(() => { ASSETS[0].decimals = 6 })
})

test('mixed assets and mixed wallets are rejected, never added together', () => {
  const ethRow = ob('o9', '1', {assetId: ETH})
  code(() => assessWallet(brief({obligations: [ob('o1', '1'), ethRow]})), 'mixed_assets', 'obligations')
  code(() => assessWallet(brief({observation: observed('1', undefined, {assetId: ETH})})), 'mixed_assets', 'observation')
  code(() => assessWallet(brief({obligations: [ob('o1', '1', {walletId: 'wal_2'})]})), 'mixed_wallets', 'obligations')
  code(() => assessWallet(brief({observation: observed('1', undefined, {walletId: 'wal_2'})})), 'mixed_wallets', 'observation')
  code(() => assessWallet(brief({assetId: 'BTC'})), 'unknown_asset')
  const eth = assessWallet({...brief(), assetId: ETH, observation: observed('1', undefined, {assetId: 'ETH'}), obligations: [ob('o1', '1', {assetId: 'ETH'})], reserve: '0', proposal: '0'})
  assert.deepEqual([eth.asset, eth.decimals, eth.remaining], ['ETH', 18, '0'])
})

// --- Amounts ---------------------------------------------------------------------------------------
test('human amounts: only digits with an optional fraction, each other form has its own reason', () => {
  assert.equal(parseHumanAmount('120.00', 6), '120000000')
  assert.equal(parseHumanAmount('0.000001', 6), '1')
  assert.equal(parseHumanAmount('007', 6), '7000000')
  assert.equal(parseHumanAmount('0', 6), '0')
  assert.equal(parseHumanAmount('1.000000000000000001', 18), '1000000000000000001')
  assert.equal(parseHumanAmount('5', 0), '5')
  const cases = {
    excess_precision: [['1.0000001', 6], ['0.0000000000000000001', 18], ['1.0000000', 6], ['5.0', 0]],
    exponent_not_allowed: [['1e6', 6], ['1E6', 6], ['1.5e3', 6], ['2e-3', 6]],
    ambiguous_separator: [['1,000', 6], ['1 000', 6], ['1_000', 6], ["1'000", 6], ['1,5', 6], ['1 000', 6]],
    signed_amount: [['-1', 6], ['+1', 6], ['−1', 6]],
    invalid_amount: [['', 6], ['.5', 6], ['5.', 6], [' 5', 6], ['5 ', 6], ['0x10', 6], ['NaN', 6], ['1.2.3', 6], [5, 6], [null, 6]],
    amount_out_of_range: [['1' + '0'.repeat(30), 6], ['1'.repeat(37), 0]]
  }
  for (const [reason, list] of Object.entries(cases)) for (const [value, d] of list) code(() => parseHumanAmount(value, d, 'outstanding'), reason, 'outstanding')
  assert.equal(parseHumanAmount('9'.repeat(30) + '.999999', 6), '9'.repeat(36))
})

test('balances span 0 through 2^256 - 1; 2^256 is out of range, never truncated', () => {
  const max = '115792089237316195423570985008687907853269984665640564039457584007913129639935'
  assert.equal(String(MAX_UINT256), max)
  assert.equal(parseAtomic(max, 'balance'), MAX_UINT256)
  assert.equal(parseAtomic('0', 'balance'), 0n)
  code(() => parseAtomic(String(MAX_UINT256 + 1n), 'balance'), 'amount_out_of_range')
  code(() => parseAtomic('9'.repeat(79), 'balance'), 'amount_out_of_range')
  for (const bad of ['01', '-1', '1.0', '', ' 1', 1]) code(() => parseAtomic(bad, 'balance'), 'invalid_amount')
  code(() => parseAtomic('1'.repeat(37)), 'amount_out_of_range')
  const a = assessWallet(brief({observation: observed(max), proposal: null}))
  assert.equal(a.available, String(MAX_UINT256 - 850000000n))
  code(() => assessWallet(brief({observation: observed(String(MAX_UINT256 + 1n))})), 'amount_out_of_range', 'balance')
})

// --- Dates -----------------------------------------------------------------------------------------
test('dates: an offset is required, date-only means the end of that UTC day', () => {
  assert.equal(parseDueDate('2026-12-25'), '2026-12-25T23:59:59Z')
  assert.equal(parseDueDate('2026-12-25T10:00:00Z'), '2026-12-25T10:00:00Z')
  assert.equal(parseDueDate('2026-12-25T01:30:00+02:00'), '2026-12-24T23:30:00Z')
  assert.equal(parseDueDate('2026-12-31T23:00:00-05:00'), '2027-01-01T04:00:00Z')
  assert.equal(parseDueDate('2028-02-29'), '2028-02-29T23:59:59Z')
  code(() => parseDueDate('2026-12-25T10:00:00'), 'ambiguous_time', 'due_at')
  for (const missing of [undefined, null, '']) code(() => parseDueDate(missing), 'missing_due_date', 'due_at')
  for (const bad of ['2026-02-30', '2027-02-29', '2026-13-01', '2026-12-25T24:00:00Z', '2026-12-25T10:60:00Z',
    '2026-12-25 10:00:00Z', '2026-12-25t10:00:00z', '2026-12-25T10:00Z', '2026-12-25T10:00:00.5Z', '2026-12-25T10:00:00+15:00',
    '2026-12-25T10:00:00+05:60', '25/12/2026', '0999-01-01', '9999-12-31T23:00:00-02:00', 20261225])
    code(() => parseDueDate(bad), 'invalid_time', 'due_at')
  assert.equal(parseInstant('2026-12-18T09:00:00+14:00'), '2026-12-17T19:00:00Z')
})

// --- Obligations ---------------------------------------------------------------------------------------
test('obligation rows: funding, status and amounts must agree', () => {
  checkObligation(ob('o1', '1'))
  checkObligation(ob('o1', '0', {funding: 'escrow_funded'}))
  checkObligation(ob('o1', '150', {funding: 'partially_funded', escrowFundedAmount: '100'}))
  checkObligation(ob('o1', '0', {status: 'settled'}))
  code(() => checkObligation(ob('o1', '0')), 'zero_amount', 'outstanding')
  code(() => checkObligation(ob('o1', '5', {funding: 'escrow_funded'})), 'funding_mismatch', 'outstanding')
  code(() => checkObligation(ob('o1', '5', {funding: 'partially_funded'})), 'funding_mismatch', 'escrow_funded_amount')
  code(() => checkObligation(ob('o1', '5', {escrowFundedAmount: '1'})), 'funding_mismatch', 'escrow_funded_amount')
  code(() => checkObligation(ob('o1', '5', {category: 'hold'})), 'invalid_category')
  code(() => checkObligation(ob('o1', '5', {funding: 'paid'})), 'invalid_funding')
  code(() => checkObligation(ob('o1', '5', {status: 'closed'})), 'invalid_status')
  code(() => checkObligation(ob('o1', '5', {dueAt: null})), 'missing_due_date')
  code(() => checkObligation(ob('o1', '5', {dueAt: '2026-12-25'})), 'invalid_time')
  code(() => checkObligation(ob('o1', '1.5')), 'invalid_amount', 'outstanding')
})

test('status transitions are explicit; reopening needs a reason', () => {
  assert.equal(transition('open', 'open'), 'amend')
  assert.equal(transition('open', 'settled'), 'settle')
  assert.equal(transition('open', 'cancelled'), 'cancel')
  assert.equal(transition('settled', 'open', 'Paid twice by mistake'), 'reopen')
  assert.equal(transition('cancelled', 'open', 'Reinstated'), 'reopen')
  for (const reason of [undefined, null, '', '   ']) code(() => transition('settled', 'open', reason), 'reason_required', 'reason')
  for (const [from, to] of [['settled', 'cancelled'], ['cancelled', 'settled'], ['settled', 'settled'], ['cancelled', 'cancelled']])
    code(() => transition(from, to, 'any'), 'invalid_transition', 'status')
})

test('partially funded escrow: with 100 of a 250 obligation in escrow, 150 is deducted', () => {
  const partial = fundEscrow({outstanding: usd('250')}, usd('100'))
  assert.deepEqual(partial, {funding: 'partially_funded', outstanding: usd('150'), escrowFundedAmount: usd('100')})
  const a = assessWallet(brief({obligations: [ob('o1', usd('250'))], proposal: null}))
  const b = assessWallet(brief({obligations: [ob('o1', partial.outstanding, partial)], proposal: null}))
  assert.equal(a.obligations, usd('250'))
  assert.equal(b.obligations, usd('150'))
  assert.equal(b.included[0].escrow_funded_amount, usd('100'))
  const full = fundEscrow(partial, usd('150'))
  assert.deepEqual(full, {funding: 'escrow_funded', outstanding: '0', escrowFundedAmount: usd('250')})
  const c = assessWallet(brief({obligations: [ob('o1', '0', full)], proposal: null}))
  assert.deepEqual([c.obligations, c.excluded], ['0', [{id: 'o1', reason: 'escrow_funded'}]])
  code(() => fundEscrow({outstanding: '5'}, '6'), 'escrow_exceeds_outstanding')
  code(() => fundEscrow({outstanding: '5'}, '0'), 'zero_amount')
})

test('escrow-funded, settled and cancelled rows are excluded, each with its reason', () => {
  const a = assessWallet(brief({obligations: [ob('o1', usd('100')), ob('o2', '0', {funding: 'escrow_funded'}),
    ob('o3', usd('40'), {status: 'settled'}), ob('o4', usd('30'), {status: 'cancelled'}),
    ob('o5', '0', {status: 'settled', funding: 'escrow_funded'})], proposal: null}))
  assert.equal(a.obligations, usd('100'))
  assert.deepEqual(a.included.map(r => r.id), ['o1'])
  assert.deepEqual(a.excluded, [{id: 'o2', reason: 'escrow_funded'}, {id: 'o3', reason: 'settled'},
    {id: 'o4', reason: 'cancelled'}, {id: 'o5', reason: 'settled'}])
  assert.deepEqual([a.coverage_detail.included_count, a.coverage_detail.excluded_count], [1, 4])
})

test('overdue amounts keep counting in full', () => {
  const a = assessWallet(brief({obligations: [ob('o1', usd('700'), {dueAt: '2026-01-01T00:00:00Z'})]}))
  assert.equal(a.obligations, usd('700'))
})

// --- Freshness and reliability ------------------------------------------------------------------------
const at = seconds => new Date(Date.parse(AS_OF) - seconds * 1000).toISOString().slice(0, 19) + 'Z'
test('freshness boundaries: 60/61 s and 900/901 s', () => {
  const f = s => { const {freshness, ageSeconds} = freshnessOf(AS_OF, at(s)); return {freshness, ageSeconds} }
  assert.deepEqual(f(0), {freshness: 'current', ageSeconds: 0})
  assert.deepEqual(f(60), {freshness: 'current', ageSeconds: 60})
  assert.deepEqual(f(61), {freshness: 'aging', ageSeconds: 61})
  assert.deepEqual(f(900), {freshness: 'aging', ageSeconds: 900})
  assert.deepEqual(f(901), {freshness: 'stale', ageSeconds: 901})
  const r = s => assessWallet(brief({observation: observed(usd('1000'), at(s))}))
  assert.deepEqual([r(60).reliability, r(61).reliability, r(900).reliability, r(901).reliability],
    ['determinate', 'determinate', 'determinate', 'indeterminate'])
  assert.deepEqual(r(901).reasons, ['balance_stale'])
  assert.equal(r(901).arithmetic_result, 'fits')
  assert.equal(r(61).observation_age_seconds, 61)
})

test('every reliability case and every reason code', () => {
  const cases = [
    ['determinate', [], {}],
    ['indeterminate', ['balance_stale'], {observation: observed(usd('1000'), at(901))}],
    ['indeterminate', ['pending_conflicts'], {pendingConflicts: 2}],
    ['indeterminate', ['balance_stale', 'pending_conflicts'], {observation: observed(usd('1000'), at(5000)), pendingConflicts: 1}],
    ['unavailable', ['balance_unavailable'], {observation: null}],
    ['unavailable', ['balance_unavailable'], {observation: observed(null, null, {status: 'unavailable', errorCode: 'rpc_unavailable'})}],
    ['unavailable', ['balance_unavailable', 'rpc_rate_limited'], {observation: observed(null, null, {status: 'unavailable', errorCode: 'rpc_rate_limited'})}],
    ['unavailable', ['reserve_not_configured'], {reserve: null}],
    ['unavailable', ['asset_mismatch'], {observation: observed(null, null, {status: 'asset_mismatch'})}],
    ['unavailable', ['asset_mismatch'], {assetStatus: 'mismatch'}],
    ['unavailable', ['chain_mismatch'], {observation: observed(null, null, {status: 'chain_mismatch'})}],
    ['unavailable', ['observation_orphaned'], {observation: observed(usd('1000'), at(5), {status: 'superseded'})}],
    ['indeterminate', ['observation_in_future'], {observation: observed(usd('1000'), at(-6))}],
    ['unavailable', ['balance_stale', 'reserve_not_configured', 'pending_conflicts'], {observation: observed(usd('1000'), at(901)), reserve: null, pendingConflicts: 1}]
  ]
  const seen = new Set()
  for (const [reliability, reasons, extra] of cases) {
    const a = assessWallet(brief(extra))
    assert.equal(a.reliability, reliability, JSON.stringify(extra))
    assert.deepEqual(a.reasons, reasons, JSON.stringify(extra))
    reasons.forEach(r => seen.add(r))
    if (reliability === 'unavailable') {
      assert.equal(a.available, null)
      assert.equal(a.remaining, null)
      assert.equal(a.shortfall, null)
      assert.equal(a.arithmetic_result, null)
    } else assert.notEqual(a.arithmetic_result, null)
  }
  assert.deepEqual([...seen].sort(), [...REASONS].sort())
  assert.equal(assessWallet(brief({reserve: '0'})).reliability, 'determinate')
})

test('missing inputs never become zero: only the fields that depend on them are null', () => {
  const noReserve = assessWallet(brief({reserve: null}))
  assert.deepEqual([noReserve.balance, noReserve.reserve, noReserve.obligations], ['1000000000', null, '700000000'])
  const noBalance = assessWallet(brief({observation: null}))
  assert.deepEqual([noBalance.balance, noBalance.reserve, noBalance.freshness, noBalance.observation], [null, '150000000', null, null])
  const disabled = assessWallet(brief({assetStatus: 'mismatch'}))
  assert.deepEqual([disabled.balance, disabled.freshness], [null, null])
  const orphan = assessWallet(brief({observation: observed(usd('1000'), at(5), {status: 'superseded'})}))
  assert.equal(orphan.balance, null)
})

test('aging never masks another failure', () => {
  const aging = observed(usd('1000'), at(300))
  const plain = assessWallet(brief({observation: aging}))
  assert.deepEqual([plain.freshness, plain.reliability, plain.reasons], ['aging', 'determinate', []])
  const withConflict = assessWallet(brief({observation: aging, pendingConflicts: 1}))
  assert.deepEqual([withConflict.freshness, withConflict.reliability, withConflict.reasons], ['aging', 'indeterminate', ['pending_conflicts']])
  const withoutReserve = assessWallet(brief({observation: aging, reserve: null}))
  assert.deepEqual([withoutReserve.freshness, withoutReserve.reliability, withoutReserve.reasons], ['aging', 'unavailable', ['reserve_not_configured']])
  const disabled = assessWallet(brief({observation: aging, assetStatus: 'mismatch'}))
  assert.deepEqual([disabled.reliability, disabled.reasons], ['unavailable', ['asset_mismatch']])
})

test('the same inputs always give the same output', () => {
  assert.equal(JSON.stringify(assessWallet(brief())), JSON.stringify(assessWallet(brief())))
  code(() => assessWallet(brief({asOf: '2026-12-18T12:00:00'})), 'ambiguous_time')
  assert.throws(() => assessWallet(brief({asOf: 'now'})))
})

// --- Presentation (kept for 6 and 18 decimals) --------------------------------------------------------
test('presentation: exact human figures and a summary for USDG (6 decimals)', () => {
  const p = presentAssessment(assessWallet(brief()))
  assert.deepEqual(p.display, {unit: 'USDG', balance: '1000', obligations: '700', reserve: '150', available: '150',
    proposal: '100', remaining: '50', shortfall: '0'})
  assert.equal(p.summary, 'Proposal 100 USDG fits: 50 USDG would remain. Available = balance 1000 USDG - obligations 700 USDG ' +
    '(5 open obligations) - reserve 150 USDG = 150 USDG.')
})

test('presentation: exact human figures and a summary for ETH (18 decimals)', () => {
  const wei = '1000000000000000000'
  const input = {...brief(), assetId: ETH, observation: observed('2' + wei.slice(1), at(120), {assetId: ETH}),
    reserve: '1', proposal: parseHumanAmount('1.500000000000000001', 18),
    obligations: [ob('g1', '500000000000000000', {assetId: ETH}), ob('g2', '0', {assetId: ETH, funding: 'escrow_funded'})]}
  const a = assessWallet(input)
  assert.deepEqual([a.available, a.remaining, a.shortfall], ['1499999999999999999', '-2', '2'])
  const p = presentAssessment(a)
  assert.deepEqual(p.display, {unit: 'ETH', balance: '2', obligations: '0.5', reserve: '0.000000000000000001',
    available: '1.499999999999999999', proposal: '1.500000000000000001', remaining: '-0.000000000000000002', shortfall: '0.000000000000000002'})
  assert.equal(p.summary, 'Proposal 1.500000000000000001 ETH does not fit: short by 0.000000000000000002 ETH. Available = balance 2 ETH ' +
    '- obligations 0.5 ETH (1 open obligations, 1 excluded) - reserve 0.000000000000000001 ETH = 1.499999999999999999 ETH. ' +
    'Balance observed 120 s before 2026-12-18T12:00:00Z.')
})

test('presentation: unavailable and indeterminate results say so before any figure', () => {
  const none = presentAssessment(assessWallet(brief({observation: null})))
  assert.equal(none.display.balance, null)
  assert.equal(none.display.available, null)
  assert.equal(none.summary, 'No result: balance_unavailable. Nothing was computed from missing or invalid inputs. ' +
    'Declared obligations: 700 USDG (5 open obligations). Balance unknown. Reserve 150 USDG.')
  const stale = presentAssessment(assessWallet(brief({observation: observed(usd('1000'), at(901))})))
  assert.match(stale.summary, /^Indeterminate \(balance_stale\)\. Proposal 100 USDG fits/)
  assert.match(stale.summary, /Balance observed 901 s before/)
  const deficit = presentAssessment(assessWallet(brief({proposal: null, observation: observed(usd('500'))})))
  assert.match(deficit.summary, /^Obligations and reserve exceed the balance by 350 USDG\./)
  assert.equal(formatAmount('-50000000', {symbol: 'DEMO', decimals: 6}), '-50 DEMO')
  assert.deepEqual(displayAmounts({a: '1', b: 2, c: null}, ['a', 'b', 'c', 'd'], {symbol: 'ETH', decimals: 18}), {unit: 'ETH', a: '0.000000000000000001'})
})

// --- Coverage --------------------------------------------------------------------------------------
test('coverage report: sources, freshness, gaps; unknown stays unknown and nothing claims completeness', () => {
  const c = coverageReport({asOf: AS_OF, manualCount: 3,
    imports: [{namespace: 'zeta-ap', lastBatchId: 'imp_2', lastAppliedAt: '2026-12-17T10:00:00Z'}, {namespace: 'acme-ap', lastBatchId: null, lastAppliedAt: null}],
    pendingPreviews: 1, pendingConflicts: 2,
    excluded: [{reason: 'settled'}, {reason: 'escrow_funded'}, {reason: 'settled'}],
    registerReviewedAt: null,
    observations: [{walletId: 'wal_1', assetId: 'USDG', status: 'ok', blockTime: at(61)},
      {walletId: 'wal_1', assetId: ETH, status: null, blockTime: null},
      {walletId: 'wal_2', assetId: 'USDG', status: 'unavailable', blockTime: null}]})
  assert.deepEqual(c.sources.imports.map(i => i.namespace), ['acme-ap', 'zeta-ap'])
  assert.deepEqual(c.excluded_by_reason, {escrow_funded: 1, settled: 2})
  assert.deepEqual(c.freshness.map(f => [f.status, f.freshness, f.observation_age_seconds]),
    [['ok', 'aging', 61], ['unknown', 'unknown', null], ['unavailable', 'unknown', null]])
  assert.deepEqual([c.coverage, c.complete, c.register_reviewed_at, c.pending_conflicts], ['operator_declared', false, null, 2])
  assert.equal(c.not_read, 'On-chain allowances and other exposures are not read in the MVP.')
  assert.doesNotMatch(JSON.stringify(c), /"complete":true/)
  code(() => coverageReport({...{asOf: AS_OF, imports: [], excluded: [], observations: [], registerReviewedAt: null, pendingPreviews: 0, pendingConflicts: 0}, manualCount: -1}), 'invalid_request')
})

test('core stays pure: no I/O, clock or platform APIs', async () => {
  const {readFileSync} = await import('node:fs')
  // The address checks are pure too, so import.ts may use them.
  // core reads its asset registry from src/assets.ts (data only), which is held to the same rules.
  // Every way a module can be pulled in: from with any quote, a bare import, a dynamic import and require.
  const SPECS = /\bfrom\s*['"`]([^'"`]+)['"`]|\bimport\s*['"`]([^'"`]+)['"`]|\b((?:import|require)\s*(?:\/\*[\s\S]*?\*\/\s*)*\()/g
  const probe = t => [...t.matchAll(SPECS)].map(m => m[1] ?? m[2] ?? 'dynamic')
  assert.deepEqual(probe(`import { a } from "./x.ts"`), ['./x.ts'])
  assert.deepEqual(probe("import './side.ts'"), ['./side.ts'])
  assert.deepEqual(probe('const m = await import(`./y.ts`)'), ['dynamic'])
  assert.deepEqual(probe("const z = require('node:fs')"), ['dynamic'])
  assert.deepEqual(probe("const w = await import /* lazy */ ('node:fs')"), ['dynamic'])
  const allowed = {'src/core.ts': ['./assets.ts'], 'src/assets.ts': [], 'src/import.ts': ['./core.ts', './chain/address.ts'], 'src/chain/address.ts': ['../core.ts', './keccak.ts'], 'src/chain/keccak.ts': []}
  for (const [file, imports] of Object.entries(allowed)) {
    const source = readFileSync(file, 'utf8')
    for (const banned of [/\bfetch\(/, /Date\.now/, /new Date\(\)/, /Math\.random/, /\bprocess\./, /\bcrypto\./, /from 'node:/, /cloudflare:/, /\benv\./])
      assert.doesNotMatch(source, banned, `${file} ${banned}`)
    const found = [...source.matchAll(SPECS)]
    assert.deepEqual(found.filter(m => m[3] !== undefined).map(m => m[0]), [], `${file}: dynamic import or require`)
    assert.deepEqual(found.map(m => m[1] ?? m[2]).filter(m => m !== undefined && !imports.includes(m)), [], file)
  }
})

// --- Review fixes and owner amendments --------------------------------------------------------------
test('clock skew: up to 5 s ahead is accepted with a warning, further ahead is never fresh', () => {
  assert.deepEqual(freshnessOf(AS_OF, at(-5)), {freshness: 'current', ageSeconds: -5, clockSkew: true})
  assert.deepEqual(freshnessOf(AS_OF, at(-6)), {freshness: 'future', ageSeconds: -6, clockSkew: false})
  assert.deepEqual(freshnessOf(AS_OF, at(0)).clockSkew, false)
  const skewed = assessWallet(brief({observation: observed(usd('1000'), at(-5))}))
  assert.deepEqual([skewed.reliability, skewed.reasons, skewed.warnings, skewed.freshness, skewed.arithmetic_result],
    ['determinate', [], ['clock_skew'], 'current', 'fits'])
  assert.match(presentAssessment(skewed).summary, /Clock skew: the block time is 5 s after 2026-12-18T12:00:00Z, within the 5 s tolerance\.$/)
  const future = assessWallet(brief({observation: observed(usd('1000'), '2027-01-01T00:00:00Z')}))
  assert.deepEqual([future.reliability, future.reasons, future.warnings, future.freshness, future.observation_age_seconds],
    ['indeterminate', ['observation_in_future'], [], 'future', -1166400])
  assert.match(presentAssessment(future).summary, /^Indeterminate \(observation_in_future\)\..*so its age is unknown\.$/)
  assert.deepEqual(assessWallet(brief()).warnings, [])
  const withReserveMissing = assessWallet(brief({observation: observed(usd('1000'), at(-60)), reserve: null}))
  assert.deepEqual([withReserveMissing.reliability, withReserveMissing.reasons], ['unavailable', ['reserve_not_configured', 'observation_in_future']])
})

test('required inputs are never defaulted: pending conflicts and asset status', () => {
  const {pendingConflicts, assetStatus, ...rest} = brief()
  code(() => assessWallet({...rest, assetStatus}), 'invalid_request', 'pending_conflicts')
  code(() => assessWallet({...rest, pendingConflicts}), 'invalid_request', 'asset_status')
  code(() => assessWallet(brief({pendingConflicts: -1})), 'invalid_request', 'pending_conflicts')
  code(() => assessWallet(brief({assetStatus: 'verified'})), 'invalid_request', 'asset_status')
  assert.equal(assessWallet(brief({assetStatus: 'chain_verified'})).reliability, 'determinate')
})

test('an obligation listed twice is rejected, not counted twice', () => {
  code(() => assessWallet(brief({obligations: [ob('o1', '5'), ob('o1', '5')]})), 'duplicate_obligation', 'obligations')
})

test('timestamps: zero fractional seconds and real offset bounds', () => {
  assert.equal(parseInstant('2026-12-18T09:00:00.000Z'), '2026-12-18T09:00:00Z')
  assert.equal(parseInstant(new Date(Date.UTC(2026, 11, 18, 9)).toISOString()), '2026-12-18T09:00:00Z')
  assert.equal(parseInstant('2026-12-18T09:00:00-12:00'), '2026-12-18T21:00:00Z')
  code(() => parseInstant('2026-12-18T09:00:00.001Z'), 'invalid_time')
  code(() => parseInstant('2026-12-18T09:00:00-12:30'), 'invalid_time')
  code(() => parseInstant('2026-12-18T09:00:00.000'), 'ambiguous_time')
  assert.equal(assessWallet(brief({asOf: '2026-12-18T13:00:00+01:00'})).as_of, AS_OF)
  code(() => coverageReport({asOf: 'garbage', manualCount: 0, imports: [], pendingPreviews: 0, pendingConflicts: 0, excluded: [],
    registerReviewedAt: null, observations: []}), 'invalid_time', 'as_of')
  code(() => assessWallet(brief({observation: observed(usd('1000'), '2026-12-18')})), 'invalid_time', 'block_time')
})
