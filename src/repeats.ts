// Repeating commitments: rent every month, an insurance every year. The one place that knows which entries a repeat has, from which day
// each of them counts, and what is still to come. Every program that keeps repeats uses these rules, whatever it stores them in.
//
// Pure: no storage, no clock. The caller passes the time and the rows.
//
// A repeat is a rule. Its entries are worked out from the rule and the time, so nobody has to make them and nothing is written by time alone.
// An entry is stored only when somebody acts on it: pays it, cancels it, changes it or puts money on hold for it. From then on the stored row
// is the entry, whatever its status, so a paid or cancelled month never comes back.
//   - The ID of an entry is fixed: 24 characters of its repeat and its month. Every program arrives at the same one, so no month exists twice.
//   - An entry counts from a certain number of days before it is due, but not before the day after the entry before it was due. From then on
//     it counts in full until it is paid or cancelled, also when it is overdue. That is the rule of claims.ts for every commitment.
//   - Entries that do not count yet are named with their amounts and dates, and never added to what counts.
//   - The day is kept in the rule and every date is worked out from it: the 31st is 28 February, and then 31 March again.
// What counts is still decided in claims.ts alone. This file only says which rows go into it.
import { utcInstant, type Category } from './core.ts'
import type { Book, BudgetRow, CommitmentRow, HoldRow } from './claims.ts'

export const STEPS = [1, 3, 6, 12] as const    // every month, every three or six months, every year
export type Step = typeof STEPS[number]
export const MAX_DAYS_BEFORE = 30
// From how many days before its due day an entry counts. The number is stored in the rule; a program respects what it finds there.
export const daysBefore = (step: Step): number => step === 1 ? 7 : 30
export const PERIOD_DAYS = 31                  // how far a projection looks ahead: it always contains the next entry of every monthly repeat
export const ASSUMES = ['no_income', 'no_other_spending', 'reserve_kept'] as const

// One rule. A repeat whose amount or day changed from some month on has several: they share the first 24 characters of their ID, and their
// months never overlap. first and last are months, YYYY-MM. last null: no end is known.
// counts_from: the first entry counts from this day on. Only after a change of the due day, where the rhythm itself does not say when the
// entry before was due.
export type Repeat = {
  id: string, account_id: string, category: Category, amount: string, label: string | null, every_months: Step, day: number, first: string, last: string | null,
  days_before: number, counts_from?: string | null, budget_id?: string | null, revision: number, created_at: string
}
// A commitment as this file needs it. A calculated entry has the revision of its rule, so a change of the rule in between is noticed.
export type Entry = CommitmentRow & {category: Category, label: string | null, revision: number, created_at: string}
// An entry that does not count yet. stored: somebody acted on it, for example changed its amount.
export type Coming = Entry & {due_at: string, repeat_id: string, counts_from: string, stored: boolean}

// ---- Months and days
const DAY_MS = 86_400_000, END = 'T23:59:59Z', LAST_YEAR = 9998
const two = (n: number) => String(n).padStart(2, '0')
const index = (month: string) => Number(month.slice(0, 4)) * 12 + Number(month.slice(5)) - 1
const monthAt = (i: number) => `${String(Math.floor(i / 12)).padStart(4, '0')}-${two(i % 12 + 1)}`
const daysIn = (i: number) => {
  const y = Math.floor(i / 12), m = i % 12
  return m === 1 ? y % 4 === 0 && (y % 100 !== 0 || y % 400 === 0) ? 29 : 28 : [3, 5, 8, 10].includes(m) ? 30 : 31
}
const start = (day: string) => utcInstant(day + 'T00:00:00Z')
const dayAt = (ms: number) => new Date(ms).toISOString().slice(0, 10)
const plus = (day: string, days: number) => dayAt(start(day) + days * DAY_MS)
const later = (a: string, b: string) => a > b ? a : b
export const isMonth = (v: unknown): v is string => typeof v === 'string' && /^[2-9][0-9]{3}-(0[1-9]|1[0-2])$/.test(v) && Number(v.slice(0, 4)) <= LAST_YEAR
export const addMonths = (month: string, n: number): string => monthAt(index(month) + n)
// The last day of the period of a projection. It is included.
export const periodEnd = (now: string): string => plus(now.slice(0, 10), PERIOD_DAYS)

// ---- IDs
const STEM = 24
export const seriesOf = (id: string): string => id.slice(4, 4 + STEM)
const withMonth = (prefix: string, series: string, month: string) => `${prefix}_${series}${month.replace('-', '')}00`
export const repeatId = (series: string, first: string): string => withMonth('rep', series, first)
export const entryId = (r: Pick<Repeat, 'id'>, month: string): string => withMonth('obl', seriesOf(r.id), month)
// The month in an ID, if there is one. It only means something together with a rule of the same series.
export function monthIn(id: string): string | null {
  const month = `${id.slice(4 + STEM, 8 + STEM)}-${id.slice(8 + STEM, 10 + STEM)}`
  return id.endsWith('00') && isMonth(month) ? month : null
}
export const hasMonth = (r: Repeat, month: string): boolean => month >= r.first && (r.last === null || month <= r.last) && (index(month) - index(r.first)) % r.every_months === 0
// All rules of one repeat have the same rhythm: only the amount, the day, the label and the budget change.
export const sameRhythm = (a: Repeat, b: Repeat): boolean => a.every_months === b.every_months && (index(a.first) - index(b.first)) % a.every_months === 0
// The rule that a commitment is an entry of. Null: an ordinary commitment, also if its repeat has ended.
export function ruleOf<R extends Repeat>(repeats: readonly R[], commitment_id: string): R | null {
  const month = monthIn(commitment_id)
  return month === null ? null : repeats.find(r => seriesOf(r.id) === seriesOf(commitment_id) && hasMonth(r, month)) ?? null
}
// The same for many commitments: the rules are looked up by their series.
function finder<R extends Repeat>(repeats: readonly R[]): (commitment_id: string) => R | null {
  const all = new Map<string, R[]>()
  for (const r of repeats) all.set(seriesOf(r.id), [...all.get(seriesOf(r.id)) ?? [], r])
  return id => ruleOf(all.get(seriesOf(id)) ?? [], id)
}
const inOrder = <R extends Repeat>(repeats: readonly R[], series: string) => repeats.filter(r => seriesOf(r.id) === series).sort((a, b) => a.first < b.first ? -1 : 1)

// ---- One entry
export const dueDay = (r: Pick<Repeat, 'day'>, month: string): string => `${month}-${two(Math.min(r.day, daysIn(index(month))))}`
// By the rhythm alone: the later of the day after the entry before was due, and so many days before this one is due.
export const ownStart = (r: Repeat, month: string): string =>
  later(plus(dueDay(r, addMonths(month, -r.every_months)), 1), plus(dueDay(r, month), -r.days_before))
export const countsFrom = (r: Repeat, month: string): string => month === r.first && r.counts_from ? r.counts_from : ownStart(r, month)
// counts_from says something only if the entry would otherwise count later, and it never lets it count earlier than so many days before.
export const startFits = (r: Repeat): boolean => !r.counts_from || r.counts_from < ownStart(r, r.first) && r.counts_from >= plus(dueDay(r, r.first), -r.days_before)
// The entry as the rule says it, whether or not it counts already.
export function entryOf(r: Repeat, month: string, budgets: readonly Pick<BudgetRow, 'id' | 'period'>[] = []): Entry & {due_at: string} {
  const due_at = dueDay(r, month) + END, budget = r.budget_id ? budgets.find(b => b.id === r.budget_id) : undefined
  return {id: entryId(r, month), account_id: r.account_id, category: r.category, status: 'open', outstanding: r.amount, due_at, label: r.label,
    budget_id: budget ? budget.id : null, budget_period: !budget ? null : budget.period === 'once' ? 'all' : month, from_hold: null, revision: r.revision, created_at: r.created_at}
}
// The next due dates from a month on, to show them before a repeat is saved.
export function nextEntries(r: Repeat, count: number, from: string = r.first) {
  const list: {month: string, commitment_id: string, due: string, counts_from: string}[] = []
  for (let i = index(r.first); list.length < count && (r.last === null || monthAt(i) <= r.last) && i < (LAST_YEAR + 1) * 12; i += r.every_months) {
    const month = monthAt(i)
    if (month >= from) list.push({month, commitment_id: entryId(r, month), due: dueDay(r, month), counts_from: countsFrom(r, month)})
  }
  return list
}
// A repeat is over when it has a last month and every entry up to it is paid or cancelled. Then nothing is left to work out: its entries stay
// as ordinary commitments, and the rule is not in a records file any more. An open entry still needs its rule, also a stored one: without the
// rule it would count at once, months too early.
export function isOver(r: Repeat, commitments: readonly Pick<CommitmentRow, 'id' | 'status'>[]): boolean {
  const closed = new Set(commitments.filter(c => c.status !== 'open').map(c => c.id))
  return r.last !== null && nextEntries(r, Infinity).every(e => closed.has(e.commitment_id))
}

// ---- The rows for the rules in claims.ts
// An account that does not exist, so nothing on it counts against a balance. Entries that do not count yet stand here for their budget: a
// budget is for a month, and a rent of the 28th belongs to that month from its first day on.
export const NOT_YET = 'not_counted_yet'
export type Filled = {
  // For questions, figures and holds: the stored rows and the calculated entries that count now, each once. Not to be saved.
  // For a change of a stored row (a payment, an amendment, an undo) use the stored rows alone, after the entry was stored.
  book: Book
  counted: Entry[]                             // the same commitments without those of NOT_YET: every stored one that does not wait, in its status, and the calculated ones
  calculated: ReadonlySet<string>              // which of them are not stored
  coming: Coming[]                             // not counted yet, by due date: all that are due in the period, those stored with every one before them, and the next one of each repeat
  incomplete: string[]                         // budgets for one account, in a currency with several, that miss entries which do not count yet: never say that something fits there
}
// include: entries that a question is about. They count in it, although their time has not come.
// months: budget months that a question is about, YYYY-MM, such as the one of a commitment that is not saved yet; 'undated' for one without a
// due date.
export function withRepeats(book: Book, repeats: readonly Repeat[], now: string, include: readonly string[] = [], months: readonly string[] = []): Filled {
  const stored = new Map(book.commitments.map(c => [c.id, c as Entry])), asked = new Set(include), today = now.slice(0, 10), until = periodEnd(now), find = finder(repeats)
  utcInstant(now)
  // An entry of a later month that somebody acted on waits like its neighbours, unless a payment or a live hold belongs to it.
  const touched = actedOn(book)
  const counted: Entry[] = [], coming: Coming[] = [], calculated = new Set<string>(), named = new Set<string>()
  // The latest due day that is named because somebody acted on that entry, by series, and what is named only because it lies before it.
  const through = new Map<string, string>(), between = new Set<string>()
  for (const c of stored.values()) {
    const r = c.status !== 'open' || c.due_at === null || touched.has(c.id) || asked.has(c.id) ? null : find(c.id)
    const from = r && startOf(r, {id: c.id, due_at: c.due_at!})
    if (!r || from! <= today) { counted.push(c); continue }
    coming.push({...c, due_at: c.due_at!, repeat_id: r.id, counts_from: from!, stored: true})
    const series = seriesOf(r.id), day = c.due_at!.slice(0, 10)
    if (day <= until) named.add(series)
    else through.set(series, later(day, through.get(series) ?? day))
  }
  for (const r of [...repeats].sort((a, b) => a.first < b.first ? -1 : 1)) {
    const series = seriesOf(r.id)
    for (let i = index(r.first); (r.last === null || monthAt(i) <= r.last) && i < (LAST_YEAR + 1) * 12; i += r.every_months) {
      const month = monthAt(i), id = entryId(r, month)
      if (stored.has(id)) continue
      // Nothing counts later than from its due day on.
      const due = dueDay(r, month), from = due <= today ? due : countsFrom(r, month)
      if (from <= today || asked.has(id)) { counted.push(entryOf(r, month, book.budgets)); calculated.add(id); continue }
      if (due > until && named.has(series)) {
        if (due >= (through.get(series) ?? due)) break
        between.add(id)
      }
      coming.push({...entryOf(r, month, book.budgets), repeat_id: r.id, counts_from: from, stored: false})
      named.add(series)
    }
    for (const id of asked) if (!stored.has(id) && !calculated.has(id) && ruleOf([r], id)) { counted.push(entryOf(r, monthIn(id)!, book.budgets)); calculated.add(id) }
  }
  const list = coming.sort((a, b) => a.due_at < b.due_at ? -1 : a.due_at > b.due_at ? 1 : a.id < b.id ? -1 : 1)
  // A budget for one account is the same as one for its currency as long as the currency has no other account.
  const alone = (b: BudgetRow) => b.account_id !== null && book.accounts.filter(a => a.unit === b.unit).length === 1
  // What is named only so that no due date is missing from the list changes no figure of a budget.
  const waiting = forBudgets(book, repeats, counted, list.filter(c => !between.has(c.id)), [now.slice(0, 7), ...months])
  const partly = new Set(waiting.map(c => c.budget_id))
  return {counted, calculated, coming: list, incomplete: book.budgets.filter(b => b.account_id !== null && !alone(b) && partly.has(b.id)).map(b => b.id),
    book: {...book, commitments: [...counted, ...waiting], budgets: waiting.length ? book.budgets.map(b => alone(b) ? {...b, account_id: null} : b) : book.budgets}}
}
const live = (h: Pick<HoldRow, 'state'>) => h.state === 'active' || h.state === 'paying'
// The commitments that a payment or a live hold belongs to.
const actedOn = (book: Pick<Book, 'payments' | 'holds'>) => new Set([...book.payments.filter(p => p.status === 'recorded').map(p => p.commitment_id), ...book.holds.filter(live).map(h => h.commitment_id)])
// The day from which a stored entry counts by itself. If its due date was changed, so many days before the new one.
export function startOf(r: Repeat, {id, due_at}: {id: string, due_at: string}): string {
  const month = monthIn(id)!
  return due_at === dueDay(r, month) + END ? countsFrom(r, month) : plus(due_at.slice(0, 10), -r.days_before)
}
// What does not count yet, but belongs to a budget: in the present month, in the months that are asked about and in every other month in which
// something is planned there or coming. What has no date counts in every month, so beside it a whole year is needed, from when all its
// repeats have begun: after that the months look the same again. On a budget
// in all, only what is coming next.
function forBudgets(book: Book, repeats: readonly Repeat[], counted: readonly Entry[], coming: readonly Coming[], asked: readonly string[]): Entry[] {
  const on = new Map<string, Repeat[]>(), months = new Map<string, Set<string>>(), rows: Entry[] = coming.filter(c => c.stored)
  for (const r of repeats) if (r.budget_id) on.set(r.budget_id, [...on.get(r.budget_id) ?? [], r])
  if (on.size) {
    for (const id of on.keys()) months.set(id, new Set(asked))
    for (const c of [...counted, ...coming]) if (c.status === 'open') months.get(c.budget_id!)?.add(c.budget_period!)
    for (const p of [...book.payments.filter(p => p.status === 'recorded'), ...book.holds.filter(live)]) months.get(p.budget_id!)?.add(p.budget_period!)
    const have = new Set([...book.commitments.map(c => c.id), ...counted.map(c => c.id)])
    for (const b of book.budgets) {
      const rules = on.get(b.id), wanted = months.get(b.id)
      if (!rules || !wanted) continue
      if (b.period === 'once') { rows.push(...coming.filter(c => !c.stored && c.budget_id === b.id)); continue }
      const all = new Set([...wanted].filter(isMonth)), begun = rules.reduce((a, r) => later(a, r.first), asked[0])
      if (wanted.has('undated')) for (let i = index(asked[0]); i < index(begun) + 12; i++) all.add(monthAt(i))
      for (const r of rules) for (const month of all) if (hasMonth(r, month) && !have.has(entryId(r, month))) rows.push(entryOf(r, month, [b]))
    }
  }
  return rows.filter(c => c.budget_id !== null).map(c => ({...c, account_id: NOT_YET}))
}

// ---- Looking ahead
// Whether what is known to come is covered as well: the entries of repeats that do not count yet and are due within the period, each once.
// Everything that counts today is in `left` already. It is no forecast: no income and no other spending is assumed, and the reserve is kept.
export type Projection = {
  from: string, until: string, days: typeof PERIOD_DAYS, assumes: readonly (typeof ASSUMES[number])[],
  outcome: 'covered' | 'shortfall' | 'unknown', missing: string[],      // unknown: because of what is named in missing
  left_at_end: string | null, short_by: string | null,                  // whole numbers as text; the first can be below zero
  first_short_on: string | null,                                        // the due day from which the money is not enough; the first day if it is not enough today
  upcoming: Coming[], later: Coming[]                                   // later: due after the period, not subtracted
}
// left: what is available after the payment that is asked about, or now; null if it is unknown. left_at_most: the same if the balance already
// contains the payments in doubt. If the two lead to different outcomes, the outcome is unknown.
export function project(coming: readonly Coming[], account_id: string | null, now: string, q: {left: string | null, left_at_most?: string | null, missing?: readonly string[]}): Projection {
  const from = now.slice(0, 10), until = periodEnd(now), mine = coming.filter(c => c.account_id === account_id)
  const upcoming = mine.filter(c => c.due_at.slice(0, 10) <= until), base = {from, until, days: PERIOD_DAYS, assumes: ASSUMES, upcoming, later: mine.filter(c => c.due_at.slice(0, 10) > until)} as const
  const none = {left_at_end: null, short_by: null, first_short_on: null}
  if (q.left === null) return {...base, outcome: 'unknown', missing: [...q.missing ?? []], ...none}
  const run = (value: string) => {
    let left = BigInt(value), short = left < 0n ? from : null
    for (const c of upcoming) { left -= BigInt(c.outstanding); if (left < 0n) short ??= c.due_at.slice(0, 10) }
    return {left_at_end: String(left), short_by: left < 0n ? String(-left) : '0', first_short_on: short}
  }
  const least = run(q.left), most = run(q.left_at_most ?? q.left)
  if ((least.short_by === '0') !== (most.short_by === '0')) return {...base, outcome: 'unknown', missing: ['payments_in_doubt'], ...none}
  return {...base, outcome: least.short_by === '0' ? 'covered' : 'shortfall', missing: [], ...least}
}

// ---- Changing a repeat
// The day from which the first entry of a rule counts, if its rhythm alone would let it wait longer than the number of days says: the entry
// before belongs to another rule and was due on another day.
function linked(r: Repeat, before: Repeat | undefined): Repeat {
  const {counts_from: _, ...plain} = r
  if (!before) return plain
  const last = before.last !== null && before.last < r.first ? before.last : addMonths(r.first, -before.every_months)
  const from = later(plus(dueDay(before, last), 1), plus(dueDay(r, r.first), -r.days_before))
  return from < ownStart(plain, r.first) ? {...plain, counts_from: from} : plain
}
export type RepeatPatch = Partial<Pick<Repeat, 'amount' | 'label' | 'day' | 'budget_id' | 'category' | 'days_before'>>
// changed: rules with the same ID and new content. added: a new rule of the same series. kept: stored entries from that month on, which stay as
// they are. later: rules that began later and have the change now as well.
export type RepeatChange = {changed: Repeat[], added: Repeat[], kept: string[], later: string[]}
const newest = (rules: readonly Repeat[]) => Math.max(...rules.map(r => r.revision))
// From one month on, everything before stays as it was. The new revision is above every earlier one of the series.
export function changeFrom(repeats: readonly Repeat[], id: string, month: string, patch: RepeatPatch, now: string, stored: readonly string[] = []): RepeatChange | null {
  const rules = inOrder(repeats, seriesOf(id)), at = rules.findIndex(r => hasMonth(r, month))
  if (at < 0) return null
  const target = rules[at], revision = newest(rules) + 1, changed: Repeat[] = [], added: Repeat[] = []
  let before: Repeat | undefined = rules[at - 1]
  if (month === target.first) changed.push(linked({...target, ...patch, revision}, before))
  else {
    before = {...target, last: addMonths(month, -target.every_months), revision}
    changed.push(before)
    added.push(linked({...target, ...patch, id: repeatId(seriesOf(id), month), first: month, revision: revision + 1, created_at: now}, before))
  }
  before = added[0] ?? changed[0]
  for (const r of rules.slice(at + 1)) { before = linked({...r, ...patch, revision}, before); changed.push(before) }
  return {changed, added, kept: stored.filter(x => ruleOf(rules, x) && monthIn(x)! >= month), later: rules.slice(at + 1).map(r => r.id)}
}
// The end is a last month in the rule. last: the last month that is still to be paid; null: none, not even the first.
// stopped: rules that have no month left. A program keeps them, marked as stopped and out of the rules that count, and gives them to goOn() if
// the end is taken back: otherwise what they had changed is lost.
// kept, acted: stored entries after the end that are still open. No rule covers them any more, so they would count at once. The program cancels
// them or asks whether they stay as single commitments. acted: those that a payment or a live hold belongs to.
export type RepeatEnd = {changed: Repeat[], stopped: string[], kept: string[], acted: string[]}
export function endAfter(repeats: readonly Repeat[], id: string, last: string | null, book: Pick<Book, 'commitments' | 'payments' | 'holds'> = {commitments: [], payments: [], holds: []}): RepeatEnd {
  const rules = inOrder(repeats, seriesOf(id)), revision = newest(rules) + 1, changed: Repeat[] = [], stopped: string[] = []
  for (const r of rules) {
    if (last === null || r.first > last) { stopped.push(r.id); continue }
    if (r.last !== null && r.last <= last) continue
    const months = Math.floor((index(last) - index(r.first)) / r.every_months) * r.every_months
    if (r.last !== addMonths(r.first, months)) changed.push({...r, last: addMonths(r.first, months), revision})
  }
  const after = book.commitments.filter(c => c.status === 'open' && ruleOf(rules, c.id) && (last === null || monthIn(c.id)! > last)).map(c => c.id), touched = actedOn(book)
  return {changed, stopped, kept: after.filter(x => !touched.has(x)), acted: after.filter(x => touched.has(x))}
}
// Going on after an end, as if there had been none: each rule lasts until the next one begins, and the newest has no last month. It cannot
// bring back rules that were taken out, so show the next entries with their amounts before going on.
export function goOn(repeats: readonly Repeat[], id: string): Repeat[] {
  const rules = inOrder(repeats, seriesOf(id)), revision = newest(rules) + 1
  return rules.map((r, i) => ({...r, last: rules[i + 1] ? addMonths(rules[i + 1].first, -r.every_months) : null, revision}))
}

// ---- Things that may be the same
// Labels that look the same are the same: forms of one letter, capitals and spaces of any kind make no difference.
export const sameWord = (a: string | null, b: string | null): boolean => a !== null && b !== null && word(a) === word(b)
const word = (label: string) => label.normalize('NFKC').replace(/\s+/g, ' ').trim().toLowerCase()
// "Rent", "Rent January" and "rent 2027/02" may be the same thing: months and numbers say nothing, and one name may contain the other.
const MONTHS = new Set('january february march april may june july august september october november december jan feb mar apr jun jul aug sep sept oct nov dec'.split(' '))
export function alikeName(a: string | null, b: string | null): boolean {
  if (a === null || b === null) return false
  const [x, y] = [a, b].map(label => new Set(word(label).split(/[^\p{L}\p{M}\p{N}]+/u).filter(w => w && !MONTHS.has(w) && !/^\p{N}+$/u.test(w)))).sort((p, q) => p.size - q.size)
  return x.size ? [...x].every(w => y.has(w)) : sameWord(a, b)
}
// The month of a rule whose due day is nearest to a day: in the same month, or at most so many days away. 1 February is near to 31 January.
const NEAR_DAYS = 7
function nearest(r: Repeat, day: string): {month: string, away: number} | null {
  const month = day.slice(0, 7), away = (m: string) => Math.abs(start(dueDay(r, m)) - start(day)) / DAY_MS
  return [-1, 0, 1].map(n => addMonths(month, n)).filter(m => hasMonth(r, m)).map(m => ({month: m, away: away(m)}))
    .filter(x => x.month === month || x.away <= NEAR_DAYS).sort((a, b) => a.away - b.away)[0] ?? null
}
// How much something looks like an entry of a rule. The same or a similar name is enough, whatever the amount. amount: one of the two has no name,
// the amount is the same and the day at most a few days away. These are to be asked about before anything is saved. hint: the same amount on the
// same day, but another name, such as two subscriptions. Say it, but save.
export type Strength = 'name' | 'similar' | 'amount' | 'hint'
const RANK: Record<Strength, number> = {name: 3, similar: 2, amount: 1, hint: 0}
function alike(r: Repeat, q: {amount: string, label: string | null, due_at: string | null}): {strength: Strength, month: string | null, away: number} | null {
  const at = q.due_at === null ? null : nearest(r, q.due_at.slice(0, 10)), found = {month: at?.month ?? null, away: at?.away ?? 0}
  if (q.due_at !== null && !at) return null
  if (sameWord(r.label, q.label)) return {strength: 'name', ...found}
  if (alikeName(r.label, q.label)) return {strength: 'similar', ...found}
  if (q.amount !== r.amount) return null
  if (r.label === null || q.label === null) return found.away <= NEAR_DAYS ? {strength: 'amount', ...found} : null
  return at?.away === 0 ? {strength: 'hint', ...found} : null
}
// Before a repeat is saved: what may be one of its entries already, so that nothing counts twice.
// commitments: open ones to ask about. settled: paid ones, whose month would count again, with their payments; the newest first. If the user says
// that it is the same, the repeat begins after it, and no second payment is recorded. payments: those without a commitment, which have no name, so
// only the same amount, from about the first due day on. hints: to be named, not to be asked.
export type AlikeBefore = {commitments: string[], settled: {id: string, payments: string[]}[], payments: string[], hints: string[]}
export function alikeBefore(r: Repeat, book: Pick<Book, 'commitments' | 'payments'>, repeats: readonly Repeat[]): AlikeBefore {
  const near = r.every_months * 31 * DAY_MS, from = start(dueDay(r, r.first)) - near, to = r.last === null ? Infinity : start(dueDay(r, r.last)) + near, find = finder(repeats)
  const paid = new Map<string, {sum: bigint, ids: string[]}>()
  for (const p of book.payments) if (p.status === 'recorded' && p.commitment_id !== null) {
    const x = paid.get(p.commitment_id) ?? {sum: 0n, ids: []}
    paid.set(p.commitment_id, {sum: x.sum + BigInt(p.covered ?? p.amount), ids: [...x.ids, p.id]})
  }
  const like = book.commitments.filter(c => c.account_id === r.account_id && (c.status === 'open' || c.status === 'settled' && c.due_at !== null) && !find(c.id))
    .flatMap(c => { const a = alike(r, {amount: c.status === 'open' ? c.outstanding : String(paid.get(c.id)?.sum ?? 0n), label: (c as Entry).label, due_at: c.due_at}); return a ? [{c, strength: a.strength}] : [] })
  const ask = like.filter(x => x.strength !== 'hint').map(x => x.c)
  return {
    commitments: ask.filter(c => c.status === 'open').map(c => c.id), hints: like.filter(x => x.strength === 'hint').map(x => x.c.id),
    settled: ask.filter(c => c.status === 'settled').sort((a, b) => a.due_at! > b.due_at! ? -1 : a.due_at! < b.due_at! ? 1 : 0).map(c => ({id: c.id, payments: paid.get(c.id)?.ids ?? []})),
    payments: book.payments.filter(p => {
      const at = utcInstant(p.paid_at ?? p.created_at)
      return p.account_id === r.account_id && p.status === 'recorded' && p.commitment_id === null && p.amount === r.amount && at >= from && at <= to
    }).map(p => p.id)
  }
}
// The other direction: the entry of a repeat that a single commitment most looks like, and how much. Without a date it can only be the next one.
export function entryLike(repeats: readonly Repeat[], q: {account_id: string, amount: string, label: string | null, due_at: string | null}, next: readonly Entry[] = []): {id: string, strength: Strength} | null {
  let best: {id: string, strength: Strength, away: number} | null = null
  for (const r of repeats) {
    const a = r.account_id === q.account_id ? alike(r, q) : null, id = !a ? null : a.month !== null ? entryId(r, a.month) : next.find(x => ruleOf([r], x.id))?.id
    if (a && id && (!best || RANK[a.strength] > RANK[best.strength] || a.strength === best.strength && a.away < best.away)) best = {id, strength: a.strength, away: a.away}
  }
  return best && {id: best.id, strength: best.strength}
}
// A payment that names no commitment, while a repeat has open entries: it may be for one of them, and then that entry would still count
// beside the payment. Those that count are named whatever their amount. Of those to come the next one of each repeat, if the amount is at most a
// fifth away or the name fits, where a program knows one. The same amount first.
export function mayBeFor(filled: Filled, repeats: readonly Repeat[], account_id: string, amount: string, label: string | null = null): Entry[] {
  const find = finder(repeats), paid = BigInt(amount), seen = new Set<string>()
  const close = (c: Entry) => { const d = BigInt(c.outstanding) - paid; return (d < 0n ? -d : d) * 5n <= BigInt(c.outstanding) }
  const next = filled.coming.filter(c => { const first = !seen.has(seriesOf(c.id)); seen.add(seriesOf(c.id)); return first && (close(c) || alikeName(c.label, label)) })
  return [...filled.counted.filter(c => c.status === 'open' && find(c.id)), ...next]
    .filter(c => c.account_id === account_id).sort((a, b) => Number(b.outstanding === amount) - Number(a.outstanding === amount) || ((a.due_at ?? '') < (b.due_at ?? '') ? -1 : 1))
}

// ---- Small rules that several programs need
// Entries of repeats whose due day is over and that nobody has recorded as paid. They count. Whether they were paid only the user knows.
export function overdue(filled: Pick<Filled, 'counted'>, repeats: readonly Repeat[], now: string): Entry[] {
  const find = finder(repeats)
  return filled.counted.filter(c => c.status === 'open' && c.due_at !== null && c.due_at < now && find(c.id)).sort((a, b) => a.due_at! < b.due_at! ? -1 : a.due_at! > b.due_at! ? 1 : 0)
}
// How many places the open commitments take in a program with a limit. A repeat takes one, with all its stored entries and all its rules, also
// after its end, so paying a part of an entry, changing it or ending the repeat never needs another place. Only adding something new is to be
// refused by a limit.
// Names what takes each place, such as "commitments[3]", or "repeats[0]" for a repeat without a stored open entry.
export function placesOf(commitments: readonly Pick<CommitmentRow, 'id' | 'status'>[], repeats: readonly Repeat[]): string[] {
  const seen = new Set<string>(), places: string[] = []
  const take = (series: string | null, place: string) => { if (series && seen.has(series)) return; if (series) seen.add(series); places.push(place) }
  commitments.forEach((c, i) => { if (c.status === 'open') take(monthIn(c.id) && seriesOf(c.id), `commitments[${i}]`) })
  repeats.forEach((r, i) => take(seriesOf(r.id), `repeats[${i}]`))
  return places
}
// The time decides which entries count. If the clock is more than a day behind the newest time in the records, some may be left out, so
// while a repeat runs no answer may say that something fits. newest: the latest time at which something was saved.
export const clockBehind = (newest: string | null, now: string): boolean => newest !== null && utcInstant(newest) - utcInstant(now) > DAY_MS
// How many entries a budget in all has room for. After them it is used up.
export const entriesThatFit = (left: string, amount: string): number => left.startsWith('-') ? 0 : Number(BigInt(left) / BigInt(amount))
