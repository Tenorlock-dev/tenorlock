// tenorlock-recovery: the recovery Workflow (transport B). It has no route, no hostname and no fetch interface
// (every request answers 404); the owner starts each instance with `wrangler workflows trigger` and answers its
// two pauses with `wrangler workflows instances send-event`. Its bindings are the two databases and the
// checkpoint's RecoveryAdmin entrypoint, nothing else. The steps are in ./run.ts.
import { WorkflowEntrypoint, type WorkflowEvent, type WorkflowStep } from 'cloudflare:workers'
import { runRecovery, type Params, type StepLike } from './run.ts'
import type { CheckpointAdmin } from '../app/checkpoint.ts'

type RecoveryEnv = { LEDGER: D1Database, CONTROL: D1Database, ADMIN: CheckpointAdmin }

export class RecoveryWorkflow extends WorkflowEntrypoint<RecoveryEnv, Params> {
  async run(event: WorkflowEvent<Params>, step: WorkflowStep) {
    return runRecovery(event.payload, event.instanceId, step as unknown as StepLike,
      {ledger: this.env.LEDGER, control: this.env.CONTROL, admin: this.env.ADMIN, now: () => Date.now()})
  }
}

export default {
  fetch: () => new Response(null, {status: 404})
}
