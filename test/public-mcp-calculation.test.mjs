// check_payment, the public MCP tool: the calculation and its wording, without the protocol. Needs no packages.
import test from 'node:test'
import assert from 'node:assert/strict'
import { DECIMALS, MAX_COMMITMENTS, MAX_PROBLEMS, NOTICE, TOOL, checkPayment } from '../src/public-mcp/check-payment.ts'
import { formatUnits, parseHumanAmount } from '../src/core.ts'
import { buildInput } from '../lab/src/example.ts'
import { simulate } from '../app/src/lib/scenarios.ts'

const NOW = Date.parse('2026-12-23T12:00:00Z')
const BASE = {unit: 'USD', balance: '9000', reserve: '1000', payment: '1200',
  commitments: [{amount: '3200', due: '2026-12-28'}, {amount: '1800', due: '2027-01-04'}, {amount: '2500', due: '2027-01-18'}]}
const run = (change = {}, now = NOW) => checkPayment({...BASE, ...change}, now)
const data = (change, now) => { const r = run(change, now); assert.equal(r.isError, undefined, r.content[0].text); return r.structuredContent }
const problems = args => { const r = checkPayment(args, NOW); assert.equal(r.isError, true); return r.structuredContent.problems.map(p => `${p.field} ${p.code}`) }
const without = key => { const copy = {...BASE}; delete copy[key]; return copy }
const atomic = text => BigInt(parseHumanAmount(text, DECIMALS))

test('PMC1. the worked example: every figure, the summary, the periods and the notice', () => {
  const d = data()
  const {summary, schedule_note, notice, ...figures} = d
  assert.deepEqual(figures, {fits: false, unit: 'USD', balance: '9000', committed: '7500', commitment_count: 3, reserve: '1000', available: '500',
    payment: '1200', after_payment: '-700', shortfall: '700', as_of: '2026-12-23T12:00:00Z',
    schedule: {overdue: '0', due_in_days_0_to_7: '3200', due_in_days_8_to_30: '4300', due_after_day_30: '0'}})
  assert.equal(summary, 'The payment of 1200 USD does not fit: short by 700 USD. Available = balance 9000 USD - committed 7500 USD (3 commitments) - reserve 1000 USD = 500 USD.')
  assert.match(schedule_note, /do not overlap.*day 7 ends at 2026-12-30T12:00:00Z and day 30 at 2027-01-22T12:00:00Z/)
  assert.equal(notice, NOTICE)
  for (const words of [/figures supplied by the caller/, /did not check/, /not supplied are not counted/, /Nothing is reserved, paid or approved/, /not advice/]) assert.match(NOTICE, words)
  const text = run().content[0].text
  assert.ok(text.includes('Due in USD, without overlap: overdue 0; days 0 to 7 (until 2026-12-30T12:00:00Z) 3200; days 8 to 30 (until 2027-01-22T12:00:00Z) 4300; after day 30 0.'), text)
  assert.ok(text.includes(summary) && text.includes(NOTICE), 'the text alone is enough for a client that shows no structured result')
})

test('PMC2. exact fit, the smallest shortfall and the smallest remainder, to the last of 18 decimals', () => {
  const tiny = '0.000000000000000001'
  assert.deepEqual((({fits, after_payment, shortfall}) => ({fits, after_payment, shortfall}))(data({payment: '500'})), {fits: true, after_payment: '0', shortfall: '0'})
  assert.deepEqual((({fits, after_payment, shortfall}) => ({fits, after_payment, shortfall}))(data({payment: '500.000000000000000001'})), {fits: false, after_payment: '-' + tiny, shortfall: tiny})
  assert.deepEqual((({fits, after_payment, shortfall}) => ({fits, after_payment, shortfall}))(data({payment: '499.999999999999999999'})), {fits: true, after_payment: tiny, shortfall: '0'})
  // The classic floating point trap, and numbers a float cannot hold.
  assert.equal(data({balance: '0.3', reserve: '0', commitments: [{amount: '0.1'}], payment: '0.2'}).after_payment, '0')
  assert.equal(data({balance: '900719925474099.3', reserve: '0', commitments: [], payment: '0.1'}).after_payment, '900719925474099.2')
  assert.equal(data({balance: '0009000.50'}).balance, '9000.5')
})

test('PMC3. negative availability is shown as it is, also for a payment of 0', () => {
  const d = data({balance: '100'})
  assert.deepEqual([d.available, d.after_payment, d.shortfall, d.fits], ['-8400', '-9600', '9600', false])
  assert.match(d.summary, /already higher than the balance before this payment/)
  assert.deepEqual([data({balance: '100', payment: '0'}).fits, data({balance: '100', payment: '0'}).shortfall], [false, '8400'])
  assert.doesNotMatch(data().summary, /already higher/)
})

test('PMC4. a missing figure is an error naming the field, never zero; an explicit "0" and [] are accepted', () => {
  for (const key of Object.keys(BASE)) {
    assert.deepEqual(problems(without(key)), [`${key} missing`])
    for (const empty of [undefined, null, '']) assert.deepEqual(problems({...BASE, [key]: empty}), [`${key} missing`])
    const r = checkPayment(without(key), NOW)
    assert.match(r.content[0].text, /^Nothing was calculated\. .*Ask the user for it/)
    assert.deepEqual(Object.keys(r.structuredContent), ['error', 'problem_count', 'problems'], 'no figure beside an error')
  }
  for (const nothing of [undefined, null, {}, [], 'x', 5]) assert.deepEqual(problems(nothing).slice(0, 5), ['unit', 'balance', 'reserve', 'commitments', 'payment'].map(f => `${f} missing`), 'all at once')
  assert.deepEqual(problems({...BASE, commitments: [{due: '2027-01-01'}]}), ['commitments[0].amount missing'])
  const none = data({reserve: '0', commitments: []})
  assert.deepEqual([none.available, none.commitment_count, none.committed], ['9000', 0, '0'])
  assert.deepEqual(TOOL.inputSchema.required, Object.keys(TOOL.inputSchema.properties), 'the published schema requires every field')
})

test('PMC5. malformed input is refused with a reason, and no refusal repeats what was sent', () => {
  const cases = {'-5': 'signed_amount', '+5': 'signed_amount', '1e3': 'exponent_not_allowed', '1,200': 'ambiguous_separator', '1.200,50': 'ambiguous_separator', '1 200': 'ambiguous_separator',
    '$1200': 'invalid_amount', '1200 USD': 'invalid_amount', ' 1200': 'invalid_amount', '12.': 'invalid_amount', '.5': 'invalid_amount', 'NaN': 'invalid_amount', '0x10': 'invalid_amount', '١٢': 'invalid_amount',
    '1.0000000000000000001': 'excess_precision', '1234567890123456789': 'amount_out_of_range'}
  for (const [text, code] of Object.entries(cases)) {
    for (const key of ['balance', 'reserve', 'payment']) assert.deepEqual(problems({...BASE, [key]: text}), [`${key} ${code}`], text)
    assert.deepEqual(problems({...BASE, commitments: [{amount: text}]}), [`commitments[0].amount ${code}`], text)
  }
  for (const value of [1200, 0, true, {}, ['1']]) assert.deepEqual(problems({...BASE, reserve: value}), ['reserve not_text'])
  for (const unit of ['US$', 'U S', '1USD', 'ABCDEFGHIJK', 5, {}, '0x52908400098527886E0F7030069857D2E4169EE7']) assert.deepEqual(problems({...BASE, unit}), ['unit invalid_unit'])
  for (const list of ['none', {}, 0, '3200']) assert.deepEqual(problems({...BASE, commitments: list}), ['commitments invalid_list'])
  for (const entry of ['3200', 3200, null, []]) assert.deepEqual(problems({...BASE, commitments: [entry]}), ['commitments[0] invalid_entry'])
  assert.deepEqual(problems({...BASE, commitments: [{amount: '0'}, {amount: '0.00'}]}), ['commitments[0].amount zero_amount', 'commitments[1].amount zero_amount'], 'as in the lab')
  for (const due of ['2027-02-30', '28/12/2026', 'tomorrow', '', 20261228, '2026-12-28T10:00:00', '2026-12-28T10:00:00Z', '2026-12-28T10:00:00+02:00', '2026-12-28 ', '2'.repeat(5000)])
    assert.deepEqual(problems({...BASE, commitments: [{amount: '1', due}]}), ['commitments[0].due invalid_date'])
  assert.deepEqual(problems({...BASE, note: 'rent for Alice'}), ['input unknown_field'])
  assert.deepEqual(problems({...BASE, commitments: [{amount: '1', payee: 'Alice'}]}), ['commitments[0] unknown_field'])
  const canary = {unit: 'CANARY-77', balance: '-77777.7', reserve: '77,777', commitments: [{amount: '7e7777', due: '7777-77-77', 'name-77777': '77777'}], payment: '$77777', 'key-77777': '77777'}
  assert.doesNotMatch(JSON.stringify(checkPayment(canary, NOW)), /777|CANARY/)
})

test('PMC6. limits: 100 commitments pass, 101 are refused whole; long text is refused at once; a long error list is cut but counted', () => {
  const rows = n => Array.from({length: n}, () => ({amount: '0.01', due: '2027-01-04'}))
  assert.equal(data({commitments: rows(MAX_COMMITMENTS)}).committed, '1')
  assert.deepEqual(problems({...BASE, commitments: rows(MAX_COMMITMENTS + 1)}), ['commitments too_many'])
  const started = performance.now()
  assert.deepEqual(problems({...BASE, balance: '1'.repeat(60_000) + 'x', payment: '1'.repeat(60_000)}), ['balance invalid_amount', 'payment invalid_amount'])
  assert.ok(performance.now() - started < 500, 'the parser in core needs seconds for text of this length, so it must not see it')
  const many = checkPayment({...BASE, commitments: Array.from({length: 100}, () => ({amount: 'x'}))}, NOW)
  assert.deepEqual([many.structuredContent.problem_count, many.structuredContent.problems.length], [100, MAX_PROBLEMS])
  assert.match(many.content[0].text, /And 80 more\.$/)
  // The largest accepted amounts, a hundred times: the total is longer than one input may be, and still exact.
  const top = '999999999999999999.999999999999999999'
  const d = data({balance: top, reserve: top, payment: top, commitments: Array.from({length: 100}, () => ({amount: top}))})
  assert.equal(atomicSigned(d.after_payment), -101n * atomic(top))
})
const atomicSigned = text => text.startsWith('-') ? -big(text.slice(1)) : big(text)
const big = text => { const [w, f = ''] = text.split('.'); return BigInt(w + f.padEnd(DECIMALS, '0')) }

test('PMC7. without every due date the fit is still calculated, no period is shown and the answer says why', () => {
  const some = BASE.commitments.map((c, i) => i === 1 ? {amount: c.amount} : c)
  const d = data({commitments: some})
  assert.deepEqual([d.fits, d.committed, d.shortfall, d.schedule], [false, '7500', '700', null])
  assert.equal(d.schedule_note, 'No periods, because 1 of 3 commitments has no due date. All commitments are still counted in full in the result above.')
  assert.ok(run({commitments: some}).content[0].text.includes(d.schedule_note))
  assert.match(data({commitments: some.map(({amount}) => ({amount, due: null}))}).schedule_note, /3 of 3 commitments have no due date/)
  assert.deepEqual(data({commitments: []}).schedule, {overdue: '0', due_in_days_0_to_7: '0', due_in_days_8_to_30: '0', due_after_day_30: '0'})
})

test('PMC8. the four periods never overlap: each commitment is in exactly one, and they add up to committed', () => {
  const DAY = 86_400_000, day = ms => new Date(ms).toISOString().slice(0, 10)
  // One commitment, seen from different moments: how long before the end of its day the question is asked.
  const END = Date.parse('2027-01-15T23:59:59Z')
  const edges = {overdue: [-DAY, -1000], due_in_days_0_to_7: [0, DAY, 7 * DAY],
    due_in_days_8_to_30: [7 * DAY + 1000, 30 * DAY], due_after_day_30: [30 * DAY + 1000, 400 * DAY]}
  for (const [period, times] of Object.entries(edges)) for (const before of times) {
    const {schedule} = data({commitments: [{amount: '7', due: '2027-01-15'}]}, END - before)
    assert.deepEqual(Object.entries(schedule).filter(([, v]) => v !== '0'), [[period, '7']], String(before))
  }
  // A date exactly 7 days ahead ends after day 7 does, as in the lab. The text says when day 7 ends.
  const week = run({commitments: [{amount: '7', due: '2026-12-30'}]})
  assert.equal(week.structuredContent.schedule.due_in_days_8_to_30, '7')
  assert.match(week.content[0].text, /days 0 to 7 \(until 2026-12-30T12:00:00Z\) 0; days 8 to 30 \(until 2027-01-22T12:00:00Z\) 7;/)
  let seed = 7
  const random = n => (seed = (seed * 48271) % 2147483647) % n
  for (let i = 0; i < 200; i++) {
    const commitments = Array.from({length: random(12)}, () => ({amount: `${random(9999)}.${1 + random(98)}`, due: day(NOW + (random(80) - 20) * DAY)}))
    const d = data({commitments})
    assert.equal(Object.values(d.schedule).reduce((sum, v) => sum + atomic(v), 0n), atomic(d.committed))
  }
  // A plain date is the end of that UTC day, so a commitment due today is not overdue.
  assert.equal(data({commitments: [{amount: '7', due: '2026-12-23'}]}).schedule.due_in_days_0_to_7, '7')
  assert.equal(data({commitments: [{amount: '7', due: '2026-12-22'}]}).schedule.overdue, '7')
})

test('PMC9. the same figures give the same answer as the Scenario Lab, for 300 examples', () => {
  let seed = 11
  const random = n => (seed = (seed * 48271) % 2147483647) % n
  const money = top => `${random(top)}${random(3) ? '.' + String(1 + random(999_998)).padStart(6, '0') : ''}`
  const day = n => new Date(NOW + n * 86_400_000).toISOString().slice(0, 10)
  const lab6 = v => formatUnits(v, 6)
  let fits = 0
  for (let i = 0; i < 300; i++) {
    const rows = Array.from({length: random(11)}, () => ({amount: `${1 + random(3000)}.${1 + random(9)}`, due: day(random(80) - 20), kind: 'debt'}))
    const form = {balance: money(20_000), reserve: money(2000), planned: money(3000), fallPercent: '', rows}
    const built = buildInput(form, '2026-12-23T12:00:00Z')
    assert.ok(built.ok, JSON.stringify(built))
    const {scenario, schedules} = simulate(built.input.baseline, built.input.changes)
    const d = data({balance: form.balance, reserve: form.reserve, payment: form.planned, commitments: rows.map(({amount, due}) => ({amount, due}))})
    assert.deepEqual([d.balance, d.committed, d.reserve, d.available, d.payment, d.after_payment, d.shortfall, d.fits],
      [...[scenario.balance, scenario.obligations, scenario.reserve, scenario.available, scenario.proposal, scenario.remaining, scenario.shortfall].map(lab6), scenario.arithmetic_result === 'fits'])
    // The lab's 30 days include its 7 days. Here they are split, so the two parts together are the lab's figure.
    const [week, month] = [7, 30].map(n => schedules.find(s => s.days === n))
    assert.deepEqual([d.schedule.overdue, d.schedule.due_in_days_0_to_7, d.schedule.due_after_day_30], [week.overdue, week.due_within_window, month.due_later].map(lab6))
    assert.equal(atomic(d.schedule.due_in_days_0_to_7) + atomic(d.schedule.due_in_days_8_to_30), atomic(lab6(month.due_within_window)))
    fits += d.fits
  }
  assert.ok(fits > 50 && fits < 250, `both outcomes are covered (${fits} of 300 fit)`)
})
