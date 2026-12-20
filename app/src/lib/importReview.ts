// Reviewing an import preview before deciding: the register's values beside the file's, whether those register
// values are the ones the preview was compared against, which previews are still open, and the checks made before a
// file is sent. Presentation only: rows are shown as the server stored them and nothing is decided here. Apply stays
// guarded by the server (base ledger version, all or nothing). No Vue import, so the dependency-free tests can run it.
import { show } from './amounts.ts'
import { assetSymbol, codeText, formatDue, formatInstant } from './display.ts'

type Row = Record<string, any>
export type WalletRef = { id: string, label: string }

// The fields an import compares, in the order the server lists them when they differ.
export const COMPARED_FIELDS = ['wallet', 'asset', 'category', 'funding', 'status', 'outstanding', 'escrow_funded_amount',
  'due_at', 'label', 'counterparty'] as const

// Whether register values read now are the ones the preview compared against. Read the obligations list first and
// the account second: the ledger version only grows and every register change raises it, so an account still at the
// preview's base version shows that the list read before it is the register as it was when the preview was made.
// A higher version means the register has changed since (and apply would be refused). Anything else is unknown.
export type Basis = 'current' | 'changed' | 'unknown'
export function comparisonBasis(input: { obligations: Row[] | null, me: Row | null, workspaceId: string | null, base: unknown }): Basis {
  const ws = input.me?.workspace
  if (!input.obligations || !ws || !input.workspaceId || ws.id !== input.workspaceId) return 'unknown'
  const now = ws.ledger_version, base = input.base
  if (!Number.isSafeInteger(now) || !Number.isSafeInteger(base)) return 'unknown'
  return now === base ? 'current' : now > (base as number) ? 'changed' : 'unknown'
}

// The register row a preview row is about: by its obligation, or for a duplicated source_id, by the source.
export function registerRowFor(row: Row, sourceNs: string, obligations: Row[]): Row | null {
  if (row.obligation_id) return obligations.find(o => o.id === row.obligation_id) ?? null
  if (row.action === 'conflict' && row.reason === 'duplicate_source_id')
    return obligations.find(o => o.source_kind === 'import' && o.source_ns === sourceNs && o.source_id === row.source_id) ?? null
  return null
}

const amount = (base: unknown, assetId: unknown) => {
  if (base === null || base === undefined) return 'none'
  try { return show(String(base), String(assetId)) } catch { return String(base) }
}
// One field's value as an operator reads it. `values` is a register row or the file's normalized row; both use
// these names, except the wallet, which is passed as the wallet ID it resolved to.
export function valueText(field: string, values: Row, walletId: string | null, wallets: WalletRef[]): string {
  const v = values[field]
  switch (field) {
    case 'wallet': return wallets.find(w => w.id === walletId)?.label ?? (typeof values.wallet === 'string' ? values.wallet : 'an unknown wallet')
    case 'asset': return typeof values.asset_id === 'string' ? assetSymbol(values.asset_id) : 'unknown'
    case 'outstanding': case 'escrow_funded_amount': return amount(v, values.asset_id)
    case 'due_at': return formatDue(v)
    case 'category': case 'funding': case 'status': return codeText(field, v)
    default: return v === null || v === undefined || v === '' ? 'none' : String(v)
  }
}

const differs = (field: string, register: Row, file: Row, fileWallet: string | null) =>
  field === 'wallet' ? register.wallet_id !== fileWallet
    : field === 'asset' ? register.asset_id !== file.asset_id
    : (register[field] ?? null) !== (file[field] ?? null)

export type Difference = { field: string, register: string, file: string }
// The fields on which the file and the register disagree, each with both values. The server's own list of changed
// fields is used where it gave one; a duplicated source_id has none, so it is worked out here.
export function differences(row: Row, register: Row, wallets: WalletRef[]): Difference[] {
  const file = row.normalized as Row | null
  if (!file) return []
  const fields: string[] = Array.isArray(row.changed) && row.changed.length ? row.changed
    : COMPARED_FIELDS.filter(f => differs(f, register, file, row.wallet_id ?? null))
  return fields.map(field => ({field,
    register: valueText(field, register, register.wallet_id ?? null, wallets),
    file: valueText(field, file, row.wallet_id ?? null, wallets)}))
}
export const differenceText = (d: Difference) => `${d.field}: ${d.register} in the register, ${d.file} in this file`

// What one preview row shows beside its explanation. `blocked`: a decision is not offered, because the values it
// would be made on are not shown or are not the ones the preview was compared against.
export type RowReview = { lines: string[], note: string | null, blocked: boolean }
export function reviewRow(row: Row, ctx: { basis: Basis, obligations: Row[] | null, sourceNs: string, wallets: WalletRef[] }): RowReview {
  if (row.action !== 'update' && row.action !== 'conflict') return {lines: [], note: null, blocked: false}
  if (ctx.basis === 'unknown' || !ctx.obligations)
    return {lines: [], note: 'The register could not be read, so its values are not shown.', blocked: true}
  const register = registerRowFor(row, ctx.sourceNs, ctx.obligations)
  if (!register) return row.obligation_id
    ? {lines: [], note: 'This obligation was not found in the register.', blocked: true}
    : {lines: [], note: 'No obligation from this source has this source_id yet.', blocked: false}
  const lines = differences(row, register, ctx.wallets).map(differenceText)
  if (ctx.basis === 'changed') return {lines, note: 'The register has changed since this preview; these are its values now.', blocked: true}
  return {lines, note: lines.length ? null : 'The file and the register hold the same values.', blocked: false}
}

// Why Apply is not offered for an open preview, or null when it is.
export function applyBlock(preview: Row, basis: Basis): string | null {
  if (preview.status !== 'previewed') return null
  if (basis === 'changed') return 'The register has changed since this preview was made, so applying it would be refused. Discard it and preview the file again.'
  const compared = (preview.rows as Row[]).some(r => r.action === 'update' || r.action === 'conflict')
  if (basis === 'unknown' && compared) return 'The register could not be read, so this preview cannot be compared with it. Read it again before deciding.'
  return null
}

// A batch's state in words, with when it expires or was applied.
export function batchText(b: Row): string {
  if (b.status === 'previewed') return `Not applied yet · expires ${formatInstant(b.expires_at, 'at an unknown time')}`
  if (b.status === 'expired') return 'Preview expired: never applied, and no longer counted as waiting'
  if (b.status === 'applied') return `Applied ${formatInstant(b.applied_at, '')}`.trim()
  return codeText('batch', b.status)
}
export const waitingPreviews = (history: Row[]) => history.filter(b => b.status === 'previewed')
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`
export function waitingLine(b: Row): string {
  const conflicts = Number(b.summary?.conflict ?? 0)
  return [`Made ${formatInstant(b.created_at)}`, `source ${b.source_ns}`, plural(Number(b.row_count ?? 0), 'row'),
    conflicts ? `${plural(conflicts, 'conflict')} to decide` : 'no conflicts', `expires ${formatInstant(b.expires_at, 'at an unknown time')}`].join(' · ')
}
// Other open previews of the shown preview's source. They are never discarded for the operator.
export const otherOpenPreviews = (history: Row[], preview: Row) =>
  history.filter(b => b.status === 'previewed' && b.id !== preview.id && b.source_ns === preview.source_ns)
export const OTHER_OPEN_TEXT = 'Until it is applied, discarded or expires, it still counts as a waiting preview in Coverage, ' +
  'and any conflicts it has still count in assessments of the wallets it names.'

// Checks made before a file is sent, so a missing field gets a message beside it. The server still checks everything.
export const NAMESPACE_PATTERN = /^[a-z0-9][a-z0-9-]{0,62}$/
export function formErrors(format: 'json' | 'csv', namespace: string, text: string): { namespace?: string, text?: string } {
  const errors: { namespace?: string, text?: string } = {}
  const ns = namespace.trim()
  if (format === 'csv' && !ns) errors.namespace = 'Enter a source namespace, such as acme-ap: lower-case letters, digits and hyphens.'
  else if (format === 'csv' && (!NAMESPACE_PATTERN.test(ns) || ns === 'manual'))
    errors.namespace = 'The source namespace must be lower-case letters, digits and hyphens (up to 63), and not "manual".'
  if (!text.trim()) errors.text = 'Choose a file or paste its contents.'
  return errors
}
