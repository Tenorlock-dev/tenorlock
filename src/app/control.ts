// The control database (MVP-PLAN §18, D18). Kept apart from the ledger and never restored with it.
// It records deletions and revocations as hashes, grant versions, the recovery epoch and state, workspace
// holds and operator re-invitations. Hashes are pseudonymous, not anonymous: each stands for an internal ID,
// an Access service token Client ID or an Access user ID (sub), never an email address. The ledger keeps a
// hash-only mirror of the deletion records (deleted_subjects), so a control restore can re-derive them.
import { sha256Hex } from './util.ts'

export type DeletionKind = 'workspace' | 'agent_token' | 'service_identity' | 'operator'
export type Subject = {kind: DeletionKind, subject: string}
export type Hashed = {kind: DeletionKind, hash: string}
export const subjectHash = (kind: DeletionKind, subject: string) => sha256Hex(`tenorlock:${kind}:${subject}`)
export const hashAll = (subjects: Subject[]): Promise<Hashed[]> =>
  Promise.all(subjects.map(async s => ({kind: s.kind, hash: await subjectHash(s.kind, s.subject)})))

export async function logPosition(control: D1Database): Promise<number> {
  const row = await control.prepare('SELECT coalesce(max(id), 0) AS seq FROM deletion_ledger').first<{seq: number}>()
  if (!row) throw new Error('control database unavailable')
  return row.seq
}

// Appends deletion records and returns the log position afterwards (the highest record ID).
export async function recordHashes(control: D1Database, entries: Hashed[], at: string): Promise<number> {
  if (entries.length) await control.batch(entries.map(e => e.kind === 'operator'
    ? control.prepare('INSERT INTO deletion_ledger (kind, subject_hash, at) VALUES (?, ?, ?)').bind(e.kind, e.hash, at)
    : control.prepare("INSERT INTO deletion_ledger (kind, subject_hash, at) VALUES (?, ?, ?) ON CONFLICT (kind, subject_hash) WHERE kind <> 'operator' DO NOTHING")
        .bind(e.kind, e.hash, at)))
  return logPosition(control)
}
export const recordDeletions = async (control: D1Database, entries: Subject[], at: string) => recordHashes(control, await hashAll(entries), at)

// The ledger's mirror rows for the same records, to go in the same ledger batch as the change itself.
export const mirrorStatements = (ledger: D1Database, entries: Hashed[], at: string) => entries.map(e =>
  ledger.prepare('INSERT INTO deleted_subjects (kind, subject_hash, at) VALUES (?, ?, ?) ON CONFLICT (kind, subject_hash) DO NOTHING').bind(e.kind, e.hash, at))

export type ControlStatus = { hits: number, held: number, seq: number, state: string | null, epoch: string | null, grant_version: number | null }
// One query per request: deleted or revoked subjects (operator blocks lifted by a later re-invitation do not
// count), held workspaces, the log position, the recovery state and epoch, and the agent's grant version.
// A failure throws; callers deny.
export async function controlStatus(control: D1Database, subjects: Subject[], workspaceId: string | null, agentId: string | null = null): Promise<ControlStatus> {
  const hashes = await Promise.all(subjects.map(s => subjectHash(s.kind, s.subject)))
  const held = workspaceId ? await subjectHash('workspace', workspaceId) : ''
  const agent = agentId ? await subjectHash('agent_token', agentId) : ''
  const row = await control.prepare(`SELECT
      (SELECT count(*) FROM deletion_ledger d WHERE d.subject_hash IN (${hashes.map(() => '?').join(',')})
        AND NOT EXISTS (SELECT 1 FROM reinvitations r WHERE d.kind = 'operator' AND r.subject_hash = d.subject_hash AND r.after_id >= d.id)) AS hits,
      (SELECT count(*) FROM holds WHERE subject_hash = ?) AS held,
      (SELECT coalesce(max(id), 0) FROM deletion_ledger) AS seq,
      (SELECT value FROM control_meta WHERE key = 'state') AS state,
      (SELECT value FROM control_meta WHERE key = 'epoch') AS epoch,
      (SELECT version FROM grant_versions WHERE subject_hash = ?) AS grant_version`).bind(...hashes, held, agent).first<ControlStatus>()
  if (!row) throw new Error('control database unavailable')
  return row
}

export async function allDeletions(control: D1Database) {
  return (await control.prepare(`SELECT d.kind, d.subject_hash FROM deletion_ledger d
    WHERE NOT EXISTS (SELECT 1 FROM reinvitations r WHERE d.kind = 'operator' AND r.subject_hash = d.subject_hash AND r.after_id >= d.id) ORDER BY d.id`)
    .all<{kind: DeletionKind, subject_hash: string}>()).results
}
