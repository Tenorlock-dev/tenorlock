// The tenorlock-checkpoint Worker (D33, D35). One SQLite-backed Durable Object class, Checkpoint, holding the
// recovery checkpoint K, and two named entrypoints that are the only ways in:
//   - AppGate: what tenorlock-app's service binding reaches (src/checkpoint/surface.ts, APP_METHODS);
//   - RecoveryAdmin: what the temporary recovery Worker's binding reaches (ADMIN_METHODS), never the app.
// Only this Worker binds the Durable Object (K, to its own class), so the app holds no stub that could reach an
// administrative method. It has no routes, no workers.dev or preview URL, no variables or secrets, makes no
// outbound request and serves nothing: every fetch handler answers 404. Its lifecycle is its own, so
// tenorlock-app carries no Durable Object migration and can still roll back to C0. The class never calls the
// point-in-time recovery API (the deploy lint checks), so K cannot be restored by code.
import { DurableObject, WorkerEntrypoint } from 'cloudflare:workers'
import { CheckpointCore, type Intent, type ReopenReason, type SuspendReason } from './core.ts'
import { K_NAME } from './surface.ts'

export class Checkpoint extends DurableObject {
  core: CheckpointCore
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env)
    this.core = new CheckpointCore((query, ...params) => ctx.storage.sql.exec(query, ...params).toArray() as Record<string, string | number | null>[])
  }
  read() { return this.core.read() }
  init() { return this.core.init(Date.now()) }
  recreate(epoch: number) { return this.core.recreate(epoch, Date.now()) }
  begin(intent: Intent, epoch: number) { return this.core.begin(intent, epoch, Date.now()) }
  commit(id: string) { return this.core.commit(id, Date.now()) }
  abort(id: string) { return this.core.abort(id, Date.now()) }
  resolve(id: string, outcome: 'commit' | 'abort') { return this.core.resolve(id, outcome, Date.now()) }
  suspend(epoch: number, reason: SuspendReason) { return this.core.suspend(epoch, reason, Date.now()) }
  reopen(epoch: number, seq: number, head: string, reason: ReopenReason) { return this.core.reopen(epoch, seq, head, reason, Date.now()) }
  transitions() { return this.core.transitions() }
  // No HTTP interface: even a request that somehow reached the object is refused.
  fetch() { return new Response(null, {status: 404}) }
}

type CheckpointEnv = { K: DurableObjectNamespace<Checkpoint> }
const k = (env: CheckpointEnv) => env.K.getByName(K_NAME)

// tenorlock-app's entrypoint. It has no method that can suspend, recreate, resolve or reopen K.
export class AppGate extends WorkerEntrypoint<CheckpointEnv> {
  read() { return k(this.env).read() }
  init() { return k(this.env).init() }
  begin(intent: Intent, epoch: number) { return k(this.env).begin(intent, epoch) }
  commit(id: string) { return k(this.env).commit(id) }
  abort(id: string) { return k(this.env).abort(id) }
  fetch() { return new Response(null, {status: 404}) }
}

// The temporary recovery Worker's entrypoint (D35). Before the G2c rehearsal each administrative call will also
// need an owner-signed, short-lived authorization checked here (docs: D35-RECOVERY-INTERFACE.md section 3).
export class RecoveryAdmin extends WorkerEntrypoint<CheckpointEnv> {
  read() { return k(this.env).read() }
  transitions() { return k(this.env).transitions() }
  recreate(epoch: number) { return k(this.env).recreate(epoch) }
  resolve(id: string, outcome: 'commit' | 'abort') { return k(this.env).resolve(id, outcome) }
  suspend(epoch: number, reason: SuspendReason) { return k(this.env).suspend(epoch, reason) }
  reopen(epoch: number, seq: number, head: string, reason: ReopenReason) { return k(this.env).reopen(epoch, seq, head, reason) }
  fetch() { return new Response(null, {status: 404}) }
}

export default {
  fetch: () => new Response(null, {status: 404})
}
