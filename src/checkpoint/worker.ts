// The tenorlock-checkpoint Worker (D33): one SQLite-backed Durable Object class, reached only through the
// cross-Worker binding CHECKPOINT of tenorlock-app. It has no routes, no workers.dev or preview URL, no
// bindings, variables or secrets, makes no outbound request and serves nothing: its fetch handler answers 404.
// Its lifecycle is its own, so tenorlock-app carries no Durable Object migration and can still roll back to C0.
// The class never calls the point-in-time recovery API (the deploy lint checks), so K cannot be restored by code.
import { DurableObject } from 'cloudflare:workers'
import { CheckpointCore, type Intent, type ReopenReason, type SuspendReason } from './core.ts'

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

export default {
  fetch: () => new Response(null, {status: 404})
}
