// The recovery checkpoint K. One row, outside the restore set of LEDGER and CONTROL:
// - epoch: the authoritative recovery epoch. The Worker setting and both databases must match it.
// - state: open or recovering.
// - seq, head: the position and hash-chain head of CONTROL's narrowing chain (deletions, revocations,
//   operator blocks, grant-version raises) as last confirmed. Only these two values: K never holds the
//   entries themselves, an identifier, an address, an amount or any ledger or control record.
// - pending: at most one narrowing change in flight (its base and target positions), so an update that stops
//   part-way is visible and is resolved, never silently forgotten.
// Pure and synchronous over a minimal SQL function: the Durable Object passes ctx.storage.sql, the tests pass
// node:sqlite. Each method runs to completion without awaiting, so in a Durable Object it is atomic.
// The administrative methods (recreate, suspend, reopen, resolve) each need an owner-signed authorization
// (./authz.ts): its signature is verified before the call, and here, in the same atomic step as the change, its
// scope, action, arguments, lifetime, expected state and single-use nonce.
import { check, expectOf, type Admitted, type AdminAction, type Scope } from './authz.ts'
export type SqlValue = string | number | null
export type Sql = (query: string, ...params: SqlValue[]) => Record<string, SqlValue>[]

export const GENESIS = '0'.repeat(64)
const HEX64 = /^[0-9a-f]{64}$/
const ID = /^[0-9a-f-]{36}$/
export type Pending = { id: string, base_seq: number, base_head: string, target_seq: number, target_head: string, at: number }
export type KState = { epoch: number, state: 'open' | 'recovering', seq: number, head: string, pending: Pending | null }
export type Intent = { id: string, base_seq: number, base_head: string, target_seq: number, target_head: string }
// Why a reopen moved the chain position: the stores covered K ('covered'), or they lost changes K had seen and
// every credential was re-issued ('reenrolled'). A short code only: never free text.
export type ReopenReason = 'covered' | 'reenrolled'
export type SuspendReason = 'restore' | 'incident' | 'rehearsal'

// Every refusal carries a stable code in its message, which survives Durable Object RPC.
export class CheckpointRefused extends Error {}
const refuse = (code: string): never => { throw new CheckpointRefused('checkpoint_' + code) }
const posInt = (n: unknown) => Number.isSafeInteger(n) && (n as number) >= 0

const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS k (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    epoch INTEGER NOT NULL CHECK (epoch >= 1),
    state TEXT NOT NULL CHECK (state IN ('open', 'recovering')),
    seq INTEGER NOT NULL CHECK (seq >= 0),
    head TEXT NOT NULL CHECK (length(head) = 64),
    p_id TEXT, p_base_seq INTEGER, p_base_head TEXT, p_target_seq INTEGER, p_target_head TEXT, p_at INTEGER,
    changed_at INTEGER NOT NULL)`,
  // Administrative transitions only (init, suspend, reopen, resolve), never ordinary commits: codes and positions.
  `CREATE TABLE IF NOT EXISTS transitions (
    n INTEGER PRIMARY KEY AUTOINCREMENT,
    kind TEXT NOT NULL, epoch INTEGER NOT NULL, seq INTEGER NOT NULL, head TEXT NOT NULL, reason TEXT NOT NULL, at INTEGER NOT NULL)`,
  // Each authorization's nonce, once used, with the digest of the token that used it: never accepted again, and the
  // same token presented again (a retried or duplicated delivery) changes nothing. No token or claim is stored.
  `CREATE TABLE IF NOT EXISTS used_nonces (
    nonce TEXT PRIMARY KEY NOT NULL CHECK (length(nonce) = 32),
    digest TEXT NOT NULL CHECK (length(digest) = 64), action TEXT NOT NULL, at INTEGER NOT NULL)`
]

export class CheckpointCore {
  private sql: Sql
  constructor(sql: Sql) { this.sql = sql; for (const s of SCHEMA) sql(s) }

  read(): KState | null {
    const rows = this.sql('SELECT epoch, state, seq, head, p_id, p_base_seq, p_base_head, p_target_seq, p_target_head, p_at FROM k WHERE id = 1')
    if (!rows.length) return null
    const r = rows[0]
    return {epoch: Number(r.epoch), state: r.state as KState['state'], seq: Number(r.seq), head: String(r.head),
      pending: r.p_id === null ? null : {id: String(r.p_id), base_seq: Number(r.p_base_seq), base_head: String(r.p_base_head),
        target_seq: Number(r.p_target_seq), target_head: String(r.p_target_head), at: Number(r.p_at)}}
  }
  private must(): KState { return this.read() ?? refuse('missing') }
  // Runs an administrative action only under a valid authorization for exactly it. A token that already did its
  // work returns the current state unchanged ('replayed'), so a repeated delivery never repeats the action.
  private authorized(auth: Admitted, scope: Scope | null, action: AdminAction, args: Record<string, string | number>,
      now: number, act: () => KState): KState & { replayed?: true } {
    if (!auth || typeof auth !== 'object' || !auth.claims) refuse('auth_missing')
    const used = this.sql('SELECT digest FROM used_nonces WHERE nonce = ?', String(auth.claims.nonce))
    const verdict = check(auth, scope, action, args, expectOf(this.read()), used.length ? String(used[0].digest) : null, now)
    if (verdict === 'replay') return {...this.must(), replayed: true}
    const k = act()
    this.sql('INSERT INTO used_nonces (nonce, digest, action, at) VALUES (?, ?, ?, ?)', auth.claims.nonce, auth.digest, action, now)
    return k
  }
  private log(kind: string, k: {epoch: number, seq: number, head: string}, reason: string, now: number) {
    this.sql('INSERT INTO transitions (kind, epoch, seq, head, reason, at) VALUES (?, ?, ?, ?, ?, ?)', kind, k.epoch, k.seq, k.head, reason, now)
  }

  // First use only: no row yet, epoch 1, the chain at its start. The app calls this only when CONTROL's chain is
  // also empty and every epoch is 1 (src/app/checkpoint.ts); anything else stays "missing" and denied.
  init(now: number): KState {
    if (this.read()) refuse('exists')
    this.sql("INSERT INTO k (id, epoch, state, seq, head, changed_at) VALUES (1, 1, 'open', 0, ?, ?)", GENESIS, now)
    this.log('init', {epoch: 1, seq: 0, head: GENESIS}, 'genesis', now)
    return this.must()
  }

  // Recovery when K itself is missing (its row lost, or the binding pointing at a new object): K is created
  // already recovering, at the recovery's epoch. What K knew is gone, so recovery treats the epoch as lost and
  // re-issues every credential (src/app/recovery.ts).
  recreate(epoch: number, now: number, auth: Admitted, scope: Scope | null): KState {
    return this.authorized(auth, scope, 'recreate', {epoch}, now, () => this.doRecreate(epoch, now))
  }
  private doRecreate(epoch: number, now: number): KState {
    if (this.read()) refuse('exists')
    if (!Number.isSafeInteger(epoch) || epoch < 2) refuse('invalid')
    this.sql("INSERT INTO k (id, epoch, state, seq, head, changed_at) VALUES (1, ?, 'recovering', 0, ?, ?)", epoch, GENESIS, now)
    this.log('recreate', {epoch, seq: 0, head: GENESIS}, 'missing', now)
    return this.must()
  }

  // A narrowing change is announced before CONTROL is written: K must be open at the caller's epoch, with nothing
  // else in flight, and at exactly the base the caller read from CONTROL.
  begin(intent: Intent, epoch: number, now: number): KState {
    const k = this.must()
    if (!ID.test(intent.id) || !posInt(intent.base_seq) || !posInt(intent.target_seq) || intent.target_seq <= intent.base_seq ||
        !HEX64.test(intent.base_head) || !HEX64.test(intent.target_head)) refuse('invalid')
    if (k.state !== 'open') refuse('recovering')
    if (k.epoch !== epoch) refuse('epoch')
    if (k.pending) refuse('pending')
    if (k.seq !== intent.base_seq || k.head !== intent.base_head) refuse('base')
    this.sql('UPDATE k SET p_id = ?, p_base_seq = ?, p_base_head = ?, p_target_seq = ?, p_target_head = ?, p_at = ?, changed_at = ? WHERE id = 1',
      intent.id, intent.base_seq, intent.base_head, intent.target_seq, intent.target_head, now, now)
    return this.must()
  }
  // The change reached CONTROL: K moves to its target. Only ever forward, and only for the change in flight.
  commit(id: string, now: number): KState {
    const k = this.must()
    if (!k.pending || k.pending.id !== id) refuse('not_pending')
    this.sql('UPDATE k SET seq = p_target_seq, head = p_target_head, p_id = NULL, p_base_seq = NULL, p_base_head = NULL, p_target_seq = NULL, p_target_head = NULL, p_at = NULL, changed_at = ? WHERE id = 1', now)
    return this.must()
  }
  // The change did not reach CONTROL (the caller checked CONTROL is still at the base): K stays where it was.
  abort(id: string, now: number): KState {
    const k = this.must()
    if (!k.pending || k.pending.id !== id) refuse('not_pending')
    this.sql('UPDATE k SET p_id = NULL, p_base_seq = NULL, p_base_head = NULL, p_target_seq = NULL, p_target_head = NULL, p_at = NULL, changed_at = ? WHERE id = 1', now)
    return this.must()
  }
  // An administrator's resolution of a change left in flight past the grace period: 'commit' or 'abort'.
  resolve(id: string, outcome: 'commit' | 'abort', now: number, auth: Admitted, scope: Scope | null): KState {
    return this.authorized(auth, scope, 'resolve', {id, outcome}, now, () => this.doResolve(id, outcome, now))
  }
  private doResolve(id: string, outcome: 'commit' | 'abort', now: number): KState {
    if (outcome !== 'commit' && outcome !== 'abort') refuse('invalid')
    const k = outcome === 'commit' ? this.commit(id, now) : this.abort(id, now)
    this.log('resolve', k, outcome, now)
    return k
  }

  // Recovery step 1, before any restore: everything is refused from here on. Repeating it at the same epoch is a
  // no-op; raising it again during an unfinished recovery is allowed; lowering it never is.
  suspend(epoch: number, reason: SuspendReason, now: number, auth: Admitted, scope: Scope | null): KState {
    return this.authorized(auth, scope, 'suspend', {epoch, reason}, now, () => this.doSuspend(epoch, reason, now))
  }
  private doSuspend(epoch: number, reason: SuspendReason, now: number): KState {
    const k = this.must()
    if (!Number.isSafeInteger(epoch) || epoch < 1 || !['restore', 'incident', 'rehearsal'].includes(reason)) refuse('invalid')
    if (k.state === 'recovering' && epoch === k.epoch) return k
    if (epoch <= k.epoch) refuse('epoch')
    this.sql("UPDATE k SET state = 'recovering', epoch = ?, changed_at = ? WHERE id = 1", epoch, now)
    this.log('suspend', {...k, epoch}, reason, now)
    return this.must()
  }
  // The last recovery step: K takes CONTROL's reconciled chain position and opens. Repeating it with the same
  // values after it succeeded is a no-op, so an interrupted confirmation can be run again.
  reopen(epoch: number, seq: number, head: string, reason: ReopenReason, now: number, auth: Admitted, scope: Scope | null): KState {
    return this.authorized(auth, scope, 'reopen', {epoch, seq, head, reason}, now, () => this.doReopen(epoch, seq, head, reason, now))
  }
  private doReopen(epoch: number, seq: number, head: string, reason: ReopenReason, now: number): KState {
    const k = this.must()
    if (!posInt(seq) || !HEX64.test(head) || !['covered', 'reenrolled'].includes(reason)) refuse('invalid')
    if (k.state === 'open' && k.epoch === epoch && k.seq === seq && k.head === head && !k.pending) return k
    if (k.state !== 'recovering' || k.epoch !== epoch) refuse('not_recovering')
    this.sql("UPDATE k SET state = 'open', seq = ?, head = ?, p_id = NULL, p_base_seq = NULL, p_base_head = NULL, p_target_seq = NULL, p_target_head = NULL, p_at = NULL, changed_at = ? WHERE id = 1",
      seq, head, now)
    this.log('reopen', {epoch, seq, head}, reason, now)
    return this.must()
  }

  transitions(): {kind: string, epoch: number, seq: number, reason: string, at: number}[] {
    return this.sql('SELECT kind, epoch, seq, reason, at FROM transitions ORDER BY n').map(r =>
      ({kind: String(r.kind), epoch: Number(r.epoch), seq: Number(r.seq), reason: String(r.reason), at: Number(r.at)}))
  }
}
