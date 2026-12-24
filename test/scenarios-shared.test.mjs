// The shared what-if module: equal to the two older files it will replace, and its own part for a person's records.
// No dependencies, no I/O. Random cases come from a fixed seed, so a failure can be repeated.
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { ASSETS, assess } from '../src/core.ts'
import * as shared from '../src/scenarios.ts'
import * as app from '../app/src/lib/scenarios.ts'
import * as holder from '../lab/src/premium/insight.ts'
import { position } from '../src/claims.ts'

const {simulate, dueTimeline, simulateLocal, dueTimelineLocal, breakEvenFall, breakEvenFallLocal, factsOf, PROPOSAL_ID, ScenarioError} = shared
let seed = 11
const next = n => { seed = (seed * 1103515245 + 12345) % 2147483648; return Math.floor(seed / 2147483648 * n) }
const pick = list => list[next(list.length)]
// Half of the figures are tiny, so that zeros, ties and exact fits come up often.
const some = n => next(2) ? next(4) : next(n)
const outcome = run => { try { return {value: run()} } catch (e) { return {error: e.code ?? e.message} } }
const freeze = v => { if (v && typeof v === 'object') { Object.freeze(v); Object.values(v).forEach(freeze) } return v }

const NOW = '2027-03-10T12:00:00Z', WALLET = 'wal_1', ASSET = ASSETS[1].assetId
const DATES = ['2027-03-01T23:59:59Z', '2027-03-10T12:00:00Z', '2027-03-11T23:59:59Z', '2027-03-20T08:00:00Z', '2027-05-31T23:59:59Z']
function baseline(rows = next(6)) {
  return freeze({asset: 'USDG', decimals: 6, input: {asOf: NOW, walletId: WALLET, assetId: ASSET, assetStatus: 'docs_listed', pendingConflicts: 0, proposal: null,
    reserve: next(12) ? String(some(400)) : null,
    observation: next(12) ? {walletId: WALLET, assetId: ASSET, status: 'ok', amount: String(some(2000)), blockTime: NOW} : null,
    obligations: Array.from({length: rows}, (_, i) => ({id: `row_${i + 1}`, walletId: WALLET, assetId: ASSET, category: pick(['promise', 'debt']), funding: 'unfunded', status: 'open',
      outstanding: String(1 + some(500)), escrowFundedAmount: null, dueAt: pick(DATES), revision: 1}))}})
}
const change = () => {
  const id = `row_${1 + next(4)}`, amount = pick([String(some(600)), String(some(600)), String(some(600)), '-5', '1.5'])
  return pick([{kind: 'add_obligation', amount, dueAt: pick([...DATES, 'soon']), category: 'debt'}, {kind: 'settle', id}, {kind: 'partial_payment', id, amount}, {kind: 'move_due_date', id, dueAt: pick(DATES)},
    {kind: 'set_reserve', amount}, {kind: 'balance_change', delta: pick([String(some(800) - next(4)), String(-some(400)), '', '1.5', 7])}, {kind: 'balance_shock_bps', bps: pick([0, 1, 2500, 9999, 10_000, 10_001])}, {kind: 'proposal', amount}, {kind: 'nothing'}])
}

test('SS1. equal to the dashboard file and the holder file in 1,500 random plans, refusals included', () => {
  let answers = 0, refusals = 0
  const same = (name, a, b) => { const [x, y] = [outcome(a), outcome(b)]; 'error' in y ? refusals++ : answers++; assert.deepEqual(x, y, name); return x.value }
  for (let i = 0; i < 1500; i++) {
    const base = baseline(), changes = freeze(Array.from({length: next(4)}, change))
    const r = same('simulate', () => simulate(base, changes), () => app.simulate(base, changes))
    same('compare', () => shared.compareScenarios(base, [{name: 'a', changes}, {name: 'b', changes: []}]), () => app.compareScenarios(base, [{name: 'a', changes}, {name: 'b', changes: []}]))
    if (r) for (const f of ['dueTimeline', 'exportCsv', 'exportJson']) same(f, () => shared[f](r), () => app[f](r))
    const input = {baseline: base, changes}
    for (const f of ['breakEvenFall', 'hasWhatIf', 'defaultBasis']) same(f, () => shared[f](input), () => holder[f](input))
    for (const basis of ['as_entered', 'with_whatif']) {
      const t = same('timelineFor', () => shared.timelineFor(input, basis), () => holder.timelineFor(input, basis))
      if (t) same('factsOf', () => factsOf(t), () => holder.factsOf(t))
    }
  }
  assert.ok(answers > 5000 && refusals > 1000, `${answers} answers, ${refusals} refusals`)
  for (const bps of [0, 5, 2162, 10_000, 10_001, -1, 1.5]) {
    same('bpsPercent', () => shared.bpsPercent(bps), () => holder.bpsPercent(bps))
    const input = {baseline: baseline(1), changes: []}
    same('fitsAtBps', () => shared.fitsAtBps(input, bps), () => holder.fitsAtBps(input, bps))
  }
  const odd = {...simulate({...baseline(0), asset: '=1+1'}, []), changes: [{kind: '@x'}]}   // a cell that a spreadsheet would calculate
  assert.equal(shared.exportCsv(odd), app.exportCsv(odd))
  assert.match(shared.exportCsv(odd), /'=1\+1/)
  assert.equal(shared.HYPOTHETICAL_NOTICE, app.HYPOTHETICAL_NOTICE)
  assert.equal(shared.PLANNED_LABEL, holder.PLANNED_LABEL)
  for (const name of Object.keys(app)) assert.equal(typeof shared[name], typeof app[name], name)
})

test('SS2. the baseline of an assessment is rebuilt and refused as before', () => {
  const a = {...simulate({...baseline(0), input: {...baseline(0).input, reserve: '10', observation: {walletId: WALLET, assetId: ASSET, status: 'ok', amount: '500', blockTime: NOW}}}, []).baseline}
  const answer = {...a, observation: {block_time: NOW}, coverage_detail: {pending_conflicts: 0}}
  assert.deepEqual(shared.baselineFromAssessment(answer), app.baselineFromAssessment(answer))
  for (const bad of [{...answer, balance: null}, {...answer, reserve: null}, {...answer, observation: null}, {...answer, reliability: 'unavailable'}, {...answer, available: '1'}, null])
    assert.deepEqual(outcome(() => shared.baselineFromAssessment(bad)), outcome(() => app.baselineFromAssessment(bad)))
})

const row = (id, outstanding, due, x = {}) => ({id, account_id: 'acc_1', status: 'open', outstanding, due_at: due, budget_id: null, budget_period: null, from_hold: null, ...x})
const payment = (id, amount, in_balance, x = {}) => ({id, account_id: 'acc_1', amount, paid_at: null, hold_id: null, commitment_id: null, covered: null, budget_id: null, budget_period: null, in_balance,
  status: 'recorded', created_at: NOW, ...x})
const hold = (id, amount, commitment_id = null, x = {}) => ({id, account_id: 'acc_1', amount, commitment_id, budget_id: null, budget_period: null, state: 'active', ttl_ms: 1000, left_ms: 1000,
  boot_id: null, up_ms: 0, paying_key: null, paying_after: null, run_id: 'r', ...x})
// A balance typed three months ago, in a unit no list knows.
const plan = ({balance = '1000', reserve = '150', commitments = [], holds = [], payments = []} = {}) => freeze({account_id: 'acc_1', now: NOW, notice: 'Only a what-if.', book: {
  accounts: [{id: 'acc_1', unit: 'CHF'}, {id: 'acc_2', unit: 'CHF'}], budgets: [], commitments: [...commitments, row('other', '999', null, {account_id: 'acc_2'})], holds, payments,
  balances: [...(balance === null ? [] : [{seq: 4, account_id: 'acc_1', source: 'typed', status: 'ok', amount: balance, as_of: '2026-12-10T00:00:00Z', recorded_at: '2026-12-10T00:00:00Z'}]),
    {seq: 9, account_id: 'acc_2', source: 'typed', status: 'ok', amount: '5', as_of: null, recorded_at: NOW}],
  reserves: reserve === null ? [] : [{seq: 1, account_id: 'acc_1', amount: reserve}]}})

test('SS3. "pay" lowers the commitment and the money together; "settle" alone would show too much', () => {
  const base = freeze({...baseline(0), input: {...baseline(0).input, reserve: '150', observation: {walletId: WALLET, assetId: ASSET, status: 'ok', amount: '1000', blockTime: NOW},
    obligations: [{id: 'row_1', walletId: WALLET, assetId: ASSET, category: 'promise', funding: 'unfunded', status: 'open', outstanding: '700', escrowFundedAmount: null, dueAt: DATES[3], revision: 1}]}})
  const available = c => simulate(base, [c]).scenario.available
  assert.deepEqual([available({kind: 'pay', id: 'row_1', amount: '700'}), available({kind: 'pay', id: 'row_1', amount: '200'}), available({kind: 'settle', id: 'row_1'})], ['150', '150', '850'])
  assert.equal(simulate(base, [{kind: 'pay', id: 'row_1', amount: '700'}]).scenario.balance, '300')
  assert.throws(() => simulate(base, [{kind: 'balance_change', delta: '-800'}, {kind: 'pay', id: 'row_1', amount: '700'}]), e => e.code === 'negative_balance')

  const p = plan({commitments: [row('a', '700', DATES[3])]})
  for (const amount of ['1', '200', '700']) {
    const r = simulateLocal(p, [{kind: 'pay', id: 'a', amount}])
    assert.deepEqual([r.scenario.available, r.delta.available, r.delta.committed, r.delta.paid_not_in_balance], ['150', '0', '-' + amount, amount], amount)
  }
  assert.equal(simulateLocal(p, [{kind: 'cancel', id: 'a'}]).scenario.available, '850')
  assert.equal(simulateLocal(p, [{kind: 'balance_change', delta: '-900'}, {kind: 'pay', id: 'a', amount: '700'}]).scenario.available, '-750', 'a payment above the balance is a shortfall')
  for (const amount of ['0', '701', '-1', '1.5']) assert.throws(() => simulateLocal(p, [{kind: 'pay', id: 'a', amount}]), e => e.code === 'invalid_amount', amount)
})

test('SS3b. paying what is on hold: refused by name when the payment needs that money, and never taken off twice', () => {
  const held = more => plan({commitments: [row('a', '300', DATES[3]), row('b', '50', null)], holds: [hold('h', '300', 'a')], ...more}), pay = (id, amount) => ({kind: 'pay', id, amount})
  const p = held()
  assert.equal(simulateLocal(p, []).scenario.available, '500')
  for (const amount of ['1', '200', '300']) assert.throws(() => simulateLocal(p, [pay('a', amount)]), e => e instanceof ScenarioError && e.code === 'commitment_held', amount)
  assert.throws(() => simulateLocal(held({holds: [hold('h', '300', 'a', {state: 'paying', paying_key: 'k', paying_after: 4})]}), [pay('a', '300')]), e => e.code === 'commitment_held')
  assert.throws(() => simulateLocal(held({holds: [hold('h', '60', 'a'), hold('i', '60', 'a')]}), [pay('a', '181')]), e => e.code === 'commitment_held', 'all of its holds together')
  assert.throws(() => simulateLocal(p, [pay('a', '301')]), e => e.code === 'invalid_amount', 'more than is owed is the first mistake')
  // A second payment in the same what-if sees the first: both are off, and what is left beside the hold is smaller.
  const two = held({holds: [hold('h', '100', 'a')]}), r = simulateLocal(two, [pay('a', '200'), pay('b', '50')])
  assert.deepEqual([r.delta.available, r.delta.paid_not_in_balance, r.delta.committed], ['0', '250', '-250'])
  assert.throws(() => simulateLocal(two, [pay('a', '200'), pay('a', '100')]), e => e.code === 'commitment_held')
  // Beside the hold there is room, the hold is over, or it belongs to something else: paying changes nothing in what is available.
  for (const [q, id, amount] of [[held({holds: [hold('h', '100', 'a')]}), 'a', '200'], [held({holds: ['settled', 'released', 'expired'].map((state, i) => hold('h' + i, '300', 'a', {state}))}), 'a', '300'],
    [p, 'b', '50'], [held({holds: [hold('f', '300')]}), 'a', '300']]) {
    const r = simulateLocal(q, [pay(id, amount)])
    assert.deepEqual([r.delta.available, r.delta.paid_not_in_balance, r.delta.held], ['0', amount, '0'])
  }
})

test('SS4. the notice is the caller\'s, in every result; the proposed payment is a point of the timeline only on request', () => {
  const base = freeze({...baseline(0), input: {...baseline(0).input, reserve: '100', observation: {walletId: WALLET, assetId: ASSET, status: 'ok', amount: '1000', blockTime: NOW}, obligations: [
    ['row_1', DATES[0], '10'], ['row_2', DATES[3], '20']].map(([id, dueAt, outstanding]) => ({id, walletId: WALLET, assetId: ASSET, category: 'promise', funding: 'unfunded', status: 'open', outstanding, escrowFundedAmount: null, dueAt, revision: 1}))}})
  const r = simulate(base, [{kind: 'proposal', amount: '300'}], 'My words.')
  assert.deepEqual([r.notice, dueTimeline(r).notice, shared.compareScenarios(base, [], 'My words.').notice, JSON.parse(shared.exportJson(r)).notice, shared.exportCsv(r).split('\n')[0]], Array(5).fill('My words.'))
  assert.deepEqual(dueTimeline(r).points.map(p => [p.id, p.left_after]), [['row_1', '890'], ['row_2', '870']])
  const withIt = dueTimeline(r, {withProposal: true})
  assert.deepEqual(withIt.points.map(p => [p.id, p.left_after, p.overdue]), [['row_1', '890', true], [PROPOSAL_ID, '590', false], ['row_2', '570', false]])
  assert.equal(withIt.points.at(-1).left_after, r.scenario.remaining)
  assert.deepEqual(dueTimeline(simulate(base, []), {withProposal: true}).points.length, 2)
  const l = simulateLocal(plan(), [])
  assert.deepEqual([l.notice, dueTimelineLocal(plan(), l).notice, l.hypothetical, l.unit], ['Only a what-if.', 'Only a what-if.', true, 'CHF'])
})

test('SS5. own records: commitments without a date, an old balance, holds and payments not in the balance all count', () => {
  const p = plan({commitments: [row('a', '300', DATES[2]), row('b', '40', null), row('c', '7', DATES[2], {status: 'settled'})], holds: [hold('h', '100', 'a'), hold('f', '50')],
    payments: [payment('p', '60', 'no'), payment('q', '5', 'yes'), payment('v', '500', 'no', {status: 'voided'})]})
  const r = simulateLocal(p, [{kind: 'add_commitment', amount: '20', due_at: null, category: 'debt'}, {kind: 'move_due_date', id: 'a', due_at: null}, {kind: 'move_due_date', id: 'b', due_at: DATES[3]},
    {kind: 'set_reserve', amount: '100'}, {kind: 'proposal', amount: '431'}])
  assert.equal(r.baseline.available, '400')   // 1000 - 150 - 300 - 40 - 50 - 60
  assert.deepEqual([r.scenario.available, r.delta.available, r.delta.reserve, r.delta.committed], ['430', '30', '-50', '20'])
  assert.deepEqual(r.proposal, {amount: '431', verdict: 'does_not_fit', after: '-1', after_at_most: '-1', shortfall: '1'})
  assert.equal(r.baseline.balance.old, true)
  assert.deepEqual(r.schedules.map(s => [s.days, s.undated, s.due_within, s.due_later]), [[1, '320', '0', '40'], [7, '320', '0', '40'], [30, '320', '40', '0']])
  const line = dueTimelineLocal(p, r, {withProposal: true})
  assert.deepEqual([line.start, line.points.map(x => [x.id, x.left_after]), line.before_start], ['470', [[PROPOSAL_ID, '39'], ['b', '-1']],
    {undated: ['a', 'hyp_1'], held: '50', paid_not_in_balance: '60'}])
})

test('SS6. what nobody knows stays open: a payment in doubt gives "unclear", a missing balance or reserve gives no figure', () => {
  const doubt = plan({payments: [payment('p', '600', 'unknown')]})
  const r = simulateLocal(doubt, [{kind: 'proposal', amount: '300'}])
  assert.deepEqual([r.scenario.available, r.scenario.available_at_most, r.proposal.verdict], ['250', '850', 'unclear'])
  // Changing the balance in a what-if keeps its number: a payment started before it stays as doubtful as it was.
  const paying = hold('h', '100', null, {state: 'paying', paying_key: 'k', paying_after: 4})
  assert.equal(simulateLocal(plan({holds: [paying]}), [{kind: 'balance_change', delta: '10'}]).scenario.claims[0].doubtful, false)
  for (const [missing, p] of [['balance', plan({balance: null})], ['reserve', plan({reserve: null})]]) {
    const u = simulateLocal(p, [{kind: 'proposal', amount: '1'}])
    assert.deepEqual([u.scenario.available, u.proposal.verdict, u.proposal.after, u.delta.available, u.scenario.missing], [null, 'unknown', null, null, [missing]])
    assert.throws(() => dueTimelineLocal(p, u), e => e.code === 'baseline_unavailable')
    assert.throws(() => breakEvenFallLocal(p), e => e.code === 'baseline_unavailable')
  }
  const none = plan({balance: null, commitments: [row('a', '1', null)]})
  for (const c of [{kind: 'balance_change', delta: '5'}, {kind: 'balance_shock_bps', bps: 1}, {kind: 'pay', id: 'a', amount: '1'}]) assert.throws(() => simulateLocal(none, [c]), e => e.code === 'baseline_unavailable', c.kind)
  assert.equal(simulateLocal(plan({reserve: null}), [{kind: 'set_reserve', amount: '0'}]).scenario.available, '1000')
})

test('SS7. wrong changes are refused, never guessed', () => {
  const p = plan({commitments: [row('a', '700', DATES[3]), row('done', '5', null, {status: 'settled'})]})
  const refused = (c, code) => assert.throws(() => simulateLocal(p, [c]), e => e.code === code || e.message === code, JSON.stringify(c))
  for (const id of ['nobody', 'done', 'other']) for (const kind of ['cancel', 'pay', 'move_due_date']) refused({kind, id, amount: '1', due_at: null}, 'unknown_obligation')
  for (const amount of ['0', '-1', '1.5', '', 5, null, '1' + '0'.repeat(36)]) refused({kind: 'add_commitment', amount, due_at: null, category: 'debt'}, 'invalid_amount')
  refused({kind: 'add_commitment', amount: '1', due_at: '2027-02-30T00:00:00Z', category: 'debt'}, 'Invalid UTC timestamp')
  refused({kind: 'balance_change', delta: '-1001'}, 'negative_balance')
  for (const delta of ['', '1.5', '0x10', ' 3', 3, true, null]) refused({kind: 'balance_change', delta}, 'invalid_amount')
  refused({kind: 'balance_change', delta: '9'.repeat(36)}, 'invalid_amount')
  for (const bps of [-1, 10_001, 1.5, '5']) refused({kind: 'balance_shock_bps', bps}, 'invalid_bps')
  for (const kind of ['settle', 'partial_payment', 'x']) refused({kind, id: 'a', amount: '1'}, 'unknown_change')   // they would leave the money where it was
})

function randomPlan(simple) {
  const commitments = Array.from({length: next(6)}, (_, i) => row(`c${i}`, String(1 + next(400)), simple || next(4) ? pick(DATES) : null))
  const on = () => commitments.length && next(2) ? pick(commitments).id : null
  return plan({balance: String(next(2500)), reserve: String(next(300)), commitments, holds: simple ? [] : Array.from({length: next(3)}, (_, i) => hold(`h${i}`, String(1 + next(200)), on())),
    payments: simple ? [] : Array.from({length: next(3)}, (_, i) => payment(`p${i}`, String(1 + next(200)), pick(['yes', 'no', 'unknown'])))})
}
test('SS8. random records: nothing given is changed, the timeline ends at what is available, and the largest fall is exact', () => {
  for (let i = 0; i < 600; i++) {
    const p = randomPlan(false), open = p.book.commitments.filter(c => c.account_id === 'acc_1'), proposal = next(2) ? String(1 + next(300)) : null
    // Paying is refused while its money is on hold. Otherwise it never changes what is available.
    const wanted = open.length && next(2) ? [{kind: 'pay', id: open[0].id, amount: open[0].outstanding}] : [], held = wanted.length && p.book.holds.some(h => h.commitment_id === open[0].id)
    if (held) assert.throws(() => simulateLocal(p, wanted), e => e.code === 'commitment_held')
    else assert.equal(simulateLocal(p, wanted).delta.available, '0')
    const r = simulateLocal(p, [...(proposal ? [{kind: 'proposal', amount: proposal}] : []), ...(held ? [] : wanted)])
    assert.deepEqual(r.baseline, position(p.book, 'acc_1', NOW))
    const line = dueTimelineLocal(p, r, {withProposal: true})
    assert.equal(line.points.at(-1)?.left_after ?? line.start, r.proposal?.after ?? r.scenario.available)
    // The verdict of the largest fall is checked against the engine on both sides of the limit.
    const fits = bps => { const x = simulateLocal(p, [{kind: 'balance_shock_bps', bps}]).scenario
      return assess(x.balance.amount, x.reserve, x.claims.map(c => c.amount), proposal ?? '0').fits }
    const fall = breakEvenFallLocal(p, proposal)
    if (fall.kind === 'none') assert.equal(fits(0), false)
    else if (fall.kind === 'all') assert.equal(fits(10_000), true)
    else assert.deepEqual([fits(fall.bps), fits(fall.bps + 1)], [true, false])
  }
})

test('SS9. the same plain records give the same figures as a watched wallet: available, timeline, facts and largest fall', () => {
  for (let i = 0; i < 300; i++) {
    const p = randomPlan(true), mine = p.book.commitments.filter(c => c.account_id === 'acc_1'), amount = String(next(300)), bps = next(10_001)
    const base = {asset: 'USDG', decimals: 6, input: {asOf: NOW, walletId: WALLET, assetId: ASSET, assetStatus: 'docs_listed', pendingConflicts: 0, proposal: null, reserve: p.book.reserves[0].amount,
      observation: {walletId: WALLET, assetId: ASSET, status: 'ok', amount: p.book.balances[0].amount, blockTime: NOW},
      obligations: mine.map(c => ({id: c.id, walletId: WALLET, assetId: ASSET, category: 'promise', funding: 'unfunded', status: 'open', outstanding: c.outstanding, escrowFundedAmount: null, dueAt: c.due_at, revision: 1}))}}
    const changes = [{kind: 'balance_shock_bps', bps}, {kind: 'proposal', amount}]
    const a = simulate(base, changes), b = simulateLocal(p, changes)
    assert.deepEqual([b.scenario.available, b.proposal?.after ?? b.scenario.available], [a.scenario.available, a.scenario.remaining])
    const [x, y] = [dueTimeline(a, {withProposal: true}), dueTimelineLocal(p, b, {withProposal: true})]
    assert.deepEqual([y.start, y.points], [x.start, x.points])
    const facts = t => factsOf({asOf: NOW, reserve: base.input.reserve, start: t.start, points: t.points.map(q => ({date: q.due_at.slice(0, 10), left_after: q.left_after}))})
    assert.deepEqual(facts(y), facts(x))
    assert.deepEqual(breakEvenFallLocal(p, amount), breakEvenFall({baseline: base, changes: [{kind: 'proposal', amount}]}))
  }
})

test('SS10. exactly nothing left still fits; one unit less cuts into the reserve, and below the reserve the balance runs out', () => {
  const facts = left => factsOf({asOf: NOW, reserve: '5', start: '10', points: [{date: '2027-03-12', left_after: left}]})
  assert.deepEqual([facts('0'), facts('-1'), facts('-5'), facts('-6')].map(f => [f.stops.kind, f.runOut]), [['never', null], ['date', null], ['date', null], ['date', '2027-03-12']])
})

test('SS11. the module reaches only the rules, cannot send or store anything, and does not carry the mark of the gated files', () => {
  const source = readFileSync(new URL('../src/scenarios.ts', import.meta.url), 'utf8')
  assert.deepEqual([...source.matchAll(/from '([^']+)'/g)].map(m => m[1]), ['./core.ts', './claims.ts'])
  assert.doesNotMatch(source, /import\(|fetch|XMLHttpRequest|sendBeacon|WebSocket|localStorage|indexedDB|Date\.now|new Date\(\)/)
  assert.ok(!source.includes(holder.GATED_INSIGHT) && !source.includes('GATED_INSIGHT'))
  assert.ok(new ScenarioError('x') instanceof Error)
})
