// What set_repeat does, and what "from this one on" means for an entry of a repeat: each function is the work of one transaction. The rules
// come from src/repeats.ts. This file looks for what would count twice, asks before it does something the user may not expect, and saves.
import { randomBytes } from 'node:crypto'
import { amendCommitment, budgetPeriod, closeCommitment, commitmentBudget, currentBalance, recordPayment, total } from '../claims.ts'
import { addMonths, alikeBefore, changeFrom, daysBefore, dueDay, endAfter, entryId, entryLike, entryOf, goOn, hasMonth, isMonth, monthIn, nextEntries, repeatId, sameWord, seriesOf, type Entry, type Repeat, type RepeatPatch, type Step } from '../repeats.ts'
import { MAX_REPEATS, Refusal, current, ensureAccount, finishRepeat, keepEntry, once, one, oneUnit, openOnes, recount, repeatViews, running, unitOf, type Next, type Once, type RepeatView } from './workspace.ts'
import { NO_HASH, SERIES, type Row, type Tx } from './store.ts'

const MOST_OVERDUE = 24, MOST_FREE = 120, END = 'T23:59:59Z'
const dayOf = (due_at: string) => Number(due_at.slice(8, 10)), monthOf = (due_at: string) => due_at.slice(0, 7)
const lastDay = (month: string) => dueDay({day: 31}, month)

// ---- One repeat
const rowsOf = (tx: Tx, series: string): Row[] => tx.get(`SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'repeats'`) ? tx.all(`SELECT * FROM repeats WHERE substr(id, 5, ${SERIES}) = ? ORDER BY rowid`, series) : []
const asRule = ({status, ...r}: Row) => r as Repeat
export const viewOf = (tx: Tx, id: string): RepeatView => repeatViews(tx, null, seriesOf(id))[0]
// What the rule says for the month of this entry, or null if it says nothing about it.
export const usualAmount = (tx: Tx, id: string): string | null => running(tx, seriesOf(id)).find(r => hasMonth(r, monthIn(id) ?? ''))?.amount ?? null
// The repeat keeps its label for all its entries, also after its end. Taken from one entry alone, it would still be there.
export const labelInRepeat = (tx: Tx, id: string): boolean => rowsOf(tx, seriesOf(id)).some(r => r.label !== null)
// The rule as it is from now on. One that was stopped before is taken up again. The new revision is above the one it had.
function put(tx: Tx, r: Repeat, kind: string): void {
  const {id, created_at, revision, ...rest} = {counts_from: null, budget_id: null, ...r}, before = rowsOf(tx, seriesOf(id)).find(x => x.id === id)
  if (before) tx.change('repeats', id, {...rest, status: 'running', revision: Math.max(revision, before.revision + 1)}, kind)
  else tx.insert('repeats', {id, ...rest, status: 'running', revision, created_at}, kind)
}
// Any ID of the repeat names it. The revision is that of the whole repeat, so a change of any of its rules is noticed.
function repeatOf(tx: Tx, id: string, revision: number | undefined): {series: string, rows: Row[], account_id: string} {
  const series = seriesOf(id), rows = rowsOf(tx, series)
  if (!rows.length) throw new Refusal('not_found', 'repeat_id')
  const repeat = viewOf(tx, id)
  if (repeat.revision !== revision) throw new Refusal('stale_revision', 'revision', {say: revision === undefined ? 'missing_repeat_revision' : 'stale_repeat', repeat})
  return {series, rows, account_id: rows[0].account_id}
}
const openEntries = (tx: Tx, series: string, from: string): Row[] => tx.all(`SELECT * FROM commitments WHERE substr(id, 5, ${SERIES}) = ? AND status = 'open' ORDER BY id`, series).filter(c => (monthIn(c.id) ?? '') >= from)
const paidOf = (tx: Tx, id: string) => tx.all(`SELECT * FROM payments WHERE commitment_id = ? AND status = 'recorded'`, id)
// ---- Why an entry is cancelled, and when it comes back
// The history keeps it, for the last time it was cancelled. 'end': by this program, because the last month lies before it. 'skip': by this
// program, because the repeat began again only after it. 'cancel': by a person. Records from a file do not say it, so it counts as a person's.
//   - An end that moves later or is taken away brings back what the end cancelled, and nothing else.
//   - Beginning again from a month on brings back what the end or a break cancelled from that month on. What the end cancelled before that
//     month belongs to the break from then on.
//   - It comes back as it was, also if a person had changed it. A change of the repeat after that is the later word: it is written into these
//     entries as well. Of a new amount, what was paid is taken off. If nothing is left of it ('none', until
//     'left'), it stays cancelled, unless such a payment is undone.
//   - What a person cancelled stays cancelled. It is named, so nothing is left out without a word.
function cancel(tx: Tx, id: string, by: 'end' | 'skip' | null = null): Row {
  const {commitment: {id: _, kind, ...change}, payments} = closeCommitment(tx.stored(), id, 'cancelled')
  recount(tx, payments)
  return tx.change('commitments', id, change, by ?? kind)
}
const reasonOf = (tx: Tx, id: string): string | undefined => tx.get(`SELECT kind FROM changes WHERE entity = 'commitment' AND entity_id = ? AND kind IN ('cancel', 'end', 'skip') ORDER BY seq DESC LIMIT 1`, id)?.kind
const cancelledOnes = (tx: Tx, series: string, rules: readonly Repeat[], from = '', to = '~'): Row[] => tx.all(`SELECT * FROM commitments WHERE substr(id, 5, ${SERIES}) = ? AND status = 'cancelled' ORDER BY id`, series)
  .filter(c => { const m = monthIn(c.id) ?? ''; return m >= from && m <= to && rules.some(r => hasMonth(r, m)) })
const nothingLeft = (tx: Tx, id: string): boolean => tx.get(`SELECT kind FROM changes WHERE entity = 'commitment' AND entity_id = ? AND kind IN ('none', 'left', 'end') ORDER BY seq DESC LIMIT 1`, id)?.kind === 'none'
const coveredOf = (tx: Tx, id: string): bigint => paidOf(tx, id).reduce((sum, p) => sum + BigInt(p.covered ?? '0'), 0n)
// begin: the month from which it begins again. Without it only the end moves.
const comingBack = (tx: Tx, series: string, rules: readonly Repeat[], begin?: string): Row[] => cancelledOnes(tx, series, rules, begin).filter(c => { const why = reasonOf(tx, c.id); return why === 'end' || why === 'skip' && begin !== undefined }).map(c => {
  if (!nothingLeft(tx, c.id)) return c
  const month = monthIn(c.id)!, left = BigInt(rules.find(r => hasMonth(r, month))!.amount) - coveredOf(tx, c.id)
  return left > 0n ? {...c, outstanding: String(left)} : null }).filter((c): c is Row => c !== null)
// What was paid for it counts again, as with every commitment that is opened.
function openAgain(tx: Tx, back: readonly Row[]): {opened: Row[], in_doubt: Row[]} {
  const doubt: string[] = [], opened = back.map(row => {
    if (nothingLeft(tx, row.id)) tx.change('commitments', row.id, {outstanding: row.outstanding}, 'left')
    const {commitment: {id, kind, ...change}, payments, check_outstanding} = closeCommitment(tx.stored(), row.id, 'open')
    recount(tx, payments); doubt.push(...check_outstanding)
    return tx.change('commitments', id, change, kind) })
  return {opened, in_doubt: doubt.map(p => one(tx, 'payments', p))}
}
// Open entries from a month on that say something else than their rule. What is paid already belongs to the amount. One that is open although
// it lies after the end is looked at as well, as if there were no end.
const ownWords = (tx: Tx, series: string, from: string): Row[] => { const rows = rowsOf(tx, series), rules = goOn(rows.map(asRule), rows[0].id); return openEntries(tx, series, from).filter(c => { const m = monthIn(c.id)!, x = rules.find(y => hasMonth(y, m)); return x && (x.amount !== total([c.outstanding, ...paidOf(tx, c.id).map(p => p.covered ?? '0')]) || dueDay(x, m) + END !== c.due_at) }) }
// The rules that run, or, if the repeat is over, those that ran to its last month.
const lastRules = (tx: Tx, series: string): Repeat[] => { const on = running(tx, series); return on.length ? on : rowsOf(tx, series).filter(r => tx.get(`SELECT kind FROM changes WHERE entity = 'repeat' AND entity_id = ? AND kind IN ('over', 'end') ORDER BY seq DESC LIMIT 1`, r.id)?.kind === 'over').map(asRule) }
// Of these, when it goes on or longer: those that came back now, and those that the repeat has only from now on, because they lie after the end
// it had. was: the rules that ran before.
const backOrBeyond = (tx: Tx, series: string, opened: readonly Row[], was: readonly Repeat[]): Row[] => ownWords(tx, series, '').filter(c => opened.some(o => o.id === c.id) || !was.some(r => hasMonth(r, monthIn(c.id)!)))
// So many repeats can run at the same time. One that runs already takes no new place.
function room(tx: Tx, series: string | null): void {
  const on = new Set(tx.repeats().map(r => seriesOf(r.id)))
  if (on.size >= MAX_REPEATS && !on.has(series!)) throw new Refusal('too_many_repeats')
}

// ---- A new one
export type Question = {code: string, say?: string, field: string, entries?: {due: string, amount: string}[], commitments?: string[], payments?: string[], repeat?: RepeatView, dues?: string[]}
export type NewRepeat = Once & {unit?: string, amount?: string, first_due?: string, every_months: Step, month_end?: boolean, label?: string, category?: string, budget_id?: string, commitment_id?: string, last_month?: string,
  same_commitments?: string[], already_paid?: {payment_id: string, due: string}[], older_versions_known?: boolean, already_due_known?: boolean}
export function addRepeat(tx: Tx, q: NewRepeat) {
  // One that is saved already stays as it is, and the repeat begins with the next due date after it.
  const from = q.commitment_id === undefined ? null : one(tx, 'commitments', q.commitment_id)
  if (from && (from.calculated || running(tx, seriesOf(from.id)).length)) throw new Refusal('already_repeats', 'commitment_id', {repeat: viewOf(tx, from.id)})
  const unit = oneUnit(q.unit ?? null, from ? [{field: 'unit', id: from.id, unit: unitOf(tx, from.account_id)}] : [])!, account_id = from ? from.account_id as string : ensureAccount(tx, unit)
  const due: string | null = q.first_due ?? from?.due_at ?? null
  if (due === null) throw new Refusal('missing', 'first_due', {say: 'missing_first_due'})
  if (q.month_end && due.slice(0, 10) !== lastDay(monthOf(due))) throw new Refusal('not_month_end', 'month_end')
  if (from?.due_at && q.first_due && q.first_due <= from.due_at) throw new Refusal('before_the_saved_one', 'first_due')
  const first = from && !q.first_due ? addMonths(monthOf(due), q.every_months) : monthOf(due)
  if (Number(first.slice(0, -3)) < 2000) throw new Refusal('too_far_back', 'first_due')
  if (!isMonth(first)) throw new Refusal('too_far_ahead', from && !q.first_due ? 'commitment_id' : 'first_due')
  const amount = q.amount ?? (from ? total([from.outstanding, ...paidOf(tx, from.id).map(p => p.covered ?? '0')]) : null)
  if (amount === null) throw new Refusal('missing', 'amount')
  const label = q.label ?? from?.label ?? null, budget_id = q.budget_id ?? from?.budget_id ?? null, category = q.category ?? from?.category ?? 'promise', done: {cancelled: Row[], linked: Row[], beside: Row[]} = {cancelled: [], linked: [], beside: []}
  const rule: Repeat = {id: repeatId(randomBytes(SERIES / 2).toString('hex'), first), account_id, category, amount, label, every_months: q.every_months, day: q.month_end ? 31 : dayOf(due), first, last: null, days_before: daysBefore(q.every_months),
    counts_from: null, budget_id, revision: 1, created_at: tx.now}
  const {id, repeated} = once(tx, 'set_repeat', q, [unit, amount, first, q.every_months, rule.day, label, category, budget_id, from?.id ?? null], () => {
    if (q.last_month !== undefined && !hasMonth(rule, q.last_month)) throw new Refusal('last_month_wrong', 'last_month', {dues: nextEntries(rule, 3).map(e => e.due)})
    rule.last = q.last_month ?? null
    commitmentBudget(tx.stored(), account_id, budget_id, null)
    room(tx, null)
    const questions = questionsOn(tx, rule, q, from?.id ?? null)
    if (questions.length) throw new Refusal(questions[0].code, questions[0].field, {questions})
    if (!q.separate) {      // most likely something else, such as a second subscription: said, not asked
      const twin = entryLike(tx.repeats(), {account_id, amount, label, due_at: dueDay(rule, first) + END})
      done.beside = [...alikeBefore(rule, tx.stored(), tx.repeats()).hints, ...(twin?.strength === 'hint' ? [twin.id] : [])].map(c => one(tx, 'commitments', c)).filter(c => c.status === 'open' && c.id !== from?.id && !q.same_commitments?.includes(c.id))
    }
    put(tx, rule, 'create')
    for (const c of q.same_commitments ?? []) done.cancelled.push(replace(tx, rule, c))
    for (const p of q.already_paid ?? []) done.linked.push(link(tx, rule, p.payment_id, p.due))
    finishRepeat(tx, seriesOf(rule.id))
    return {entity: 'repeat', id: rule.id}
  })
  const next = nextEntries(asRule(tx.get('SELECT * FROM repeats WHERE id = ?', id!)!), 4)
  return {account_id, repeated, repeat: viewOf(tx, id!), next: next.slice(0, 3), more: next.length > 3, ...done}
}
// Everything that has to be asked before a new repeat is saved, in one answer.
function questionsOn(tx: Tx, rule: Repeat, q: NewRepeat, from: string | null): Question[] {
  const list: Question[] = [], rules = tx.repeats(), said = new Set((q.already_paid ?? []).map(p => p.due))
  if (!rules.length && !q.older_versions_known) list.push({code: 'first_repeat', field: 'older_versions_known'})
  if (!q.separate) {
    const twin = rules.find(r => r.account_id === rule.account_id && (sameWord(r.label, rule.label) || r.amount === rule.amount && r.day === rule.day && r.every_months === rule.every_months && (r.label === null || rule.label === null)))
    if (twin) list.push({code: 'repeat_exists', field: 'separate', repeat: viewOf(tx, twin.id)})
    const book = tx.stored(), alike = alikeBefore(rule, book, rules), commitments = alike.commitments.filter(c => c !== from && !q.same_commitments?.includes(c)), payments = alike.payments.filter(p => !q.already_paid?.some(x => x.payment_id === p))
    if (commitments.length) list.push({code: 'same_as_commitments', field: 'same_commitments', commitments})
    // Paid under a commitment of its own: the repeat is to begin after it, not to count that month again.
    const settled = alike.settled.map(c => c.id).filter(c => c !== from)
    if (settled.length) list.push({code: 'same_as_paid', field: 'commitment_id', commitments: settled})
    if (payments.length) list.push({code: 'same_as_payments', field: 'already_paid', payments, dues: nextEntries(rule, 3).map(e => e.due)})
  }
  const over = nextEntries(rule, MOST_OVERDUE + 1).filter(e => e.due + END < tx.now && !said.has(e.due))
  if (over.length > MOST_OVERDUE) throw new Refusal('too_far_back', 'first_due')
  if (over.length && !q.already_due_known) list.push({code: 'already_due', field: 'already_due_known', entries: over.map(e => ({due: e.due, amount: rule.amount}))})
  return list
}
// The user says that a commitment saved earlier is one of the entries. The entry takes its place, so that it counts once.
function replace(tx: Tx, rule: Repeat, id: string): Row {
  const c = one(tx, 'commitments', id), month = c.due_at === null ? null : monthOf(c.due_at)
  if (c.account_id !== rule.account_id) throw new Refusal('mixed_units', 'same_commitments', {commitment: c})
  if (c.status !== 'open' || c.calculated || running(tx, seriesOf(id)).length || month !== null && !hasMonth(rule, month) && !alikeBefore(rule, tx.stored(), []).commitments.includes(id)) throw new Refusal('not_an_entry', 'same_commitments', {commitment: c})
  if (paidOf(tx, id).length) throw new Refusal('same_partly_paid', 'same_commitments', {commitment: c})
  return cancel(tx, id)
}
// A payment that was recorded before without a commitment was for one of the entries. It stays the same payment and names the entry from now
// on. What was said about the balance stays as well.
function link(tx: Tx, rule: Repeat, payment_id: string, due: string): Row {
  const p = one(tx, 'payments', payment_id), month = due.slice(0, 7)
  if (p.account_id !== rule.account_id) throw new Refusal('mixed_units', 'already_paid', {id: p.id, payments: [p.id]})
  if (p.status !== 'recorded' || p.commitment_id !== null) throw new Refusal('payment_not_free', 'already_paid', {payments: [p.id]})
  if (!hasMonth(rule, month) || dueDay(rule, month) !== due) throw new Refusal('not_a_due_date', 'already_paid', {dues: nextEntries(rule, 3).map(e => e.due)})
  const id = entryId(rule, month)
  keepEntry(tx, id)
  const stored = tx.stored(), r = recordPayment(stored, {account_id: rule.account_id, amount: p.amount, now: tx.now, seen: currentBalance(stored, rule.account_id)?.seq ?? null, in_balance: 'no', paid_at: p.paid_at, commitment_id: id})
  if (r.already !== null || !r.commitment) throw new Refusal('commitment_closed', 'already_paid', {say: 'several_closed', commitment: one(tx, 'commitments', id)})
  const {id: c, kind, ...change} = r.commitment
  tx.change('commitments', c, change, kind)
  return tx.change('payments', p.id, {commitment_id: id, covered: r.payment.covered, conflict: r.payment.conflict, ...(r.payment.budget_id ? {budget_id: r.payment.budget_id, budget_period: r.payment.budget_period} : {})}, 'link')
}

// ---- Changing one from a month on
export type Changed = {account_id: string, repeat: RepeatView, entry: Row | null, kept: Row[], cancelled: Row[], next: Next[], gone: Entry[], part_paid: Row[], skipped: Row[], opened: Row[], still_cancelled: Row[], in_doubt: Row[], begins: boolean, changed: boolean}
const done = (tx: Tx, account_id: string, id: string, more: Partial<Changed> = {}): Changed => ({account_id, repeat: viewOf(tx, id), entry: null, kept: [], cancelled: [], next: openOnes(tx, running(tx, seriesOf(id)), 3, month => month >= tx.now.slice(0, 7)), gone: [], part_paid: [], skipped: [], opened: [], still_cancelled: [], in_doubt: [], begins: false, changed: false, ...more})
export type RepeatWish = {amount?: string, due?: string, label?: string, budget_id?: string | null}
function change(tx: Tx, series: string, account_id: string, month: string, q: RepeatWish): Changed {
  const rules = running(tx, series)
  if (!rules.length) throw new Refusal('repeat_ended', 'repeat_id', {repeat: viewOf(tx, `rep_${series}`)})
  const rule = rules.find(r => hasMonth(r, month))
  if (!rule) throw new Refusal('month_wrong', 'from_month', {dues: rules.flatMap(r => nextEntries(r, 3, tx.now.slice(0, 7))).slice(0, 3).map(e => e.due)})
  if (q.due !== undefined && monthOf(q.due) !== month) throw new Refusal('due_other_month', 'due', {dues: [dueDay(rule, month)]})
  if (q.budget_id && q.budget_id !== rule.budget_id) commitmentBudget(tx.stored(), account_id, q.budget_id, null)
  const patch: RepeatPatch = {...(q.amount === undefined ? {} : {amount: q.amount}), ...(q.due === undefined ? {} : {day: dayOf(q.due)}), ...(q.label === undefined ? {} : {label: q.label}), ...(q.budget_id === undefined ? {} : {budget_id: q.budget_id})}
  const r = changeFrom(rules, rule.id, month, patch, tx.now)!, stopped = new Set(rowsOf(tx, series).filter(x => x.status === 'ended').map(x => x.id))
  // The change holds for every later month, also for those that an end took away: if the repeat goes on, the latest word counts.
  const later = stopped.size ? changeFrom(goOn(rowsOf(tx, series).map(asRule), rule.id), rule.id, month, patch, tx.now)!.changed.filter(x => stopped.has(x.id)) : []
  for (const x of [...r.changed, ...r.added]) put(tx, x, 'amend')
  for (const {id, amount, day, label, budget_id, counts_from} of later) tx.change('repeats', id, {amount, day, label, budget_id: budget_id ?? null, counts_from: counts_from ?? null}, 'amend')
  // Entries that somebody acted on keep what was saved for them. Only the one that was meant follows, if nothing of it is paid yet: what is
  // still owed of a part payment is a question for the user.
  const id = entryId(rule, month), own = tx.get(`SELECT * FROM commitments WHERE id = ? AND status = 'open'`, id)
  if (own) {
    const {commitment: {id: _, kind, ...next}} = amendCommitment(tx.stored(), id, {outstanding: paidOf(tx, id).length ? undefined : q.amount, due_at: q.due, budget_id: q.budget_id}), fields = {...next, ...(q.label === undefined ? {} : {label: q.label})} as Row
    const differs = Object.fromEntries(Object.entries(fields).filter(([k, v]) => own[k] !== v))
    if (Object.keys(differs).length) tx.change('commitments', id, differs, kind)
  }
  const all = goOn(rowsOf(tx, series).map(asRule), rule.id)
  for (const c of cancelledOnes(tx, series, all, month)) if (reasonOf(tx, c.id) !== 'cancel' && reasonOf(tx, c.id) !== undefined) {
    const says = entryOf(all.find(r => hasMonth(r, monthIn(c.id)!))!, monthIn(c.id)!, tx.stored().budgets)
    const left = BigInt(says.outstanding) - coveredOf(tx, c.id), due_at = q.due === undefined ? c.due_at : says.due_at, budget_id = q.budget_id === undefined ? c.budget_id : says.budget_id
    // It counts on its budget in the month in which it is due afterwards. That need not be the month of the rule: somebody may have moved it.
    const budget = q.due === undefined && q.budget_id === undefined ? {} : {budget_id, budget_period: budget_id === null ? null : budgetPeriod(one(tx, 'budgets', budget_id) as {period: string}, due_at)}
    const later = {...(q.amount === undefined || left <= 0n ? {} : {outstanding: String(left)}), due_at, ...budget, ...(q.label === undefined ? {} : {label: says.label})}
    if (q.amount !== undefined) tx.change('commitments', c.id, {status: 'cancelled', ...later}, left > 0n ? 'left' : 'none')
    else tx.change('commitments', c.id, later, 'amend')
  }
  return done(tx, account_id, rule.id, {changed: true, kept: ownWords(tx, series, month), entry: tx.commitment(id) ?? null, still_cancelled: cancelledOnes(tx, series, running(tx, series), month)})
}
// From the month of an entry on.
export function changeFromEntry(tx: Tx, q: {id: string, revision: number} & RepeatWish): Changed {
  const row = current(tx, q.id, q.revision), rule = running(tx, seriesOf(q.id)).find(r => hasMonth(r, monthIn(q.id) ?? ''))
  if (!rule) throw new Refusal('no_repeat', 'applies_to', {id: q.id})
  if (row.status !== 'open') throw new Refusal('commitment_closed', 'commitment_id', {say: 'entry_closed', commitment: row})
  return change(tx, seriesOf(q.id), row.account_id, monthIn(q.id)!, q)
}
export function changeFromMonth(tx: Tx, q: {id: string, revision?: number, month: string} & RepeatWish): Changed {
  const {series, account_id} = repeatOf(tx, q.id, q.revision)
  return change(tx, series, account_id, q.month, q)
}

// ---- The end, and going on
// Entries that these rules have and that nothing stood for until now: no row and no running rule.
const newOnes = (tx: Tx, series: string, rules: readonly Repeat[], fits: (e: {month: string, due: string}) => boolean) => { const on = running(tx, series), stored = new Set(rowsIn(tx, series))
  return rules.flatMap(r => nextEntries(r, 1200).filter(e => fits(e) && !stored.has(e.commitment_id) && !on.some(x => hasMonth(x, e.month))).map(e => ({...e, amount: r.amount}))) }
const rowsIn = (tx: Tx, series: string): string[] => tx.all(`SELECT id FROM commitments WHERE substr(id, 5, ${SERIES}) = ?`, series).map(c => c.id)
// If a repeat goes on after its end, the due dates that are over by now would all count at once. Whether they are owed only the user knows.
// begin: only from this month on. back: entries that are opened again with it.
function overAlready(tx: Tx, series: string, rules: readonly Repeat[], known: boolean | undefined, begin = '', back: readonly Row[] = []): Question[] {
  const over = [...back.filter(c => c.due_at !== null && c.due_at < tx.now).map(c => ({due: c.due_at.slice(0, 10), amount: c.outstanding})), ...newOnes(tx, series, rules, e => e.month >= begin && e.due + END < tx.now)].sort((a, b) => a.due < b.due ? -1 : 1)
  if (over.length > MOST_OVERDUE) throw new Refusal('too_far_back', 'from_month', {say: 'too_many_over'})
  return over.length && !known ? [{code: 'already_due', say: 'already_due_again', field: 'already_due_known', entries: over.map(e => ({due: e.due, amount: e.amount}))}] : []
}
// last: the last month that is still to be paid. What was saved for a later one is cancelled with it. gone: entries that counted until now.
function end(tx: Tx, series: string, account_id: string, last: string | null, known_due?: boolean): Changed {
  const all = rowsOf(tx, series).map(asRule), before = tx.filled().counted.filter(c => seriesOf(c.id) === series && c.status === 'open')
  let rules = running(tx, series)
  const was = rules
  if (!rules.length) throw new Refusal('repeat_ended', 'repeat_id', {repeat: viewOf(tx, `rep_${series}`)})
  // A later end than the one that is saved: first as if there were none.
  const known = rules.reduce((a: string | null, r) => a === null || r.last === null ? null : r.last > a ? r.last : a, '0')
  const longer = last !== null && known !== null && last > known
  if (longer) rules = goOn(all, all[0].id)
  // Before everything of it: then it is not a last month that is missing, but the whole of it falls away.
  const none = last !== null && last < rules.reduce((a, r) => r.first < a ? r.first : a, rules[0].first) ? openOnes(tx, rules, 1)[0] : undefined
  if (none) throw new Refusal('last_month_wrong', 'last_month', {say: 'last_month_before_all', commitment: one(tx, 'commitments', none.id), dues: [none.due]})
  if (last !== null && !rules.some(r => hasMonth(r, last))) throw new Refusal('last_month_wrong', 'last_month', {dues: rules.flatMap(r => nextEntries(r, 3, tx.now.slice(0, 7))).slice(0, 3).map(e => e.due)})
  const reach = rules.map(r => ({...r, last: last !== null && (r.last === null || r.last > last) ? last : r.last})), back = longer ? comingBack(tx, series, reach) : []
  if (longer) { const questions = overAlready(tx, series, reach, known_due, '', back); if (questions.length) throw new Refusal(questions[0].code, questions[0].field, {questions}) }
  const {changed, stopped, acted} = endAfter(rules, rules[0].id, last, tx.stored()), next = new Map([...rules, ...changed].map(r => [r.id, r]))
  for (const r of next.values()) if (!stopped.includes(r.id)) put(tx, r, 'amend')
  for (const id of stopped) if (tx.get(`SELECT 1 FROM repeats WHERE id = ? AND status = 'running'`, id)) tx.change('repeats', id, {status: 'ended'}, 'end')
  const cancelled = openEntries(tx, series, last === null ? '' : addMonths(last, 1)).map(c => cancel(tx, c.id, 'end'))
  const {opened, in_doubt} = openAgain(tx, back), kept = longer ? backOrBeyond(tx, series, opened, was) : [], still_cancelled = longer ? cancelledOnes(tx, series, reach, addMonths(known, 1)) : []
  finishRepeat(tx, series)
  return done(tx, account_id, all[0].id, {cancelled, opened, kept, still_cancelled, in_doubt, part_paid: cancelled.filter(c => acted.includes(c.id)), gone: before.filter(c => (tx.commitment(c.id)?.status ?? 'gone') !== 'open')})
}
export function endWithMonth(tx: Tx, q: {id: string, revision?: number, last_month: string, already_due_known?: boolean}): Changed {
  const {series, account_id} = repeatOf(tx, q.id, q.revision)
  return end(tx, series, account_id, q.last_month, q.already_due_known)
}
// This entry and every later one falls away, so the last one is the one before it.
export function endBeforeEntry(tx: Tx, q: {id: string, revision: number}): Changed {
  const row = current(tx, q.id, q.revision), series = seriesOf(q.id), month = monthIn(q.id) ?? '', rules = running(tx, series), rule = rules.find(r => hasMonth(r, month))
  if (!rule) throw new Refusal('no_repeat', 'applies_to', {id: q.id})
  if (row.status !== 'open') throw new Refusal('commitment_closed', 'commitment_id', {say: 'entry_closed', commitment: row})
  const before = addMonths(month, -rule.every_months)
  return end(tx, series, row.account_id, rules.some(r => hasMonth(r, before)) ? before : null)
}
// A repeat that was ended by mistake, or that begins again after a break. month: it begins again only then. What lies before it and was not
// saved yet is saved as cancelled, so it is not owed, and no later change of the repeat can bring it back. Which cancelled entries come back
// is said above. If a person cancelled the one of this month, it would not begin in it: then nothing is changed, and the answer names them.
export function continueRepeat(tx: Tx, q: {id: string, revision?: number, month?: string, older_versions_known?: boolean, already_due_known?: boolean}): Changed {
  const {series, rows, account_id} = repeatOf(tx, q.id, q.revision), rules = goOn(rows.map(asRule), rows[0].id), month = q.month
  if (month !== undefined && !rules.some(r => hasMonth(r, month))) throw new Refusal('month_wrong', 'from_month', {dues: rules.flatMap(r => nextEntries(r, 3, tx.now.slice(0, 7))).slice(0, 3).map(e => e.due)})
  const back = comingBack(tx, series, rules, month), gone = month === undefined ? [] : cancelledOnes(tx, series, rules, month), stay = gone.filter(c => !back.some(b => b.id === c.id))
  if (stay.some(c => monthIn(c.id) === month)) throw new Refusal('month_wrong', 'from_month', {say: 'month_cancelled', commitments: stay.map(c => c.id)})
  // Without an end before this month there is no break: what lies before it would count on.
  if (month !== undefined && !gone.length && running(tx, series).some(r => hasMonth(r, month))) throw new Refusal('month_wrong', 'from_month', {say: 'no_break'})
  room(tx, series)
  const questions: Question[] = tx.repeats().length || q.older_versions_known ? [] : [{code: 'first_repeat', field: 'older_versions_known'}], free = month === undefined ? [] : newOnes(tx, series, rules, e => e.month < month)
  if (free.length > MOST_FREE) throw new Refusal('too_far_back', 'from_month', {say: 'too_long_ago'})
  questions.push(...overAlready(tx, series, rules, q.already_due_known, month, back))
  if (questions.length) throw new Refusal(questions[0].code, questions[0].field, {questions})
  const was = lastRules(tx, series)
  for (const r of rules) put(tx, r, 'amend')
  const {opened, in_doubt} = openAgain(tx, back), kept = backOrBeyond(tx, series, opened, was)
  const skipped = [...month === undefined ? [] : cancelledOnes(tx, series, rules).filter(c => monthIn(c.id)! < month && reasonOf(tx, c.id) === 'end').map(c => tx.change('commitments', c.id, {status: 'cancelled'}, 'skip')),
    ...free.map(e => { keepEntry(tx, e.commitment_id); return cancel(tx, e.commitment_id, 'skip') })].sort((a, b) => a.id < b.id ? -1 : 1)
  // The latest ones first: what is cancelled near the beginning matters most.
  const cancelled = cancelledOnes(tx, series, rules).filter(c => !skipped.some(x => x.id === c.id)).reverse()
  const begin = month === undefined ? undefined : entryId(rules.find(r => hasMonth(r, month))!, month)
  return done(tx, account_id, rows[0].id, {cancelled, skipped, opened, kept, in_doubt, begins: begin !== undefined && tx.commitment(begin)?.status === 'open'})
}
// The label goes from every rule and every entry. The caller takes it out of the backups.
export function removeRepeatLabel(tx: Tx, q: {id: string, revision?: number}): Changed & {series: string, same_label: Row[]} {
  const {series, rows, account_id} = repeatOf(tx, q.id, q.revision), labels = new Set([...rows, ...tx.all(`SELECT label FROM commitments WHERE substr(id, 5, ${SERIES}) = ?`, series)].map(x => x.label).filter(x => x !== null))
  for (const r of rows) if (r.label !== null) tx.change('repeats', r.id, {label: null}, 'label')
  for (const c of tx.all(`SELECT id FROM commitments WHERE substr(id, 5, ${SERIES}) = ? AND label IS NOT NULL`, series)) tx.change('commitments', c.id, {label: null}, 'label')
  tx.run(`UPDATE requests SET body_sha256 = ? WHERE substr(entity_id, 5, ${SERIES}) = ?`, NO_HASH, series)
  // The commitment it was made from, or any other one, may have the same label. That is another entry of the user, so it is only named.
  return {...done(tx, account_id, rows[0].id), series, same_label: tx.all('SELECT id, due_at, label FROM commitments WHERE label IS NOT NULL ORDER BY rowid').filter(c => labels.has(c.label))}
}
