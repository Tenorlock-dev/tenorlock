// The records file and the rules about what counts, together: the shared cases give the figures written beside them.
import test from 'node:test'
import assert from 'node:assert/strict'
import { formatUnits, parseHumanAmount } from '../src/core.ts'
import { decide, placeBalance, position, recordPayment, undoPayment } from '../src/claims.ts'
import { FEATURES, RECORDS_SCALE, readRecords, writeRecords } from '../src/records.ts'
import { project, withRepeats } from '../src/repeats.ts'
import { NOW, accountId, questions, valid } from './fixtures/records/cases.mjs'

const read = text => { const r = readRecords(text, {supports: FEATURES}, NOW); assert.ok(r.ok, JSON.stringify(r)); return r.records }
const human = v => v === null ? null : formatUnits(v, RECORDS_SCALE)
// The rows as the rules expect them. The file holds the newest balance and reserve only, so each account has at most one.
const book = r => ({
  accounts: r.accounts, budgets: r.budgets ?? [],
  holds: (r.holds ?? []).map(x => ({...x, boot_id: null, up_ms: 0, paying_key: x.state === 'paying' ? 'k' : null, paying_after: x.state === 'paying' ? x.newer_balance ? 0 : 1 : null, run_id: 'r'})),
  balances: r.accounts.flatMap((a, i) => a.balance ? [{seq: i + 1, account_id: a.id, source: 'typed', status: 'ok', ...a.balance}] : []),
  reserves: r.accounts.flatMap((a, i) => a.reserve ? [{seq: i + 1, account_id: a.id, amount: a.reserve.amount}] : []),
  commitments: r.commitments.map(c => ({budget_id: null, budget_period: null, from_hold: null, ...c})),
  payments: r.payments.map(p => ({hold_id: null, budget_id: null, budget_period: null, ...p}))
})
// Entries of repeats are added before the rules are asked.
const filled = (r, include) => withRepeats(book(r), r.repeats ?? [], NOW, include)
const available = (r, n = 1) => human(position(book(r), accountId(n), NOW).available)

test('RC1. every shared case gives its figures', () => {
  for (const c of valid) {
    const b = filled(read(c.text)).book
    for (const [n, want] of Object.entries(c.figures)) {
      const p = position(b, accountId(n), NOW)
      assert.equal(human(p.available), want.available, `${c.name}, account ${n}`)
      assert.deepEqual(p.missing, want.missing ?? [], `${c.name}, account ${n}`)
      assert.equal(human(p.available_at_most), want.available_if_included ?? want.available, `${c.name}, account ${n}`)
    }
  }
})

test('RC2. a payment recorded by the rules fits into the file, and undoing it after saving and opening gives the first figures again', () => {
  const start = read(valid.find(c => c.name === 'plain').text), id = accountId(1), commitment = start.commitments[0]
  for (const amount of ['200', '700', '900'].map(a => a + '0'.repeat(18))) {
    const done = recordPayment(book(start), {account_id: id, amount, now: NOW, seen: 1, in_balance: 'no', paid_at: null, commitment_id: commitment.id})
    const {hold_id, budget_id, budget_period, ...payment} = done.payment
    assert.deepEqual([hold_id, budget_id, budget_period], [null, null, null])
    const paid = writeRecords({...start, commitments: [{...commitment, outstanding: done.commitment.outstanding, status: done.commitment.status}],
      payments: [{id: 'pay_' + '0'.repeat(32), account_id: id, ...payment, status: 'recorded', revision: 1, created_at: NOW}]}, NOW)
    assert.ok(paid.ok, JSON.stringify(paid))
    assert.deepEqual(paid.contents.features, [])
    const again = read(paid.text)
    assert.equal(available(again), amount.startsWith('9') ? '-50' : '150')
    const back = undoPayment(book(again), again.payments[0].id)
    const undone = writeRecords({...again, commitments: [{...again.commitments[0], outstanding: back.commitment.outstanding, status: back.commitment.status}],
      payments: [{...again.payments[0], status: back.payment.status}]}, NOW)
    assert.ok(undone.ok)
    assert.deepEqual(read(undone.text).commitments, start.commitments)
    assert.equal(available(read(undone.text)), '150')
  }
})

test('RC3. a payment that was in the balance is undone and the file saved before the new balance is known: the next program can still ask for it', () => {
  const start = read(valid.find(c => c.name === 'paid-in-balance').text), id = accountId(1), back = undoPayment(book(start), start.payments[0].id)
  assert.equal(back.balance_needed, true)
  const between = writeRecords({...start, commitments: [{...start.commitments[0], outstanding: back.commitment.outstanding, status: back.commitment.status}],
    payments: [{...start.payments[0], status: back.payment.status}]}, NOW)
  assert.deepEqual(between.contents.balance_needed, [id])
  const opened = read(between.text)
  assert.equal(available(opened), '-550')
  // The new balance goes through the rules, and whoever saves it sets the undone payment to "no".
  const {balance} = placeBalance(book(opened), {account_id: id, amount: '1000' + '0'.repeat(18), now: NOW, seen: 1, as_of: NOW, payments: {}})
  const after = writeRecords({...opened, accounts: [{...opened.accounts[0], balance: {...balance, recorded_at: NOW}}], payments: [{...opened.payments[0], in_balance: 'no'}]}, NOW)
  assert.deepEqual([after.contents.balance_needed, available(read(after.text))], [[], '150'])
})

test('RC4. removing a balance: the file is refused as long as a recorded payment is still called part of it', () => {
  const start = read(valid.find(c => c.name === 'paid-in-balance').text), empty = in_balance => writeRecords({...start,
    accounts: [{...start.accounts[0], balance: null}], payments: [{...start.payments[0], in_balance}]}, NOW)
  for (const mark of ['yes', 'unknown']) assert.deepEqual([empty(mark).code, empty(mark).field], ['contradiction', 'payments[0].in_balance'])
  const without = empty('no')
  assert.ok(without.ok)
  assert.equal(available(read(without.text)), null)
  // The next balance has to say again whether it contains the payment.
  assert.throws(() => placeBalance(book(read(without.text)), {account_id: accountId(1), amount: '1', now: NOW, seen: null, as_of: NOW}), {code: 'payments_not_placed'})
})

test('RC5. every question about a file with repeats gives both outcomes: today, and up to the end of the period', () => {
  const atomic = v => String(parseHumanAmount(v, RECORDS_SCALE)), line = c => [c.due_at.slice(0, 10), c.label, human(c.outstanding), c.counts_from]
  for (const q of questions) {
    const id = accountId(1), {book: b, coming} = filled(read(valid.find(c => c.name === q.name).text), q.commitment_id ? [q.commitment_id] : [])
    const d = q.verdict && decide(b, {account_id: id, amount: atomic(q.amount), now: NOW, commitment_id: q.commitment_id}), left = d ? d.account.after : position(b, id, NOW).available
    assert.deepEqual([d && d.verdict, human(left)], [q.verdict, q.left_today], q.why)
    const p = project(coming, id, NOW, {left, left_at_most: d ? d.account.after_at_most : left})
    assert.deepEqual([p.from, p.until, p.outcome, human(p.left_at_end), human(p.short_by), p.first_short_on, p.upcoming.map(line), p.later.map(line)],
      ['2027-03-10', '2027-04-10', q.outcome, q.left_at_end, q.short_by, q.first_short_on, q.upcoming, q.later], q.why)
  }
})
