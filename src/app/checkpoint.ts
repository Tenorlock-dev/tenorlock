// The app's side of the recovery checkpoint K. K lives in the tenorlock-checkpoint Worker's
// Durable Object; the app reaches it only through the service binding CHECKPOINT to that Worker's AppGate
// entrypoint, which cannot suspend, recreate, resolve or reopen K. This module:
// - keeps CONTROL's narrowing chain (migration 0005): every deletion, revocation, operator block and
//   grant-version raise is appended with a running SHA-256 head;
// - announces each narrowing change to K before writing CONTROL, and confirms it after (narrow);
// - checks K on every private request (gate), and denies (503) when K is unavailable, recovering, at another
//   epoch, behind, ahead, divergent, or holding a change left in flight past the grace period.
import { GENESIS, type Intent, type KState, type ReopenReason, type SuspendReason } from '../checkpoint/core.ts'
import { APP_METHODS } from '../checkpoint/surface.ts'
import { deletionStatements, logPosition, type Hashed } from './control.ts'
import { HttpError, sha256Hex } from './util.ts'

export { GENESIS }
// What the app's service binding reaches: the AppGate entrypoint of tenorlock-checkpoint. It has no method
// that can suspend, recreate, resolve or reopen K; those are on CheckpointAdmin, used only by the recovery steps.
export type CheckpointGate = {
  read(): Promise<KState | null>
  init(): Promise<KState>
  begin(intent: Intent, epoch: number): Promise<KState>
  commit(id: string): Promise<KState>
  abort(id: string): Promise<KState>
}
// Every change through it carries an owner-signed token (src/checkpoint/authz.ts), checked by K itself.
export type CheckpointAdmin = {
  read(): Promise<KState | null>
  transitions(): Promise<unknown[]>
  recreate(epoch: number, token: string): Promise<KState>
  resolve(id: string, outcome: 'commit' | 'abort', token: string): Promise<KState>
  suspend(epoch: number, reason: SuspendReason, token: string): Promise<KState>
  reopen(epoch: number, seq: number, head: string, reason: ReopenReason, token: string): Promise<KState>
}
// A change announced to K but not yet confirmed is tolerated this long; after that it is unresolved, and every
// private request is refused until it is resolved (by the next request, or by an administrator).
export const PENDING_GRACE_MS = 30_000
// A writer waits for another writer's change at most about 5 + 10 + ... + 320 ms = 635 ms in total.
const BEGIN_RETRIES = 7

// A suspension: 503 auth_unavailable to the caller, with the specific case for the log line only.
export class Suspended extends HttpError {
  detail: string
  constructor(detail: string) { super(503, 'auth_unavailable'); this.detail = detail }
}

// The app's binding, or 503. A real service binding answers every property with an RPC method; the check catches a
// missing binding or a configuration that is not one.
export function checkpoint(gate: CheckpointGate | undefined): CheckpointGate {
  if (!gate || typeof gate !== 'object' && typeof gate !== 'function') throw new Suspended('checkpoint_unavailable')
  for (const m of APP_METHODS) if (typeof (gate as Record<string, unknown>)[m] !== 'function') throw new Suspended('checkpoint_unavailable')
  return gate
}

// ---- The narrowing chain in CONTROL ----
export type Tail = { seq: number, head: string }
export type Narrowing = { deletions: Hashed[], grants: {hash: string, version: number}[] }
export const chainHead = (previous: string, entry: string) => sha256Hex(previous + '\n' + entry)
const entriesOf = (change: Narrowing) => [
  ...change.deletions.map(e => `deletion:${e.kind}:${e.hash}`),
  ...change.grants.map(g => `grant:${g.hash}:${g.version}`)
]

export async function chainTail(control: D1Database): Promise<Tail> {
  const row = await control.prepare('SELECT seq, head FROM narrowing_chain ORDER BY seq DESC LIMIT 1').first<Tail>()
  return row ?? {seq: 0, head: GENESIS}
}
export async function chainHeadAt(control: D1Database, seq: number): Promise<string | null> {
  if (seq === 0) return GENESIS
  return (await control.prepare('SELECT head FROM narrowing_chain WHERE seq = ?').bind(seq).first<{head: string}>())?.head ?? null
}
// CONTROL still holds every change K confirmed: its chain reaches K's position with K's head.
export async function chainCovers(control: D1Database, k: {seq: number, head: string}): Promise<boolean> {
  return (await chainHeadAt(control, k.seq)) === k.head
}

// The statements that record a narrowing change in CONTROL (records, grant versions and chain rows), all for one
// batch, so they land together or not at all. A concurrent writer from the same base fails on the chain's key.
export async function narrowingStatements(control: D1Database, tail: Tail, change: Narrowing, at: string) {
  const statements: D1PreparedStatement[] = [...deletionStatements(control, change.deletions, at),
    ...change.grants.map(g => control.prepare('INSERT INTO grant_versions (subject_hash, version) VALUES (?, ?) ON CONFLICT (subject_hash) DO UPDATE SET version = excluded.version')
      .bind(g.hash, g.version))]
  let {seq, head} = tail
  for (const entry of entriesOf(change)) {
    seq++
    head = await chainHead(head, entry)
    statements.push(control.prepare('INSERT INTO narrowing_chain (seq, entry, head, at) VALUES (?, ?, ?, ?)').bind(seq, entry, head, at))
  }
  return {statements, target: {seq, head}}
}

// A narrowing change made by a request (revocation, deletion, grant change):
//   1. announce it to K (begin): K must be open, at this epoch, with nothing in flight, at CONTROL's position;
//   2. write CONTROL in one batch;
//   3. confirm it to K (commit).
// If step 2 fails and CONTROL is still at the base, K is told (abort). If the outcome cannot be established,
// the change stays in flight: the next request confirms it if CONTROL has it, and after the grace period
// everything is refused until an administrator resolves it. If step 3 fails, the change is in force anyway
// (CONTROL has it) and the next request confirms it; the caller learns through `committed`.
export async function narrow(control: D1Database, gate: CheckpointGate | undefined, epoch: string | undefined, change: Narrowing, at: string) {
  const stub = checkpoint(gate)
  if (!epoch || !/^[1-9][0-9]{0,8}$/.test(epoch)) throw new Suspended('checkpoint_epoch')
  const entries = entriesOf(change)
  // Another writer's change in flight, or one that moved K after this read, is waited for briefly: re-read and retry.
  let tail: Tail, statements: D1PreparedStatement[], target: Tail, intent: Intent
  for (let attempt = 0; ; attempt++) {
    try { tail = await chainTail(control) } catch { throw new HttpError(503, 'storage_unavailable') }
    if (!entries.length) return {position: await logPosition(control), committed: true, chain: tail}
    ;({statements, target} = await narrowingStatements(control, tail, change, at))
    intent = {id: crypto.randomUUID(), base_seq: tail.seq, base_head: tail.head, target_seq: target.seq, target_head: target.head}
    try { await stub.begin(intent, Number(epoch)); break } catch (e) {
      const busy = /checkpoint_(pending|base)/.test(String((e as Error)?.message))
      if (!busy || attempt >= BEGIN_RETRIES) throw new Suspended('checkpoint_refused')
      await new Promise(resolve => setTimeout(resolve, 5 * 2 ** attempt))
    }
  }
  try { await control.batch(statements) } catch {
    let now: Tail
    try { now = await chainTail(control) } catch { throw new HttpError(503, 'storage_unavailable') }
    if (now.seq === tail.seq && now.head === tail.head) {
      await stub.abort(intent.id).catch(() => undefined)
      throw new HttpError(503, 'storage_unavailable')
    }
    if (now.seq !== target.seq || now.head !== target.head) throw new HttpError(503, 'storage_unavailable')
  }
  let committed = true
  try { await stub.commit(intent.id) } catch { committed = false }
  return {position: await logPosition(control), committed, chain: target}
}

// ---- The check on every private request ----
export type Verdict = { ok: true } | { ok: false, detail: string } | { commit: string }
const HEX64 = /^[0-9a-f]{64}$/
const wellFormed = (k: unknown): k is KState => {
  const s = k as KState
  return !!s && Number.isSafeInteger(s.epoch) && s.epoch >= 1 && (s.state === 'open' || s.state === 'recovering') &&
    Number.isSafeInteger(s.seq) && s.seq >= 0 && HEX64.test(s.head) &&
    (s.pending === null || (typeof s.pending === 'object' && typeof s.pending.id === 'string' && Number.isSafeInteger(s.pending.base_seq) &&
      Number.isSafeInteger(s.pending.target_seq) && HEX64.test(s.pending.base_head) && HEX64.test(s.pending.target_head) && Number.isSafeInteger(s.pending.at)))
}

// Pure: what K and CONTROL's chain tail say about this request.
export function assess(k: unknown, tail: Tail, epoch: number, nowMs: number): Verdict {
  if (k === null || k === undefined) return {ok: false, detail: 'checkpoint_missing'}
  if (!wellFormed(k)) return {ok: false, detail: 'checkpoint_invalid'}
  if (k.state !== 'open') return {ok: false, detail: 'checkpoint_recovering'}
  if (k.epoch !== epoch) return {ok: false, detail: 'checkpoint_epoch'}
  const p = k.pending
  if (p) {
    if (tail.seq === p.target_seq && tail.head === p.target_head) return {commit: p.id}
    const atBase = tail.seq === p.base_seq && tail.head === p.base_head
    if (atBase && Math.abs(nowMs - p.at) < PENDING_GRACE_MS) return {ok: true}
    return {ok: false, detail: atBase ? 'checkpoint_pending' : tail.seq < p.base_seq ? 'checkpoint_behind' : 'checkpoint_divergent'}
  }
  if (tail.seq < k.seq) return {ok: false, detail: 'checkpoint_behind'}
  if (tail.seq > k.seq) return {ok: false, detail: 'checkpoint_ahead'}
  if (tail.head !== k.head) return {ok: false, detail: 'checkpoint_divergent'}
  return {ok: true}
}

// Started before the control query, so the Durable Object round trip overlaps it. Never rejects.
export function readCheckpoint(gate: CheckpointGate | undefined) {
  let stub: CheckpointGate
  try { stub = checkpoint(gate) } catch { return Promise.resolve({stub: null, k: null, failed: true}) }
  return stub.read().then(k => ({stub, k, failed: false}), () => ({stub, k: null, failed: true}))
}

// The gate. `epochs` are the Worker setting and the two stores' copies, already checked equal by the caller.
// A K with no row is created only on first use, which needs all of: CONTROL's chain empty, the ledger's record of
// that chain at its start too, and every epoch 1. Then no narrowing change was ever recorded anywhere, so a K at
// its start loses nothing. An empty K alone never qualifies: K lost after any narrowing change (CONTROL's chain or
// the ledger's mark past the start, or any epoch past 1) stays "missing" and denied until the owner's signed
// recreate. A loss of K together with both databases restored to before the first change cannot be told from first
// use by any store; that is the open three-store risk.
// K and the chain tail are read at slightly different moments, so a narrowing change completing in between can
// look like 'ahead' or 'behind' for one request. Those two are read again once, K first and then the tail, before
// refusing: a real restore persists, a change in flight does not.
export async function gate(read: ReturnType<typeof readCheckpoint>, tail: Tail, epoch: string, nowMs: number, control: D1Database,
    ledgerChainSeq: number): Promise<void> {
  let {stub, k, failed} = await read
  if (failed || !stub) throw new Suspended('checkpoint_unavailable')
  if (k === null && tail.seq === 0 && tail.head === GENESIS && ledgerChainSeq === 0 && epoch === '1') {
    try { k = await stub.init() } catch { try { k = await stub.read() } catch { throw new Suspended('checkpoint_unavailable') } }
  }
  let verdict = assess(k, tail, Number(epoch), nowMs)
  if ('ok' in verdict && !verdict.ok && (verdict.detail === 'checkpoint_ahead' || verdict.detail === 'checkpoint_behind')) {
    try { k = await stub.read() } catch { throw new Suspended('checkpoint_unavailable') }
    try { tail = await chainTail(control) } catch { throw new HttpError(503, 'auth_unavailable') }
    verdict = assess(k, tail, Number(epoch), nowMs)
  }
  if ('commit' in verdict) {
    try { await stub.commit(verdict.commit) } catch {
      // Another request may have confirmed it first: what matters is that K now agrees with CONTROL.
      let again: unknown
      try { again = await stub.read() } catch { throw new Suspended('checkpoint_unavailable') }
      const second = assess(again, tail, Number(epoch), nowMs)
      if (!('ok' in second && second.ok)) throw new Suspended('ok' in second ? second.detail : 'checkpoint_pending')
    }
    return
  }
  if (!verdict.ok) throw new Suspended(verdict.detail)
}
