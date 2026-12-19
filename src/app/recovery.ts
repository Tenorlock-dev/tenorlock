// Administrator procedures for the control database (D18 amendments A, B and C). No HTTP route reaches
// these: the owner runs them against the two D1 bindings. Each step refuses to run out of order.
//
// Recovery after restoring the control database (alone or together with the ledger):
//   1. Deploy the Worker with CONTROL_EPOCH set to a new, higher number. Both databases still carry the old
//      epoch, so every private request is refused (503) from that moment. This lives outside both databases,
//      so no restore can undo it.
//   2. Restore the database(s) with D1 Time Travel.
//   3. beginRecovery(control, ledger, newEpoch)
//   4. reconcileControl(ledger, control, {epoch: newEpoch, ledgerCurrent}). Use ledgerCurrent: true only if
//      the ledger was NOT restored since the control database's restore point. Otherwise, and by default,
//      every agent token and service identity is revoked and every workspace is held.
//   5. Read the report. Release each held workspace with releaseHold once you have checked it was not deleted.
//   6. confirmReopen(control, ledger, newEpoch, confirmedBy). Access resumes, because the epochs now match.
import { allDeletions, hashAll, logPosition, recordHashes, subjectHash, type Hashed, type Subject } from './control.ts'
import { reapplyDeletions, syncStatement } from './store.ts'
import { isoSeconds } from './util.ts'

export class RecoveryError extends Error {}
const DAY_MS = 86_400_000
// Hashes of internal IDs and service identities are kept 120 days: longer than the longest D1 Time Travel
// window (30 days on Workers Paid) plus the longest agent token life (90 days). After that no restorable
// backup can contain the subject. Operator blocks stay until re-invitation and are reviewed every 6 months.
export const RETENTION_DAYS = 120

async function meta(control: D1Database) {
  const rows = (await control.prepare('SELECT key, value FROM control_meta').all<{key: string, value: string}>()).results
  return Object.fromEntries(rows.map(r => [r.key, r.value])) as {epoch?: string, state?: string, reconciled_epoch?: string}
}
const epochNumber = (value: string | undefined) => {
  if (value === undefined || !/^[1-9][0-9]{0,8}$/.test(value)) throw new RecoveryError('invalid epoch')
  return Number(value)
}

export async function beginRecovery(control: D1Database, ledger: D1Database, newEpoch: string) {
  const m = await meta(control)
  const sync = await ledger.prepare('SELECT epoch FROM control_sync WHERE id = 1').first<{epoch: string}>()
  if (!sync) throw new RecoveryError('ledger has no control_sync row')
  if (epochNumber(newEpoch) <= Math.max(epochNumber(m.epoch), epochNumber(sync.epoch))) throw new RecoveryError('new epoch must be higher than both databases')
  await control.batch([
    control.prepare("INSERT INTO control_meta (key, value) VALUES ('state', 'recovering') ON CONFLICT (key) DO UPDATE SET value = 'recovering'"),
    control.prepare("DELETE FROM control_meta WHERE key = 'reconciled_epoch'")
  ])
}

export type ReconcileReport = {
  epoch: string, mode: 'ledger_current' | 'invalidate', records_rederived: number, revocations_recorded: number,
  unfinished_deletions: number, agents_revoked: number, service_identities_revoked: number, workspaces_held: string[],
  reapplied: Awaited<ReturnType<typeof reapplyDeletions>>, log_position: number
}

export async function reconcileControl(ledger: D1Database, control: D1Database, options: {epoch: string, ledgerCurrent?: boolean, nowMs: number}): Promise<ReconcileReport> {
  const m = await meta(control)
  if (m.state !== 'recovering') throw new RecoveryError('run beginRecovery first')
  const sync = await ledger.prepare('SELECT epoch FROM control_sync WHERE id = 1').first<{epoch: string}>()
  if (epochNumber(options.epoch) <= Math.max(epochNumber(m.epoch), epochNumber(sync?.epoch))) throw new RecoveryError('new epoch must be higher than both databases')
  const at = isoSeconds(options.nowMs)
  const ledgerCurrent = options.ledgerCurrent === true
  // 1. Every record the ledger mirrors goes back into the control database. An operator block is re-derived
  //    only if the control database has no record of that operator at all, so a re-invitation it still
  //    holds is respected; one it lost means the operator is blocked again (the safe direction).
  const mirror = (await ledger.prepare('SELECT kind, subject_hash AS hash FROM deleted_subjects').all<Hashed>()).results
  const known = new Set((await control.prepare("SELECT DISTINCT subject_hash FROM deletion_ledger WHERE kind = 'operator'").all<{subject_hash: string}>()).results.map(r => r.subject_hash))
  const hashed: Hashed[] = mirror.filter(e => e.kind !== 'operator' || !known.has(e.hash))
  const subjects: Subject[] = []
  // 2. Revocations the ledger still holds.
  for (const a of (await ledger.prepare('SELECT id FROM agents WHERE revoked_at IS NOT NULL').all<{id: string}>()).results)
    subjects.push({kind: 'agent_token', subject: a.id})
  for (const s of (await ledger.prepare('SELECT access_service_identity AS identity FROM operator_service_tokens WHERE revoked_at IS NOT NULL').all<{identity: string}>()).results)
    subjects.push({kind: 'service_identity', subject: s.identity})
  // 3. Deletions that stopped part-way (status 'deleting') are finished as deletions.
  const unfinished = (await ledger.prepare("SELECT w.id, o.access_sub FROM workspaces w JOIN operators o ON o.id = w.operator_id WHERE w.status = 'deleting'")
    .all<{id: string, access_sub: string}>()).results
  for (const w of unfinished) {
    subjects.push({kind: 'workspace', subject: w.id}, {kind: 'operator', subject: w.access_sub})
    for (const a of (await ledger.prepare('SELECT id FROM agents WHERE workspace_id = ?').bind(w.id).all<{id: string}>()).results) subjects.push({kind: 'agent_token', subject: a.id})
    for (const s of (await ledger.prepare('SELECT access_service_identity AS identity FROM operator_service_tokens WHERE workspace_id = ?').bind(w.id).all<{identity: string}>()).results)
      subjects.push({kind: 'service_identity', subject: s.identity})
  }
  let agentsRevoked = 0, servicesRevoked = 0
  const held: string[] = []
  if (!ledgerCurrent) {
    // 4. Nothing proves which revocations or deletions were lost, so every credential is revoked and every
    //    workspace is held until an administrator releases it.
    const agents = (await ledger.prepare('SELECT id FROM agents WHERE revoked_at IS NULL').all<{id: string}>()).results
    const services = (await ledger.prepare('SELECT access_service_identity AS identity FROM operator_service_tokens WHERE revoked_at IS NULL').all<{identity: string}>()).results
    for (const a of agents) subjects.push({kind: 'agent_token', subject: a.id})
    for (const s of services) subjects.push({kind: 'service_identity', subject: s.identity})
    const workspaces = (await ledger.prepare("SELECT id FROM workspaces WHERE status = 'active' ORDER BY id").all<{id: string}>()).results
    if (workspaces.length) await control.batch(await Promise.all(workspaces.map(async w => control.prepare(
      'INSERT INTO holds (subject_hash, epoch, at) VALUES (?, ?, ?) ON CONFLICT (subject_hash) DO UPDATE SET epoch = excluded.epoch, at = excluded.at'
    ).bind(await subjectHash('workspace', w.id), options.epoch, at))))
    held.push(...workspaces.map(w => w.id))
    agentsRevoked = agents.length
    servicesRevoked = services.length
  }
  await recordHashes(control, [...hashed, ...await hashAll(subjects)], at)
  // 5. Grant versions: the ledger's are taken as current (revoked agents are refused anyway).
  const versions = (await ledger.prepare('SELECT id, grant_version FROM agents').all<{id: string, grant_version: number}>()).results
  for (let i = 0; i < versions.length; i += 50) await control.batch(await Promise.all(versions.slice(i, i + 50).map(async v => control.prepare(
    'INSERT INTO grant_versions (subject_hash, version) VALUES (?, ?) ON CONFLICT (subject_hash) DO UPDATE SET version = excluded.version'
  ).bind(await subjectHash('agent_token', v.id), v.grant_version))))
  // 6. Purge and re-revoke in the ledger, then set (not raise) its watermark to the control log position:
  //    this acknowledgment is what lets the log position start again after a restore.
  const reapplied = await reapplyDeletions(ledger, control, options.nowMs)
  const position = await logPosition(control)
  await ledger.prepare('UPDATE control_sync SET deletion_seq = ?, epoch = ? WHERE id = 1').bind(position, options.epoch).run()
  await control.prepare("INSERT INTO control_meta (key, value) VALUES ('reconciled_epoch', ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value").bind(options.epoch).run()
  return {epoch: options.epoch, mode: ledgerCurrent ? 'ledger_current' : 'invalidate', records_rederived: hashed.length, revocations_recorded: subjects.length,
    unfinished_deletions: unfinished.length, agents_revoked: agentsRevoked, service_identities_revoked: servicesRevoked, workspaces_held: held, reapplied, log_position: position}
}

// The explicit administrative confirmation that reopens access. Refused unless reconciliation ran for this epoch.
// It also checks that access will really reopen: the ledger carries this epoch and the control log has reached
// the ledger's watermark. Otherwise it refuses, instead of reporting success while access stays closed.
export async function confirmReopen(control: D1Database, ledger: D1Database, epoch: string, confirmedBy: string) {
  if (!confirmedBy.trim()) throw new RecoveryError('confirmation needs a name')
  const m = await meta(control)
  if (m.state !== 'recovering' || m.reconciled_epoch !== epoch) throw new RecoveryError('reconcile this epoch first')
  const sync = await ledger.prepare('SELECT deletion_seq, epoch FROM control_sync WHERE id = 1').first<{deletion_seq: number, epoch: string}>()
  if (!sync || sync.epoch !== epoch || (await logPosition(control)) < sync.deletion_seq) throw new RecoveryError('the databases disagree: reconcile again')
  await control.batch([
    control.prepare("UPDATE control_meta SET value = ? WHERE key = 'epoch'").bind(epoch),
    control.prepare("UPDATE control_meta SET value = 'open' WHERE key = 'state'")
  ])
}

export async function releaseHold(control: D1Database, workspaceId: string): Promise<boolean> {
  const r = await control.prepare('DELETE FROM holds WHERE subject_hash = ?').bind(await subjectHash('workspace', workspaceId)).run()
  return r.meta.changes > 0
}

// Explicit re-invitation (D18 B). Lifts the block on one Access user ID (sub). Their next sign-in, if their
// email is invited, gets a new and empty workspace. Old data stays deleted; old credentials stay revoked.
export async function reinviteOperator(control: D1Database, accessSub: string, nowMs: number) {
  const hash = await subjectHash('operator', accessSub)
  const row = await control.prepare("SELECT max(id) AS id FROM deletion_ledger WHERE kind = 'operator' AND subject_hash = ?").bind(hash).first<{id: number | null}>()
  if (!row || row.id === null) throw new RecoveryError('this operator is not blocked')
  await control.prepare('INSERT INTO reinvitations (subject_hash, after_id, at) VALUES (?, ?, ?)').bind(hash, row.id, isoSeconds(nowMs)).run()
}

// Operator blocks still in force, for the six-monthly review. Hashes and dates only.
export async function listOperatorBlocks(control: D1Database) {
  return (await allDeletions(control)).filter(d => d.kind === 'operator').map(d => d.subject_hash)
}

// Deletes records past retention. Never deletes the newest record, so the log position (max id) that the
// ledger compares against never moves backwards.
export async function pruneControl(control: D1Database, nowMs: number) {
  const cutoff = isoSeconds(nowMs - RETENTION_DAYS * DAY_MS)
  const results = await control.batch([
    control.prepare(`DELETE FROM deletion_ledger WHERE kind IN ('workspace', 'agent_token', 'service_identity') AND at < ?
      AND id < (SELECT max(id) FROM deletion_ledger)`).bind(cutoff),
    control.prepare(`DELETE FROM deletion_ledger WHERE kind = 'operator' AND id < (SELECT max(id) FROM deletion_ledger)
      AND EXISTS (SELECT 1 FROM reinvitations r WHERE r.subject_hash = deletion_ledger.subject_hash AND r.after_id >= deletion_ledger.id AND r.at < ?)`).bind(cutoff),
    control.prepare(`DELETE FROM reinvitations WHERE at < ? AND NOT EXISTS (SELECT 1 FROM deletion_ledger d
      WHERE d.kind = 'operator' AND d.subject_hash = reinvitations.subject_hash AND d.id <= reinvitations.after_id)`).bind(cutoff)
  ])
  return {deletions: results[0].meta.changes + results[1].meta.changes, reinvitations: results[2].meta.changes}
}
