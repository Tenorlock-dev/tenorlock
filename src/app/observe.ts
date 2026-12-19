// Balance observations (F7, MVP-PLAN §8, §10). A refresh reads both assets of one wallet at one block and
// stores one observation per asset. Failure is stored as a failure (`unavailable`, `chain_mismatch`,
// `asset_mismatch`), never as zero, and the arithmetic never falls back to an older reading.
//
// Lifecycle:
// - Minimum age 60 s: a refresh is skipped while every readable asset of the wallet has an observation newer
//   than that. The same rule applies to the refresh button and to assessments.
// - Shared cache 30 s: an `ok` read of the same address (public data) is reused, keyed by chain and address.
// - Reorg: a new `ok` reading at block N with hash H marks this workspace's stored `ok` observations at block N
//   with another hash as `superseded`.
// - Retention: the newest 50 per wallet and asset. Replay of an assessment whose observation was pruned is 410.
// - Disabled assets (`mismatch`) are not read at all.
// - Concurrency: the write is one guarded batch that also checks no other refresh wrote since this one looked,
//   so two simultaneous refreshes store one reading.
import { ASSETS, CHAIN_ID, type Asset } from '../core.ts'
import type { ChainRead, ChainReader } from '../chain/reader.ts'
import { RpcBudgetError } from '../chain/rpc.ts'
import type { WorkspaceScope } from './scope.ts'
import { snapshot } from './store.ts'
import { guardStatement, guarded, unguard } from './register.ts'
import { HttpError, isoSeconds, newId } from './util.ts'

export const MIN_REFRESH_AGE_MS = 60_000
export const CACHE_TTL_MS = 30_000
export const KEEP_OBSERVATIONS = 50

export type CachedRead = { read: Extract<ChainRead, {status: 'ok'}>, readAtMs: number }
export interface ReadCache {
  get(key: string): Promise<CachedRead | null>
  put(key: string, value: CachedRead): Promise<void>
}
// readerFor, when present, gives a reader whose every attempt is reserved against the RPC ceiling for that address.
export type Chain = { reader: ChainReader, cache: ReadCache | null, requests: () => number, readerFor?: (address: string) => ChainReader }

type Row = Record<string, unknown>
const COLUMNS = 'id, asset_id, status, amount, block_number, block_hash, block_time, observed_at, finality, source_id, error_code'
export const observationView = (o: Row) => ({id: o.id, asset_id: o.asset_id, status: o.status, amount: o.amount, block_number: o.block_number,
  block_hash: o.block_hash, block_time: o.block_time, observed_at: o.observed_at, finality: o.finality, source: o.source_id, error_code: o.error_code})

// Every "newest observation" lookup goes asset by asset from the small assets table, so each one is a single
// seek on observations_latest_by_id (migration 0006) instead of a scan of the wallet's retained history.
// Exported for scripts/obs-bench.mjs and the differential tests, which compare them with the earlier forms.
const per = (column: string) => `(SELECT ${column} FROM observations WHERE workspace_id = ? AND wallet_id = ? AND asset_id = a.asset_id`
export const LATEST_AT_SQL = `SELECT asset_id, at FROM (SELECT a.asset_id, ${per('max(observed_at)')}) AS at FROM assets a) WHERE at IS NOT NULL`
export const NEWEST_SQL = `coalesce((SELECT max(${per('max(observed_at)')})) FROM assets a), '')`
// Keeps the newest KEEP_OBSERVATIONS per asset: deletes what sorts after the KEEP-th newest by (observed_at, id).
// The inner query names the wallet; the outer DELETE finds each row by its primary key.
export const PRUNE_SQL = `DELETE FROM observations WHERE workspace_id = ? AND id IN (SELECT o.id FROM assets a
  CROSS JOIN observations o ON o.workspace_id = ? AND o.wallet_id = ? AND o.asset_id = a.asset_id AND (o.observed_at, o.id) <
    (SELECT observed_at, id FROM observations WHERE workspace_id = ? AND wallet_id = ? AND asset_id = a.asset_id
      ORDER BY observed_at DESC, id DESC LIMIT 1 OFFSET ?))`
const QUALIFIED = 'o.id, o.asset_id, o.status, o.amount, o.block_number, o.block_hash, o.block_time, o.observed_at, o.finality, o.source_id, o.error_code'
export const OBSERVE_LATEST_SQL = `SELECT ${QUALIFIED} FROM assets a CROSS JOIN observations o ON o.workspace_id = ? AND o.id =
  (SELECT id FROM observations WHERE workspace_id = ? AND wallet_id = ? AND asset_id = a.asset_id ORDER BY observed_at DESC, id DESC LIMIT 1)
  ORDER BY a.asset_id`

export type RefreshResult = { refreshed: boolean, reason: 'min_age' | 'reads_disabled' | 'assets_disabled' | 'concurrent' | 'rpc_budget' | null, outcome: string | null }

export async function refresh(db: D1Database, chain: Chain | null, scope: WorkspaceScope, walletId: string, nowMs: number): Promise<RefreshResult> {
  const [wallet, assets, latest] = await snapshot(db, [
    db.prepare('SELECT id, address FROM wallets WHERE workspace_id = ? AND id = ?').bind(scope.workspaceId, walletId),
    db.prepare('SELECT asset_id, verification_status FROM assets').bind(),
    db.prepare(LATEST_AT_SQL).bind(scope.workspaceId, walletId)])
  if (!wallet.length) throw new HttpError(404, 'not_found')
  const status = new Map(assets.map(a => [a.asset_id as string, a.verification_status as string]))
  const readable: Asset[] = ASSETS.filter(a => status.get(a.assetId) !== undefined && status.get(a.assetId) !== 'mismatch')
  if (!readable.length) return {refreshed: false, reason: 'assets_disabled', outcome: null}
  const at = new Map(latest.map(l => [l.asset_id as string, l.at as string]))
  if (readable.every(a => at.has(a.assetId) && nowMs - Date.parse(at.get(a.assetId)!) < MIN_REFRESH_AGE_MS))
    return {refreshed: false, reason: 'min_age', outcome: null}
  if (!chain) return {refreshed: false, reason: 'reads_disabled', outcome: null}

  const address = wallet[0].address as string
  const key = `${CHAIN_ID}:${address.toLowerCase()}`
  let read: ChainRead | null = null, readAtMs = nowMs, outcome: string
  const cached = chain.cache ? await chain.cache.get(key).catch(() => null) : null
  if (cached && nowMs - cached.readAtMs >= 0 && nowMs - cached.readAtMs < CACHE_TTL_MS && readable.every(a => cached.read.assets.some(r => r.assetId === a.assetId))) {
    read = cached.read; readAtMs = cached.readAtMs; outcome = 'cached'
  } else {
    // A refused reservation (no open window, the ceiling reached, the address not listed) sends nothing and
    // writes nothing: the stored observations stay as they were, and their age shows.
    try { read = await (chain.readerFor ? chain.readerFor(address) : chain.reader).readBalances(address, readable) } catch (error) {
      if (error instanceof RpcBudgetError) return {refreshed: false, reason: 'rpc_budget', outcome: null}
      throw error
    }
    outcome = read.status === 'ok' ? 'ok' : read.status === 'chain_mismatch' ? 'chain_mismatch' : read.errorCode
    if (read.status === 'ok' && chain.cache) await chain.cache.put(key, {read, readAtMs: nowMs}).catch(() => {})
  }

  const observedAt = isoSeconds(readAtMs)
  const rows = readable.map(a => {
    const base = {id: newId('obs'), asset_id: a.assetId, observed_at: observedAt, source_id: chain.reader.sourceId,
      amount: null as string | null, block_number: null as string | null, block_hash: null as string | null, block_time: null as string | null,
      finality: 'unknown', error_code: null as string | null, status: 'unavailable'}
    if (read!.status === 'chain_mismatch') return {...base, status: 'chain_mismatch', error_code: 'chain_mismatch'}
    if (read!.status === 'unavailable') return {...base, error_code: read!.errorCode}
    const r = read!.assets.find(x => x.assetId === a.assetId)!
    const pinned = {...base, block_number: read!.block.number, block_hash: read!.block.hash, block_time: read!.block.time, finality: read!.finality}
    return r.status === 'ok' ? {...pinned, status: 'ok', amount: r.amount} : {...pinned, status: 'asset_mismatch', error_code: r.errorCode}
  })
  const newest = latest.map(l => l.at as string).sort().at(-1) ?? ''
  const statements = [
    // Only if the wallet still exists and nobody stored a newer reading since this refresh looked.
    guardStatement(db, `EXISTS (SELECT 1 FROM wallets WHERE workspace_id = ? AND id = ?)
      AND ${NEWEST_SQL} = ?`,
      [scope.workspaceId, walletId, scope.workspaceId, walletId, newest]),
    db.prepare(`INSERT INTO observations (workspace_id, id, wallet_id, asset_id, status, amount, block_number, block_hash, block_time, observed_at,
        finality, source_id, error_code)
      SELECT ?, json_extract(j.value, '$.id'), ?, json_extract(j.value, '$.asset_id'), json_extract(j.value, '$.status'), json_extract(j.value, '$.amount'),
        json_extract(j.value, '$.block_number'), json_extract(j.value, '$.block_hash'), json_extract(j.value, '$.block_time'),
        json_extract(j.value, '$.observed_at'), json_extract(j.value, '$.finality'), json_extract(j.value, '$.source_id'), json_extract(j.value, '$.error_code')
      FROM json_each(?) AS j`).bind(scope.workspaceId, walletId, JSON.stringify(rows))]
  if (read.status === 'ok')
    statements.push(db.prepare(`UPDATE observations SET status = 'superseded' WHERE workspace_id = ? AND block_number = ? AND block_hash <> ? AND status = 'ok'`)
      .bind(scope.workspaceId, read.block.number, read.block.hash))
  statements.push(
    db.prepare(PRUNE_SQL).bind(scope.workspaceId, scope.workspaceId, walletId, scope.workspaceId, walletId, KEEP_OBSERVATIONS - 1),
    db.prepare(`INSERT INTO rpc_usage (day, source_id, outcome, reads, requests) VALUES (?, ?, ?, 1, ?)
      ON CONFLICT (day, source_id, outcome) DO UPDATE SET reads = reads + 1, requests = requests + excluded.requests`)
      .bind(isoSeconds(nowMs).slice(0, 10), chain.reader.sourceId, outcome, chain.requests()),
    unguard(db))
  try {
    await guarded(db, statements, async () => new HttpError(409, 'conflict'))
  } catch (error) {
    if (error instanceof HttpError && error.status === 409) {
      const still = await db.prepare('SELECT id FROM wallets WHERE workspace_id = ? AND id = ?').bind(scope.workspaceId, walletId).first()
      if (!still) throw new HttpError(404, 'not_found')
      return {refreshed: false, reason: 'concurrent', outcome}
    }
    throw error
  }
  return {refreshed: true, reason: null, outcome}
}

// POST /api/v1/wallets/{id}/observe: after the refresh (minimum age applies), the newest observation per asset.
export async function observeWallet(db: D1Database, scope: WorkspaceScope, walletId: string, result: RefreshResult) {
  const rows = (await db.prepare(OBSERVE_LATEST_SQL).bind(scope.workspaceId, scope.workspaceId, walletId).all<Row>()).results
  return {wallet_id: walletId, refreshed: result.refreshed, skipped_reason: result.reason, observations: rows.map(observationView)}
}

// GET /api/v1/wallets/{id}/observations[?asset=]: the retained history, newest first.
export async function observationHistory(db: D1Database, scope: WorkspaceScope, walletId: string, assetId: string | null) {
  const [wallet, rows] = await snapshot(db, [
    db.prepare('SELECT id FROM wallets WHERE workspace_id = ? AND id = ?').bind(scope.workspaceId, walletId),
    db.prepare(`SELECT ${COLUMNS} FROM observations WHERE workspace_id = ? AND wallet_id = ? AND (? IS NULL OR asset_id = ?)
      ORDER BY observed_at DESC, id DESC`).bind(scope.workspaceId, walletId, assetId, assetId)])
  if (!wallet.length) throw new HttpError(404, 'not_found')
  return {wallet_id: walletId, observations: rows.map(observationView)}
}

// Asset verification (§10). Runs at the gated live check and then daily. A mismatch disables the asset at once
// (fail closed). Promotion from docs_listed to chain_verified happens only when the owner runs the check with
// `promote` after reviewing it. Re-enabling a disabled asset is also an owner step, outside this function.
export async function verifyAssets(db: D1Database, reader: ChainReader, nowMs: number, {promote = false}: {promote?: boolean} = {}) {
  const v = await reader.verifyAssets()
  const at = isoSeconds(nowMs)
  const statements: D1PreparedStatement[] = []
  const report: {asset_id: string, outcome: string, effect: string, detail: string | null}[] = []
  for (const asset of ASSETS) {
    const r = v.status === 'ok' ? v.assets.find(x => x.assetId === asset.assetId)! : null
    const outcome = v.status === 'ok' ? r!.outcome : v.status === 'chain_mismatch' ? 'chain_mismatch' : 'unavailable'
    // A wrong chain or a mismatch disables. An unavailable check changes nothing: absence of evidence is not a mismatch.
    const effect = outcome === 'mismatch' || outcome === 'chain_mismatch' ? 'disabled' : outcome === 'verified' && promote ? 'promoted' : 'none'
    const detail = v.status === 'ok' ? r!.detail : v.status === 'chain_mismatch' ? `chain ${v.chainId}` : v.errorCode
    statements.push(db.prepare(`INSERT INTO asset_checks (id, asset_id, checked_at, outcome, block_number, block_hash, code_present, decimals, symbol,
        detail, source_id, effect) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .bind(newId('chk'), asset.assetId, at, outcome, v.status === 'ok' ? v.block.number : null, v.status === 'ok' ? v.block.hash : null,
        r?.codePresent === null || r === null ? null : r.codePresent ? 1 : 0, r?.decimals ?? null, r?.symbol?.slice(0, 64) ?? null, detail, reader.sourceId, effect))
    if (effect === 'disabled') statements.push(db.prepare("UPDATE assets SET verification_status = 'mismatch' WHERE asset_id = ?").bind(asset.assetId))
    if (effect === 'promoted') statements.push(db.prepare(`UPDATE assets SET verification_status = 'chain_verified', verified_at = ?, verified_block = ?
      WHERE asset_id = ? AND verification_status = 'docs_listed'`).bind(at, v.status === 'ok' ? v.block.number : null, asset.assetId))
    report.push({asset_id: asset.assetId, outcome, effect, detail})
  }
  await db.batch(statements)
  return {checked_at: at, status: v.status, block: v.status === 'ok' ? v.block : null, assets: report}
}
