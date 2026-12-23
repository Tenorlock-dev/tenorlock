// What the tools do with the workspace: each function is the work of one transaction. The rules come from src/claims.ts,
// the records file from src/records.ts. Nothing is calculated or decided here; this file reads rows and writes decisions.
import { createHash } from 'node:crypto'
import { RULES, RuleError, amendCommitment, closeCommitment, commitmentBudget, decide, placeBalance, position, recordPayment, schedule, undoPayment,
  type Book, type InBalance, type NewBalance } from '../claims.ts'
import { DomainError } from '../core.ts'
import { FEATURES, RECORDS_FORMAT, RECORDS_SCALE, RECORDS_VERSION, readRecords, writeRecords, type Records } from '../records.ts'
import { NO_HASH, newId, type Row, type Tx } from './store.ts'

// A refusal of this file. `info` holds rows the caller needs to do better.
export class Refusal extends Error {
  code: string
  field: string | null
  info: Row
  constructor(code: string, field: string | null = null, info: Row = {}) { super(code); this.code = code; this.field = field; this.info = info }
}
const REPEAT_MS = 10 * 60_000, KEPT_CHECKS = 5000

export type Once = {request_key?: string, separate?: boolean}
export const accountOf = (tx: Tx, unit: string): string | null => tx.get(`SELECT id FROM accounts WHERE unit = ? AND is_default = 1 AND status = 'open'`, unit)?.id ?? null
const ensureAccount = (tx: Tx, unit: string): string => accountOf(tx, unit)
  ?? tx.insert('accounts', {id: newId('acc'), unit, label: null, is_default: 1, status: 'open', revision: 1, created_at: tx.now}).id
const one = (tx: Tx, table: 'commitments' | 'payments', id: string): Row => {
  const row = tx.get(`SELECT * FROM ${table} WHERE id = ?`, id)
  if (!row) throw new RuleError('not_found', table === 'commitments' ? 'commitment_id' : 'payment_id', [id])
  return row
}

// A call that makes something new happens once. The key names what was made, so a repeat is answered with its present
// state. Without a key, the same call twice within ten minutes by this same program is taken for a repeat, and refused
// with what it made. `before` looks for the same thing told to another program or at another time.
function once(tx: Tx, op: string, q: Once, body: unknown, make: () => {entity: string, id: string}, before: () => string | undefined = () => undefined): {id: string, repeated: boolean} {
  const sha = createHash('sha256').update(op + '\n' + JSON.stringify(body)).digest('hex')
  const known = q.request_key === undefined ? undefined : tx.get('SELECT * FROM requests WHERE request_key = ?', q.request_key)
  if (known) {
    if (known.op !== op || (known.body_sha256 !== sha && known.body_sha256 !== NO_HASH)) throw new Refusal('request_key_reused', 'request_key')
    return {id: known.entity_id, repeated: true}
  }
  if (!q.separate) {
    // An undone payment is no twin: undoing and recording again is the way to correct one.
    const twin = tx.get(`SELECT entity, entity_id, at FROM requests WHERE run_id = ? AND body_sha256 = ?
      AND NOT EXISTS (SELECT 1 FROM payments WHERE id = entity_id AND status = 'voided') ORDER BY rowid DESC LIMIT 1`, tx.run_id, sha)
    if (twin && Math.abs(tx.ms - Date.parse(twin.at)) < REPEAT_MS) throw new Refusal('possible_repeat', 'separate', {entity: twin.entity, id: twin.entity_id})
    const other = before()
    if (other) throw new Refusal('possible_repeat', 'separate', {id: other, elsewhere: true})
  }
  const {entity, id} = make()
  tx.run('INSERT INTO requests (request_key, op, body_sha256, entity, entity_id, run_id, at) VALUES (?, ?, ?, ?, ?, ?, ?)', q.request_key ?? newId('auto'), op, sha, entity, id, tx.run_id, tx.now)
  return {id, repeated: false}
}

// ---- Commitments
export function addCommitment(tx: Tx, q: Once & {unit: string, amount: string, due_at: string | null, category: string, label: string | null}) {
  const account_id = ensureAccount(tx, q.unit)
  const {id, repeated} = once(tx, 'add_commitment', q, [q.unit, q.amount, q.due_at, q.category, q.label], () => {
    const row = tx.insert('commitments', {id: newId('obl'), account_id, category: q.category, status: 'open', outstanding: q.amount, due_at: q.due_at, label: q.label,
      ...commitmentBudget(tx.book(), account_id, null, q.due_at), from_hold: null, source_ns: null, source_id: null, revision: 1, created_at: tx.now})
    return {entity: 'commitment', id: row.id}
  })
  return {account_id, repeated, commitment: one(tx, 'commitments', id)}
}
const current = (tx: Tx, id: string, revision: number) => {
  const row = one(tx, 'commitments', id)
  if (row.revision !== revision) throw new Refusal('stale_revision', 'revision', {commitment: row})
  return row
}
export function updateCommitment(tx: Tx, q: {id: string, revision: number, amount?: string, due_at?: string | null, label?: string | null}) {
  const row = current(tx, q.id, q.revision)
  // Taking away a text changes no figure, so it is possible in every state. Everything else needs an open commitment.
  const only_label = q.label === null && q.amount === undefined && q.due_at === undefined
  if (!only_label && row.status !== 'open') throw new Refusal('commitment_closed', 'commitment_id', {say: 'closed_label', commitment: row})
  const {id, kind, ...next} = only_label ? {id: q.id, kind: 'label'} : amendCommitment(tx.book(), q.id, {outstanding: q.amount, due_at: q.due_at})
  const patch = Object.fromEntries(Object.entries({...next, ...(q.label === undefined ? {} : {label: q.label})}).filter(([k, v]) => row[k] !== v))
  if (!Object.keys(patch).length) return {account_id: row.account_id, commitment: row, forget: q.label === null}      // a backup may still hold it
  const commitment = tx.change('commitments', id, patch, Object.keys(patch).join() === 'label' ? 'label' : kind)
  const forget = 'label' in patch && row.label !== null
  if (forget) tx.run(`UPDATE requests SET body_sha256 = ? WHERE entity = 'commitment' AND entity_id = ?`, NO_HASH, id)      // a short text can be guessed from its hash
  return {account_id: row.account_id, commitment, forget}
}
export function endCommitment(tx: Tx, q: {id: string, revision: number, to: 'cancelled' | 'open'}) {
  const row = current(tx, q.id, q.revision), {id, kind, ...change} = closeCommitment(tx.book(), q.id, q.to)
  return {account_id: row.account_id, commitment: tx.change('commitments', id, change, kind)}
}

// ---- Balance and reserve
const day = (time: string) => time.slice(0, 10)
export type SetBalance = Pick<NewBalance, 'amount' | 'seen' | 'as_of' | 'still_included' | 'correction'> & {unit: string, payments: Record<string, InBalance>, request_key?: string}
export function setBalance(tx: Tx, q: SetBalance) {
  const account_id = ensureAccount(tx, q.unit)
  // The number of the balance seen is no part of the comparison: by the time of a repeat it is out of date.
  const {id, repeated} = once(tx, 'set_balance', {request_key: q.request_key, separate: true}, [q.unit, q.amount, Object.entries(q.payments).sort()], () => {
    const book = tx.book(), placed = placeBalance(book, {...q, account_id, now: tx.now})
    // Only the day is known. If a payment that was in the old balance was made on the same day, nobody knows which came first.
    if (q.as_of !== null && !q.still_included && !q.correction) {
      const same = book.payments.filter(p => p.account_id === account_id && p.status === 'recorded' && p.in_balance === 'yes' && !Object.hasOwn(q.payments, p.id) && day(p.paid_at ?? p.created_at) === day(q.as_of!))
      if (same.length) throw new RuleError('confirm_included', 'still_included', same.map(p => p.id))
    }
    const {seq} = tx.insert('balances', {account_id, source: 'typed', status: 'ok', ...placed.balance, run_id: tx.run_id, recorded_at: tx.now})
    for (const p of placed.payments) tx.change('payments', p.id, {in_balance: p.in_balance, in_balance_seq: p.in_balance === 'yes' ? seq : null}, 'amend')
    return {entity: 'balance', id: String(seq)}
  })
  return {account_id, repeated, balance_number: Number(id)}
}
export function setReserve(tx: Tx, q: {unit: string, amount: string | null}) {
  const account_id = ensureAccount(tx, q.unit)
  tx.insert('reserves', {account_id, amount: q.amount, run_id: tx.run_id, recorded_at: tx.now})
  return {account_id}
}

// ---- Payments
// The same payment told to two programs, or to one again later, would be counted twice. Without a stated day, the day of recording stands for it;
// and if one of the two has no stated day, it is also enough that both were told on the same day.
// A stated day that had not ended in UTC was saved as the present time. In the east that day may already have been the next one.
const mayBe = (paid_at: string | null, told: string) => paid_at === null ? [day(told)] : paid_at.endsWith('T23:59:59Z') ? [day(paid_at)]
  : [day(paid_at), day(new Date(Date.parse(paid_at) + 14 * 3_600_000).toISOString())]
const alreadyRecorded = (tx: Tx, p: {account_id: string, commitment_id: string | null, amount: string, paid_at: string | null}): string | undefined =>
  tx.all(`SELECT id, paid_at, created_at FROM payments WHERE account_id = ? AND commitment_id IS ? AND amount = ? AND status = 'recorded' ORDER BY rowid DESC`,
    p.account_id, p.commitment_id, p.amount).find(x => mayBe(x.paid_at, x.created_at).some(d => mayBe(p.paid_at, tx.now).includes(d)) ||
      ((x.paid_at === null || p.paid_at === null) && day(x.created_at) === day(tx.now)))?.id
export function savePayment(tx: Tx, q: Once & {unit: string | null, commitment_id: string | null, amount: string, paid_at: string | null, in_balance: InBalance | null, seen: number | null}) {
  const commitment = q.commitment_id === null ? null : one(tx, 'commitments', q.commitment_id)
  const unit = commitment ? tx.get('SELECT unit FROM accounts WHERE id = ?', commitment.account_id)!.unit : q.unit
  if (q.unit !== null && q.unit !== unit) throw new RuleError('mixed_units', 'unit', [q.commitment_id!])
  const account_id: string = commitment ? commitment.account_id : ensureAccount(tx, unit)
  let conflict: string | null = null
  // The number of the balance and a date filled in by the clock are no part of the comparison: a repeat may carry others.
  const {id, repeated} = once(tx, 'record_payment', q, [unit, q.commitment_id, q.amount], () => {
    const r = recordPayment(tx.book(), {account_id, amount: q.amount, now: tx.now, seen: q.seen, in_balance: q.in_balance, paid_at: q.paid_at, commitment_id: q.commitment_id})
    if (r.already !== null) return {entity: 'payment', id: r.already}
    const row = tx.insert('payments', {id: newId('pay'), account_id, ...r.payment, in_balance_seq: r.payment.in_balance === 'yes' ? q.seen : null, external_ref: null,
      status: 'recorded', run_id: tx.run_id, revision: 1, created_at: tx.now})
    if (r.commitment) { const {id, kind, ...change} = r.commitment; tx.change('commitments', id, change, kind) }
    conflict = r.payment.conflict
    return {entity: 'payment', id: row.id}
  }, () => alreadyRecorded(tx, {account_id, commitment_id: q.commitment_id, amount: q.amount, paid_at: q.paid_at}))
  const payment = one(tx, 'payments', id)
  return {account_id, repeated, payment, conflict: conflict ?? payment.conflict, commitment: payment.commitment_id ? one(tx, 'commitments', payment.commitment_id) : null}
}
export function voidPayment(tx: Tx, id: string) {
  const row = one(tx, 'payments', id)
  if (row.status === 'voided') return {account_id: row.account_id, repeated: true, payment: row, balance_needed: false, commitment: row.commitment_id ? one(tx, 'commitments', row.commitment_id) : null}
  let r: ReturnType<typeof undoPayment>
  try { r = undoPayment(tx.book(), id) } catch (e) {
    if (e instanceof RuleError || !(e instanceof DomainError) || e.code !== 'amount_out_of_range') throw e
    throw new Refusal(e.code, 'payment_id', {say: 'undo_too_large', commitment: one(tx, 'commitments', row.commitment_id)})
  }
  const payment = tx.change('payments', id, {status: r.payment.status}, 'void')
  if (r.commitment) { const {id, kind, ...change} = r.commitment; tx.change('commitments', id, change, kind) }
  return {account_id: row.account_id, repeated: false, payment, balance_needed: r.balance_needed, commitment: row.commitment_id ? one(tx, 'commitments', row.commitment_id) : null}
}

// ---- Reading
export type View = ReturnType<typeof view>
// One account with everything an answer needs. Four periods that do not overlap, and those without a date.
export function view(tx: Tx, account_id: string, book: Book = tx.book()) {
  const p = position(book, account_id, tx.now), week = schedule(book, account_id, tx.now, 7)
  const later = schedule({...book, commitments: book.commitments.filter(c => week.groups[c.id] === 'due_later')}, account_id, tx.now, 30)
  const balance_needed = book.payments.some(x => x.account_id === account_id && x.status === 'voided' && x.in_balance === 'yes')      // the balance contains a payment that was undone
  return {position: p, open: Object.keys(week.groups).length, as_of: tx.now, balance_needed,
    schedule: {overdue: week.overdue, due_in_days_0_to_7: week.due_within, due_in_days_8_to_30: later.due_within, due_after_day_30: later.due_later, without_due_date: week.undated}}
}
export const views = (tx: Tx, unit: string | null) => {
  const book = tx.book()
  return tx.all(`SELECT id FROM accounts WHERE status = 'open' AND (? IS NULL OR unit = ?) ORDER BY unit, rowid`, unit, unit).map(a => view(tx, a.id, book))
}
// The side of a decision that an answer quotes. If the commitment itself could be paid and only the part above it
// does not fit, that is the account: the other side has no shortfall.
export const quoted = (d: ReturnType<typeof decide> | null) => d === null ? null : d.verdict === 'does_not_fit' && d.cash?.verdict !== 'does_not_fit' ? d.account : d.cash ?? d.account
export function check(tx: Tx, q: {unit: string | null, commitment_id: string | null, amount: string}) {
  const commitment = q.commitment_id === null ? null : one(tx, 'commitments', q.commitment_id)
  const unit: string = commitment ? tx.get('SELECT unit FROM accounts WHERE id = ?', commitment.account_id)!.unit : q.unit!
  if (q.unit !== null && q.unit !== unit) throw new RuleError('mixed_units', 'unit', [q.commitment_id!])
  const account_id = commitment ? commitment.account_id : accountOf(tx, unit)     // a question never creates an account
  const book = tx.book(), decision = account_id === null ? null : decide(book, {account_id, amount: q.amount, now: tx.now, commitment_id: q.commitment_id})
  const p = decision?.position
  const result = {missing: decision ? decision.missing : ['balance', 'reserve'], balance: p?.balance?.amount ?? null, balance_number: p?.balance?.seq ?? null, reserve: p?.reserve ?? null,
    committed: p?.committed ?? null, available: p?.available ?? null, after: decision?.account?.after ?? null, shortfall: quoted(decision)?.shortfall ?? null}
  tx.run('INSERT INTO checks (at, run_id, unit, account_id, commitment_id, amount, verdict, rules, after_change, result) VALUES (?, ?, ?, ?, ?, ?, ?, ?, (SELECT coalesce(max(seq), 0) FROM changes), ?)',
    tx.now, tx.run_id, unit, account_id, q.commitment_id, q.amount, decision?.verdict ?? 'unknown', RULES, JSON.stringify(result))
  tx.run('DELETE FROM checks WHERE id <= (SELECT max(id) FROM checks) - ?', KEPT_CHECKS)
  return {unit, account_id, decision, commitment, view: account_id === null ? null : view(tx, account_id, book)}
}
export function listCommitments(tx: Tx, q: {unit: string | null, status: string | null, skip: number, limit: number}) {
  const where = `FROM commitments c JOIN accounts a ON a.id = c.account_id WHERE (?1 IS NULL OR a.unit = ?1) AND (?2 IS NULL OR c.status = ?2)`
  return {total: tx.get(`SELECT count(*) AS n ${where}`, q.unit, q.status)!.n as number,
    rows: tx.all(`SELECT c.*, a.unit ${where} ORDER BY a.unit, c.due_at IS NULL, c.due_at, c.rowid LIMIT ?3 OFFSET ?4`, q.unit, q.status, q.limit, q.skip)}
}
export function listPayments(tx: Tx, q: {commitment_id: string | null, unit: string | null, status: string | null, skip: number, limit: number}) {
  if (q.commitment_id !== null) one(tx, 'commitments', q.commitment_id)
  const where = `FROM payments p JOIN accounts a ON a.id = p.account_id LEFT JOIN commitments c ON c.id = p.commitment_id WHERE (?1 IS NULL OR p.commitment_id = ?1) AND (?2 IS NULL OR p.status = ?2) AND (?3 IS NULL OR a.unit = ?3)`
  return {total: tx.get(`SELECT count(*) AS n ${where}`, q.commitment_id, q.status, q.unit)!.n as number,
    rows: tx.all(`SELECT p.*, a.unit, c.label, EXISTS (SELECT 1 FROM balances b WHERE b.account_id = p.account_id AND b.status = 'ok') AS balance_saved ${where} ORDER BY p.rowid DESC LIMIT ?4 OFFSET ?5`, q.commitment_id, q.status, q.unit, q.limit, q.skip)}
}
export const listChecks = (tx: Tx, limit: number) => tx.all('SELECT * FROM checks ORDER BY id DESC LIMIT ?', limit)
export function info(tx: Tx) {
  const count = (sql: string) => tx.get(`SELECT count(*) AS n FROM ${sql}`)!.n as number
  const {workspace_id, created_at} = tx.get('SELECT workspace_id, created_at FROM meta')!
  return {workspace_id, created_at, format: tx.get('PRAGMA user_version')!.user_version as number, units: tx.all('SELECT DISTINCT unit FROM accounts ORDER BY unit').map(r => r.unit as string),
    commitments: count('commitments'), payments: count('payments'), checks: count('checks')}
}

// ---- The records file
// Accounts beside the usual one of a unit, and closed ones, cannot be reached by these tools, so a file with them is refused.
const SUPPORTED = FEATURES.filter(f => f !== 'closed_accounts' && f !== 'several_accounts_in_one_unit')
export function exportRecords(tx: Tx) {
  const pick = (table: string) => tx.all(`SELECT * FROM ${table} ORDER BY rowid`), {workspace_id} = tx.get('SELECT workspace_id FROM meta')!
  const without = (row: Row, ...names: string[]) => Object.fromEntries(Object.entries(row).filter(([k]) => !names.includes(k)))
  const newest = (table: string, account_id: string, more = '') => tx.get(`SELECT * FROM ${table} WHERE account_id = ? ${more} ORDER BY seq DESC LIMIT 1`, account_id)
  // Everything a row holds is handed over, also what the file has no place for: the writer then refuses it by name.
  const file = {
    format: RECORDS_FORMAT, version: RECORDS_VERSION, scale: RECORDS_SCALE, workspace_id,
    revision: tx.get('SELECT revision FROM meta')!.revision, saved_at: tx.now,
    accounts: pick('accounts').map(a => {
      const b = newest('balances', a.id, `AND status = 'ok'`), r = newest('reserves', a.id)
      return {...a, is_default: a.is_default === 1, balance: b ? {amount: b.amount, as_of: b.as_of, recorded_at: b.recorded_at} : null, reserve: r && r.amount !== null ? {amount: r.amount, recorded_at: r.recorded_at} : null}
    }),
    commitments: pick('commitments'), payments: pick('payments').map(p => without(p, 'in_balance_seq', 'agent', 'run_id')), holds: pick('holds'), budgets: pick('budgets')
  }
  const written = writeRecords(file as unknown as Records, tx.now)
  if (!written.ok) throw new Refusal(written.code === 'unsupported' ? 'export_unsupported' : 'export_failed', null, {reason: written.code, place: written.field, names: written.names})
  return written
}
export function importRecords(tx: Tx, text: string) {
  if (tx.get('SELECT 1 FROM changes LIMIT 1')) throw new Refusal('workspace_not_empty')
  const read = readRecords(text, {supports: SUPPORTED}, tx.now)
  if (!read.ok) throw new Refusal('file_refused', 'path', {reason: read.code, place: read.field, names: read.names})
  const {records} = read
  const seqs = new Map<string, number>()
  for (const {balance, reserve, is_default, ...a} of records.accounts) {
    tx.insert('accounts', {...a, is_default: 1})
    if (balance) seqs.set(a.id, tx.insert('balances', {account_id: a.id, source: 'typed', status: 'ok', ...balance, run_id: tx.run_id}).seq)
    if (reserve) tx.insert('reserves', {account_id: a.id, ...reserve, run_id: tx.run_id})
  }
  for (const c of records.commitments) tx.insert('commitments', {...c, budget_id: null, budget_period: null, from_hold: null, source_ns: null, source_id: null})
  for (const p of records.payments) tx.insert('payments', {...p, hold_id: null, budget_id: null, budget_period: null, external_ref: null, run_id: tx.run_id,
    in_balance_seq: p.in_balance === 'yes' ? seqs.get(p.account_id) ?? null : null})
  // It is the same workspace, so it keeps its name and its number. The next change counts on from there.
  tx.run('UPDATE meta SET workspace_id = ?', records.workspace_id)
  tx.revision.set = records.revision
  return read.contents
}
