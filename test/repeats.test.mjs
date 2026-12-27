// Repeating commitments: which entries a repeat has, from which day each counts, what is still to come, and changing or ending one.
// The dates are compared with a calculation written here on its own.
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { formatUnits, parseHumanAmount } from '../src/core.ts'
import { amendCommitment, budgetUse, budgetPeriods, closeCommitment, decide, position, recordPayment, undoPayment } from '../src/claims.ts'
import { NOT_YET, STEPS, addMonths, alikeBefore, alikeName, changeFrom, clockBehind, countsFrom, daysBefore, dueDay, endAfter, entriesThatFit, entryId, entryLike, entryOf, goOn, isOver, mayBeFor, monthIn, nextEntries, overdue,
  periodEnd, placesOf, project, repeatId, ruleOf, seriesOf, withRepeats } from '../src/repeats.ts'
import { byHand } from './fixtures/repeats/by-hand.mjs'

const a = n => parseHumanAmount(String(n), 18), h = v => v === null ? null : formatUnits(v, 18), DAY = 86_400_000
const ACC = 'acc_' + 'a'.repeat(32), day = ms => new Date(ms).toISOString().slice(0, 10), noon = d => d + 'T12:00:00Z', ms = d => Date.parse(d + 'T00:00:00Z')
const rule = (c, more = {}) => { const first = more.first ?? '2027-01', step = more.every_months ?? 1; return {id: repeatId(c.repeat(24), first), account_id: ACC, category: 'promise', amount: a(1000), label: 'Rent', every_months: step, day: 1, first, last: null,
  days_before: daysBefore(step), revision: 1, created_at: '2026-12-25T10:00:00Z', ...more} }
const book = (more = {}) => ({accounts: [{id: ACC, unit: 'USD'}], balances: [{seq: 1, account_id: ACC, source: 'typed', status: 'ok', amount: a(more.balance ?? 3000), as_of: null, recorded_at: '2026-12-25T10:00:00Z'}],
  reserves: [{seq: 1, account_id: ACC, amount: a(more.reserve ?? 500)}], budgets: [], commitments: [], holds: [], payments: [], ...Object.fromEntries(Object.entries(more).filter(([k]) => !['balance', 'reserve'].includes(k)))})
const at = (b, rules, d, include) => { const f = withRepeats(b, rules, noon(d), include), p = position(f.book, ACC, noon(d)); return {f, committed: h(p.committed), available: h(p.available), coming: f.coming.map(c => [c.due_at.slice(0, 10), h(c.outstanding), c.counts_from])} }
const stored = (r, month, more = {}) => ({...entryOf(r, month), ...more})
const HOLD = {ttl_ms: 1000, left_ms: 1000, boot_id: null, up_ms: 0, paying_key: null, paying_after: null, run_id: 'r', budget_id: null, budget_period: null}
const pay = (b, r, month, amount, more = {}) => {      // as a program does it: the entry is stored first, then the rules change it
  const id = entryId(r, month), has = b.commitments.some(c => c.id === id), base = has ? b : {...b, commitments: [...b.commitments, stored(r, month)]}
  const q = recordPayment(base, {account_id: ACC, amount: a(amount), now: more.now ?? '2027-12-31T12:00:00Z', seen: 1, in_balance: 'no', paid_at: null, commitment_id: id})
  return {...base, commitments: base.commitments.map(c => c.id === id ? {...c, outstanding: q.commitment.outstanding, status: q.commitment.status} : c), payments: [...base.payments, {id: `pay_${b.payments.length}`, account_id: ACC, ...q.payment, status: 'recorded', created_at: '2027-01-01T00:00:00Z'}]}
}

// Written here on its own: the due day from the last day of the month, the start from counting days.
const length = (y, m) => [31, y % 4 === 0 && (y % 100 !== 0 || y % 400 === 0) ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][m - 1]
const dueOf = (d, y, m) => Date.UTC(y, m - 1, Math.min(d, length(y, m)))
const back = (y, m, n) => { while (n-- > 0) if (--m === 0) { m = 12; y-- } return [y, m] }

test('RP1. every due date is worked out from the day in the rule: the 31st is 28 February and then 31 March again', () => {
  const ids = new Set()
  for (let d = 1; d <= 31; d++) for (const step of STEPS) {
    const list = nextEntries(rule('b', {day: d, every_months: step, first: '2027-01'}), 120 / step)
    list.forEach((e, i) => {
      const y = 2027 + Math.floor(i * step / 12), m = i * step % 12 + 1
      assert.deepEqual([e.month, e.due], [`${y}-${String(m).padStart(2, '0')}`, day(dueOf(d, y, m))])
      assert.match(e.commitment_id, /^obl_b{24}[0-9]{6}00$/)
      assert.equal(monthIn(e.commitment_id), e.month)
      if (d === 1 && step === 1) { assert.ok(!ids.has(e.commitment_id)); ids.add(e.commitment_id) }
    })
  }
  assert.deepEqual(nextEntries(rule('b', {day: 31}), 5).map(e => e.due), ['2027-01-31', '2027-02-28', '2027-03-31', '2027-04-30', '2027-05-31'])
  assert.deepEqual(nextEntries(rule('b', {day: 29, every_months: 12, first: '2028-02'}), 3).map(e => e.due), ['2028-02-29', '2029-02-28', '2030-02-28'])
})

test('RP2. an entry counts from so many days before its due day, but not before the day after the one before was due', () => {
  assert.deepEqual([daysBefore(1), daysBefore(12)], [7, 30])
  for (let d = 1; d <= 31; d++) for (const step of STEPS) for (const n of [1, 7, 30]) for (let i = 0; i < 24; i++) {
    const [y, m] = [2027 + Math.floor(i * step / 12), i * step % 12 + 1], due = dueOf(d, y, m), [py, pm] = back(y, m, step)
    assert.equal(countsFrom(rule('b', {day: d, every_months: step, days_before: n}), `${y}-${String(m).padStart(2, '0')}`), day(Math.max(due - n * DAY, dueOf(d, py, pm) + DAY)), `${d} ${step} ${n} ${i}`)
  }
  const r = rule('b'), b = book()
  assert.deepEqual(['2026-12-24', '2026-12-25', '2027-01-01', '2027-01-24', '2027-01-25'].map(d => at(b, [r], d).committed), ['0', '1000', '1000', '1000', '2000'], 'unpaid ones stay')
  const yearly = rule('c', {every_months: 12, first: '2027-10', amount: a(1200)})
  assert.deepEqual(['2027-08-31', '2027-09-01', '2027-10-05'].map(d => at(b, [yearly], d).committed), ['0', '1200', '1200'])
  assert.deepEqual(at(b, [yearly], '2027-01-05').coming, [['2027-10-01', '1200', '2027-09-01']], 'visible all year')
  assert.equal(at(b, [{...r, days_before: 20}], '2027-01-12').committed, '2000', 'the number in the rule counts, not the one a program would write')
})

test('RP3. after a change of the due day no entry waits longer than its number of days says', () => {
  let shorter = 0
  for (let x = 1; x <= 31; x++) for (let y = 1; y <= 31; y++) for (const n of [7, 30]) {
    const c = changeFrom([rule('b', {day: x, days_before: n})], repeatId('b'.repeat(24), '2027-01'), '2027-07', {day: y}, noon('2027-05-20')), [old] = c.changed, [neu] = c.added
    const june = ms(dueDay(old, '2027-06')), july = ms(dueDay(neu, '2027-07')), from = ms(countsFrom(neu, '2027-07'))
    assert.deepEqual([old.last, neu.first, neu.id], ['2027-06', '2027-07', repeatId('b'.repeat(24), '2027-07')])
    assert.ok(from <= Math.max(june + DAY, july - n * DAY), `${x} to ${y}, ${n} days: nothing that is due soon is left out`)
    assert.ok(from >= july - n * DAY, `${x} to ${y}, ${n} days: and nothing counts earlier than the rule says`)
    if (neu.counts_from) { shorter++; assert.equal(n, 30, 'with 7 days the rhythm never gets in the way') }
  }
  assert.ok(shorter > 0)
})

test('RP4. a later month that somebody acted on waits like its neighbours, unless a payment or a live hold belongs to it', () => {
  const r = rule('b'), d = '2027-01-10', before = at(book(), [r], d), march = entryId(r, '2027-03'), changed = {...book(), commitments: [stored(r, '2027-03', {outstanding: a(1500), revision: 2})]}
  assert.deepEqual([before.committed, before.coming], ['1000', [['2027-02-01', '1000', '2027-01-25']]])
  const x = at(changed, [r], d)
  assert.deepEqual([x.committed, x.available], [before.committed, before.available])
  assert.deepEqual(x.coming, [['2027-02-01', '1000', '2027-01-25'], ['2027-03-01', '1500', '2027-02-22']], 'and it is named')
  assert.deepEqual([x.f.coming[1].stored, x.f.coming[1].id, x.f.coming[1].repeat_id], [true, march, r.id])
  assert.deepEqual([at(changed, [r], '2027-02-21').committed, at(changed, [r], '2027-02-22').committed], ['2000', '3500'])
  // Money on hold for it, and the same after the hold has ended.
  const held = state => ({...changed, holds: [{id: 'hld_1', account_id: ACC, amount: a(1500), commitment_id: march, state, ...HOLD}]})
  assert.deepEqual(['active', 'paying', 'released', 'expired'].map(s => at(held(s), [r], d).committed), ['2500', '2500', '1000', '1000'])
  // Paid in part, and the payment undone again.
  const part = pay(book(), r, '2027-03', 400), p = at(part, [r], d)
  assert.deepEqual([p.committed, p.available], ['1600', '500'], '600 are still owed and 400 are paid')
  const back = undoPayment(part, part.payments[0].id), undone = {...part, commitments: part.commitments.map(c => ({...c, outstanding: back.commitment.outstanding, status: back.commitment.status})), payments: [{...part.payments[0], status: 'voided'}]}
  assert.deepEqual([at(undone, [r], d).committed, at(undone, [r], d).available], [before.committed, before.available])
  // Cancelled and opened again. A new date moves the window with it, and without a date it counts at once, like every commitment.
  const one = more => ({...book(), commitments: [stored(r, '2027-03', more)]})
  assert.equal(at(one({status: 'cancelled'}), [r], '2027-03-05').coming[0][0], '2027-04-01', 'a cancelled month never comes back')
  assert.equal(at(one({due_at: '2027-02-10T23:59:59Z'}), [r], '2027-02-03').committed, '3000')
  assert.equal(at(one({due_at: '2027-02-10T23:59:59Z'}), [r], '2027-02-02').committed, '2000')
  assert.equal(at(one({due_at: null}), [r], d).committed, '2000')
  // One far ahead does not hide the next one.
  const y = rule('c', {every_months: 12, first: '2027-10'})
  assert.deepEqual(at({...book(), commitments: [stored(y, '2029-10', {outstanding: a(5)})]}, [y], d).coming.map(c => c[0]), ['2027-10-01', '2028-10-01', '2029-10-01'])
  // After the end of the repeat it is an ordinary commitment.
  assert.equal(at(changed, [{...r, last: '2027-02'}], d).committed, '2500')
})

test('RP5. a question about an entry that does not count yet counts it, once, and nothing else changes', () => {
  const r = rule('b'), id = entryId(r, '2027-03'), q = at(book(), [r], '2027-01-10', [id])
  assert.equal(q.committed, '2000')
  assert.equal(q.f.book.commitments.filter(c => c.id === id).length, 1)
  assert.deepEqual(q.coming.map(c => c[0]), ['2027-02-01'], 'the one in between is still to come')
  const d = decide(q.f.book, {account_id: ACC, amount: a(1000), now: noon('2027-01-10'), commitment_id: id})
  assert.deepEqual([d.verdict, h(d.account.after)], ['fits', '500'])
  // The same for one that is stored already, for example with another amount.
  const kept = at({...book(), commitments: [stored(r, '2027-03', {outstanding: a(1500)})]}, [r], '2027-01-10', [id])
  assert.deepEqual([kept.committed, kept.coming.map(c => c[0])], ['2500', ['2027-02-01']])
  const next = at(book(), [r], '2027-01-10', [entryId(r, '2027-02')])
  assert.deepEqual([next.committed, next.coming.map(c => c[0])], ['2000', ['2027-03-01']], 'the entry asked about is no longer to come')
})

const NOW = noon('2027-01-22'), lookAhead = (b, rules, amount, more = {}) => { const f = withRepeats(b, rules, NOW), d = decide(f.book, {account_id: ACC, amount: a(amount), now: NOW, ...more}); return {d, p: project(f.coming, ACC, NOW, {left: d.account.after, left_at_most: d.account.after_at_most})} }
test('RP6. the case of the plan: 800 fits today and leaves 500; after the rent 500 are missing', () => {
  const {d, p} = lookAhead(book({balance: 1500, reserve: 200}), [rule('b', {first: '2027-02'})], 800)
  assert.deepEqual([d.verdict, h(d.account.after)], ['fits', '500'])
  assert.deepEqual([p.outcome, h(p.left_at_end), h(p.short_by), p.first_short_on, p.from, p.until, p.days], ['shortfall', '-500', '500', '2027-02-01', '2027-01-22', '2027-02-22', 31])
  assert.deepEqual(p.assumes, ['no_income', 'no_other_spending', 'reserve_kept'])
  assert.deepEqual(p.upcoming.map(c => [c.due_at.slice(0, 10), h(c.outstanding), c.counts_from]), [['2027-02-01', '1000', '2027-01-25']])
  assert.deepEqual([lookAhead(book({balance: 1500, reserve: 200}), [rule('b', {first: '2027-02'})], 300).p.outcome, lookAhead(book({balance: 1500, reserve: 200}), [rule('b', {first: '2027-02'})], 300).p.short_by], ['covered', '0'], 'to the last unit')
})

test('RP7. looking ahead: the order of the days, what is due later, and no outcome without a figure', () => {
  const insurance = rule('c', {every_months: 12, first: '2027-10', amount: a(1200), label: 'Insurance'}), internet = rule('d', {day: 15, amount: a(40), label: 'Internet', first: '2027-02'})
  const f = withRepeats(book({balance: 1500}), [insurance, rule('b', {first: '2027-02'}), internet], NOW), p = q => project(f.coming, ACC, NOW, q)
  const x = p({left: a(1010)})
  assert.deepEqual([x.outcome, h(x.short_by), x.first_short_on, x.upcoming.map(c => c.label), x.later.map(c => c.label)], ['shortfall', '30', '2027-02-15', ['Rent', 'Internet'], ['Insurance']])
  assert.equal(p({left: '-' + a(5)}).first_short_on, '2027-01-22', 'not enough today already')
  assert.deepEqual([p({left: null, missing: ['balance']})].map(x => [x.outcome, x.missing, x.left_at_end, x.short_by, x.first_short_on, x.upcoming.length]), [['unknown', ['balance'], null, null, null, 2]])
  assert.deepEqual([p({left: a(1000), left_at_most: a(1100)}).outcome, p({left: a(1000), left_at_most: a(1100)}).missing], ['unknown', ['payments_in_doubt']])
  assert.deepEqual([p({left: a(10), left_at_most: a(20)}).outcome, h(p({left: a(10), left_at_most: a(20)}).short_by)], ['shortfall', '1030'])
  assert.equal(project(f.coming, 'acc_other', NOW, {left: '0'}).upcoming.length, 0, 'another currency')
  // The period always holds the next entry of every monthly repeat, on every day of ten years and for every day of the month.
  for (let d = 1; d <= 31; d++) for (let t = Date.UTC(2027, 0, 1); t < Date.UTC(2037, 0, 1); t += 7 * DAY) {
    const now = day(t), until = periodEnd(now), dues = nextEntries(rule('b', {day: d, first: now.slice(0, 7)}), 3).map(e => e.due)
    assert.ok(dues.some(x => x > now && x <= until || x === now), `${d} on ${now}`)
  }
})

test('RP8. a new amount from a month on: earlier months keep the old one, months acted on stay as they are, and the revision goes up', () => {
  const r = rule('b', {first: '2027-05'}), kept_one = stored(r, '2027-08', {status: 'cancelled'}), c = changeFrom([r], r.id, '2027-07', {amount: a(1050)}, noon('2027-05-02'), [kept_one.id])
  assert.deepEqual([c.changed.map(x => [x.id, x.last, x.amount]), c.added.map(x => [x.first, x.last, x.amount, x.counts_from]), c.kept], [[[r.id, '2027-06', a(1000)]], [['2027-07', null, a(1050), undefined]], [kept_one.id]])
  assert.ok(c.added[0].revision > r.revision && c.added[0].revision > c.changed[0].revision)
  const rules = [...c.changed, ...c.added], x = withRepeats({...book(), commitments: [kept_one]}, rules, noon('2027-09-23'))
  assert.deepEqual(x.counted.filter(c => c.status === 'open').map(c => [c.due_at.slice(0, 7), h(c.outstanding)]), [['2027-05', '1000'], ['2027-06', '1000'], ['2027-07', '1050'], ['2027-09', '1050']])
  assert.deepEqual([x.counted.find(c => c.due_at.startsWith('2027-07')).revision, changeFrom([r], r.id, '2027-08', {}, NOW, [kept_one.id]).kept, changeFrom([r], r.id, '2027-09', {}, NOW, [kept_one.id]).kept], [c.added[0].revision, [kept_one.id], []], 'an entry has the revision of its rule')
  // From the first month of a rule on, the rule itself changes. A change that was saved for later months has it as well.
  const early = changeFrom(rules, r.id, '2027-06', {amount: a(1020)}, NOW), all = [...early.changed, ...early.added]
  assert.deepEqual([all.map(x => [x.first, x.last, h(x.amount)]).sort(), early.later], [[['2027-05', '2027-05', '1000'], ['2027-06', '2027-06', '1020'], ['2027-07', null, '1020']], [c.added[0].id]])
  assert.deepEqual(changeFrom(rules, r.id, '2027-07', {label: 'Flat'}, NOW).changed.map(x => [x.id, x.label]), [[c.added[0].id, 'Flat']])
  assert.equal(changeFrom([rule('c', {every_months: 12, first: '2027-10'})], repeatId('c'.repeat(24), '2027-10'), '2027-11', {}, NOW), null, 'no month of this repeat')
  // Each month exists once over any chain of changes.
  let seed = 5, chain = [rule('d')]
  const next = n => { seed = (seed * 48271) % 2147483647; return Math.floor(seed / 2147483647 * n) }
  for (let i = 0; i < 60; i++) {
    const c = changeFrom(chain, chain[0].id, addMonths('2027-01', next(24)), [{amount: a(1 + next(500))}, {day: 1 + next(31)}, {label: 'x' + i}][next(3)], NOW), ids = new Set([...c.changed, ...c.added].map(r => r.id))
    chain = [...chain.filter(r => !ids.has(r.id)), ...c.changed, ...c.added]
    const got = withRepeats(book(), chain, noon('2029-06-30')).counted.map(c => c.due_at.slice(0, 7)).filter(m => m < '2029-07').sort()
    assert.deepEqual([got.length, new Set(got).size], [30, 30], `after change ${i}`)
  }
})

test('RP9. the end is a last month in the rule, never a cancelled entry, and an ended repeat can go on as before', () => {
  const r = rule('b'), two = changeFrom([r], r.id, '2027-07', {amount: a(1050)}, NOW), rules = [...two.changed, ...two.added], apply = (list, changed) => list.map(x => changed.find(c => c.id === x.id) ?? x)
  assert.deepEqual(endAfter([r], r.id, '2027-04').changed.map(x => x.last), ['2027-04'])
  assert.deepEqual(endAfter([r], r.id, null), {changed: [], stopped: [r.id], kept: [], acted: []})
  const e = endAfter(rules, r.id, '2027-04')
  assert.deepEqual([e.changed.map(x => [x.id, x.last]), e.stopped], [[[r.id, '2027-04']], [two.added[0].id]])
  assert.deepEqual([endAfter(rules, r.id, '2027-07').changed.map(x => [x.id, x.last]), endAfter(rules, r.id, '2027-07').stopped], [[[two.added[0].id, '2027-07']], []], 'the first month of the later rule stays')
  assert.equal(isOver({...r, last: '2029-12'}, nextEntries(r, 24).map(x => ({id: x.commitment_id, status: 'settled'}))), false, 'also after two years')
  assert.equal(endAfter([rule('c', {every_months: 12, first: '2027-10'})], repeatId('c'.repeat(24), '2027-10'), '2029-03').changed[0].last, '2028-10', 'the last one of its own months')
  assert.deepEqual(goOn(apply(rules, e.changed), r.id).map(x => [x.first, x.last, h(x.amount)]), rules.map(x => [x.first, x.last, h(x.amount)]), 'nothing is lost by a wrong end')
  const all = nextEntries({...r, last: '2027-04'}, 9).map((x, i) => ({id: x.commitment_id, status: i % 2 ? 'settled' : 'cancelled'})), cancelled = book({commitments: [stored(r, '2027-01', {status: 'cancelled'}), stored(r, '2027-02', {status: 'cancelled'})]})
  assert.equal(isOver(r, all), false)
  assert.equal(isOver({...r, last: '2027-04'}, all.slice(1)), false)
  assert.equal(isOver({...r, last: '2027-04'}, all), true)
  // An end names what was saved for later months. Without its rule such an entry counts at once, so a rule is not over before all are closed.
  const may = stored(r, '2027-05', {outstanding: a(1100)}), jan = stored(r, '2027-01', {status: 'settled'}), ends = {...r, last: '2027-05'}, ids = ['2027-01', '2027-02', '2027-03', '2027-04', '2027-05'].map(m => stored(r, m, {status: 'settled'}))
  const apr = stored(r, '2027-04'), jun = stored(r, '2027-06'), jul = stored(r, '2027-07'), was = {commitments: [jan, apr, may, jun, jul, stored(r, '2027-08', {status: 'cancelled'}), {...may, id: 'obl_' + '1'.repeat(32)}, stored(rule('c'), '2027-05')],
    payments: [{commitment_id: jun.id, status: 'recorded'}, {commitment_id: may.id, status: 'voided'}], holds: [{commitment_id: jul.id, state: 'paying'}, {commitment_id: may.id, state: 'released'}]}
  const after = last => { const e = endAfter([r], r.id, last, was); return [e.kept, e.acted] }
  assert.deepEqual([after('2027-04'), after('2027-07'), after(null)], [[[may.id], [jun.id, jul.id]], [[], []], [[apr.id, may.id], [jun.id, jul.id]]])
  const open = [...ids.slice(0, 4), may]
  assert.deepEqual([at(book({commitments: open}), [ends], '2027-01-10').committed, at(book({commitments: open}), [], '2027-01-10').committed, isOver(ends, open), isOver(ends, ids)], ['0', '1100', false, true])
  assert.equal(at(book({commitments: ids}), [ends], '2027-01-10').committed, at(book({commitments: ids}), [], '2027-01-10').committed, 'over: the rule makes no difference any more')
  assert.equal(at(cancelled, [r], '2027-03-02').committed, '1000')
  assert.equal(at(book(), [{...r, last: '2027-02'}], '2027-09-01').committed, '2000', 'unpaid ones before the end are still owed')
})

test('RP10. the same thing told twice is found in both directions, whatever the amount', () => {
  const r = rule('b', {first: '2027-02'}), single = (id, more) => ({id: 'obl_' + id.repeat(32), account_id: ACC, category: 'promise', status: 'open', outstanding: a(1000), due_at: '2027-03-01T23:59:59Z', label: null, budget_id: null, budget_period: null, from_hold: null, revision: 1, created_at: NOW, ...more})
  const list = [single('1', {label: ' rent', outstanding: a(950)}), single('2', {}), single('3', {label: 'Car', due_at: '2027-03-02T23:59:59Z'}), single('4', {label: 'Rent', due_at: '2027-01-01T23:59:59Z'}), single('5', {label: 'Rent', status: 'cancelled'}), single('6', {label: 'Rent', due_at: null}), stored(rule('c', {first: '2027-02'}), '2027-03')]
  const paid = (id, more) => ({id, account_id: ACC, amount: a(1000), paid_at: '2027-01-20T23:59:59Z', commitment_id: null, status: 'recorded', created_at: NOW, ...more})
  const got = alikeBefore(r, {commitments: list, payments: [paid('p1', {}), paid('p2', {status: 'voided'}), paid('p3', {amount: a(5)}), paid('p4', {commitment_id: 'x'}), paid('p5', {paid_at: '2026-12-20T23:59:59Z'})]}, [rule('c', {first: '2027-02'})])
  assert.deepEqual([got.commitments.map(id => id[4]), got.payments], [['1', '2', '6'], ['p1']])
  const strong = (q, next, rules = [r]) => entryLike(rules, {account_id: ACC, amount: a(1000), label: null, due_at: '2027-03-01T23:59:59Z', ...q}, next), like = (...x) => strong(...x)?.id ?? null
  assert.equal(like({label: 'RENT', amount: a(1)}), entryId(r, '2027-03'), 'the name')
  assert.equal(like({}), entryId(r, '2027-03'), 'the amount and the day')
  assert.deepEqual([like({amount: a(999)}), like({due_at: '2027-03-02T23:59:59Z'}), like({label: 'Rent', due_at: '2027-01-01T23:59:59Z'}), like({label: 'Rent', account_id: 'acc_x'}), like({label: 'Rent', due_at: null})], [null, entryId(r, '2027-03'), null, null, null])
  assert.equal(like({label: 'Rent', due_at: null}, withRepeats(book(), [r], NOW).coming), entryId(r, '2027-02'), 'without a date the next one')
  const later = withRepeats(book({commitments: [stored(r, '2027-04')]}), [r], NOW)
  assert.deepEqual([later.coming.length, mayBeFor(later, [r], ACC, a(1000)).map(c => c.due_at.slice(0, 10))], [3, ['2027-02-01']], 'only the next one')
  // Names with a month in them, a few days away, across the end of a month, at another time of the day, and without a date.
  assert.deepEqual([['Rent', 'rent January 2027'], ['Rent', 'Flat rent'], ['Rent 02/2027', 'RENT-03'], ['May', 'may'], ['Rent', 'Car'], ['2026', '2027'], ['Rent', null], ['Rent', 'Rental'], ['Rent January', 'Rent February'], ['Car insurance', 'House insurance']].map(x => alikeName(...x)), [true, true, true, true, false, false, false, false, true, false])
  assert.deepEqual([like({label: 'Rent March', amount: a(950)}), like({label: 'Rent', due_at: '2027-01-31T23:59:59Z'}), like({due_at: '2027-03-08T12:00:00Z'}), like({due_at: '2027-03-09T23:59:59Z'}), like({label: 'Car', due_at: '2027-03-03T23:59:59Z'}), like({label: 'Car'})],
    [entryId(r, '2027-03'), entryId(r, '2027-02'), entryId(r, '2027-03'), null, null, entryId(r, '2027-03')])
  assert.deepEqual([{label: 'rent'}, {label: 'Rent March'}, {}, {due_at: '2027-03-04T23:59:59Z'}, {label: 'Car'}].map(q => strong(q).strength), ['name', 'similar', 'amount', 'amount', 'hint'], 'how much')
  assert.deepEqual([alikeBefore(r, {commitments: [single('7', {label: 'Car'}), single('8', {label: 'Car', due_at: '2027-03-02T23:59:59Z'}), single('9', {label: 'Car', due_at: null})], payments: []}, [])], [{commitments: [], settled: [], payments: [], hints: [single('7', {}).id]}])
  const next = withRepeats(book(), [r], NOW).coming
  assert.deepEqual([like({due_at: null}, next), like({due_at: null, label: 'Car'}, next), like({due_at: null, amount: a(9)}, next)], [entryId(r, '2027-02'), null, null])
  assert.equal(entryLike([rule('b')], {account_id: ACC, amount: a(5), label: 'Rent', due_at: '2027-01-31T23:59:59Z'}).id, entryId(r, '2027-02'), 'the nearest due day, not the same month')
  const none = {label: null, amount: a(10)}, [d1, d4] = [rule('c', {...none, day: 1}), rule('d', {...none, day: 4})], fifth = {...none, account_id: ACC, due_at: '2027-02-05T23:59:59Z'}
  assert.deepEqual([entryLike([d1, d4], fifth).id, entryLike([d4, d1], fifth).id], [entryId(d4, '2027-02'), entryId(d4, '2027-02')])
  // Two of the same amount and day: the name decides, whatever their order.
  const music = rule('c', {first: '2027-02', day: 5, amount: a(10), label: 'Music'}), video = rule('d', {first: '2027-02', day: 5, amount: a(10), label: 'Video'}), film = {account_id: ACC, amount: a(10), label: 'Video', due_at: '2027-02-05T23:59:59Z'}
  assert.deepEqual([entryLike([music, video], film), entryLike([video, music], film)], [{id: entryId(video, '2027-02'), strength: 'name'}, {id: entryId(video, '2027-02'), strength: 'name'}])
  assert.equal(entryLike([music, video], {...film, label: 'Cloud'}).strength, 'hint', 'a third subscription')
  const flat = rule('c', {first: '2027-02', label: 'Flat rent'})
  assert.deepEqual([[r, flat], [flat, r]].map(x => entryLike(x, {...film, label: 'flat rent'}).id), [entryId(flat, '2027-02'), entryId(flat, '2027-02')], 'the same name before a similar one')
  // Paid already, with a commitment of its own. The latest one first.
  const gone = ['2026-11', '2026-12', '2027-01'].map((m, i) => single(String(i + 1), {label: i ? 'Rent' : null, status: 'settled', outstanding: '0', due_at: `${m}-01T23:59:59Z`})), was = rule('b', {first: '2026-11'})
  const before = (payments, x = was) => alikeBefore(x, {commitments: gone, payments}, [])
  assert.deepEqual(before([paid('p1', {commitment_id: gone[0].id, amount: a(1200), covered: a(1000)}), paid('p2', {commitment_id: gone[0].id, amount: a(7), covered: a(7), status: 'voided'})]).settled, [{id: gone[2].id, payments: []}, {id: gone[1].id, payments: []}, {id: gone[0].id, payments: ['p1']}])
  assert.deepEqual([before([]).settled, before([], r).settled, before([], {...was, last: '2026-12'}).settled].map(x => x.map(y => y.id)), [[gone[2].id, gone[1].id], [], [gone[1].id]])
  assert.deepEqual([before(['2026-11-01', '2026-12-01', '2027-01-01', '2027-01-20'].map((d, i) => paid('p' + i, {paid_at: d + 'T23:59:59Z'}))).payments, before([paid('p1', {paid_at: '2027-04-01T23:59:59Z'})], {...was, last: '2026-12'}).payments], [['p0', 'p1', 'p2', 'p3'], []], 'near every month of the rule')
  // A payment that names no commitment.
  const f = withRepeats(book(), [r, rule('c', {first: '2027-02', day: 20, amount: a(70)})], noon('2027-02-10')), may = amount => mayBeFor(f, [r, rule('c', {first: '2027-02', day: 20, amount: a(70)})], ACC, a(amount)).map(c => [c.due_at.slice(0, 10), h(c.outstanding)])
  assert.deepEqual([may(5), may(70), may(1000)], [[['2027-02-01', '1000']], [['2027-02-20', '70'], ['2027-02-01', '1000']], [['2027-02-01', '1000'], ['2027-03-01', '1000']]])
  assert.deepEqual([may(56), may(84), may(55), may(85)].map(x => x.length), [2, 2, 1, 1], 'one to come: at most a fifth less or more')
  assert.deepEqual([mayBeFor(f, [r, rule('c', {first: '2027-02', day: 20, amount: a(70)})], ACC, a(5), 'Rent').length, mayBeFor(withRepeats(book(), [r], NOW), [r], ACC, a(5), 'Rent February').map(c => c.due_at.slice(0, 10)), mayBeFor(withRepeats(book(), [r], NOW), [r], ACC, a(5), 'Car')], [3, ['2027-02-01'], []], 'or the name, and only the next one')
})

test('RP11. a budget knows the entries of its months before they count against the balance', () => {
  const bud = {id: 'bud_1', unit: 'USD', account_id: null, limit_amount: a(1500), period: 'month', status: 'open'}, r = rule('b', {day: 28, budget_id: 'bud_1'}), b = book({budgets: [bud], balance: 9000})
  const used = (b, d, period) => { const f = withRepeats(b, [r], noon(d)); return h(budgetUse(f.book, 'bud_1', period, '0', noon(d)).used) }
  const jan = withRepeats(b, [r], noon('2027-01-03')), q = decide(jan.book, {account_id: ACC, amount: a(600), budget_id: 'bud_1', now: noon('2027-01-03')})
  assert.deepEqual([h(position(jan.book, ACC, noon('2027-01-03')).committed), h(q.budget.used), q.budget.verdict, q.verdict, h(q.account.shortfall)], ['0', '1000', 'does_not_fit', 'does_not_fit', '0'])
  const planned = {...b, commitments: [{id: 'obl_x', account_id: ACC, status: 'open', outstanding: a(600), due_at: '2027-03-10T23:59:59Z', budget_id: 'bud_1', budget_period: '2027-03', from_hold: null}]}
  assert.deepEqual([used(planned, '2027-01-10', '2027-03'), budgetPeriods(withRepeats(planned, [r], noon('2027-01-10')).book, 'bud_1', noon('2027-01-10'))], ['1600', ['2027-01', '2027-03']], 'only months in which something is planned')
  // A month ahead, before anything is saved for it, as the question names it; and as soon as an entry of it is named as coming.
  const ask = months => { const f = withRepeats(b, [r], noon('2027-01-10'), [], months), q = decide(f.book, {account_id: ACC, amount: a(600), budget_id: 'bud_1', due_at: '2027-03-10T23:59:59Z', now: noon('2027-01-10')}); return [h(q.budget.used), q.verdict] }
  assert.deepEqual([ask([]), ask(['2027-03'])], [['0', 'fits'], ['1000', 'does_not_fit']])
  // The answer before saving is the figure after it, with a due date and without one.
  for (const [due_at, period] of [['2027-03-10T23:59:59Z', '2027-03'], [null, 'undated']]) for (const first of ['2027-01', '2027-06']) {
    const rules = [rule('b', {day: 28, budget_id: 'bud_1', first}), rule('c', {day: 5, budget_id: 'bud_1', first: '2027-11', every_months: 12, amount: a(300)})], now = noon('2027-01-10')
    const q = decide(withRepeats(b, rules, now, [], [period]).book, {account_id: ACC, amount: a(600), budget_id: 'bud_1', due_at, now}).budget
    const saved = {...b, commitments: [{id: 'obl_x', account_id: ACC, status: 'open', outstanding: a(600), due_at, budget_id: 'bud_1', budget_period: period, from_hold: null}]}, u = budgetUse(withRepeats(saved, rules, now).book, 'bud_1', period, '0', now)
    assert.deepEqual([h(q.after), h(q.used), q.month], [h(u.left), first === '2027-06' && due_at ? '0' : due_at ? '1000' : '1300', u.month], `${due_at}, from ${first}`)
  }
  assert.deepEqual([used(b, '2027-01-29', '2027-02'), budgetPeriods(withRepeats(b, [r], noon('2027-01-29')).book, 'bud_1', noon('2027-01-29'))], ['1000', ['2027-01', '2027-02']])
  assert.equal(used(b, '2027-01-25', '2027-01'), '1000', 'and once when it counts')
  assert.equal(used({...b, commitments: [stored(r, '2027-01', {outstanding: a(700), budget_id: 'bud_1', budget_period: '2027-01'})]}, '2027-01-03', '2027-01'), '700', 'a stored one takes its place')
  const own = {...b, budgets: [{...bud, account_id: ACC}]}
  assert.equal(used(own, '2027-01-03', '2027-01'), '1000', 'a budget of the one account')
  const other = withRepeats({...b, budgets: [{...bud, id: 'bud_0'}, bud]}, [r], noon('2027-01-10'), [], ['2027-03', 'undated'])
  assert.deepEqual([h(budgetUse(other.book, 'bud_0', '2027-03', '0', noon('2027-01-10')).used), h(budgetUse(other.book, 'bud_1', '2027-03', '0', noon('2027-01-10')).used)], ['0', '1000'], 'beside a budget without a repeat')
  // A month in which only a payment or a hold stands has its entry of the repeat as well.
  const spent = {id: 'pay_x', account_id: ACC, commitment_id: null, hold_id: null, amount: a(50), covered: null, status: 'recorded', in_balance: 'yes', paid_at: null, created_at: NOW, budget_id: 'bud_1', budget_period: '2027-06'}
  const heldFor = {id: 'hld_x', account_id: ACC, commitment_id: null, amount: a(50), state: 'active', budget_id: 'bud_1', budget_period: '2027-06', boot_id: null, up_until: null, expires_at: '2027-01-10T13:00:00Z', created_at: NOW}
  assert.deepEqual([used({...b, payments: [spent]}, '2027-01-10', '2027-06'), used({...b, holds: [heldFor]}, '2027-01-10', '2027-06'), used({...b, payments: [{...spent, status: 'voided'}]}, '2027-01-10', '2027-06')], ['1050', '1050', '0'])
  // Without a date it is the fullest month of all: here the first one in which both are due, which is the next one of neither.
  const both = [rule('b', {budget_id: 'bud_1', first: '2027-02', every_months: 12, amount: a(300)}), rule('c', {budget_id: 'bud_1', first: '2027-03', amount: a(400)})], full = decide(withRepeats(b, both, noon('2027-01-01'), [], ['undated']).book, {account_id: ACC, amount: a(100), budget_id: 'bud_1', due_at: null, now: noon('2027-01-01')}).budget
  assert.deepEqual([full.month, h(full.used)], ['2028-02', '700'])
  // One of two accounts in a currency: named as incomplete while something waits, never a silent figure.
  const pair = {...own, accounts: [...own.accounts, {...own.accounts[0], id: 'acc_2'}]}, lacks = (b, d) => withRepeats(b, [r], noon(d)).incomplete
  assert.deepEqual([lacks(pair, '2027-01-03'), withRepeats(pair, [{...r, last: '2027-01'}], noon('2027-01-25')).incomplete, lacks(own, '2027-01-03'), lacks({...pair, budgets: [bud]}, '2027-01-03')], [['bud_1'], [], [], []])
  assert.ok(jan.book.commitments.some(c => c.account_id === NOT_YET) && jan.counted.every(c => c.account_id !== NOT_YET))
  const all = {...b, budgets: [{...bud, period: 'once'}]}, once = (d, base = all) => { const f = withRepeats(base, [r], noon(d)); return h(budgetUse(f.book, 'bud_1', 'all', '0', noon(d)).used) }
  assert.deepEqual([once('2027-01-03'), once('2027-02-10')], ['1000', '2000'], 'a budget in all: what counts and what comes next')
  assert.deepEqual([entriesThatFit(a(1500), a(1000)), entriesThatFit(a(3000), a(1000)), entriesThatFit('-' + a(9), a(1))], [1, 3, 0])
  assert.equal(withRepeats(b, [r], noon('2027-01-28')).counted[0].budget_period, '2027-01')
})

test('RP12. a repeat takes one place in a list with a limit, with all its rules and stored entries', () => {
  const r = rule('b'), c = changeFrom([r], r.id, '2027-07', {amount: a(5)}, NOW), rules = [...c.changed, ...c.added, rule('c')], x = {id: 'obl_' + '1'.repeat(32), status: 'open'}
  assert.deepEqual(placesOf([], rules), ['repeats[0]', 'repeats[2]'])
  assert.deepEqual(placesOf([x, stored(r, '2027-01'), stored(r, '2027-02'), stored(r, '2027-08'), {...x, status: 'settled'}], rules), ['commitments[0]', 'commitments[1]', 'repeats[2]'])
  assert.deepEqual(placesOf([stored(r, '2027-01'), stored(r, '2027-02')], []), ['commitments[0]'], 'also after its end')
  assert.deepEqual(placesOf([x, {...x, id: 'obl_' + '1'.repeat(31) + '2'}], []), ['commitments[0]', 'commitments[1]'], 'ordinary ones as before')
})

test('RP13. the clock, what is overdue, and a series of ten years', () => {
  assert.deepEqual([clockBehind(null, NOW), clockBehind('2027-01-23T12:00:00Z', NOW), clockBehind('2027-01-23T12:00:01Z', NOW), clockBehind('2026-01-01T00:00:00Z', NOW)], [false, false, true, false])
  const r = rule('b'), paid = pay(book(), r, '2027-01', 1000), late = d => overdue(withRepeats(paid, [r], d), [r], d).map(c => c.due_at.slice(0, 10))
  assert.deepEqual([late(noon('2027-02-01')), late('2027-02-02T00:00:00Z'), late(noon('2027-04-10'))], [[], ['2027-02-01'], ['2027-02-01', '2027-03-01', '2027-04-01']])
  const two = changeFrom([r], r.id, '2027-03', {amount: a(1100)}, NOW), rules = [...two.changed, ...two.added]
  assert.deepEqual(overdue(withRepeats(paid, rules, noon('2027-04-10')), rules, noon('2027-04-10')).map(c => [c.due_at.slice(0, 7), h(c.outstanding)]), [['2027-02', '1000'], ['2027-03', '1100'], ['2027-04', '1100']], 'also with several rules')
  const many = Array.from({length: 50}, (_, i) => rule('b', {id: repeatId(i.toString(16).padStart(24, '0'), '2027-01'), day: i % 31 + 1})), t = performance.now(), f = withRepeats(book(), many, noon('2037-01-01'))
  assert.equal(new Set(f.counted.map(c => c.id)).size, f.counted.length)
  assert.ok(f.counted.length > 6000 && performance.now() - t < 2000)
})

test('RP14. a year of random actions: every month exists once, and the committed amount is that of a list kept by hand', () => {
  let seed = 23
  const next = n => { seed = (seed * 1103515245 + 12345) % 2147483648; return Math.floor(seed / 2147483648 * n) }
  for (let round = 0; round < 12; round++) {
    const rules0 = ['b', 'c', 'd', 'e'].map((c, i) => rule(c, {day: 1 + next(31), every_months: [1, 1, 12, 3][i], first: `2027-0${1 + next(3)}`, amount: a(10 + next(900)), label: c})), rules = structuredClone(rules0)
    let b = book({balance: 100_000, reserve: 0})
    // By hand: one line for each month of each repeat, with what is owed and from when it counts.
    const lines = new Map()
    for (const r of rules) for (let i = 0; i < 24; i++) { const [y, m] = r.first.split('-').map(Number), n = m - 1 + i * r.every_months, due = dueOf(r.day, y + Math.floor(n / 12), n % 12 + 1)
      lines.set(entryId(r, day(due).slice(0, 7)), {due, from: due - (r.every_months === 1 ? 7 : 30) * DAY, owed: BigInt(r.amount), state: 'open', paid: false}) }
    for (let t = ms('2027-01-01'); t < ms('2028-01-01'); t += DAY * (1 + next(3))) {
      const d = day(t), now = noon(d)
      if (next(3) === 0) {
        const r = rules[next(4)], month = nextEntries(r, 12)[next(12)].month, id = entryId(r, month), line = lines.get(id)
        if (!b.commitments.some(c => c.id === id)) b = {...b, commitments: [...b.commitments, stored(r, month)]}
        const row = b.commitments.find(c => c.id === id), put = change => { b = {...b, commitments: b.commitments.map(c => c.id === id ? {...c, ...change} : c)} }
        const what = next(5)
        if (what === 0 && row.status === 'open') { const amount = 1n + BigInt(next(1000)) * 10n ** 18n, q = recordPayment(b, {account_id: ACC, amount: String(amount), now, seen: 1, in_balance: 'yes', paid_at: null, commitment_id: id}); put({outstanding: q.commitment.outstanding, status: q.commitment.status}); b.payments.push({id: 'pay_' + b.payments.length, account_id: ACC, ...q.payment, status: 'recorded', created_at: now}); line.owed = line.owed > amount ? line.owed - amount : 0n; line.paid = true; if (line.owed === 0n) line.state = 'settled' }
        if (what === 1 && row.status === 'open') { put(closeCommitment(b, id, 'cancelled').commitment); line.state = 'cancelled' }
        if (what === 2 && row.status === 'cancelled' && !line.paid) { put(closeCommitment(b, id, 'open').commitment); line.state = 'open' }
        if (what === 3 && row.status === 'open' && !line.paid) { const {kind, id: _, ...change} = amendCommitment(b, id, {outstanding: a(1 + next(700))}).commitment; put(change); line.owed = BigInt(change.outstanding) }
      }
      const f = withRepeats(b, rules, now), want = [...lines.values()].filter(l => l.state === 'open' && (l.paid || l.from <= t)).reduce((x, l) => x + l.owed, 0n)
      assert.equal(position(f.book, ACC, now).committed, String(want), `round ${round}, ${d}`)
      const ids = [...f.counted, ...f.coming].map(c => c.id)
      assert.equal(new Set(ids).size, ids.length, 'nothing twice')
      const ahead = [...lines.values()].filter(l => l.state === 'open' && !l.paid && l.from > t && l.due <= ms(d) + 31 * DAY).reduce((x, l) => x + l.owed, 0n), p = project(f.coming, ACC, now, {left: '0'})
      assert.equal(p.left_at_end, String(-ahead).replace('-0', '0'), `ahead, round ${round}, ${d}`)
    }
  }
})

test('RP16. ninety days from the shared example: every day shows the same figures, also after two months without a visit', () => {
  const x = JSON.parse(readFileSync(new URL('./fixtures/repeats/ninety-days.json', import.meta.url), 'utf8')), n = v => Number(h(v)), T = '2027-01-01T00:00:00Z'
  const rules = x.repeats.map((r, i) => ({id: repeatId(String(i + 1).repeat(24), r.first), account_id: ACC, category: 'promise', amount: a(r.amount), label: r.name, every_months: r.every_months, day: r.day, first: r.first, last: r.last, days_before: r.days_before, revision: 1, created_at: T}))
  for (const [name, run] of Object.entries(x.runs)) {
    assert.deepEqual(run.days, byHand(x, run.visits), 'the file says what the calculation by hand says')
    assert.equal(run.days.length, 90)
    let b = book({balance: x.balance, reserve: x.reserve, commitments: x.commitments.map(c => ({id: 'obl_' + 'f'.repeat(32), account_id: ACC, category: 'promise', status: 'open', outstanding: a(c.amount), due_at: c.due + 'T23:59:59Z', label: c.name, budget_id: null, budget_period: null, from_hold: null, revision: 1, created_at: T}))})
    for (const d of run.days) {
      const now = noon(d.on)
      for (const v of run.visits.filter(v => v.on === d.on)) {
        const r = rules.find(r => r.label === (v.pay ?? v.cancel)), id = r ? entryId(r, v.month) : 'obl_' + 'f'.repeat(32)
        if (v.balance !== undefined) { b = {...b, balances: [{...b.balances[0], amount: a(v.balance)}], payments: b.payments.map(p => ({...p, in_balance: 'yes'}))}; continue }
        if (!b.commitments.some(c => c.id === id)) b = {...b, commitments: [...b.commitments, stored(r, v.month)]}
        const change = v.cancel ? closeCommitment(b, id, 'cancelled').commitment : null, q = v.pay && recordPayment(b, {account_id: ACC, amount: a(v.amount), now, seen: 1, in_balance: 'no', paid_at: null, commitment_id: id})
        b = {...b, commitments: b.commitments.map(c => c.id === id ? {...c, outstanding: (q ? q.commitment : change).outstanding, status: (q ? q.commitment : change).status} : c), payments: q ? [...b.payments, {id: 'pay_' + b.payments.length, account_id: ACC, ...q.payment, status: 'recorded', created_at: now}] : b.payments}
      }
      const f = withRepeats(b, rules, now), p = position(f.book, ACC, now), ahead = project(f.coming, ACC, now, {left: p.available})
      assert.deepEqual({on: d.on, committed: n(p.committed), paid_not_in_balance: n(p.paid_not_in_balance), available: n(p.available), overdue: overdue(f, rules, now).length,
        coming: ahead.upcoming.map(c => [c.label, monthIn(c.id), n(c.outstanding), c.counts_from]), outcome: ahead.outcome, left_at_end: n(ahead.left_at_end), first_short_on: ahead.first_short_on}, d, `${name}, ${d.on}`)
    }
  }
})

test('RP15. the module reaches only core.ts and the types of claims.ts, and has no clock of its own', () => {
  const source = readFileSync(new URL('../src/repeats.ts', import.meta.url), 'utf8')
  assert.deepEqual([...source.matchAll(/^import .*from '([^']+)'/gm)].map(m => m[0]), ["import { utcInstant, type Category } from './core.ts'", "import type { Book, BudgetRow, CommitmentRow, HoldRow } from './claims.ts'"])
  assert.doesNotMatch(source, /import\(|Date\.now|new Date\(\)|fetch|localStorage|indexedDB/)
  assert.equal(seriesOf(entryId(rule('b'), '2027-05')), 'b'.repeat(24))
  assert.equal(ruleOf([rule('b')], 'obl_' + 'b'.repeat(24) + '20271300'), null)
})

test('RP17. what is named for later has no gap: every due date up to an entry that somebody acted on, and no figure changes by it', () => {
  const r1 = rule('b', {day: 4, budget_id: 'bud_1', last: '2027-01'}), r2 = rule('b', {day: 4, budget_id: 'bud_1', first: '2027-02', amount: a(1050)}), march = stored(r2, '2027-03', {outstanding: a(1100), budget_id: 'bud_1', budget_period: '2027-03'}), now = noon('2026-12-26')
  const named = (rules, list, more = {}) => { const p = project(withRepeats(book({commitments: list, ...more}), rules, now).coming, ACC, now, {left: a(1300)}); return [...p.upcoming, ['|'], ...p.later].map(c => c.due_at ? `${c.due_at.slice(0, 10)} ${h(c.outstanding)}` : '|') }
  assert.deepEqual(named([r1, r2], [march]), ['2027-01-04 1000', '|', '2027-02-04 1050', '2027-03-04 1100'])
  assert.deepEqual(named([r1, r2], []), ['2027-01-04 1000', '|'])
  assert.deepEqual(named([r1, r2], [{...march, due_at: '2027-04-20T23:59:59Z'}]), ['2027-01-04 1000', '|', '2027-02-04 1050', '2027-04-04 1050', '2027-04-20 1100'], 'by due date, also if one was moved')
  assert.deepEqual(named([r1, r2], [{...march, status: 'cancelled'}]), ['2027-01-04 1000', '|'], 'nothing is named for a cancelled one')
  const may = {...march, id: entryId(r2, '2027-05'), due_at: '2027-05-04T23:59:59Z'}, upTo = ['2027-01-04 1000', '|', '2027-02-04 1050', '2027-03-04 1100', '2027-04-04 1050', '2027-05-04 1100']
  for (const list of [[march, may], [may, march]]) assert.deepEqual(named([r1, r2], list), upTo, 'up to the last of them, in whatever order they are saved')
  const other = rule('c', {day: 9, first: '2027-02', amount: a(7)})
  assert.deepEqual(named([r1, r2, other], [march]), ['2027-01-04 1000', '|', '2027-02-04 1050', '2027-02-09 7', '2027-03-04 1100'], 'of another repeat only the next one')
  // The same figures as if only the changed one were named. A budget in all has only what comes next and what somebody acted on.
  for (const period of ['once', 'month']) for (const months of [[], ['2027-05'], ['undated']]) {
    const budgets = [{id: 'bud_1', unit: 'USD', account_id: null, limit_amount: a(9000), period, status: 'open'}], row = {...march, budget_period: period === 'once' ? 'all' : '2027-03'}, f = withRepeats(book({commitments: [row], budgets}), [r1, r2], now, [], months)
    const waits = f.book.commitments.filter(c => c.account_id === NOT_YET).map(c => c.due_at.slice(0, 7)).sort()
    if (period === 'once') assert.deepEqual(waits, ['2027-01', '2027-03'])
    if (period === 'month' && !months.length) assert.deepEqual(waits, ['2027-01', '2027-03'])
    assert.equal(f.counted.filter(c => c.status === 'open').length, 0)
  }
})
