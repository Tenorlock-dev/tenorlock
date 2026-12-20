// The tenorlock-checkpoint Worker. One SQLite-backed Durable Object class, Checkpoint, holding the
// recovery checkpoint K, and two named entrypoints that are the only ways in:
//   - AppGate: what tenorlock-app's service binding reaches (src/checkpoint/surface.ts, APP_METHODS);
//   - RecoveryAdmin: what the temporary recovery Worker's binding reaches (ADMIN_METHODS), never the app.
// Only this Worker binds the Durable Object (K, to its own class), so the app holds no stub that could reach an
// administrative method. It has no routes, no workers.dev or preview URL, no variables or secrets, makes no
// outbound request and serves nothing: every fetch handler answers 404. Its lifecycle is its own, so
// tenorlock-app carries no Durable Object migration and can still roll back to C0. The class never calls the
// point-in-time recovery API (the deploy lint checks), so K cannot be restored by code.
// Every administrative method takes an owner-signed authorization (./authz.ts), checked inside the Durable Object
// itself, so it binds whoever calls: RecoveryAdmin, or any other Worker on the account that binds the class.
// The Worker's only variables are the public key and its own scope (environment and checkpoint name); without
// them every administrative call is refused.
import { DurableObject, WorkerEntrypoint } from 'cloudflare:workers'
import { CheckpointCore, type Intent, type ReopenReason, type SuspendReason } from './core.ts'
import { admit, scopeOf } from './authz.ts'
import { K_NAME } from './surface.ts'

type CheckpointEnv = { K: DurableObjectNamespace<Checkpoint>, RECOVERY_PUBLIC_KEY?: string, RECOVERY_SCOPE?: string, CHECKPOINT_ID?: string }

export class Checkpoint extends DurableObject<CheckpointEnv> {
  core: CheckpointCore
  constructor(ctx: DurableObjectState, env: CheckpointEnv) {
    super(ctx, env)
    this.core = new CheckpointCore((query, ...params) => ctx.storage.sql.exec(query, ...params).toArray() as Record<string, string | number | null>[])
  }
  read() { return this.core.read() }
  init() { return this.core.init(Date.now()) }
  async recreate(epoch: number, token: string) { const a = await admit(token, this.env.RECOVERY_PUBLIC_KEY); return this.core.recreate(epoch, Date.now(), a, scopeOf(this.env)) }
  begin(intent: Intent, epoch: number) { return this.core.begin(intent, epoch, Date.now()) }
  commit(id: string) { return this.core.commit(id, Date.now()) }
  abort(id: string) { return this.core.abort(id, Date.now()) }
  async resolve(id: string, outcome: 'commit' | 'abort', token: string) {
    const a = await admit(token, this.env.RECOVERY_PUBLIC_KEY); return this.core.resolve(id, outcome, Date.now(), a, scopeOf(this.env))
  }
  async suspend(epoch: number, reason: SuspendReason, token: string) {
    const a = await admit(token, this.env.RECOVERY_PUBLIC_KEY); return this.core.suspend(epoch, reason, Date.now(), a, scopeOf(this.env))
  }
  async reopen(epoch: number, seq: number, head: string, reason: ReopenReason, token: string) {
    const a = await admit(token, this.env.RECOVERY_PUBLIC_KEY); return this.core.reopen(epoch, seq, head, reason, Date.now(), a, scopeOf(this.env))
  }
  transitions() { return this.core.transitions() }
  // No HTTP interface: even a request that somehow reached the object is refused.
  fetch() { return new Response(null, {status: 404}) }
}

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

// The recovery Workflow's entrypoint. Reading K and its transitions needs no authorization (positions, hashes and
// codes only); every change needs the owner's token, which the Durable Object checks.
export class RecoveryAdmin extends WorkerEntrypoint<CheckpointEnv> {
  read() { return k(this.env).read() }
  transitions() { return k(this.env).transitions() }
  recreate(epoch: number, token: string) { return k(this.env).recreate(epoch, token) }
  resolve(id: string, outcome: 'commit' | 'abort', token: string) { return k(this.env).resolve(id, outcome, token) }
  suspend(epoch: number, reason: SuspendReason, token: string) { return k(this.env).suspend(epoch, reason, token) }
  reopen(epoch: number, seq: number, head: string, reason: ReopenReason, token: string) { return k(this.env).reopen(epoch, seq, head, reason, token) }
  fetch() { return new Response(null, {status: 404}) }
}

export default {
  fetch: () => new Response(null, {status: 404})
}
