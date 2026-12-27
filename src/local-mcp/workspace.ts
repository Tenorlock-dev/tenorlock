// What the tools do with the workspace: each function is the work of one transaction. The rules come from src/claims.ts,
// the records file from src/records.ts. Nothing is calculated or decided here; this file reads rows and writes decisions.
import { createHash } from 'node:crypto'
import { RULES, RuleError, amendCommitment, budgetPeriods, budgetUse, checkAgain, closeCommitment, commitHold, commitmentBudget, currentBalance, decide, extendHold, holdsOn, notCounted, placeBalance, placeReading, planHold, position,
  recordPayment, releaseHold, schedule, startPayment, startedInDoubt, timeLeft, total, undoPayment, type Answer, type Book, type Decision, type HoldRow, type InBalance, type Placed, type NewBalance, type PaymentChange } from '../claims.ts'
import { DomainError } from '../core.ts'
import { FEATURES, RECORDS_FORMAT, RECORDS_SCALE, RECORDS_VERSION, isTestNetwork, readRecords, writeRecords, type Network, type Records } from '../records.ts'
import { clockBehind, entryLike, mayBeFor, monthIn, nextEntries, overdue, project, ruleOf, seriesOf, startOf, withRepeats, type Coming, type Entry, type Filled, type Repeat } from '../repeats.ts'
import { ScenarioError, simulateLocal, type LocalChange } from '../scenarios.ts'
import { matchPayments, timesOf, type Matching, type Paid, type Range } from './matching.ts'
import type { CoinName, Moved, ReadFailure, Reading, SeenBlock, Wallet } from './network.ts'
import { WALLET_NETWORKS, networkOfChain } from './networks.ts'
import { ELSEWHERE, NO_HASH, newId, paidElsewhere, utc, type Row, type Tx } from './store.ts'

// A refusal of this file. `info` holds rows the caller needs to do better.
export class Refusal extends Error {
  code: string
  field: string | null
  info: Row
  constructor(code: string, field: string | null = null, info: Row = {}) { super(code); this.code = code; this.field = field; this.info = info }
}
const REPEAT_MS = 10 * 60_000, DAY_MS = 24 * 3_600_000, KEPT_CHECKS = 5000, MAX_BUDGETS = 100

export type Once = {request_key?: string, separate?: boolean}
export const accountOf = (tx: Tx, unit: string): string | null => tx.get(`SELECT id FROM accounts WHERE unit = ? AND is_default = 1 AND status = 'open'`, unit)?.id ?? null
export const ensureAccount = (tx: Tx, unit: string): string => accountOf(tx, unit)
  ?? tx.insert('accounts', {id: newId('acc'), unit, label: null, is_default: 1, status: 'open', revision: 1, created_at: tx.now}).id
const NAMED = {commitments: 'commitment_id', payments: 'payment_id', holds: 'hold_id', budgets: 'budget_id'} as const
export const one = (tx: Tx, table: keyof typeof NAMED, id: string): Row => {
  const row = table === 'commitments' ? tx.commitment(id) : tx.get(`SELECT * FROM ${table} WHERE id = ?`, id)
  if (!row) throw new RuleError('not_found', NAMED[table], [id])
  return row
}
export const unitOf = (tx: Tx, account_id: string): string => tx.get('SELECT unit FROM accounts WHERE id = ?', account_id)!.unit
// Everything a call names must be in one currency. What it names says which one; the field `unit` may repeat it.
export function oneUnit(unit: string | null, named: {field: string, id: string, unit: string}[]): string | null {
  for (const n of named) { if (unit !== null && unit !== n.unit) throw new RuleError('mixed_units', n.field, [n.id]); unit = n.unit }
  return unit
}

// A call that makes something new happens once. The key names what was made, so a repeat is answered with its present
// state. Without a key, the same call twice within ten minutes by this same program is taken for a repeat, and refused
// with what it made. `before` looks for the same thing told to another program or at another time.
type Made = {entity: string, id: string}
export function once(tx: Tx, op: string, q: Once, body: unknown, make: () => Made, before?: () => string | undefined): {id: string, repeated: boolean}
export function once(tx: Tx, op: string, q: Once, body: unknown, make: () => Made | null, before?: () => string | undefined): {id: string | null, repeated: boolean}
export function once(tx: Tx, op: string, q: Once, body: unknown, make: () => Made | null, before: () => string | undefined = () => undefined): {id: string | null, repeated: boolean} {
  const sha = createHash('sha256').update(op + '\n' + JSON.stringify(body)).digest('hex')
  const known = q.request_key === undefined ? undefined : tx.get('SELECT * FROM requests WHERE request_key = ?', q.request_key)
  if (known) {
    if (known.op !== op) throw new Refusal('request_key_reused', 'request_key')
    // Two agents may choose the same key, or one the same key again next month. Then the second must not take what the first saved for its own.
    // Only a budget is meant to be shared: the same one told twice is one.
    if (known.run_id !== tx.run_id && known.entity !== 'budget') throw new Refusal('request_key_reused', 'request_key', {say: known.entity === 'hold' ? 'key_of_another_run' : 'entry_of_another_run', id: known.entity_id, elsewhere: known.entity === 'payment'})
    if (known.body_sha256 !== sha && known.body_sha256 !== NO_HASH) throw new Refusal('request_key_reused', 'request_key', {id: known.entity_id})
    return {id: known.entity_id, repeated: true}
  }
  if (!q.separate) {
    // An undone payment is no twin: undoing and recording again is the way to correct one. Nor is a hold that was released or ran out.
    const twin = tx.get(`SELECT entity, entity_id, at FROM requests WHERE run_id = ? AND body_sha256 = ?
      AND NOT EXISTS (SELECT 1 FROM payments WHERE id = entity_id AND status = 'voided')
      AND NOT EXISTS (SELECT 1 FROM holds WHERE id = entity_id AND state IN ('released', 'expired')) ORDER BY rowid DESC LIMIT 1`, tx.run_id, sha)
    if (twin && Math.abs(tx.ms - Date.parse(twin.at)) < REPEAT_MS) throw new Refusal('possible_repeat', 'separate', {entity: twin.entity, id: twin.entity_id, ...(twin.entity === 'repeat' && !running(tx, seriesOf(twin.entity_id)).length ? {say: 'repeat_just_ended'} : {})})
    const other = before()
    if (other) throw new Refusal('possible_repeat', 'separate', {id: other, elsewhere: true})
  }
  const made = make()
  if (!made) return {id: null, repeated: false}
  const {entity, id} = made
  tx.run('INSERT INTO requests (request_key, op, body_sha256, entity, entity_id, run_id, at) VALUES (?, ?, ?, ?, ?, ?, ?)', q.request_key ?? newId('auto'), op, sha, entity, id, tx.run_id, tx.now)
  return {id, repeated: false}
}

// ---- Entries of repeats
// The rules of repeats.ts say which entries there are and which of them count. A row is made only when somebody acts on one.
export const MAX_REPEATS = 100          // that run at the same time
export const running = (tx: Tx, series: string) => tx.repeats().filter(r => seriesOf(r.id) === series)
export const storedIds = (tx: Tx) => tx.all('SELECT id FROM commitments').map(c => c.id as string)
// Before anything is changed or linked to it, the entry becomes an ordinary row, just as its rule says it.
export function keepEntry(tx: Tx, id: string): void {
  const row = tx.commitment(id)
  if (!row?.calculated) return
  const {calculated, ...entry} = row
  tx.insert('commitments', {...entry, source_ns: null, source_id: null}, 'entry')
}
// A repeat with a last month is over as soon as nothing is left to come. Then its last entries become ordinary rows, and nothing in the file
// needs a program that knows repeats any more. This happens with a change that somebody makes, never by time alone.
export function finishRepeat(tx: Tx, series: string): boolean {
  const rules = running(tx, series)
  if (!rules.length || rules.some(r => r.last === null)) return false
  const stored = new Set(storedIds(tx)), open: {commitment_id: string}[] = []
  // From the last one back. An open entry whose time has not come still needs its rule, also if somebody changed it or holds money for it:
  // without the rule it would count at once.
  for (const r of rules) for (const e of nextEntries(r, Infinity).reverse()) {
    const c = tx.commitment(e.commitment_id)!
    if (c.status === 'open' && c.due_at !== null && startOf(r, {id: c.id, due_at: c.due_at}) > tx.now.slice(0, 10)) return false
    if (!stored.has(c.id)) open.unshift(e)
  }
  for (const e of open) { const {calculated, ...entry} = tx.commitment(e.commitment_id)!; tx.insert('commitments', {...entry, source_ns: null, source_id: null}, 'entry') }
  // 'over': it ran to its last month. A rule that an end took away altogether has 'end' in the history.
  for (const r of rules) tx.change('repeats', r.id, {status: 'ended'}, 'over')
  return true
}
// A commitment is paid or cancelled. If it was the last thing its repeat was waiting for, the repeat is over with it.
function settle(tx: Tx, id: string, change: Row, kind: string): Row {
  const row = tx.change('commitments', id, change, kind)
  if (row.status !== 'open') finishRepeat(tx, seriesOf(id))
  return row
}
// The next entry of the same repeat that is still to be paid.
export function nextAfter(tx: Tx, id: string): Next | null {
  const month = monthIn(id)
  return month === null ? null : openOnes(tx, running(tx, seriesOf(id)), 1, e => e > month)[0] ?? null
}
export type Next = {id: string, revision: number, amount: string, due: string, counts_from: string}
// The open entries of these rules, the earliest first, at most as many as asked for.
export function openOnes(tx: Tx, rules: readonly Repeat[], most: number, fits: (month: string) => boolean = () => true): Next[] {
  const list: Next[] = []
  for (const r of [...rules].sort((a, b) => a.first < b.first ? -1 : 1)) for (const e of nextEntries(r, 1200)) {
    if (list.length === most) return list
    if (!fits(e.month)) continue
    const row = tx.commitment(e.commitment_id)!
    if (row.status === 'open') list.push({id: row.id, revision: row.revision, amount: row.outstanding, due: row.due_at?.slice(0, 10) ?? e.due, counts_from: e.counts_from})
  }
  return list
}
// The time decides which entries count. If this computer's clock is behind what is already saved, some may be left out, and then no answer
// may say that something fits. A line in the history says when the user last confirmed that the clock is right.
export function clockIsBehind(tx: Tx, account_id: string | null): boolean {
  if (account_id === null || !tx.repeats().some(r => r.account_id === account_id)) return false
  return clockBehind(tx.get(`SELECT max(at) AS at FROM changes WHERE seq >= coalesce((SELECT max(seq) FROM changes WHERE entity = 'clock'), 0)`)?.at ?? null, tx.now)
}
const clockMustBeRight = (tx: Tx, account_id: string | null) => { if (clockIsBehind(tx, account_id)) throw new Refusal('clock_behind', null) }

// ---- Commitments
// Two agents may each save the same bill. Then it would count twice, and both would be told that it can be paid. So one with the same amount,
// due date and label is asked about while it is open, and named if it was paid within the last 7 days. The amount is what is still owed or,
// if a part is paid, what it was in all. Without a label nothing tells two bills apart from one told twice, so then nothing is said.
function sameBills(tx: Tx, account_id: string, q: {amount: string, due_at: string | null, label: string | null}): Row[] {
  if (q.label === null) return []
  const book = tx.stored(), label = word(q.label)
  return tx.all(`SELECT * FROM commitments WHERE account_id = ? AND due_at IS ? AND label IS NOT NULL AND status <> 'cancelled' ORDER BY rowid DESC`, account_id, q.due_at).filter(c => {
    if (word(c.label) !== label) return false
    const its = book.payments.filter(p => p.commitment_id === c.id && p.status === 'recorded')
    return (c.status === 'open' || its.some(p => lately(tx, p as Row))) && [c.outstanding, total([c.outstanding, ...its.map(p => p.covered ?? '0')])].includes(q.amount)
  })
}
export function addCommitment(tx: Tx, q: Once & {unit: string, amount: string, due_at: string | null, category: string, label: string | null, budget_id?: string}) {
  const account_id = ensureAccount(tx, q.unit)
  let paid: Row[] = [], beside: Row | null = null
  const {id, repeated} = once(tx, 'add_commitment', q, [q.unit, q.amount, q.due_at, q.category, q.label, ...(q.budget_id ? [q.budget_id] : [])], () => {
    const row = tx.insert('commitments', {id: newId('obl'), account_id, category: q.category, status: 'open', outstanding: q.amount, due_at: q.due_at, label: q.label,
      ...commitmentBudget(tx.stored(), account_id, q.budget_id ?? null, q.due_at), from_hold: null, source_ns: null, source_id: null, revision: 1, created_at: tx.now})
    return {entity: 'commitment', id: row.id}
  }, () => {
    const same = sameBills(tx, account_id, q)
    paid = same.filter(c => c.status === 'settled')
    const open = same.find(c => c.status === 'open')
    if (open) throw new Refusal('possible_repeat', 'separate', {say: 'commitment_exists', id: open.id})
    // The same bill may be an entry of a repeat already, also if no row stands for it.
    const rules = tx.repeats(), filled = rules.length ? tx.filled() : null
    const entry = filled && entryLike(rules, {account_id, amount: q.amount, label: q.label, due_at: q.due_at}, [...filled.counted.filter(c => c.status === 'open'), ...filled.coming])
    // With another name it is most likely something else, such as a second subscription: it is saved, and the answer names both.
    if (entry && entry.strength !== 'hint') throw new Refusal('possible_repeat', 'separate', {say: 'repeat_has_it', id: entry.id})
    beside = entry && one(tx, 'commitments', entry.id)
    return undefined
  })
  return {account_id, repeated, paid, beside: beside as Row | null, commitment: one(tx, 'commitments', id), agent: tx.get(`SELECT agent FROM changes WHERE entity = 'commitment' AND entity_id = ? ORDER BY seq LIMIT 1`, id)?.agent as string | null}
}
export const current = (tx: Tx, id: string, revision: number) => {
  const row = one(tx, 'commitments', id)
  if (row.revision !== revision) throw new Refusal('stale_revision', 'revision', {commitment: row})
  return row
}
// Payments of which another part counts for their commitment now.
export const recount = (tx: Tx, list: PaymentChange[]) => list.map(({id, ...change}) => tx.change('payments', id, change, 'count'))
// One entry of a repeat and the whole repeat look the same to somebody who says "my rent is 1050 now". So nothing is changed before it is
// known which of the two is meant. Of an ordinary commitment there is only the one.
export type AppliesTo = 'this_one' | 'from_this_one_on'
export function mustApply(tx: Tx, id: string, applies_to: AppliesTo | undefined): void {
  const rule = ruleOf(tx.repeats(), id)
  if (rule && !applies_to) throw new Refusal('applies_to_needed', 'applies_to', {id})
  if (!rule && applies_to === 'from_this_one_on') throw new Refusal('no_repeat', 'applies_to', {id})
}
export function updateCommitment(tx: Tx, q: {id: string, revision: number, amount?: string, due_at?: string | null, label?: string | null, budget_id?: string | null, applies_to?: AppliesTo}) {
  current(tx, q.id, q.revision)
  mustApply(tx, q.id, q.applies_to)
  keepEntry(tx, q.id)
  const row = current(tx, q.id, q.revision)
  // Taking away a text changes no figure, so it is possible in every state. Everything else needs an open commitment.
  const only_label = q.label === null && q.amount === undefined && q.due_at === undefined && q.budget_id === undefined
  if (!only_label && row.status !== 'open') throw new Refusal('commitment_closed', 'commitment_id', {say: 'closed_label', commitment: row})
  const {commitment: {id, kind, ...next}, payments} = only_label ? {commitment: {id: q.id, kind: 'label'}, payments: []} : amendCommitment(tx.stored(), q.id, {outstanding: q.amount, due_at: q.due_at, budget_id: q.budget_id})
  const patch = Object.fromEntries(Object.entries({...next, ...(q.label === undefined ? {} : {label: q.label})}).filter(([k, v]) => row[k] !== v))
  const counted = recount(tx, payments)      // an amount says what is owed beside everything paid so far
  if (!Object.keys(patch).length) return {account_id: row.account_id, counted, commitment: row, forget: q.label === null}      // a backup may still hold it
  const commitment = tx.change('commitments', id, patch, Object.keys(patch).join() === 'label' ? 'label' : kind)
  const forget = 'label' in patch && row.label !== null
  if (forget) tx.run(`UPDATE requests SET body_sha256 = ? WHERE entity = 'commitment' AND entity_id = ?`, NO_HASH, id)      // a short text can be guessed from its hash
  return {account_id: row.account_id, counted, commitment, forget}
}
export function endCommitment(tx: Tx, q: {id: string, revision: number, to: 'cancelled' | 'open', applies_to?: AppliesTo}) {
  current(tx, q.id, q.revision)
  if (q.to === 'cancelled') mustApply(tx, q.id, q.applies_to)
  keepEntry(tx, q.id)
  const row = current(tx, q.id, q.revision), {commitment: {id, kind, ...change}, payments, check_outstanding} = closeCommitment(tx.stored(), q.id, q.to), changed = recount(tx, payments)
  return {account_id: row.account_id, counted: q.to === 'open' ? changed : [], in_doubt: check_outstanding.map(p => one(tx, 'payments', p)), commitment: settle(tx, id, change, kind)}
}

// ---- Balance and reserve
// Which days a payment or a balance may be from, the first and the last. A stated day that had ended in UTC is known exactly. One that had
// not was saved as the time of that moment, and without a stated day only the time of the report is known. Both are every day that was
// somewhere on earth then, from UTC-12 to UTC+14: in the evening of the west UTC has the next day already, in the morning of the east not
// yet. `back` is how far before that moment the first day may lie.
const HOUR_MS = 3_600_000, WEEK_MS = 7 * DAY_MS, WEST_MS = 12 * HOUR_MS, dayAt = (ms: number) => utc(ms).slice(0, 10)
export function daysOf(stated: string | null, told: string, back = WEST_MS): {first: string, last: string} {
  if (stated?.endsWith('T23:59:59Z')) return {first: stated.slice(0, 10), last: stated.slice(0, 10)}
  const ms = Date.parse(stated ?? told)
  return {first: dayAt(ms - back), last: dayAt(ms + 14 * HOUR_MS)}
}
// For the same payment told twice, a stated day that had not ended is not taken back.
const toldOn = (stated: string | null, told: string, week: number) => daysOf(stated, told, stated === null ? week + WEST_MS : 0)
const mayBeOneDay = (a: ReturnType<typeof daysOf>, b: ReturnType<typeof daysOf>) => a.first <= b.last && b.first <= a.last
// A report that seems to come from the future was made before a clock was set back. When that was is unknown, so it counts as recent.
const recent = (tx: Tx, told: string) => tx.ms - Date.parse(told) < DAY_MS
export type SetBalance = Pick<NewBalance, 'amount' | 'seen' | 'as_of' | 'still_included' | 'correction'> & {unit: string, payments: Record<string, InBalance>, request_key?: string, said_date?: string, clock_is_right?: boolean}
export function setBalance(tx: Tx, q: SetBalance) {
  if (q.clock_is_right) tx.run(`INSERT INTO changes (entity, entity_id, revision, kind, state, agent, run_id, at) VALUES ('clock', ?, 1, 'confirmed', '{}', ?, ?, ?)`, newId('clk'), tx.agent, tx.run_id, tx.now)
  const account_id = ensureAccount(tx, q.unit)
  let older: {amount: string, as_of: string} | null = null, unmatched: string[] = []
  // The number of the balance seen is no part of the comparison: by the time of a repeat it is out of date.
  const {id, repeated} = once(tx, 'set_balance', {request_key: q.request_key, separate: true}, [q.unit, q.amount, Object.entries(q.payments).sort(), q.said_date ?? null], () => {
    const book = tx.stored()
    // Only the day is known. If a payment that was in the old balance may be from the same day, nobody knows which came first.
    const same = q.as_of === null || q.still_included || q.correction ? [] : book.payments.filter(p => p.account_id === account_id && p.status === 'recorded' && p.in_balance === 'yes' && !p.paid_elsewhere && !Object.hasOwn(q.payments, p.id)
      && mayBeOneDay(daysOf(p.paid_at, p.created_at), daysOf(q.as_of, tx.now))).map(p => p.id)
    let placed: ReturnType<typeof placeBalance>
    // A payment without a date may have been told days late, so a balance from a day before the report may contain it. One question names all of them.
    try { placed = placeBalance(book, {...q, account_id, now: tx.now, undated_back_ms: WEEK_MS + WEST_MS}) } catch (e) {
      if (e instanceof RuleError && e.code === 'confirm_included') same.push(...e.ids.filter(id => !same.includes(id))); else throw e
    }
    if (same.length) throw new RuleError('confirm_included', 'still_included', same)
    const last = currentBalance(book, account_id)
    if (last?.as_of && q.as_of !== null && daysOf(q.as_of, tx.now, 0).last < daysOf(last.as_of, last.recorded_at, 0).first) older = {amount: last.amount!, as_of: last.as_of}
    const {seq} = tx.insert('balances', {account_id, source: 'typed', status: 'ok', ...placed!.balance, run_id: tx.run_id, recorded_at: tx.now})
    unmatched = placeAnew(tx, placed!.payments, seq)
    return {entity: 'balance', id: String(seq)}
  })
  return {account_id, repeated, balance_number: Number(id), older: older as {amount: string, as_of: string} | null, unmatched}
}

// ---- A balance read from the wallet of the settings
// One request a minute, for all programs that use these records: the attempt is written down before anything is sent, as a line of the
// history. Beside a balance it is kept as well, with what became of it: 'reading' without more means that a program is reading at this
// moment, or was stopped; 'asked' that the reading worked and waits for an answer of the user; 'failed' why there is no figure.
// A currency that nothing was saved in yet gets no account by an attempt: a call that saves nothing leaves nothing that shows.
export const READ_EVERY_MS = 60_000
const newestReading = (tx: Tx, account_id: string | null) => tx.get(`SELECT * FROM balances WHERE source = 'wallet' AND status = 'ok' AND account_id IS ? ORDER BY seq DESC LIMIT 1`, account_id)
// The records belong to one network, from the first reading on. Figures of the test network never stand beside real ones: for another
// network there is another folder.
// A part of the records of a trial may hold no currency of the wallet. That it is from a trial is then a line of the history.
export const networkOf = (tx: Tx): Network | null => (networkOfChain(tx.get('SELECT chain_id FROM accounts WHERE address IS NOT NULL LIMIT 1')?.chain_id) ?? tx.get(`SELECT entity_id FROM changes WHERE entity = 'network' LIMIT 1`)?.entity_id ?? null) as Network | null
const linkOf = (w: Wallet, unit: CoinName) => ({chain_id: w.chainId, address: w.address, asset_ref: w.coins[unit].contract?.toLowerCase() ?? 'native', asset_decimals: w.coins[unit].decimals})
// 'unnamed': the records come from a file, which does not say which wallet it was.
type Link = 'none' | 'unnamed' | 'same' | 'other'
// The wallet that was read last. There is one for all coins, so the question whether it was changed is asked once and not for each coin.
const walletOf = (tx: Tx): string | undefined => tx.get(`SELECT a.address FROM balances b JOIN accounts a ON a.id = b.account_id WHERE b.source = 'wallet' AND b.status = 'ok' ORDER BY b.seq DESC LIMIT 1`)?.address ?? undefined
function linkedTo(tx: Tx, w: Wallet, account_id: string | null): Link {
  const address = account_id === null ? undefined : tx.get('SELECT address FROM accounts WHERE id = ?', account_id)?.address
  return address == null ? 'none' : address === '' ? 'unnamed' : address === w.address ? 'same' : 'other'
}
export type MayRead = {change_wallet?: boolean, trial_records?: boolean, start_over?: boolean}
function mayRead(tx: Tx, w: Wallet, account_id: string | null, q: MayRead): Link {
  const network = networkOf(tx), link = linkedTo(tx, w, account_id), before = walletOf(tx)
  if (network !== null && network !== w.setting) throw new Refusal('other_network', null, {network, wanted: w.setting})
  if (network === null && isTestNetwork(w.setting) && !q.trial_records && ['commitments', 'payments', 'reserves', 'budgets', 'holds', `balances WHERE status = 'ok'`].some(t => tx.get(`SELECT 1 FROM ${t} LIMIT 1`)) || network === null && isTestNetwork(w.setting) && !q.trial_records && tx.repeats().length) throw new Refusal('trial_or_real', 'trial_records')
  if (before && before !== w.address && !q.change_wallet) throw new Refusal('other_wallet', 'change_wallet')
  return link
}
// line: the line of the history with the attempt, so that it is known what happened after it. recent: the balance is from the last attempt.
export type Slot = {account_id: string | null, last: SeenBlock[], seen: Record<CoinName, number | null>, wait_ms: number, recent: boolean, ms: number, line: number}
// Which attempt a saved balance came from. An answer can be given minutes after the reading, when another attempt was made already.
const savedFrom = (tx: Tx, seq: number): number | null => { const r = tx.get(`SELECT state FROM changes WHERE entity = 'reading' AND kind = 'saved' AND entity_id = ?`, String(seq)); return r ? JSON.parse(r.state).attempt : null }
// The user confirmed that an earlier reading was wrong. What is saved of this coin from an attempt before that is compared with nothing any
// more: neither its block nor the blocks of its matches. The wallet it was read from is still known.
function outdated(tx: Tx, account_id: string | null): boolean {
  const over = tx.get(`SELECT max(json_extract(state, '$.attempt')) AS line FROM changes WHERE entity = 'reading' AND kind = 'saved' AND json_extract(state, '$.start_over')`)?.line ?? null, mine = over === null ? undefined : newestReading(tx, account_id)
  return mine !== undefined && (savedFrom(tx, mine.seq) ?? 0) < over
}
// Whether an endpoint names a block that cannot be: a higher number than that of an earlier reading or of a matched transfer, and an older
// time, or the other way round. Then nobody knows which block the balance is from, so nothing of it may be saved.
export function doesNotFit(tx: Tx, w: Wallet, {block, earlier}: Pick<Extract<Reading, {ok: true}>, 'block' | 'earlier'>): boolean {
  const mine = tx.all('SELECT id FROM accounts').map(a => a.id as string).filter(a => linkedTo(tx, w, a) === 'same' && !outdated(tx, a))
  const known = mine.flatMap(a => { const r = newestReading(tx, a); return [...(r ? [{block: r.block_number as string, hash: r.block_hash as string, time: r.block_time as string, final: r.finality === 'final'}] : []), ...matchedRows(tx, a).map(x => x.m)] })
  // What was replaced says nothing any more, unless it was final: that counts without asking the chain again.
  return known.some(x => (x.final || earlier[x.hash] !== false) && (BigInt(x.block) < BigInt(block.number) ? x.time > block.time : BigInt(x.block) > BigInt(block.number) && x.time < block.time))
}
export function beginReading(tx: Tx, w: Wallet, q: MayRead & {unit: CoinName}): Slot {
  const account_id = accountOf(tx, q.unit), book = tx.stored(), units = Object.keys(w.coins) as CoinName[]
  mayRead(tx, w, account_id, q)
  const last_try = tx.get(`SELECT seq, at FROM changes WHERE entity = 'reading' AND kind = 'begin' ORDER BY seq DESC LIMIT 1`), passed = last_try ? Math.abs(tx.ms - Date.parse(last_try.at)) : READ_EVERY_MS, mine = newestReading(tx, account_id)
  const seen = Object.fromEntries(units.map(u => { const a = accountOf(tx, u); return [u, a === null ? null : currentBalance(book, a)?.seq ?? null] })) as Slot['seen']
  // Both coins are read at one block and may both be saved from it, so everything is looked at that either of them needs: the block of its
  // last reading, and those of confirmed matches that were not final yet. Whoever starts over compares with nothing that was read before.
  const mine_all = q.start_over ? [] : units.map(u => accountOf(tx, u)).filter(a => a !== null && linkedTo(tx, w, a) === 'same' && !outdated(tx, a)) as string[]
  const last: SeenBlock[] = mine_all.flatMap(a => { const r = newestReading(tx, a); return r?.block_hash ? [{number: r.block_number as string, hash: r.block_hash as string}] : [] })
  for (const m of mine_all.flatMap(a => newestMatches(tx, a))) if (!last.some(b => b.hash === m.hash)) last.push({number: m.block, hash: m.hash})
  if (passed < READ_EVERY_MS) return {account_id, last, seen, ms: tx.ms, wait_ms: READ_EVERY_MS - passed, line: last_try!.seq, recent: linkedTo(tx, w, account_id) === 'same' && mine !== undefined && mine.seq === seen[q.unit] && savedFrom(tx, mine.seq) === last_try!.seq}
  const id = newId('try')
  tx.run(`INSERT INTO changes (entity, entity_id, revision, kind, state, agent, run_id, at) VALUES ('reading', ?, 1, 'begin', '{}', ?, ?, ?)`, id, tx.agent, tx.run_id, tx.now)
  if (account_id !== null) tx.insert('balances', {account_id, source: 'wallet', status: 'reading', amount: null, run_id: tx.run_id, recorded_at: tx.now})
  return {account_id, last, seen, ms: tx.ms, wait_ms: 0, recent: false, line: tx.get(`SELECT seq FROM changes WHERE entity = 'reading' AND entity_id = ?`, id)!.seq}
}
// A failed reading is kept beside the balance. It never takes its place.
export function readingFailed(tx: Tx, unit: CoinName, code: ReadFailure): string | null {
  const account_id = accountOf(tx, unit)
  if (account_id !== null) tx.insert('balances', {account_id, source: 'wallet', status: 'failed', amount: null, error_code: code, run_id: tx.run_id, recorded_at: tx.now})
  return account_id
}
// The reading worked, but it cannot be saved before the user has answered.
export function readingAsked(tx: Tx, unit: CoinName, line: number, ms: number): void {
  const account_id = accountOf(tx, unit)
  if (tx.get(`SELECT 1 FROM changes WHERE entity = 'reading' AND kind = 'begin' AND seq > ? LIMIT 1`, line)) return      // what became of a newer attempt is said
  if (account_id === null || tx.get('SELECT status FROM balances WHERE account_id = ? ORDER BY seq DESC LIMIT 1', account_id)?.status === 'asked') return
  tx.insert('balances', {account_id, source: 'wallet', status: 'asked', amount: null, run_id: tx.run_id, recorded_at: utc(ms)})
}
// What became of the newest attempt after the balance that counts. While a program is reading there is nothing to say yet.
type Later = {state: 'failed' | 'asked', at: string, reason: string}
function laterReading(tx: Tx, account_id: string, seq: number): Later | null {
  const r = tx.all(`SELECT status, error_code, recorded_at FROM balances WHERE account_id = ? AND status <> 'ok' AND seq > ? ORDER BY seq DESC LIMIT 2`, account_id, seq)
    .find(x => x.status !== 'reading' || Math.abs(tx.ms - Date.parse(x.recorded_at)) >= READ_EVERY_MS)
  return !r ? null : {state: r.status === 'asked' ? 'asked' : 'failed', at: r.recorded_at, reason: r.error_code ?? 'interrupted'}
}
export type SaveReading = MayRead & {unit: CoinName, reading: Extract<Reading, {ok: true}>, seen: number | null, line: number, payments: Record<string, Answer>, still_included?: boolean, correction?: boolean}
export function saveReading(tx: Tx, w: Wallet, q: SaveReading) {
  const account_id = ensureAccount(tx, q.unit), book = tx.stored(), last = currentBalance(book, account_id) as Row | null, link = mayRead(tx, w, account_id, q), start_over = q.start_over || outdated(tx, account_id), coin = q.reading.coins[q.unit], {block} = q.reading
  if (!coin.ok) throw new Error('a failed reading cannot be saved')
  if ((last?.seq ?? null) !== q.seen) throw new Refusal('reading_overtaken', 'reading_id')
  // A payment that was matched with a transfer is in the balance as soon as the block of that transfer is. If that block is gone, or it
  // cannot be seen whether it is, the payment is asked about like any other.
  const known: Record<string, 'yes' | 'no'> = {}, ended: string[] = [], stillThere = (hash: string) => hash === block.hash ? true : q.reading.earlier[hash]
  for (const p of tx.all(`SELECT id, external_ref FROM payments WHERE account_id = ? AND status = 'recorded' AND external_ref LIKE 'matched/%'`, account_id)) {
    const m = matchOf(p), there = !m ? null : m.final || stillThere(m.hash)
    // Confirmed after this reading was made: whether its transfer was there at that moment is not known, so a newer reading is needed.
    if (m && link === 'same' && stillThere(m.hash) === undefined && tx.get(`SELECT 1 FROM changes WHERE entity = 'payment' AND entity_id = ? AND kind = 'match' AND seq > ?`, p.id, q.line)) throw new Refusal('reading_overtaken', 'reading_id', {say: 'match_since_reading'})
    if (link === 'other' || there === false || m && (link !== 'same' || start_over)) ended.push(p.id)
    else if (m && link === 'same' && there === true) known[p.id] = BigInt(m.block) <= BigInt(block.number) ? 'yes' : 'no'
  }
  // A match can have been confirmed while the user was asked.
  if (!start_over && link === 'same' && doesNotFit(tx, w, q.reading)) throw new Refusal('reading_overtaken', 'reading_id', {say: 'match_since_reading'})
  const before = link === 'same' && !start_over && last?.source === 'wallet' && last.block_hash !== null ? last : null
  // The day of a payment is all that is known of it, but a block has an exact time. One that ends a day must not be taken for a whole day.
  const block_time = (block.time < tx.now ? block.time : tx.now).replace('T23:59:59Z', 'T23:59:58Z')
  const {balance, payments} = placeReading(book, {account_id, amount: coin.amount, now: tx.now, seen: q.seen, block_time, payments: q.payments, still_included: q.still_included, correction: q.correction, known,
    // A file does not say which wallet it was, so there what was paid from elsewhere is asked about as well.
    other_wallet: link === 'other' || link === 'unnamed', carried: before !== null && (before.finality === 'final' || stillThere(before.block_hash) === true)})
  if (link !== 'same') tx.change('accounts', account_id, linkOf(w, q.unit), 'link_wallet')
  const {seq} = tx.insert('balances', {account_id, source: 'wallet', status: 'ok', ...balance, block_number: block.number, block_hash: block.hash, block_time: block.time, finality: q.reading.finality, run_id: tx.run_id, recorded_at: tx.now})
  tx.run(`INSERT INTO changes (entity, entity_id, revision, kind, state, agent, run_id, at) VALUES ('reading', ?, 1, 'saved', ?, ?, ?, ?)`, String(seq), JSON.stringify({attempt: q.line, ...(q.start_over ? {start_over: true} : {})}), tx.agent, tx.run_id, tx.now)
  for (const id of ended) tx.change('payments', id, {external_ref: null}, 'unmatch')
  const unmatched = placeAnew(tx, payments, seq)
  // How much more left the wallet than the recorded payments can explain, also those in doubt. No figure depends on it.
  const found = book.payments.filter(p => p.account_id === account_id && p.status === 'recorded' && p.in_balance !== 'yes').filter(p => {
    const said = payments.find(x => x.id === p.id)
    return (said?.in_balance ?? p.in_balance) !== 'no' && !said?.paid_elsewhere
  }).reduce((a, p) => a + BigInt(p.amount), 0n)
  const fall = before ? BigInt(before.amount) - BigInt(coin.amount) - found : 0n
  return {account_id, fall: fall > 0n ? String(fall) : '0', ended, unmatched}
}
// Which payments the new balance contains, and which of them were not made from the wallet. Such a payment has no transfer: the answer
// names those that were matched with one until now. A mark that an older program has made meaningless goes with the new answer.
function placeAnew(tx: Tx, payments: Placed[], seq: number): string[] {
  const unmatched: string[] = []
  for (const {id, in_balance, paid_elsewhere} of payments) {
    const row = one(tx, 'payments', id)
    if (paid_elsewhere && matchedDay(row) !== null) unmatched.push(id)
    tx.change('payments', id, {in_balance, in_balance_seq: in_balance === 'yes' ? seq : null, ...(paid_elsewhere ? {external_ref: ELSEWHERE} : row.external_ref === ELSEWHERE && (paid_elsewhere === false || !paidElsewhere(row)) ? {external_ref: null} : {})}, 'amend')
  }
  return unmatched
}
export function setReserve(tx: Tx, q: {unit: string, amount: string | null}) {
  const account_id = ensureAccount(tx, q.unit)
  tx.insert('reserves', {account_id, amount: q.amount, run_id: tx.run_id, recorded_at: tx.now})
  return {account_id}
}

// ---- Payments
// The same payment told to two programs, or to one again later, would be counted twice. So it is asked whenever both may be from one day.
// If one of the two has no stated day, less than 24 hours between the reports is enough too; if both have none, only that counts.
// For a payment of a commitment a second entry lowers what is owed and shows too much money. A payment without a date may have been told
// late, so there every day of the week before the report counts as well, also if both have no date.
// The same day may be stated once in local time and once in UTC, or after midnight. So for a commitment neighbouring days count too, if
// less than 20 hours lie between the reports: a payment that is made every day is not asked about.
// Two payments that were each made with a hold of their own are two payments.
const nextTo = (a: string, b: string) => Math.abs(Date.parse(a.slice(0, 10)) - Date.parse(b.slice(0, 10))) <= DAY_MS
const alreadyRecorded = (tx: Tx, p: {account_id: string, commitment_id: string | null, amount: string, paid_at: string | null, hold_id: string | null}, week = p.commitment_id === null ? 0 : WEEK_MS): string | undefined =>
  tx.all(`SELECT id, paid_at, created_at FROM payments WHERE account_id = ? AND commitment_id IS ? AND amount = ? AND status = 'recorded' AND (? IS NULL OR hold_id IS NULL) ORDER BY rowid DESC`,
    p.account_id, p.commitment_id, p.amount, p.hold_id).find(x =>
      (x.paid_at !== null || p.paid_at !== null || p.commitment_id !== null) && mayBeOneDay(toldOn(x.paid_at, x.created_at, week), toldOn(p.paid_at, tx.now, week)) ||
      p.commitment_id !== null && x.paid_at !== null && p.paid_at !== null && tx.ms - Date.parse(x.created_at) < 20 * HOUR_MS && nextTo(x.paid_at, p.paid_at) ||
      (x.paid_at === null || p.paid_at === null) && recent(tx, x.created_at))?.id
export type SavePayment = Once & {unit: string | null, commitment_id: string | null, hold_id?: string | null, budget_id?: string | null, amount: string, paid_at: string | null, in_balance: Answer | null, seen: number | null, still_included?: boolean, said_date?: string}
export function savePayment(tx: Tx, q: SavePayment) {
  const hold = q.hold_id == null ? null : one(tx, 'holds', q.hold_id), named = q.commitment_id === null ? null : one(tx, 'commitments', q.commitment_id)
  const budget = q.budget_id == null ? null : one(tx, 'budgets', q.budget_id)
  const unit = oneUnit(q.unit, [...(hold ? [{field: 'unit', id: hold.id, unit: unitOf(tx, hold.account_id)}] : []), ...(named ? [{field: 'unit', id: named.id, unit: unitOf(tx, named.account_id)}] : []),
    ...(budget ? [{field: 'budget_id', id: budget.id, unit: budget.unit}] : [])])!
  const account_id: string = (hold ?? named)?.account_id ?? ensureAccount(tx, unit)
  // Of a hold it is known what it was for: its commitment, or the one it was turned into.
  const commitment_id: string | null = q.commitment_id ?? hold?.commitment_id ?? (hold?.state === 'converted' ? tx.get('SELECT id FROM commitments WHERE from_hold = ?', hold.id)?.id : null) ?? null
  // A hold that became a commitment is no hold of its own any more: its payments are payments of that commitment, whoever records them.
  const own_hold = hold && hold.state !== 'converted' ? hold.id as string : null
  let r: ReturnType<typeof recordPayment> | null = null
  const entry = commitment_id !== null && ruleOf(tx.repeats(), commitment_id) ? one(tx, 'commitments', commitment_id) : null
  const paid = hold && !q.separate ? tx.get(`SELECT * FROM payments WHERE hold_id = ? AND status = 'recorded'`, hold.id) : undefined
  if (paid && paid.amount !== q.amount) throw new Refusal('possible_repeat', 'separate', {say: 'hold_already_paid', id: paid.id})
  if (paid) return {account_id, repeated: true, payment: paid, conflicts: paid.conflict ? [paid.conflict as string] : [], commitment: paid.commitment_id ? one(tx, 'commitments', paid.commitment_id) : null, hold: heldRow(tx, hold!.id), like: [], bills: [], maybe: [], owed: null, in_all: '0'}
  // The number of the balance is no part of the comparison: a repeat may carry another. The date is taken as it was said, not as the clock filled it in.
  const {id, repeated} = once(tx, 'record_payment', q, [unit, q.commitment_id, q.amount, hold?.id ?? null, budget?.id ?? null, q.said_date ?? null], () => {
    if (commitment_id !== null) keepEntry(tx, commitment_id)
    const book = tx.stored(), last = currentBalance(book, account_id)
    r = recordPayment(book, {account_id, amount: q.amount, now: tx.now, seen: q.seen, in_balance: q.in_balance, paid_at: q.paid_at, commitment_id: q.commitment_id, hold_id: q.hold_id, budget_id: q.budget_id, separate: q.separate, still_included: q.still_included,
      ...(last?.as_of ? {balance_until: daysOf(last.as_of, last.recorded_at).last + 'T23:59:59Z'} : {})})
    if (r.already !== null) return {entity: 'payment', id: r.already}
    const {paid_elsewhere, ...paid} = r.payment
    const row = tx.insert('payments', {id: newId('pay'), account_id, ...paid, in_balance_seq: paid.in_balance === 'yes' ? q.seen : null, external_ref: paid_elsewhere ? ELSEWHERE : null,
      status: 'recorded', run_id: tx.run_id, revision: 1, created_at: tx.now})
    if (r.hold) tx.change('holds', r.hold.id, {state: r.hold.state}, 'settle')
    if (r.commitment) { const {id, kind, ...change} = r.commitment; settle(tx, id, change, kind) }
    return {entity: 'payment', id: row.id}
  }, () => {
    // The same from this same program a moment ago is asked about whatever the date.
    const near = tx.get(`SELECT id, created_at FROM payments WHERE run_id = ? AND account_id = ? AND commitment_id IS ? AND amount = ? AND hold_id IS ? AND (?6 IS NOT NULL OR ?5 IS NOT NULL OR budget_id IS ?7) AND status = 'recorded' ORDER BY rowid DESC LIMIT 1`,
      tx.run_id, account_id, commitment_id, q.amount, own_hold, commitment_id, budget?.id ?? null)
    if (near && Math.abs(tx.ms - Date.parse(near.created_at)) < REPEAT_MS) throw new Refusal('possible_repeat', 'separate', {id: near.id})
    return alreadyRecorded(tx, {account_id, commitment_id, amount: q.amount, paid_at: q.paid_at, hold_id: own_hold})
  })
  const payment = one(tx, 'payments', id), done = r as ReturnType<typeof recordPayment> | null, fresh = done !== null && done.already === null
  // Paid without naming a hold, although one for the same is still there: then the money is subtracted twice.
  const like = fresh && !hold ? tx.all(`SELECT id FROM holds WHERE account_id = ? AND commitment_id IS ? AND amount = ? AND state IN ('active', 'paying') ORDER BY rowid`, account_id, commitment_id, q.amount).map(x => x.id as string) : []
  return {account_id, repeated: repeated || !fresh, payment, conflicts: (fresh ? done.conflicts : payment.conflict ? [payment.conflict] : []) as string[], commitment: payment.commitment_id ? one(tx, 'commitments', payment.commitment_id) : null,
    hold: hold && heldRow(tx, hold.id), like, bills: fresh && payment.commitment_id === null ? openBills(tx, account_id, q.amount) : [],
    // Of a repeat: what was owed before this payment, because another amount than that is a question. And the open entries that a payment
    // without a commitment may be for, although the amount is another one.
    owed: fresh && entry?.status === 'open' ? entry.outstanding as string : null, in_all: paidInAll(tx, payment.commitment_id),
    maybe: fresh && payment.commitment_id === null ? mayBeFor(tx.filled(), tx.repeats(), account_id, q.amount).filter(c => c.outstanding !== q.amount) as Row[] : []}
}
// All that is recorded as paid for this commitment. After a part payment, only the sum can be the amount from now on.
const paidInAll = (tx: Tx, id: string | null): string => total(tx.all(`SELECT amount FROM payments WHERE commitment_id = ? AND status = 'recorded'`, id).map(p => p.amount))
// Several payments in one step, for somebody who was away: all of them are recorded or none. One answer says whether the balance contains them.
export type Caught = {commitment_id: string, amount?: string, paid_at: string | null, on_due_date: boolean}
// A day that was, as the moment of its end. The present day, wherever on earth it has begun, means now. Null: it has not come yet. The last
// second of a day stands for a day that has ended, so in that second the moment before it is taken.
export function endOfDay(day: string, now: string): string | null {
  const end = day + 'T23:59:59Z'
  return end <= now ? end : day <= new Date(Date.parse(now) + 14 * 3_600_000).toISOString().slice(0, 10) ? now.replace('T23:59:59Z', 'T23:59:58Z') : null
}
export function saveSeveral(tx: Tx, q: Once & {list: Caught[], in_balance: Answer | null, seen: number | null, still_included?: boolean, said: unknown}) {
  const rows = q.list.map(x => one(tx, 'commitments', x.commitment_id)), account_id = rows[0].account_id as string, unit = unitOf(tx, account_id)
  oneUnit(unit, rows.map(r => ({field: 'several', id: r.id, unit: unitOf(tx, r.account_id)})))
  const owed: Row[] = [], latest = new Map<string, Row>()      // entries of repeats of which another amount was paid than what was owed, and the latest entry of each repeat
  const {id, repeated} = once(tx, 'record_several', q, q.said, () => {
    const made: string[] = []
    q.list.forEach((x, i) => {
      const row = one(tx, 'commitments', x.commitment_id)
      if (row.status !== 'open') throw new Refusal('commitment_closed', 'several', {say: 'several_closed', commitment: row})
      const paid_at = x.on_due_date && row.due_at ? endOfDay(row.due_at.slice(0, 10), tx.now) : x.paid_at
      if (x.on_due_date && paid_at === null) throw new Refusal('future_date', 'several', {say: 'not_due_yet', commitment: row})
      const amount = x.amount ?? row.outstanding as string
      const twin = q.separate ? undefined : alreadyRecorded(tx, {account_id, commitment_id: row.id, amount, paid_at, hold_id: null})
      if (twin) throw new Refusal('possible_repeat', 'separate', {id: twin, elsewhere: true, several: true})
      if (ruleOf(tx.repeats(), row.id) && row.id > (latest.get(seriesOf(row.id))?.id ?? '')) latest.set(seriesOf(row.id), row)
      if (amount !== row.outstanding && ruleOf(tx.repeats(), row.id)) owed.push({id: row.id, label: row.label, due_at: row.due_at, amount, owed: row.outstanding})
      keepEntry(tx, row.id)
      const book = tx.stored(), last = currentBalance(book, account_id)
      const r = recordPayment(book, {account_id, amount, now: tx.now, seen: q.seen, in_balance: q.in_balance, paid_at, commitment_id: row.id, still_included: q.still_included,
        ...(last?.as_of ? {balance_until: daysOf(last.as_of, last.recorded_at).last + 'T23:59:59Z'} : {})})
      if (r.already !== null || !r.commitment) throw new Error('a payment of an open commitment was not taken')
      // Somebody holds money for it and may be about to pay. That is no case for a list.
      if (r.conflicts.length) throw new Refusal('commitment_held', 'several', {say: 'several_held', id: row.id, holds: holdsOn(book, row.id).map(h => h.id)})
      const {paid_elsewhere, ...paid} = r.payment, {id: c, kind, ...change} = r.commitment
      made.push(tx.insert('payments', {id: newId('pay'), account_id, ...paid, in_balance_seq: paid.in_balance === 'yes' ? q.seen : null, external_ref: paid_elsewhere ? ELSEWHERE : null, status: 'recorded', run_id: tx.run_id, revision: 1, created_at: tx.now}).id)
      settle(tx, c, change, kind)
    })
    return {entity: 'payments', id: made.join(',')}
  })
  const payments = id.split(',').map(p => one(tx, 'payments', p))
  return {account_id, repeated, payments, other: owed.map(x => ({...x, in_all: paidInAll(tx, x.id), next: latest.get(seriesOf(x.id))!.id === x.id ? nextAfter(tx, x.id) : null})) as (Row & {next: Next | null})[], commitments: payments.map(p => one(tx, 'commitments', p.commitment_id))}
}
export function voidPayment(tx: Tx, id: string) {
  const row = one(tx, 'payments', id)
  if (row.status === 'voided') return {account_id: row.account_id, repeated: true, counted: [] as Row[], in_doubt: [] as Row[], payment: row, balance_needed: false, had_hold: row.hold_id !== null, commitment: row.commitment_id ? one(tx, 'commitments', row.commitment_id) : null}
  let r: ReturnType<typeof undoPayment>
  try { r = undoPayment(tx.stored(), id) } catch (e) {
    if (e instanceof RuleError || !(e instanceof DomainError) || e.code !== 'amount_out_of_range') throw e
    throw new Refusal(e.code, 'payment_id', {say: 'undo_too_large', commitment: one(tx, 'commitments', row.commitment_id)})
  }
  // Undone, it belongs to no movement of a wallet any more.
  const {id: _, ...undone} = r.payment, payment = tx.change('payments', id, {...undone, external_ref: null}, 'void')
  if (r.commitment) { const {id, kind, ...change} = r.commitment; tx.change('commitments', id, change, kind) }
  const counted = recount(tx, r.payments), in_doubt = r.check_outstanding.map(p => one(tx, 'payments', p))
  return {account_id: row.account_id, repeated: false, counted, in_doubt, payment, balance_needed: r.balance_needed, had_hold: row.hold_id !== null, commitment: row.commitment_id ? one(tx, 'commitments', row.commitment_id) : null}
}

// ---- Payments beside the transfers of the wallet
// A confirmed match is kept with the payment: matched/DAY/TIME/BLOCK/HASH/TRANSACTION/LOG/AMOUNT/final or open. Nothing of it but the day leaves
// this computer. The amount is that of the whole transfer, so what is left of it is known without asking the network again.
export type Match = {time: string, block: string, hash: string, tx: string, log: string, amount: string, final: boolean}
const MATCH = /^matched\/([0-9]{4}-[0-9]{2}-[0-9]{2})\/([0-9]{2}:[0-9]{2}:[0-9]{2})\/([0-9]+)\/(0x[0-9a-f]{64})\/(0x[0-9a-f]{64})\/([0-9]+)\/([0-9]+)\/(final|open)$/
export const matchOf = (p: Row): Match | null => { const m = MATCH.exec(p.external_ref ?? ''); return m && {time: `${m[1]}T${m[2]}Z`, block: m[3], hash: m[4], tx: m[5], log: m[6], amount: m[7], final: m[8] === 'final'} }
const refOf = (m: Match) => MATCHED + [m.time.slice(0, 10), m.time.slice(11, 19), m.block, m.hash, m.tx, m.log, m.amount, m.final ? 'final' : 'open'].join('/')
const sameTransfer = (a: {tx: string, log: string}, b: {tx: string, log: string}) => a.tx === b.tx && a.log === b.log
function newestMatches(tx: Tx, account_id: string): Match[] {
  const open = new Map<string, Match>()
  for (const p of tx.all(`SELECT external_ref FROM payments WHERE account_id = ? AND status = 'recorded' AND external_ref LIKE 'matched/%/open' ORDER BY rowid DESC LIMIT 200`, account_id)) { const m = matchOf(p); if (m && open.size < 20) open.set(m.hash, m) }
  return [...open.values()]
}
const matchedRows = (tx: Tx, account_id: string) => tx.all(`SELECT * FROM payments WHERE account_id = ? AND status = 'recorded' AND external_ref LIKE 'matched/%' ORDER BY rowid`, account_id).flatMap(p => { const m = matchOf(p); return m ? [{p, m}] : [] })
const usedOf = (rows: {p: Row, m: Match}[], t: {tx: string, log: string}) => rows.filter(x => sameTransfer(x.m, t)).reduce((a, x) => a + BigInt(x.p.amount), 0n)

// Also once a minute, and written down before anything is sent. This is only a line in the history: no figure and no number changes.
// anchor: the reading that the balance is from. Only if its block is on the chain that the transfers are read from, their blocks can be compared.
export type Anchor = SeenBlock & {seq: number, final: boolean}
export function beginComparing(tx: Tx, w: Wallet, unit: CoinName): {account_id: string, wait_ms: number, ms: number, line: number, anchor: Anchor | null} {
  const account_id = accountOf(tx, unit), network = networkOf(tx)
  if (network !== null && network !== w.setting) throw new Refusal('other_network', null, {network, wanted: w.setting})
  const link = linkedTo(tx, w, account_id)
  if (account_id === null || link !== 'same') throw new Refusal(link === 'other' ? 'other_wallet_compared' : 'read_first', 'unit')
  const last = tx.get(`SELECT at FROM changes WHERE entity = 'comparison' ORDER BY seq DESC LIMIT 1`), passed = last ? Math.abs(tx.ms - Date.parse(last.at)) : READ_EVERY_MS
  const b = currentBalance(tx.stored(), account_id) as Row | null, anchor = b?.source === 'wallet' && b.block_hash ? {seq: b.seq, number: b.block_number, hash: b.block_hash, final: b.finality === 'final'} : null
  if (passed < READ_EVERY_MS) return {account_id, wait_ms: READ_EVERY_MS - passed, ms: tx.ms, line: 0, anchor}
  tx.run(`INSERT INTO changes (entity, entity_id, revision, kind, state, agent, run_id, at) VALUES ('comparison', ?, 1, 'begin', '{}', ?, ?, ?)`, newId('cmp'), tx.agent, tx.run_id, tx.now)
  return {account_id, wait_ms: 0, ms: tx.ms, line: tx.get('SELECT max(seq) AS n FROM changes')!.n, anchor}
}
export type Seen = Extract<Extract<Moved, {ok: true}>['read'], {status: 'ok'}>
export type Compared = Matching & {account_id: string, matched: {payment: Row, day: string}[], replaced: Row[], elsewhere: number, elsewhere_asked: number, not_read: string[], matched_outside: {payment: Row, day: string}[], rows: Map<string, Row>, left: Map<string, string>}
const keyOf = (t: {tx: string, log: number | string}) => `${t.tx}/${t.log}`
// read: the time that was read completely. It begins and ends as it was asked for, also if no block lies on that second.
// until: the end of the time that was asked about. If less was read, the payments of the rest are named in not_read: nothing is known about
// them. As everywhere, a payment belongs to the day that was stated for it. The day more or less counts only beside a transfer.
// matched_outside: confirmed before, but the transfer is not in the blocks that were read. It is named if its stated day or its transfer lies
// in the time asked about; without a stated day the transfer alone says when it was. elsewhere_asked: how many of `elsewhere` may be of that time.
export function comparePayments(tx: Tx, account_id: string, seen: Seen, read: Range, until: string): Compared {
  const rows = tx.all(`SELECT p.*, c.label AS label FROM payments p LEFT JOIN commitments c ON c.id = p.commitment_id WHERE p.account_id = ? AND p.status = 'recorded' ORDER BY p.rowid`, account_id)
  const matched = matchedRows(tx, account_id), inRange = (m: Match) => BigInt(m.block) >= BigInt(seen.from.block) && BigInt(m.block) <= BigInt(seen.to.block)
  const here = matched.filter(x => inRange(x.m)), stands = (m: Match) => seen.transfers.some(t => t.tx === m.tx && String(t.log) === m.log && t.hash === m.hash && t.amount === m.amount)
  const open = rows.filter(p => !paidElsewhere(p) && !matched.some(x => x.p.id === p.id))
  const left = new Map(seen.transfers.map(t => { const rest = BigInt(t.amount) - usedOf(matched, {tx: t.tx, log: String(t.log)}); return [keyOf(t), rest > 0n ? String(rest) : '0'] }))
  const list = open as Paid[], found = matchPayments(list, seen.transfers.map(t => ({id: keyOf(t), time: t.time, left: left.get(keyOf(t))!})), read)
  const named = new Set([...[...found.suggested, ...found.several, ...found.undecided].flatMap(x => x.payments), ...found.parts.map(x => x.payment)]), asked = (from: number, to = from) => from < Date.parse(until) && to >= Date.parse(read.from), stated = (p: Row) => asked(...timesOf(p as Paid).day)
  const day = (x: {p: Row, m: Match}) => ({payment: x.p, day: x.m.time.slice(0, 10)}), elsewhere = rows.filter(paidElsewhere)
  return {account_id, ...found, not_read: list.filter(p => !named.has(p.id) && timesOf(p).day[0] > Date.parse(read.to) && stated(p)).map(p => p.id),
    matched_outside: matched.filter(x => !here.includes(x) && (asked(Date.parse(x.m.time)) || x.p.paid_at !== null && stated(x.p))).map(day),
    matched: here.filter(x => stands(x.m)).map(day), replaced: here.filter(x => !stands(x.m)).map(x => x.p), elsewhere: elsewhere.length, elsewhere_asked: elsewhere.filter(stated).length, rows: new Map(rows.map(p => [p.id, p])), left}
}
// The user says that these payments are this transfer. Only then is it kept. The transfer comes from a list that this program read a
// moment ago; nobody can name one in words. If the balance was read from the wallet, the block says whether it contains the payments: but
// only if both blocks are known to be on one chain. Block numbers alone say nothing, because the last blocks can be replaced.
// compared: the reading that the balance was from when the transfers were read. anchor: the same, if its block was still there. head: their
// newest block. A reading after it contains every final transfer, but only if both its number and its time say that it was later, and it
// was begun after the comparison, `line`. Before that, no endpoint can have seen a later block: then its number and its time are wrong.
// Of a balance that was read after the transfers nobody has looked for the block. So what was saved about it and the payments stays.
export function confirmMatch(tx: Tx, w: Wallet, q: {account_id: string, payment_ids: string[], transfer: Seen['transfers'][number], compared: number | null, anchor: number | null, line: number, head: {number: string, time: string}}) {
  if (linkedTo(tx, w, q.account_id) !== 'same' || networkOf(tx) !== w.setting) throw new Refusal('other_wallet_compared', 'transfer_id')
  const {transfer: t} = q, match: Match = {time: t.time, block: t.block, hash: t.hash, tx: t.tx, log: String(t.log), amount: t.amount, final: t.finality === 'final'}
  const rows = q.payment_ids.map(id => one(tx, 'payments', id)), all = matchedRows(tx, q.account_id), same = (p: Row) => { const m = matchOf(p); return m !== null && sameTransfer(m, match) && m.hash === match.hash }
  for (const p of rows) {
    if (p.account_id !== q.account_id) throw new Refusal('match_other_currency', 'payment_ids', {id: p.id})
    if (p.status !== 'recorded') throw new Refusal('match_undone', 'payment_ids', {id: p.id})
    if (paidElsewhere(p)) throw new Refusal('match_elsewhere', 'payment_ids', {id: p.id})
    if (matchOf(p) && !same(p)) throw new Refusal('match_exists', 'payment_ids', {id: p.id})
  }
  const fresh = rows.filter(p => !same(p)), left = BigInt(t.amount) - usedOf(all, match), sum = fresh.reduce((a, p) => a + BigInt(p.amount), 0n)
  if (sum > left) throw new Refusal('match_too_large', 'payment_ids', {payments: fresh.map(p => p.id), left: String(left > 0n ? left : 0n)})
  const b = currentBalance(tx.stored(), q.account_id) as Row | null, at = b?.source === 'wallet' && b.block_number ? BigInt(b.block_number) : null, moved: string[] = [], unsure: string[] = []
  const after = at !== null && BigInt(t.block) <= at      // by the number, the balance contains the transfer. The time of its block has to say the same
  const differ = at !== null && (after ? b!.block_time < t.time : b!.block_time > t.time)
  const sure = at !== null && !differ && (b!.block_hash === t.hash || q.anchor === b!.seq || match.final && (savedFrom(tx, b!.seq) ?? 0) > q.line && at > BigInt(q.head.number) && b!.block_time >= q.head.time)
  // Not compared with this balance. Read after the transfer: what the user said stays. Read before it: only a "no" can stay.
  const apart = at !== null && !sure && !differ && q.compared !== b!.seq && b!.block_hash !== t.hash, newer = apart && after && BigInt(t.block) < at!, before = apart && !after
  for (const p of fresh) {
    const in_balance = at === null || newer || before && p.in_balance === 'no' ? p.in_balance : !sure ? 'unknown' : after ? 'yes' : 'no'
    if (at !== null && !sure && in_balance === 'unknown' && !newer) unsure.push(p.id); else if (in_balance !== p.in_balance) moved.push(p.id)
    tx.change('payments', p.id, {external_ref: refOf(match), ...(in_balance === p.in_balance ? {} : {in_balance, in_balance_seq: in_balance === 'yes' ? b!.seq : null})}, 'match')
  }
  return {account_id: q.account_id, repeated: !fresh.length, payments: q.payment_ids.map(id => one(tx, 'payments', id)), moved, unsure, newer: newer && fresh.length > 0, kept: before ? fresh.filter(p => !unsure.includes(p.id)).map(p => p.id) : [], why: differ ? 'differ' as const : before ? 'before' as const : 'gone' as const, left: String(left - sum)}
}
// The way back. What the block said about the payment goes with it, so until the user or a new reading says more it is doubtful.
export function takeBackMatch(tx: Tx, ids: string[]) {
  const rows = ids.map(id => one(tx, 'payments', id)), account_id = rows[0].account_id as string, b = currentBalance(tx.stored(), account_id) as Row | null
  if (rows.some(p => p.account_id !== account_id)) throw new Refusal('match_other_currency', 'payment_ids')
  const had = rows.filter(p => p.status === 'recorded' && matchedDay(p) !== null), doubtful: string[] = []
  for (const p of had) {
    const unknown = b?.source === 'wallet'          // also after a file was opened, where only the day of the match is known
    if (unknown) doubtful.push(p.id)
    tx.change('payments', p.id, {external_ref: null, ...(unknown ? {in_balance: 'unknown', in_balance_seq: null} : {})}, 'unmatch')
  }
  return {account_id, repeated: !had.length, payments: ids.map(id => one(tx, 'payments', id)), doubtful}
}

// ---- Budgets
export function addBudget(tx: Tx, q: Once & {unit: string, amount: string, period: string, label: string | null}) {
  const account_id = ensureAccount(tx, q.unit)
  const {id, repeated} = once(tx, 'set_budget', q, [q.unit, q.amount, q.period, q.label], () => {
    if (tx.get(`SELECT count(*) AS n FROM budgets WHERE status = 'open'`)!.n >= MAX_BUDGETS) throw new Refusal('too_many_budgets')
    return {entity: 'budget', id: tx.insert('budgets', {id: newId('bud'), unit: q.unit, account_id: null, label: q.label, limit_amount: q.amount, period: q.period, status: 'open', revision: 1, created_at: tx.now}).id}
  }, () => {
    // Several agents share one budget, so a second one of the same name is usually the same one told twice.
    const twin = tx.get(`SELECT id FROM budgets WHERE unit = ? AND period = ? AND label IS ? AND status = 'open' ORDER BY rowid DESC LIMIT 1`, q.unit, q.period, q.label)
    if (twin) throw new Refusal('possible_repeat', 'separate', {say: 'budget_exists', entity: 'budget', id: twin.id})
    return undefined
  })
  return {account_id, repeated, budget: one(tx, 'budgets', id)}
}
export function changeBudget(tx: Tx, q: {id: string, revision: number, amount?: string, label?: string | null, status?: string}) {
  const row = one(tx, 'budgets', q.id), account_id = ensureAccount(tx, row.unit)
  if (row.revision !== q.revision) throw new Refusal('stale_revision', 'revision', {say: 'stale_budget', budget: row})
  if (q.status === 'open' && row.status !== 'open' && tx.get(`SELECT count(*) AS n FROM budgets WHERE status = 'open'`)!.n >= MAX_BUDGETS) throw new Refusal('too_many_budgets')
  const patch = Object.fromEntries(Object.entries({limit_amount: q.amount, label: q.label, status: q.status}).filter(([k, v]) => v !== undefined && row[k] !== v))
  const forget = q.label !== undefined && row.label !== null && row.label !== q.label
  if (forget) tx.run('UPDATE requests SET body_sha256 = ? WHERE entity_id = ?', NO_HASH, q.id)
  return {account_id, budget: Object.keys(patch).length ? tx.change('budgets', q.id, patch, Object.keys(patch).join() === 'label' ? 'label' : 'amend') : row, forget: forget || q.label === null}
}
// A budget with what is used in each period. `at`: the period a change was about.
export type Touched = {id: string, at?: string | null}
export type BudgetView = Row & {periods: {month: string | null, used: string, left: string, over: string}[]}
export function budgetViews(tx: Tx, book: Book, rows: Row[], keep: (budget: Row, use: {month: string | null, over: boolean}) => boolean = () => true): BudgetView[] {
  return rows.map(b => ({...b, periods: budgetPeriods(book, b.id, tx.now).map(p => budgetUse(book, b.id, p, '0', tx.now)).filter(u => keep(b, {month: u.month, over: u.verdict !== 'fits'}))
    .map(u => ({month: u.month, used: u.used, left: u.left, over: u.shortfall}))})) as BudgetView[]
}
// What an answer shows of the budgets of one currency: those the call was about, and beside them every one that is exceeded now or later.
function budgetsFor(tx: Tx, book: Book, unit: string, touched: Touched[], all: boolean): BudgetView[] {
  const rows = tx.all('SELECT * FROM budgets WHERE unit = ? ORDER BY rowid', unit), present = tx.now.slice(0, 7), about = (id: string) => touched.filter(t => t.id === id)
  return budgetViews(tx, book, rows.filter(b => b.status === 'open' || about(b.id).length), (b, {month, over}) => {
    const named = about(b.id), dated = named.some(t => t.at && t.at !== 'undated')
    return named.some(t => t.at === month) || month === null && (named.length > 0 || all || over) || month === present && (all || named.length > 0 && !dated) || over && (named.length > 0 || month! >= present)
  }).filter(b => b.periods.length)
}
export function listBudgets(tx: Tx, q: {unit: string | null, status: string | null}) {
  const rows = tx.all('SELECT * FROM budgets WHERE (?1 IS NULL OR unit = ?1) AND (?2 IS NULL OR status = ?2) ORDER BY unit, rowid', q.unit, q.status)
  return budgetViews(tx, tx.book(), rows)
}

// ---- Money on hold
// The run of a hold that came with a records file. Nobody here made it.
const FROM_FILE = 'file_'
const ENDS = {active: 'active', paying: 'paying', settled: 'paid', converted: 'committed', released: 'released', expired: 'expired'} as Record<string, string>
// A hold as an answer shows it: with the time left, and whether it was made by this same program run.
export const holdNow = (tx: Tx, h: Row) => { const left = timeLeft(h as HoldRow, tx.up); return {...h, unit: unitOf(tx, h.account_id), shown: ENDS[h.state], minutes_left: h.state === 'active' ? Math.floor(left / 60_000) : null,
  ends_about: h.state === 'active' ? utc(tx.ms + left) : null, own: h.run_id === tx.run_id, from_file: h.run_id.startsWith(FROM_FILE)} as Row }
const heldRow = (tx: Tx, id: string) => holdNow(tx, one(tx, 'holds', id))
// The other live holds for the same commitment, as an answer shows them.
// Payments recorded for an open commitment that do not count fully for it. Only records from before that rule have them. Nothing is
// changed there without a word, but whoever is about to pay has to know.
const leftOut = (tx: Tx, commitment_id: string | null): Row[] => commitment_id === null || one(tx, 'commitments', commitment_id).status !== 'open' ? [] : notCounted(tx.stored(), commitment_id) as Row[]
const beside = (tx: Tx, commitment_id: string | null, except: string | null = null): Row[] => commitment_id === null ? [] : holdsOn(tx.stored(), commitment_id).filter(h => h.id !== except).map(h => holdNow(tx, h as Row))
const budgetOfHold = (tx: Tx, h: Row): Touched[] => { const from = h.commitment_id ? one(tx, 'commitments', h.commitment_id) : h; return from.budget_id ? [{id: from.budget_id, at: from.budget_period}] : [] }

// Money that goes out without naming a commitment may be for one that is saved, or for something that another agent pays or has paid.
// Nothing links them, so the amount and the label are compared: with commitments that are open or were paid within the last 7 days, with
// payments recorded in that time and with live holds. The same amount and label is a question, the same amount alone a remark.
// Money held for a commitment is compared as well, but only with payments and holds that name none: the others are counted by their ID.
// `whole`: what a commitment was in all, if a part of it is paid.
const lately = (tx: Tx, p: Row) => tx.ms - Date.parse(p.created_at) < WEEK_MS
export type Alike = {kind: 'commitment' | 'payment' | 'hold', row: Row, label: string | null, named: boolean, whole: string | null}
// Labels that look the same are the same: forms of one letter, capitals and spaces of any kind make no difference. What is saved stays as typed.
const word = (label: string) => label.normalize('NFKC').replace(/\s+/g, ' ').trim().toLowerCase()
function alike(tx: Tx, hold: Row, new_label: string | null = null): Alike[] {
  // With the entries of repeats, also those that do not count yet: a payment made early is the same payment.
  const {counted, coming} = tx.filled(), book = {...tx.stored(), commitments: [...counted, ...coming]} as unknown as Record<'commitments' | 'payments' | 'holds', Row[]>, mine = (x: Row) => x.account_id === hold.account_id
  const label = (list: Row[], id: string | null) => list.find(x => x.id === id)?.label ?? null
  const own: string | null = hold.commitment_id, words = [hold.label, new_label, label(book.commitments, own)].filter(x => x !== null).map(word), other = (x: Row) => own === null || x.commitment_id === null
  const paid = book.payments.filter(p => mine(p) && p.status === 'recorded' && other(p))
  // The newest payments first: only the first of a long list are shown, and of these the user may not know yet.
  const rows = [
    ...paid.filter(p => p.amount === hold.amount && lately(tx, p)).reverse().map(row => ({kind: 'payment' as const, row, label: label(book.commitments, row.commitment_id) ?? label(book.holds, row.hold_id), whole: null})),
    ...(own !== null ? [] : book.commitments.filter(mine)).flatMap(row => { const its = paid.filter(p => p.commitment_id === row.id), whole = total([row.outstanding, ...its.map(p => p.covered ?? '0')])
      return (row.status === 'open' || row.status === 'settled' && its.some(p => lately(tx, p))) && [row.outstanding, whole].includes(hold.amount) ? [{kind: 'commitment' as const, row, label: row.label as string | null, whole: whole === row.outstanding ? null : whole}] : [] }),
    ...book.holds.filter(h => mine(h) && h.id !== hold.id && other(h) && h.amount === hold.amount && (h.state === 'active' || h.state === 'paying')).map(h => ({kind: 'hold' as const, row: holdNow(tx, h), label: h.label ?? label(book.commitments, h.commitment_id), whole: null}))]
    .map(x => ({...x, named: x.label !== null && words.includes(word(x.label))}))
  return [...rows.filter(x => x.named), ...rows.filter(x => !x.named)]
}
// Open commitments of just this amount, so that the agent can name the one that is meant.
function openBills(tx: Tx, account_id: string, amount: string): Row[] {
  const {counted, coming} = tx.filled(), due = (c: Entry) => c.due_at ?? '~'
  return [...counted, ...coming].filter(c => c.account_id === account_id && c.outstanding === amount && c.status === 'open').sort((a, b) => due(a) < due(b) ? -1 : due(a) > due(b) ? 1 : 0)
}

export type HoldFunds = Once & Asked & {ttl_ms: number, label: string | null}
// Check and hold in one step. What does not fit is not held, and the answer is the same as that of a check.
export function holdFunds(tx: Tx, q: HoldFunds) {
  const {unit, commitment, account_id} = asked(tx, q)
  if (account_id === null) return {...keepCheck(tx, q, unit, null, commitment, null), hold: null, repeated: false}
  clockMustBeRight(tx, account_id)
  let decision: Decision | null = null, book: Book
  const {id, repeated} = once(tx, 'hold_funds', q, [unit, q.commitment_id, q.budget_id, q.amount, q.budget_only, q.label], () => {
    book = tx.book([q.commitment_id])
    const planned = planHold(book, {account_id, amount: q.amount, now: tx.now, commitment_id: q.commitment_id, budget_id: q.budget_id, budget_only: q.budget_only, ttl_ms: q.ttl_ms, separate: q.separate}, tx.up)
    decision = planned.decision
    if (!planned.hold) return null
    if (q.commitment_id !== null) keepEntry(tx, q.commitment_id)
    return {entity: 'hold', id: tx.insert('holds', {id: newId('hld'), ...planned.hold, label: q.label, run_id: tx.run_id, revision: 1, created_at: tx.now}).id}
  })
  const hold = id === null ? null : heldRow(tx, id)
  if (!repeated) return {...keepCheck(tx, q, unit, account_id, commitment, decision, id), hold, repeated}
  // What became of the hold since, because "nothing new was held" must not lead to a second payment.
  return {unit, account_id, decision: null, commitment, hold, repeated, beside: [], left_out: [], bills: [], coming: [] as Coming[], paid: tx.get(`SELECT 1 FROM payments WHERE hold_id = ? AND status = 'recorded'`, id) !== undefined,
    made: hold!.state === 'converted' ? tx.get('SELECT id FROM commitments WHERE from_hold = ?', id)?.id as string : null, view: view(tx, account_id, tx.filled(), budgetOfHold(tx, hold!))}
}
const shownHold = (tx: Tx, id: string, more: Row = {}) => { const hold = heldRow(tx, id); return {account_id: hold.account_id as string, hold, touched: budgetOfHold(tx, hold), ...more} as {account_id: string, hold: Row, touched: Touched[]} & Row }
// A file is a copy: the payment may have been made since, or the same hold may be in use where the file came from.
function mayBeElsewhere(tx: Tx, row: Row, same: Alike[] = []) {
  if (row.run_id.startsWith(FROM_FILE)) throw new Refusal('hold_from_file', 'not_paid', {id: row.id, alike: same, opened: tx.get(`SELECT at FROM changes WHERE entity = 'hold' AND entity_id = ? ORDER BY seq LIMIT 1`, row.id)!.at})
}
export function beginPayment(tx: Tx, q: {id: string, request_key: string, pay_anyway?: boolean, not_paid?: boolean}) {
  const row = one(tx, 'holds', q.id)
  // The same key from another program run is no proof that it is the same payer: agents choose alike.
  if (row.state === 'paying' && tx.get(`SELECT run_id FROM changes WHERE entity = 'hold' AND entity_id = ? AND kind = 'start_payment' ORDER BY seq DESC LIMIT 1`, q.id)?.run_id !== tx.run_id) throw new RuleError('already_started', 'hold_id', [q.id])
  clockMustBeRight(tx, row.account_id)
  const book = tx.book(), r = startPayment(book, q.id, q.request_key, {now: tx.now, anyway: q.pay_anyway})
  const same = alike(tx, row), left_out = leftOut(tx, row.commitment_id)
  if (!r.repeat && !q.not_paid) {
    mayBeElsewhere(tx, row, same)
    if (left_out.length) throw new Refusal('payment_left_out', 'not_paid', {id: q.id, payments: left_out.map(p => p.id), alike: same})
    if (same.some(x => x.named)) throw new Refusal('maybe_the_same', 'not_paid', {id: q.id, alike: same})
  }
  if (r.change) tx.change('holds', q.id, r.change, 'start_payment')
  // The answer of the user was given for what was saved then. So everything alike is shown again, and what came since with it.
  return shownHold(tx, q.id, {repeated: r.repeat, foreign: row.run_id !== tx.run_id, again: r.again, beside: beside(tx, row.commitment_id, q.id), left_out, alike: same})
}
export const lookAgain = (tx: Tx, id: string) => checkAgain(tx.book(), id, tx.now)
export function prolongHold(tx: Tx, q: {id: string, ttl_ms: number}) {
  one(tx, 'holds', q.id)
  const change = extendHold(tx.stored(), q.id, q.ttl_ms, tx.up)
  tx.change('holds', q.id, change, 'extend')
  return shownHold(tx, q.id, {longer: change.left_ms > q.ttl_ms})
}
export function endHold(tx: Tx, q: {id: string, not_paid?: boolean, other_agent?: boolean, remove_label?: boolean}) {
  const row = one(tx, 'holds', q.id), only_label = q.remove_label === true && (row.state === 'settled' || row.state === 'converted')
  const r = only_label ? {repeat: true, change: null} : releaseHold(tx.stored(), q.id, {run_id: tx.run_id, not_paid: q.not_paid, other_run: q.other_agent})
  if (r.change) tx.change('holds', q.id, r.change, 'release')
  if (q.remove_label && row.label !== null) { tx.change('holds', q.id, {label: null}, 'label'); tx.run('UPDATE requests SET body_sha256 = ? WHERE entity_id = ?', NO_HASH, q.id) }
  return shownHold(tx, q.id, {repeated: r.repeat, forget: q.remove_label === true})
}
// The hold names what was made of it, so a repeat finds the commitment.
export function holdToCommitment(tx: Tx, q: {id: string, due_at: string | null, category: string, label: string | null, not_paid?: boolean}) {
  const row = one(tx, 'holds', q.id), made = row.state === 'converted' ? tx.get('SELECT * FROM commitments WHERE from_hold = ?', q.id) : undefined
  if (made) return shownHold(tx, q.id, {repeated: true, commitment: made, touched: made.budget_id ? [{id: made.budget_id, at: made.budget_period}] : []})
  const r = commitHold(tx.stored(), q.id, q.due_at)
  if (!q.not_paid) {
    // The question that start_payment would have asked: later the new commitment is named by its ID, and nobody would ask it again.
    const same = alike(tx, row, q.label)
    mayBeElsewhere(tx, row, same)
    if (same.some(x => x.named)) throw new Refusal('maybe_the_same', 'not_paid', {say: 'commit_the_same', id: q.id, alike: same})
  }
  // The text moves with the money, so that it stands in one place only and can be removed there.
  tx.change('holds', q.id, {state: r.hold.state, label: null}, 'convert')
  if (row.label !== null) tx.run('UPDATE requests SET body_sha256 = ? WHERE entity_id = ?', NO_HASH, q.id)
  const commitment = tx.insert('commitments', {id: newId('obl'), category: q.category, label: q.label ?? row.label, ...r.commitment, source_ns: null, source_id: null, revision: 1, created_at: tx.now})
  return shownHold(tx, q.id, {repeated: false, commitment, forget: row.label !== null, touched: commitment.budget_id ? [{id: commitment.budget_id, at: commitment.budget_period}] : []})
}
export function listHolds(tx: Tx, q: {unit: string | null, status: 'live' | 'ended' | 'all', skip: number, limit: number}) {
  const live = (h: {state: string}) => h.state === 'active' || h.state === 'paying', texts = new Map(tx.all('SELECT h.id, h.label, h.agent, h.created_at, c.label AS commitment_label, c.status AS commitment_status FROM holds h LEFT JOIN commitments c ON c.id = h.commitment_id').map(x => [x.id, x]))
  const unit = new Map(tx.all('SELECT id, unit FROM accounts').map(a => [a.id, a.unit]))
  // As they are at this moment, which may be later than what is stored.
  const rows = tx.stored().holds.filter(h => (q.unit === null || unit.get(h.account_id) === q.unit) && (q.status === 'all' || live(h) === (q.status === 'live'))).reverse()
  const book = tx.stored(), others = (h: HoldRow) => live(h) && h.commitment_id !== null && holdsOn(book, h.commitment_id).length > 1
  return {total: rows.length, rows: rows.slice(q.skip, q.skip + q.limit).map(h => holdNow(tx, {...h, ...texts.get(h.id), live: live(h), shared: others(h)}))}
}

// ---- Reading
export type View = ReturnType<typeof view>
// One account with everything an answer needs. Four periods that do not overlap, and those without a date.
export function view(tx: Tx, account_id: string, filled: Filled = tx.filled(), touched: Touched[] = [], all = false) {
  const {book} = filled, p = position(book, account_id, tx.now), week = schedule(book, account_id, tx.now, 7)
  const balance_needed = book.payments.some(x => x.account_id === account_id && x.status === 'voided' && x.in_balance === 'yes')      // the balance contains a payment that was undone
  const reading = p.balance?.source === 'wallet' ? newestReading(tx, account_id)! : null, attempt = laterReading(tx, account_id, p.balance?.seq ?? 0), account = tx.get('SELECT chain_id, address FROM accounts WHERE id = ?', account_id)!, newest = walletOf(tx)
  return {position: p, open: Object.keys(week.groups).length, as_of: tx.now, balance_needed, reading, failed: attempt?.state === 'failed' ? attempt : null, asked: attempt?.state === 'asked' ? attempt : null, network: networkOfChain(account.chain_id) as Network | null,
    old_wallet: reading !== null && !!account.address && !!newest && account.address !== newest,         // the other coin was read from another wallet since
    budgets: budgetsFor(tx, book, p.unit, touched, all), started: startedInDoubt(book, account_id).map(h => ({id: h.id, amount: h.amount})),
    schedule: periodsOf(tx, book, account_id), repeats: tx.repeats().some(r => r.account_id === account_id) ? aheadOf(tx, account_id, filled, {left: p.available, left_at_most: p.available_at_most, missing: p.missing}) : null}
}
function periodsOf(tx: Tx, book: Book, account_id: string) {
  const week = schedule(book, account_id, tx.now, 7), later = schedule({...book, commitments: book.commitments.filter(c => week.groups[c.id] === 'due_later')}, account_id, tx.now, 30)
  return {overdue: week.overdue, due_in_days_0_to_7: week.due_within, due_in_days_8_to_30: later.due_within, due_after_day_30: later.due_later, without_due_date: week.undated}
}
// Somebody may have changed an entry that is due in many years, and then every due date up to it is still to come. An answer lists the next ones
// of each repeat and, after them, those that somebody acted on, and says how many are left out. The sums always contain all of them.
const LISTED_AHEAD = 12, LISTED_CHANGED = 24
export function shortened<T extends {id: string, stored: boolean, due_at: string}>(coming: readonly T[]): {list: T[], left_out: number, until: string} {
  const seen = new Map<string, number>(), changed = new Map<string, number>(), next = (of: Map<string, number>, id: string) => { const n = (of.get(id) ?? 0) + 1; of.set(id, n); return n }
  const list = coming.filter(c => next(seen, seriesOf(c.id)) <= LISTED_AHEAD || c.stored && next(changed, seriesOf(c.id)) <= LISTED_CHANGED)
  return {list, left_out: coming.length - list.length, until: coming.reduce((a, c) => c.due_at > a ? c.due_at : a, '').slice(0, 10)}
}
// What an answer says about the repeats of an account: what is still to come and does not count yet, whether that is covered as well, and
// which entries are overdue. left: what is available now, or after the payment that is asked about.
export function aheadOf(tx: Tx, account_id: string, {book, counted, coming}: Filled, q: {left: string | null, left_at_most?: string | null, missing: readonly string[]}) {
  const behind = clockIsBehind(tx, account_id), rules = tx.repeats(), series = new Map<string, string>()
  for (const r of tx.all('SELECT id FROM repeats ORDER BY rowid')) if (!series.has(seriesOf(r.id))) series.set(seriesOf(r.id), r.id)
  return {projection: project(coming, account_id, tx.now, behind ? {left: null, missing: ['clock']} : q), behind, nameOf: (id: string) => series.get(seriesOf(id))!,
    later: periodsOf(tx, {...book, commitments: coming}, account_id), overdue: overdue({counted}, rules, tx.now).filter(c => c.account_id === account_id)}
}
export type Ahead = ReturnType<typeof aheadOf>
export const views = (tx: Tx, unit: string | null) => {
  const filled = tx.filled()
  return tx.all(`SELECT id FROM accounts WHERE status = 'open' AND (? IS NULL OR unit = ?) ORDER BY unit, rowid`, unit, unit).map(a => view(tx, a.id, filled, [], true))
}
// What a decision says about the money, and what about the budget. Only what is new spending counts for the budget and the account.
export function sides(d: Decision) {
  const fails = (x: {verdict: string} | null) => x?.verdict === 'does_not_fit', spends = d.commitment === null || d.commitment.extra !== '0'
  const account = spends && fails(d.account), cash = fails(d.cash)
  return {budget: spends && fails(d.budget), money: account || cash,
    // The side that an answer quotes. If the commitment itself could be paid and only the part above it does not fit, that is the
    // account: the other side has no shortfall.
    quoted: account && !cash ? d.account : d.cash ?? d.account}
}
export type Asked = {unit: string | null, commitment_id: string | null, budget_id: string | null, budget_only: boolean, amount: string}
// Which currency a question is about, and its account. A question never creates one.
function asked(tx: Tx, q: Pick<Asked, 'unit' | 'commitment_id' | 'budget_id'>) {
  const commitment = q.commitment_id === null ? null : one(tx, 'commitments', q.commitment_id), budget = q.budget_id === null ? null : one(tx, 'budgets', q.budget_id)
  const unit = oneUnit(q.unit, [...(commitment ? [{field: 'unit', id: commitment.id, unit: unitOf(tx, commitment.account_id)}] : []), ...(budget ? [{field: 'budget_id', id: budget.id, unit: budget.unit}] : [])])!
  return {unit, commitment, account_id: commitment ? commitment.account_id as string : accountOf(tx, unit)}
}
// Every check is kept as it was, figures only, also the one that a hold was made with.
function keepCheck(tx: Tx, q: Asked, unit: string, account_id: string | null, commitment: Row | null, decision: Decision | null, hold_id: string | null = null) {
  const p = decision?.position, use = decision?.budget
  const result = {missing: decision ? decision.missing : ['balance', 'reserve'], balance: p?.balance?.amount ?? null, balance_number: p?.balance?.seq ?? null, reserve: p?.reserve ?? null,
    committed: p?.committed ?? null, available: p?.available ?? null, after: decision?.account?.after ?? null, shortfall: decision ? sides(decision).quoted?.shortfall ?? null : null,
    ...(p && p.held !== '0' ? {held: p.held} : {}), ...(use ? {budget: {month: use.month, limit: use.limit, used: use.used, after: use.after}} : {}), ...(q.budget_only ? {budget_only: true} : {})} as Row
  // An entry of a repeat that no row stands for: a question makes none, so the check cannot be linked to it. Its ID is kept with the figures.
  const linked = q.commitment_id !== null && tx.get('SELECT 1 FROM commitments WHERE id = ?', q.commitment_id) !== undefined
  if (q.commitment_id !== null && !linked) result.commitment_id = q.commitment_id
  tx.run('INSERT INTO checks (at, agent, run_id, unit, account_id, commitment_id, budget_id, hold_id, amount, verdict, rules, after_change, result) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, (SELECT coalesce(max(seq), 0) FROM changes), ?)',
    tx.now, tx.agent, tx.run_id, unit, account_id, linked ? q.commitment_id : null, use?.budget_id ?? q.budget_id, hold_id, q.amount, decision?.verdict ?? 'unknown', RULES, JSON.stringify(result))
  tx.run('DELETE FROM checks WHERE id <= (SELECT max(id) FROM checks) - ?', KEPT_CHECKS)
  return {unit, account_id, decision, commitment, bills: account_id === null || q.commitment_id !== null ? [] : openBills(tx, account_id, q.amount), beside: beside(tx, q.commitment_id, hold_id), left_out: leftOut(tx, q.commitment_id), budget: use ? one(tx, 'budgets', use.budget_id) : null,
    // After the payment that was asked about, with what is still to come beside it. The entry that it pays is not to come any more.
    ahead: account_id === null || !tx.repeats().some(r => r.account_id === account_id) ? null : aheadOf(tx, account_id, tx.filled([q.commitment_id]), {left: decision?.account?.after ?? null, left_at_most: decision?.account?.after_at_most ?? null, missing: decision?.missing.length ? decision.missing : p?.missing ?? []}),
    view: account_id === null ? null : view(tx, account_id, tx.filled(), use ? [{id: use.budget_id, at: use.month ?? use.period}] : [])}
}
export function check(tx: Tx, q: Asked) {
  const {unit, commitment, account_id} = asked(tx, q)
  clockMustBeRight(tx, account_id)
  const decision = account_id === null ? null : decide(tx.book([q.commitment_id]), {account_id, amount: q.amount, now: tx.now, commitment_id: q.commitment_id, budget_id: q.budget_id, budget_only: q.budget_only})
  return keepCheck(tx, q, unit, account_id, commitment, decision)
}
// ---- What if
export type WhatIf = {unit: string | null, commitment_id: string | null, change: LocalChange | null, payment: string | null}
// One change tried on a copy of the records, and one more payment beside it. Nothing is written, not even the question.
// What a saved record would refuse is refused here too, so that a what-if never shows a state that cannot be reached.
export function whatIf(tx: Tx, q: WhatIf) {
  const {unit, commitment, account_id} = asked(tx, {unit: q.unit, commitment_id: q.commitment_id, budget_id: null})
  if (account_id === null) return {unit, commitment, before: null, after: null, payment: null, holds: [], ahead: null}
  clockMustBeRight(tx, account_id)
  // The change is tried on the stored rows, with the entry it is about beside them. Only then is it worked out which entries of repeats count.
  const rules = tx.repeats(), stored = tx.stored(), book: Book = commitment?.calculated ? {...stored, commitments: [...stored.commitments, commitment as unknown as Entry]} : stored
  const c = q.change, holds = commitment ? beside(tx, commitment.id, '') : [], held = holds.map(h => h.id), without = (v: ReturnType<typeof view>) => ({...v, budgets: []})
  const before = without(view(tx, account_id)), budgets = book.budgets.some(b => b.unit === unit && b.status === 'open')
  if (commitment && commitment.status !== 'open') throw new RuleError('commitment_closed', 'commitment_id', [commitment.id])
  if (c?.kind === 'cancel') try { closeCommitment(book, c.id, 'cancelled') } catch (e) {
    if (e instanceof RuleError && e.code === 'commitment_held') throw new Refusal('commitment_held', 'commitment_id', {say: 'whatif_cancel_held', id: c.id, holds: held})      // a question is no reason to release a hold
    throw e
  }
  if (c?.kind === 'move_due_date') amendCommitment(book, c.id, {due_at: c.due_at})
  if (c?.kind === 'pay' && BigInt(c.amount) > BigInt(commitment!.outstanding)) throw new Refusal('more_than_open', 'amount', {id: c.id})
  try {
    const r = simulateLocal({book, account_id, now: tx.now, notice: ''}, [...(c ? [c] : []), ...(q.payment === null ? [] : [{kind: 'proposal' as const, amount: q.payment}])])
    if (!rules.length) return {unit, commitment, before, after: without(view(tx, account_id, {...tx.filled(), book: r.book})), payment: r.proposal, budgets, holds, ahead: null}
    const filled = withRepeats(r.book, rules, tx.now), after = without(view(tx, account_id, filled)), d = q.payment === null ? null : decide(filled.book, {account_id, amount: q.payment, now: tx.now})
    const payment = d && {amount: d.amount, verdict: d.verdict, after: d.account?.after ?? null, after_at_most: d.account?.after_at_most ?? null, shortfall: d.account?.shortfall ?? null}, p = after.position
    return {unit, commitment, before, after, payment, budgets, holds, ahead: after.repeats && (d ? aheadOf(tx, account_id, filled, {left: d.account?.after ?? null, left_at_most: d.account?.after_at_most ?? null, missing: d.missing.length ? d.missing : p.missing}) : after.repeats)}
  } catch (e) {
    if (!(e instanceof ScenarioError)) throw e
    if (e.code === 'baseline_unavailable') return {unit, commitment, before, after: null, payment: null, budgets, holds, ahead: null}
    if (e.code === 'commitment_held') throw new Refusal('commitment_held', 'commitment_id', {say: 'whatif_held', id: q.commitment_id, holds: held})
    if (e.code === 'negative_balance') throw new Refusal('below_zero', 'amount')
    if (e.code === 'invalid_amount') throw new Refusal('amount_out_of_range', 'amount')      // only the size is left: everything else was read before
    throw e
  }
}
// One repeat with what is to be known about it. Its ID is that of its first rule and stays, its revision is the newest of all its rules.
export type RepeatView = {id: string, revision: number, unit: string, amount: string, label: string | null, every_months: number, day: number, month: number, category: string, budget_id: string | null, last: string | null, days_before: number,
  next: Next | null, then: Next[], changes: {month: string, amount: string, day: number, label: string | null}[], ended: boolean}
export function repeatViews(tx: Tx, unit: string | null = null, series: string | null = null, ended = false): RepeatView[] {
  if (!tx.get(`SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'repeats'`)) return []
  const rows = tx.all(`SELECT r.*, a.unit FROM repeats r JOIN accounts a ON a.id = r.account_id WHERE (?1 IS NULL OR a.unit = ?1) ORDER BY r.rowid`, unit), present = tx.now.slice(0, 7)
  const ids = [...new Set(rows.map(r => seriesOf(r.id)))].filter(x => series === null || x === series)
  return ids.flatMap(x => {
    const all = rows.filter(r => seriesOf(r.id) === x), on = all.filter(r => r.status === 'running').sort((a, b) => a.first < b.first ? -1 : 1), of = on.length ? on : all
    if (!on.length && series === null && !ended) return []
    // The rule that holds now: the one of the next open entry, but none that is over already.
    const [next = null, ...then] = openOnes(tx, on as Repeat[], 3), month = next !== null && monthIn(next.id)! > present ? monthIn(next.id)! : present
    const now = of.filter(r => r.first <= month).pop() ?? of[0]
    return [{id: all[0].id, revision: Math.max(...all.map(r => r.revision)), unit: now.unit, amount: now.amount, label: now.label, every_months: now.every_months, day: now.day, month: Number(now.first.slice(5)), category: now.category, budget_id: now.budget_id, days_before: now.days_before,
      last: of[of.length - 1].last, next, then, changes: on.filter(r => r.first > now.first).map(r => ({month: r.first, amount: r.amount, day: r.day, label: r.label})), ended: !on.length}]
  })
}
export function listCommitments(tx: Tx, q: {unit: string | null, status: string | null, skip: number, limit: number}): {total: number, closed: number, rows: Row[], coming: Row[], left_out: number, until: string, repeats: RepeatView[], ended: number, behind: boolean} {
  const rules = tx.repeats(), every = repeatViews(tx, q.unit, null, true), of = {behind: [...new Set(every.map(r => r.unit))].some(u => clockIsBehind(tx, accountOf(tx, u))), repeats: every.filter(r => !r.ended || q.status === null), ended: every.filter(r => r.ended).length}
  if (rules.length) {
    const {counted, coming} = tx.filled(), unit = new Map(tx.all('SELECT id, unit FROM accounts').map(a => [a.id, a.unit as string])), budget = new Map(tx.all('SELECT id, label FROM budgets').map(b => [b.id, b.label]))
    const full = (c: Entry): Row => { const r = ruleOf(rules, c.id); return {...c, unit: unit.get(c.account_id), budget_label: budget.get(c.budget_id!) ?? null, ...(r ? {repeats_every: r.every_months} : {})} }, mine = (c: Row) => q.unit === null || c.unit === q.unit
    const order = (a: Row, b: Row) => a.unit !== b.unit ? a.unit < b.unit ? -1 : 1 : (a.due_at ?? '~') < (b.due_at ?? '~') ? -1 : (a.due_at ?? '~') > (b.due_at ?? '~') ? 1 : 0
    const all = counted.map(full).filter(mine), rows = all.filter(c => q.status === null || c.status === q.status).sort(order)
    const ahead = shortened(q.status === null || q.status === 'open' ? coming.filter(c => q.unit === null || unit.get(c.account_id) === q.unit) : [])
    return {total: rows.length, closed: all.filter(c => c.status !== 'open').length, rows: rows.slice(q.skip, q.skip + q.limit), coming: ahead.list.map(c => ({...full(c), counts_from: c.counts_from})), left_out: ahead.left_out, until: ahead.until, ...of}
  }
  const where = `FROM commitments c JOIN accounts a ON a.id = c.account_id WHERE (?1 IS NULL OR a.unit = ?1) AND (?2 IS NULL OR c.status = ?2)`
  return {total: tx.get(`SELECT count(*) AS n ${where}`, q.unit, q.status)!.n as number, closed: tx.get(`SELECT count(*) AS n ${where} AND c.status <> 'open'`, q.unit, null)!.n as number,
    rows: tx.all(`SELECT c.*, a.unit, (SELECT label FROM budgets b WHERE b.id = c.budget_id) AS budget_label ${where} ORDER BY a.unit, c.due_at IS NULL, c.due_at, c.rowid LIMIT ?3 OFFSET ?4`, q.unit, q.status, q.limit, q.skip), coming: [], left_out: 0, until: '', ...of}
}
export function listPayments(tx: Tx, q: {commitment_id: string | null, unit: string | null, status: string | null, skip: number, limit: number}) {
  if (q.commitment_id !== null) one(tx, 'commitments', q.commitment_id)
  const where = `FROM payments p JOIN accounts a ON a.id = p.account_id LEFT JOIN commitments c ON c.id = p.commitment_id WHERE (?1 IS NULL OR p.commitment_id = ?1) AND (?2 IS NULL OR p.status = ?2) AND (?3 IS NULL OR a.unit = ?3)`
  return {total: tx.get(`SELECT count(*) AS n ${where}`, q.commitment_id, q.status, q.unit)!.n as number,
    rows: tx.all(`SELECT p.*, a.unit, c.label, c.due_at, EXISTS (SELECT 1 FROM balances b WHERE b.account_id = p.account_id AND b.status = 'ok') AS balance_saved ${where} ORDER BY p.rowid DESC LIMIT ?4 OFFSET ?5`, q.commitment_id, q.status, q.unit, q.limit, q.skip)}
}
export const listChecks = (tx: Tx, limit: number) => tx.all('SELECT * FROM checks ORDER BY id DESC LIMIT ?', limit)
export function info(tx: Tx) {
  const count = (sql: string) => tx.get(`SELECT count(*) AS n FROM ${sql}`)!.n as number
  const {workspace_id, created_at} = tx.get('SELECT workspace_id, created_at FROM meta')!
  return {workspace_id, created_at, network: networkOf(tx), format: tx.get('PRAGMA user_version')!.user_version as number, units: tx.all('SELECT DISTINCT unit FROM accounts ORDER BY unit').map(r => r.unit as string),
    commitments: count('commitments'), payments: count('payments'), checks: count('checks'), budgets: count('budgets'), repeats: new Set(tx.repeats().map(r => seriesOf(r.id))).size, holds: tx.stored().holds.filter(h => h.state === 'active' || h.state === 'paying').length}
}

// ---- The records file
// Accounts beside the usual one of a unit, and closed ones, cannot be reached by these tools, so a file with them is refused.
// left_out: a part of other records. It is opened only if the caller says that this is known.
const SUPPORTED = FEATURES.filter(f => f !== 'closed_accounts' && f !== 'several_accounts_in_one_unit')
// A match that the user confirmed is kept as matched/DAY. What stands behind the day stays here. From a file only the day is known.
const MATCHED = 'matched/', OURS = /^(elsewhere|matched\/[0-9]{4}-[0-9]{2}-[0-9]{2}(\/.*)?)$/
export const matchedDay = (p: Row): string | null => p.status !== 'recorded' ? null : /^matched\/([0-9]{4}-[0-9]{2}-[0-9]{2})(\/|$)/.exec(p.external_ref ?? '')?.[1] ?? null
// unit: only this currency, with everything that belongs to it. Nothing is linked across two currencies, so nothing has to be divided. The file
// then names the other currencies that are saved here, without a figure.
export function exportRecords(tx: Tx, unit: string | null = null) {
  const accounts = tx.all('SELECT id, unit FROM accounts ORDER BY rowid'), mine = new Set(accounts.filter(a => unit === null || a.unit === unit).map(a => a.id))
  if (unit !== null && !mine.size) throw new Refusal('nothing_in_unit', 'unit')
  const left_out = [...new Set(accounts.filter(a => !mine.has(a.id)).map(a => a.unit as string))].sort()
  const pick = (table: string) => tx.all(`SELECT * FROM ${table} ORDER BY rowid`).filter(r => table === 'budgets' ? unit === null || r.unit === unit : mine.has(table === 'accounts' ? r.id : r.account_id)), {workspace_id} = tx.get('SELECT workspace_id FROM meta')!
  const without = (row: Row, ...names: string[]) => Object.fromEntries(Object.entries(row).filter(([k]) => !names.includes(k)))
  const newest = (table: string, account_id: string, more = '') => tx.get(`SELECT * FROM ${table} WHERE account_id = ? ${more} ORDER BY seq DESC LIMIT 1`, account_id)
  // Everything a row holds is handed over, also what the file has no place for: the writer then refuses it by name.
  // Left out on purpose: the address of a wallet, the block a balance was read at, and the transaction of a payment. An address is private,
  // and the others lead to it. The file says the network, the time of the block, and which payments were matched or paid from elsewhere.
  // Holds that have ended are history, as earlier balances and checks are. Nothing that counts hangs on them. The caller says how many.
  const all = tx.stored().holds.filter(h => mine.has(h.account_id)), ended = all.filter(h => h.state !== 'active' && h.state !== 'paying').length, texts = new Map(pick('holds').map(h => [h.id, h]))
  const network = networkOf(tx), newest_seq = (account_id: string) => newest('balances', account_id, `AND status = 'ok'`)?.seq ?? 0
  const live = all.filter(h => h.state === 'active' || h.state === 'paying').map(h => ({...without(h, 'boot_id', 'up_ms', 'paying_key', 'paying_after', 'run_id', 'agent'), label: texts.get(h.id)!.label,
    left_ms: h.state === 'active' ? timeLeft(h, tx.up) : h.left_ms, newer_balance: h.state === 'paying' && newest_seq(h.account_id) > h.paying_after!}))
  const file = {
    format: RECORDS_FORMAT, version: RECORDS_VERSION, scale: RECORDS_SCALE, workspace_id,
    revision: tx.get('SELECT revision FROM meta')!.revision, saved_at: tx.now, ...(left_out.length ? {left_out} : {}), ...(isTestNetwork(network) && !pick('accounts').some(a => a.address !== null) ? {trial_network: network} : {}),
    accounts: pick('accounts').map(a => {
      const b = newest('balances', a.id, `AND status = 'ok'`), r = newest('reserves', a.id)
      const later = b?.source === 'wallet' ? laterReading(tx, a.id, b.seq) : null        // a reading that waits for an answer did not fail
      return {...without(a, 'chain_id', 'address', 'asset_ref', 'asset_decimals'), is_default: a.is_default === 1, ...(a.address === null ? {} : {network: networkOfChain(a.chain_id), wallet_unit: a.unit}),
        ...(later?.state === 'failed' ? {failed_reading: {at: later.at, reason: later.reason}} : {}),
        balance: b ? {amount: b.amount, as_of: b.as_of, recorded_at: b.recorded_at, ...(b.source === 'typed' ? {} : {source: b.source})} : null, reserve: r && r.amount !== null ? {amount: r.amount, recorded_at: r.recorded_at} : null}
    }),
    commitments: pick('commitments').map(c => without(c, 'from_hold')), payments: pick('payments').map(p => ({...without(p, 'in_balance_seq', 'agent', 'run_id', 'hold_id', ...(OURS.test(p.external_ref ?? '') ? ['external_ref'] : [])), ...(paidElsewhere(p) ? {paid_elsewhere: true} : matchedDay(p) ? {match: {day: matchedDay(p)}} : {})})), budgets: pick('budgets'), holds: live, repeats: tx.repeats().filter(r => mine.has(r.account_id))
  }
  const written = writeRecords(file as unknown as Records, tx.now)
  if (!written.ok) throw new Refusal(written.code === 'unsupported' ? 'export_unsupported' : 'export_failed', null, {reason: written.code, place: written.field, names: written.names})
  return {...written, contents: counted(written.contents, file as unknown as Records), ended_holds: ended}
}
// A repeat that was changed has several rules in the file. For a person it is one.
const counted = <T extends {repeats?: number}>(contents: T, {repeats}: Records): T => repeats ? {...contents, repeats: new Set(repeats.map(r => seriesOf(r.id))).size} : contents
export function importRecords(tx: Tx, text: string, one_currency_only = false) {
  if (tx.get(`SELECT 1 FROM changes WHERE entity NOT IN ('reading', 'comparison') LIMIT 1`)) throw new Refusal('workspace_not_empty')     // an attempt saved nothing
  const read = readRecords(text, {supports: SUPPORTED}, tx.now)
  if (!read.ok) throw new Refusal('file_refused', 'path', {reason: read.code, place: read.field, names: read.names})
  const {records} = read, {left_out} = read.contents
  if (left_out && !one_currency_only) throw new Refusal('part_of_records', 'one_currency_only', {left_out, unit: read.contents.units[0]})
  if (new Set((records.repeats ?? []).map(r => seriesOf(r.id))).size > MAX_REPEATS) throw new Refusal('too_many_repeats', 'path', {say: 'too_many_in_file'})
  const seqs = new Map<string, number>()
  for (const {balance, reserve, is_default, network, wallet_unit, failed_reading, ...a} of records.accounts) {
    // The file says the network but not the wallet. So the network is kept, and the next reading asks about the payments.
    const chain = WALLET_NETWORKS.find(n => n.setting === network), coin = chain?.coins[a.unit as CoinName]
    tx.insert('accounts', {...a, is_default: 1, ...(chain && coin ? {chain_id: chain.chainId, address: '', asset_ref: coin.contract?.toLowerCase() ?? 'native', asset_decimals: coin.decimals} : {})})
    if (balance) seqs.set(a.id, tx.insert('balances', {account_id: a.id, source: 'typed', status: 'ok', ...balance, agent: null, run_id: tx.run_id}).seq)
    if (failed_reading) tx.insert('balances', {account_id: a.id, source: 'wallet', status: 'failed', amount: null, error_code: failed_reading.reason, agent: null, run_id: tx.run_id, recorded_at: failed_reading.at})
    if (reserve) tx.insert('reserves', {account_id: a.id, ...reserve, agent: null, run_id: tx.run_id})
  }
  if (records.trial_network) tx.run(`INSERT INTO changes (entity, entity_id, revision, kind, state, agent, run_id, at) VALUES ('network', ?, 1, 'trial', '{}', ?, ?, ?)`, records.trial_network, tx.agent, tx.run_id, tx.now)
  for (const b of records.budgets ?? []) tx.insert('budgets', b)
  for (const c of records.commitments) tx.insert('commitments', {budget_id: null, budget_period: null, ...c, from_hold: null, source_ns: null, source_id: null})
  for (const {match, paid_elsewhere, ...p} of records.payments) tx.insert('payments', {budget_id: null, budget_period: null, ...p, hold_id: null, external_ref: paid_elsewhere ? ELSEWHERE : match ? MATCHED + match.day : null, agent: null, run_id: tx.run_id,
    in_balance_seq: p.in_balance === 'yes' ? seqs.get(p.account_id) ?? null : null})
  for (const r of records.repeats ?? []) tx.insert('repeats', {...r, counts_from: r.counts_from ?? null, budget_id: r.budget_id ?? null, status: 'running'})
  // The file was saved at a time that has not come here yet. That is kept as a line, because it says that this clock may be behind.
  if (records.repeats && records.saved_at > tx.now) tx.run(`INSERT INTO changes (entity, entity_id, revision, kind, state, agent, run_id, at) VALUES ('file', ?, 1, 'opened', '{}', ?, ?, ?)`, newId('opn'), tx.agent, tx.run_id, records.saved_at)
  // A hold goes on with the time it had left when the file was made. It belongs to nobody who runs now, and nobody can repeat the start of its payment.
  const from = newId('file')
  for (const {newer_balance, ...h} of records.holds ?? []) tx.insert('holds', {...h, agent: null, boot_id: tx.up.boot_id, up_ms: tx.up.up_ms, run_id: from,
    paying_key: h.state === 'paying' ? newId('key') : null, paying_after: h.state === 'paying' ? newer_balance ? 0 : seqs.get(h.account_id) ?? 0 : null})
  // It is the same workspace, so it keeps its name and its number. The next change counts on from there. A part is not that workspace: what is
  // saved from here on is complete for this one, and must not pass for the records that the part came from.
  if (!left_out) { tx.run('UPDATE meta SET workspace_id = ?', records.workspace_id); tx.revision.set = records.revision }
  return {...counted(read.contents, records), saved_at: records.saved_at}
}
