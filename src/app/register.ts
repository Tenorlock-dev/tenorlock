// The register (P5). Obligations with explicit transitions and immutable
// revisions, reserves, JSON and CSV imports (preview, resolutions, atomic apply), assessment with signed
// replay receipts, schedule and coverage. Domain rules stay in core.ts and import.ts; this file only reads
// and writes the ledger, always scoped by workspace_id.
import type { WorkspaceScope } from './scope.ts'
import { HttpError, cleanText, conflict, isoSeconds, newId, sha256Hex } from './util.ts'
import { OBLIGATION_COLUMNS, auditStatement, bumpVersion, snapshot } from './store.ts'
import { RULES_VERSION, signReceipt, verifyReceipt, type ReceiptPayload } from './receipt.ts'
import {
  CATEGORIES, FUNDING, DomainError, assessWallet, checkObligation, coverageReport, findAsset, parseAtomic,
  parseDueDate, scheduleWallet, transition, type Obligation, type Observation, type Status
} from '../core.ts'
import { MAX_IMPORT_BYTES, diffImport, validateImportFile, type DiffRow, type ImportRow, type RegisterRow } from '../import.ts'
import { csvToImportDoc } from '../csv.ts'
import { createOnce, earlierResult, recordStatement, type CreateRequest } from './requests.ts'

const DAY_MS = 86_400_000
export const PREVIEW_TTL_MS = DAY_MS   // previews expire after 24 hours
type Row = Record<string, unknown>

// ---- Guarded batches --------------------------------------------------------------------------------
// The first statement inserts 1 into write_guard when the precondition holds and 0 when it does not; a 0
// fails the table's CHECK and D1 rolls back the whole batch. The last statement empties the table again.
export const guardStatement = (db: D1Database, condition: string, binds: unknown[]) =>
  db.prepare(`INSERT INTO write_guard (ok) SELECT CASE WHEN ${condition} THEN 1 ELSE 0 END`).bind(...binds)
export const unguard = (db: D1Database) => db.prepare('DELETE FROM write_guard')
const guardFailed = (error: unknown) => error instanceof Error && /write_guard_failed/.test(error.message)
export async function guarded(db: D1Database, statements: D1PreparedStatement[], explain: () => Promise<HttpError>) {
  try { return await db.batch(statements) } catch (error) {
    if (guardFailed(error)) throw await explain()
    throw error
  }
}

// ---- Obligations ------------------------------------------------------------------------------------
type ObligationRow = {
  id: string, wallet_id: string, asset_id: string, source_kind: string, source_ns: string, source_id: string,
  category: Obligation['category'], funding: Obligation['funding'], escrow_funded_amount: string | null, status: Status,
  outstanding: string, due_at: string, label: string, counterparty: string | null, revision: number, edited_since_import?: number
}
const toObligation = (r: ObligationRow): Obligation => ({
  id: r.id, walletId: r.wallet_id, assetId: r.asset_id, category: r.category, funding: r.funding, status: r.status,
  outstanding: r.outstanding, escrowFundedAmount: r.escrow_funded_amount, dueAt: r.due_at, revision: r.revision,
  sourceNs: r.source_ns, sourceId: r.source_id, label: r.label
})
// Every revision stores the full state after the change, so any past assessment can be rebuilt.
const STATE_FIELDS = ['wallet_id', 'asset_id', 'source_ns', 'source_id', 'category', 'funding', 'escrow_funded_amount',
  'status', 'outstanding', 'due_at', 'label', 'counterparty'] as const
const stateOf = (r: Row) => JSON.stringify(Object.fromEntries(STATE_FIELDS.map(k => [k, r[k] ?? null])))

const EDITABLE = ['category', 'funding', 'outstanding', 'escrow_funded_amount', 'due_at', 'label', 'counterparty'] as const
const pickOne = <T extends string>(list: readonly T[], value: unknown, field: string): T => {
  if (typeof value === 'string' && (list as readonly string[]).includes(value)) return value as T
  throw new HttpError(400, 'invalid_request', field)
}
const amountOrNull = (value: unknown, field: string) =>
  value === null || value === undefined ? null : String(parseAtomic(value, 'amount', field))
const counterpartyOf = (value: unknown) => value === null || value === undefined ? null : cleanText(value, 'counterparty', 120)
const onlyKeys = (body: Row, allowed: readonly string[]) => {
  const extra = Object.keys(body).find(k => !allowed.includes(k))
  if (extra) throw new HttpError(400, 'invalid_request', extra)
}
const expectedRevision = (body: Row) => {
  if (!Number.isSafeInteger(body.expected_revision) || (body.expected_revision as number) < 1) throw new HttpError(400, 'invalid_request', 'expected_revision')
  return body.expected_revision as number
}
async function obligationRow(db: D1Database, scope: WorkspaceScope, id: string) {
  return db.prepare(`SELECT ${OBLIGATION_COLUMNS}, edited_since_import FROM obligations WHERE workspace_id = ? AND id = ?`)
    .bind(scope.workspaceId, id).first<ObligationRow>()
}
export async function readObligation(db: D1Database, scope: WorkspaceScope, id: string) {
  const [rows, revisions] = await snapshot(db, [
    db.prepare(`SELECT ${OBLIGATION_COLUMNS}, edited_since_import, last_batch_id FROM obligations WHERE workspace_id = ? AND id = ?`).bind(scope.workspaceId, id),
    db.prepare('SELECT revision, kind, fields, reason, actor, batch_id, at FROM obligation_revisions WHERE workspace_id = ? AND obligation_id = ? ORDER BY revision')
      .bind(scope.workspaceId, id)])
  if (!rows.length) throw new HttpError(404, 'not_found')
  const r = rows[0]
  return {...r, edited_since_import: r.edited_since_import === 1, revisions: revisions.map(v => ({...v, fields: JSON.parse(v.fields as string)}))}
}

const insertObligation = (db: D1Database, scope: WorkspaceScope, r: Row) =>
  db.prepare(`INSERT INTO obligations (workspace_id, id, wallet_id, asset_id, source_kind, source_ns, source_id, category, funding,
      escrow_funded_amount, status, outstanding, due_at, label, counterparty, revision, last_batch_id, edited_since_import)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, NULL, 0)`)
    .bind(scope.workspaceId, r.id, r.wallet_id, r.asset_id, r.source_kind, r.source_ns, r.source_id, r.category, r.funding,
      r.escrow_funded_amount, r.status, r.outstanding, r.due_at, r.label, r.counterparty)
const revisionStatement = (db: D1Database, scope: WorkspaceScope, id: string, revision: number, kind: string, state: Row,
  reason: string | null, batchId: string | null, at: string) =>
  db.prepare('INSERT INTO obligation_revisions (workspace_id, obligation_id, revision, kind, fields, reason, actor, batch_id, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .bind(scope.workspaceId, id, revision, kind, stateOf(state), reason, scope.actor, batchId, at)

// Manual creation. Amounts are atomic integer strings (the API never takes human units). Status is open.
// With a request key (requests.ts), a repeat of the same create returns the obligation it made, as it is now, and
// `replayed` is true; nothing is written again.
export async function createObligation(db: D1Database, scope: WorkspaceScope, body: Row, req: CreateRequest | null, requestId: string, nowMs: number) {
  onlyKeys(body, ['wallet_id', 'asset_id', ...EDITABLE])
  if (typeof body.wallet_id !== 'string') throw new HttpError(400, 'invalid_request', 'wallet_id')
  const wallet = await db.prepare('SELECT id FROM wallets WHERE workspace_id = ? AND id = ?').bind(scope.workspaceId, body.wallet_id).first()
  if (!wallet) throw new HttpError(404, 'not_found')
  const id = newId('obl'), at = isoSeconds(nowMs)
  const state: Row = {
    wallet_id: body.wallet_id, asset_id: findAsset(body.asset_id).assetId, source_kind: 'manual', source_ns: 'manual', source_id: id,
    category: pickOne(CATEGORIES, body.category, 'category'), funding: pickOne(FUNDING, body.funding, 'funding'), status: 'open',
    outstanding: String(parseAtomic(body.outstanding, 'amount', 'outstanding')),
    escrow_funded_amount: amountOrNull(body.escrow_funded_amount, 'escrow_funded_amount'),
    due_at: parseDueDate(body.due_at), label: cleanText(body.label, 'label', 120), counterparty: counterpartyOf(body.counterparty), id
  }
  checkObligation(toObligation({...state, revision: 1} as unknown as ObligationRow))
  const earlier = req ? await earlierResult(db, scope, req) : null
  if (earlier) return {obligation: await readObligation(db, scope, earlier), replayed: true}
  const raced = await createOnce(db, scope, req, [...(req ? [recordStatement(db, scope, req, id, at)] : []),
    insertObligation(db, scope, state), revisionStatement(db, scope, id, 1, 'create', state, null, null, at),
    bumpVersion(db, scope), auditStatement(db, scope, 'obligation.create', id, requestId, at)])
  return {obligation: await readObligation(db, scope, raced ?? id), replayed: raced !== null && raced !== id}
}

// Writes the next revision of one obligation, guarded by expected_revision (409 stale_revision) and status.
async function writeRevision(db: D1Database, scope: WorkspaceScope, current: ObligationRow, expected: number, next: Row, kind: string,
  reason: string | null, requireStatus: Status[], requestId: string, nowMs: number) {
  const at = isoSeconds(nowMs), revision = expected + 1
  await guarded(db, [
    guardStatement(db, `EXISTS (SELECT 1 FROM obligations WHERE workspace_id = ? AND id = ? AND revision = ? AND status IN (${requireStatus.map(() => '?').join(',')}))`,
      [scope.workspaceId, current.id, expected, ...requireStatus]),
    db.prepare(`UPDATE obligations SET category = ?, funding = ?, escrow_funded_amount = ?, status = ?, outstanding = ?, due_at = ?, label = ?,
        counterparty = ?, revision = ?, edited_since_import = 1 WHERE workspace_id = ? AND id = ?`)
      .bind(next.category, next.funding, next.escrow_funded_amount, next.status, next.outstanding, next.due_at, next.label,
        next.counterparty, revision, scope.workspaceId, current.id),
    revisionStatement(db, scope, current.id, revision, kind, next, reason, null, at),
    bumpVersion(db, scope), auditStatement(db, scope, 'obligation.' + kind, current.id, requestId, at), unguard(db)
  ], async () => {
    const now = await obligationRow(db, scope, current.id)
    if (!now) return new HttpError(404, 'not_found')
    if (now.revision !== expected) return conflict('stale_revision', 'expected_revision')
    return conflict('invalid_transition', 'status')
  })
  return readObligation(db, scope, current.id)
}

// Amendment of an open obligation (open -> open). wallet_id and asset_id never change. The revision kind
// names what happened: only the category (category_change), only a lower outstanding (partial_payment),
// otherwise amend. Any manual change marks the row edited since its last import.
export async function amendObligation(db: D1Database, scope: WorkspaceScope, id: string, body: Row, requestId: string, nowMs: number) {
  onlyKeys(body, ['expected_revision', ...EDITABLE])
  const expected = expectedRevision(body)
  const current = await obligationRow(db, scope, id)
  if (!current) throw new HttpError(404, 'not_found')
  if (current.revision !== expected) throw conflict('stale_revision', 'expected_revision')
  if (current.status !== 'open') throw conflict('invalid_transition', 'status')
  const next: Row = {...current}
  if (body.category !== undefined) next.category = pickOne(CATEGORIES, body.category, 'category')
  if (body.funding !== undefined) next.funding = pickOne(FUNDING, body.funding, 'funding')
  if (body.outstanding !== undefined) next.outstanding = String(parseAtomic(body.outstanding, 'amount', 'outstanding'))
  if (body.escrow_funded_amount !== undefined) next.escrow_funded_amount = amountOrNull(body.escrow_funded_amount, 'escrow_funded_amount')
  if (body.due_at !== undefined) next.due_at = parseDueDate(body.due_at)
  if (body.label !== undefined) next.label = cleanText(body.label, 'label', 120)
  if (body.counterparty !== undefined) next.counterparty = counterpartyOf(body.counterparty)
  const changed = EDITABLE.filter(k => next[k] !== (current as Row)[k])
  if (!changed.length) throw new HttpError(400, 'invalid_request', 'body')
  transition(current.status, 'open')
  checkObligation(toObligation(next as unknown as ObligationRow))
  const kind = changed.length === 1 && changed[0] === 'category' ? 'category_change'
    : changed.every(k => k === 'outstanding' || k === 'funding' || k === 'escrow_funded_amount') && BigInt(next.outstanding as string) < BigInt(current.outstanding)
      && next.funding === current.funding ? 'partial_payment' : 'amend'
  return writeRevision(db, scope, current, expected, next, kind, null, ['open'], requestId, nowMs)
}

// settle and cancel need an open row; reopen needs a settled or cancelled row and a stated reason.
export async function transitionObligation(db: D1Database, scope: WorkspaceScope, id: string, to: 'settle' | 'cancel' | 'reopen',
  body: Row, requestId: string, nowMs: number) {
  onlyKeys(body, ['expected_revision', 'reason'])
  const expected = expectedRevision(body)
  const reason = body.reason === undefined || body.reason === null ? null : cleanText(body.reason, 'reason', 500)
  const current = await obligationRow(db, scope, id)
  if (!current) throw new HttpError(404, 'not_found')
  if (current.revision !== expected) throw conflict('stale_revision', 'expected_revision')
  const target: Status = to === 'settle' ? 'settled' : to === 'cancel' ? 'cancelled' : 'open'
  let kind
  try { kind = transition(current.status, target, reason) } catch (error) {
    if (error instanceof DomainError && error.code === 'invalid_transition') throw conflict('invalid_transition', 'status')
    throw error
  }
  if (kind !== to) throw conflict('invalid_transition', 'status')   // open -> open is an amendment, not a reopen
  const next: Row = {...current, status: target}
  checkObligation(toObligation(next as unknown as ObligationRow))
  const from: Status[] = to === 'reopen' ? ['settled', 'cancelled'] : ['open']
  return writeRevision(db, scope, current, expected, next, kind, reason, from, requestId, nowMs)
}

// ---- Reserves -------------------------------------------------------------------------------------
// One active reserve per wallet and asset. An unset reserve is unknown, never zero; '0' is a valid value.
// Every change supersedes the active row and adds a new revision, so a replay can find the old value.
export async function setReserve(db: D1Database, scope: WorkspaceScope, walletId: string, assetRef: string, body: Row, requestId: string, nowMs: number) {
  onlyKeys(body, ['amount', 'expected_revision'])
  const asset = findAsset(assetRef)
  const amount = String(parseAtomic(body.amount, 'amount', 'amount'))
  const [wallet, active] = await snapshot(db, [
    db.prepare('SELECT id FROM wallets WHERE workspace_id = ? AND id = ?').bind(scope.workspaceId, walletId),
    db.prepare('SELECT revision FROM reserves WHERE workspace_id = ? AND wallet_id = ? AND asset_id = ? ORDER BY revision DESC LIMIT 1')
      .bind(scope.workspaceId, walletId, asset.assetId)])
  if (!wallet.length) throw new HttpError(404, 'not_found')
  const last = (active[0]?.revision as number | undefined) ?? 0
  if (body.expected_revision !== undefined && body.expected_revision !== last) throw conflict('stale_revision', 'expected_revision')
  const at = isoSeconds(nowMs), revision = last + 1
  await guarded(db, [
    guardStatement(db, 'coalesce((SELECT max(revision) FROM reserves WHERE workspace_id = ? AND wallet_id = ? AND asset_id = ?), 0) = ?',
      [scope.workspaceId, walletId, asset.assetId, last]),
    db.prepare('UPDATE reserves SET superseded_at = ? WHERE workspace_id = ? AND wallet_id = ? AND asset_id = ? AND superseded_at IS NULL')
      .bind(at, scope.workspaceId, walletId, asset.assetId),
    db.prepare('INSERT INTO reserves (workspace_id, id, wallet_id, asset_id, amount, revision, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .bind(scope.workspaceId, newId('res'), walletId, asset.assetId, amount, revision, at),
    auditStatement(db, scope, 'reserve.set', walletId, requestId, at), unguard(db)
  ], async () => conflict('stale_revision', 'expected_revision'))
  return {wallet_id: walletId, asset_id: asset.assetId, amount, revision, set_at: at}
}

// Every active wallet with each MVP asset. An unset pair is listed with amount null and status not_configured.
export async function listReserves(db: D1Database, scope: WorkspaceScope) {
  const [wallets, reserves] = await snapshot(db, [
    db.prepare('SELECT id FROM wallets WHERE workspace_id = ? AND archived_at IS NULL ORDER BY created_at, id').bind(scope.workspaceId),
    db.prepare('SELECT wallet_id, asset_id, amount, revision, created_at FROM reserves WHERE workspace_id = ? AND superseded_at IS NULL').bind(scope.workspaceId)])
  const assets = ['eip155:46630/slip44:60', findAsset('USDG').assetId]
  return {reserves: wallets.flatMap(w => assets.map(a => {
    const r = reserves.find(x => x.wallet_id === w.id && x.asset_id === a)
    return r ? {wallet_id: w.id, asset_id: a, status: 'set', amount: r.amount, revision: r.revision, set_at: r.created_at}
      : {wallet_id: w.id, asset_id: a, status: 'not_configured', amount: null, revision: null, set_at: null}
  }))}
}

// ---- Imports -------------------------------------------------------------------------------------
// The body is either the canonical JSON import document, or a CSV envelope
// {"format":"csv","namespace":…,"chain_id":46630,"content":"<csv text>"}. content_sha256 is the hash of the
// JSON body as sent, or of "csv", the namespace, the chain ID and the CSV text, so the same CSV under another
// namespace is a different import. Only normalized rows are stored, never the file.
export async function previewImport(db: D1Database, scope: WorkspaceScope, text: string, requestId: string, nowMs: number) {
  let doc: unknown
  try { doc = JSON.parse(text) } catch { throw new HttpError(422, 'import_invalid', 'file') }
  let format: 'json' | 'csv' = 'json', hashInput = text
  if (doc && typeof doc === 'object' && !Array.isArray(doc) && (doc as Row).format !== undefined) {
    const env = doc as Row
    const extra = Object.keys(env).find(k => !['format', 'namespace', 'chain_id', 'content'].includes(k))
    if (extra || env.format !== 'csv' || typeof env.content !== 'string') throw new HttpError(422, 'import_invalid', extra ?? 'format')
    if (new TextEncoder().encode(env.content).length > MAX_IMPORT_BYTES) throw new HttpError(413, 'payload_too_large', 'content')
    format = 'csv'
    hashInput = `csv\n${String(env.namespace)}\n${String(env.chain_id)}\n${env.content}`
    doc = csvToImportDoc(env.content, {namespace: env.namespace, chain_id: env.chain_id})
  }
  const file = validateImportFile(doc)
  const contentSha256 = await sha256Hex(hashInput)
  const [ws, applied, register, wallets] = await snapshot(db, [
    db.prepare("SELECT ledger_version FROM workspaces WHERE id = ? AND status = 'active'").bind(scope.workspaceId),
    db.prepare("SELECT id FROM import_batches WHERE workspace_id = ? AND content_sha256 = ? AND status = 'applied'").bind(scope.workspaceId, contentSha256),
    // This namespace's rows (matched by source_id) plus open rows of any source (compared for possible duplicates).
    db.prepare(`SELECT ${OBLIGATION_COLUMNS}, edited_since_import FROM obligations WHERE workspace_id = ? AND (source_ns = ? OR status = 'open')`)
      .bind(scope.workspaceId, file.namespace),
    db.prepare('SELECT id, address FROM wallets WHERE workspace_id = ?').bind(scope.workspaceId)])
  if (!ws.length) throw new HttpError(404, 'not_found')
  // Idempotent replay: the same content as an applied batch writes nothing.
  if (applied.length) throw conflict('already_applied', 'content_sha256')
  const diff = diffImport({namespace: file.namespace, rows: file.rows, register: register.map(r => toRegisterRow(r as unknown as ObligationRow)),
    wallets: Object.fromEntries(wallets.map(w => [w.address as string, w.id as string]))})
  const byId = new Map(register.map(r => [r.id as string, r]))
  const id = newId('imp'), at = isoSeconds(nowMs), base = ws[0].ledger_version as number
  const stored = [
    ...diff.rows.map(r => ({row_no: r.row_no, source_id: r.source_id, action: r.action, reason_code: r.reason,
      normalized: JSON.stringify({row: r.normalized, field: r.field, obligation_id: r.obligation_id, wallet_id: r.wallet_id,
        register_wallet_id: r.obligation_id ? byId.get(r.obligation_id)?.wallet_id ?? null : null, changed: r.changed,
        possible_duplicate_of: r.possible_duplicate_of})})),
    ...diff.missing.map((m, k) => ({row_no: diff.rows.length + k + 1, source_id: m.source_id, action: 'missing', reason_code: null,
      normalized: JSON.stringify({row: null, field: null, obligation_id: m.obligation_id, wallet_id: byId.get(m.obligation_id)?.wallet_id ?? null,
        register_wallet_id: null, changed: [], status: m.status})}))
  ]
  const summary = {...diff.summary, undated_rejections: diff.undated_rejections, possible_duplicates: diff.possible_duplicates}
  await db.batch([
    db.prepare(`INSERT INTO import_batches (workspace_id, id, format, schema_version, source_ns, content_sha256, row_count, status,
        base_ledger_version, created_at, summary) VALUES (?, ?, ?, ?, ?, ?, ?, 'previewed', ?, ?, ?)`)
      .bind(scope.workspaceId, id, format, 'tenorlock.obligations/v1', file.namespace, contentSha256, file.rows.length, base, at, JSON.stringify(summary)),
    db.prepare(`INSERT INTO import_rows (workspace_id, batch_id, row_no, source_id, action, reason_code, normalized)
        SELECT ?, ?, json_extract(j.value, '$.row_no'), json_extract(j.value, '$.source_id'), json_extract(j.value, '$.action'),
          json_extract(j.value, '$.reason_code'), json_extract(j.value, '$.normalized') FROM json_each(?) AS j`)
      .bind(scope.workspaceId, id, JSON.stringify(stored)),
    auditStatement(db, scope, 'import.preview', id, requestId, at)])
  return getImport(db, scope, id, nowMs)
}

const toRegisterRow = (r: ObligationRow): RegisterRow => ({
  id: r.id, sourceNs: r.source_ns, sourceId: r.source_id, walletId: r.wallet_id, assetId: r.asset_id, category: r.category,
  funding: r.funding, status: r.status, outstanding: r.outstanding, escrowFundedAmount: r.escrow_funded_amount, dueAt: r.due_at,
  label: r.label, counterparty: r.counterparty, editedSinceImport: r.edited_since_import === 1
})
const effectiveStatus = (b: Row, nowMs: number) =>
  b.status === 'previewed' && nowMs - Date.parse(b.created_at as string) >= PREVIEW_TTL_MS ? 'expired' : b.status
const BATCH_COLUMNS = 'id, format, schema_version, source_ns, content_sha256, row_count, status, base_ledger_version, created_at, applied_at, summary'
const batchView = (b: Row, nowMs: number) => ({...b, status: effectiveStatus(b, nowMs), summary: JSON.parse(b.summary as string),
  expires_at: b.status === 'previewed' ? isoSeconds(Date.parse(b.created_at as string) + PREVIEW_TTL_MS) : null})

export async function listImports(db: D1Database, scope: WorkspaceScope, nowMs: number) {
  const rows = (await db.prepare(`SELECT ${BATCH_COLUMNS} FROM import_batches WHERE workspace_id = ? ORDER BY created_at DESC, id`).bind(scope.workspaceId).all<Row>()).results
  return {imports: rows.map(b => batchView(b, nowMs))}
}
export async function getImport(db: D1Database, scope: WorkspaceScope, id: string, nowMs: number) {
  const [batch, rows] = await snapshot(db, [
    db.prepare(`SELECT ${BATCH_COLUMNS} FROM import_batches WHERE workspace_id = ? AND id = ?`).bind(scope.workspaceId, id),
    db.prepare('SELECT row_no, source_id, action, reason_code, normalized, resolution FROM import_rows WHERE workspace_id = ? AND batch_id = ? ORDER BY row_no')
      .bind(scope.workspaceId, id)])
  if (!batch.length) throw new HttpError(404, 'not_found')
  return {...batchView(batch[0], nowMs), rows: rows.map(r => {
    const n = JSON.parse(r.normalized as string)
    return {row_no: r.row_no, source_id: r.source_id, action: r.action, reason: r.reason_code, field: n.field,
      obligation_id: n.obligation_id, wallet_id: n.wallet_id, changed: n.changed, normalized: n.row, resolution: r.resolution,
      possible_duplicate_of: n.possible_duplicate_of ?? null}
  })}
}

export async function discardImport(db: D1Database, scope: WorkspaceScope, id: string, requestId: string, nowMs: number) {
  const at = isoSeconds(nowMs)
  await guarded(db, [
    guardStatement(db, "EXISTS (SELECT 1 FROM import_batches WHERE workspace_id = ? AND id = ? AND status = 'previewed')", [scope.workspaceId, id]),
    db.prepare("UPDATE import_batches SET status = 'discarded' WHERE workspace_id = ? AND id = ?").bind(scope.workspaceId, id),
    auditStatement(db, scope, 'import.discard', id, requestId, at), unguard(db)
  ], async () => {
    const b = await db.prepare('SELECT status FROM import_batches WHERE workspace_id = ? AND id = ?').bind(scope.workspaceId, id).first<Row>()
    return b ? conflict(b.status === 'applied' ? 'already_applied' : 'preview_closed', 'status') : new HttpError(404, 'not_found')
  })
  return getImport(db, scope, id, nowMs)
}

type Resolution = {row_no: number, decision: 'keep_register' | 'take_import', reason: string | null}
// Which resolutions each conflict allows. Identity fields are immutable and a duplicate source_id has no single
// import value, so those two can only keep the register. A status conflict can take the import only when it is
// a reopen and the resolution states the reason a file cannot carry.
function checkResolution(row: Row, res: Resolution, register: ObligationRow | undefined, index: number) {
  const field = `resolutions[${index}].decision`
  if (res.decision === 'keep_register') return
  if (row.reason_code === 'duplicate_source_id' || row.reason_code === 'identity_changed') throw new HttpError(400, 'invalid_request', field)
  if (row.reason_code === 'edited_since_import') return
  const n = JSON.parse(row.normalized as string)
  try { transition(register!.status, n.row.status, res.reason) } catch (error) {
    if (!(error instanceof DomainError)) throw error
    if (error.code === 'reason_required') throw new HttpError(400, 'invalid_request', `resolutions[${index}].reason`)
    throw conflict('invalid_transition', field)
  }
}

// Atomic apply. The whole write is one D1 batch with a fixed number of statements, whatever the row
// count: rows travel as one JSON parameter and are expanded with json_each, inside the 100-parameter and
// 100 KB statement limits. The guard refuses the batch unless the ledger is still at base_ledger_version,
// the preview is still open and no batch with the same content has been applied.
export async function applyImport(db: D1Database, scope: WorkspaceScope, id: string, body: Row, requestId: string, nowMs: number) {
  onlyKeys(body, ['content_sha256', 'base_ledger_version', 'resolutions'])
  if (typeof body.content_sha256 !== 'string') throw new HttpError(400, 'invalid_request', 'content_sha256')
  if (!Number.isSafeInteger(body.base_ledger_version)) throw new HttpError(400, 'invalid_request', 'base_ledger_version')
  const list = body.resolutions ?? []
  if (!Array.isArray(list) || list.length > 500) throw new HttpError(400, 'invalid_request', 'resolutions')
  const resolutions: Resolution[] = list.map((r, i) => {
    if (!r || typeof r !== 'object' || Object.keys(r).some(k => !['row_no', 'decision', 'reason'].includes(k)) || !Number.isSafeInteger(r.row_no))
      throw new HttpError(400, 'invalid_request', `resolutions[${i}]`)
    return {row_no: r.row_no, decision: pickOne(['keep_register', 'take_import'] as const, r.decision, `resolutions[${i}].decision`),
      reason: r.reason === undefined || r.reason === null ? null : cleanText(r.reason, `resolutions[${i}].reason`, 500)}
  })
  const [batchRows, ws, rows, appliedSame] = await snapshot(db, [
    db.prepare(`SELECT ${BATCH_COLUMNS} FROM import_batches WHERE workspace_id = ? AND id = ?`).bind(scope.workspaceId, id),
    db.prepare("SELECT ledger_version FROM workspaces WHERE id = ? AND status = 'active'").bind(scope.workspaceId),
    db.prepare('SELECT row_no, source_id, action, reason_code, normalized FROM import_rows WHERE workspace_id = ? AND batch_id = ? ORDER BY row_no').bind(scope.workspaceId, id),
    db.prepare("SELECT b2.id FROM import_batches b1 JOIN import_batches b2 ON b2.workspace_id = b1.workspace_id AND b2.content_sha256 = b1.content_sha256 AND b2.status = 'applied' WHERE b1.workspace_id = ? AND b1.id = ?")
      .bind(scope.workspaceId, id)])
  if (!batchRows.length || !ws.length) throw new HttpError(404, 'not_found')
  const batch = batchRows[0]
  if (batch.status === 'applied' || appliedSame.length) throw conflict('already_applied', 'status')
  if (batch.status === 'discarded') throw conflict('preview_closed', 'status')
  if (effectiveStatus(batch, nowMs) === 'expired') throw conflict('preview_expired', 'status')
  if (body.content_sha256 !== batch.content_sha256) throw new HttpError(400, 'invalid_request', 'content_sha256')
  const base = batch.base_ledger_version as number
  if (body.base_ledger_version !== base || ws[0].ledger_version !== base) throw conflict('ledger_changed', 'base_ledger_version')

  const conflicts = rows.filter(r => r.action === 'conflict')
  const byRow = new Map<number, Resolution>()
  resolutions.forEach((r, i) => {
    const row = rows.find(x => x.row_no === r.row_no)
    if (!row || row.action !== 'conflict' || byRow.has(r.row_no)) throw new HttpError(400, 'invalid_request', `resolutions[${i}].row_no`)
    byRow.set(r.row_no, r)
  })
  const unresolved = conflicts.find(r => !byRow.has(r.row_no as number))
  if (unresolved) throw new HttpError(400, 'invalid_request', 'resolutions')
  const touched = [...new Set(rows.map(r => JSON.parse(r.normalized as string).obligation_id).filter(Boolean))] as string[]
  const register = new Map<string, ObligationRow>()
  if (touched.length) {
    const found = (await db.prepare(`SELECT ${OBLIGATION_COLUMNS}, edited_since_import FROM obligations WHERE workspace_id = ? AND id IN (SELECT value FROM json_each(?))`)
      .bind(scope.workspaceId, JSON.stringify(touched)).all<ObligationRow>()).results
    for (const r of found) register.set(r.id, r)
  }
  resolutions.forEach((r, i) => {
    const row = rows.find(x => x.row_no === r.row_no)!
    checkResolution(row, r, register.get(JSON.parse(row.normalized as string).obligation_id), i)
  })

  const at = isoSeconds(nowMs), ns = batch.source_ns as string
  const writes: Row[] = [], revisions: Row[] = []
  const counts = {created: 0, updated: 0, resolved_take_import: 0, resolved_keep_register: 0, unchanged: 0, rejected: 0, missing: 0}
  for (const r of rows) {
    const n = JSON.parse(r.normalized as string)
    const row = n.row as ImportRow | null
    const fields = (ro: ImportRow) => ({category: ro.category, funding: ro.funding, escrow_funded_amount: ro.escrow_funded_amount, status: ro.status,
      outstanding: ro.outstanding, due_at: ro.due_at, label: ro.label, counterparty: ro.counterparty})
    if (r.action === 'create') {
      const oid = newId('obl')
      const state = {id: oid, wallet_id: n.wallet_id, asset_id: row!.asset_id, source_ns: ns, source_id: row!.source_id, ...fields(row!), revision: 1, edited: 0}
      writes.push(state)
      revisions.push({id: oid, revision: 1, kind: 'create', state, reason: null})
      counts.created++
    } else if (r.action === 'update' || (r.action === 'conflict' && byRow.get(r.row_no as number)!.decision === 'take_import')) {
      const current = register.get(n.obligation_id)!
      const resolution = r.action === 'conflict' ? byRow.get(r.row_no as number)! : null
      const state = {id: current.id, wallet_id: current.wallet_id, asset_id: current.asset_id, source_ns: current.source_ns, source_id: current.source_id,
        ...fields(row!), revision: current.revision + 1, edited: 0}
      writes.push(state)
      const kind = resolution ? 'conflict_resolution' : 'import_update'
      revisions.push({id: current.id, revision: state.revision, kind, state, reason: resolution?.reason ?? null})
      if (resolution) counts.resolved_take_import++; else counts.updated++
    } else if (r.action === 'conflict') counts.resolved_keep_register++
    else if (r.action === 'unchanged') counts.unchanged++
    else if (r.action === 'reject') counts.rejected++
    else counts.missing++   // reported only, never cancelled
  }
  const summary = {...JSON.parse(batch.summary as string), applied: counts}
  await guarded(db, [
    guardStatement(db, `(SELECT ledger_version FROM workspaces WHERE id = ? AND status = 'active') = ?
        AND EXISTS (SELECT 1 FROM import_batches WHERE workspace_id = ? AND id = ? AND status = 'previewed')
        AND NOT EXISTS (SELECT 1 FROM import_batches WHERE workspace_id = ? AND content_sha256 = ? AND status = 'applied')`,
      [scope.workspaceId, base, scope.workspaceId, id, scope.workspaceId, batch.content_sha256]),
    db.prepare(`INSERT INTO obligations (workspace_id, id, wallet_id, asset_id, source_kind, source_ns, source_id, category, funding,
        escrow_funded_amount, status, outstanding, due_at, label, counterparty, revision, last_batch_id, edited_since_import)
      SELECT ?, json_extract(j.value, '$.id'), json_extract(j.value, '$.wallet_id'), json_extract(j.value, '$.asset_id'), 'import',
        json_extract(j.value, '$.source_ns'), json_extract(j.value, '$.source_id'), json_extract(j.value, '$.category'), json_extract(j.value, '$.funding'),
        json_extract(j.value, '$.escrow_funded_amount'), json_extract(j.value, '$.status'), json_extract(j.value, '$.outstanding'),
        json_extract(j.value, '$.due_at'), json_extract(j.value, '$.label'), json_extract(j.value, '$.counterparty'),
        json_extract(j.value, '$.revision'), ?, json_extract(j.value, '$.edited')
      FROM json_each(?) AS j WHERE true
      ON CONFLICT (workspace_id, id) DO UPDATE SET category = excluded.category, funding = excluded.funding,
        escrow_funded_amount = excluded.escrow_funded_amount, status = excluded.status, outstanding = excluded.outstanding,
        due_at = excluded.due_at, label = excluded.label, counterparty = excluded.counterparty, revision = excluded.revision,
        last_batch_id = excluded.last_batch_id, edited_since_import = excluded.edited_since_import`)
      .bind(scope.workspaceId, id, JSON.stringify(writes)),
    db.prepare(`INSERT INTO obligation_revisions (workspace_id, obligation_id, revision, kind, fields, reason, actor, batch_id, at)
      SELECT ?, json_extract(j.value, '$.id'), json_extract(j.value, '$.revision'), json_extract(j.value, '$.kind'),
        json_extract(j.value, '$.fields'), json_extract(j.value, '$.reason'), ?, ?, ? FROM json_each(?) AS j`)
      .bind(scope.workspaceId, scope.actor, id, at, JSON.stringify(revisions.map(v => ({...v, fields: stateOf(v.state as Row)})))),
    db.prepare(`UPDATE import_rows SET resolution = (SELECT json_extract(j.value, '$.decision') FROM json_each(?) AS j
        WHERE json_extract(j.value, '$.row_no') = import_rows.row_no) WHERE workspace_id = ? AND batch_id = ? AND action = 'conflict'`)
      .bind(JSON.stringify(resolutions), scope.workspaceId, id),
    db.prepare("UPDATE import_batches SET status = 'applied', applied_at = ?, summary = ? WHERE workspace_id = ? AND id = ?")
      .bind(at, JSON.stringify(summary), scope.workspaceId, id),
    bumpVersion(db, scope), auditStatement(db, scope, 'import.apply', id, requestId, at), unguard(db)
  ], async () => {
    const [b, w] = await snapshot(db, [
      db.prepare('SELECT status FROM import_batches WHERE workspace_id = ? AND id = ?').bind(scope.workspaceId, id),
      db.prepare('SELECT ledger_version FROM workspaces WHERE id = ?').bind(scope.workspaceId)])
    if (!b.length || !w.length) return new HttpError(404, 'not_found')
    if (b[0].status === 'applied') return conflict('already_applied', 'status')
    if (b[0].status !== 'previewed') return conflict('preview_closed', 'status')
    if (w[0].ledger_version !== base) return conflict('ledger_changed', 'base_ledger_version')
    return conflict('already_applied', 'content_sha256')
  })
  return getImport(db, scope, id, nowMs)
}

// ---- Assessment, schedule, coverage -------------------------------------------------------------
// Pending conflicts for one wallet: unresolved conflict rows of open previews that name the wallet, either
// as the file's wallet or as the register row's wallet. Unknown is never counted as zero: the count is required.
const pendingConflictsSql = (walletFilter: boolean) => `SELECT count(*) AS n FROM import_rows r JOIN import_batches b
  ON b.workspace_id = r.workspace_id AND b.id = r.batch_id WHERE r.workspace_id = ? AND r.action = 'conflict' AND b.status = 'previewed'
  AND b.created_at > ?${walletFilter ? " AND (json_extract(r.normalized, '$.wallet_id') = ? OR json_extract(r.normalized, '$.register_wallet_id') = ?)" : ''}`

type Inputs = { wallet: Row, assetStatus: string, observation: Row | null, lastOk: Row | null, reserve: Row | null, obligations: ObligationRow[],
  conflicts: number, reviewedAt: string | null, lastImportAt: string | null }
async function currentInputs(db: D1Database, scope: WorkspaceScope, walletId: string, assetId: string, nowMs: number): Promise<Inputs> {
  const cutoff = isoSeconds(nowMs - PREVIEW_TTL_MS)
  const [wallet, asset, observation, lastOk, reserve, obligations, conflicts, ws, lastImport] = await snapshot(db, [
    db.prepare('SELECT id, address, archived_at FROM wallets WHERE workspace_id = ? AND id = ?').bind(scope.workspaceId, walletId),
    db.prepare('SELECT verification_status FROM assets WHERE asset_id = ?').bind(assetId),
    db.prepare(`SELECT ${OBSERVATION_COLUMNS} FROM observations WHERE workspace_id = ? AND wallet_id = ? AND asset_id = ? ORDER BY observed_at DESC, id DESC LIMIT 1`)
      .bind(scope.workspaceId, walletId, assetId),
    db.prepare(`SELECT ${OBSERVATION_COLUMNS} FROM observations WHERE workspace_id = ? AND wallet_id = ? AND asset_id = ? AND status = 'ok'
      ORDER BY observed_at DESC, id DESC LIMIT 1`).bind(scope.workspaceId, walletId, assetId),
    db.prepare('SELECT amount, revision FROM reserves WHERE workspace_id = ? AND wallet_id = ? AND asset_id = ? AND superseded_at IS NULL').bind(scope.workspaceId, walletId, assetId),
    db.prepare(`SELECT ${OBLIGATION_COLUMNS} FROM obligations WHERE workspace_id = ? AND wallet_id = ? AND asset_id = ? ORDER BY due_at, id`).bind(scope.workspaceId, walletId, assetId),
    db.prepare(pendingConflictsSql(true)).bind(scope.workspaceId, cutoff, walletId, walletId),
    db.prepare('SELECT register_reviewed_at FROM workspaces WHERE id = ?').bind(scope.workspaceId),
    db.prepare("SELECT max(applied_at) AS at FROM import_batches WHERE workspace_id = ? AND status = 'applied'").bind(scope.workspaceId)])
  if (!wallet.length || !ws.length) throw new HttpError(404, 'not_found')
  if (!asset.length) throw new HttpError(400, 'invalid_request', 'asset')
  return {wallet: wallet[0], assetStatus: asset[0].verification_status as string, observation: observation[0] ?? null, lastOk: lastOk[0] ?? null,
    reserve: reserve[0] ?? null,
    obligations: obligations as unknown as ObligationRow[], conflicts: conflicts[0].n as number,
    reviewedAt: ws[0].register_reviewed_at as string | null, lastImportAt: (lastImport[0]?.at as string | null) ?? null}
}
const OBSERVATION_COLUMNS = 'id, status, amount, block_number, block_hash, block_time, observed_at, finality, source_id, error_code'
const toObservation = (o: Row | null, walletId: string, assetId: string): Observation | null => o === null ? null : {
  id: o.id as string, walletId, assetId, status: o.status as Observation['status'], amount: o.amount as string | null,
  blockTime: o.block_time as string | null, errorCode: o.error_code as Observation['errorCode']}

// Runs the pure assessment and shapes the assessment response on the newest stored observation. The route refreshes
// it first when it is over 60 s old (src/app/observe.ts). When the newest observation is not a good reading, the
// previous good one appears only as `last_known`, with its age: historical context that never feeds the arithmetic.
function assessmentBody(inputs: Inputs, walletId: string, assetId: string, asOf: string, proposal: string | null, conflicts: number,
  reviewedAt: string | null, lastImportAt: string | null, assetStatus: string) {
  const a = assessWallet({asOf, walletId, assetId, assetStatus: assetStatus as 'docs_listed', observation: toObservation(inputs.observation, walletId, assetId),
    reserve: inputs.reserve ? inputs.reserve.amount as string : null, obligations: inputs.obligations.map(toObligation), proposal,
    pendingConflicts: conflicts, registerReviewedAt: reviewedAt, lastImportAt})
  const o = inputs.observation
  const {as_of, chain_id, wallet_id, ...rest} = a
  const last = o && o.status !== 'ok' && inputs.lastOk ? inputs.lastOk : null
  return {as_of, chain_id, wallet_id, address: inputs.wallet.address as string, ownership: 'unverified' as const, ...rest,
    observation: a.observation && o ? {id: o.id, block_number: o.block_number, block_hash: o.block_hash, block_time: o.block_time,
      observed_at: o.observed_at, finality: o.finality, source: o.source_id} : null,
    // Context only. The arithmetic above never uses it.
    last_known: last ? {observation_id: last.id, balance: last.amount, block_number: last.block_number, block_time: last.block_time,
      finality: last.finality, age_seconds: (Date.parse(asOf) - Date.parse(last.block_time as string)) / 1000} : null,
    latest_observation: o && o.status !== 'ok' ? {id: o.id, status: o.status, error_code: o.error_code, observed_at: o.observed_at} : null}
}

// A proposal in base units, or null. Callers run this before any chain refresh, so a request that is bound to be
// 400 never reads the chain, so bad input never spends an RPC call; assess() runs it again on the same input.
export const proposalOf = (raw: string | null) => raw === null ? null : String(parseAtomic(raw, 'amount', 'proposal'))

export async function assess(db: D1Database, receiptKeys: string | undefined, scope: WorkspaceScope, walletId: string, assetRef: string,
  proposalRaw: string | null, nowMs: number) {
  const asset = findAsset(assetRef)
  const proposal = proposalOf(proposalRaw)
  const inputs = await currentInputs(db, scope, walletId, asset.assetId, nowMs)
  const asOf = isoSeconds(nowMs)
  const body = assessmentBody(inputs, walletId, asset.assetId, asOf, proposal, inputs.conflicts, inputs.reviewedAt, inputs.lastImportAt, inputs.assetStatus)
  const payload: ReceiptPayload = {ws: scope.workspaceId, wallet: walletId, chain: 46630, asset: asset.assetId, proposal, as_of: asOf,
    obs: (inputs.observation?.id as string | undefined) ?? null, obs_status: (inputs.observation?.status as string | undefined) ?? null,
    last: body.last_known ? body.last_known.observation_id as string : null, obls: inputs.obligations.map(o => [o.id, o.revision]),
    reserve_rev: inputs.reserve ? inputs.reserve.revision as number : null, rules: RULES_VERSION, coverage: 'operator_declared',
    conflicts: inputs.conflicts, excluded: body.excluded.map(e => [e.id, e.reason]),
    asset_status: inputs.assetStatus, reviewed: inputs.reviewedAt, last_import: inputs.lastImportAt}
  return {assessment_id: newId('asm'), ...body, replay_receipt: await signReceipt(receiptKeys, payload)}
}

export async function schedule(db: D1Database, scope: WorkspaceScope, walletId: string, assetRef: string, daysRaw: string, nowMs: number) {
  const asset = findAsset(assetRef)
  const days = /^(1|7|30)$/.test(daysRaw) ? Number(daysRaw) : NaN
  if (!Number.isFinite(days)) throw new HttpError(400, 'invalid_request', 'days')
  const [wallet, rows] = await snapshot(db, [
    db.prepare('SELECT id FROM wallets WHERE workspace_id = ? AND id = ?').bind(scope.workspaceId, walletId),
    db.prepare(`SELECT ${OBLIGATION_COLUMNS} FROM obligations WHERE workspace_id = ? AND wallet_id = ? AND asset_id = ? AND status = 'open' ORDER BY due_at, id`)
      .bind(scope.workspaceId, walletId, asset.assetId)])
  if (!wallet.length) throw new HttpError(404, 'not_found')
  return scheduleWallet({asOf: isoSeconds(nowMs), days, walletId, assetId: asset.assetId, obligations: (rows as unknown as ObligationRow[]).map(toObligation)})
}

// The workspace's coverage, or with `walletIds` (an agent's granted wallets, P7) only what concerns those wallets:
// their manual rows, the import namespaces that feed them, previews and conflicts that name them, their exclusions
// and their observations. Nothing about other wallets is counted.
export async function coverage(db: D1Database, scope: WorkspaceScope, nowMs: number, walletIds: string[] | null = null) {
  const cutoff = isoSeconds(nowMs - PREVIEW_TTL_MS)
  const ids = JSON.stringify(walletIds ?? [])
  const only = (column: string) => walletIds ? ` AND ${column} IN (SELECT value FROM json_each(?))` : ''
  const binds = (...values: unknown[]) => walletIds ? [...values, ids] : values
  const rowNames = walletIds ? ` AND (json_extract(r.normalized, '$.wallet_id') IN (SELECT value FROM json_each(?))
    OR json_extract(r.normalized, '$.register_wallet_id') IN (SELECT value FROM json_each(?)))` : ''
  const [ws, manual, imports, previews, conflicts, excluded, wallets, observations] = await snapshot(db, [
    db.prepare('SELECT register_reviewed_at FROM workspaces WHERE id = ?').bind(scope.workspaceId),
    db.prepare(`SELECT count(*) AS n FROM obligations WHERE workspace_id = ? AND source_kind = 'manual'${only('wallet_id')}`).bind(...binds(scope.workspaceId)),
    db.prepare(`SELECT source_ns, id, applied_at FROM import_batches b WHERE workspace_id = ? AND status = 'applied' AND applied_at =
      (SELECT max(applied_at) FROM import_batches WHERE workspace_id = b.workspace_id AND source_ns = b.source_ns AND status = 'applied')${walletIds
        ? " AND source_ns IN (SELECT source_ns FROM obligations WHERE workspace_id = b.workspace_id AND source_kind = 'import' AND wallet_id IN (SELECT value FROM json_each(?)))" : ''}
      ORDER BY source_ns, id`).bind(...binds(scope.workspaceId)),
    db.prepare(`SELECT count(*) AS n FROM import_batches b WHERE workspace_id = ? AND status = 'previewed' AND created_at > ?${walletIds
      ? ` AND EXISTS (SELECT 1 FROM import_rows r WHERE r.workspace_id = b.workspace_id AND r.batch_id = b.id${rowNames})` : ''}`)
      .bind(...(walletIds ? [scope.workspaceId, cutoff, ids, ids] : [scope.workspaceId, cutoff])),
    db.prepare(pendingConflictsSql(false) + rowNames).bind(...(walletIds ? [scope.workspaceId, cutoff, ids, ids] : [scope.workspaceId, cutoff])),
    db.prepare(`SELECT CASE WHEN status <> 'open' THEN status ELSE 'escrow_funded' END AS reason FROM obligations
      WHERE workspace_id = ? AND (status <> 'open' OR funding = 'escrow_funded')${only('wallet_id')}`).bind(...binds(scope.workspaceId)),
    db.prepare(`SELECT id FROM wallets WHERE workspace_id = ? AND archived_at IS NULL${only('id')} ORDER BY created_at, id`).bind(...binds(scope.workspaceId)),
    db.prepare(coverageLatestSql(walletIds !== null)).bind(...binds(scope.workspaceId))])
  if (!ws.length) throw new HttpError(404, 'not_found')
  const seenNs = new Set<string>()
  const assets = ['eip155:46630/slip44:60', findAsset('USDG').assetId]
  return coverageReport({
    asOf: isoSeconds(nowMs), manualCount: manual[0].n as number,
    imports: imports.filter(i => !seenNs.has(i.source_ns as string) && seenNs.add(i.source_ns as string))
      .map(i => ({namespace: i.source_ns as string, lastBatchId: i.id as string, lastAppliedAt: i.applied_at as string})),
    pendingPreviews: previews[0].n as number, pendingConflicts: conflicts[0].n as number,
    excluded: excluded.map(e => ({reason: e.reason as string})), registerReviewedAt: ws[0].register_reviewed_at as string | null,
    observations: wallets.flatMap(w => assets.map(a => {
      const o = observations.find(x => x.wallet_id === w.id && x.asset_id === a)
      return {walletId: w.id as string, assetId: a, status: (o?.status as Observation['status'] | undefined) ?? null, blockTime: (o?.block_time as string | undefined) ?? null}
    }))
  })
}

// The newest observation of each wallet the report covers (not archived, and only the given ones if any), per
// asset: one index seek each (migration 0006). Archived wallets never reached the report, so they are not read.
export const coverageLatestSql = (filtered: boolean) => `SELECT o.wallet_id, o.asset_id, o.status, o.block_time
  FROM wallets w CROSS JOIN assets a CROSS JOIN observations o ON o.workspace_id = w.workspace_id AND o.id =
    (SELECT id FROM observations WHERE workspace_id = w.workspace_id AND wallet_id = w.id AND asset_id = a.asset_id ORDER BY observed_at DESC, id DESC LIMIT 1)
  WHERE w.workspace_id = ? AND w.archived_at IS NULL${filtered ? ' AND w.id IN (SELECT value FROM json_each(?))' : ''}`

// ---- Replay -----------------------------------------------------------------------------------
// Order: signature, then the caller's current permission for that workspace and wallet, then recompute with
// the original as_of and the original inputs, read back from revision history. Missing history is 410
// replay_expired, never a substitute. Later changes go in changes_since, never into the replayed figures.
export async function replay(db: D1Database, receiptKeys: string | undefined, scope: WorkspaceScope, body: Row, nowMs: number) {
  onlyKeys(body, ['receipt'])
  const p = await verifyReceipt(receiptKeys, body.receipt)
  if (p.ws !== scope.workspaceId) throw new HttpError(404, 'not_found')
  if (p.rules !== RULES_VERSION) throw new HttpError(410, 'replay_expired', 'rules')
  const current = await currentInputs(db, scope, p.wallet, p.asset, nowMs)   // 404 if the wallet is gone
  const pairs = JSON.stringify(p.obls.map(([id, revision]) => ({id, revision})))
  const [obs, lastOk, revs, reserve] = await snapshot(db, [
    db.prepare(`SELECT ${OBSERVATION_COLUMNS} FROM observations WHERE workspace_id = ? AND id = ?`).bind(scope.workspaceId, p.obs ?? ''),
    db.prepare(`SELECT ${OBSERVATION_COLUMNS} FROM observations WHERE workspace_id = ? AND id = ?`).bind(scope.workspaceId, p.last ?? ''),
    db.prepare(`SELECT obligation_id, revision, fields FROM obligation_revisions WHERE workspace_id = ? AND (obligation_id, revision) IN
      (SELECT json_extract(value, '$.id'), json_extract(value, '$.revision') FROM json_each(?))`).bind(scope.workspaceId, pairs),
    db.prepare('SELECT amount, revision FROM reserves WHERE workspace_id = ? AND wallet_id = ? AND asset_id = ? AND revision = ?')
      .bind(scope.workspaceId, p.wallet, p.asset, p.reserve_rev ?? -1)])
  if ((p.obs !== null && !obs.length) || (p.last !== null && !lastOk.length) || revs.length !== p.obls.length || (p.reserve_rev !== null && !reserve.length))
    throw new HttpError(410, 'replay_expired')
  const obligations = p.obls.map(([id, revision]) => {
    const r = revs.find(x => x.obligation_id === id && x.revision === revision)!
    return {...JSON.parse(r.fields as string), id, revision} as ObligationRow
  })
  // The observation with its status at the time: a later reorg marks it superseded, which changes_since reports.
  const original = p.obs === null ? null : {...obs[0], status: p.obs_status}
  const inputs: Inputs = {...current, observation: original, lastOk: lastOk[0] ?? null, reserve: reserve[0] ?? null, obligations}
  const replayed = assessmentBody(inputs, p.wallet, p.asset, p.as_of, p.proposal, p.conflicts, p.reviewed, p.last_import, p.asset_status)
  if (JSON.stringify(replayed.excluded.map(e => [e.id, e.reason])) !== JSON.stringify(p.excluded)) throw new Error('Replay does not reproduce its exclusions')
  const then = new Map(p.obls)
  const changes = {
    obligations_revised: current.obligations.filter(o => then.has(o.id) && then.get(o.id) !== o.revision)
      .map(o => ({id: o.id, from_revision: then.get(o.id), to_revision: o.revision, status: o.status})),
    obligations_added: current.obligations.filter(o => !then.has(o.id)).map(o => ({id: o.id, revision: o.revision, status: o.status})),
    reserve: (current.reserve?.revision ?? null) === p.reserve_rev ? null
      : {from_revision: p.reserve_rev, to_revision: current.reserve?.revision ?? null},
    pending_conflicts: current.conflicts === p.conflicts ? null : {from: p.conflicts, to: current.conflicts},
    observation: {latest_id: (current.observation?.id as string | undefined) ?? null, replaced: (current.observation?.id ?? null) !== p.obs,
      reorged: p.obs !== null && obs[0].status !== p.obs_status && obs[0].status === 'superseded'},
    asset_status: current.assetStatus === p.asset_status ? null : {from: p.asset_status, to: current.assetStatus}
  }
  return {replayed, changes_since: changes, replayed_at: isoSeconds(nowMs)}
}
