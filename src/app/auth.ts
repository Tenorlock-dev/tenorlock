// Authentication and scope. The only module that creates a WorkspaceScope.
// Every failure denies: a missing or invalid credential is 401, a valid credential of the wrong kind is 403,
// and an unreachable key set, control database or configuration is 503, never a pass.
import { verifyAccessJwt, type AccessConfig } from './access.ts'
import { issueScope, type WorkspaceScope } from './scope.ts'
import { controlStatus, type Subject } from './control.ts'
import { GENESIS, gate, readCheckpoint, type CheckpointGate } from './checkpoint.ts'
import { parseBearer } from './tokens.ts'
import { findAgent, findOperator, findServiceBinding, provisionOperator, touchAgent, type AgentRow } from './store.ts'
import { HttpError, sameText, sha256Hex } from './util.ts'

export type RateLimiter = { limit(options: {key: string}): Promise<{success: boolean}> }
export type AppEnv = {
  LEDGER: D1Database
  CONTROL: D1Database
  // The recovery checkpoint: a Durable Object of the tenorlock-checkpoint Worker. Missing means 503.
  CHECKPOINT?: CheckpointGate
  // Keyed HMAC for log pseudonyms: a required secret, base64url of at least 32 bytes (src/app/log.ts).
  LOG_PSEUDONYM_KEY?: string
  RATE_LIMIT?: RateLimiter
  ACCESS_ISSUER?: string
  ACCESS_AUD?: string
  ACCESS_JWKS_URL?: string
  APP_ORIGIN?: string
  INVITED_OPERATORS?: string   // required Worker secret: comma-separated addresses, validated by invitations()
  CONTROL_EPOCH?: string
  RECEIPT_KEYS?: string   // Worker secret: kid:base64url[,kid:base64url]; the first signs (src/app/receipt.ts)
  // Chain reads (P6). Unset: off, and no request is made. Allowed: the public testnet RPC, or a loopback
  // fixture server for local checks. Anything else fails closed (src/chain/reader.ts rpcEndpoint).
  CHAIN_RPC_URL?: string
}
export type Deps = {
  fetch: typeof fetch, now: () => number
  // Chain reads use their own fetch, so tests can serve synthetic JSON-RPC fixtures apart from the JWKS.
  chainFetch?: typeof fetch, sleep?: (ms: number) => Promise<void>, random?: () => number, cache?: import('./observe.ts').ReadCache | null
}

export function accessConfig(env: AppEnv): AccessConfig {
  if (!env.ACCESS_ISSUER || !env.ACCESS_AUD || !env.ACCESS_JWKS_URL || !env.APP_ORIGIN || !invitations(env.INVITED_OPERATORS) || !env.CONTROL_EPOCH || !env.LEDGER || !env.CONTROL || !env.CHECKPOINT)
    throw new HttpError(503, 'auth_unavailable')
  return {issuer: env.ACCESS_ISSUER, audience: env.ACCESS_AUD, jwksUrl: env.ACCESS_JWKS_URL}
}
// INVITED_OPERATORS is a required Worker secret, so operator emails never sit in a config file: comma-separated email addresses. Missing, empty or malformed
// (an empty entry, an entry that is not one address, more than MAX_INVITED) means nobody is invited, and every
// request is 503 auth_unavailable. The value and its entries are never echoed in a response or a log line.
export const MAX_INVITED = 50
const EMAIL = /^[^\s@,]+@[^\s@,.]+(\.[^\s@,.]+)+$/
let lastInvites: {raw: string, list: ReadonlySet<string> | null} | null = null
export function invitations(raw: unknown): ReadonlySet<string> | null {
  if (typeof raw !== 'string') return null
  if (lastInvites?.raw === raw) return lastInvites.list
  const entries = raw.split(',').map(e => e.trim().toLowerCase())
  const list = entries.length <= MAX_INVITED && entries.every(e => e.length <= 254 && EMAIL.test(e)) ? new Set(entries) : null
  lastInvites = {raw, list}
  return list
}
const invited = (env: AppEnv, email: string) => invitations(env.INVITED_OPERATORS)?.has(email) ?? false

// The control database always wins, even over a restored ledger, so a restore never brings back revoked access. Access needs all of:
// - the control database open, with the same recovery epoch as this deployment and as the ledger's copy;
// - the control deletion log at least as far as the ledger last saw it (otherwise it was rolled back);
// - the workspace not held after a recovery;
// - the recovery checkpoint K open at the same epoch, and CONTROL's narrowing chain exactly at K's position
//   (src/app/checkpoint.ts gate): this is what catches both stores restored together;
// - none of the subjects deleted or revoked.
// Everything but the last means "suspended" (503); the last means 401.
async function stillValid(env: AppEnv, nowMs: number, subjects: Subject[], workspaceId: string | null, agent: {id: string, grant_version: number} | null = null) {
  const k = readCheckpoint(env.CHECKPOINT)   // overlaps the two queries below
  let sync: {deletion_seq: number, epoch: string, chain_seq: number} | null
  try { sync = await env.LEDGER.prepare('SELECT deletion_seq, epoch, chain_seq FROM control_sync WHERE id = 1').first() } catch { throw new HttpError(503, 'storage_unavailable') }
  let status
  try { status = await controlStatus(env.CONTROL, subjects, workspaceId, agent?.id ?? null) } catch { throw new HttpError(503, 'auth_unavailable') }
  if (!sync || status.state !== 'open' || status.epoch !== env.CONTROL_EPOCH || sync.epoch !== env.CONTROL_EPOCH ||
      !(status.seq >= sync.deletion_seq) || status.held > 0) throw new HttpError(503, 'auth_unavailable')
  await gate(k, {seq: status.chain_seq ?? 0, head: status.chain_head ?? GENESIS}, env.CONTROL_EPOCH!, nowMs, env.CONTROL, Number(sync.chain_seq))
  if (status.hits > 0) throw new HttpError(401, 'unauthenticated')
  // Grants changed after a restore point: refuse until the operator saves this agent's grants again.
  if (agent && (status.grant_version ?? 0) !== agent.grant_version) throw new HttpError(401, 'unauthenticated')
}
const ledger = async <T>(work: () => Promise<T>): Promise<T> => {
  try { return await work() } catch (error) {
    if (error instanceof HttpError) throw error
    throw new HttpError(503, 'storage_unavailable')
  }
}

export async function authenticateOperator(request: Request, env: AppEnv, deps: Deps): Promise<WorkspaceScope> {
  const identity = await verifyAccessJwt(request.headers.get('cf-access-jwt-assertion'), accessConfig(env), deps.fetch, deps.now())
  if (identity.kind !== 'operator') throw new HttpError(403, 'forbidden_scope')
  if (!invited(env, identity.email)) throw new HttpError(401, 'unauthenticated')
  const existing = await ledger(() => findOperator(env.LEDGER, identity.sub))
  // A deleted operator stays blocked by their Access user ID until an administrator re-invites them explicitly.
  await stillValid(env, deps.now(), [{kind: 'operator', subject: identity.sub}, ...(existing ? [{kind: 'workspace' as const, subject: existing.workspace_id}] : [])],
    existing?.workspace_id ?? null)
  if (existing && existing.status !== 'active') throw new HttpError(401, 'unauthenticated')
  const operator = existing ?? await ledger(() => provisionOperator(env.LEDGER, identity.sub, identity.email, deps.now()))
  return issueScope(operator.workspace_id, operator.id, null)
}

export async function authenticateAgent(request: Request, env: AppEnv, deps: Deps): Promise<WorkspaceScope> {
  const identity = await verifyAccessJwt(request.headers.get('cf-access-jwt-assertion'), accessConfig(env), deps.fetch, deps.now())
  if (identity.kind !== 'service') throw new HttpError(403, 'forbidden_scope')
  // The workspace comes from the signed service identity, never from a header or parameter the caller sets.
  const binding = await ledger(() => findServiceBinding(env.LEDGER, identity.commonName))
  if (!binding || binding.revoked_at || binding.status !== 'active') throw new HttpError(401, 'unauthenticated')
  const bearer = parseBearer(request.headers.get('authorization'))
  if (!bearer) throw new HttpError(401, 'unauthenticated')
  const agent: AgentRow | null = await ledger(() => findAgent(env.LEDGER, bearer.agentId))
  const hash = await sha256Hex(bearer.token)
  // Both credentials must belong to the same workspace, even when each is valid on its own, so one workspace's token never unlocks another's data.
  if (!agent || agent.workspace_id !== binding.workspace_id || !sameText(hash, agent.token_hash) || agent.revoked_at ||
      !(Date.parse(agent.expires_at) > deps.now())) throw new HttpError(401, 'unauthenticated')
  await stillValid(env, deps.now(), [{kind: 'workspace', subject: binding.workspace_id}, {kind: 'agent_token', subject: agent.id},
    {kind: 'service_identity', subject: identity.commonName}], binding.workspace_id, agent)
  await ledger(() => touchAgent(env.LEDGER, agent, deps.now()))
  return issueScope(binding.workspace_id, null, agent.id)
}

export async function rateLimit(env: AppEnv, key: string) {
  if (!env.RATE_LIMIT) throw new HttpError(503, 'auth_unavailable')
  let outcome
  try { outcome = await env.RATE_LIMIT.limit({key}) } catch { throw new HttpError(503, 'auth_unavailable') }
  if (!outcome.success) throw new HttpError(429, 'rate_limited')
}
