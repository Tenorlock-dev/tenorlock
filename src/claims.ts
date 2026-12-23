// The one place that decides what counts against a balance or a budget, and what a payment, a new balance, a hold or a
// correction changes. Every program that keeps commitments uses these rules, whatever it stores them in.
//
// Pure: rows go in, decisions come out. No storage, no clock, no network. The caller passes the time and the rows, and
// writes what is decided here in the same transaction in which it read them.
// Rows carry the column names of the workspace file. Amounts are atomic decimal text, all at one scale; dates are UTC text
// as core writes them. This file does no arithmetic with money: it chooses which rows go into core's assess().
import { DomainError, assess, parseAtomic, projectSchedule, transition, utcInstant } from './core.ts'
import type { Status, TransitionKind } from './core.ts'

export const RULES = 'c1'                       // stored with every check, so that an old result can be understood later
export const MAX_HOLD_MS = 86_400_000           // a hold ends after at most 24 hours
export const OLD_BALANCE_DAYS = 7               // after this a typed balance is called old; it still counts

export type InBalance = 'yes' | 'no' | 'unknown'
export type HoldState = 'active' | 'paying' | 'settled' | 'converted' | 'released' | 'expired'
export type Verdict = 'fits' | 'does_not_fit' | 'unclear' | 'unknown'
export type Conflict = 'separate_payment' | 'already_settled' | 'other_hold' | 'late'
export type AccountRow = {id: string, unit: string}
export type BalanceRow = {seq: number, account_id: string, source: string, status: string, amount: string | null, as_of: string | null, recorded_at: string}
export type ReserveRow = {seq: number, account_id: string, amount: string | null}   // amount null: withdrawn, which is "not set", never zero
export type BudgetRow = {id: string, unit: string, account_id: string | null, limit_amount: string, period: string, status: string}
export type CommitmentRow = {id: string, account_id: string, status: Status, outstanding: string, due_at: string | null,
  budget_id: string | null, budget_period: string | null, from_hold: string | null}
export type HoldRow = {id: string, account_id: string, amount: string, commitment_id: string | null, budget_id: string | null, budget_period: string | null,
  state: HoldState, ttl_ms: number, left_ms: number, boot_id: string | null, up_ms: number, paying_key: string | null, paying_after: number | null, run_id: string}
export type PaymentRow = {id: string, account_id: string, amount: string, paid_at: string | null, hold_id: string | null, commitment_id: string | null,
  covered: string | null, budget_id: string | null, budget_period: string | null, in_balance: InBalance, status: 'recorded' | 'voided', created_at: string}
// The rows a decision needs. Rows of other accounts may be present: they are never added to this account, but a budget
// may cover several accounts. Closed rows may be left out unless the call names them.
export type Book = {accounts: readonly AccountRow[], balances: readonly BalanceRow[], reserves: readonly ReserveRow[], budgets: readonly BudgetRow[],
  commitments: readonly CommitmentRow[], holds: readonly HoldRow[], payments: readonly PaymentRow[]}

// A refusal. `code` and `field` as in core; `ids` names the rows it is about.
export class RuleError extends DomainError {
  ids: string[]
  constructor(code: string, field: string | null = null, ids: string[] = []) { super(code, field); this.ids = ids }
}

// ---- Money, through core only.
const total = (amounts: string[]) => assess('0', '0', amounts, '0').committed
const smaller = (a: string, b: string) => assess(a, '0', [], b).fits ? b : a
const rest = (amount: string, parts: string[]) => { const r = assess(amount, '0', parts, '0'); return r.fits ? r.available : '0' }
const above = (amount: string, field = 'amount') => { if (parseAtomic(amount, 'amount', field) === 0n) throw new RuleError('zero_amount', field); return amount }
// Two sums compared as text, because a sum may be longer than a single amount is allowed to be.
const larger = (a: string, b: string) => a.length === b.length ? a > b : a.length > b.length

function find<T extends {id: string}>(rows: readonly T[], id: string, field: string): T {
  const row = rows.find(r => r.id === id)
  if (!row) throw new RuleError('not_found', field, [id])
  return row
}
const live = (h: HoldRow) => h.state === 'active' || h.state === 'paying'
// A payment that was started before the newest balance arrived may or may not be in it.
const doubted = (h: HoldRow, balance: {seq: number} | null) => h.state === 'paying' && balance !== null && balance.seq > (h.paying_after ?? 0)
const notFuture = (value: string | null, now: string, field: string) => {
  if (value !== null && utcInstant(value) > utcInstant(now)) throw new RuleError('future_date', field)
}

// ---- What is known about an account.
const newest = <T extends {seq: number}>(rows: T[]): T | null => rows.reduce<T | null>((a, b) => a === null || b.seq > a.seq ? b : a, null)
// The newest balance is the one with the highest number, never the one with the latest date.
export function currentBalance(book: Book, account_id: string): BalanceRow | null {
  const row = newest(book.balances.filter(b => b.account_id === account_id && b.status === 'ok'))
  // A balance read from a chain ages within minutes and needs a rule of its own. Until there is one it is not used here.
  if (row && row.source !== 'typed') throw new RuleError('unsupported_source', 'balance')
  return row
}
export const currentReserve = (book: Book, account_id: string): string | null =>
  newest(book.reserves.filter(r => r.account_id === account_id))?.amount ?? null

// ---- What counts. Every claim on an account appears exactly once:
//  - an open commitment with what is still outstanding;
//  - a live hold, but only the part that is not already inside its commitment;
//  - a recorded payment that the balance does not contain yet.
// `doubtful`: nobody knows whether the balance already contains it.
export type Claim = {kind: 'commitment' | 'hold' | 'payment', id: string, amount: string, doubtful: boolean}

// The part of each live hold that lies inside its commitment, and the part beyond it. A closed commitment has no room.
function holdParts(book: Book) {
  const used = new Map<string, string[]>()
  return book.holds.filter(live).map(hold => {
    const commitment = hold.commitment_id === null ? undefined : book.commitments.find(c => c.id === hold.commitment_id)
    const before = used.get(hold.commitment_id ?? '') ?? []
    const inside = commitment?.status === 'open' ? smaller(rest(commitment.outstanding, before), hold.amount) : '0'
    if (commitment) used.set(commitment.id, [...before, inside])
    return {hold, commitment, inside, beyond: rest(hold.amount, [inside])}
  })
}

export function claimsOn(book: Book, account_id: string): Claim[] {
  const balance = currentBalance(book, account_id)
  const parts = holdParts(book).filter(p => p.hold.account_id === account_id)
  const claims: Claim[] = []
  const add = (kind: Claim['kind'], id: string, amount: string, doubt: boolean) => { if (amount !== '0') claims.push({kind, id, amount, doubtful: doubt}) }
  for (const c of book.commitments) if (c.account_id === account_id && c.status === 'open') {
    const vague = parts.filter(p => p.commitment === c && doubted(p.hold, balance)).map(p => p.inside)
    add('commitment', c.id, rest(c.outstanding, vague), false)
    for (const part of vague) add('commitment', c.id, part, true)
  }
  for (const p of parts) add('hold', p.hold.id, p.beyond, doubted(p.hold, balance))
  for (const p of unplaced(book, account_id)) add('payment', p.id, p.amount, p.in_balance === 'unknown')
  return claims
}
const recorded = (book: Book, account_id: string) => book.payments.filter(p => p.account_id === account_id && p.status === 'recorded')
// Recorded payments that are not known to be in the balance.
export const unplaced = (book: Book, account_id: string) => recorded(book, account_id).filter(p => p.in_balance !== 'yes')

// The same calculation twice, with and without the doubtful claims. Only when both agree is there an answer.
type Judged = {verdict: Verdict, available: string, after: string, shortfall: string, available_at_most: string, after_at_most: string}
function judge(limit: string, reserve: string, claims: {amount: string, doubtful: boolean}[], amount: string): Judged {
  const all = assess(limit, reserve, claims.map(c => c.amount), amount)
  const sure = assess(limit, reserve, claims.filter(c => !c.doubtful).map(c => c.amount), amount)
  return {verdict: all.fits ? 'fits' : sure.fits ? 'unclear' : 'does_not_fit', available: all.available, after: all.after,
    shortfall: all.shortfall, available_at_most: sure.available, after_at_most: sure.after}
}
const ORDER: readonly Verdict[] = ['does_not_fit', 'unknown', 'unclear', 'fits']
const worst = (verdicts: Verdict[]) => ORDER.find(v => verdicts.includes(v))!

// One account at one moment. A missing balance or reserve is named in `missing`, and then nothing is calculated from it.
export function position(book: Book, account_id: string, now: string) {
  const account = find(book.accounts, account_id, 'account_id'), balance = currentBalance(book, account_id), reserve = currentReserve(book, account_id)
  const claims = claimsOn(book, account_id), missing = [...(balance ? [] : ['balance']), ...(reserve === null ? ['reserve'] : [])]
  const sum = (kind: Claim['kind']) => total(claims.filter(c => c.kind === kind).map(c => c.amount))
  const failed = newest(book.balances.filter(b => b.account_id === account_id && b.status !== 'ok' && b.seq > (balance?.seq ?? 0)))
  const j = balance && reserve !== null ? judge(balance.amount!, reserve, claims, '0') : null
  return {
    rules: RULES, account_id, unit: account.unit, missing,
    balance: balance && {seq: balance.seq, amount: balance.amount!, as_of: balance.as_of, recorded_at: balance.recorded_at,
      old: utcInstant(now) - utcInstant(balance.as_of ?? balance.recorded_at) > OLD_BALANCE_DAYS * 86_400_000},
    failed_reading: failed && {seq: failed.seq, status: failed.status, recorded_at: failed.recorded_at},   // later than the balance above
    reserve, claims, committed: sum('commitment'), held: sum('hold'), paid_not_in_balance: sum('payment'),
    doubtful: total(claims.filter(c => c.doubtful).map(c => c.amount)),
    available: j?.available ?? null, available_at_most: j?.available_at_most ?? null,
    overcommitted: j && j.verdict !== 'unclear' ? j.verdict === 'does_not_fit' : null   // null: not known
  }
}
export type Position = ReturnType<typeof position>

// ---- Budgets: one total, or one amount for each UTC month.
const month = (time: string) => { utcInstant(time); return time.slice(0, 7) }
// The period a commitment counts in. Without a due date it counts in every month until a date is given.
export function budgetPeriod(budget: Pick<BudgetRow, 'period'>, due_at: string | null): string {
  if (budget.period === 'once') return 'all'
  if (budget.period !== 'month') throw new RuleError('unsupported_period', 'budget')
  return due_at === null ? 'undated' : month(due_at)
}
function budgetFor(book: Book, id: string, account_id: string): BudgetRow {
  const budget = find(book.budgets, id, 'budget_id')
  if (budget.unit !== find(book.accounts, account_id, 'account_id').unit) throw new RuleError('mixed_units', 'budget_id', [id])
  if (budget.account_id !== null && budget.account_id !== account_id) throw new RuleError('other_account', 'budget_id', [id])
  return budget
}
// What is used of a budget, and what an amount would change. For `undated` it is the fullest month, as the amount counts in all.
export function budgetUse(book: Book, budget_id: string, period: string, amount: string, now: string) {
  const budget = find(book.budgets, budget_id, 'budget_id'), inside = (account_id: string) => budget.account_id === null || budget.account_id === account_id
  const rows: {period: string | null, amount: string}[] = []
  for (const c of book.commitments) if (c.status === 'open' && c.budget_id === budget_id && inside(c.account_id)) rows.push({period: c.budget_period, amount: c.outstanding})
  for (const {hold, commitment, beyond} of holdParts(book)) {
    const from = commitment ?? hold                                 // a hold on a commitment belongs to that commitment's budget
    if (from.budget_id === budget_id && inside(hold.account_id)) rows.push({period: from.budget_period, amount: beyond})
  }
  for (const p of book.payments) if (p.status === 'recorded' && p.budget_id === budget_id && inside(p.account_id)) rows.push({period: p.budget_period, amount: p.amount})
  const amounts = (of: string) => rows.filter(r => r.period === of || r.period === 'undated').map(r => r.amount)
  const periods = period !== 'undated' ? [period] : [...new Set([month(now), ...rows.map(r => r.period!)])].filter(p => p !== 'undated').sort()
  const fullest = periods.reduce((a, b) => larger(total(amounts(b)), total(amounts(a))) ? b : a)
  const r = assess(budget.limit_amount, '0', amounts(fullest), amount)
  return {budget_id, period, month: budget.period === 'month' ? fullest : null, limit: budget.limit_amount, used: r.committed, left: r.available, after: r.after,
    shortfall: r.shortfall, verdict: (r.fits ? 'fits' : 'does_not_fit') as Verdict}
}
export type BudgetUse = ReturnType<typeof budgetUse>

// ---- The decision, used for a question and for a hold alike.
export type Spending = {
  account_id: string, amount: string, now: string,
  commitment_id?: string | null,     // paying this recorded commitment
  budget_id?: string | null,         // for new spending only; a commitment brings its own budget
  due_at?: string | null,            // left out: counts in the month of `now`; null: a planned commitment without a date
  budget_only?: boolean              // compare with the budget alone, allowed only while no balance is known
}
// New spending must fit beside everything that counts. Paying a recorded commitment is compared with the cash that is left
// after the reserve, all live holds and payments not in the balance: other commitments do not block it, but `covers_all`
// tells whether they are still covered. What exceeds the free part of the commitment is new spending.
export function decide(book: Book, q: Spending) {
  const amount = above(q.amount), p = position(book, q.account_id, q.now), verdicts: Verdict[] = []
  let extra = amount, budget: BudgetUse | null = null, commitment: {id: string, outstanding: string, free: string, extra: string} | null = null
  if (q.commitment_id != null) {
    if (q.budget_id != null) throw new RuleError('budget_from_commitment', 'budget_id')
    const c = find(book.commitments, q.commitment_id, 'commitment_id')
    if (c.account_id !== q.account_id) throw new RuleError('other_account', 'commitment_id', [c.id])
    if (c.status !== 'open') throw new RuleError('commitment_closed', 'commitment_id', [c.id])
    const free = rest(c.outstanding, book.holds.filter(h => live(h) && h.commitment_id === c.id).map(h => h.amount))
    extra = rest(amount, [free])
    commitment = {id: c.id, outstanding: c.outstanding, free, extra}
    if (c.budget_id !== null) budget = budgetUse(book, c.budget_id, c.budget_period!, extra, q.now)
  } else if (q.budget_id != null) {
    const b = budgetFor(book, q.budget_id, q.account_id)
    if (b.status !== 'open') throw new RuleError('budget_closed', 'budget_id', [b.id])
    budget = budgetUse(book, b.id, budgetPeriod(b, q.due_at === undefined ? q.now : q.due_at), amount, q.now)
  }
  if (budget && extra !== '0') verdicts.push(budget.verdict)
  let account: Judged | null = null, cash: Judged | null = null
  if (q.budget_only) {
    if (!budget || commitment) throw new RuleError('budget_required', 'budget_id')
    if (p.balance) throw new RuleError('balance_is_known', 'budget_only')
  } else if (p.missing.length) verdicts.push('unknown')
  else {
    account = judge(p.balance!.amount, p.reserve!, p.claims, extra)
    if (extra !== '0') verdicts.push(account.verdict)
    if (commitment) {
      const claims = [...book.holds.filter(h => live(h) && h.account_id === q.account_id).map(h => ({amount: h.amount, doubtful: doubted(h, p.balance)})),
        ...p.claims.filter(c => c.kind === 'payment')]
      cash = judge(p.balance!.amount, p.reserve!, claims, amount)
      verdicts.push(cash.verdict)
    }
  }
  return {rules: RULES, verdict: worst(verdicts), amount, missing: q.budget_only ? [] : p.missing, position: p,
    account, cash, commitment, budget,                              // `account` is what is left for new spending afterwards
    covers_all: account && account.verdict !== 'unclear' ? account.verdict === 'fits' : null}
}
export type Decision = ReturnType<typeof decide>

// ---- A new balance. It must say which recorded payments it contains, and it names the balance the caller last saw.
export type NewBalance = {
  account_id: string, amount: string, now: string,
  seen: number | null,                                 // number of the newest balance the caller saw; null: there was none
  as_of: string | null,                                // when it was true; null: not stated
  payments?: Readonly<Record<string, InBalance>>,      // is this payment in the new balance?
  still_included?: boolean,                            // the new balance still contains the payments marked as included before
  correction?: boolean                                 // the user corrects the record: every payment is placed again
}
const paidTime = (p: PaymentRow) => utcInstant(p.paid_at ?? p.created_at)   // without a date the time of recording counts
const seenNewest = (book: Book, account_id: string, seen: number | null) => {
  if (seen !== (currentBalance(book, account_id)?.seq ?? null)) throw new RuleError('stale_balance', 'seen')
}
export function placeBalance(book: Book, q: NewBalance) {
  find(book.accounts, q.account_id, 'account_id')
  parseAtomic(q.amount, 'amount', 'amount')
  seenNewest(book, q.account_id, q.seen)
  notFuture(q.as_of, q.now, 'as_of')
  const said = q.payments ?? {}, rows = recorded(book, q.account_id), has = (p: PaymentRow) => Object.hasOwn(said, p.id)
  const ids = (list: PaymentRow[]) => list.map(p => p.id)
  const strangers = Object.keys(said).filter(id => !rows.some(p => p.id === id))
  if (strangers.length) throw new RuleError('unknown_payment', 'payments', strangers)
  if (Object.values(said).some(v => v !== 'yes' && v !== 'no' && v !== 'unknown')) throw new RuleError('invalid_request', 'payments')
  const open = rows.filter(p => (q.correction || p.in_balance !== 'yes') && !has(p))
  if (open.length) throw new RuleError('payments_not_placed', 'payments', ids(open))
  const before = rows.filter(p => p.in_balance === 'yes'), taken = before.filter(p => has(p) && said[p.id] !== 'yes'), unsaid = before.filter(p => !has(p))
  if (taken.length && !q.correction) throw new RuleError('correction_required', 'payments', ids(taken))
  // Also for a correction: a balance from before a payment cannot contain it.
  const later = q.as_of === null ? [] : rows.filter(p => (has(p) ? said[p.id] : p.in_balance) === 'yes' && paidTime(p) > utcInstant(q.as_of))
  if (later.length) throw new RuleError('balance_older_than_payment', 'as_of', ids(later))
  if (q.as_of === null && unsaid.length && !q.still_included) throw new RuleError('confirm_included', 'still_included', ids(unsaid))
  // An undone payment still marked "yes" means that the old balance was wrong. The new one settles that.
  const undone = book.payments.filter(p => p.account_id === q.account_id && p.status === 'voided' && p.in_balance === 'yes')
  return {balance: {amount: q.amount, as_of: q.as_of},
    payments: [...rows.filter(p => has(p) && said[p.id] !== p.in_balance).map(p => ({id: p.id, in_balance: said[p.id]})), ...undone.map(p => ({id: p.id, in_balance: 'no' as InBalance}))]}
}
// Removing the balance of an account, so that none is known. The program takes away every balance of the account, not only
// the newest, and saves the returned payments with it. No payment is in a balance then, so the next one asks about each again.
export function removeBalance(book: Book, q: {account_id: string, seen: number | null}) {
  find(book.accounts, q.account_id, 'account_id')
  seenNewest(book, q.account_id, q.seen)
  if (q.seen === null) throw new RuleError('no_balance', 'seen')
  return {balance: null, payments: book.payments.filter(p => p.account_id === q.account_id && p.in_balance !== 'no').map(p => ({id: p.id, in_balance: 'no' as InBalance}))}
}

// ---- A payment that happened is a fact: it is recorded even if it is late, not covered, or beside somebody else's hold.
export type NewPayment = {
  account_id: string, amount: string, now: string,
  seen: number | null, in_balance?: InBalance | null,  // whether the balance `seen` contains it; needed as soon as there is one
  paid_at: string | null,                              // null: not stated
  commitment_id?: string | null, hold_id?: string | null, budget_id?: string | null,
  separate?: boolean                                   // a further payment, although the hold has one already
}
export type CommitmentChange = {id: string, outstanding: string, status: Status, kind: TransitionKind | 'partial_payment'}
export function recordPayment(book: Book, q: NewPayment) {
  find(book.accounts, q.account_id, 'account_id')
  const amount = above(q.amount)
  const named = q.hold_id == null ? null : find(book.holds, q.hold_id, 'hold_id')
  let hold = named, commitment_id = q.commitment_id ?? null
  if (hold) {
    if (hold.account_id !== q.account_id) throw new RuleError('other_account', 'hold_id', [hold.id])
    const of = hold.state === 'converted' ? book.commitments.find(c => c.from_hold === hold!.id)?.id ?? null : hold.commitment_id
    if (commitment_id !== null && commitment_id !== of) throw new RuleError('other_commitment', 'commitment_id', [commitment_id])
    if (hold.state === 'converted' && of === null) throw new RuleError('not_found', 'commitment_id', [hold.id])
    commitment_id = of
  }
  const conflicts: Conflict[] = []
  const earlier = hold && book.payments.find(p => p.hold_id === hold!.id && p.status === 'recorded')
  if (earlier) {
    if (!q.separate) return {already: earlier.id} as const          // the same payment reported again
    conflicts.push('separate_payment')
    hold = null
  }
  seenNewest(book, q.account_id, q.seen)
  notFuture(q.paid_at, q.now, 'paid_at')                            // a payment still to come is a commitment
  const known = q.seen !== null, in_balance = q.in_balance ?? (known ? null : 'no')
  if (in_balance === null) throw new RuleError('in_balance_required', 'in_balance')
  if (!known && in_balance !== 'no') throw new RuleError('no_balance', 'in_balance')
  // Only days are compared, and only stated ones: on the same day nobody knows which came first.
  const at = currentBalance(book, q.account_id)?.as_of ?? null
  if (in_balance === 'yes' && at !== null && q.paid_at !== null && utcInstant(q.paid_at.slice(0, 10) + 'T00:00:00Z') > utcInstant(at)) throw new RuleError('balance_before_payment', 'in_balance')

  let change: CommitmentChange | null = null, covered: string | null = null
  const c = commitment_id === null ? null : find(book.commitments, commitment_id, 'commitment_id')
  if (c) {
    if (c.account_id !== q.account_id) throw new RuleError('other_account', 'commitment_id', [c.id])
    if (c.status === 'open') {
      const others = book.holds.filter(h => live(h) && h.commitment_id === c.id && h.id !== q.hold_id).map(h => h.amount)
      if (others.length && !assess(c.outstanding, '0', others, amount).fits) conflicts.push('other_hold')
      covered = smaller(c.outstanding, amount)
      const outstanding = rest(c.outstanding, [covered])
      change = outstanding === '0' ? {id: c.id, outstanding, status: 'settled', kind: transition('open', 'settled')} : {id: c.id, outstanding, status: 'open', kind: 'partial_payment'}
    } else { conflicts.push('already_settled'); covered = '0' }     // closed: nothing is taken off, its state stays
  }
  // A live or expired hold is closed by its payment. A released or converted one keeps its state.
  let state: HoldState | null = null
  if (hold && hold.state !== 'converted') {
    if (hold.state === 'expired' || hold.state === 'released') conflicts.push('late')
    if (live(hold) || hold.state === 'expired') state = 'settled'
  }
  const from = c ?? named                                           // a further payment stays in the budget of the hold it names
  if (from && q.budget_id != null && q.budget_id !== from.budget_id) throw new RuleError(c ? 'budget_from_commitment' : 'budget_from_hold', 'budget_id')
  const budget_id = from ? from.budget_id : q.budget_id ?? null, paid = month(q.paid_at ?? q.now)
  const budget_period = budget_id === null ? null
    : from ? (from.budget_period === 'undated' ? paid : from.budget_period) : budgetPeriod(budgetFor(book, budget_id, q.account_id), q.paid_at ?? q.now)
  const rank: readonly Conflict[] = ['separate_payment', 'already_settled', 'other_hold', 'late']
  return {
    already: null,
    payment: {amount, paid_at: q.paid_at, hold_id: hold && hold.state !== 'converted' ? hold.id : null, commitment_id: c?.id ?? null, covered,
      budget_id, budget_period, in_balance, conflict: rank.find(x => conflicts.includes(x)) ?? null},
    conflicts, hold: hold && state ? {id: hold.id, state} : null, commitment: change
  } as const
}

// Undoing a payment gives its covered part back to the commitment. A settled commitment opens again, a cancelled one stays
// cancelled. If the balance was said to contain the payment, that balance is now wrong and a new one is needed.
export function undoPayment(book: Book, payment_id: string) {
  const p = find(book.payments, payment_id, 'payment_id')
  if (p.status !== 'recorded') throw new RuleError('already_voided', 'payment_id', [p.id])
  let change: CommitmentChange | null = null
  if (p.commitment_id !== null && p.covered !== null && p.covered !== '0') {
    const c = find(book.commitments, p.commitment_id, 'commitment_id'), outstanding = total([c.outstanding, p.covered])
    parseAtomic(outstanding, 'amount', 'outstanding')
    change = c.status === 'settled' ? {id: c.id, outstanding, status: 'open', kind: transition('settled', 'open', 'payment_voided')}
      : {id: c.id, outstanding, status: c.status, kind: 'amend'}
  }
  return {payment: {id: p.id, status: 'voided' as const}, commitment: change, balance_needed: p.in_balance === 'yes'}
}

// ---- Commitments.
// The budget fields of a commitment, for a new one and for one whose budget changes.
export function commitmentBudget(book: Book, account_id: string, budget_id: string | null, due_at: string | null): {budget_id: string | null, budget_period: string | null} {
  if (due_at !== null) utcInstant(due_at)
  if (budget_id === null) return {budget_id, budget_period: null}
  const budget = budgetFor(book, budget_id, account_id)
  if (budget.status !== 'open') throw new RuleError('budget_closed', 'budget_id', [budget_id])
  return {budget_id, budget_period: budgetPeriod(budget, due_at)}
}
// Changing the amount, the due date or the budget. Moving the due date moves the budget month with it.
export function amendCommitment(book: Book, id: string, patch: {outstanding?: string, due_at?: string | null, budget_id?: string | null}) {
  const c = find(book.commitments, id, 'commitment_id')
  if (c.status !== 'open') throw new RuleError('commitment_closed', 'commitment_id', [id])
  const outstanding = patch.outstanding === undefined ? c.outstanding : above(patch.outstanding)
  const due_at = patch.due_at === undefined ? c.due_at : patch.due_at, budget_id = patch.budget_id === undefined ? c.budget_id : patch.budget_id
  // A commitment may stay in a budget that was closed meanwhile, but none is moved into it.
  const budget = budget_id !== null && budget_id === c.budget_id ? {budget_id, budget_period: budgetPeriod(find(book.budgets, budget_id, 'budget_id'), due_at)}
    : commitmentBudget(book, c.account_id, budget_id, due_at)
  if (due_at !== null) utcInstant(due_at)
  return {id, outstanding, due_at, ...budget, kind: transition('open', 'open')}
}
// Cancelling keeps the amount, so that a cancelled commitment can be opened again. A commitment is settled by recording its
// payment, and one settled that way is opened again by undoing a payment.
export function closeCommitment(book: Book, id: string, to: 'cancelled' | 'open'): CommitmentChange {
  const c = find(book.commitments, id, 'commitment_id')
  if (to !== 'cancelled' && to !== 'open') throw new RuleError('record_the_payment', 'status')
  if (to === 'open' && c.status === 'settled' && c.outstanding === '0') throw new RuleError('undo_a_payment', 'status', [id])
  if (c.status === to) throw new RuleError('invalid_transition', 'status', [id])
  const kind = transition(c.status, to, 'reopened_by_user')
  const holds = book.holds.filter(h => live(h) && h.commitment_id === id)
  if (to === 'cancelled' && holds.length) throw new RuleError('commitment_held', 'commitment_id', holds.map(h => h.id))
  return {id, outstanding: c.outstanding, status: to, kind}
}
// Open commitments by due date. Those without a date are a group of their own and always part of the total.
export function schedule(book: Book, account_id: string, now: string, days: number) {
  const open = book.commitments.filter(c => c.account_id === account_id && c.status === 'open')
  const dated = projectSchedule('0', '0', open.filter(c => c.due_at !== null).map(c => ({id: c.id, amount: c.outstanding, dueAt: c.due_at})), now, days)
  const undated = open.filter(c => c.due_at === null)
  return {as_of: now, cutoff: dated.cutoff, days, committed: total(open.map(c => c.outstanding)), overdue: dated.overdue, due_within: dated.dueWithinWindow,
    due_later: dated.dueLater, undated: total(undated.map(c => c.outstanding)),
    groups: Object.fromEntries([...dated.obligations.map(o => [o.id, o.group === 'dueWithinWindow' ? 'due_within' : o.group === 'dueLater' ? 'due_later' : 'overdue'] as const),
      ...undated.map(c => [c.id, 'undated'] as const)])}
}

// ---- Holds. Their time runs on the computer's uptime, so a changed clock neither frees money nor keeps it.
export type Uptime = {boot_id: string | null, up_ms: number}
// Without an identity of the running system a smaller uptime than last seen is the only sign of a restart.
export const restarted = (seen: Uptime, now: Uptime) => seen.boot_id !== now.boot_id || seen.boot_id === null && now.up_ms < seen.up_ms
// All holds as they are now. `seen` is the uptime stored with the last write to the file. After a restart a hold goes on
// with the time it had left when last seen. In doubt it lasts longer, never shorter, and never longer than it was made for.
// `changed` holds the rows to store before anything else is decided: what has expired stays expired.
export function holdsNow(holds: readonly HoldRow[], seen: Uptime, now: Uptime): {holds: HoldRow[], changed: HoldRow[]} {
  const again = restarted(seen, now), changed: HoldRow[] = []
  const rows = holds.map(h => {
    if (h.state !== 'active') return h
    const until = again ? seen : now, known = h.boot_id === until.boot_id   // a row written in another run tells nothing about time since
    const passed = known ? Math.max(0, until.up_ms - h.up_ms) : 0, left_ms = Math.min(h.ttl_ms, Math.max(0, h.left_ms - passed))
    if (left_ms > 0 && !again && known) return h
    const row: HoldRow = {...h, left_ms, boot_id: now.boot_id, up_ms: now.up_ms, state: left_ms > 0 ? 'active' : 'expired'}
    changed.push(row)
    return row
  })
  return {holds: rows, changed}
}
export const timeLeft = (h: HoldRow, now: Uptime) => h.state !== 'active' ? 0 : Math.min(h.ttl_ms, Math.max(0, h.left_ms - Math.max(0, now.up_ms - h.up_ms)))

const holdTime = (ms: number) => { if (!Number.isInteger(ms) || ms < 1 || ms > MAX_HOLD_MS) throw new RuleError('invalid_hold_time', 'ttl_ms'); return ms }
// Check and hold in one step: the same decision as a question, and a hold only if the answer is "fits".
export function planHold(book: Book, q: Omit<Spending, 'due_at'> & {ttl_ms: number}, up: Uptime) {
  const ttl_ms = holdTime(q.ttl_ms), decision = decide(book, q)
  if (decision.verdict !== 'fits') return {decision, hold: null}
  const c = q.commitment_id == null ? null : find(book.commitments, q.commitment_id, 'commitment_id'), budget_id = c ? c.budget_id : q.budget_id ?? null
  return {decision, hold: {account_id: q.account_id, amount: q.amount, commitment_id: c?.id ?? null, budget_id, budget_period: decision.budget?.period ?? null,
    state: 'active' as const, ttl_ms, left_ms: ttl_ms, boot_id: up.boot_id, up_ms: up.up_ms, paying_key: null, paying_after: null}}
}
const closedHold = (h: HoldRow) => new RuleError('hold_' + h.state, 'hold_id', [h.id])
// Whoever starts the payment names a key. The same key again is a repeat; another key is a second payer and is refused.
export function startPayment(book: Book, hold_id: string, key: string) {
  const h = find(book.holds, hold_id, 'hold_id')
  if (h.state === 'paying') { if (h.paying_key === key) return {repeat: true, change: null}; throw new RuleError('already_started', 'hold_id', [h.id]) }
  if (h.state !== 'active') throw closedHold(h)
  return {repeat: false, change: {state: 'paying' as const, paying_key: key, paying_after: currentBalance(book, h.account_id)?.seq ?? 0}}
}
export function extendHold(book: Book, hold_id: string, ttl_ms: number, up: Uptime) {
  const h = find(book.holds, hold_id, 'hold_id')
  if (h.state !== 'active') throw closedHold(h)
  return {ttl_ms: holdTime(ttl_ms), left_ms: ttl_ms, boot_id: up.boot_id, up_ms: up.up_ms}
}
export function releaseHold(book: Book, hold_id: string, q: {run_id: string, not_paid?: boolean, other_run?: boolean}) {
  const h = find(book.holds, hold_id, 'hold_id')
  if (h.state === 'released' || h.state === 'expired') return {repeat: true, change: null}
  if (!live(h)) throw closedHold(h)
  if (h.run_id !== q.run_id && !q.other_run) throw new RuleError('hold_of_another_run', 'hold_id', [h.id])
  if (h.state === 'paying' && !q.not_paid) throw new RuleError('confirm_not_paid', 'hold_id', [h.id])
  return {repeat: false, change: {state: 'released' as const}}
}
// Turning a hold into a commitment: the same money, in one step.
export function commitHold(book: Book, hold_id: string, due_at: string | null) {
  const h = find(book.holds, hold_id, 'hold_id')
  if (h.state !== 'active') throw closedHold(h)
  if (h.commitment_id !== null) throw new RuleError('already_a_commitment', 'hold_id', [h.id])
  if (due_at !== null) utcInstant(due_at)
  return {hold: {id: h.id, state: 'converted' as const}, commitment: {account_id: h.account_id, status: 'open' as const, outstanding: h.amount, due_at, from_hold: h.id,
    budget_id: h.budget_id, budget_period: h.budget_id === null ? null : budgetPeriod(find(book.budgets, h.budget_id, 'budget_id'), due_at)}}
}
