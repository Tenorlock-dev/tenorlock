// The shared money rules in src/claims.ts: what counts, payments, new balances, budgets and holds. Every case is a
// situation in which a simpler rule lets money be promised twice or lets a payment vanish. Needs no packages.
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import * as claims from '../src/claims.ts'
import { formatUnits, parseHumanAmount } from '../src/core.ts'

const a18 = text => parseHumanAmount(String(text), 18), h = atomic => atomic === null ? null : formatUnits(atomic, 18)
const NOW = '2026-12-23T12:00:00Z', MIN = 60_000

// The least a program with a store does: it keeps the rows, asks the module, and writes what was decided.
class World {
  constructor(balance = null, reserve = '0', unit = 'USD') {
    Object.assign(this, {n: 0, now: NOW, up: {boot_id: 'one', up_ms: 1_000_000}, seen: {boot_id: 'one', up_ms: 1_000_000},
      book: {accounts: [{id: 'acc', unit}], balances: [], reserves: [], budgets: [], commitments: [], holds: [], payments: []}})
    if (balance !== null) this.balance(balance)
    if (reserve !== null) this.reserve(reserve)
  }
  id(kind) { return `${kind}${++this.n}` }
  patch(table, change) { Object.assign(this.book[table].find(r => r.id === change.id), change) }
  // Every write stores first what has expired, and the uptime it saw.
  tick() { const {changed} = claims.holdsNow(this.book.holds, this.seen, this.up); for (const row of changed) this.patch('holds', row); this.seen = {...this.up} }
  later(ms, wall = ms) { this.up.up_ms += ms; this.now = new Date(Date.parse(this.now) + wall).toISOString().slice(0, 19) + 'Z'; return this }
  get number() { return claims.currentBalance(this.book, 'acc')?.seq ?? null }
  row(amount, more = {}) { this.book.balances.push({seq: this.book.balances.length + 1, account_id: 'acc', source: 'typed', status: 'ok', amount, as_of: null, recorded_at: this.now, ...more}) }
  balance(amount, {account_id = 'acc', ...q} = {}) {
    this.tick()
    const r = claims.placeBalance(this.book, {account_id, amount: a18(amount), now: this.now, seen: claims.currentBalance(this.book, account_id)?.seq ?? null, as_of: null, ...q})
    this.row(r.balance.amount, {as_of: r.balance.as_of, account_id})
    for (const p of r.payments) this.patch('payments', p)
    return this
  }
  reserve(amount, account_id = 'acc') { this.book.reserves.push({seq: this.book.reserves.length + 1, account_id, amount: amount === null ? null : a18(amount)}); return this }
  budget(limit, period = 'once', account_id = null) { const id = this.id('bud'); this.book.budgets.push({id, unit: this.book.accounts[0].unit, account_id, limit_amount: a18(limit), period, status: 'open'}); return id }
  add(amount, {due = null, budget = null, status = 'open', account_id = 'acc'} = {}) {
    const id = this.id('obl')
    this.book.commitments.push({id, account_id, status, outstanding: a18(amount), due_at: due, from_hold: null, ...claims.commitmentBudget(this.book, account_id, budget, due)})
    return id
  }
  check(amount, q = {}) { return claims.decide(this.book, {account_id: 'acc', amount: a18(amount), now: this.now, ...q}) }
  hold(amount, {minutes = 15, run_id = 'run', ...q} = {}) {
    this.tick()
    const {hold} = claims.planHold(this.book, {account_id: 'acc', amount: a18(amount), now: this.now, ttl_ms: minutes * MIN, ...q}, this.up)
    if (!hold) return null
    const id = this.id('hld'); this.book.holds.push({id, run_id, ...hold}); return id
  }
  start(id, key = 'key-one', q = {}) { this.tick(); const r = claims.startPayment(this.book, id, key, {now: this.now, ...q}); if (r.change) this.patch('holds', {id, ...r.change}); return r }
  pay(amount, q = {}) {
    this.tick()
    const r = claims.recordPayment(this.book, {account_id: 'acc', amount: a18(amount), now: this.now, seen: this.number, in_balance: 'no', paid_at: null, ...q})
    if (r.already !== null) return r
    const id = this.id('pay')
    this.book.payments.push({id, account_id: 'acc', status: 'recorded', created_at: this.now, ...r.payment})
    if (r.hold) this.patch('holds', r.hold)
    if (r.commitment) { const {kind, ...change} = r.commitment; this.patch('commitments', change) }
    return {...r, id}
  }
  undo(id) { this.tick(); const r = claims.undoPayment(this.book, id); this.patch('payments', r.payment); if (r.commitment) { const {kind, ...change} = r.commitment; this.patch('commitments', change) } for (const p of r.payments) this.patch('payments', p); return r }
  close(id, to) { const {commitment: {kind, ...change}, payments} = claims.closeCommitment(this.book, id, to); this.patch('commitments', change); for (const p of payments) this.patch('payments', p); return kind }
  get commitment() { return Object.fromEntries(this.book.commitments.map(c => [c.id, `${h(c.outstanding)} ${c.status}`])) }
  get p() { return claims.position(this.book, 'acc', this.now) }
  get available() { return h(this.p.available) }
  used(budget, period = 'all') { return h(claims.budgetUse(this.book, budget, period, '0', this.now).used) }
}
const refused = (work, code, ids) => assert.throws(work, e => { assert.equal(e.code, code); if (ids) assert.deepEqual(e.ids, ids); return e instanceof claims.RuleError })

test('CL1. the module imports only the engine and does no arithmetic with money', () => {
  const source = readFileSync(new URL('../src/claims.ts', import.meta.url), 'utf8')
  assert.deepEqual([...new Set([...source.matchAll(/\b(?:from|import)\s*\(?\s*['"]([^'"]+)['"]/g)].map(m => m[1]))], ['./core.ts'])
  assert.doesNotMatch(source, /BigInt|Number\(|parseInt|parseFloat|Date\.now|new Date\(|process\.|fetch|require\(/)
  assert.doesNotMatch(source.replace(/ === 0n/, ''), /[0-9]n\b/)
})

test('CL2. worked examples: what is available after bills, holds, payments and corrections', () => {
  const example = (balance, reserve, steps) => { const w = new World(balance, reserve); steps(w); return w.available }
  assert.equal(example('1000', '100', w => { const b = w.add('300'); w.hold('100', {commitment_id: b}); w.hold('50') }), '550')
  assert.equal(example('1000', '0', w => { const b = w.add('300'), one = w.pay('100', {commitment_id: b}); w.pay('200', {commitment_id: b}); w.undo(one.id) }), '700')
  assert.equal(example('1000', '0', w => { const b = w.add('300'); w.pay('100', {commitment_id: b}); w.undo(w.pay('200', {commitment_id: b}).id) }), '700')
  assert.equal(example('1000', '0', w => { const b = w.add('300'); w.hold('300', {commitment_id: b}); w.pay('300', {commitment_id: b}) }), '400')
  assert.equal(example('1000', '0', w => { const b = w.add('300'); w.hold('300', {commitment_id: b}); w.pay('200', {commitment_id: b}) }), '500')
  assert.equal(example('1000', '0', w => { const b = w.add('300'); w.close(b, 'cancelled'); w.pay('300', {commitment_id: b}) }), '700')
  assert.equal(example('700', '0', w => { w.pay('300', {commitment_id: w.add('300'), in_balance: 'yes'}) }), '700')
  // Rent of 700, paid, but not yet booked: available stays 150, whatever happens around it.
  const rent = new World('1000', '150'), bill = rent.add('700')
  assert.equal(rent.available, '150')
  const paid = rent.pay('700', {commitment_id: bill}).id
  assert.equal(rent.available, '150')
  assert.equal(rent.balance('1000', {payments: {[paid]: 'no'}}).available, '150')
  assert.equal(rent.balance('300', {payments: {[paid]: 'yes'}}).available, '150')
  assert.equal(example('1000', '150', w => { w.undo(w.pay('700', {commitment_id: w.add('700')}).id) }), '150')
  assert.equal(example('500', '150', w => { w.pay('700', {commitment_id: w.add('700')}) }), '-350')
})

test('CL3. a missing balance or reserve gives "unknown" and is named, never zero', () => {
  const none = new World(null, null)
  none.add('300')
  assert.deepEqual([none.p.missing, none.p.available, none.p.overcommitted, h(none.p.committed)], [['balance', 'reserve'], null, null, '300'])
  assert.deepEqual([none.check('1').verdict, none.check('1').missing, none.check('1').account], ['unknown', ['balance', 'reserve'], null])
  const half = new World('1000', null)
  assert.deepEqual(half.p.missing, ['reserve'])
  assert.equal(half.reserve('100').check('901').verdict, 'does_not_fit')
  assert.equal(half.reserve(null).check('1').verdict, 'unknown', 'a withdrawn reserve is not zero')
  assert.equal(half.reserve('0').check('1000').verdict, 'fits')
})

test('CL4. an old balance cannot replace a newer one unnoticed', () => {
  const w = new World('1000'), seenByR = w.number
  const paid = w.pay('300').id
  w.balance('700', {payments: {[paid]: 'yes'}})
  refused(() => w.balance('1000', {seen: seenByR, still_included: true}), 'stale_balance')
  refused(() => w.balance('1000', {seen: null, still_included: true}), 'stale_balance')
  assert.equal(w.available, '700')
  // The same for a payment: "not in the balance" was said about a balance that is no longer the newest.
  refused(() => w.pay('300', {seen: seenByR}), 'stale_balance')
})

test('CL5. a balance from before a payment cannot be said to contain it', () => {
  const w = new World('1000')
  const paid = w.pay('300', {paid_at: '2026-12-20T10:00:00Z'}).id
  refused(() => w.balance('700', {as_of: '2026-12-19T10:00:00Z', payments: {[paid]: 'yes'}}), 'balance_older_than_payment', [paid])
  w.balance('700', {as_of: '2026-12-21T10:00:00Z', payments: {[paid]: 'yes'}})
  refused(() => w.balance('1000', {as_of: '2026-12-19T10:00:00Z'}), 'balance_older_than_payment', [paid])
  refused(() => w.balance('1000'), 'confirm_included', [paid])
  assert.equal(w.balance('650', {still_included: true}).available, '650')
  assert.equal(w.balance('640', {as_of: '2026-12-22T10:00:00Z'}).available, '640')
  // Without a date the time of recording counts.
  const undated = w.pay('40').id
  refused(() => w.balance('600', {as_of: '2026-12-23T11:00:00Z', payments: {[undated]: 'yes'}}), 'balance_older_than_payment', [undated])
  // Unless the program says how long before its report such a payment may have been made: then only the user knows, and is asked.
  const back = {as_of: '2026-12-23T11:00:00Z', payments: {[undated]: 'yes'}, undated_back_ms: Date.parse(w.now) - Date.parse('2026-12-23T11:00:00Z')}
  refused(() => w.balance('600', back), 'confirm_included', [undated])
  refused(() => w.balance('600', {...back, undated_back_ms: back.undated_back_ms - 1000, still_included: true}), 'balance_older_than_payment', [undated])
  refused(() => w.balance('600', {...back, as_of: '2026-12-19T10:00:00Z', undated_back_ms: 30 * 86_400_000, still_included: true}), 'balance_older_than_payment', [paid])      // a stated day is a stated day
  assert.deepEqual(claims.placeBalance(w.book, {account_id: 'acc', amount: a18('600'), now: w.now, seen: claims.currentBalance(w.book, 'acc').seq, ...back, still_included: true}).payments, [{id: undated, in_balance: 'yes'}])
  // A correction places every payment again, also those that were included.
  refused(() => w.balance('1000', {correction: true, payments: {[undated]: 'no'}}), 'payments_not_placed', [paid])
  refused(() => w.balance('1000', {payments: {[undated]: 'no', [paid]: 'no'}}), 'correction_required', [paid])
  // It cannot say either that a balance contains a later payment.
  refused(() => w.balance('1000', {correction: true, as_of: '2026-12-19T10:00:00Z', payments: {[undated]: 'no', [paid]: 'yes'}}), 'balance_older_than_payment', [paid])
  assert.equal(w.balance('1000', {correction: true, as_of: '2026-12-19T10:00:00Z', payments: {[undated]: 'no', [paid]: 'no'}}).available, '660')
})

test('CL5b. a payment cannot be recorded as in a balance from an earlier day', () => {
  const w = new World('1000'), pay = (paid_at, in_balance = 'yes') => w.pay('10', {paid_at, in_balance})
  w.balance('1000', {as_of: '2026-12-20T08:00:00Z'})
  refused(() => pay('2026-12-21T00:00:00Z'), 'balance_before_payment')
  refused(() => pay('2026-12-22T10:00:00Z'), 'balance_before_payment')
  // The program may know that the balance can be from a later day than its time says. Then only a payment after that day is refused.
  // Up to that day the user is asked, because the balance may just as well be from the day before.
  const until = (paid_at, balance_until, still_included) => w.pay('1', {in_balance: 'yes', paid_at, balance_until, still_included})
  for (const said of [undefined, true]) refused(() => until('2026-12-22T10:00:00Z', '2026-12-21T23:59:59Z', said), 'balance_before_payment')
  refused(() => pay('2026-12-22T10:00:00Z'), 'balance_before_payment')
  refused(() => until('2026-12-22T10:00:00Z', '2026-12-22T23:59:59Z'), 'confirm_in_balance')
  w.undo(until('2026-12-22T10:00:00Z', '2026-12-22T23:59:59Z', true).id)
  // The same day, an earlier day, no stated date, and the two other answers are recorded.
  for (const args of [['2026-12-20T23:59:59Z'], ['2026-12-19T10:00:00Z'], [null], ['2026-12-22T10:00:00Z', 'unknown']]) pay(...args)
  assert.equal(w.available, '990')
  pay('2026-12-22T10:00:00Z', 'no')
  assert.equal(w.available, '980')
  // A balance without a stated date is not guessed.
  const n = new World('1000')
  n.pay('10', {paid_at: '2026-12-22T10:00:00Z', in_balance: 'yes'})
  assert.equal(n.available, '1000')
})

test('CL5c. a new balance settles undone payments that the old one was said to contain', () => {
  const w = new World('1000'), bill = w.add('300'), paid = w.pay('300', {commitment_id: bill}).id, mark = id => w.book.payments.find(p => p.id === id).in_balance
  w.book.accounts.push({id: 'other', unit: 'USD'})
  w.book.payments.push({...w.book.payments[0], id: 'elsewhere', account_id: 'other', commitment_id: null, covered: null, status: 'voided', in_balance: 'yes'})
  w.balance('700', {payments: {[paid]: 'yes'}})
  assert.equal(w.undo(paid).balance_needed, true)
  assert.deepEqual([mark(paid), w.available], ['yes', '400'], 'the mark stays until there is a new balance')
  // It is no question any more, so nobody has to answer it, and nobody can.
  refused(() => w.balance('1000', {payments: {[paid]: 'no'}}), 'unknown_payment', [paid])
  assert.equal(mark(paid), 'yes', 'a refused balance changes nothing')
  assert.equal(w.balance('1000').available, '700')
  assert.deepEqual([mark(paid), mark('elsewhere')], ['no', 'yes'], 'only in this account')
  assert.deepEqual(claims.placeBalance(w.book, {account_id: 'acc', amount: '1', now: NOW, seen: w.number, as_of: null}).payments, [])
})

test('CL5d. removing a balance: nothing is known then, and the next balance asks about every payment again', () => {
  const w = new World('1000', '100'), [yes, doubt, no, undone] = ['10', '20', '30', '40'].map(x => w.pay(x).id)
  w.balance('950', {payments: {[yes]: 'yes', [doubt]: 'unknown', [no]: 'no', [undone]: 'yes'}})
  w.undo(undone)
  w.book.accounts.push({id: 'other', unit: 'USD'})
  w.book.payments.push({...w.book.payments[0], id: 'elsewhere', account_id: 'other'})
  refused(() => claims.removeBalance(w.book, {account_id: 'nobody', seen: null}), 'not_found')
  refused(() => claims.removeBalance(w.book, {account_id: 'other', seen: null}), 'no_balance')
  for (const seen of [1, null]) refused(() => claims.removeBalance(w.book, {account_id: 'acc', seen}), 'stale_balance')
  const r = claims.removeBalance(w.book, {account_id: 'acc', seen: w.number})
  assert.deepEqual(r, {balance: null, payments: [yes, doubt, undone].map(id => ({id, in_balance: 'no'}))})
  w.book.balances = []
  for (const p of r.payments) w.patch('payments', p)
  assert.deepEqual([w.available, w.p.missing, h(w.p.paid_not_in_balance), w.check('1').verdict], [null, ['balance'], '60', 'unknown'])
  refused(() => w.pay('5', {in_balance: 'yes'}), 'no_balance')
  refused(() => w.balance('950'), 'payments_not_placed', [yes, doubt, no])
  assert.equal(w.balance('950', {payments: {[yes]: 'yes', [doubt]: 'yes', [no]: 'no'}}).available, '820')
})

test('CL6. a new balance places every open payment, and only payments of its account', () => {
  const w = new World('1000'), one = w.pay('100').id, two = w.pay('200', {in_balance: 'unknown'}).id
  refused(() => w.balance('900', {payments: {[one]: 'yes'}}), 'payments_not_placed', [two])
  refused(() => w.balance('900', {payments: {[one]: 'yes', [two]: 'no', stranger: 'yes'}}), 'unknown_payment', ['stranger'])
  refused(() => w.balance('900', {payments: {[one]: 'yes', [two]: 'perhaps'}}), 'invalid_request')
  assert.equal(w.balance('900', {payments: {[one]: 'yes', [two]: 'no'}}).available, '700')
  refused(() => w.balance('900', {as_of: '2099-01-01T00:00:00Z', payments: {[two]: 'no'}}), 'future_date')
  refused(() => w.pay('1', {paid_at: '2027-01-01T00:00:00Z'}), 'future_date')
  refused(() => w.pay('1', {in_balance: null}), 'in_balance_required')
  const fresh = new World()
  refused(() => fresh.pay('1', {in_balance: 'yes'}), 'no_balance')
  const early = fresh.pay('300', {in_balance: undefined}).id
  refused(() => fresh.balance('700'), 'payments_not_placed', [early])
})

test('CL7. the newest balance is the highest number; its age and a later failed reading are shown', () => {
  const w = new World()
  w.row(a18('1000'), {as_of: '2026-12-22T00:00:00Z'})
  w.row(a18('700'), {as_of: '2026-12-01T00:00:00Z'})
  assert.deepEqual([w.available, w.p.balance.seq, w.p.balance.as_of, w.p.balance.old, w.p.failed_reading], ['700', 2, '2026-12-01T00:00:00Z', true, null])
  assert.equal(w.check('700').verdict, 'fits', 'old never blocks and never becomes zero')
  w.row(null, {status: 'unavailable'})
  assert.deepEqual([w.available, w.p.failed_reading], ['700', {seq: 3, status: 'unavailable', recorded_at: NOW}])
  w.balance('600')
  assert.deepEqual([w.available, w.p.balance.as_of, w.p.balance.old, w.p.failed_reading], ['600', null, false, null])
  assert.equal(w.later(7 * 24 * 60 * MIN).p.balance.old, false)
  assert.equal(w.later(1000).p.balance.old, true, 'without a stated date the time of recording counts')
  w.row(a18('5'), {source: 'chain'})
  refused(() => w.p, 'unsupported_source')
})

test('CL8. a payment is always recorded: beside another hold, on a closed commitment, after expiry', () => {
  const w = new World('1000'), bill = w.add('300')
  const a = w.hold('300', {commitment_id: bill, minutes: 1})
  w.later(2 * MIN).tick()
  assert.ok(w.hold('300', {commitment_id: bill}))
  const late = w.pay('300', {hold_id: a})
  assert.deepEqual([late.payment.conflict, late.conflicts, h(late.payment.covered), late.commitment.kind], ['other_hold', ['other_hold', 'late'], '300', 'settle'])
  const second = w.pay('300', {commitment_id: bill})
  assert.deepEqual([second.payment.conflict, second.payment.covered, second.commitment], ['already_settled', '0', null])
  assert.equal(w.available, '100', 'two payments and the hold of the second payer')
  const part = new World('1000'), split = part.add('300')
  part.hold('100', {commitment_id: split})
  assert.equal(part.pay('200', {commitment_id: split}).payment.conflict, null, 'beside the held part there is room for 200')
})

test('CL9. a check on a recorded commitment looks at the commitment', () => {
  const w = new World('1000'), bill = w.add('100'), others = w.add('800')
  const nine = w.check('900', {commitment_id: bill})
  assert.deepEqual([nine.verdict, h(nine.commitment.extra), h(nine.account.after)], ['does_not_fit', '800', '-700'])
  assert.equal(w.check('200', {commitment_id: bill}).verdict, 'fits')
  assert.equal(w.check('201', {commitment_id: bill}).verdict, 'does_not_fit')
  w.pay('100', {commitment_id: bill})
  refused(() => w.check('100', {commitment_id: bill}), 'commitment_closed', [bill])
  refused(() => w.hold('100', {commitment_id: bill}), 'commitment_closed')
  // Other commitments do not block paying a recorded one, but the answer says that they are no longer covered.
  const short = new World('1000'), first = short.add('600')
  short.add('500')
  const d = short.check('600', {commitment_id: first})
  assert.deepEqual([d.verdict, d.covers_all, h(d.account.after)], ['fits', false, '-100'])
  assert.equal(short.check('1', {}).verdict, 'does_not_fit')
  // A second payer finds the commitment held. Cash is short although the commitment is open.
  const held = new World('500'), rent = held.add('300')
  held.hold('300', {commitment_id: rent})
  assert.equal(held.check('300', {commitment_id: rent}).verdict, 'does_not_fit')
  refused(() => w.check('1', {commitment_id: 'nothing'}), 'not_found')
  refused(() => w.check('0'), 'zero_amount')
})

test('CL10. nobody knows whether the balance has the payment: "unclear", and nothing is held', () => {
  const w = new World('1000'), bill = w.add('300'), hold = w.hold('300', {commitment_id: bill})
  w.start(hold)
  assert.equal(w.available, '700')
  w.balance('900')
  assert.deepEqual([w.available, h(w.p.available_at_most), h(w.p.doubtful), w.p.overcommitted], ['600', '900', '300', false])
  assert.deepEqual([w.check('600').verdict, w.check('700').verdict, w.check('901').verdict], ['fits', 'unclear', 'does_not_fit'])
  assert.equal(w.hold('700'), null)
  w.balance('500')
  assert.equal(w.check('300', {commitment_id: bill}).verdict, 'unclear', 'the commitment itself')
  w.balance('200')
  assert.equal(w.p.overcommitted, null)
  const free = new World('1000'), unsure = free.pay('400', {in_balance: 'unknown'}).id
  assert.deepEqual([free.check('600').verdict, free.check('800').verdict], ['fits', 'unclear'])
  assert.equal(free.balance('600', {payments: {[unsure]: 'yes'}}).check('600').verdict, 'fits')
})

test('CL11. one payment for one hold; a repeat finds it, a further one is marked', () => {
  const w = new World('1000'), hold = w.hold('300', {minutes: 1})
  w.later(5 * MIN)
  const first = w.pay('300', {hold_id: hold})
  assert.deepEqual([first.payment.conflict, first.hold], ['late', {id: hold, state: 'settled'}])
  assert.deepEqual(w.pay('300', {hold_id: hold, seen: 999}), {already: first.id}, 'also when the balance has changed')
  assert.equal(w.available, '700')
  const further = w.pay('300', {hold_id: hold, separate: true})
  assert.deepEqual([further.payment.hold_id, further.payment.conflict, w.available], [null, 'separate_payment', '400'])
  // A released hold keeps its state, and a small late payment does not bring an expired one back.
  const again = new World('1000'), released = again.hold('900')
  again.patch('holds', {id: released, ...claims.releaseHold(again.book, released, {run_id: 'run'}).change})
  assert.deepEqual([again.pay('100', {hold_id: released}).hold, again.available], [null, '900'])
  const small = new World('1000'), expired = small.hold('900', {minutes: 1})
  small.later(2 * MIN).tick()
  small.add('800')
  small.pay('1', {hold_id: expired})
  assert.equal(small.available, '199')
})

test('CL12. a payment on a converted hold belongs to the commitment made from it', () => {
  const w = new World('1000'), hold = w.hold('300'), {hold: change, commitment} = claims.commitHold(w.book, hold, null)
  w.patch('holds', change)
  w.book.commitments.push({id: 'made', ...commitment})
  assert.equal(w.available, '700')
  const part = w.pay('100', {hold_id: hold})
  assert.deepEqual([part.payment.commitment_id, part.payment.hold_id, part.hold, w.commitment.made], ['made', null, null, '200 open'])
  assert.equal(w.pay('200', {hold_id: hold}).commitment.status, 'settled')
  assert.deepEqual([w.available, w.book.holds[0].state], ['700', 'converted'])
  refused(() => claims.commitHold(w.book, hold, null), 'hold_converted')
  refused(() => w.pay('1', {hold_id: hold, commitment_id: w.add('5')}), 'other_commitment')
})

test('CL13. settling, undoing, cancelling and opening again', () => {
  const w = new World('1000'), bill = w.add('300')
  const one = w.pay('100', {commitment_id: bill}), two = w.pay('250', {commitment_id: bill})
  assert.deepEqual([one.commitment.kind, two.commitment.kind, h(two.payment.covered), w.commitment[bill]], ['partial_payment', 'settle', '200', '0 settled'])
  refused(() => w.close(bill, 'open'), 'undo_a_payment')
  assert.deepEqual([w.undo(one.id).commitment.kind, w.commitment[bill], w.available], ['reopen', '50 open', '700'], '250 was paid for it, so 50 is left')
  refused(() => w.undo(one.id), 'already_voided')
  assert.equal(w.undo(two.id).balance_needed, false)
  assert.deepEqual([w.commitment[bill], w.available], ['300 open', '700'])
  // Cancelled stays cancelled when a payment is undone, and gets its amount back.
  const part = w.pay('100', {commitment_id: bill, in_balance: 'yes'})
  assert.equal(w.close(bill, 'cancelled'), 'cancel')
  assert.deepEqual([w.undo(part.id).balance_needed, w.commitment[bill]], [true, '300 cancelled'])
  assert.equal(w.close(bill, 'open'), 'reopen')
  refused(() => w.close(bill, 'settled'), 'record_the_payment')
  refused(() => w.close(bill, 'open'), 'invalid_transition')
  const hold = w.hold('10', {commitment_id: bill})
  refused(() => w.close(bill, 'cancelled'), 'commitment_held', [hold])
  // Settled without a payment, as older hosted records are: the amount is kept, does not count, and can be opened again.
  const old = w.add('50', {status: 'settled'}), before = w.available
  const late = w.pay('50', {commitment_id: old})
  assert.equal(late.payment.covered, '0')
  assert.equal(w.undo(late.id).commitment, null, 'nothing was taken off, so nothing opens')
  assert.equal(w.available, before)
  assert.equal(w.close(old, 'open'), 'reopen')
})

test('CL14. holds larger than their commitment count beyond it, and a closed commitment holds nothing', () => {
  const w = new World('1000'), bill = w.add('300')
  assert.ok(w.hold('500', {commitment_id: bill}))
  assert.deepEqual([w.available, h(w.p.committed), h(w.p.held)], ['500', '300', '200'])
  w.pay('200', {commitment_id: bill})
  assert.deepEqual([w.available, h(w.p.committed), h(w.p.held)], ['300', '100', '400'])
  w.pay('100', {commitment_id: bill})
  assert.deepEqual([w.available, h(w.p.held)], ['200', '500'])
  const several = new World('1000'), shared = several.add('300')
  several.hold('200', {commitment_id: shared}); several.hold('200', {commitment_id: shared, separate: true})
  assert.equal(several.available, '600')
})

test('CL15. budgets: counted once, shown for every write, and moved with the due date', () => {
  const w = new World('100'), total = w.budget('5000')
  w.add('9000', {budget: total})
  const use = claims.budgetUse(w.book, total, 'all', '0', NOW)
  assert.deepEqual([use.verdict, h(use.left), h(use.shortfall), use.month], ['does_not_fit', '-4000', '4000', null])
  const m = new World('100000'), monthly = m.budget('1000', 'month'), bill = m.add('300', {due: '2026-12-31T23:59:59Z', budget: monthly})
  assert.deepEqual([m.used(monthly, '2026-12'), m.used(monthly, '2027-01')], ['300', '0'])
  const {kind, ...moved} = claims.amendCommitment(m.book, bill, {due_at: '2027-01-05T23:59:59Z'}).commitment
  m.patch('commitments', moved)
  assert.deepEqual([kind, m.used(monthly, '2026-12'), m.used(monthly, '2027-01')], ['amend', '0', '300'])
  // What a hold has beyond its commitment moves with the commitment.
  const h9 = new World('1000'), hm = h9.budget('1000', 'month'), dated = h9.add('300', {due: '2026-12-31T23:59:59Z', budget: hm})
  h9.hold('300', {commitment_id: dated})
  const {kind: __, ...change} = claims.amendCommitment(h9.book, dated, {outstanding: a18('200'), due_at: '2027-01-05T23:59:59Z'}).commitment
  h9.patch('commitments', change)
  assert.deepEqual([h9.used(hm, '2026-12'), h9.used(hm, '2027-01')], ['0', '300'])
  // Without a date it counts in every month, and a planned one is compared with the fullest month.
  const {kind: _, ...undated} = claims.amendCommitment(m.book, bill, {due_at: null}).commitment
  m.patch('commitments', undated)
  assert.deepEqual([undated.budget_period, m.used(monthly, '2026-12'), m.used(monthly, '2031-07')], ['undated', '300', '300'])
  m.add('600', {due: '2027-03-01T23:59:59Z', budget: monthly})
  const planned = m.check('200', {budget_id: monthly, due_at: null})
  assert.deepEqual([planned.verdict, planned.budget.month, h(planned.budget.used)], ['does_not_fit', '2027-03', '900'])
  assert.equal(m.check('200', {budget_id: monthly}).verdict, 'fits', 'in the present month')
  // A payment has a month even when its commitment has none.
  const paid = m.pay('300', {commitment_id: bill, paid_at: '2026-11-30T23:59:59Z'})
  assert.deepEqual([paid.payment.budget_period, m.used(monthly, '2026-11'), m.used(monthly, '2026-12')], ['2026-11', '300', '0'])
  assert.equal(m.pay('10', {budget_id: monthly}).payment.budget_period, '2026-12')
})

test('CL15b. the periods of a budget: all months in which something counts, and always the present one', () => {
  const w = new World('10000'), once = w.budget('50'), monthly = w.budget('1000', 'month')
  assert.deepEqual([claims.budgetPeriods(w.book, once, NOW), claims.budgetPeriods(w.book, monthly, NOW)], [['all'], [NOW.slice(0, 7)]])
  w.add('10', {due: '2027-03-01T23:59:59Z', budget: monthly}); w.add('10', {budget: monthly}); w.pay('5', {budget_id: monthly, paid_at: '2026-10-31T12:00:00Z'})
  assert.deepEqual(claims.budgetPeriods(w.book, monthly, NOW), ['2026-10', NOW.slice(0, 7), '2027-03'], 'one without a date adds no month of its own')
  refused(() => claims.budgetPeriods(w.book, 'none', NOW), 'not_found')
})

test('CL15c. a started payment is in doubt from the next balance on, until it is recorded or released', () => {
  const w = new World('1000'), hold = w.hold('100'), ids = () => claims.startedInDoubt(w.book, 'acc').map(x => x.id)
  w.start(hold)
  assert.deepEqual(ids(), [])
  w.balance('900')
  assert.deepEqual(ids(), [hold])
  w.patch('holds', {id: hold, ...claims.releaseHold(w.book, hold, {run_id: 'run', not_paid: true}).change})
  assert.deepEqual(ids(), [])
})

test('CL16. budgets: holds, part payments and accounts are never counted twice', () => {
  const w = new World('10000'), b = w.budget('1000'), bill = w.add('300', {budget: b})
  w.hold('400', {commitment_id: bill}); w.hold('50', {budget_id: b})
  assert.equal(w.used(b), '450')
  w.pay('100', {commitment_id: bill})
  assert.equal(w.used(b), '550', '200 open, 100 paid, 200 held beyond the commitment, 50 held')
  const d = w.check('600', {commitment_id: w.add('100', {budget: b})})
  assert.deepEqual([d.verdict, h(d.budget.used), h(d.budget.after)], ['does_not_fit', '650', '-150'], 'only what exceeds the commitment is new')
  w.book.accounts.push({id: 'other', unit: 'USD'}, {id: 'euro', unit: 'EUR'})
  w.add('100', {budget: b, account_id: 'other'})
  assert.equal(w.used(b), '750')
  assert.equal(w.available, '9350', 'another account is never added to this one')
  const own = w.budget('10', 'once', 'other')
  refused(() => w.check('1', {budget_id: own}), 'other_account')
  refused(() => w.check('1', {budget_id: b, account_id: 'euro'}), 'mixed_units')
  refused(() => w.check('1', {budget_id: b, commitment_id: bill}), 'budget_from_commitment')
  w.patch('budgets', {id: b, status: 'closed'})
  refused(() => w.check('1', {budget_id: b}), 'budget_closed')
  // A further payment for a hold stays in the budget of that hold.
  const f = new World('1000'), fb = f.budget('1000'), hold = f.hold('100', {budget_id: fb})
  f.pay('100', {hold_id: hold}); f.pay('100', {hold_id: hold, separate: true})
  assert.equal(f.used(fb), '200')
})

test('CL17. a budget alone decides only while no balance is known', () => {
  const w = new World(null, null), b = w.budget('1000')
  assert.deepEqual([w.check('1000', {budget_id: b, budget_only: true}).verdict, w.check('1001', {budget_id: b, budget_only: true}).verdict], ['fits', 'does_not_fit'])
  assert.deepEqual([w.check('1', {budget_id: b}).verdict, w.check('1001', {budget_id: b}).verdict], ['unknown', 'does_not_fit'])
  refused(() => w.check('1', {budget_only: true}), 'budget_required')
  w.balance('100')
  refused(() => w.check('1000', {budget_id: b, budget_only: true}), 'balance_is_known')
})

test('CL18. the time of a hold follows the uptime, not the clock', () => {
  const w = new World('1000'), hold = w.hold('900')
  const state = () => claims.holdsNow(w.book.holds, w.seen, w.up).holds[0].state
  w.later(14 * MIN, 365 * 1440 * MIN)
  assert.equal(state(), 'active', 'a clock one year ahead frees nothing')
  w.later(0, -730 * 1440 * MIN)
  assert.equal(state(), 'active')
  w.later(MIN, 0)
  assert.equal(state(), 'expired')
  assert.equal(w.check('900').verdict, 'does_not_fit', 'until the expiry is stored, the rows count as they are')
  w.tick()
  assert.equal(w.check('1000').verdict, 'fits')
  w.up = {boot_id: 'two', up_ms: 1}
  w.tick()
  assert.equal(w.book.holds[0].state, 'expired', 'a restart does not bring it back')
  refused(() => w.start(hold), 'hold_expired')
})

test('CL19. after a restart a hold goes on with what it had left when last seen', () => {
  for (const identity of [true, false]) {
    const w = new World('1000')
    w.up = {boot_id: identity ? 'one' : null, up_ms: 50 * MIN}; w.seen = {...w.up}
    w.hold('900')
    w.later(10 * MIN).tick()
    w.up = {boot_id: identity ? 'two' : null, up_ms: 2 * MIN}
    w.tick()
    assert.deepEqual([w.book.holds[0].left_ms, claims.timeLeft(w.book.holds[0], w.up)], [5 * MIN, 5 * MIN])
    w.later(4 * MIN).tick()
    assert.equal(w.book.holds[0].state, 'active')
    w.later(MIN).tick()
    assert.equal(w.book.holds[0].state, 'expired')
  }
  // Two systems with different uptimes on one file: each change looks like a restart, and the hold only lasts longer.
  const two = new World('1000')
  two.hold('900')
  for (const up of [{boot_id: 'guest', up_ms: 9e9}, {boot_id: 'one', up_ms: 1_000_000}, {boot_id: 'guest', up_ms: 9e9 + 1}]) { two.up = up; two.tick(); assert.equal(two.book.holds[0].state, 'active') }
  assert.ok(two.book.holds[0].left_ms <= two.book.holds[0].ttl_ms)
  // A row from another run than the last one seen tells nothing about the time since.
  const odd = new World('1000')
  odd.hold('900'); odd.book.holds[0].boot_id = 'elsewhere'
  odd.later(60 * MIN)
  assert.equal(claims.holdsNow(odd.book.holds, odd.seen, odd.up).changed[0].left_ms, 15 * MIN)
})

test('CL20. starting, extending and releasing a hold', () => {
  const w = new World('1000'), hold = w.hold('400')
  assert.equal(claims.extendHold(w.book, hold, 30 * MIN, w.up).left_ms, 30 * MIN)
  assert.deepEqual(claims.extendHold(w.book, hold, MIN, w.up), {ttl_ms: 15 * MIN, left_ms: 15 * MIN, ...w.up}, 'asking for less never shortens it')
  for (const ttl of [0, -1, 1.5, claims.MAX_HOLD_MS + 1]) refused(() => claims.extendHold(w.book, hold, ttl, w.up), 'invalid_hold_time')
  assert.equal(w.start(hold, 'first').repeat, false)
  assert.equal(w.start(hold, 'first').repeat, true)
  refused(() => w.start(hold, 'second'), 'already_started', [hold])
  w.later(48 * 60 * MIN).tick()
  assert.equal(w.book.holds[0].state, 'paying', 'a started payment never ends by itself')
  refused(() => claims.extendHold(w.book, hold, MIN, w.up), 'hold_paying')
  refused(() => claims.releaseHold(w.book, hold, {run_id: 'another', not_paid: true}), 'hold_of_another_run')
  refused(() => claims.releaseHold(w.book, hold, {run_id: 'run'}), 'confirm_not_paid')
  w.patch('holds', {id: hold, ...claims.releaseHold(w.book, hold, {run_id: 'another', other_run: true, not_paid: true}).change})
  assert.equal(claims.releaseHold(w.book, hold, {run_id: 'another'}).repeat, true)
  assert.equal(w.hold('1001'), null)
  const paid = w.hold('5'); w.pay('5', {hold_id: paid})
  refused(() => claims.releaseHold(w.book, paid, {run_id: 'run'}), 'hold_settled')
})

test('CL20b. one bill is held once: a second hold for what others hold already is asked about, however much money there is', () => {
  const w = new World('100000'), bill = w.add('1000'), one = w.hold('600', {commitment_id: bill})
  refused(() => w.hold('600', {commitment_id: bill}), 'commitment_on_hold', [one])
  refused(() => w.hold('400.000000000000000001', {commitment_id: bill}), 'commitment_on_hold', [one])
  const two = w.hold('400', {commitment_id: bill})
  assert.ok(two, 'two parts of one bill are no question')
  refused(() => w.hold('0.000000000000000001', {commitment_id: bill}), 'commitment_on_hold', [one, two])
  assert.ok(w.hold('1000', {commitment_id: bill, separate: true}))
  // A larger payment than the bill is new spending, not a second one. An ended hold is no obstacle.
  const other = w.add('10'), large = w.hold('15', {commitment_id: other})
  assert.ok(large)
  w.patch('holds', {id: large, ...claims.releaseHold(w.book, large, {run_id: 'run'}).change})
  assert.ok(w.hold('10', {commitment_id: other}))
})

test('CL20c. nothing is paid for a bill that is closed, or that a started payment covers already', () => {
  const pair = () => { const w = new World('100000'), bill = w.add('1000'); return {w, bill, a: w.hold('1000', {commitment_id: bill}), b: w.hold('1000', {commitment_id: bill, separate: true})} }
  const {w, bill, a, b} = pair()
  w.start(a, 'a')
  for (const anyway of [false, true]) refused(() => w.start(b, 'b', {anyway}), 'other_payment_started', [a])
  assert.equal(w.start(a, 'a').repeat, true, 'the first may repeat')
  const {id} = w.pay('1000', {hold_id: a})
  for (const anyway of [false, true]) refused(() => w.start(b, 'b', {anyway}), 'commitment_paid', [b, bill, id])
  w.undo(id)
  assert.equal(w.start(b, 'b').repeat, false, 'the payment was undone, so the bill is open again')
  // Also for a payment that is already under way, and for a cancelled bill, which a program that knows no holds may leave behind.
  const x = pair()
  x.w.start(x.a, 'a'); x.w.pay('1000', {commitment_id: x.bill})
  refused(() => x.w.start(x.a, 'a'), 'commitment_paid')
  x.w.patch('commitments', {id: x.bill, status: 'cancelled'})
  refused(() => x.w.start(x.b, 'b'), 'commitment_cancelled', [x.b, x.bill, x.w.book.payments[0].id])
  // Two parts of one bill may be under way at the same time.
  const y = new World('5000'), rent = y.add('1000'), half = [y.hold('500', {commitment_id: rent}), y.hold('500', {commitment_id: rent})]
  for (const [i, part] of half.entries()) assert.equal(y.start(part, 'key ' + i).again.fits, true)
})

test('CL20d. starting asks again: the money, the budget and what is owed may have changed since', () => {
  const asks = (w, id, look) => { refused(() => w.start(id), 'confirm_start', [id]); const r = w.start(id, 'k', {anyway: true}); assert.equal(r.again.fits, false); look?.(r.again); return r }
  const poor = new World('1000'), p = poor.hold('900'); poor.balance('100')
  asks(poor, p, ({decision}) => assert.deepEqual([decision.verdict, h(decision.account.shortfall)], ['does_not_fit', '800']))
  // Exactly enough is enough.
  const just = new World('1000'), j = just.hold('900'); just.balance('900'); assert.equal(just.start(j).again.fits, true)
  const less = new World('5000'), bill = less.add('1200'), l = less.hold('1200', {commitment_id: bill}); less.patch('commitments', {id: bill, outstanding: a18('200')})
  // More than is owed is never started, whoever wants it. With the right amount it is.
  for (const anyway of [false, true]) refused(() => less.start(l, 'k', {anyway}), 'less_is_owed', [l])
  assert.equal(h(claims.checkAgain(less.book, l, less.now).owed), '200')
  less.patch('holds', {id: l, ...claims.releaseHold(less.book, l, {run_id: 'run'}).change})
  assert.equal(less.start(less.hold('200', {commitment_id: bill})).again.fits, true)
  // The budget of a bill counts too, although paying the bill adds nothing to it. Exactly used up is not exceeded.
  const tight = new World('5000'), trip = tight.budget('600'), hotel = tight.add('500', {budget: trip}), g = tight.hold('500', {commitment_id: hotel})
  tight.patch('budgets', {id: trip, limit_amount: a18('500')}); assert.equal(claims.checkAgain(tight.book, g, tight.now).fits, true)
  tight.patch('budgets', {id: trip, limit_amount: a18('499')})
  asks(tight, g, ({over, decision}) => assert.deepEqual([over, decision.verdict, h(decision.budget.shortfall)], [true, 'fits', '1']))
  // The budget of a hold: its limit, its own month although a new one has begun, and also when the budget was closed since.
  const full = new World('5000'), b = full.budget('500', 'month'), f = full.hold('500', {budget_id: b, minutes: 1440})
  full.later(1000, 10 * 1440 * MIN); full.patch('budgets', {id: b, status: 'closed'})
  assert.equal(full.start(f).again.decision.budget.period, '2026-12')
  const cut = new World('5000'), c = cut.budget('500'), k = cut.hold('500', {budget_id: c}); cut.patch('budgets', {id: c, limit_amount: a18('499')})
  asks(cut, k, ({decision}) => assert.equal(h(decision.budget.shortfall), '1'))
  // Without a balance a hold on a budget stays compared with the budget alone. A missing reserve or balance is never taken for zero.
  const alone = new World(null, null), d = alone.budget('50'), m = alone.hold('50', {budget_id: d, budget_only: true})
  assert.equal(alone.start(m).again.fits, true)
  const bare = new World('1000'), n = bare.hold('10'); bare.reserve(null)
  asks(bare, n, ({decision}) => assert.deepEqual([decision.verdict, decision.missing], ['unknown', ['reserve']]))
  // Paying a saved bill needs the cash for it. Other bills do not stop it, as in a check.
  const many = new World('1000'), first = many.add('600'), q = many.hold('600', {commitment_id: first}); many.add('900')
  assert.deepEqual([many.start(q).again.fits, many.start(q).again.decision.covers_all], [true, false])
  // In doubt whether another payment is in the balance already: ask.
  const vague = new World('1000'), s = vague.hold('300'), t = vague.hold('300'); vague.start(s, 'other'); vague.balance('400')
  asks(vague, t, ({decision}) => assert.equal(decision.verdict, 'unclear'))
})

test('CL21. commitments without a date are a group of their own and always count', () => {
  const w = new World('1000')
  const [late, soon, far, none] = [w.add('1', {due: '2026-12-23T11:59:59Z'}), w.add('2', {due: '2026-12-30T12:00:00Z'}), w.add('4', {due: '2026-12-30T12:00:01Z'}), w.add('8')]
  w.close(w.add('16'), 'cancelled')
  const s = claims.schedule(w.book, 'acc', NOW, 7)
  assert.deepEqual([s.overdue, s.due_within, s.due_later, s.undated, s.committed].map(h), ['1', '2', '4', '8', '15'])
  assert.deepEqual(s.groups, {[late]: 'overdue', [soon]: 'due_within', [far]: 'due_later', [none]: 'undated'})
  assert.equal(w.available, '985')
})

test('CL22. 18 decimals and the largest amounts stay exact; what cannot be stored is refused', () => {
  const w = new World('0.000000000000000003')
  w.add('0.000000000000000001')
  assert.deepEqual([w.available, w.check('0.000000000000000002').verdict, w.check('0.000000000000000003').verdict], ['0.000000000000000002', 'fits', 'does_not_fit'])
  const most = '9'.repeat(18) + '.' + '9'.repeat(18), big = new World(most), b = big.budget(most, 'month')
  const bills = [1, 2, 3].map(() => big.add(most, {budget: b}))
  assert.equal(big.available, `-1${'9'.repeat(18)}.${'9'.repeat(17)}8`, 'three times the largest amount taken off it once')
  assert.equal(big.check('1', {budget_id: b, due_at: null}).verdict, 'does_not_fit', 'sums longer than one amount may be')
  const paid = big.pay(most, {commitment_id: bills[0]}).id
  big.patch('commitments', {id: bills[0], status: 'open', outstanding: '1'})
  assert.throws(() => big.undo(paid), {code: 'amount_out_of_range'})
  assert.throws(() => big.check('1', {amount: '01'}), {code: 'invalid_amount'})
})

test('CL23. smaller cases: who is in conflict with whom, closed budgets, and rows of other accounts', () => {
  const w = new World('1000'), b = w.budget('100'), bill = w.add('300', {budget: b})
  // The budget is exceeded already. That is shown, but does not forbid paying what was promised.
  const d = w.check('300', {commitment_id: bill})
  assert.deepEqual([d.verdict, d.budget.verdict, w.check('301', {commitment_id: bill}).verdict], ['fits', 'does_not_fit', 'does_not_fit'])
  const own = w.hold('100', {commitment_id: bill}), more = [w.hold('100', {commitment_id: bill}), w.hold('100', {commitment_id: bill})]
  const {kind, ...lower} = claims.amendCommitment(w.book, bill, {outstanding: a18('250')}).commitment
  w.patch('commitments', lower)
  assert.deepEqual([w.available, h(w.p.held), w.used(b)], ['700', '50', '300'], 'three holds, 50 beyond the lowered commitment')
  assert.equal(h(w.check('1', {commitment_id: bill}).commitment.free), '0')
  for (const id of more) w.patch('holds', {id, state: 'released'})
  assert.equal(h(w.check('1', {commitment_id: bill}).commitment.free), '150')
  refused(() => claims.commitHold(w.book, own, null), 'already_a_commitment')
  assert.deepEqual(w.pay('300', {hold_id: own}).conflicts, [], 'a hold is not in conflict with its own payment')
  assert.deepEqual(w.pay('100', {hold_id: more[0]}).payment.conflict, 'already_settled')
  // A payment that is not in the balance is cash that is gone, also for a recorded commitment.
  const cash = new World('1000'), rent = cash.add('600')
  cash.pay('500')
  assert.equal(cash.check('600', {commitment_id: rent}).verdict, 'does_not_fit')
  const free = new World('1000'), hold = free.hold('100')
  free.patch('holds', {id: hold, state: 'released'})
  assert.equal(free.pay('100', {hold_id: hold}).payment.conflict, 'late')
  // Whether everything else is covered is not known while a payment is in doubt.
  const vague = new World('1000'), small = vague.add('100')
  vague.add('700'); vague.pay('300', {in_balance: 'unknown'})
  assert.deepEqual([vague.check('100', {commitment_id: small}).verdict, vague.check('100', {commitment_id: small}).covers_all], ['fits', null])
  // A closed commitment holds nothing, even if it still shows an amount.
  const old = new World('1000'), kept = old.add('300'), on = old.hold('300', {commitment_id: kept})
  old.patch('commitments', {id: kept, status: 'settled'})
  assert.deepEqual([old.available, h(old.p.held), on], ['700', '300', on])
  // A closed budget takes nothing new; what is in it may still change.
  const c = new World('1000'), closed = c.budget('500', 'month'), inside = c.add('10', {budget: closed, due: '2026-12-31T23:59:59Z'}), outside = c.add('10')
  c.patch('budgets', {id: closed, status: 'closed'})
  assert.equal(claims.amendCommitment(c.book, inside, {due_at: '2027-02-01T23:59:59Z'}).commitment.budget_period, '2027-02')
  refused(() => claims.amendCommitment(c.book, outside, {budget_id: closed}), 'budget_closed')
  refused(() => claims.commitmentBudget(c.book, 'acc', closed, null), 'budget_closed')
  refused(() => c.pay('10', {commitment_id: outside, budget_id: closed}), 'budget_from_commitment')
  refused(() => claims.amendCommitment(c.book, inside, {outstanding: '0'}), 'zero_amount')
  c.book.accounts.push({id: 'other', unit: 'USD'})
  const foreign = c.hold('5')
  for (const work of [() => c.check('1', {account_id: 'other', commitment_id: inside}), () => c.pay('1', {account_id: 'other', seen: null, commitment_id: inside}), () => c.pay('1', {account_id: 'other', seen: null, hold_id: foreign})]) refused(work, 'other_account')
  refused(() => claims.amendCommitment(c.book, (c.close(inside, 'cancelled'), inside), {due_at: null}), 'commitment_closed')
})

test('CL40. a wrong payment is undone: the other payments of the commitment count for it, and only the rest is owed again', () => {
  const part = (w, id) => { const p = w.book.payments.find(p => p.id === id); return [h(p.covered), p.conflict] }, set = () => { const w = new World('5000'); return [w, w.add('1000')] }
  // 900 by mistake, then the right 400. Undoing the 900 leaves 600 open, not 900.
  const [w, bill] = set(), wrong = w.pay('900', {commitment_id: bill}).id, right = w.pay('400', {commitment_id: bill}).id
  assert.deepEqual([w.commitment[bill], part(w, right), w.available], ['0 settled', ['100', null], '3700'])
  const r = w.undo(wrong)
  assert.deepEqual([w.commitment[bill], part(w, right), w.available, r.commitment.kind, r.payments.map(p => p.id)], ['600 open', ['400', null], '4000', 'reopen', [right]])
  assert.deepEqual(claims.notCounted(w.book, bill), [])
  w.pay('600', {commitment_id: bill})
  assert.deepEqual([w.commitment[bill], w.available], ['0 settled', '4000'])
  // The whole bill twice: undoing one leaves it paid by the other, which is no longer marked as one too many.
  const [x, one] = set(), first = x.pay('1000', {commitment_id: one}).id, second = x.pay('1000', {commitment_id: one}).id
  assert.deepEqual(part(x, second), ['0', 'already_settled'])
  assert.deepEqual([x.undo(first).commitment, x.commitment[one], part(x, second), x.available], [null, '0 settled', ['1000', null], '4000'])
  assert.equal(x.undo(second).commitment.kind, 'reopen')
  assert.deepEqual([x.commitment[one], x.available], ['1000 open', '4000'])
  // Several: the oldest first, each at most with its own amount. More than the bill stays more.
  const [y, two] = set(), a = y.pay('1000', {commitment_id: two}).id, b = y.pay('300', {commitment_id: two}).id, c = y.pay('900', {commitment_id: two}).id, d = y.pay('5', {commitment_id: two}).id
  assert.deepEqual(y.undo(a).payments.map(p => p.id), [b, c])
  assert.deepEqual([y.commitment[two], part(y, b), part(y, c), part(y, d)], ['0 settled', ['300', null], ['700', null], ['0', 'already_settled']])
  y.undo(b)
  assert.deepEqual([y.commitment[two], part(y, c), part(y, d)], ['95 open', ['900', null], ['5', null]])
  // Paid while it was cancelled: that counts when it opens again, and not before.
  const [z, off] = set(), early = z.pay('100', {commitment_id: off}).id
  z.close(off, 'cancelled'); const meanwhile = z.pay('250', {commitment_id: off}).id
  z.undo(early)
  assert.deepEqual([z.commitment[off], part(z, meanwhile)], ['1000 cancelled', ['0', 'already_settled']])
  assert.equal(z.close(off, 'open'), 'reopen')
  assert.deepEqual([z.commitment[off], part(z, meanwhile), z.available], ['750 open', ['250', null], '4000'])
  z.close(off, 'cancelled'); z.pay('800', {commitment_id: off})
  assert.equal(z.close(off, 'open'), 'settle')
  assert.deepEqual([z.commitment[off], z.available], ['0 settled', '3950'])
  // Another amount changes the bill, not what was paid for it.
  const [q, more] = set(), p1 = q.pay('900', {commitment_id: more}).id
  q.patch('commitments', {id: more, outstanding: a18('400')}); q.pay('700', {commitment_id: more}); q.undo(p1)
  assert.deepEqual([q.commitment[more], q.available], ['600 open', '3700'])
})

// ---- Records that an older version changed: it left payments out when something was owed again.
// What the older version did, on the same rows.
const older = {
  undo(w, id) {
    const p = w.book.payments.find(q => q.id === id), c = w.book.commitments.find(q => q.id === p.commitment_id), back = String(BigInt(c.outstanding) + BigInt(p.covered))
    w.tick(); w.patch('payments', {id, status: 'voided'}); w.patch('commitments', {id: c.id, outstanding: back, status: c.status === 'settled' && back !== '0' ? 'open' : c.status})
  },
  close(w, id, to) { w.tick(); w.patch('commitments', {id, status: to}) },
  set(w, id, amount) { w.tick(); w.patch('commitments', {id, outstanding: a18(amount)}) }
}
const amount = (w, id, value) => { w.tick(); const {commitment: {kind, ...change}, payments} = claims.amendCommitment(w.book, id, {outstanding: a18(value)}); w.patch('commitments', change); for (const p of payments) w.patch('payments', p); return payments }

test('CL41. payments that an older version left out are never counted silently: the higher amount stays, and the user is asked', () => {
  // 1000, 900 by mistake, then 400, and the older version undid the 900: 900 owed, although only 600 are.
  const old = () => { const w = new World(); w.balance('5000'); const bill = w.add('1000'), wrong = w.pay('900', {commitment_id: bill}).id, right = w.pay('400', {commitment_id: bill}).id; older.undo(w, wrong); assert.equal(w.commitment[bill], '900 open'); return {w, bill, right} }
  const again = (x, value) => x.w.undo(x.w.pay(value, {commitment_id: x.bill}).id)
  const a = old(); assert.deepEqual([again(a, '100').check_outstanding, a.w.commitment[a.bill]], [[a.right], '900 open'])
  // The amount entered now settles it: every payment counts in full, and undoing one gives all of it back.
  const b = old(); assert.deepEqual(amount(b.w, b.bill, '600'), [{id: b.right, covered: a18('400'), conflict: null}])
  assert.deepEqual([again(b, '100').check_outstanding, b.w.commitment[b.bill], b.w.undo(b.right).check_outstanding, b.w.commitment[b.bill]], [[], '600 open', [], '1000 open'])
  // Corrected with the older version: nobody can see that, so nothing is counted, also after it was paid or cancelled in between.
  const c = old(); older.set(c.w, c.bill, '600'); assert.deepEqual([again(c, '600').check_outstanding, c.w.commitment[c.bill]], [[c.right], '600 open'])
  const d = old(); assert.deepEqual([again(d, '900').check_outstanding, d.w.commitment[d.bill]], [[d.right], '900 open'])
  for (const x of [old(), (() => { const y = old(); older.set(y.w, y.bill, '600'); return y })()]) {
    const owed = x.w.commitment[x.bill]; x.w.close(x.bill, 'cancelled')
    const r = claims.closeCommitment(x.w.book, x.bill, 'open'); assert.deepEqual([r.check_outstanding, r.payments, a18(owed.split(' ')[0])], [[x.right], [], r.commitment.outstanding])
  }
  // Undoing the payment that was left out gives all of it back. That may be too much, so it is asked as well.
  const e = old(); older.set(e.w, e.bill, '600'); assert.deepEqual([e.w.undo(e.right).check_outstanding, e.w.commitment[e.bill]], [[e.right], '1000 open'])
  // Counted with nothing, opened, corrected and cancelled again: cancelling keeps the trace.
  const f = new World(); f.balance('5000'); const bill = f.add('1000'); f.close(bill, 'cancelled'); const paid = f.pay('400', {commitment_id: bill}).id
  older.close(f, bill, 'open'); older.set(f, bill, '600'); f.close(bill, 'cancelled')
  assert.deepEqual([claims.closeCommitment(f.book, bill, 'open').check_outstanding, f.book.payments[0].covered, f.book.payments[0].conflict], [[paid], '0', null])
  // Changing only the date settles nothing.
  const g = old(); assert.deepEqual(claims.amendCommitment(g.w.book, g.bill, {due_at: null}).payments, [])
  assert.deepEqual(again(g, '100').check_outstanding, [g.right])
})

test('CL42. random histories that begin with the older version: never too low, and never changed without a question', () => {
  let seed = 41, asked = 0, exact = 0
  const below = n => { seed = (seed + 0x6D2B79F5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) % n }, some = () => String(100 * (1 + below(12)))
  for (let run = 0; run < 4000; run++) {
    const w = new World(), first = some(), id = w.add(first), before = run % 5 ? 1 + below(8) : 0, said = []
    let face = BigInt(a18(first)), sure = !before, question = false, set = false
    const row = () => w.book.commitments[0], recorded = () => w.book.payments.filter(p => p.status === 'recorded'), paid = () => recorded().reduce((n, p) => n + BigInt(p.amount), 0n), owed = () => face > paid() ? face - paid() : 0n
    for (let i = 0; i < before + 10; i++) {
      const now = i >= before, k = below(9), c = row(); let r = null
      // What the older version alone left too low, and a correction it cancelled afterwards, leave no trace.
      if (i === before && before && (BigInt(c.outstanding) < owed() || set && c.status === 'cancelled')) break
      if (k < 4) { const v = some(); w.pay(v, {commitment_id: id}); said.push('pay ' + v) }
      else if (k < 6) { const list = recorded(); if (!list.length) continue; const p = list[below(list.length)]; said.push('undo ' + p.amount); if (now) r = w.undo(p.id); else older.undo(w, p.id) }
      else if (k === 6 && c.status === 'open') { const v = some(); if (now) { amount(w, id, v); sure = true; question = false } else { older.set(w, id, v); set = true } face = BigInt(a18(v)) + paid(); said.push('set ' + v) }
      else if (k === 7 && c.status === 'open') { if (now) w.close(id, 'cancelled'); else older.close(w, id, 'cancelled'); said.push('cancel') }
      else if (k === 8 && c.status === 'cancelled') { if (now) { w.tick(); r = claims.closeCommitment(w.book, id, 'open'); w.patch('commitments', (({kind, ...x}) => x)(r.commitment)); for (const p of r.payments) w.patch('payments', p) } else older.close(w, id, 'open'); said.push('open') }
      else continue
      if (!now) continue
      const at = `${first}, ${before} steps before: ${said.join(', ')}`, y = row(), is = BigInt(y.outstanding)
      for (const p of w.book.payments) assert.ok(BigInt(p.covered) <= BigInt(p.amount), at)
      if (r?.check_outstanding.length) { assert.ok(!sure || said.at(-1) === 'open' && r.payments.length, 'asked without a reason: ' + at); question = true; asked++ }
      if (y.status === 'cancelled') continue
      assert.ok(is >= owed(), 'too low: ' + at)
      if (sure) { assert.equal(is, owed(), at); exact++ } else if (r && y.status === 'open' && is !== owed()) assert.ok(question, 'not asked: ' + at)
    }
  }
  assert.ok(asked > 300 && exact > 5000, `${asked} questions, ${exact} exact`)
})

test('CL43. opening a cancelled commitment again: a payment that counts then is always named, because it may have been left out before', () => {
  const reopen = (w, id) => { w.tick(); const r = claims.closeCommitment(w.book, id, 'open'); w.patch('commitments', (({kind, ...x}) => x)(r.commitment)); for (const p of r.payments) w.patch('payments', p); return r }
  const last = w => w.book.payments.at(-1).id
  // Paid while it was cancelled: exact, and asked.
  const w = new World(), id = w.add('1000'); w.close(id, 'cancelled'); w.pay('300', {commitment_id: id})
  assert.deepEqual([reopen(w, id).check_outstanding, w.commitment[id]], [[last(w)], '700 open'])
  // Nothing was paid meanwhile: nothing to ask.
  const v = new World(), plain = v.add('1000'); v.pay('300', {commitment_id: plain}); v.close(plain, 'cancelled')
  assert.deepEqual([reopen(v, plain).check_outstanding, v.commitment[plain]], [[], '700 open'])
  // The older version: 700 paid, 200 more, the 700 undone, corrected to 400, cancelled. The 200 may be in the 400 already, so it is asked.
  const o = new World(), bill = o.add('700'); o.pay('700', {commitment_id: bill}); const first = last(o); o.pay('200', {commitment_id: bill}); const extra = last(o)
  older.undo(o, first); older.set(o, bill, '400'); older.close(o, bill, 'cancelled')
  assert.deepEqual(reopen(o, bill).check_outstanding, [extra])
})

test('CL35. a balance read from a wallet: what it carries on, what it asks, and that it is old after 15 minutes', () => {
  const payment = (id, in_balance, more = {}) => ({id, account_id: 'acc', amount: a18('10'), paid_at: null, hold_id: null, commitment_id: null, covered: null, budget_id: null, budget_period: null, in_balance, status: 'recorded', created_at: NOW, ...more})
  const book = (source, payments) => ({accounts: [{id: 'acc', unit: 'USDG', network: 'robinhood'}], balances: [{seq: 4, account_id: 'acc', source, status: 'ok', amount: a18('100'), as_of: NOW, recorded_at: NOW}], reserves: [], budgets: [], commitments: [], holds: [], payments})
  const place = (b, more = {}) => claims.placeReading(b, {account_id: 'acc', amount: a18('90'), now: NOW, seen: 4, block_time: NOW, carried: true, other_wallet: false, ...more})
  const yes = [payment('p1', 'yes')], refusal = (work, code, ids) => assert.throws(work, e => { assert.deepEqual([e.code, e.ids], [code, ids]); return true })
  assert.deepEqual(place(book('wallet', yes)), {balance: {amount: a18('90'), as_of: NOW}, payments: []})
  refusal(() => place(book('typed', yes)), 'confirm_included', ['p1'])                        // the user said so then, no reading showed it
  refusal(() => place(book('wallet', yes), {carried: false}), 'confirm_included', ['p1'])
  refusal(() => place(book('wallet', yes), {correction: true}), 'payments_not_placed', ['p1'])
  for (const v of ['no', 'unknown']) refusal(() => place(book('wallet', [...yes, payment('p2', v)])), 'payments_not_placed', ['p2'])
  assert.deepEqual(place(book('wallet', [payment('p2', 'no')]), {payments: {p2: 'elsewhere'}}).payments, [{id: 'p2', in_balance: 'yes', paid_elsewhere: true}])
  // Paid from elsewhere: never asked again for the same wallet, asked with all others for another one.
  const card = [payment('p3', 'yes', {paid_elsewhere: true})]
  assert.deepEqual(place(book('wallet', card), {carried: false}).payments, [])
  refusal(() => place(book('wallet', card), {carried: false, other_wallet: true}), 'confirm_included', ['p3'])
  assert.deepEqual(place(book('wallet', card), {carried: false, other_wallet: true, still_included: true}).payments, [{id: 'p3', in_balance: 'yes', paid_elsewhere: false}])
  // Undone: what was read is right whatever was recorded, so no new balance is needed. A typed one is wrong now.
  assert.deepEqual([claims.undoPayment(book('wallet', yes), 'p1').balance_needed, claims.undoPayment(book('wallet', yes), 'p1').payment.in_balance, claims.undoPayment(book('typed', yes), 'p1').balance_needed, claims.undoPayment(book('typed', card), 'p3').balance_needed], [false, 'no', true, false])
  const old = ms => claims.position(book('wallet', []), 'acc', new Date(Date.parse(NOW) + ms).toISOString().slice(0, 19) + 'Z').balance.old
  assert.deepEqual([old(15 * MIN), old(15 * MIN + 1000)], [false, true])
  refusal(() => claims.placeBalance({...book('typed', yes), accounts: [{id: 'acc', unit: 'USD'}]}, {account_id: 'acc', amount: '1', now: NOW, seen: 4, as_of: null, payments: {p1: 'elsewhere'}}), 'elsewhere_needs_wallet', [])
})
