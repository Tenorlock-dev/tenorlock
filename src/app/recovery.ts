// Administrator procedures for the control database: recovery (A), explicit re-invitation (B) and hash
// records (C). No HTTP route reaches
// these: the owner runs them against the two D1 bindings. Each step refuses to run out of order.
//
// Recovery after restoring the control database (alone or together with the ledger), with the checkpoint:
//   1. suspendCheckpoint(checkpoint, newEpoch, reason): the checkpoint K, outside every restore, goes to
//      'recovering' at a new, higher epoch. Every private request is refused (503) from that moment, in every
//      isolate, and no restore of LEDGER or CONTROL and no Worker rollback can undo it.
//   2. Deploy the Worker with CONTROL_EPOCH = newEpoch (it must match K to reopen).
//   3. Restore the database(s) with D1 Time Travel, if that is the purpose.
//   4. beginRecovery(control, ledger, newEpoch, checkpoint)   (repeats step 1 if it was skipped)
//   5. reconcileControl(ledger, control, {epoch: newEpoch, ledgerCurrent, nowMs, checkpoint}). It compares CONTROL's
//      narrowing chain with K. If CONTROL lost changes K had confirmed, the lost records cannot be rebuilt, and
//      ledgerCurrent: true is refused: every agent token and service identity is revoked and every workspace held
//      (clean re-enrolment). Otherwise use ledgerCurrent: true only if the ledger was NOT restored since the
//      control database's restore point.
//   6. Read the report. Release each held workspace with releaseHold once you have checked it was not deleted.
//   7. confirmReopen(control, ledger, newEpoch, confirmedBy, checkpoint). K takes CONTROL's chain position and
//      opens, then CONTROL opens. Every step can be run again after an interruption.
// `access` in these steps is the RecoveryAdmin entrypoint of tenorlock-checkpoint (bound only by the recovery
// Workflow) together with an authorizer: every change to K needs an owner-signed token bound to the state K is in,
// which the step requests right after reading K. The app's AppGate binding is refused by every step.
import { allDeletions, hashAll, logPosition, subjectHash, type Hashed, type Subject } from './control.ts'
import { chainCovers, chainTail, narrowingStatements, type CheckpointAdmin, type Narrowing } from './checkpoint.ts'
import { ADMIN_METHODS } from '../checkpoint/surface.ts'
import type { KState, SuspendReason } from '../checkpoint/core.ts'
import { expectOf, type Authorizer } from '../checkpoint/authz.ts'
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

// The new epoch is above CONTROL's (which changes only when a recovery reopens) and at least the ledger's: the
// ledger takes the new epoch during reconciliation, so a step repeated after that still runs.
const rises = (next: string, control: string | undefined, ledger: string | undefined) =>
  epochNumber(next) > epochNumber(control) && epochNumber(next) >= epochNumber(ledger)
// The recovery entrypoint and the owner's authorizer. The app's AppGate binding has none of the administrative
// methods, so passing it here is refused before anything runs.
export type AdminAccess = { admin: CheckpointAdmin, authorize: Authorizer }
const stubOf = (access: AdminAccess | undefined): CheckpointAdmin => {
  const admin = access?.admin
  if (!admin || ADMIN_METHODS.some(m => typeof (admin as Record<string, unknown>)[m] !== 'function'))
    throw new RecoveryError('the checkpoint is unavailable, or this is not the recovery entrypoint')
  if (typeof access?.authorize !== 'function') throw new RecoveryError('no authorization: every change to the checkpoint needs the owner\'s token')
  return admin
}
const readK = async (stub: CheckpointAdmin): Promise<KState | null> => {
  try { return await stub.read() } catch { throw new RecoveryError('the checkpoint is unavailable') }
}
// Step 1. Safe to repeat at the same epoch (nothing is sent to K then); a higher epoch raises it again during an
// unfinished recovery. If K is missing it is recreated, already recovering: `recreated` tells beginRecovery to
// mark the epoch lost.
export async function suspendCheckpoint(access: AdminAccess | undefined, newEpoch: string, reason: SuspendReason = 'restore') {
  const n = epochNumber(newEpoch)
  const stub = stubOf(access)
  const k = await readK(stub)
  try {
    if (k === null) {
      const token = await access!.authorize({action: 'recreate', args: {epoch: n}, expect: expectOf(null)})
      return {k: await stub.recreate(n, token), recreated: true}
    }
    if (k.state === 'recovering' && k.epoch === n) return {k, recreated: false}
    const token = await access!.authorize({action: 'suspend', args: {epoch: n, reason}, expect: expectOf(k)})
    return {k: await stub.suspend(n, reason, token), recreated: false}
  } catch (e) {
    throw new RecoveryError(`the checkpoint refused to suspend (${(e as Error).message})`)
  }
}
async function recovering(access: AdminAccess | undefined, epoch: string) {
  let k
  try { k = await stubOf(access).read() } catch (e) { throw e instanceof RecoveryError ? e : new RecoveryError('the checkpoint is unavailable') }
  if (!k || k.state !== 'recovering' || k.epoch !== epochNumber(epoch)) throw new RecoveryError('the checkpoint is not recovering at this epoch')
  return k
}
// Appends narrowing changes made by recovery itself to CONTROL's chain (K is suspended, so it is not told now; it
// takes the chain's final position at confirmReopen). Chunks of 50, each one batch.
async function appendNarrowing(control: D1Database, change: Narrowing, at: string) {
  const items: Narrowing[] = []
  for (let i = 0; i < change.deletions.length; i += 50) items.push({deletions: change.deletions.slice(i, i + 50), grants: []})
  for (let i = 0; i < change.grants.length; i += 50) items.push({deletions: [], grants: change.grants.slice(i, i + 50)})
  for (const item of items) await control.batch((await narrowingStatements(control, await chainTail(control), item, at)).statements)
}

export async function beginRecovery(control: D1Database, ledger: D1Database, newEpoch: string, access?: AdminAccess) {
  stubOf(access)
  const m = await meta(control)
  const sync = await ledger.prepare('SELECT epoch FROM control_sync WHERE id = 1').first<{epoch: string}>()
  if (!sync) throw new RecoveryError('ledger has no control_sync row')
  if (!rises(newEpoch, m.epoch, sync.epoch)) throw new RecoveryError('new epoch must be higher than both databases')
  const {recreated: now} = await suspendCheckpoint(access, newEpoch)
  // K was recreated for this epoch, here or by an earlier step (the Workflow suspends in a step of its own): K's own
  // record says so, however often this is repeated.
  const n = epochNumber(newEpoch)
  const recreated = now || ((await stubOf(access).transitions()) as {kind: string, epoch: number}[]).some(t => t.kind === 'recreate' && t.epoch === n)
  if (recreated) await control.prepare('INSERT INTO recovery_runs (epoch, lost) VALUES (?, 1) ON CONFLICT (epoch) DO UPDATE SET lost = 1').bind(newEpoch).run()
  await control.batch([
    control.prepare("INSERT INTO control_meta (key, value) VALUES ('state', 'recovering') ON CONFLICT (key) DO UPDATE SET value = 'recovering'"),
    control.prepare("DELETE FROM control_meta WHERE key = 'reconciled_epoch'")
  ])
}

export type ReconcileReport = {
  epoch: string, mode: 'ledger_current' | 'invalidate', records_rederived: number, revocations_recorded: number,
  unfinished_deletions: number, agents_revoked: number, service_identities_revoked: number, workspaces_held: string[],
  reapplied: Awaited<ReturnType<typeof reapplyDeletions>>, log_position: number, checkpoint: 'covered' | 'lost'
}

export async function reconcileControl(ledger: D1Database, control: D1Database,
    options: {epoch: string, ledgerCurrent?: boolean, nowMs: number, checkpoint?: AdminAccess}): Promise<ReconcileReport> {
  stubOf(options.checkpoint)
  const m = await meta(control)
  if (m.state !== 'recovering') throw new RecoveryError('run beginRecovery first')
  const sync = await ledger.prepare('SELECT epoch FROM control_sync WHERE id = 1').first<{epoch: string}>()
  if (!rises(options.epoch, m.epoch, sync?.epoch)) throw new RecoveryError('new epoch must be higher than both databases')
  // 0. Does CONTROL, or else the ledger, still hold every narrowing change K confirmed? CONTROL holds them if its
  //    chain passes through K's position with K's head; the ledger, if the chain position it recorded with its
  //    last mirrored change is K's (or the change K had in flight). Checked before recovery appends anything; once
  //    an epoch is found lost it stays lost (recovery_runs.lost), however often this step is repeated.
  const k = await recovering(options.checkpoint, options.epoch)
  const mark = await ledger.prepare('SELECT chain_seq AS seq, chain_head AS head FROM control_sync WHERE id = 1').first<{seq: number, head: string}>()
  const ledgerCovers = !!mark && ((mark.seq === k.seq && mark.head === k.head) ||
    (!!k.pending && mark.seq === k.pending.target_seq && mark.head === k.pending.target_head))
  const lostNow = !(await chainCovers(control, k)) && !ledgerCovers ? 1 : 0
  await control.prepare('INSERT INTO recovery_runs (epoch, lost) VALUES (?, ?) ON CONFLICT (epoch) DO UPDATE SET lost = max(lost, excluded.lost)').bind(options.epoch, lostNow).run()
  const run = await control.prepare('SELECT lost FROM recovery_runs WHERE epoch = ?').bind(options.epoch).first<{lost: number}>()
  const lost = run?.lost === 1
  if (lost && options.ledgerCurrent === true)
    throw new RecoveryError('the checkpoint shows narrowing changes lost from both stores: they cannot be rebuilt, so every credential must be re-issued (ledgerCurrent: false)')
  // The ledger records CONTROL's chain position with every change it mirrors. Behind K's position, it was restored
  // to before changes K confirmed, so its grant versions and revocations are not current: copying them back
  // (ledgerCurrent: true) would revive a removed grant. Refused; after the first run the mark is past K's position.
  const ledgerBehind = !!mark && mark.seq < k.seq && !(k.pending && mark.seq === k.pending.target_seq && mark.head === k.pending.target_head)
  if (ledgerBehind && options.ledgerCurrent === true)
    throw new RecoveryError('the ledger is behind the checkpoint (it was restored): its grants and revocations are not current, so ledgerCurrent: true is refused')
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
  // 5. Grant versions: the ledger's are taken as current (revoked agents are refused anyway). Records and grant
  //    versions go into CONTROL's narrowing chain too, so a later restore that loses them is detected.
  const versions = (await ledger.prepare('SELECT id, grant_version FROM agents').all<{id: string, grant_version: number}>()).results
  await appendNarrowing(control, {deletions: [...hashed, ...await hashAll(subjects)],
    grants: await Promise.all(versions.map(async v => ({hash: await subjectHash('agent_token', v.id), version: v.grant_version})))}, at)
  // 6. Purge and re-revoke in the ledger, then set (not raise) its watermark to the control log position:
  //    this acknowledgment is what lets the log position start again after a restore.
  const reapplied = await reapplyDeletions(ledger, control, options.nowMs)
  const position = await logPosition(control)
  const tail = await chainTail(control)
  await ledger.prepare('UPDATE control_sync SET deletion_seq = ?, epoch = ?, chain_seq = ?, chain_head = ? WHERE id = 1').bind(position, options.epoch, tail.seq, tail.head).run()
  await control.batch([
    control.prepare('UPDATE recovery_runs SET mode = ? WHERE epoch = ?').bind(ledgerCurrent ? 'ledger_current' : 'invalidate', options.epoch),
    control.prepare("INSERT INTO control_meta (key, value) VALUES ('reconciled_epoch', ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value").bind(options.epoch)
  ])
  return {checkpoint: lost ? 'lost' : 'covered', epoch: options.epoch, mode: ledgerCurrent ? 'ledger_current' : 'invalidate', records_rederived: hashed.length, revocations_recorded: subjects.length,
    unfinished_deletions: unfinished.length, agents_revoked: agentsRevoked, service_identities_revoked: servicesRevoked, workspaces_held: held, reapplied, log_position: position}
}

// The explicit administrative confirmation that reopens access. Refused unless reconciliation ran for this epoch.
// It also checks that access will really reopen: the ledger carries this epoch and the control log has reached
// the ledger's watermark. Otherwise it refuses, instead of reporting success while access stays closed.
export async function confirmReopen(control: D1Database, ledger: D1Database, epoch: string, confirmedBy: string, access?: AdminAccess) {
  const admin = stubOf(access)
  if (!confirmedBy.trim()) throw new RecoveryError('confirmation needs a name')
  const m = await meta(control)
  // Already complete (run again after it finished, for example when its result was lost): K and CONTROL are both
  // open at this epoch and agree on the chain. Nothing is changed and nothing is sent to K.
  if (m.state === 'open' && m.epoch === epoch) {
    const k = await readK(admin), tail = await chainTail(control)
    if (k && k.state === 'open' && k.epoch === epochNumber(epoch) && k.seq === tail.seq && k.head === tail.head && !k.pending) return
  }
  if (m.state !== 'recovering' || m.reconciled_epoch !== epoch) throw new RecoveryError('reconcile this epoch first')
  const sync = await ledger.prepare('SELECT deletion_seq, epoch FROM control_sync WHERE id = 1').first<{deletion_seq: number, epoch: string}>()
  if (!sync || sync.epoch !== epoch || (await logPosition(control)) < sync.deletion_seq) throw new RecoveryError('the databases disagree: reconcile again')
  const run = await control.prepare('SELECT lost, mode FROM recovery_runs WHERE epoch = ?').bind(epoch).first<{lost: number, mode: string | null}>()
  if (!run || !run.mode) throw new RecoveryError('reconcile this epoch first')
  if (run.lost === 1 && run.mode !== 'invalidate') throw new RecoveryError('changes were lost: reconcile with ledgerCurrent false first')
  // K first: if CONTROL's update below then fails, CONTROL is still recovering, everything stays refused, and
  // running this again completes it (K already open at these values: nothing is sent to it).
  const stub = stubOf(access)
  const tail = await chainTail(control)
  const n = epochNumber(epoch), reason = run.lost === 1 ? 'reenrolled' : 'covered'
  const k = await readK(stub)
  const done = !!k && k.state === 'open' && k.epoch === n && k.seq === tail.seq && k.head === tail.head && !k.pending
  if (!done) {
    try {
      const token = await access!.authorize({action: 'reopen', args: {epoch: n, seq: tail.seq, head: tail.head, reason}, expect: expectOf(k)})
      await stub.reopen(n, tail.seq, tail.head, reason, token)
    } catch (e) {
      throw new RecoveryError(`the checkpoint refused to reopen (${(e as Error).message})`)
    }
  }
  await control.batch([
    control.prepare("UPDATE control_meta SET value = ? WHERE key = 'epoch'").bind(epoch),
    control.prepare("UPDATE control_meta SET value = 'open' WHERE key = 'state'")
  ])
}

// A narrowing change left in flight past the grace period (the writer stopped between announcing it and confirming
// it) refuses every private request until resolved. If CONTROL has it, it is confirmed. If CONTROL is still at the
// base, the administrator attests that no restore has happened since it was announced (otherwise run the full
// recovery instead), and it is withdrawn: the change never took effect, and the operator repeats it. Anything else
// needs the full recovery.
export async function resolvePending(control: D1Database, access: AdminAccess | undefined, attest: {noRestoreSince: boolean}) {
  const stub = stubOf(access)
  const k = await readK(stub)
  if (!k?.pending) throw new RecoveryError('nothing is pending')
  const tail = await chainTail(control)
  const p = k.pending
  const resolve = async (outcome: 'commit' | 'abort') =>
    stub.resolve(p.id, outcome, await access!.authorize({action: 'resolve', args: {id: p.id, outcome}, expect: expectOf(k)}))
  if (tail.seq === p.target_seq && tail.head === p.target_head) { await resolve('commit'); return 'committed' as const }
  if (tail.seq === p.base_seq && tail.head === p.base_head) {
    if (attest.noRestoreSince !== true) throw new RecoveryError('without that attestation, run the full recovery')
    await resolve('abort')
    return 'withdrawn' as const
  }
  throw new RecoveryError('CONTROL is at neither position: run the full recovery')
}

export async function releaseHold(control: D1Database, workspaceId: string): Promise<boolean> {
  return releaseHoldByHash(control, await subjectHash('workspace', workspaceId))
}
// The same, by the workspace's hash (as the recovery Workflow reports it, so no workspace ID is stored there).
export async function releaseHoldByHash(control: D1Database, hash: string): Promise<boolean> {
  if (!/^[0-9a-f]{64}$/.test(hash)) throw new RecoveryError('a hold is released by its 64-character hash')
  const r = await control.prepare('DELETE FROM holds WHERE subject_hash = ?').bind(hash).run()
  return r.meta.changes > 0
}

// Explicit re-invitation (B). Lifts the block on one Access user ID (sub). Their next sign-in, if their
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
