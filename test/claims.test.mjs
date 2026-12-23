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
  start(id, key = 'key-one') { this.tick(); const r = claims.startPayment(this.book, id, key); if (r.change) this.patch('holds', {id, ...r.change}); return r }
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
  undo(id) { this.tick(); const r = claims.undoPayment(this.book, id); this.patch('payments', r.payment); if (r.commitment) { const {kind, ...change} = r.commitment; this.patch('commitments', change) } return r }
  close(id, to) { const {kind, ...change} = claims.closeCommitment(this.book, id, to); this.patch('commitments', change); return kind }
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
  assert.deepEqual([w.undo(one.id).commitment.kind, w.commitment[bill], w.available], ['reopen', '100 open', '650'])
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
  several.hold('200', {commitment_id: shared}); several.hold('200', {commitment_id: shared})
  assert.equal(several.available, '600')
})

test('CL15. budgets: counted once, shown for every write, and moved with the due date', () => {
  const w = new World('100'), total = w.budget('5000')
  w.add('9000', {budget: total})
  const use = claims.budgetUse(w.book, total, 'all', '0', NOW)
  assert.deepEqual([use.verdict, h(use.left), h(use.shortfall), use.month], ['does_not_fit', '-4000', '4000', null])
  const m = new World('100000'), monthly = m.budget('1000', 'month'), bill = m.add('300', {due: '2026-12-31T23:59:59Z', budget: monthly})
  assert.deepEqual([m.used(monthly, '2026-12'), m.used(monthly, '2027-01')], ['300', '0'])
  const {kind, ...moved} = claims.amendCommitment(m.book, bill, {due_at: '2027-01-05T23:59:59Z'})
  m.patch('commitments', moved)
  assert.deepEqual([kind, m.used(monthly, '2026-12'), m.used(monthly, '2027-01')], ['amend', '0', '300'])
  // What a hold has beyond its commitment moves with the commitment.
  const h9 = new World('1000'), hm = h9.budget('1000', 'month'), dated = h9.add('300', {due: '2026-12-31T23:59:59Z', budget: hm})
  h9.hold('300', {commitment_id: dated})
  const {kind: __, ...change} = claims.amendCommitment(h9.book, dated, {outstanding: a18('200'), due_at: '2027-01-05T23:59:59Z'})
  h9.patch('commitments', change)
  assert.deepEqual([h9.used(hm, '2026-12'), h9.used(hm, '2027-01')], ['0', '300'])
  // Without a date it counts in every month, and a planned one is compared with the fullest month.
  const {kind: _, ...undated} = claims.amendCommitment(m.book, bill, {due_at: null})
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
  const {kind, ...lower} = claims.amendCommitment(w.book, bill, {outstanding: a18('250')})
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
  assert.equal(claims.amendCommitment(c.book, inside, {due_at: '2027-02-01T23:59:59Z'}).budget_period, '2027-02')
  refused(() => claims.amendCommitment(c.book, outside, {budget_id: closed}), 'budget_closed')
  refused(() => claims.commitmentBudget(c.book, 'acc', closed, null), 'budget_closed')
  refused(() => c.pay('10', {commitment_id: outside, budget_id: closed}), 'budget_from_commitment')
  refused(() => claims.amendCommitment(c.book, inside, {outstanding: '0'}), 'zero_amount')
  c.book.accounts.push({id: 'other', unit: 'USD'})
  const foreign = c.hold('5')
  for (const work of [() => c.check('1', {account_id: 'other', commitment_id: inside}), () => c.pay('1', {account_id: 'other', seen: null, commitment_id: inside}), () => c.pay('1', {account_id: 'other', seen: null, hold_id: foreign})]) refused(work, 'other_account')
  refused(() => claims.amendCommitment(c.book, (c.close(inside, 'cancelled'), inside), {due_at: null}), 'commitment_closed')
})
