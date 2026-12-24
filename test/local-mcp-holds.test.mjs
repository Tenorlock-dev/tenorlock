// Budgets and money on hold, in one process: several agents on one file, time that runs out, restarts, and files. Needs no packages.
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { agentName } from '../src/local-mcp/store.ts'
import { HOLD_NOTICE, INSTRUCTIONS, LOCAL_TOOLS } from '../src/local-mcp/tools.ts'
import { FEATURES, readRecords } from '../src/records.ts'
import { DAY, MIN, START, TEMP, from, started, world } from './fixtures/local-mcp/world.mjs'
import { NOW as FILE_NOW, refusedInside, valid } from './fixtures/records/cases.mjs'

const usd = {unit: 'USD'}, HOUR = 60 * MIN
let keys = 0
const key = () => `key-number-${++keys}`
const hold = async (w, args) => { const r = await w.ok('hold_funds', {separate: true, ...args}); assert.equal(r.held, true, r.summary); return r.hold.hold_id }
const start = (w, hold_id, more = {}) => w.ok('start_payment', {hold_id, request_key: key(), ...more})
const states = w => w.raw(db => db.prepare('SELECT state FROM holds ORDER BY rowid').all().map(h => h.state).join())
// Another agent on the same computer: the same file and the same clock.
const beside = (w, more = {}) => world({file: w.file, time: w.time, ...more})
const budget = async (w, amount, period = 'month', more = {}) => (await w.ok('set_budget', {...usd, amount, period, separate: true, ...more})).budget_id
const used = async (w, id) => Object.fromEntries((await w.ok('list_budgets', {status: 'all'})).budgets.find(b => b.budget_id === id).used.map(u => [u.month ?? 'all', u.used]))

test('LH1. what is held counts for every agent at once, for the account and for the budget, and nothing is held that does not fit', async () => {
  const a = await started('1000', '100'), b = beside(a), id = await budget(a, '300')
  await hold(a, {budget_id: id, amount: '200'})
  assert.deepEqual([await a.available(), await b.available()], ['700', '700'])
  for (const [args, reason] of [[{budget_id: id, amount: '100.000000000000000001'}, 'budget'], [{...usd, amount: '700.000000000000000001'}, 'account']]) {
    const check = await b.ok('check_with_records', args), r = await b.ok('hold_funds', args)
    assert.deepEqual([r.held, r.verdict, r.hold, r.budget?.fits], [false, 'does_not_fit', undefined, reason === 'budget' ? false : undefined])
    assert.equal(r.summary.replace(/^Not held\. /, ''), check.summary, 'the answer is that of a check')
  }
  await hold(b, {budget_id: id, amount: '100'}); await hold(b, {...usd, amount: '600'})
  assert.deepEqual([await a.available(), await used(a, id)], ['0', {'2026-12': '300'}])
  assert.equal((await a.ok('hold_funds', {...usd, amount: '0.000000000000000001'})).held, false)
  // Every question is kept, with the hold it led to.
  assert.deepEqual(a.raw(db => db.prepare('SELECT verdict, hold_id IS NOT NULL AS held FROM checks ORDER BY id').all().map(c => `${c.verdict} ${c.held}`)),
    ['fits 1', 'does_not_fit 0', 'does_not_fit 0', 'does_not_fit 0', 'does_not_fit 0', 'fits 1', 'fits 1', 'does_not_fit 0'])
})

test('LH2. a missing figure never becomes zero: nothing is held without a balance and a reserve, unless the user compares with a budget alone', async () => {
  const w = world()
  for (const name of ['hold_funds', 'check_with_records']) {
    assert.deepEqual([(await w.ok(name, {...usd, amount: '1'})).verdict, (await w.ok('list_holds')).saved], ['unknown', false])
    await w.no(name, {budget_id: 'bud_' + '1'.repeat(32), amount: '1'}, 'budget_id not_found')
    await w.no(name, {commitment_id: 'obl_' + '1'.repeat(32), amount: '1'}, 'commitment_id not_found')
  }
  await w.ok('set_reserve', {...usd, amount: '10'})
  const id = await budget(w, '50', 'once')
  for (const args of [{...usd, amount: '1'}, {budget_id: id, amount: '1'}]) assert.deepEqual((({held, verdict, missing}) => [held, verdict, missing])(await w.ok('hold_funds', args)), [false, 'unknown', ['balance']])
  const over = await w.ok('hold_funds', {budget_id: id, amount: '51'})
  assert.deepEqual([over.held, over.verdict, over.shortfall], [false, 'does_not_fit', null])
  assert.match(over.summary, /does not fit the budget .*: short by 1 USD\. Whether the balance is enough is unknown: no balance saved\./)
  assert.doesNotMatch(over.summary, /short by 0/)
  await hold(w, {budget_id: id, amount: '50', budget_only: true})
  assert.equal((await w.ok('hold_funds', {budget_id: id, amount: '1', budget_only: true})).held, false)
  await w.balance('1000')
  assert.equal(await w.available(), '940', 'what was held against the budget counts for the account, too')
  await w.no('hold_funds', {budget_id: id, amount: '1', budget_only: true}, 'budget_only balance_is_known')
  await w.no('hold_funds', {...usd, amount: '1', budget_only: true}, 'budget_id budget_required')
  await w.no('hold_funds', {amount: '1'}, 'unit either_budget')
  for (const minutes of [0, 1441, 1.5, '60', -5]) await w.no('hold_funds', {...usd, amount: '1', minutes}, 'minutes invalid_minutes')
})

test('LH3. two agents cannot both start the payment of one hold, whatever key they send', async () => {
  const a = await started('1000'), b = beside(a), id = await hold(a, {...usd, amount: '100'})
  const first = await a.ok('start_payment', {hold_id: id, request_key: 'the-same-key'})
  assert.equal(first.repeated, false)
  for (const request_key of ['the-same-key', 'another-key']) {
    const r = await b.no('start_payment', {hold_id: id, request_key}, 'hold_id already_started')
    assert.match(r.problems[0].message, /Do not pay\./)
  }
  await a.no('start_payment', {hold_id: id, request_key: 'another-key'}, 'hold_id already_started')
  const again = await a.ok('start_payment', {hold_id: id, request_key: 'the-same-key'})
  assert.equal(again.repeated, true)
  assert.match(again.summary, /Pay only if the user has agreed to this payment and it has not been made yet, and only once/)
  // A started payment never ends by itself, and only a clear word ends it.
  a.later(400 * DAY)
  assert.deepEqual([await b.available(), states(a)], ['900', 'paying'])
  await b.no('release_hold', {hold_id: id}, 'hold_id hold_of_another_run')
  await b.no('release_hold', {hold_id: id, other_agent: true}, 'hold_id confirm_not_paid')
  await a.no('release_hold', {hold_id: id}, 'hold_id confirm_not_paid')
  await b.ok('release_hold', {hold_id: id, other_agent: true, not_paid: true})
  assert.equal(await a.available(), '1000')
  await a.no('start_payment', {hold_id: id, request_key: 'the-same-key'}, 'hold_id hold_released')
})

test('LH4. a repeat after the end shows the state of now, and never holds a second time by itself', async () => {
  const w = await started('1000'), args = {...usd, amount: '100', minutes: 5, request_key: 'my-own-key-1'}
  const made = await w.ok('hold_funds', args), again = await w.ok('hold_funds', args)
  assert.deepEqual([again.repeated, again.held, again.hold.hold_id, again.hold.state, await w.available()], [true, true, made.hold.hold_id, 'active', '900'])
  w.later(5 * MIN - 1)
  assert.deepEqual([(await w.ok('hold_funds', args)).hold.minutes_left, await w.available()], [0, '900'])
  w.later(1)
  const late = await w.ok('hold_funds', args)
  assert.deepEqual([late.repeated, late.held, late.hold.state, late.hold.minutes_left, late.now.available], [true, false, 'expired', null, '1000'])
  assert.match(late.summary, /No money is on hold for it now/)
  assert.equal(w.raw(db => db.prepare('SELECT count(*) n FROM holds').get().n), 1)
  await w.no('hold_funds', {...args, amount: '101'}, 'request_key request_key_reused')
  await w.no('add_commitment', {...usd, amount: '100', request_key: args.request_key}, 'request_key request_key_reused')
  // Without a key the same call is questioned while the hold is there, and is a new one afterwards.
  const plain = {...usd, amount: '7'}
  const one = await w.ok('hold_funds', plain)
  await w.no('hold_funds', plain, 'separate possible_repeat')
  await w.ok('release_hold', {hold_id: one.hold.hold_id})
  assert.equal((await w.ok('hold_funds', plain)).held, true)
})

test('LH5. two agents that choose the same key: the second is never told that the hold of the first is its own', async () => {
  const a = await started('1000'), b = beside(a), args = {...usd, amount: '600', request_key: 'payment-one'}
  await a.ok('hold_funds', args)
  const r = await b.no('hold_funds', args, 'request_key request_key_reused')
  assert.equal(r.holds[0].this_session, false)
  assert.match(r.problems[0].message, /Nothing new was held/)
  assert.equal((await b.ok('hold_funds', {...args, request_key: 'payment-two'})).held, false)
})

test('LH6. moving a due date moves the month of the budget, and no budget is exceeded without a word', async () => {
  const w = await started('10000'), id = await budget(w, '100'), one = await w.add('80', {due: '2027-01-15', budget_id: id}), two = await w.add('60', {due: '2027-02-15', budget_id: id})
  assert.deepEqual(await used(w, id), {'2026-12': '0', '2027-01': '80', '2027-02': '60'})
  const told = (r, month, over) => { assert.match(r.summary, new RegExp(`for ${month} is exceeded by ${over} USD`)); assert.ok((r.now ?? r.positions[0]).budgets.some(b => b.budget_id === id && b.used.some(u => u.month === month && u.exceeded))) }
  told(await w.ok('update_commitment', {commitment_id: two.commitment_id, revision: 1, due: '2027-01-31'}), '2027-01', 40)
  assert.deepEqual(await used(w, id), {'2026-12': '0', '2027-01': '140'})
  // Every other answer says it as well, also one about something else.
  for (const r of [await w.ok('add_commitment', {...usd, amount: '1'}), await w.ok('get_overview'), await w.ok('check_with_records', {...usd, amount: '1'})]) told(r, '2027-01', 40)
  told(await w.ok('update_commitment', {commitment_id: one.commitment_id, revision: 1, remove: ['due']}), '2027-01', 40)
  assert.deepEqual(await used(w, id), {'2026-12': '80', '2027-01': '140'}, 'without a date it counts in every month')
  const back = await w.ok('update_commitment', {commitment_id: two.commitment_id, revision: 2, due: '2027-03-01'})
  told(back, '2027-03', 40)
  assert.doesNotMatch(back.summary, /2027-01/)
  // The other ways to exceed it: a payment, a hold that becomes a commitment, a lower limit.
  await w.ok('update_commitment', {commitment_id: one.commitment_id, revision: 2, remove: ['budget']})
  told(await w.pay('130', {budget_id: id}), '2026-12', 30)
  const small = await budget(w, '50'), h = await hold(w, {budget_id: small, amount: '50'})
  await w.add('10', {due: '2027-04-10', budget_id: small})
  assert.match((await w.ok('commit_hold', {hold_id: h, due: '2027-04-20'})).summary, /for 2027-04 is exceeded by 10 USD/)
  assert.match((await w.ok('set_budget', {budget_id: small, revision: 1, amount: '20'})).summary, /for 2027-04 is exceeded by 40 USD/)
  w.close()
})

test('LH7. a restart, a changed clock or a missing name of the system never shortens a hold and never brings one back', async () => {
  for (const boots of [['one', 'two'], [null, null], ['one', null], [null, 'two']]) {
    const w = await started('1000', '0'), at = JSON.stringify(boots)
    w.time.boot = boots[0]
    const short = await hold(w, {...usd, amount: '1', minutes: 1}), long = await hold(w, {...usd, amount: '100', minutes: 60}), left = async () => (await w.ok('list_holds')).holds.find(h => h.hold_id === long)?.minutes_left
    // The clock on the wall is no measure, in either direction.
    for (const jump of [400 * DAY, -800 * DAY, 400 * DAY]) { w.time.ms += jump; assert.deepEqual([await left(), states(w)], [60, 'active,active'], at) }
    w.time.up += 10 * MIN
    assert.deepEqual([await left(), await w.available(), states(w)], [50, '900', 'expired,active'], at)
    // The computer was off for days. What nobody measured does not count against the hold.
    Object.assign(w.time, {boot: boots[1], up: 20_000, ms: w.time.ms + 3 * DAY})
    assert.deepEqual([await left(), await w.available()], [50, '900'], at)
    w.time.up += 20 * MIN
    assert.equal(await left(), 30, at)
    // Off and on again, with nothing asked in between: the last twenty minutes are not known here, so it lasts longer.
    Object.assign(w.time, {boot: boots[1] && 'three', up: 5_000})
    assert.ok(await left() >= 30, at)
    w.time.up += 49 * MIN + 59_000
    const near = await left()
    assert.ok(near === undefined || near >= 0)
    w.time.up += 2 * HOUR
    assert.deepEqual([await left(), await w.available(), states(w)], [undefined, '1000', 'expired,expired'], at)
    for (const boot of ['four', null, boots[0]]) {
      Object.assign(w.time, {boot, up: 1_000})
      assert.deepEqual([await w.available(), states(w)], ['1000', 'expired,expired'], at)
      for (const hold_id of [short, long]) await w.no('start_payment', {hold_id, request_key: key()}, 'hold_id hold_expired')
    }
    w.close()
  }
})

test('LH8. what an answer called expired is stored even if that answer only read, so a restart cannot bring it back', async () => {
  for (const [name, args] of [['get_overview', {}], ['list_holds', {}], ['list_budgets', {}], ['export_records', {}], ['records_info', {}]]) {
    const w = await started('1000')
    await hold(w, {...usd, amount: '100', minutes: 1})
    w.time.up += MIN
    await w.ok(name, args)
    assert.equal(states(w), 'expired', name)
    w.close()
  }
})

test('LH9. more time: counted from now, never less than before, never more than 24 hours, and not for a hold that ended', async () => {
  const w = await started('1000'), id = await hold(w, {...usd, amount: '100', minutes: 30}), left = async () => (await w.ok('list_holds')).holds[0].minutes_left
  assert.match((await w.ok('extend_hold', {hold_id: id, minutes: 10})).summary, /^Not changed, it already lasts longer/)
  assert.equal(await left(), 30)
  w.later(25 * MIN)
  assert.match((await w.ok('extend_hold', {hold_id: id, minutes: 10})).summary, /^Extended: .* ends in 10 minutes/)
  assert.equal(await left(), 10)
  await w.ok('extend_hold', {hold_id: id, minutes: 1440})
  w.later(DAY - MIN)
  assert.equal(await left(), 1)
  w.later(MIN)
  await w.no('extend_hold', {hold_id: id, minutes: 5}, 'hold_id hold_expired')
  await w.no('extend_hold', {hold_id: 'hld_' + '0'.repeat(32), minutes: 5}, 'hold_id not_found')
  await w.no('extend_hold', {}, 'hold_id missing', 'minutes missing')
})

test('LH10. a payment closes its hold: the money counts once, before and after, and a late one is recorded and named', async () => {
  const w = await started('1000'), id = await budget(w, '500')
  const h = await hold(w, {budget_id: id, amount: '100'})
  await start(w, h)
  const paid = await w.pay('100', {hold_id: h, unit: undefined})
  assert.deepEqual([paid.now.available, paid.hold.state, paid.payment.hold_id, paid.payment.budget_id, await used(w, id)], ['900', 'paid', h, id, {'2026-12': '100'}])
  assert.equal((await w.ok('record_payment', {hold_id: h, amount: '100', in_balance: 'no', balance_number: 1})).repeated, true)
  await w.no('record_payment', {hold_id: h, amount: '99', in_balance: 'no', balance_number: 1}, 'separate possible_repeat')
  assert.equal((await w.ok('list_payments')).total, 1)
  // For a commitment: the hold is a part of it, not an addition.
  const c = await w.add('300'), of = await hold(w, {commitment_id: c.commitment_id, amount: '300'})
  assert.equal(await w.available(), '600')
  await start(w, of)
  const full = await w.pay('300', {hold_id: of, unit: undefined})
  assert.deepEqual([full.now.available, full.commitment.status], ['600', 'settled'])
  // Too late, and after it was released.
  for (const end of [async x => { w.later(HOUR); return x }, x => w.ok('release_hold', {hold_id: x})]) {
    const x = await hold(w, {...usd, amount: '50'}), before = Number(await w.available())
    await end(x)
    const late = await w.pay('50', {hold_id: x, unit: undefined})
    assert.deepEqual([late.conflict, late.now.available], ['late', String(before)])
    assert.match(late.summary, /others may have planned with the same money/)
  }
  // Two agents pay the same amount on the same day, each with a hold of its own: two payments, and no question.
  const [mine, theirs] = [await hold(w, {...usd, amount: '30'}), await hold(beside(w), {...usd, amount: '30'})], day = {amount: '30', date: '2026-12-23', in_balance: 'no', balance_number: 1}
  const two = [await w.ok('record_payment', {hold_id: mine, ...day}), await beside(w).ok('record_payment', {hold_id: theirs, ...day})]
  assert.deepEqual(two.map(r => [r.repeated, r.hold.state]), [[false, 'paid'], [false, 'paid']])
  // Told once more without the hold, it is questioned.
  await beside(w).no('record_payment', {...usd, ...day}, 'separate possible_repeat')
  // Paid without naming the hold: the answer says that it would count twice.
  const y = await hold(w, {...usd, amount: '20'}), loose = await w.pay('20')
  assert.deepEqual(loose.holds_of_the_same_amount, [y])
  assert.match(loose.summary, /Otherwise the money is subtracted twice/)
  await w.no('record_payment', {hold_id: y, unit: 'EUR', amount: '20'}, 'unit mixed_units')
  await w.no('record_payment', {hold_id: y, budget_id: id, amount: '20', in_balance: 'no', balance_number: 1, separate: true}, 'budget_id budget_from_hold')
})

test('LH11. a started payment and a new balance: the answer is unclear until somebody says whether it was paid', async () => {
  const w = await started('1000'), h = await hold(w, {...usd, amount: '200'})
  await start(w, h)
  await w.ok('set_balance', {...usd, amount: '800', balance_number: 1})
  const p = (await w.ok('get_overview')).positions[0]
  assert.deepEqual([p.available, p.available_at_most, p.started_payments_in_doubt], ['600', '800', [{hold_id: h, amount: '200'}]])
  const r = await w.ok('hold_funds', {...usd, amount: '700'})
  assert.deepEqual([r.held, r.verdict], [false, 'unclear'], 'in doubt nothing is held')
  // One more balance does not settle it; the payment does.
  await w.ok('set_balance', {...usd, amount: '800', balance_number: 2, date: '2026-12-23'})
  assert.equal((await w.ok('get_overview')).positions[0].available, '600')
  assert.equal((await w.pay('200', {hold_id: h, unit: undefined, in_balance: 'yes'})).now.available, '800')
})

test('LH12. a hold becomes a commitment in one step: same money, same budget, its text moves with it, and a repeat finds it', async () => {
  const w = await started('1000'), id = await budget(w, '500', 'month', {label: 'Travel'}), h = await hold(w, {budget_id: id, amount: '100', label: 'Course'})
  const r = await w.ok('commit_hold', {hold_id: h, due: '2027-02-10', category: 'debt'})
  assert.deepEqual([r.commitment.amount, r.commitment.label, r.commitment.category, r.commitment.from_hold, r.commitment.budget_id, r.now.available, r.hold.state, r.hold.label], ['100', 'Course', 'debt', h, id, '900', 'committed', null])
  assert.deepEqual(await used(w, id), {'2026-12': '0', '2027-02': '100'})
  const again = await w.ok('commit_hold', {hold_id: h, due: '2027-05-10'})
  assert.deepEqual([again.repeated, again.commitment.commitment_id, again.commitment.due], [true, r.commitment.commitment_id, r.commitment.due])
  assert.match((await w.ok('list_commitments')).summary, /"Course", on budget "Travel"/)
  // Paying "the hold" afterwards means the commitment.
  assert.equal((await w.pay('100', {hold_id: h, unit: undefined})).commitment.status, 'settled')
  await w.ok('update_commitment', {commitment_id: r.commitment.commitment_id, revision: 2, remove: ['label']})
  w.close()
  assert.ok(!readFileSync(w.file).includes('Course'), 'the text is gone from the whole file')
  const x = await started('1000'), y = await hold(x, {...usd, amount: '5'})
  await start(x, y)
  await x.no('commit_hold', {hold_id: y}, 'hold_id hold_paying')
})

test('LH13. texts of holds and budgets can be removed, also after they ended, from the file and its backups', async () => {
  const w = await started('1000')
  const ended = [async h => { await start(w, h); await w.pay('5', {hold_id: h, unit: undefined}) }, async h => { await w.ok('release_hold', {hold_id: h}) }, async () => {}]
  const copy = `${w.file}.format-1.2026-12-01.aaaaaa.bak`, id = await budget(w, '10', 'once', {label: 'Zebra-budget'})
  const all = []
  for (const [i, end] of ended.entries()) { const h = await hold(w, {...usd, amount: '5', label: `Zebra-${i}`, request_key: key()}); all.push(h); await end(h) }
  w.raw(db => db.prepare('VACUUM INTO ?').run(copy))
  for (const hold_id of all) await w.ok('release_hold', {hold_id, remove_label: true})
  await w.ok('set_budget', {budget_id: id, revision: 1, remove_label: true})
  w.close()
  for (const file of [w.file, copy]) assert.ok(!readFileSync(file).includes('Zebra'), file)
})

test('LH14. budgets: what can change, what cannot, and how one is shared', async () => {
  const a = await started('1000'), b = beside(a), made = await a.ok('set_budget', {...usd, amount: '100', period: 'once', label: 'Trip', request_key: 'trip-budget'}), {budget_id} = made
  assert.equal((await b.ok('set_budget', {...usd, amount: '100', period: 'once', label: 'Trip', request_key: 'trip-budget'})).repeated, true)
  await b.no('set_budget', {...usd, amount: '90', period: 'once', label: 'Trip'}, 'separate possible_repeat')
  await b.no('set_budget', {budget_id, revision: 1, unit: 'EUR', period: 'month'}, 'unit budget_fixed', 'period budget_fixed')
  await b.no('set_budget', {budget_id, amount: '5'}, 'revision missing')
  await b.no('set_budget', {revision: 1, amount: '5'}, 'budget_id missing')
  await b.no('set_budget', {...usd, amount: '0', period: 'once'}, 'amount zero_amount')
  await b.no('set_budget', {...usd, amount: '5', period: 'week'}, 'period invalid_choice')
  await b.ok('set_budget', {budget_id, revision: 1, amount: '70'})
  await a.no('set_budget', {budget_id, revision: 1, amount: '60'}, 'revision stale_revision')
  const c = await a.add('50', {budget_id})
  assert.deepEqual(await used(b, budget_id), {all: '50'})
  // Closed: what is on it stays, nothing new comes, and what fits elsewhere is no matter of this budget.
  await a.ok('set_budget', {budget_id, revision: 2, status: 'closed'})
  for (const [name, args] of [['add_commitment', {...usd, amount: '1', budget_id}], ['hold_funds', {amount: '1', budget_id}], ['check_with_records', {amount: '1', budget_id}]]) await b.no(name, args, 'budget_id budget_closed')
  assert.equal((await b.pay('50', {commitment_id: c.commitment_id, unit: undefined})).commitment.status, 'settled')
  assert.deepEqual(await used(b, budget_id), {all: '50'})
  await a.ok('set_budget', {budget_id, revision: 3, status: 'open'})
  // At most 100 open ones, in the text as in the program.
  for (let i = 1; i < 100; i++) await budget(a, '1', 'once')
  await a.no('set_budget', {...usd, amount: '1', period: 'month'}, 'input too_many_budgets')
  assert.equal((await a.ok('list_budgets')).total, 100)
  assert.equal((await a.ok('list_budgets', {status: 'closed'})).total, 0)
})

test('LH15. a monthly budget begins anew with the month in UTC, and what was held before stays in its month', async () => {
  const w = await started('1000', '0', {ms: Date.parse('2026-12-31T23:59:00Z')}), id = await budget(w, '100')
  await hold(w, {budget_id: id, amount: '100', minutes: 1440})
  assert.equal((await w.ok('hold_funds', {budget_id: id, amount: '1'})).held, false)
  w.later(MIN)
  assert.equal((await w.ok('hold_funds', {budget_id: id, amount: '100', separate: true})).held, true)
  assert.deepEqual([await used(w, id), await w.available()], [{'2026-12': '100', '2027-01': '100'}, '800'])
})

test('LH16. a file with budgets and holds: opened again with the same figures and the time left, and what has ended is named', async () => {
  const w = await started('1000', '50'), id = await budget(w, '400', 'month', {label: 'Travel'}), c = await w.add('100', {budget_id: id, due: '2027-01-10'})
  await hold(w, {budget_id: id, amount: '30', minutes: 60, label: 'Train'}); await hold(w, {commitment_id: c.commitment_id, amount: '40'})
  const going = await hold(w, {...usd, amount: '20'}); await start(w, going)
  await w.ok('release_hold', {hold_id: await hold(w, {...usd, amount: '9'})})
  await w.ok('set_balance', {...usd, amount: '990', balance_number: 1})
  w.later(20 * MIN)
  const before = (await w.ok('get_overview')).positions[0], out = await w.ok('export_records')
  assert.deepEqual([out.budgets, out.holds, out.ended_holds_left_out], [1, 3, 1])
  assert.match(out.summary, /1 budget and 3 live holds\. Version 0\.2\.0 of this package and other TENORLOCK programs that do not know these refuse to open it\. If the file is opened elsewhere, these holds exist twice\. Then only one of the two places may pay\. Not in the file, because they are history: 1 hold that ended\./)
  const text = readFileSync(out.file, 'utf8')
  assert.doesNotMatch(text, /paying_key|run_|agent|boot/, 'nothing about programs or this computer')
  // Every program that does not name both refuses all of it, by name.
  assert.deepEqual(readRecords(text, {supports: FEATURES.filter(f => f !== 'holds' && f !== 'budgets')}, FILE_NOW).names, ['holds', 'budgets'])
  const x = world(); x.time.ms = w.time.ms + DAY; x.time.boot = 'other'; x.time.up = 77
  const opened = await x.ok('import_records', {path: out.file})
  assert.deepEqual([opened.budgets, opened.holds], [1, 3])
  const after = (await x.ok('get_overview')).positions[0], same = ({as_of, balance_number, schedule, balance_recorded_at, ...p}) => p
  assert.deepEqual(same(after), same(before))
  assert.deepEqual((await x.ok('list_holds')).holds.map(h => [h.state, h.minutes_left, h.this_session]), (await w.ok('list_holds')).holds.map(h => [h.state, h.minutes_left, false]))
  assert.deepEqual(await used(x, id), await used(w, id))
  await x.no('start_payment', {hold_id: going, request_key: key()}, 'hold_id already_started')
  const back = readRecords(readFileSync((await x.ok('export_records')).file, 'utf8'), {supports: FEATURES}, '2026-12-25T00:00:00Z').records, first = readRecords(text, {supports: FEATURES}, '2026-12-25T00:00:00Z').records
  assert.deepEqual({...back, revision: 0, saved_at: 0}, {...first, revision: 0, saved_at: 0}, 'the same content again')
  x.time.up += 40 * MIN
  assert.equal((await x.ok('list_holds')).total, 1, 'the time went on from where it was')
})

test('LH17. every fault inside budgets and holds of a file is refused by name, and nothing is saved', async () => {
  const w = world({ms: Date.parse(FILE_NOW)})
  for (const [i, c] of refusedInside.entries()) {
    const path = join(TEMP, `inside-${i}.json`); writeFileSync(path, c.text)
    const r = await w.no('import_records', {path}, 'path file_refused')
    assert.equal(r.reason, c.code, c.why)
  }
  assert.equal((await w.ok('get_overview')).positions?.length ?? 0, 0)
  assert.ok(valid.some(c => c.features.includes('holds')) && refusedInside.length > 15)
})

test('LH18. the name of the agent comes from the settings, stands beside what it saved, and is no proof of anything', async () => {
  const a = await started('1000', '0', {agent: 'Planner'}), b = beside(a, {agent: 'Buyer'}), c = beside(a)
  const h = await hold(a, {...usd, amount: '10'}); await hold(b, {...usd, amount: '11'}); await hold(c, {...usd, amount: '12'})
  const list = await b.ok('list_holds')
  assert.deepEqual(list.holds.map(x => [x.amount, x.agent, x.this_session]), [['12', null, false], ['11', 'Buyer', true], ['10', 'Planner', false]])
  assert.match(list.summary, /of 10 USD, active, ends in 60 minutes, made by "Planner"/)
  await a.no('release_hold', {hold_id: list.holds[1].hold_id}, 'hold_id hold_of_another_run')
  await start(b, h)
  await b.pay('10', {hold_id: h, unit: undefined})
  const names = sql => a.raw(db => db.prepare(sql).all().map(r => r.agent))
  assert.deepEqual([names('SELECT agent FROM payments'), names('SELECT agent FROM checks ORDER BY id'), names(`SELECT agent FROM changes WHERE entity = 'hold' AND kind <> 'create'`)], [['Buyer'], ['Planner', 'Buyer', null], ['Buyer', 'Buyer']])
  assert.deepEqual([(await a.ok('list_checks')).checks.map(x => x.agent), names('SELECT agent FROM balances'), names('SELECT agent FROM reserves')], [[undefined, 'Buyer', 'Planner'], ['Planner'], ['Planner']])
  // The setting: a name like a label, or nothing.
  assert.deepEqual([agentName({}), agentName({TENORLOCK_AGENT: ''}), agentName({TENORLOCK_AGENT: 'Planner 2'})], [null, null, 'Planner 2'])
  for (const name of ['x'.repeat(61), 'a\nb', ' ', '0x' + 'ab'.repeat(20)]) assert.throws(() => agentName({TENORLOCK_AGENT: name}), {code: 'invalid_agent'}, name)
})

test('LH19. what is said about holds: what they cannot do stands in every answer that holds money, and in the descriptions', async () => {
  const w = await started('1000'), args = {...usd, amount: '10'}, made = await w.ok('hold_funds', {...args, request_key: 'text-key-1'}), id = made.hold.hold_id
  for (const r of [made, await w.ok('hold_funds', {...args, request_key: 'text-key-1'}), await w.ok('extend_hold', {hold_id: id, minutes: 90}), await w.ok('list_holds'), await start(w, id)]) {
    assert.ok(r.summary.includes(HOLD_NOTICE) && r.notice === HOLD_NOTICE)
  }
  for (const word of [/entry in the records on this computer, not a limit on a wallet, card or bank account\./, /does not stop an agent, a program or a person that does not ask here/, /blocks no money there, pays nothing and approves nothing/]) assert.match(HOLD_NOTICE, word)
  assert.match(LOCAL_TOOLS.hold_funds.description, /It is an entry in these records and limits no wallet, card or bank account\. It moves no money and stops nobody who does not ask here\./)
  assert.match(LOCAL_TOOLS.set_budget.description, /A budget is an entry in these records, not a limit on a wallet, card or bank account\. It sets no money aside, and it can be exceeded/)
  assert.match(LOCAL_TOOLS.check_with_records.description, /keeps no money for this payment: hold_funds does that/)
  assert.match(INSTRUCTIONS, /Holds and budgets are entries in these records and put no limit on a wallet, card or bank account\. A hold binds only those who ask here, so never say that money is locked or safe/)
  const texts = JSON.stringify([HOLD_NOTICE, INSTRUCTIONS, Object.values(LOCAL_TOOLS).map(t => t.description)])
  assert.doesNotMatch(texts, /\b(?:lock(?:s|ed)? the money|guarante|reserved for you|protects)/i)
})

test('LH20. lists: live, ended and all holds, one currency, and pages', async () => {
  const w = await started('1000')
  await w.ok('set_reserve', {unit: 'EUR', amount: '0'}); await w.ok('set_balance', {unit: 'EUR', amount: '5'})
  await hold(w, {unit: 'EUR', amount: '5'})
  for (let i = 0; i < 101; i++) await hold(w, {...usd, amount: '1'})
  const first = await w.ok('list_holds', usd), rest = await w.ok('list_holds', {...usd, ...from(100)})
  assert.deepEqual([first.total, first.holds.length, first.more, rest.holds.length, rest.more], [101, 100, 1, 1, 0])
  assert.equal(new Set([...first.holds, ...rest.holds].map(h => h.hold_id)).size, 101)
  assert.deepEqual([(await w.ok('list_holds', {status: 'ended'})).total, (await w.ok('list_holds', {unit: 'EUR'})).total], [0, 1])
  await w.ok('release_hold', {hold_id: rest.holds[0].hold_id})
  assert.deepEqual([(await w.ok('list_holds', {status: 'ended'})).holds.map(h => h.state), (await w.ok('list_holds', {status: 'all'})).total], [['released'], 102])
  assert.deepEqual(readdirSync(dirname(w.file)), ['workspace.db'])
})

// Two agents with plenty of money and one saved bill: the figures are right all the time, so only a clear word prevents a second payment.
const rentOf = async (amount = '1200', money = '5000') => {
  const a = await started(money, '100', {agent: 'First agent'}), b = beside(a, {agent: 'Second agent'}), {commitment_id} = await a.add(amount, {label: 'Rent'})
  return {a, b, bill: {commitment_id}}
}

test('LH21. one saved bill, two agents, plenty of money: only one of them holds it, and only one is told that it can be paid', async () => {
  const {a, b, bill} = await rentOf(), all = {...bill, amount: '1200'}, made = await a.ok('hold_funds', all), first = made.hold.hold_id
  assert.match(made.summary, /It is a part of that commitment, not on top of it\./)
  const no = await b.no('hold_funds', all, 'separate commitment_on_hold')
  assert.match(no.problems[0].message, /Nothing new was held\..*do not pay it a second time\. Ask the user\./)
  assert.deepEqual(no.holds.map(h => [h.hold_id, h.agent, h.this_session, h.state]), [[first, 'First agent', false, 'active']])
  assert.equal(states(a), 'active', 'nothing was held')
  // The question comes also after ten minutes, in the same program, and when the money would not be enough.
  a.later(20 * MIN)
  await a.no('hold_funds', all, 'separate commitment_on_hold')
  await a.no('hold_funds', {...bill, amount: '90000'}, 'separate commitment_on_hold')
  await start(a, first)
  // Who asks or looks is told first that somebody is paying.
  const check = await b.ok('check_with_records', all)
  assert.match(check.summary, new RegExp(`^Already on hold for this commitment: hold ${first} of 1200 USD, paying \\(its payment was started\\), made by "First agent"\\. Do not pay it a second time: ask the user .*A further payment of 1200 USD for this commitment fits`))
  assert.deepEqual([check.already_on_hold, check.holds_for_this_commitment.map(h => h.hold_id)], [true, [first]])
  // Only if the user wants a further payment there is a second hold. It is on top, and it is said so.
  const second = await b.ok('hold_funds', {...all, separate: true})
  assert.match(second.summary, /It counts on top of that commitment, because other holds cover it already\. Already on hold for this commitment/)
  assert.doesNotMatch(second.summary, /It is a part of that commitment/)
  const listed = await b.ok('list_holds')
  assert.equal(listed.summary.match(/for commitment "Rent" \(obl_[0-9a-f]+\), beside another hold for the same commitment/g).length, 2)
  // While the first is paying, the second is never told to pay, whatever is sent with it.
  for (const more of [{}, {pay_anyway: true}, {not_paid: true, pay_anyway: true}]) {
    const r = await b.no('start_payment', {hold_id: second.hold.hold_id, request_key: key(), ...more}, 'hold_id other_payment_started')
    assert.match(r.problems[0].message, /Do not pay\./)
    assert.deepEqual(r.holds.map(h => h.hold_id), [first])
  }
  assert.equal(states(a), 'paying,active')
})

test('LH21b. parts of one bill: two halves are no question, two larger parts are', async () => {
  const {a, b, bill} = await rentOf('1000'), one = (await a.ok('hold_funds', {...bill, amount: '600'})).hold.hold_id
  await b.no('hold_funds', {...bill, amount: '600'}, 'separate commitment_on_hold')
  const check = await b.ok('check_with_records', {...bill, amount: '400'})
  assert.match(check.summary, /^Also on hold for this commitment: hold .* made by "First agent"\. Paying 400 USD for this commitment fits/)
  const two = await b.ok('hold_funds', {...bill, amount: '400'})
  assert.match(two.summary, /It is a part of that commitment, not on top of it\. Also on hold for this commitment/)
  const started = [await start(a, one), await start(b, two.hold.hold_id)]
  for (const r of started) assert.match(r.summary, /There is another hold for the same commitment, so make sure that nothing is paid twice/)
  const {a: x, bill: other} = await rentOf('1000')
  await x.ok('hold_funds', {...other, amount: '600'})
  assert.match((await x.ok('hold_funds', {...other, amount: '500', separate: true})).summary, /400 USD of it is a part of that commitment, and 100 USD is on top of it\./)
})

test('LH22. a bill that is recorded as paid is never paid from a hold, also when the payment came without that hold', async () => {
  // Recorded without the hold, then with the hold of another agent.
  for (const other of [false, true]) {
    const {a, b, bill} = await rentOf(), mine = await hold(a, {...bill, amount: '1200'}), pay = {amount: '1200', in_balance: 'no', balance_number: 1}
    const theirs = other ? await hold(b, {...bill, amount: '1200'}) : null
    if (other) await start(b, theirs)
    const {payment} = await b.ok('record_payment', other ? {hold_id: theirs, ...pay} : {...bill, ...pay})
    for (const more of [{}, {pay_anyway: true}]) {
      const r = await a.no('start_payment', {hold_id: mine, request_key: key(), ...more}, 'hold_id commitment_paid')
      assert.match(r.problems[0].message, /already recorded as paid, see below\. Do not pay\..*end it with release_hold/)
      assert.deepEqual([r.payments.map(p => p.payment_id), r.commitments[0].status], [[payment.payment_id], 'settled'])
    }
    assert.match((await a.ok('list_holds')).summary, /for commitment "Rent" \(obl_[0-9a-f]+\), which is already recorded as paid: do not pay/)
    await a.ok('release_hold', {hold_id: mine})
    assert.equal(await a.available(), '3700', 'counted once')
  }
  // The payment of a hold that is under way was recorded without it: the repeated start says so, too.
  const {a, bill} = await rentOf(), h = await hold(a, {...bill, amount: '1200'}), args = {hold_id: h, request_key: key()}
  await a.ok('start_payment', args)
  await a.pay('1200', {...bill, unit: undefined})
  await a.no('start_payment', args, 'hold_id commitment_paid')
  // A bill with a hold cannot be cancelled, not even by a program that knows no holds: the file itself refuses it.
  const {a: x, bill: kept} = await rentOf()
  await hold(x, {...kept, amount: '5'})
  assert.throws(() => x.raw(db => db.exec(`UPDATE commitments SET status = 'cancelled'`)), /commitment_held/)
})

test('LH23. starting asks again: if the money, the budget or the bill has become too small, that comes first and nothing is started', async () => {
  const cases = {
    balance: async (a, b) => { const id = await hold(a, {...usd, amount: '900'}); await b.balance('200'); return [id, /^Not done\. pay_anyway: Do not pay yet\. After everything that counts, the balance is not enough for this payment: short by 800 USD\. Nothing was changed\. Tell the user\./] },
    limit: async (a, b) => { const budget_id = await budget(a, '500', 'month', {label: 'Travel'}), id = await hold(a, {budget_id, amount: '500'}); await b.ok('set_budget', {budget_id, revision: 1, amount: '450'}); return [id, /The payment exceeds the budget "Travel" for 2026-12 by 50 USD\./] },
    bill: async (a, b) => { const c = await a.add('1200'), id = await hold(a, {commitment_id: c.commitment_id, amount: '1200'}); await b.ok('update_commitment', {commitment_id: c.commitment_id, revision: 1, amount: '1300'}); await b.balance('200'); return [id, /After everything that counts, the balance is not enough for this payment: short by 1100 USD\./] },
    trip: async (a, b) => { const budget_id = await budget(a, '600', 'month', {label: 'Trip'}), c = await a.add('500', {budget_id, due: '2027-01-10'}), id = await hold(a, {commitment_id: c.commitment_id, amount: '500'}); await b.ok('set_budget', {budget_id, revision: 1, amount: '100'}); return [id, /The budget "Trip" of this commitment is exceeded for 2027-01 by 400 USD\./] },
    unknown: async (a, b) => { const id = await hold(a, {...usd, amount: '10'}); await b.ok('set_reserve', {...usd, remove: true}); return [id, /Whether the balance is enough is unknown: no reserve saved\./] },
    doubt: async (a, b) => { const other = await hold(b, {...usd, amount: '3000'}), id = await hold(a, {...usd, amount: '1500'}); await start(b, other); await b.balance('2000'); return [id, /The balance is enough only if it already contains the payments in doubt\./] }
  }
  for (const [name, make] of Object.entries(cases)) {
    const a = await started('5000', '100'), b = beside(a), [hold_id, reason] = await make(a, b), before = states(a), args = {hold_id, request_key: key()}
    const r = await a.call('start_payment', args), text = r.content[0].text
    assert.equal(r.structuredContent.error, 'confirm_start', name)
    assert.match(text, reason, name)
    assert.doesNotMatch(text, /can be made now/)
    assert.equal(states(a), before, 'nothing was started')
    const go = await a.ok('start_payment', {...args, pay_anyway: true})
    assert.match(go.summary, /The user still wants to pay, although this is known: /, name)
    assert.ok(go.summary.indexOf('although this is known') < go.summary.indexOf('it can be made now'), 'first what is wrong')
    // The same call once more asks once more, because the payment may have been made.
    if (name !== 'doubt') assert.match((await a.call('start_payment', args)).content[0].text, /Do not pay yet\. .*This payment was already started and may have been made\./, name)
  }
  // Other bills do not stop the payment of a bill, as in a check. But they are named before the word to pay.
  const w = await started('1000'), rent = await w.add('600'), id = await hold(w, {commitment_id: rent.commitment_id, amount: '600'})
  await w.add('900')
  assert.match((await start(w, id)).summary, /After this payment the other commitments and the reserve are short by 500 USD\. If the user has agreed/)
  // Holds are named when they are the reason.
  const x = await started('1000'); await hold(x, {...usd, amount: '900'})
  assert.match((await x.balance('100')).summary, /= -800 USD\. Commitments, holds and reserve are higher than the balance\./)
})

test('LH24. a key from another program, or for another day, never swallows a payment, a commitment or a balance', async () => {
  const a = await started('1000', '0', {agent: 'First agent'}), b = beside(a, {agent: 'Second agent'}), pay = {...usd, amount: '50', in_balance: 'no', balance_number: 1, request_key: 'payment-1'}
  const first = (await a.ok('record_payment', pay)).payment.payment_id
  const r = await b.no('record_payment', pay, 'request_key request_key_reused')
  assert.deepEqual(r.payments, [{payment_id: first, amount: '50', date: null, recorded_at: '2026-12-23T12:00:00Z', agent: 'First agent'}])
  assert.match(r.problems[0].message, /by another agent or in an earlier session, and nothing was saved now.*ask the user whether it is the same/)
  await b.ok('record_payment', {...pay, request_key: 'payment-2', separate: true})
  assert.equal(await a.available(), '900', 'both count')
  // A real repeat in the same program is answered, with when and by whom it was saved.
  a.later(3 * MIN)
  assert.match((await a.ok('record_payment', pay)).summary, /^Already recorded on 2026-12-23 at 12:00 UTC by "First agent", not recorded again: payment of 50 USD\./)
  // The same words a month later, and one with a day where there was none.
  const food = {...usd, amount: '300', in_balance: 'no', balance_number: 1, request_key: 'groceries'}
  await a.ok('record_payment', {...food, date: '2026-11-20'})
  assert.equal((await a.ok('record_payment', {...food, date: '2026-11-20'})).repeated, true)
  for (const date of ['2026-12-20', undefined]) assert.equal((await a.no('record_payment', {...food, date}, 'request_key request_key_reused')).payments[0].date, '2026-11-20')
  // With "today" and "tomorrow", which in the east may be the same moment, too.
  const east = await started('1000', '0', {ms: START + 6 * HOUR}), lunch = {...usd, amount: '5', in_balance: 'no', balance_number: 1, request_key: 'lunch-money'}
  await east.ok('record_payment', {...lunch, date: '2026-12-23'})
  await east.no('record_payment', {...lunch, date: '2026-12-24'}, 'request_key request_key_reused')
  // Without a key the same program is asked within ten minutes, although the days differ.
  await east.no('record_payment', {...lunch, request_key: undefined, date: '2026-12-22'}, 'separate possible_repeat')
  // Commitments and balances.
  const debt = {...usd, amount: '70', request_key: 'the-same-debt'}
  await a.ok('add_commitment', debt)
  assert.match((await a.ok('add_commitment', debt)).summary, /^Already saved on 2026-12-23 at 12:03 UTC by "First agent", not saved again/)
  assert.equal((await b.no('add_commitment', debt, 'request_key request_key_reused')).commitments[0].amount, '70')
  const x = await started(null), y = beside(x), set = {...usd, request_key: 'my-balance'}
  await x.ok('set_balance', {...set, amount: '500'}); await x.balance('900')
  await y.no('set_balance', {...set, amount: '500', balance_number: 2}, 'request_key request_key_reused')
  await x.no('set_balance', {...set, amount: '500', date: '2026-12-23', balance_number: 2}, 'request_key request_key_reused')
})

test('LH25. a hold from a records file: whether it was paid since is asked before its payment is started, in both places it is said', async () => {
  const w = await started('5000'), id = await hold(w, {...usd, amount: '900', label: 'Flight'}), out = await w.ok('export_records')
  assert.match(out.summary, /If the file is opened elsewhere, these holds exist twice\. Then only one of the two places may pay\./)
  // Paid here after the file was made.
  await start(w, id); await w.pay('900', {hold_id: id, unit: undefined})
  const x = world({ms: w.time.ms + 5 * DAY}), opened = await x.ok('import_records', {path: out.file})
  assert.match(opened.summary, /The file was saved on 2026-12-23\. A payment on hold may have been made since, or the same hold may still be used where the file came from\. Ask the user before one is paid\./)
  assert.match((await x.ok('list_holds')).summary, /hold hld_[0-9a-f]+ of 900 USD "Flight", active, ends in 60 minutes, from a records file/)
  const args = {hold_id: id, request_key: key()}
  for (const more of [{}, {pay_anyway: true}]) {
    const r = await x.no('start_payment', {...args, ...more}, 'not_paid hold_from_file')
    assert.match(r.problems[0].message, /^Do not pay yet\. This hold comes from a records file\..*Ask the user\..*It was opened here on 2026-12-28\./)
  }
  assert.equal(states(x), 'active')
  assert.equal((await x.ok('start_payment', {...args, not_paid: true})).repeated, false)
  assert.equal((await x.ok('start_payment', args)).repeated, true, 'a repeat is a repeat')
  // Holds made afterwards, and those of another agent here, are not asked about. A file without holds says nothing of them.
  assert.equal((await start(x, await hold(x, {...usd, amount: '1'}))).repeated, false)
  assert.equal((await start(beside(x), await hold(x, {...usd, amount: '1'}))).repeated, false)
  const none = await (await started('1')).ok('export_records')
  assert.doesNotMatch(none.summary + (await world().ok('import_records', {path: none.file})).summary, /exist twice|on hold may/)
})

test('LH26. a repeated hold_funds says what became of the hold, and offers a new key only when nothing was paid', async () => {
  const w = await started('5000'), args = () => ({...usd, amount: '80', separate: true, request_key: key()}), again = /send a new request_key/
  const make = async () => { const q = args(), h = (await w.ok('hold_funds', q)).hold.hold_id; return {h, repeat: async () => (await w.ok('hold_funds', q))} }
  const paying = await make(); await start(w, paying.h)
  let r = await paying.repeat()
  assert.deepEqual([r.held, r.hold.state], [true, 'paying'])
  assert.match(r.summary, /Its payment was already started and may have been made\. Do not pay it again: ask the user\./)
  assert.doesNotMatch(r.summary, again)
  const {payment} = await w.pay('80', {hold_id: paying.h, unit: undefined})
  r = await paying.repeat()
  assert.deepEqual([r.held, r.hold.state], [false, 'paid'])
  assert.match(r.summary, /Its payment is already recorded\. Do not pay it again\./)
  assert.doesNotMatch(r.summary, again)
  await w.ok('undo_payment', {payment_id: payment.payment_id})
  assert.match((await paying.repeat()).summary, /recorded and then undone.*If the user still wants to pay, send a new request_key/)
  const turned = await make(), {commitment} = await w.ok('commit_hold', {hold_id: turned.h})
  r = await turned.repeat()
  assert.match(r.summary, new RegExp(`turned into commitment ${commitment.commitment_id}, so no money is on hold beside that\\. Use the commitment\\.`))
  assert.doesNotMatch(r.summary, again)
  for (const end of [h => w.ok('release_hold', {hold_id: h}), async () => w.later(2 * HOUR)]) { const x = await make(); await end(x.h); assert.match((await x.repeat()).summary, /No money is on hold for it now\. To hold money again, send a new request_key\./) }
  // Without a key: right after the payment the same call is questioned as well.
  const plain = {...usd, amount: '81'}, h = (await w.ok('hold_funds', plain)).hold.hold_id
  await start(w, h)
  await w.no('hold_funds', plain, 'separate possible_repeat')
  await w.pay('81', {hold_id: h, unit: undefined})
  await w.no('hold_funds', {...plain, request_key: key()}, 'separate possible_repeat')
})

test('LH27. a hold that ran out leaves the number of the records as it is: nobody changed anything', async () => {
  const w = await started('1000'), number = async () => JSON.parse(readFileSync((await w.ok('export_records')).file, 'utf8')).revision
  await hold(w, {...usd, amount: '10', minutes: 5})
  const before = await number()
  w.later(6 * MIN)
  assert.equal((await w.ok('list_holds')).total, 0)
  await w.ok('check_with_records', {...usd, amount: '1'})
  assert.deepEqual([states(w), await number()], ['expired', before])
  await w.ok('set_reserve', {...usd, amount: '1'})
  assert.equal(await number(), before + 1)
})

test('LH28. every text that leads to a payment says: only if the user has agreed, and only once', async () => {
  const w = await started('1000'), id = await hold(w, {...usd, amount: '10'}), args = {hold_id: id, request_key: key()}
  assert.match((await w.ok('start_payment', args)).summary, /If the user has agreed to this payment, it can be made now, once,/)
  assert.match((await w.ok('start_payment', args)).summary, /may have been made already\. Pay only if the user has agreed to this payment and it has not been made yet, and only once\./)
  assert.match(LOCAL_TOOLS.start_payment.description, /only if the user has agreed to this payment.*Pay only if the answer begins with "Started", and only once\. If the call is refused, do not pay: ask the user\./)
  assert.match(INSTRUCTIONS, /Pay only if the user has agreed to this payment, outside of TENORLOCK, and only once\. If an answer says "Do not pay", do not pay and ask the user\./)
})

test('LH29. a hold that became a commitment is no hold of its own: the same part payment told with it is asked about', async () => {
  const a = await started('1000', '0', {agent: 'First agent'}), b = beside(a, {agent: 'Second agent'}), old = await hold(a, {...usd, amount: '500', label: 'Hall'})
  const {commitment} = await a.ok('commit_hold', {hold_id: old}), part = await hold(b, {commitment_id: commitment.commitment_id, amount: '200'}), pay = {amount: '200', in_balance: 'yes', balance_number: 1}
  await start(b, part); await b.ok('record_payment', {hold_id: part, ...pay})
  const r = await a.no('record_payment', {hold_id: old, ...pay}, 'separate possible_repeat')
  assert.equal(r.payments[0].agent, 'Second agent')
  assert.equal(await a.available(), '700')
  // The same agent tells it again with the commitment instead of the hold.
  await a.ok('record_payment', {hold_id: old, ...pay, amount: '30'})
  await a.no('record_payment', {commitment_id: commitment.commitment_id, ...pay, amount: '30'}, 'separate possible_repeat')
  await a.no('record_payment', {hold_id: old, ...pay, amount: '30', balance_number: 1, date: '2026-12-23'}, 'separate possible_repeat')
  // A moment ago is asked about whatever the days are.
  await a.ok('record_payment', {hold_id: old, ...pay, amount: '40', date: '2026-12-20'})
  await a.no('record_payment', {hold_id: old, ...pay, amount: '40', date: '2026-12-01'}, 'separate possible_repeat')
})

test('LH30. a hold from a records file is not turned into a commitment before it was asked, and says where it came from when it has run out', async () => {
  const w = await started('5000'), one = await hold(w, {...usd, amount: '400', label: 'Dinner'}), two = await hold(w, {...usd, amount: '30'}), out = await w.ok('export_records')
  await start(w, one); await w.pay('400', {hold_id: one, unit: undefined})
  const x = world({ms: w.time.ms + DAY}); await x.ok('import_records', {path: out.file})
  const r = await x.no('commit_hold', {hold_id: one}, 'not_paid hold_from_file')
  assert.match(r.problems[0].message, /Its payment may have been made since the file was saved.*Only if the user confirms that it was not paid/)
  assert.equal(states(x), 'active,active')
  const made = await x.ok('commit_hold', {hold_id: one, not_paid: true})
  assert.equal((await x.ok('commit_hold', {hold_id: one})).commitment.commitment_id, made.commitment.commitment_id, 'a repeat is a repeat')
  x.later(2 * HOUR)
  const from_file = /This hold has ended, .* It came from a records file, so its payment may have been made elsewhere\. Ask the user before anything is paid\./
  for (const [name, more] of [['start_payment', {request_key: key()}], ['extend_hold', {minutes: 5}], ['commit_hold', {}]]) assert.match((await x.no(name, {hold_id: two, ...more}, 'hold_id hold_expired')).problems[0].message, from_file)
  // A hold that was made here says nothing of a file, and is turned into a commitment at once.
  const own = await hold(x, {...usd, amount: '5'}); await x.ok('commit_hold', {hold_id: await hold(x, {...usd, amount: '6'})}); x.later(2 * HOUR)
  assert.doesNotMatch((await x.no('start_payment', {hold_id: own, request_key: key()}, 'hold_id hold_expired')).problems[0].message, /records file/)
})

test('LH31. more than is still owed is never started, and the answer names the amount and the way', async () => {
  const {a, b, bill} = await rentOf('1000'), h = await hold(a, {...bill, amount: '1000'}), args = {hold_id: h, request_key: key()}
  await b.pay('500', {...bill, unit: undefined})
  for (const more of [{}, {pay_anyway: true}, {pay_anyway: true, not_paid: true}]) {
    const r = await a.no('start_payment', {...args, ...more}, 'hold_id less_is_owed')
    assert.match(r.problems[0].message, /^Do not pay\. The hold is 1000 USD, but only 500 USD of its commitment is still to be paid\. Nothing was changed\. Tell the user\. To pay only what is still owed, release this hold with release_hold and hold 500 USD for the commitment with hold_funds\./)
  }
  assert.equal(states(a), 'active')
  await a.ok('release_hold', {hold_id: h})
  assert.match((await start(a, await hold(a, {...bill, amount: '500'}))).summary, /it can be made now/)
  // Already started: it may have been paid, and that is said first.
  const {a: x, b: y, bill: other} = await rentOf('1000'), g = await hold(x, {...other, amount: '1000'}), again = {hold_id: g, request_key: key()}
  await x.ok('start_payment', again); await y.pay('100', {...other, unit: undefined})
  assert.match((await x.no('start_payment', {...again, pay_anyway: true}, 'hold_id less_is_owed')).problems[0].message, /already started and may have been made: if it was, record it with record_payment and this hold_id\. If it was not: To pay only/)
})

test('LH32. a payment that names no commitment, but has the amount and the label of something saved, is asked about before the word to pay, and stays in sight after the answer', async () => {
  const rent = {...usd, amount: '1200', label: ' rent'.trim()}, ask = 'not_paid maybe_the_same'
  const cases = {
    'an open commitment': async a => { await a.add('1200', {label: 'Rent'}) },
    'one that is partly paid': async a => { const {commitment_id} = await a.add('1200', {label: 'RENT'}); await a.pay('200', {commitment_id, unit: undefined}) },
    'one that was paid': async a => { const {commitment_id} = await a.add('1200', {label: 'Rent'}); await a.pay('1200', {commitment_id, unit: undefined}) },
    'one that was paid in parts': async a => { const {commitment_id} = await a.add('1200', {label: 'Rent'}); for (const part of ['700', '500']) await a.pay(part, {commitment_id, unit: undefined}) },
    'a hold': async a => { await hold(a, {...usd, amount: '1200', label: 'Rent'}) },
    'a payment made with a hold': async a => { const h = await hold(a, {...usd, amount: '1200', label: 'Rent'}); await start(a, h); await a.pay('1200', {hold_id: h, unit: undefined}) }
  }
  for (const [name, make] of Object.entries(cases)) {
    const a = await started('9000', '0', {agent: 'First agent'}), b = beside(a, {agent: 'Second agent'})
    await make(a)
    a.later(7 * DAY - MIN)                                                     // holds end after a day, so those are made anew
    if (name === 'a hold') await make(a)
    const h = await hold(b, rent), args = {hold_id: h, request_key: key()}, r = await b.no('start_payment', args, ask)
    assert.match(r.problems[0].message, /^Do not pay yet\. .*Saved with the same amount and the same label: .*Ask the user\..*Only if the user confirms that this is another payment/, name)
    assert.equal(/release this hold and use hold_funds with that commitment_id/.test(r.problems[0].message), r.same_amount.some(x => x.commitment_id && x.status === 'open'), name)
    assert.equal(/If another hold is for the same payment and nothing was paid, end that other hold with release_hold first\./.test(r.problems[0].message), name === 'a hold', name)
    assert.ok(r.same_amount.length >= 1 && r.same_amount.every(x => x.same_label), name)
    await b.no('start_payment', {...args, pay_anyway: true}, ask)
    const go = await b.ok('start_payment', {...args, not_paid: true})
    assert.match(go.summary, /it can be made now/, name)
    assert.match(go.summary, /Also saved with the same amount and the same label: .*If the user was not told of each of these, or one of them is for the same thing, do not pay and ask the user\..*it can be made now/, name)
    assert.deepEqual(go.same_amount, r.same_amount, name)
    assert.equal((await b.ok('start_payment', args)).repeated, true, 'a repeat is a repeat')
  }
  // After 7 days a payment is no reason any more, and neither is something cancelled, undone, released, of another amount or in another currency.
  const w = await started('9000'), paid = await w.add('1200', {label: 'Rent'}); await w.pay('1200', {commitment_id: paid.commitment_id, unit: undefined}); w.later(7 * DAY)
  const off = await w.add('1200', {label: 'Rent'}); await w.ok('set_commitment_status', {commitment_id: off.commitment_id, revision: 1, status: 'cancelled'})
  const {payment} = await w.pay('1200'); await w.ok('undo_payment', {payment_id: payment.payment_id})
  await w.ok('release_hold', {hold_id: await hold(w, rent)}); await w.add('1201', {label: 'Rent'}); await w.add('1200', {unit: 'EUR', label: 'Rent'})
  assert.doesNotMatch((await start(w, await hold(w, rent))).summary, /same amount/)
})

test('LH33. the same amount alone is a remark before the word to pay, and what holds or records it names the open commitment', async () => {
  const a = await started('9000', '0', {agent: 'First agent'}), b = beside(a, {agent: 'Second agent'}), {commitment_id} = await a.add('1200', {label: 'Rent', due: '2027-01-05'})
  const held = await b.ok('hold_funds', {...usd, amount: '1200', label: 'January'})
  assert.match(held.summary, new RegExp(`An open commitment of the same amount is saved: commitment ${commitment_id} "Rent" of 1200 USD, due 2027-01-05\\. If this payment is for it, release this hold and use hold_funds with that commitment_id\\.`))
  assert.deepEqual(held.open_commitments_of_the_same_amount, [commitment_id])
  const go = await start(b, held.hold.hold_id)
  assert.match(go.summary, /Also saved with the same amount: commitment obl_[0-9a-f]+ "Rent" of 1200 USD, due 2027-01-05, still open\. If one of them is for the same thing, do not pay and ask the user\. If the user has agreed/)
  assert.deepEqual(go.same_amount.map(x => [x.commitment_id, x.same_label]), [[commitment_id, false]])
  const paid = await b.pay('1200', {hold_id: held.hold.hold_id, unit: undefined})
  assert.match(paid.summary, /An open commitment of the same amount is saved: .*If this payment was for it, undo this payment and record it again with that commitment_id\./)
  // The way that is named works.
  await b.ok('undo_payment', {payment_id: paid.payment.payment_id})
  assert.equal((await b.ok('record_payment', {commitment_id, amount: '1200', in_balance: 'no', balance_number: 1})).commitment.status, 'settled')
  assert.equal(await a.available(), '7800')
  // No label is no label: two things without one are not the same thing.
  const w = await started('9000'); await w.add('70'); const plain = await w.ok('hold_funds', {...usd, amount: '70'})
  assert.match((await start(w, plain.hold.hold_id)).summary, /Also saved with the same amount/)
  // Not enough money because the commitment counts already: then it is named as well.
  const x = await started('100'), c = await x.add('80'), no = await x.ok('hold_funds', {...usd, amount: '80'})
  assert.equal(no.held, false)
  assert.match(no.summary, /^Not held\. An open commitment of the same amount is saved: .*If this payment is for it, ask again with that commitment_id\./)
  assert.equal((await x.ok('hold_funds', {commitment_id: c.commitment_id, amount: '80'})).held, true)
  // One that was cancelled is not named.
  const gone = await x.add('9'); await x.ok('set_commitment_status', {commitment_id: gone.commitment_id, revision: 1, status: 'cancelled'})
  assert.doesNotMatch((await x.ok('hold_funds', {...usd, amount: '9'})).summary, /An open commitment/)
  // Who lists the open ones is told that there are others.
  assert.match((await a.ok('list_commitments')).summary, /^0 open commitments\. 1 more is paid or cancelled: ask with status all\.$/)
  assert.doesNotMatch((await a.ok('list_commitments', {status: 'all'})).summary, /ask with status all/)
  assert.doesNotMatch((await a.ok('list_commitments', {unit: 'EUR'})).summary, /ask with status all/)
  assert.match(LOCAL_TOOLS.hold_funds.description, /find that with list_commitments \(status all\) first and send its commitment_id/)
})

test('LH34. reasons for care stand before the word to pay', async () => {
  const before = (r, reason) => { const at = r.summary.search(reason); assert.ok(at > 0 && at < r.summary.indexOf('it can be made now'), r.summary) }
  const a = await started('5000'), b = beside(a), h = await hold(a, {...usd, amount: '10', minutes: 1440})
  before(await start(b, h), /This hold was made by another agent or in an earlier session\./)
  a.later(8 * DAY)
  before(await start(a, await hold(a, {...usd, amount: '11'})), /The saved balance is more than 7 days old: ask the user whether it is still right\./)
  const w = await world(), id = await budget(w, '50'), only = await hold(w, {budget_id: id, budget_only: true, amount: '20'})
  before(await start(w, only), /No balance is saved, so the amount was compared with the budget alone\./)
  const x = await started('5000'), plain = await start(x, await hold(x, {...usd, amount: '10'}))
  assert.match(plain.summary, /until the payment is recorded or the hold is released\. If the user has agreed/)
})

test('LH35. every refusal names the step that works', async () => {
  const {a, b, bill} = await rentOf('1000'), first = await hold(a, {...bill, amount: '1000'}), all = {...bill, amount: '1000'}
  const taken = (await b.no('hold_funds', all, 'separate commitment_on_hold')).problems[0].message
  assert.match(taken, /If that hold is no longer needed, or its amount is wrong, end it with release_hold first\. For a further payment, first raise the amount of the commitment with update_commitment\./)
  // A further payment, as it says.
  await b.ok('update_commitment', {...bill, revision: 1, amount: '2000'})
  const second = await hold(b, all); await start(a, first); await start(b, second)
  // Another payment under way: recording it, or ending its hold.
  const {a: x, b: y, bill: rent} = await rentOf('1000'), one = await hold(x, {...rent, amount: '1000'}), two = await hold(y, {...rent, amount: '1000'}); await start(x, one)
  const under_way = await y.no('start_payment', {hold_id: two, request_key: key()}, 'hold_id other_payment_started')
  assert.match(under_way.problems[0].message, /If it was, record it with record_payment and that hold_id\. If it was not, end that hold with release_hold\./)
  await y.ok('release_hold', {hold_id: one, other_agent: true, not_paid: true}); await start(y, two)
  // A paid commitment, for a hold and for a question, and a cancelled one.
  const {payment} = await y.pay('1000', {hold_id: two, unit: undefined})
  for (const name of ['hold_funds', 'check_with_records']) {
    const r = await x.no(name, {...rent, amount: '1000'}, 'commitment_id commitment_closed')
    assert.match(r.problems[0].message, /already recorded as paid, see below\. Do not pay\. Nothing was changed\. Tell the user\. If that payment was never made, take it back with undo_payment first\./)
    assert.deepEqual([r.payments.map(p => p.payment_id), r.commitments[0].status], [[payment.payment_id], 'settled'])
  }
  const off = await x.add('7'); await x.ok('set_commitment_status', {commitment_id: off.commitment_id, revision: 1, status: 'cancelled'})
  assert.match((await x.no('hold_funds', {commitment_id: off.commitment_id, amount: '7'}, 'commitment_id commitment_closed')).problems[0].message, /was cancelled\. Do not pay\..*open it again with set_commitment_status first\./)
  // A hold that became a commitment: which one.
  const turned = await hold(x, {...usd, amount: '3'}), {commitment} = await x.ok('commit_hold', {hold_id: turned})
  for (const [name, more] of [['start_payment', {request_key: key()}], ['release_hold', {}], ['extend_hold', {minutes: 5}]]) {
    const r = await x.no(name, {hold_id: turned, ...more}, 'hold_id hold_converted')
    assert.deepEqual(r.commitments.map(c => c.commitment_id), [commitment.commitment_id], name)
  }
  assert.match((await x.call('start_payment', {hold_id: turned, request_key: key()})).content[0].text, new RegExp(`Listed: .*commitment ${commitment.commitment_id} of 3, open`))
  const limit = await budget(x, '50')
  assert.match((await x.no('set_budget', {budget_id: limit, amount: '60'}, 'revision missing')).problems[0].message, /list_budgets shows the revision/)
  assert.match((await x.no('set_budget', {revision: 1, amount: '60'}, 'budget_id missing')).problems[0].message, /list_budgets/)
  for (const text of [LOCAL_TOOLS.record_payment.description, INSTRUCTIONS]) assert.match(text, /Record a payment only when it was made: the user said so, or you made it with a started hold\./)
})

test('LH36. the label of a hold whose payment was started stays until it is known whether it was paid', async () => {
  const w = await started('1000'), h = await hold(w, {...usd, amount: '10', label: 'Dinner'}); await start(w, h)
  const r = await w.no('release_hold', {hold_id: h, remove_label: true}, 'not_paid confirm_not_paid'.replace('not_paid', 'hold_id'))
  assert.match(r.problems[0].message, /^The payment for this hold was started and may have been made\. Nothing was changed\./)
  const [now] = (await w.ok('list_holds')).holds
  assert.deepEqual([now.label, now.state], ['Dinner', 'paying'])
})
test('LH37. money held for a commitment is compared with payments and holds that name none', async () => {
  const ask = 'not_paid maybe_the_same', all = bill => ({...bill, amount: '1200'})
  // Paid by the first agent without naming the commitment, held by the second one with its ID.
  const {a, b, bill} = await rentOf(), first = await hold(a, {...usd, amount: '1200', label: 'rent'}); await start(a, first, {not_paid: true})
  const {payment} = await a.pay('1200', {hold_id: first, unit: undefined}), second = await hold(b, all(bill)), args = {hold_id: second, request_key: key()}
  const r = await b.no('start_payment', args, ask), text = r.problems[0].message
  assert.match(text, new RegExp(`Saved with the same amount and the same label: payment ${payment.payment_id}.*If the recorded payment was for the commitment of this hold, do not pay: take it back with undo_payment and record it again with commitment_id ${bill.commitment_id}\\. Only if`))
  assert.doesNotMatch(text, /release this hold|If another hold/)
  assert.deepEqual(r.same_amount.map(x => [x.payment_id, x.same_label]), [[payment.payment_id, true]])
  // The way that is named works, and then nothing is left to pay.
  await b.ok('undo_payment', {payment_id: payment.payment_id}); await b.ok('record_payment', {...bill, amount: '1200', in_balance: 'no', balance_number: 1})
  await b.no('start_payment', args, 'hold_id commitment_paid')
  // A live hold that names none, by the label of the commitment or by one of its own.
  for (const label of [undefined, 'January']) {
    const {a, b, bill} = await rentOf(), other = await hold(a, {...usd, amount: '1200', label: label ?? 'Rent'}), mine = await hold(b, {...all(bill), label}), args = {hold_id: mine, request_key: key()}
    const r = await b.no('start_payment', args, ask)
    assert.match(r.problems[0].message, /If another hold is for the same payment and nothing was paid, end that other hold with release_hold first\./); assert.doesNotMatch(r.problems[0].message, /undo_payment/)
    assert.deepEqual(r.same_amount.map(x => x.hold_id), [other])
    await b.ok('release_hold', {hold_id: other, other_agent: true}); assert.doesNotMatch((await b.ok('start_payment', args)).summary, /same amount/)
  }
  // The same amount alone is a remark, also inside the question about another entry.
  const x = await rentOf(), plain = (await x.a.pay('1200')).payment.payment_id, go = await start(x.b, await hold(x.b, all(x.bill)))
  assert.match(go.summary, new RegExp(`Also saved with the same amount: payment ${plain}.*it can be made now`)); assert.deepEqual(go.same_amount.map(p => p.same_label), [false])
  const y = await rentOf(), unnamed = (await y.a.pay('1200')).payment.payment_id, named = await hold(y.a, {...usd, amount: '1200', label: 'Rent'}), both = await y.b.no('start_payment', {hold_id: await hold(y.b, all(y.bill)), request_key: key()}, ask)
  assert.match(both.problems[0].message, new RegExp(`with the same amount and the same label: hold ${named}.*with the same amount only: payment ${unnamed}`))
  assert.deepEqual(both.same_amount.map(p => [p.hold_id ?? p.payment_id, p.same_label]), [[named, true], [unnamed, false]])
  // What names a commitment is counted by its ID and not compared: its own payments, and those of another commitment.
  const z = await rentOf('2400'), twin = await z.a.add('1200', {label: 'Rent'}); await z.a.pay('1200', {commitment_id: z.bill.commitment_id, unit: undefined}); await z.a.pay('1200', {commitment_id: twin.commitment_id, unit: undefined})
  assert.doesNotMatch((await start(z.b, await hold(z.b, all(z.bill)))).summary, /same amount/)
})
test('LH38. what was saved after the question is told with the answer, first of all', async () => {
  const {a, b} = await rentOf(); await a.balance('50000')
  const rent = {...usd, amount: '1200', label: 'Rent'}, h = await hold(b, rent), args = {hold_id: h, request_key: key()}
  await b.no('start_payment', args, 'not_paid maybe_the_same')
  // While the user is asked, the first agent pays, and other payments of the amount follow.
  const {payment} = await a.pay('1200', {hold_id: await hold(a, rent), unit: undefined}); a.later(MIN); for (let i = 0; i < 3; i++) await a.pay('1200')
  const last = (await a.pay('1200')).payment.payment_id, go = await b.ok('start_payment', {...args, not_paid: true})
  assert.match(go.summary, new RegExp(`Also saved with the same amount and the same label: payment ${payment.payment_id}.*with the same amount only: payment ${last}.*If the user was not told of each of these, or one of them is for the same thing, do not pay and ask the user\\. .*it can be made now`))
  assert.equal(go.same_amount[0].payment_id, payment.payment_id)
})
test('LH39. two confirmations are asked for together as soon as one of them was sent', async () => {
  const both = (one, two) => new RegExp(`Once the user has confirmed both, send both in one call: ${one} true and ${two} true\\.`)
  // Too little money and a payment that is alike: whichever is sent first, the next refusal names both.
  const a = await started('1200'), b = beside(a), h = await hold(b, {...usd, amount: '1200', label: 'Rent'}), args = {hold_id: h, request_key: key()}; await a.balance('2400')
  await a.pay('1200', {hold_id: await hold(a, {...usd, amount: '1200', label: 'Rent'}), unit: undefined}); await a.pay('1')
  assert.doesNotMatch((await b.no('start_payment', args, 'pay_anyway confirm_start')).problems[0].message, /send both/)
  assert.match((await b.no('start_payment', {...args, not_paid: true}, 'pay_anyway confirm_start')).problems[0].message, both('pay_anyway', 'not_paid'))
  assert.match((await b.no('start_payment', {...args, pay_anyway: true}, 'not_paid maybe_the_same')).problems[0].message, both('not_paid', 'pay_anyway'))
  await b.ok('start_payment', {...args, pay_anyway: true, not_paid: true})
  // A started hold of another agent.
  const end = {hold_id: h}, c = beside(a); let said = {}
  for (let i = 0; i < 2; i++) {
    const r = await c.call('release_hold', {...end, ...said}), {code, message} = r.structuredContent.problems[0], field = {hold_of_another_run: 'other_agent', confirm_not_paid: 'not_paid'}[code]
    assert.equal(/send both/.test(message), i === 1); if (i) assert.match(message, field === 'other_agent' ? both('other_agent', 'not_paid') : both('not_paid', 'other_agent'))
    said = {...said, [field]: true}
  }
  await c.ok('release_hold', {...end, ...said})
  // A hold from a records file: the money that is short is one question, the payment made elsewhere another.
  const w = await started('1000'); await hold(w, {...usd, amount: '900'}); const out = await w.ok('export_records'), x = world({ms: w.time.ms + DAY}); await x.ok('import_records', {path: out.file}); await x.balance('5')
  const from_file = {hold_id: (await x.ok('list_holds')).holds[0].hold_id, request_key: key()}
  await x.no('start_payment', from_file, 'pay_anyway confirm_start')
  assert.match((await x.no('start_payment', {...from_file, pay_anyway: true}, 'not_paid hold_from_file')).problems[0].message, both('not_paid', 'pay_anyway'))
  await x.ok('start_payment', {...from_file, pay_anyway: true, not_paid: true})
})
test('LH40. labels that look the same are the same, and are saved as typed', async () => {
  for (const [one, two] of [['Rent January', 'RENT\u00a0\u2003january'], ['Caf\u00e9', 'cafe\u0301'], ['Rent 1', '\uff32ent \uff11'], ['Rent  A', 'rent a']]) {
    const a = await started('9000'), b = beside(a); await a.add('50', {label: one}); const h = await hold(b, {...usd, amount: '50', label: two})
    await b.no('start_payment', {hold_id: h, request_key: key()}, 'not_paid maybe_the_same')
    assert.deepEqual([(await a.ok('list_commitments')).commitments[0].label, (await a.ok('list_holds')).holds[0].label], [one, two])
  }
  const w = await started('9000'); await w.add('50', {label: 'Rent A'}); assert.match((await start(w, await hold(w, {...usd, amount: '50', label: 'RentA'}))).summary, /with the same amount: commitment/)
})
test('LH41. more on hold than is still owed is said when it is held, and lists show what is owed beside the whole amount', async () => {
  const {a, b, bill} = await rentOf('1000'); await a.pay('300', {...bill, unit: undefined})
  const over = await b.ok('hold_funds', {...bill, amount: '1000'})
  assert.match(over.summary, /Only 700 USD of this commitment is still owed, and a payment of more cannot be started: release this hold and hold 700 USD, or first raise the amount of the commitment with update_commitment\./); assert.equal(over.still_owed, '700')
  await b.no('start_payment', {hold_id: over.hold.hold_id, request_key: key()}, 'hold_id less_is_owed'); await b.ok('release_hold', {hold_id: over.hold.hold_id})
  const exact = await b.ok('hold_funds', {...bill, amount: '700'}); assert.doesNotMatch(exact.summary, /still owed/); assert.equal(exact.still_owed, undefined); await start(b, exact.hold.hold_id)
  // Named by its whole amount or by the rest: both figures are shown.
  for (const amount of ['1000', '700']) {
    const {a, b, bill} = await rentOf('1000'); await a.pay('300', {...bill, unit: undefined})
    const r = await b.no('start_payment', {hold_id: await hold(b, {...usd, amount, label: 'Rent'}), request_key: key()}, 'not_paid maybe_the_same')
    assert.match(r.problems[0].message, /commitment obl_[0-9a-f]+ "Rent" of 700 USD, [^.]*, 1000 in all, 700 still owed\./); assert.deepEqual([r.same_amount[0].amount, r.same_amount[0].amount_in_all], ['700', '1000'])
  }
})
test('LH42. what counts as alike has exact edges', async () => {
  const rent = {...usd, amount: '700', label: 'Rent'}, ask = 'not_paid maybe_the_same', trial = async (w, args = rent) => { const h = await hold(w, args); return w.call('start_payment', {hold_id: h, request_key: key()}) }
  const code = r => r.structuredContent.error ?? null, alike = r => (r.structuredContent.same_amount ?? []).length
  // A hold whose payment was started counts like any other.
  const a = await started('9000'), b = beside(a), first = await hold(a, rent); await start(a, first)
  assert.deepEqual((await b.no('start_payment', {hold_id: await hold(b, rent), request_key: key()}, ask)).same_amount.map(x => [x.hold_id, x.status]), [[first, 'paying']])
  // The whole amount of a bill is what it was, not what was paid for it: 750 paid for 700 settles 700.
  const c = await started('9000'), bill = await c.add('700', {label: 'Rent'}); await c.pay('750', {commitment_id: bill.commitment_id, unit: undefined})
  assert.equal(code(await trial(c)), 'maybe_the_same'); assert.equal(alike(await trial(c, {...rent, amount: '750', label: 'Other'})), 1, 'the payment itself, not the bill')
  // The 7 days run from when a payment was entered, whatever its date.
  const d = await started('9000'), h = await hold(d, rent); await d.pay('700', {hold_id: h, unit: undefined, date: '2026-12-10'})
  assert.equal(code(await trial(d)), 'maybe_the_same')
  // An open commitment in another currency is not named when money is held.
  const e = await started('9000'); await e.add('700', {unit: 'EUR', label: 'Rent'}); const held = await e.ok('hold_funds', rent)
  assert.equal(held.open_commitments_of_the_same_amount, undefined); assert.doesNotMatch(held.summary, /open commitment/)
  // After the answer about an equal label, the entries with only the same amount are still told.
  const f = await started('9000'); await f.add('700', {label: 'Rent'}); const other = await f.add('700', {label: 'Car'}), go = await start(f, await hold(f, rent), {not_paid: true})
  assert.match(go.summary, new RegExp(`with the same amount only: commitment ${other.commitment_id}`))
  // A paid commitment lists the payments that stand, not one that was undone.
  const g = await started('9000'), paid = await g.add('700'), pay = () => g.pay('700', {commitment_id: paid.commitment_id, unit: undefined}); await g.ok('undo_payment', {payment_id: (await pay()).payment.payment_id}); const real = (await pay()).payment.payment_id
  assert.deepEqual((await g.no('hold_funds', {commitment_id: paid.commitment_id, amount: '700'}, 'commitment_id commitment_closed')).payments.map(p => p.payment_id), [real])
})
test('LH43. a clock that was set back does not end the question about the same payment on the next day', async () => {
  const a = await started('5000'), {commitment_id} = await a.add('900'), args = {commitment_id, amount: '300', in_balance: 'no', balance_number: 1}
  await a.ok('record_payment', {...args, date: '2026-12-20'})
  const b = beside(a, {time: {...a.time, ms: a.time.ms - 2 * DAY}})
  await b.no('record_payment', {...args, date: '2026-12-21'}, 'separate possible_repeat')
})

test('LH44. a wrong payment is undone: the others for the same commitment count, the answer names them, and only the rest can be paid', async () => {
  const w = await started('5000'), id = await budget(w, '3000', 'once'), bill = (await w.add('1000', {budget_id: id})).commitment_id
  const wrong = (await w.pay('900', {commitment_id: bill})).payment.payment_id, right = (await w.pay('400', {commitment_id: bill})).payment.payment_id
  const r = await w.ok('undo_payment', {payment_id: wrong})
  assert.match(r.summary, new RegExp(`^Undone: payment of 900 USD\\. Another payment recorded for this commitment counts for it now: payment ${right} of 400 USD, all of it\\. 600 USD of the commitment is still open\\. Available = `))
  assert.deepEqual([r.commitment.amount, r.commitment.status, r.now.available, r.payments_that_count_now], ['600', 'open', '4000', [{payment_id: right, amount: '400', counted: '400'}]])
  assert.deepEqual(await used(w, id), {all: '1000'})
  assert.deepEqual(w.raw(db => db.prepare(`SELECT covered, conflict, revision FROM payments WHERE id = ?`).get(right)).revision, 2)
  // More than what is owed is not started, what is owed is.
  await w.no('start_payment', {hold_id: await hold(w, {commitment_id: bill, amount: '900'}), request_key: key()}, 'hold_id less_is_owed')
  await w.ok('release_hold', {hold_id: (await w.ok('list_holds')).holds[0].hold_id})
  const h = await hold(w, {commitment_id: bill, amount: '600'}); await start(w, h); await w.pay('600', {hold_id: h, unit: undefined})
  assert.deepEqual([(await w.ok('list_commitments', {status: 'all'})).commitments[0].status, await w.available()], ['settled', '4000'])
  // Undone again it says so once, and nothing counts twice.
  const again = await w.ok('undo_payment', {payment_id: wrong}); assert.deepEqual([again.repeated, again.payments_that_count_now], [true, undefined])
  // Paid twice in full: taking one back leaves it paid by the other, and nobody is told to pay.
  const x = await started('5000'), rent = (await x.add('1000')).commitment_id, one = await x.pay('1000', {commitment_id: rent}), two = await x.pay('1000', {commitment_id: rent})
  assert.equal(two.conflict, 'already_settled')
  const left = await x.ok('undo_payment', {payment_id: one.payment.payment_id})
  assert.match(left.summary, /counts for it now: payment pay_[0-9a-f]+ of 1000 USD, all of it\. So the commitment is still paid, and nothing is owed for it\./)
  assert.deepEqual([left.commitment.status, left.now.available], ['settled', '4000'])
  assert.match((await x.no('hold_funds', {commitment_id: rent, amount: '1000'}, 'commitment_id commitment_closed')).problems[0].message, /Do not pay/)
  // The file is written, and says the same elsewhere.
  const y = world(); await y.ok('import_records', {path: (await x.ok('export_records')).file}); assert.equal(await y.available(), '4000')
})

test('LH45. a cancelled commitment that is opened again is less what was paid for it, or paid at once', async () => {
  const w = await started('5000'), set = async paid => { const c = (await w.add('1000')).commitment_id; await w.ok('set_commitment_status', {commitment_id: c, revision: 1, status: 'cancelled'}); await w.pay(paid, {commitment_id: c}); return {commitment_id: c, revision: 2, status: 'open'} }
  const some = await w.ok('set_commitment_status', await set('400'))
  assert.match(some.summary, /^Saved: the commitment of 600 USD is open\. Do not pay yet\. A payment for this commitment may not be counted correctly, see below\. Ask the user what is still owed, .* To check: payment pay_[0-9a-f]+ of 400 USD, all of it\. If such a payment was never made, take it back with undo_payment\. Available/)
  assert.deepEqual(some.payments_to_check, some.payments_that_count_now)
  assert.deepEqual([some.commitment.amount, some.now.available], ['600', '4000'])
  const all = await w.ok('set_commitment_status', await set('1200'))
  assert.match(all.summary, /^Saved: the commitment is opened again and is recorded as paid at once, .* Do not pay it\. A payment for this commitment may not be counted correctly, see below\. Ask the user whether something is still owed\. To check: payment pay_[0-9a-f]+ of 1200 USD, 1000 USD of it\./)
  assert.deepEqual([all.commitment.status, all.payments_that_count_now[0].counted, all.now.available], ['settled', '1000', '2800'])
  // Without a payment nothing is new.
  const none = (await w.add('7')).commitment_id; await w.ok('set_commitment_status', {commitment_id: none, revision: 1, status: 'cancelled'})
  const plain = await w.ok('set_commitment_status', {commitment_id: none, revision: 2, status: 'open'})
  assert.match(plain.summary, /^Saved: the commitment of 7 USD is open\. Available/); assert.equal(plain.payments_that_count_now, undefined)
})

test('LH46. records from before this rule stay as they are, but the payment that was left out is named before the word to pay', async () => {
  const w = await started('5000'), bill = (await w.add('1000')).commitment_id
  await w.pay('900', {commitment_id: bill}); const right = (await w.pay('400', {commitment_id: bill})).payment.payment_id, wrong = (await w.ok('list_payments')).payments.find(p => p.amount === '900').payment_id
  await w.ok('undo_payment', {payment_id: wrong})
  // As 0.2.0 left it: 900 open, and only 100 of the 400 counted.
  w.raw(db => db.exec(`UPDATE commitments SET outstanding = '900${'0'.repeat(18)}'; UPDATE payments SET covered = '100${'0'.repeat(18)}' WHERE amount LIKE '400%'`))
  assert.equal((await w.ok('list_commitments')).commitments[0].amount, '900', 'nothing is changed without a word')
  const words = new RegExp(`A payment recorded for this commitment does not count in full, so less may be owed than the records say\\. Counted so far: payment ${right} of 400 USD, 100 USD of it\\. Ask the user how much is still to be paid for it, and save that amount with update_commitment, also if it stays the same: then every recorded payment counts in full\\. If nothing is owed`)
  const check = await w.ok('check_with_records', {commitment_id: bill, amount: '900'})
  assert.match(check.summary, words); assert.deepEqual(check.payments_not_counted_in_full, [{payment_id: right, amount: '400', counted: '100'}])
  const held = await w.ok('hold_funds', {commitment_id: bill, amount: '900'}), h = held.hold.hold_id
  assert.match(held.summary, words)
  const no = await w.no('start_payment', {hold_id: h, request_key: key()}, 'not_paid payment_left_out')
  assert.match(no.problems[0].message, /^Do not pay yet\. A payment is recorded for this commitment that does not count in full.*how much is still to be paid for this commitment, and save that amount with update_commitment.*send not_paid true\.$/)
  assert.deepEqual([no.payments.map(p => p.payment_id), states(w)], [[right], 'active'])
  assert.match((await w.no('start_payment', {hold_id: h, request_key: key(), pay_anyway: true}, 'not_paid payment_left_out')).problems[0].message, /send both in one call: not_paid true and pay_anyway true/)
  // The way that the answer names gives the right figure.
  await w.ok('release_hold', {hold_id: h}); const fixed = await w.ok('update_commitment', {commitment_id: bill, revision: (await w.ok('list_commitments')).commitments[0].revision, amount: '600'})
  assert.match(fixed.summary, /All payments recorded for it count in full now\./); assert.deepEqual(fixed.payments_that_count_now, [{payment_id: right, amount: '400', counted: '400'}])
  assert.deepEqual([(await w.ok('list_commitments')).commitments[0].amount, await w.available()], ['600', '4000'])
  await start(w, await hold(w, {commitment_id: bill, amount: '600'}))
  // Confirmed by the user it can be started, and the reason stays in sight.
  const x = await started('5000'), c = (await x.add('1000')).commitment_id; await x.pay('400', {commitment_id: c})
  x.raw(db => db.exec(`UPDATE commitments SET outstanding = '900${'0'.repeat(18)}'; UPDATE payments SET covered = '100${'0'.repeat(18)}'`))
  const go = await start(x, await hold(x, {commitment_id: c, amount: '900'}), {not_paid: true})
  assert.match(go.summary, /^Started: .*100 USD of it\..*If the user was not told of this, do not pay and ask the user\. If the user has agreed to this payment/)
})

test('LH46b. nothing of an older record is counted without asking: undoing or opening again keeps the higher amount and says so', async () => {
  const zeros = '0'.repeat(18), old = async owed => {
    const w = await started('5000'), bill = (await w.add('1000')).commitment_id, right = (await w.pay('400', {commitment_id: bill})).payment.payment_id
    w.raw(db => db.exec(`UPDATE commitments SET outstanding = '${owed}${zeros}'; UPDATE payments SET covered = '100${zeros}'`))
    return {w, bill, right, now: async () => (await w.ok('list_commitments', {status: 'all'})).commitments[0]}
  }
  const words = /Do not pay yet\. A payment for this commitment may not be counted correctly, see below\. Ask the user what is still owed, then enter that amount with update_commitment\. If nothing is owed any more, cancel the commitment with set_commitment_status\. To check: payment pay_\w+ of 400 USD, 100 USD of it\./
  // Corrected by hand to 600 with the older version, then 100 paid and taken back.
  const a = await old('600'), one = (await a.w.pay('100', {commitment_id: a.bill})).payment.payment_id, back = await a.w.ok('undo_payment', {payment_id: one})
  assert.match(back.summary, words); assert.deepEqual([(await a.now()).amount, back.payments_to_check, back.payments_that_count_now], ['600', [{payment_id: a.right, amount: '400', counted: '100'}], undefined])
  // The same amount saved again settles it, although the commitment itself does not change.
  assert.match((await a.w.ok('update_commitment', {commitment_id: a.bill, revision: (await a.now()).revision, amount: '600'})).summary, /count in full now/)
  const two = await a.w.ok('undo_payment', {payment_id: a.right}); assert.equal((await a.now()).amount, '1000'); assert.doesNotMatch(two.summary, /Do not pay/); assert.equal(two.payments_to_check, undefined)
  // Cancelled and opened again: nothing counts, and cancelling names no payment.
  const b = await old('600'), off = await b.w.ok('set_commitment_status', {commitment_id: b.bill, revision: (await b.now()).revision, status: 'cancelled'})
  assert.deepEqual([off.payments_that_count_now, off.payments_to_check], [undefined, undefined])
  const on = await b.w.ok('set_commitment_status', {commitment_id: b.bill, revision: (await b.now()).revision, status: 'open'}); assert.match(on.summary, words); assert.equal((await b.now()).amount, '600')
  // The payment itself is taken back: all of it is owed again, and that is asked about.
  const c = await old('900'), gone = await c.w.ok('undo_payment', {payment_id: c.right}); assert.match(gone.summary, words); assert.equal((await c.now()).amount, '1300')
})

test('LH47. the same bill saved by two agents is asked about, and named if it was paid within the last 7 days', async () => {
  const a = await started('5000'), b = beside(a), bill = {...usd, amount: '700', label: 'Rent', due: '2027-01-30'}, first = (await a.ok('add_commitment', bill)).commitment
  const no = await b.no('add_commitment', {...bill, label: 'RENT', category: 'debt', request_key: key()}, 'separate possible_repeat')
  assert.match(no.problems[0].message, /^An open commitment with this amount, due date and label is already saved.*Ask the user whether this is another one\. If it is the same, use its commitment_id\. Only if it is another one, send separate true\./)
  assert.deepEqual(no.commitments.map(c => c.commitment_id), [first.commitment_id])
  assert.equal(await a.available(), '4300')
  // Another amount, date or label, or none, is another one. So is what the user confirmed, and what was cancelled.
  const others = [{amount: '701'}, {due: '2027-01-31'}, {due: undefined}, {label: 'Rent 2'}, {label: undefined}, {unit: 'EUR'}]
  for (const more of others) await b.ok('add_commitment', {...bill, ...more})
  assert.equal((await b.ok('add_commitment', {...bill, separate: true})).paid_with_the_same_label, undefined)
  // Also when a part of it is paid: by what it was in all, and by what is left.
  const w = await started('5000'), c = (await w.add('700', {label: 'Rent'})).commitment_id; await w.pay('300', {commitment_id: c})
  for (const amount of ['700', '400']) await beside(w).no('add_commitment', {...usd, amount, label: 'Rent'}, 'separate possible_repeat')
  await beside(w).ok('add_commitment', {...usd, amount: '300', label: 'Rent'})
  // Paid a moment ago: saved, with a remark. After 7 days, or cancelled: nothing.
  const x = await started('5000'), paid = (await x.add('700', {label: 'Rent'})).commitment_id; await x.pay('700', {commitment_id: paid}); x.later(7 * DAY - MIN)
  const said = await beside(x).ok('add_commitment', {...usd, amount: '700', label: 'rent'})
  assert.match(said.summary, new RegExp(`^Saved: commitment of 700 USD, without a due date, open\\. A commitment with the same amount, due date and label was paid within the last 7 days: ${paid}\\. Ask the user whether this is the same one\\. If it is, cancel the new one with set_commitment_status\\. Available`))
  assert.deepEqual(said.paid_with_the_same_label, [paid])
  await x.ok('set_commitment_status', {commitment_id: said.commitment.commitment_id, revision: 1, status: 'cancelled'}); x.later(MIN)
  assert.doesNotMatch((await beside(x).ok('add_commitment', {...usd, amount: '700', label: 'rent'})).summary, /within the last 7 days/)
})

test('LH48. a hold becomes a commitment only after the question that start_payment would have asked', async () => {
  const label = 'Rent', amount = '700'
  for (const [way, text] of [['paid', /Saved with the same amount and the same label: .*recorded as paid/], ['open', /still open/], ['started', /its payment was started/]]) {
    const a = await started('5000'), b = beside(a), h = await hold(b, {...usd, amount, label})
    if (way === 'started') await start(a, await hold(a, {...usd, amount, label}), {not_paid: true})
    else { const c = (await a.add(amount, {label})).commitment_id; if (way === 'paid') await a.pay(amount, {commitment_id: c}) }
    const no = await b.no('commit_hold', {hold_id: h, label: way === 'open' ? 'rent' : undefined}, 'not_paid maybe_the_same')
    assert.match(no.problems[0].message, /^This may be saved or paid already\. Then a commitment made of this hold would count a second time\./)
    assert.match(no.problems[0].message, text); assert.match(no.problems[0].message, /Nothing was changed\. Ask the user\. If it is the same, release this hold: what is saved already counts\..*send not_paid true\.$/)
    assert.equal(a.raw(db => db.prepare('SELECT count(*) AS n FROM commitments WHERE from_hold IS NOT NULL').get().n), 0)
    const made = await b.ok('commit_hold', {hold_id: h, not_paid: true}); assert.equal((await b.ok('commit_hold', {hold_id: h})).commitment.commitment_id, made.commitment.commitment_id, 'a repeat is a repeat')
  }
  // The label that is given now counts as well as the one the hold has.
  const w = await started('5000'); await w.add('50', {label: 'Gas'}); await w.no('commit_hold', {hold_id: await hold(w, {...usd, amount: '50'}), label: 'Gas'}, 'not_paid maybe_the_same')
  // The same amount alone is no question.
  await w.ok('commit_hold', {hold_id: await hold(w, {...usd, amount: '50', label: 'Water'})})
})

test('LH49. a payment that was recorded without its hold: both refusals name the way out, and it works', async () => {
  for (const bill of [false, true]) {
    const w = await started('500'), what = bill ? {commitment_id: (await w.add('100', {label: 'Bus'})).commitment_id} : usd, h = await hold(w, {...what, amount: '100'}); await start(w, h)
    const entry = (await beside(w).pay('100', {...what, unit: undefined, ...(bill ? {} : usd)})).payment.payment_id, args = {hold_id: h, amount: '100', in_balance: 'no', balance_number: 1}
    const twice = await w.no('record_payment', args, 'separate possible_repeat')
    assert.match(twice.problems[0].message, /it was recorded without this hold: take that entry back with undo_payment, then record it again with this hold_id\./)
    assert.match((await w.no('release_hold', {hold_id: h}, 'hold_id confirm_not_paid')).problems[0].message, /recorded already, but without this hold, take that entry back with undo_payment first\./)
    await w.ok('undo_payment', {payment_id: entry}); await w.ok('record_payment', args)
    assert.deepEqual([states(w), await w.available()], ['settled', '400'])
    // Another amount with the same hold, and a repeat without a hold, say nothing of this.
    assert.doesNotMatch((await w.no('record_payment', {...args, amount: '7'}, 'separate possible_repeat')).problems[0].message, /without this hold/)
  }
})
