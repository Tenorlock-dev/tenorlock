// Import validation and diff (MVP-PLAN §12). Pure, like core.ts: no I/O, no clock, no hashing.
// The caller enforces the byte limit before parsing, supplies the register rows and the wallet map,
// and computes content_sha256. Files hold human-unit amounts; every output amount is atomic.
import { checkAddress } from './chain/address.ts'
import {
  CHAIN_ID, CATEGORIES, FUNDING, STATUSES, DomainError, findAsset, parseDueDate, parseHumanAmount,
  parseInstant, transition, type Category, type Funding, type Status
} from './core.ts'

export const IMPORT_SCHEMA = 'tenorlock.obligations/v1'
export const MAX_IMPORT_ROWS = 500
export const MAX_IMPORT_BYTES = 262_144
const FILE_FIELDS = ['schema', 'source', 'chain_id', 'obligations']
const SOURCE_FIELDS = ['namespace', 'generated_at']
const ROW_FIELDS = ['source_id', 'wallet', 'asset', 'category', 'funding', 'status', 'outstanding',
  'escrow_funded_amount', 'due_at', 'label', 'counterparty']
// Labels and counterparties: 120 characters, the same limit as the ledger columns and the API (D18).
// Source IDs keep 200, since they come from other systems.
export const MAX_LABEL = 120
const MAX_SOURCE_ID = 200

export type ImportFile = { namespace: string, chainId: number, generatedAt: string | null, rows: unknown[] }
export type ImportRow = {
  source_id: string, wallet: string, asset_id: string, category: Category, funding: Funding, status: Status,
  outstanding: string, escrow_funded_amount: string | null, due_at: string, label: string, counterparty: string | null
}
export type RowCheck = { ok: true, row: ImportRow } | { ok: false, reason: string, field: string | null }

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const extraKey = (o: Record<string, unknown>, allowed: string[]) => Object.keys(o).find(k => !allowed.includes(k))

// File-level checks. A failure rejects the whole file with import_invalid and the field at fault.
export function validateImportFile(doc: unknown): ImportFile {
  const invalid = (field: string) => new DomainError('import_invalid', field)
  if (!isObject(doc)) throw invalid('file')
  const extra = extraKey(doc, FILE_FIELDS)
  if (extra) throw invalid(extra)
  if (doc.schema !== IMPORT_SCHEMA) throw invalid('schema')
  if (!isObject(doc.source)) throw invalid('source')
  const extraSource = extraKey(doc.source, SOURCE_FIELDS)
  if (extraSource) throw invalid('source.' + extraSource)
  const namespace = doc.source.namespace
  if (typeof namespace !== 'string' || !/^[a-z0-9][a-z0-9-]{0,62}$/.test(namespace) || namespace === 'manual')
    throw invalid('source.namespace')
  let generatedAt: string | null = null
  if (doc.source.generated_at !== undefined) {
    try { generatedAt = parseInstant(doc.source.generated_at) } catch { throw invalid('source.generated_at') }
  }
  if (doc.chain_id !== CHAIN_ID) throw invalid('chain_id')
  if (!Array.isArray(doc.obligations)) throw invalid('obligations')
  if (doc.obligations.length > MAX_IMPORT_ROWS) throw new DomainError('payload_too_large', 'obligations')
  return {namespace, chainId: CHAIN_ID, generatedAt, rows: doc.obligations}
}

const text = (value: unknown, field: string, required: boolean, max = MAX_LABEL): string | null => {
  if (value === undefined || value === null || value === '') {
    if (required) throw new DomainError('missing_' + field, field)
    return null
  }
  if (typeof value !== 'string' || value.length > max || /[\u0000-\u001f\u007f]/.test(value) || value.trim() !== value)
    throw new DomainError('invalid_' + field, field)
  return value
}
const pick = <T extends string>(list: readonly T[], value: unknown, field: string): T => {
  if (typeof value === 'string' && (list as readonly string[]).includes(value)) return value as T
  throw new DomainError('invalid_' + field, field)
}

// One row. The first failure wins and gives the row's reason code. The address keeps the form it was
// written in; comparisons use lower case. Mixed case must be a valid EIP-55 checksum (P6, src/chain/address.ts).
export function validateImportRow(raw: unknown): RowCheck {
  try {
    if (!isObject(raw)) throw new DomainError('invalid_row', null)
    const extra = extraKey(raw, ROW_FIELDS)
    if (extra) throw new DomainError('unknown_field', extra)
    const source_id = text(raw.source_id, 'source_id', true, MAX_SOURCE_ID)!
    const wallet = checkAddress(raw.wallet, 'wallet').address   // bad_address, or bad_checksum for mixed case that is not EIP-55 (P6)
    const asset = findAsset(raw.asset)
    const category = pick(CATEGORIES, raw.category, 'category')
    const funding = pick(FUNDING, raw.funding, 'funding')
    const status = pick(STATUSES, raw.status, 'status')
    const outstanding = parseHumanAmount(raw.outstanding, asset.decimals, 'outstanding')
    const escrow = raw.escrow_funded_amount === undefined || raw.escrow_funded_amount === null || raw.escrow_funded_amount === ''
      ? null : parseHumanAmount(raw.escrow_funded_amount, asset.decimals, 'escrow_funded_amount')
    const due_at = parseDueDate(raw.due_at)
    const label = text(raw.label, 'label', true)!
    const counterparty = text(raw.counterparty, 'counterparty', false)
    const owed = BigInt(outstanding), escrowed = escrow === null ? 0n : BigInt(escrow)
    if (funding === 'escrow_funded' && owed !== 0n) throw new DomainError('funding_mismatch', 'outstanding')
    if (funding === 'partially_funded' && escrowed === 0n) throw new DomainError('funding_mismatch', 'escrow_funded_amount')
    if (funding === 'unfunded' && escrowed !== 0n) throw new DomainError('funding_mismatch', 'escrow_funded_amount')
    if (status === 'open' && funding !== 'escrow_funded' && owed === 0n) throw new DomainError('zero_amount', 'outstanding')
    return {ok: true, row: {source_id, wallet, asset_id: asset.assetId, category, funding,
      status, outstanding, escrow_funded_amount: escrow === null || escrowed === 0n ? null : escrow, due_at, label, counterparty}}
  } catch (error) {
    if (error instanceof DomainError) return {ok: false, reason: error.code, field: error.field}
    throw error
  }
}

// A register row as the diff needs it (P5 loads these from tenorlock-ledger).
export type RegisterRow = {
  id: string, sourceNs: string, sourceId: string, walletId: string, assetId: string,
  category: Category, funding: Funding, status: Status, outstanding: string, escrowFundedAmount: string | null,
  dueAt: string, label: string, counterparty: string | null, editedSinceImport: boolean
}
export type ImportAction = 'create' | 'update' | 'unchanged' | 'conflict' | 'reject'
export type DiffRow = {
  row_no: number, source_id: string | null, action: ImportAction, reason: string | null, field: string | null,
  obligation_id: string | null, wallet_id: string | null, changed: string[], normalized: ImportRow | null,
  // A non-blocking hint on a new row: an open obligation (any source) or an earlier new row in the file with the
  // same wallet, asset, outstanding amount, due date and counterparty. 'obl_…' or 'row:N'. Never blocks apply.
  possible_duplicate_of: string | null
}
const COMPARED = ['category', 'funding', 'status', 'outstanding', 'escrow_funded_amount', 'due_at', 'label', 'counterparty'] as const

// Preview diff. Assigns each row one action; rows of this namespace absent from the file are reported as
// missing and never cancelled. Nothing here writes: apply (P5) takes the result plus explicit resolutions.
// `register` may hold rows of every namespace: only this namespace's rows are matched by source_id, and open rows
// of any namespace are compared for possible duplicates.
export function diffImport(input: { namespace: string, rows: unknown[], register: RegisterRow[], wallets: Record<string, string> }) {
  const wallets = new Map(Object.entries(input.wallets).map(([address, id]) => [address.toLowerCase(), id]))
  const register = new Map(input.register.filter(r => r.sourceNs === input.namespace).map(r => [r.sourceId, r]))
  const checks = input.rows.map(validateImportRow)
  // Duplicates are counted over every row that names a source_id, valid or not, so a rejected copy
  // still makes the valid one a conflict.
  const rawId = (raw: unknown) => isObject(raw) && typeof raw.source_id === 'string' && raw.source_id ? raw.source_id : null
  const seen = new Map<string, number>()
  for (const raw of input.rows) { const id = rawId(raw); if (id !== null) seen.set(id, (seen.get(id) ?? 0) + 1) }
  const canonical = (assetId: string) => { try { return findAsset(assetId).assetId } catch { return null } }
  const termsKey = (wallet: string, asset: string | null, outstanding: string, dueAt: string, counterparty: string | null) =>
    JSON.stringify([wallet, asset, outstanding, dueAt, counterparty])
  const openTerms = new Map<string, string>()
  for (const r of input.register) if (r.status === 'open') {
    const key = termsKey(r.walletId, canonical(r.assetId), r.outstanding, r.dueAt, r.counterparty)
    if (!openTerms.has(key)) openTerms.set(key, r.id)
  }
  const newRows = new Map<string, number>()

  const rows: DiffRow[] = checks.map((check, i) => {
    const base = {row_no: i + 1, obligation_id: null, wallet_id: null, changed: [] as string[], reason: null, field: null, possible_duplicate_of: null}
    if (!check.ok) {
      const raw = input.rows[i]
      const sourceId = isObject(raw) && typeof raw.source_id === 'string' ? raw.source_id : null
      return {...base, source_id: sourceId, action: 'reject', reason: check.reason, field: check.field, normalized: null}
    }
    const row = check.row
    const walletId = wallets.get(row.wallet.toLowerCase()) ?? null
    const common = {...base, source_id: row.source_id, normalized: row, wallet_id: walletId}
    if (walletId === null) return {...common, action: 'reject', reason: 'unknown_wallet', field: 'wallet'}
    if (seen.get(row.source_id)! > 1) return {...common, action: 'conflict', reason: 'duplicate_source_id', field: 'source_id'}
    const existing = register.get(row.source_id)
    if (!existing) {
      const key = termsKey(walletId, row.asset_id, row.outstanding, row.due_at, row.counterparty)
      const earlier = newRows.get(key)
      if (earlier === undefined) newRows.set(key, i + 1)
      const match = openTerms.get(key) ?? (earlier === undefined ? null : `row:${earlier}`)
      return {...common, action: 'create', possible_duplicate_of: match}
    }
    const now: Record<string, unknown> = {category: existing.category, funding: existing.funding, status: existing.status,
      outstanding: existing.outstanding, escrow_funded_amount: existing.escrowFundedAmount, due_at: existing.dueAt,
      label: existing.label, counterparty: existing.counterparty}
    const changed: string[] = COMPARED.filter(k => now[k] !== row[k])
    if (existing.walletId !== walletId) changed.unshift('wallet')
    if (canonical(existing.assetId) !== row.asset_id) changed.unshift('asset')
    const found = {...common, obligation_id: existing.id, changed}
    if (!changed.length) return {...found, action: 'unchanged'}
    if (changed.includes('wallet') || changed.includes('asset')) return {...found, action: 'conflict', reason: 'identity_changed', field: changed[0]}
    try {
      if (existing.status === row.status && existing.status !== 'open') throw new DomainError('invalid_transition', 'status')
      transition(existing.status, row.status, null)
    } catch (error) {
      if (!(error instanceof DomainError)) throw error
      // A reopen is valid only with a stated reason, which a file cannot carry.
      return {...found, action: 'conflict', reason: error.code, field: 'status'}
    }
    if (existing.editedSinceImport) return {...found, action: 'conflict', reason: 'edited_since_import', field: null}
    return {...found, action: 'update'}
  })

  const inFile = new Set(rows.map(r => r.source_id))
  const missing = [...register.values()].filter(r => !inFile.has(r.sourceId)).sort((a, b) => a.sourceId < b.sourceId ? -1 : a.sourceId > b.sourceId ? 1 : 0)
    .map(r => ({obligation_id: r.id, source_id: r.sourceId, status: r.status}))
  const summary: Record<ImportAction | 'missing', number> = {create: 0, update: 0, unchanged: 0, conflict: 0, reject: 0, missing: missing.length}
  for (const r of rows) summary[r.action]++
  // Every row without a due date counts as an import-friction signal (§2), whatever its first failure.
  const undated = input.rows.filter(raw => isObject(raw) && (raw.due_at === undefined || raw.due_at === null || raw.due_at === '')).length
  const possibleDuplicates = rows.filter(r => r.possible_duplicate_of !== null).length
  return {namespace: input.namespace, rows, missing, summary, undated_rejections: undated, possible_duplicates: possibleDuplicates}
}
