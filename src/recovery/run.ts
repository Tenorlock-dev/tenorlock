// The recovery Workflow's steps (transport B): what one manually triggered instance of tenorlock-recovery does.
// Portable: it takes a step runner shaped like Cloudflare's WorkflowStep (do, waitForEvent) and the three bindings,
// so the offline tests drive it with a runner that restarts and duplicates steps. The Workflow class
// (./workflow.ts) is a thin wrapper.
//
// Three operations, each its own instance, started by the owner with `wrangler workflows trigger`:
//   status   reads K and both databases; returns positions, epochs and the `expect` object for signing.
//   recover  suspend K (owner's token in the parameters), wait for 'restored' (the owner deploys the app at the
//            new epoch and restores what the recovery is for), begin, reconcile, wait for 'confirm-reopen' (the
//            owner's reopen token and the holds to release, by hash), release, reopen. Instance ID recover-e<epoch>.
//   resolve  resolves a change left in flight (owner's token in the parameters). Instance ID resolve-<pending id>.
//
// Safety under interruption, restart and duplicate delivery: every step either only reads or is safe to run again
// (suspend and reopen send nothing when K is already there, and a token K has already used is answered as a
// replay without acting; begin, reconcile and release are repeatable by design). Step retries are 0: a failed step
// stops the instance for review instead of trying again on its own. Fixed instance IDs make a second instance of
// the same recovery impossible to start.
//
// What the platform stores: parameters, event payloads and step outputs. Outputs here are counts, epochs, chain
// positions and hashes only: never a token, workspace ID, address, email or record. Tokens arrive in parameters
// and event payloads (they are single-use, expire within 15 minutes and are bound to one state); the runbook
// deletes each instance after its run.
import { beginRecovery, confirmReopen, reconcileControl, releaseHoldByHash, resolvePending, suspendCheckpoint, RecoveryError, type AdminAccess } from '../app/recovery.ts'
import { chainTail, type CheckpointAdmin } from '../app/checkpoint.ts'
import { subjectHash } from '../app/control.ts'
import { expectOf, type AdminAction, type AuthRequest, type Expect } from '../checkpoint/authz.ts'
import type { SuspendReason } from '../checkpoint/core.ts'

export type StepConfig = { retries: { limit: number, delay: number }, timeout: string }
export type StepLike = {
  do<T>(name: string, config: StepConfig, fn: () => Promise<T>): Promise<T>
  waitForEvent<T>(name: string, options: { type: string, timeout: string }): Promise<{ payload: T }>
}
export type Deps = { ledger: D1Database, control: D1Database, admin: CheckpointAdmin, now: () => number }
export type Params =
  | { op: 'status' }
  | { op: 'recover', epoch: string, reason: SuspendReason, ledger_current: boolean, auth: string }
  | { op: 'resolve', no_restore_since: boolean, auth: string }
export type ConfirmEvent = { auth: string, release: string[] }

export const STEP: StepConfig = {retries: {limit: 0, delay: 0}, timeout: '5 minutes'}
export const WAIT = '24 hours'
const EPOCH = /^[1-9][0-9]{0,8}$/
const TOKEN = /^[A-Za-z0-9_-]{20,4000}\.[A-Za-z0-9_-]{86}$/
const HASH = /^[0-9a-f]{64}$/

export class RunRefused extends Error {}
const refuse = (m: string): never => { throw new RunRefused(m) }

// The authorizer for one step: it hands K the owner's token for that action and nothing else. When the step finds
// K already where it should be, it asks for no token at all.
function access(admin: CheckpointAdmin, token: string | null, allowed: AdminAction[]): AdminAccess {
  return {admin, authorize: async (r: AuthRequest) => {
    if (token === null || !allowed.includes(r.action)) refuse(`this step has no authorization for ${r.action}`)
    return token as string
  }}
}

async function status(d: Deps) {
  const k = await d.admin.read()
  const meta = Object.fromEntries((await d.control.prepare('SELECT key, value FROM control_meta').all<{key: string, value: string}>()).results.map(r => [r.key, r.value]))
  const sync = await d.ledger.prepare('SELECT epoch, deletion_seq, chain_seq FROM control_sync WHERE id = 1').first<{epoch: string, deletion_seq: number, chain_seq: number}>()
  const tail = await chainTail(d.control)
  const expect: Expect = expectOf(k)
  return {expect, control: {epoch: meta.epoch ?? null, state: meta.state ?? null, chain_seq: tail.seq, chain_head: tail.head},
    ledger: sync ? {epoch: sync.epoch, deletion_seq: sync.deletion_seq, chain_seq: sync.chain_seq} : null,
    holds: (await d.control.prepare('SELECT count(*) AS n FROM holds').first<{n: number}>())?.n ?? 0}
}

function validate(p: Params, instanceId: string) {
  if (!p || typeof p !== 'object') refuse('parameters are required')
  if (p.op === 'status') { if (!/^status-[a-z0-9-]{1,40}$/.test(instanceId)) refuse('a status instance ID is status-<label>'); return }
  if (p.op === 'recover') {
    if (!EPOCH.test(p.epoch ?? '')) refuse('epoch must be a positive integer string')
    if (!['restore', 'incident', 'rehearsal'].includes(p.reason)) refuse('reason must be restore, incident or rehearsal')
    if (typeof p.ledger_current !== 'boolean') refuse('ledger_current must be true or false')
    if (!TOKEN.test(p.auth ?? '')) refuse('auth must be the owner\'s token')
    if (instanceId !== `recover-e${p.epoch}`) refuse(`this recovery's instance ID must be recover-e${p.epoch}`)
    return
  }
  if (p.op === 'resolve') {
    if (typeof p.no_restore_since !== 'boolean') refuse('no_restore_since must be true or false')
    if (!TOKEN.test(p.auth ?? '')) refuse('auth must be the owner\'s token')
    if (!/^resolve-[0-9a-f-]{36}$/.test(instanceId)) refuse('a resolve instance ID is resolve-<pending change id>')
    return
  }
  refuse('op must be status, recover or resolve')
}

export async function runRecovery(params: Params, instanceId: string, step: StepLike, d: Deps) {
  validate(params, instanceId)
  if (params.op === 'status') return step.do('status', STEP, () => status(d))

  if (params.op === 'resolve') {
    const p = params
    return step.do('resolve', STEP, async () => {
      const k = await d.admin.read()
      if (!k?.pending) {
        // Already resolved (by this instance before an interruption, or by the next request): nothing to do.
        return {outcome: 'none_pending', ...(await status(d))}
      }
      if (`resolve-${k.pending.id}` !== instanceId) refuse('this instance is for another change in flight')
      const outcome = await resolvePending(d.control, access(d.admin, p.auth, ['resolve']), {noRestoreSince: p.no_restore_since})
      return {outcome, ...(await status(d))}
    })
  }

  const p = params
  await step.do('check', STEP, async () => {
    const k = await d.admin.read()
    if (k && k.epoch > Number(p.epoch)) refuse('the checkpoint is already past this epoch')
    return status(d)
  })
  await step.do('suspend', STEP, async () => {
    const {k, recreated} = await suspendCheckpoint(access(d.admin, p.auth, ['suspend', 'recreate']), p.epoch, p.reason)
    // A spent token is answered as a replay without acting: then K is not recovering here, and the run stops.
    if (k.state !== 'recovering' || k.epoch !== Number(p.epoch)) refuse('the checkpoint is not recovering at this epoch (was this authorization already used?)')
    return {state: k.state, epoch: k.epoch, recreated}
  })
  // The owner now deploys the app at the new epoch and restores what this recovery is for, then sends 'restored'.
  // begin comes after the restore, which would otherwise undo it: suspend, deploy at the new epoch, restore, then begin.
  await step.waitForEvent('restored', {type: 'restored', timeout: WAIT})
  await step.do('begin', STEP, async () => {
    await beginRecovery(d.control, d.ledger, p.epoch, access(d.admin, null, []))
    return {began: p.epoch}
  })
  const report = await step.do('reconcile', STEP, async () => {
    const r = await reconcileControl(d.ledger, d.control, {epoch: p.epoch, ledgerCurrent: p.ledger_current, nowMs: d.now(), checkpoint: access(d.admin, null, [])})
    const k = await d.admin.read()
    const tail = await chainTail(d.control)
    const reason = r.checkpoint === 'lost' ? 'reenrolled' : 'covered'
    return {checkpoint: r.checkpoint, mode: r.mode, records_rederived: r.records_rederived, revocations_recorded: r.revocations_recorded,
      unfinished_deletions: r.unfinished_deletions, agents_revoked: r.agents_revoked, service_identities_revoked: r.service_identities_revoked,
      held: await Promise.all(r.workspaces_held.map(id => subjectHash('workspace', id))), reapplied: r.reapplied, log_position: r.log_position,
      // What the owner signs to reopen, after reading this report.
      reopen: {action: 'reopen' as const, args: {epoch: Number(p.epoch), seq: tail.seq, head: tail.head, reason}, expect: expectOf(k)}}
  })
  const confirm = (await step.waitForEvent<ConfirmEvent>('confirm-reopen', {type: 'confirm-reopen', timeout: WAIT})).payload
  if (!confirm || !TOKEN.test(confirm.auth ?? '') || !Array.isArray(confirm.release) || !confirm.release.every(h => typeof h === 'string' && HASH.test(h)))
    refuse('confirm-reopen needs {auth, release: [hash, ...]}')
  for (const h of confirm.release) if (!report.held.includes(h)) refuse('a hash to release is not one this recovery held')
  await step.do('release', STEP, async () => {
    let released = 0
    for (const h of confirm.release) if (await releaseHoldByHash(d.control, h)) released++
    return {released, requested: confirm.release.length}
  })
  await step.do('reopen', STEP, async () => {
    try { await confirmReopen(d.control, d.ledger, p.epoch, 'owner', access(d.admin, confirm.auth, ['reopen'])) } catch (e) {
      throw e instanceof RecoveryError ? new RunRefused(e.message) : e
    }
    return {reopened: p.epoch}
  })
  return step.do('final', STEP, () => status(d))
}
