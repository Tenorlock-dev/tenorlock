// The Obligations page's list and its maintenance: open rows first, past-due marks taken from the schedule route
// (the API's own rule, never this browser's clock), and recovery after an edit refused because the record changed
// meanwhile. Presentation only: every rule is still checked by the API. No Vue import, so the dependency-free tests
// can run it.
import { show } from './amounts.ts'
import { codeText, dueDay, formatDue } from './display.ts'
import type { EditForm } from './edits.ts'

type Row = Record<string, any>

// Open obligations first, in the list's own order (due date, then ID); settled and cancelled after them.
export function splitRows(rows: Row[]): { open: Row[], closed: Row[] } {
  return {open: rows.filter(r => r.status === 'open'), closed: rows.filter(r => r.status !== 'open')}
}

// The schedule reads for the past-due marks: one per wallet and asset with an open obligation, on the same path the
// attention summary uses (the 7-day window), so a read already in flight for the summary is shared, not repeated.
export const SCHEDULE_DAYS = 7
export const schedulePath = (walletId: string, assetId: string) =>
  `/api/v1/schedule?wallet=${encodeURIComponent(walletId)}&asset=${encodeURIComponent(assetId)}&days=${SCHEDULE_DAYS}`
export function schedulePairs(rows: Row[]): { walletId: string, assetId: string }[] {
  const seen = new Map<string, { walletId: string, assetId: string }>()
  for (const r of rows) if (r.status === 'open') seen.set(`${r.wallet_id} ${r.asset_id}`, {walletId: r.wallet_id, assetId: r.asset_id})
  return [...seen.values()]
}
// Which open obligations the schedule puts in its overdue group, and which pairs could not be checked. A row the
// schedule leaves out (fully funded in escrow) gets no mark: the schedule does not count it.
export function pastDue(results: { walletId: string, assetId: string, result: Row | null }[]): { overdue: Set<string>, unchecked: { walletId: string, assetId: string }[] } {
  const overdue = new Set<string>()
  const unchecked: { walletId: string, assetId: string }[] = []
  for (const s of results) {
    if (!s.result || !Array.isArray(s.result.rows)) { unchecked.push({walletId: s.walletId, assetId: s.assetId}); continue }
    for (const r of s.result.rows as Row[]) if (r.group === 'overdue' && typeof r.id === 'string') overdue.add(r.id)
  }
  return {overdue, unchecked}
}

// ---- An edit refused because the record changed after it was opened -----------------------------------------------
const human = (atomic: string | null | undefined, assetId: string) =>
  atomic === null || atomic === undefined ? '' : show(atomic, assetId, {symbol: false}).replaceAll(',', '')
// The edit form as it starts for a row.
export function editFormFor(r: Row): EditForm {
  return {label: r.label ?? '', due: dueDay(r.due_at), counterparty: r.counterparty ?? '', category: r.category, funding: r.funding,
    outstanding: human(r.outstanding, r.asset_id), escrow: human(r.escrow_funded_amount, r.asset_id)}
}
const FORM_FIELDS: (keyof EditForm)[] = ['label', 'due', 'counterparty', 'category', 'funding', 'outstanding', 'escrow']
// Moves the operator's form onto the current version: a field they did not touch takes the current value, so saving
// again cannot quietly undo the other change; a field they edited keeps their value. `both`: fields edited by them
// and also changed elsewhere, where saving would replace the other value.
export function rebaseEdit(form: EditForm, loaded: Row, current: Row): { form: EditForm, both: (keyof EditForm)[] } {
  const before = editFormFor(loaded), now = editFormFor(current)
  const next = {...form}
  const both: (keyof EditForm)[] = []
  for (const k of FORM_FIELDS) {
    if (form[k] === before[k]) next[k] = now[k]
    else if (now[k] !== before[k]) both.push(k)
  }
  return {form: next, both}
}

const FIELD_WORDS: Record<string, string> = {label: 'label', due_at: 'due date', counterparty: 'counterparty', category: 'category',
  funding: 'funding', outstanding: 'outstanding', escrow_funded_amount: 'amount in escrow', status: 'status'}
const FORM_TO_FIELD: Record<keyof EditForm, string> = {label: 'label', due: 'due_at', counterparty: 'counterparty', category: 'category',
  funding: 'funding', outstanding: 'outstanding', escrow: 'escrow_funded_amount'}
function fieldValue(field: string, r: Row): string {
  const v = r[field]
  if (field === 'due_at') return formatDue(v)
  if (field === 'outstanding' || field === 'escrow_funded_amount') { try { return v === null || v === undefined ? 'none' : show(String(v), String(r.asset_id)) } catch { return String(v) } }
  if (field === 'category' || field === 'funding' || field === 'status') return codeText(field, v).toLowerCase()
  return v === null || v === undefined || v === '' ? 'none' : String(v)
}
// What changed between the copy the operator opened and the current version, in words.
export function changedSince(loaded: Row, current: Row): string[] {
  return Object.keys(FIELD_WORDS).filter(f => (loaded[f] ?? null) !== (current[f] ?? null))
    .map(f => `${FIELD_WORDS[f]} is now ${fieldValue(f, current)} (was ${fieldValue(f, loaded)})`)
}
const list = (items: string[]) => items.length <= 1 ? items.join('') : items.slice(0, -1).join('; ') + '; and ' + items[items.length - 1]
// The editor's message after the refusal, once the current version has been read.
export function staleEditText(loaded: Row, current: Row, both: (keyof EditForm)[]): string {
  const changes = changedSince(loaded, current)
  const lead = 'Someone changed this obligation after you opened it, so nothing was saved. The list has been updated.'
  if (current.status !== 'open') return `${lead} It is now ${codeText('status', current.status).toLowerCase()}, so it can no longer be edited here. Close this and check it in the list.`
  const what = changes.length ? ` Since you opened it, ${list(changes)}.` : ''
  const mine = both.length
    ? ` You also edited ${list(both.map(k => FIELD_WORDS[FORM_TO_FIELD[k]]))}: saving keeps your value there and replaces the other one.`
    : ''
  return `${lead}${what} Fields you did not touch now show the current values; your edits are kept.${mine} Check them, then save again, or cancel.`
}
export const STALE_UNREAD_TEXT = 'Someone changed this obligation after you opened it, so nothing was saved. Its current version could not be read: close this and check the list before editing again.'
// A status change (settle, cancel, reopen, or any dialog change) refused for the same reason: retrying the same copy
// cannot succeed, so the dialog offers only closing, after the page has been read again.
export const STALE_DIALOG_TEXT = 'This record was changed after the page loaded it, so nothing was changed. The page has been read again: close this, check the record, then try again from the list if it is still needed.'

// The reopen reason, required by the API for every reopen.
export const reopenReason = (text: string): string | null =>
  text.trim() ? null : 'Enter why it is being reopened, for example "Payment bounced". The reason is kept in its history.'
