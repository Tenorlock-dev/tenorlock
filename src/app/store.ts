// LedgerStore over D1. Every scoped function takes a WorkspaceScope and puts
// workspace_id = ? in every query, so a row of another workspace is simply not found (404, not 403).
// Lookups that run before a scope exists (sign-in, agent credentials) are grouped and marked auth-only.
import type { WorkspaceScope } from './scope.ts'
import { HttpError, cleanText, isoSeconds, newId } from './util.ts'
import { hashAll, mirrorStatements, allDeletions, logPosition, subjectHash, type DeletionKind } from './control.ts'
import { narrow, type CheckpointGate } from './checkpoint.ts'

// What a narrowing change needs besides CONTROL: the checkpoint binding and this deployment's epoch.
export type Guard = { checkpoint: CheckpointGate | undefined, epoch: string | undefined }
// A narrowing change that reached CONTROL but could not be confirmed to the checkpoint is in force, and the next
// request confirms it. The caller is told 503 so it does not take the result as fully recorded, and may retry.
const confirmed = (committed: boolean) => { if (!committed) throw new HttpError(503, 'storage_unavailable') }

// Raises the ledger's copy of the control log position (never lowers it). See control_sync.
export const syncStatement = (db: D1Database, seq: number) =>
  db.prepare('UPDATE control_sync SET deletion_seq = max(deletion_seq, ?) WHERE id = 1').bind(seq)
// CONTROL's narrowing-chain position after a change the ledger mirrors, only ever forward. Recovery uses it to
// tell whether the ledger still holds every change the checkpoint confirmed.
export const chainSyncStatement = (db: D1Database, chain: {seq: number, head: string}) =>
  db.prepare('UPDATE control_sync SET chain_seq = ?, chain_head = ? WHERE id = 1 AND chain_seq < ?').bind(chain.seq, chain.head, chain.seq)
import { MAX_AGENT_DAYS, mintAgentToken } from './tokens.ts'
import { DomainError, findAsset, formatUnits } from '../core.ts'
import { checkAddress } from '../chain/address.ts'
import { createOnce, earlierResult, recordStatement, type CreateRequest } from './requests.ts'

export const TOOLS = ['get_balances', 'get_commitments', 'get_available_funds', 'check_affordability',
  'get_commitment_schedule', 'get_data_coverage'] as const
// Tables holding workspace rows, children first, so a purge never trips a foreign key.
// control_sync is global (one row), not a workspace table.
export const WORKSPACE_TABLES = ['import_rows', 'import_batches', 'obligation_revisions', 'obligations', 'reserves',
  'observations', 'agent_grants', 'agents', 'operator_service_tokens', 'wallets', 'audit_events', 'create_requests'] as const
const DAY_MS = 86_400_000

// ---- Auth-only lookups (called from src/app/auth.ts before a scope exists) --------------------------
export type OperatorRow = { id: string, email: string, workspace_id: string, status: string }
export async function findOperator(db: D1Database, sub: string): Promise<OperatorRow | null> {
  return db.prepare('SELECT o.id, o.email, w.id AS workspace_id, w.status FROM operators o JOIN workspaces w ON w.operator_id = o.id WHERE o.access_sub = ?')
    .bind(sub).first<OperatorRow>()
}
// First sign-in of an invited operator creates exactly one operator and one workspace.
export async function provisionOperator(db: D1Database, sub: string, email: string, nowMs: number): Promise<OperatorRow> {
  const operatorId = newId('opr'), workspaceId = newId('wsp'), at = isoSeconds(nowMs)
  try {
    await db.batch([
      db.prepare('INSERT INTO operators (id, access_sub, email, created_at) VALUES (?, ?, ?, ?)').bind(operatorId, sub, email, at),
      db.prepare('INSERT INTO workspaces (id, operator_id, name, created_at) VALUES (?, ?, ?, ?)').bind(workspaceId, operatorId, 'Workspace', at)
    ])
  } catch {
    const existing = await findOperator(db, sub)   // a concurrent first request won the race
    if (existing) return existing
    throw new HttpError(503, 'storage_unavailable')
  }
  return {id: operatorId, email, workspace_id: workspaceId, status: 'active'}
}
export type ServiceBinding = { workspace_id: string, operator_id: string, revoked_at: string | null, status: string }
export async function findServiceBinding(db: D1Database, identity: string): Promise<ServiceBinding | null> {
  return db.prepare('SELECT s.workspace_id, s.operator_id, s.revoked_at, w.status FROM operator_service_tokens s JOIN workspaces w ON w.id = s.workspace_id WHERE s.access_service_identity = ?')
    .bind(identity).first<ServiceBinding>()
}
export type AgentRow = { workspace_id: string, id: string, token_hash: string, expires_at: string, revoked_at: string | null, last_used_at: string | null, grant_version: number }
export async function findAgent(db: D1Database, agentId: string): Promise<AgentRow | null> {
  return db.prepare('SELECT workspace_id, id, token_hash, expires_at, revoked_at, last_used_at, grant_version FROM agents WHERE id = ?').bind(agentId).first<AgentRow>()
}
// last_used_at is written at most once an hour, to save writes.
export async function touchAgent(db: D1Database, agent: AgentRow, nowMs: number) {
  if (agent.last_used_at && nowMs - Date.parse(agent.last_used_at) < 3_600_000) return
  await db.prepare('UPDATE agents SET last_used_at = ? WHERE workspace_id = ? AND id = ?').bind(isoSeconds(nowMs), agent.workspace_id, agent.id).run()
}

// Reads that span several queries run as one D1 batch, which is one transaction: they see a single
// consistent state even when a deletion or revocation lands at the same moment (see the concurrency tests).
export async function snapshot(db: D1Database, statements: D1PreparedStatement[]): Promise<Record<string, unknown>[][]> {
  return (await db.batch(statements)).map(r => (r.results ?? []) as Record<string, unknown>[])
}

// ---- Scoped reads ---------------------------------------------------------------------------------
export async function getMe(db: D1Database, scope: WorkspaceScope) {
  const row = await db.prepare(`SELECT o.id AS operator_id, o.email, w.id, w.name, w.status, w.ledger_version, w.register_reviewed_at, w.created_at
    FROM workspaces w JOIN operators o ON o.id = w.operator_id WHERE w.id = ?`).bind(scope.workspaceId).first<Record<string, unknown>>()
  if (!row) throw new HttpError(404, 'not_found')
  return {operator: {id: row.operator_id, email: row.email},
    workspace: {id: row.id, name: row.name, status: row.status, ledger_version: row.ledger_version,
      register_reviewed_at: row.register_reviewed_at, created_at: row.created_at}}
}

const WALLET_COLUMNS = 'id, chain_id, address, label, ownership, archived_at, created_at'
export async function listWallets(db: D1Database, scope: WorkspaceScope) {
  return (await db.prepare(`SELECT ${WALLET_COLUMNS} FROM wallets WHERE workspace_id = ? ORDER BY created_at, id`).bind(scope.workspaceId).all()).results
}
export async function getWallet(db: D1Database, scope: WorkspaceScope, id: string) {
  const row = await db.prepare(`SELECT ${WALLET_COLUMNS} FROM wallets WHERE workspace_id = ? AND id = ?`).bind(scope.workspaceId, id).first()
  if (!row) throw new HttpError(404, 'not_found')
  return row
}

export const OBLIGATION_COLUMNS = 'id, wallet_id, asset_id, source_kind, source_ns, source_id, category, funding, escrow_funded_amount, status, outstanding, due_at, label, counterparty, revision'
export async function listObligations(db: D1Database, scope: WorkspaceScope, walletId: string | null) {
  const sql = `SELECT ${OBLIGATION_COLUMNS} FROM obligations WHERE workspace_id = ?${walletId ? ' AND wallet_id = ?' : ''} ORDER BY due_at, id`
  if (walletId === null) return (await db.prepare(sql).bind(scope.workspaceId).all()).results
  const [wallet, rows] = await snapshot(db, [
    db.prepare('SELECT id FROM wallets WHERE workspace_id = ? AND id = ?').bind(scope.workspaceId, walletId),
    db.prepare(sql).bind(scope.workspaceId, walletId)])
  if (!wallet.length) throw new HttpError(404, 'not_found')
  return rows
}
export async function getObligation(db: D1Database, scope: WorkspaceScope, id: string) {
  const [rows, revisions] = await snapshot(db, [
    db.prepare(`SELECT ${OBLIGATION_COLUMNS} FROM obligations WHERE workspace_id = ? AND id = ?`).bind(scope.workspaceId, id),
    db.prepare('SELECT revision, kind, fields, reason, actor, batch_id, at FROM obligation_revisions WHERE workspace_id = ? AND obligation_id = ? ORDER BY revision')
      .bind(scope.workspaceId, id)])
  if (!rows.length) throw new HttpError(404, 'not_found')
  return {...rows[0], revisions}
}
const agentStatements = (db: D1Database, scope: WorkspaceScope) => [
  db.prepare('SELECT id, name, token_prefix, created_at, expires_at, revoked_at, last_used_at FROM agents WHERE workspace_id = ? ORDER BY created_at, id').bind(scope.workspaceId),
  db.prepare('SELECT agent_id, kind, value FROM agent_grants WHERE workspace_id = ? ORDER BY agent_id, kind, value').bind(scope.workspaceId)]
const joinAgents = (agents: Record<string, unknown>[], grants: Record<string, unknown>[]) =>
  agents.map(a => ({...a, id: a.id as string, grants: grants.filter(g => g.agent_id === a.id).map(({kind, value}) => ({kind, value}))}))
export async function listAgents(db: D1Database, scope: WorkspaceScope) {
  const [agents, grants] = await snapshot(db, agentStatements(db, scope))
  return joinAgents(agents, grants)
}
export async function agentGrants(db: D1Database, scope: WorkspaceScope, agentId: string) {
  const rows = (await db.prepare('SELECT kind, value FROM agent_grants WHERE workspace_id = ? AND agent_id = ?')
    .bind(scope.workspaceId, agentId).all<{kind: string, value: string}>()).results
  return {wallets: new Set(rows.filter(r => r.kind === 'wallet').map(r => r.value)), tools: new Set(rows.filter(r => r.kind === 'tool').map(r => r.value))}
}

// ---- Scoped writes (operator only). Each one also writes an audit event with IDs, never content. ------
export const auditStatement = (db: D1Database, scope: WorkspaceScope, action: string, targetId: string | null, requestId: string, at: string) =>
  db.prepare('INSERT INTO audit_events (workspace_id, id, actor, action, target_id, at, request_id) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .bind(scope.workspaceId, newId('aud'), scope.actor, action, targetId, at, requestId)
export const bumpVersion = (db: D1Database, scope: WorkspaceScope) =>
  db.prepare('UPDATE workspaces SET ledger_version = ledger_version + 1 WHERE id = ?').bind(scope.workspaceId)

export async function createWallet(db: D1Database, scope: WorkspaceScope, body: Record<string, unknown>, requestId: string, nowMs: number) {
  // Syntax, then the EIP-55 checksum for mixed case (P6). The address is kept exactly as written.
  let address: string
  try { address = checkAddress(body.address).address } catch (error) {
    throw new HttpError(400, 'invalid_request', 'address', error instanceof DomainError && error.code === 'bad_checksum' ? 'bad_checksum' : undefined)
  }
  const label = cleanText(body.label, 'label', 120)
  const id = newId('wal'), at = isoSeconds(nowMs)
  const exists = await db.prepare('SELECT id FROM wallets WHERE workspace_id = ? AND chain_id = 46630 AND address_lc = ?')
    .bind(scope.workspaceId, address.toLowerCase()).first()
  if (exists) throw new HttpError(409, 'conflict', 'address')
  await db.batch([
    db.prepare('INSERT INTO wallets (workspace_id, id, chain_id, address, address_lc, label, created_at) VALUES (?, ?, 46630, ?, ?, ?, ?)')
      .bind(scope.workspaceId, id, address, address.toLowerCase(), label, at),
    bumpVersion(db, scope), auditStatement(db, scope, 'wallet.create', id, requestId, at)
  ])
  return getWallet(db, scope, id)
}
export async function updateWallet(db: D1Database, scope: WorkspaceScope, id: string, body: Record<string, unknown>, requestId: string, nowMs: number) {
  await getWallet(db, scope, id)
  if (Object.keys(body).some(k => k !== 'label' && k !== 'archived') || !Object.keys(body).length) throw new HttpError(400, 'invalid_request', 'body')
  const at = isoSeconds(nowMs)
  const statements = []
  if (body.label !== undefined)
    statements.push(db.prepare('UPDATE wallets SET label = ? WHERE workspace_id = ? AND id = ?').bind(cleanText(body.label, 'label', 120), scope.workspaceId, id))
  if (body.archived !== undefined) {
    if (typeof body.archived !== 'boolean') throw new HttpError(400, 'invalid_request', 'archived')
    statements.push(db.prepare('UPDATE wallets SET archived_at = ? WHERE workspace_id = ? AND id = ?').bind(body.archived ? at : null, scope.workspaceId, id))
  }
  await db.batch([...statements, bumpVersion(db, scope), auditStatement(db, scope, 'wallet.update', id, requestId, at)])
  return getWallet(db, scope, id)
}

// A token is shown once and never stored, so a repeat of a keyed create cannot be answered with it: it is 409
// duplicate_request, naming the agent the first request made. The operator revokes that agent and creates another.
const duplicateAgent = (agentId: string) => new HttpError(409, 'conflict', null, 'duplicate_request', {agent_id: agentId})
export async function createAgent(db: D1Database, scope: WorkspaceScope, body: Record<string, unknown>, req: CreateRequest | null, requestId: string, nowMs: number) {
  if (Object.keys(body).some(k => k !== 'name' && k !== 'expires_at')) throw new HttpError(400, 'invalid_request', 'body')
  const name = cleanText(body.name, 'name', 60)
  const latest = nowMs + MAX_AGENT_DAYS * DAY_MS
  let expires = latest
  if (body.expires_at !== undefined) {
    const ms = typeof body.expires_at === 'string' && /Z$/.test(body.expires_at) ? Date.parse(body.expires_at) : NaN
    if (!Number.isFinite(ms) || ms <= nowMs || ms > latest) throw new HttpError(400, 'invalid_request', 'expires_at')
    expires = ms
  }
  const earlier = req ? await earlierResult(db, scope, req) : null
  if (earlier) throw duplicateAgent(earlier)
  const minted = await mintAgentToken()
  const at = isoSeconds(nowMs)
  const raced = await createOnce(db, scope, req, [...(req ? [recordStatement(db, scope, req, minted.agentId, at)] : []),
    db.prepare('INSERT INTO agents (workspace_id, id, name, token_hash, token_prefix, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .bind(scope.workspaceId, minted.agentId, name, minted.hash, minted.prefix, at, isoSeconds(expires)),
    auditStatement(db, scope, 'agent.create', minted.agentId, requestId, at)
  ])
  if (raced && raced !== minted.agentId) throw duplicateAgent(raced)
  // The token appears in this response only. It is never stored or logged.
  return {agent: {id: minted.agentId, name, token_prefix: minted.prefix, created_at: at, expires_at: isoSeconds(expires), grants: []}, token: minted.token}
}
async function ownAgent(db: D1Database, scope: WorkspaceScope, agentId: string) {
  const row = await db.prepare('SELECT id, revoked_at, grant_version FROM agents WHERE workspace_id = ? AND id = ?').bind(scope.workspaceId, agentId)
    .first<{id: string, revoked_at: string | null, grant_version: number}>()
  if (!row) throw new HttpError(404, 'not_found')
  return row
}
// Re-reads an agent after a write. If a workspace deletion won the race, the agent is gone: 404, never an empty 200.
async function agentAfterWrite(db: D1Database, scope: WorkspaceScope, agentId: string) {
  const agent = (await listAgents(db, scope)).find(a => a.id === agentId)
  if (!agent) throw new HttpError(404, 'not_found')
  return agent
}
export async function setGrants(db: D1Database, control: D1Database, guard: Guard, scope: WorkspaceScope, agentId: string, body: Record<string, unknown>, requestId: string, nowMs: number) {
  const current = await ownAgent(db, scope, agentId)
  const grants = body.grants
  if (!Array.isArray(grants) || grants.length > 100 || Object.keys(body).length !== 1) throw new HttpError(400, 'invalid_request', 'grants')
  const clean: {kind: string, value: string}[] = []
  for (const g of grants) {
    if (typeof g !== 'object' || g === null || Object.keys(g).sort().join() !== 'kind,value') throw new HttpError(400, 'invalid_request', 'grants')
    const {kind, value} = g as {kind: unknown, value: unknown}
    if (kind === 'tool' && typeof value === 'string' && (TOOLS as readonly string[]).includes(value)) clean.push({kind, value})
    else if (kind === 'wallet' && typeof value === 'string') {
      // A wallet of another workspace is "not found", exactly like a missing one.
      const own = await db.prepare('SELECT id FROM wallets WHERE workspace_id = ? AND id = ?').bind(scope.workspaceId, value).first()
      if (!own) throw new HttpError(404, 'not_found', 'grants')
      clean.push({kind, value})
    } else throw new HttpError(400, 'invalid_request', 'grants')
  }
  const at = isoSeconds(nowMs)
  const unique = [...new Map(clean.map(g => [g.kind + ':' + g.value, g])).values()]
  // The new grant version goes to the control database first. If the ledger write below then fails, the
  // versions differ and the agent is refused until the grants are saved again (fail closed).
  const hash = await subjectHash('agent_token', agentId)
  const stored = await control.prepare('SELECT version FROM grant_versions WHERE subject_hash = ?').bind(hash).first<{version: number}>()
  const version = Math.max(current.grant_version, stored?.version ?? 0) + 1
  const {committed, chain} = await narrow(control, guard.checkpoint, guard.epoch, {deletions: [], grants: [{hash, version}]}, at)
  await db.batch([
    chainSyncStatement(db, chain),
    db.prepare('UPDATE agents SET grant_version = ? WHERE workspace_id = ? AND id = ?').bind(version, scope.workspaceId, agentId),
    db.prepare('DELETE FROM agent_grants WHERE workspace_id = ? AND agent_id = ?').bind(scope.workspaceId, agentId),
    ...unique.map(g => db.prepare('INSERT INTO agent_grants (workspace_id, agent_id, kind, value) VALUES (?, ?, ?, ?)').bind(scope.workspaceId, agentId, g.kind, g.value)),
    auditStatement(db, scope, 'agent.grants', agentId, requestId, at)
  ])
  confirmed(committed)
  return agentAfterWrite(db, scope, agentId)
}
// Revocation is recorded in the control database first, so a later restore of the ledger cannot revive it.
export async function revokeAgent(db: D1Database, control: D1Database, guard: Guard, scope: WorkspaceScope, agentId: string, requestId: string, nowMs: number) {
  await ownAgent(db, scope, agentId)
  const at = isoSeconds(nowMs)
  const entries = await hashAll([{kind: 'agent_token', subject: agentId}])
  const {position: seq, committed, chain} = await narrow(control, guard.checkpoint, guard.epoch, {deletions: entries, grants: []}, at)
  await db.batch([
    chainSyncStatement(db, chain),
    db.prepare('UPDATE agents SET revoked_at = coalesce(revoked_at, ?) WHERE workspace_id = ? AND id = ?').bind(at, scope.workspaceId, agentId),
    syncStatement(db, seq), ...mirrorStatements(db, entries, at),
    auditStatement(db, scope, 'agent.revoke', agentId, requestId, at)
  ])
  confirmed(committed)
  return agentAfterWrite(db, scope, agentId)
}

export async function markReviewed(db: D1Database, scope: WorkspaceScope, requestId: string, nowMs: number) {
  const at = isoSeconds(nowMs)
  await db.batch([
    db.prepare('UPDATE workspaces SET register_reviewed_at = ? WHERE id = ?').bind(at, scope.workspaceId),
    auditStatement(db, scope, 'workspace.reviewed', scope.workspaceId, requestId, at)
  ])
  return {register_reviewed_at: at}
}

// The owner binds an operator's Access service token at invitation. There is no HTTP route for it.
export async function bindServiceIdentity(db: D1Database, scope: WorkspaceScope, identity: string, nowMs: number) {
  if (!scope.operatorId) throw new HttpError(403, 'forbidden_scope')
  await db.prepare('INSERT INTO operator_service_tokens (workspace_id, operator_id, access_service_identity, created_at) VALUES (?, ?, ?, ?)')
    .bind(scope.workspaceId, scope.operatorId, identity, isoSeconds(nowMs)).run()
}

// ---- Export and deletion --------------------------------------------------------------------
export async function exportWorkspace(db: D1Database, scope: WorkspaceScope, nowMs: number) {
  const [me, wallets, obligations, revisions, reserves, batches, importRows, observations, agents, grants] = await snapshot(db, [
    db.prepare(`SELECT o.id AS operator_id, o.email, w.id, w.name, w.status, w.ledger_version, w.register_reviewed_at, w.created_at
      FROM workspaces w JOIN operators o ON o.id = w.operator_id WHERE w.id = ?`).bind(scope.workspaceId),
    db.prepare(`SELECT ${WALLET_COLUMNS} FROM wallets WHERE workspace_id = ? ORDER BY created_at, id`).bind(scope.workspaceId),
    db.prepare(`SELECT ${OBLIGATION_COLUMNS} FROM obligations WHERE workspace_id = ? ORDER BY source_ns, source_id`).bind(scope.workspaceId),
    db.prepare('SELECT obligation_id, revision, kind, fields, reason, actor, batch_id, at FROM obligation_revisions WHERE workspace_id = ? ORDER BY obligation_id, revision').bind(scope.workspaceId),
    db.prepare('SELECT id, wallet_id, asset_id, amount, revision, created_at, superseded_at FROM reserves WHERE workspace_id = ? ORDER BY wallet_id, asset_id, revision').bind(scope.workspaceId),
    db.prepare('SELECT id, format, schema_version, source_ns, content_sha256, row_count, status, base_ledger_version, created_at, applied_at, summary FROM import_batches WHERE workspace_id = ? ORDER BY created_at, id').bind(scope.workspaceId),
    db.prepare('SELECT batch_id, row_no, source_id, action, reason_code, normalized, resolution FROM import_rows WHERE workspace_id = ? ORDER BY batch_id, row_no').bind(scope.workspaceId),
    db.prepare('SELECT id, wallet_id, asset_id, status, amount, block_number, block_hash, block_time, observed_at, finality, source_id, error_code FROM observations WHERE workspace_id = ? ORDER BY observed_at, id').bind(scope.workspaceId),
    ...agentStatements(db, scope)])
  if (!me.length) throw new HttpError(404, 'not_found')
  const m = me[0]
  const address = new Map(wallets.map(w => [w.id, w.address]))
  const human = (atomic: unknown, assetId: unknown) => atomic === null ? null : formatUnits(String(atomic), findAsset(assetId).decimals)
  return {
    schema: 'tenorlock.export/v1', exported_at: isoSeconds(nowMs),
    operator: {id: m.operator_id, email: m.email},
    workspace: {id: m.id, name: m.name, status: m.status, ledger_version: m.ledger_version, register_reviewed_at: m.register_reviewed_at, created_at: m.created_at},
    wallets,
    // Obligations use the import schema v1 (human units), so an export can be imported again.
    obligations: obligations.map(o => ({
      obligation_id: o.id, source_ns: o.source_ns, source_id: o.source_id, wallet: address.get(o.wallet_id),
      asset: findAsset(o.asset_id).symbol, category: o.category, funding: o.funding, status: o.status,
      outstanding: human(o.outstanding, o.asset_id), escrow_funded_amount: human(o.escrow_funded_amount, o.asset_id),
      due_at: o.due_at, label: o.label, counterparty: o.counterparty, revision: o.revision,
      revisions: revisions.filter(r => r.obligation_id === o.id).map(({obligation_id, ...r}) => r)
    })),
    reserves,
    // Import history: batches and their normalized rows (the raw files are never stored).
    imports: batches.map(b => ({...b, summary: JSON.parse(b.summary as string),
      rows: importRows.filter(r => r.batch_id === b.id).map(({batch_id, normalized, ...r}) => ({...r, normalized: JSON.parse(normalized as string)}))})),
    observations,
    agents: joinAgents(agents, grants)   // metadata only: no token hash
  }
}

const purgeStatements = (db: D1Database, workspaceId: string, operatorId: string) => [
  ...WORKSPACE_TABLES.map(t => db.prepare(`DELETE FROM ${t} WHERE workspace_id = ?`).bind(workspaceId)),
  db.prepare('DELETE FROM workspaces WHERE id = ?').bind(workspaceId),
  db.prepare('DELETE FROM operators WHERE id = ?').bind(operatorId)
]

// Deletion: record hashes in the control database first (this alone blocks access), then hard-delete every row in one batch.
export async function deleteWorkspace(db: D1Database, control: D1Database, guard: Guard, scope: WorkspaceScope, body: Record<string, unknown>, nowMs: number) {
  if (body.workspace_id !== scope.workspaceId || Object.keys(body).length !== 1) throw new HttpError(400, 'invalid_request', 'workspace_id')
  if (!scope.operatorId) throw new HttpError(403, 'forbidden_scope')
  const at = isoSeconds(nowMs)
  const agents = (await db.prepare('SELECT id FROM agents WHERE workspace_id = ?').bind(scope.workspaceId).all<{id: string}>()).results
  const services = (await db.prepare('SELECT access_service_identity AS identity FROM operator_service_tokens WHERE workspace_id = ?').bind(scope.workspaceId).all<{identity: string}>()).results
  const operator = await db.prepare('SELECT access_sub FROM operators WHERE id = ?').bind(scope.operatorId).first<{access_sub: string}>()
  if (!operator) throw new HttpError(404, 'not_found')
  const entries = await hashAll([
    {kind: 'workspace', subject: scope.workspaceId},
    {kind: 'operator', subject: operator.access_sub},
    ...agents.map(a => ({kind: 'agent_token' as const, subject: a.id})),
    ...services.map(s => ({kind: 'service_identity' as const, subject: s.identity}))
  ])
  const {position: seq, committed, chain} = await narrow(control, guard.checkpoint, guard.epoch, {deletions: entries, grants: []}, at)
  // From here every request of the workspace is refused. If the purge below fails part-way, it is finished
  // by reapplyDeletions, which removes any workspace the control database lists.
  // The ledger's chain position is recorded with the 'deleting' mark: recovery re-derives every subject of a
  // deleting workspace (reconcileControl step 3), so from here the ledger holds this change even if the purge stops.
  await db.batch([db.prepare("UPDATE workspaces SET status = 'deleting' WHERE id = ?").bind(scope.workspaceId), chainSyncStatement(db, chain)])
  await db.batch([...purgeStatements(db, scope.workspaceId, scope.operatorId), syncStatement(db, seq), ...mirrorStatements(db, entries, at)])
  confirmed(committed)
  return {deleted: true, workspace_id: scope.workspaceId, deleted_at: at}
}

// After any restore (Time Travel or an export), run this before the Worker serves traffic. It removes
// deleted workspaces again and re-revokes revoked credentials. Returns what it changed.
export async function reapplyDeletions(db: D1Database, control: D1Database, nowMs: number) {
  const entries = await allDeletions(control)
  const has = (kind: DeletionKind) => new Set(entries.filter(e => e.kind === kind).map(e => e.subject_hash))
  const [workspaces, agents, services] = [has('workspace'), has('agent_token'), has('service_identity')]
  const at = isoSeconds(nowMs)
  const result = {workspaces: 0, agents: 0, service_identities: 0}
  for (const w of (await db.prepare('SELECT id, operator_id FROM workspaces').all<{id: string, operator_id: string}>()).results)
    if (workspaces.has(await subjectHash('workspace', w.id))) { await db.batch(purgeStatements(db, w.id, w.operator_id)); result.workspaces++ }
  for (const a of (await db.prepare('SELECT workspace_id, id FROM agents WHERE revoked_at IS NULL').all<{workspace_id: string, id: string}>()).results)
    if (agents.has(await subjectHash('agent_token', a.id))) {
      await db.prepare('UPDATE agents SET revoked_at = ? WHERE workspace_id = ? AND id = ?').bind(at, a.workspace_id, a.id).run(); result.agents++
    }
  for (const s of (await db.prepare('SELECT access_service_identity AS identity FROM operator_service_tokens WHERE revoked_at IS NULL').all<{identity: string}>()).results)
    if (services.has(await subjectHash('service_identity', s.identity))) {
      await db.prepare('UPDATE operator_service_tokens SET revoked_at = ? WHERE access_service_identity = ?').bind(at, s.identity).run(); result.service_identities++
    }
  // The restored ledger's mirror gets every control record back, so a later control restore can re-derive them.
  const mirror = entries.map(e => ({kind: e.kind, hash: e.subject_hash}))
  for (let i = 0; i < mirror.length; i += 50) await db.batch(mirrorStatements(db, mirror.slice(i, i + 50), at))
  await syncStatement(db, await logPosition(control)).run()
  return result
}
