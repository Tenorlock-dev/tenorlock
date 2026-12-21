// The private TENORLOCK app Worker (HTTP contract v0.2). P4 scope: authentication, workspace
// isolation, agent credentials and grants, export and deletion, audit, log redaction and limits.
// A small table router instead of Hono, so this file has no dependency and runs in the offline tests.
import { authenticateAgent, authenticateOperator, rateLimit, accessConfig, type AppEnv, type Deps } from './auth.ts'
import { MAX_MCP_BYTES, checkCsrf, errorBody, readBody, readJson, toHttpError } from './http.ts'
import { logLine, pseudonymLine, type LogEntry } from './log.ts'
import type { WorkspaceScope } from './scope.ts'
import * as store from './store.ts'
import * as register from './register.ts'
import * as observe from './observe.ts'
import { RpcChainReader, rpcEndpoint } from '../chain/reader.ts'
import { RpcBudgetError } from '../chain/rpc.ts'
import { reserveRpc } from './budget.ts'
import { HttpError } from './util.ts'
import { Suspended } from './checkpoint.ts'
import { findAsset } from '../core.ts'
import { TOOLS, restArgs, type AgentCtx } from './agent.ts'
import { MAX_IMPORT_BYTES } from '../import.ts'
import { createRequest } from './requests.ts'

type Ctx = { request: Request, env: AppEnv, deps: Deps, scope: WorkspaceScope, url: URL, requestId: string, entry: LogEntry,
  grants: {wallets: Set<string>, tools: Set<string>} | null, replayed?: boolean }
type Handler = (c: Ctx) => Promise<unknown>
type Route = { method: string, template: string, kind: 'operator' | 'agent', write: boolean, tool?: string, created: boolean, handler: Handler }

// Every path is fixed: an ID travels in the query string, never in the path. The platform attaches each
// request's URL path to the app's log lines and only redacts query values, so an ID in a path would be logged.
const route = (method: string, template: string, kind: Route['kind'], handler: Handler, tool?: string, created = false): Route => ({
  method, template, kind, handler, tool, created, write: method !== 'GET'
})
const created = (method: string, template: string, handler: Handler) => route(method, template, 'operator', handler, undefined, true)
// The one ID a request names (?id=, or ?wallet= for a reserve). Missing or repeated is 400. A value that is not
// an ID of the expected kind cannot name a row of this workspace, so it is 404, like an unknown or foreign ID.
function idParam(c: Ctx, kind: 'wal' | 'obl' | 'imp' | 'agt', name = 'id'): string {
  const id = oneParam(c.url, name, true)!
  if (!new RegExp(`^${kind}_[0-9a-f]{32}$`).test(id)) throw new HttpError(404, 'not_found')
  return id
}
// The chain reader for one request, or null when chain reads are off. A setting outside the allowlist is 503.
function chainFor(c: Ctx): observe.Chain | null {
  let endpoint
  try { endpoint = rpcEndpoint(c.env.CHAIN_RPC_URL) } catch { throw new HttpError(503, 'chain_unavailable', null, 'chain_misconfigured') }
  if (!endpoint) return null
  let requests = 0
  const make = (reserve?: () => Promise<void>) => new RpcChainReader({url: endpoint.url, fetch: c.deps.chainFetch ?? c.deps.fetch, sleep: c.deps.sleep,
    random: c.deps.random, onRequest: () => { requests++ }, reserve}, endpoint.sourceId)
  // The public endpoint is reachable only through the RPC ceiling: every attempt reserved for that address.
  // The bare reader refuses everything, so no path can reach the public endpoint without a reservation.
  if (endpoint.sourceId === 'public_rpc')
    return {reader: make(async () => { throw new RpcBudgetError('no_subject') }), cache: c.deps.cache ?? null, requests: () => requests,
      readerFor: address => make(() => reserveRpc({ledger: c.env.LEDGER, control: c.env.CONTROL}, endpoint.sourceId, address, c.deps.now()))}
  return {reader: make(), cache: c.deps.cache ?? null, requests: () => requests}
}
async function refreshFor(c: Ctx, walletId: string) {
  const chain = chainFor(c)
  const result = await observe.refresh(c.env.LEDGER, chain, c.scope, walletId, c.deps.now())
  c.entry.rpc = result.outcome ?? result.reason
  c.entry.rpc_requests = chain ? chain.requests() : 0
  return result
}
// Receipts grow with the number of obligations they name, and apply bodies with their resolutions.
const MAX_LARGE_JSON = 131_072

const ROUTES: Route[] = [
  route('GET', '/api/v1/me', 'operator', c => store.getMe(c.env.LEDGER, c.scope)),
  route('GET', '/api/v1/wallets', 'operator', async c => ({wallets: await store.listWallets(c.env.LEDGER, c.scope)})),
  route('POST', '/api/v1/wallets', 'operator', async c => store.createWallet(c.env.LEDGER, c.scope, await readJson(c.request), c.requestId, c.deps.now())),
  route('GET', '/api/v1/wallets/item', 'operator', c => store.getWallet(c.env.LEDGER, c.scope, idParam(c, 'wal'))),
  route('POST', '/api/v1/wallets/item/observe', 'operator', async c => {
    const id = idParam(c, 'wal')
    await readJson(c.request)
    return observe.observeWallet(c.env.LEDGER, c.scope, id, await refreshFor(c, id))
  }),
  route('GET', '/api/v1/wallets/item/observations', 'operator', c => {
    const id = idParam(c, 'wal'), asset = oneParam(c.url, 'asset', false)
    return observe.observationHistory(c.env.LEDGER, c.scope, id, asset === null ? null : findAsset(asset).assetId)
  }),
  route('PATCH', '/api/v1/wallets/item', 'operator', async c => store.updateWallet(c.env.LEDGER, c.scope, idParam(c, 'wal'), await readJson(c.request), c.requestId, c.deps.now())),
  route('GET', '/api/v1/obligations', 'operator', async c => ({obligations: await store.listObligations(c.env.LEDGER, c.scope, oneParam(c.url, 'wallet_id', false))})),
  route('GET', '/api/v1/obligations/item', 'operator', c => register.readObligation(c.env.LEDGER, c.scope, idParam(c, 'obl'))),
  created('POST', '/api/v1/obligations', async c => {
    const body = await readJson(c.request)
    const made = await register.createObligation(c.env.LEDGER, c.scope, body, await createRequest(c.request, 'obligation', body), c.requestId, c.deps.now())
    c.replayed = made.replayed
    return made.obligation
  }),
  route('PATCH', '/api/v1/obligations/item', 'operator', async c => register.amendObligation(c.env.LEDGER, c.scope, idParam(c, 'obl'), await readJson(c.request), c.requestId, c.deps.now())),
  ...(['settle', 'cancel', 'reopen'] as const).map(t => route('POST', `/api/v1/obligations/item/${t}`, 'operator',
    async c => register.transitionObligation(c.env.LEDGER, c.scope, idParam(c, 'obl'), t, await readJson(c.request), c.requestId, c.deps.now()))),
  route('GET', '/api/v1/reserves', 'operator', c => register.listReserves(c.env.LEDGER, c.scope)),
  route('PUT', '/api/v1/reserves/item', 'operator', async c =>
    register.setReserve(c.env.LEDGER, c.scope, idParam(c, 'wal', 'wallet'), oneParam(c.url, 'asset', true)!, await readJson(c.request), c.requestId, c.deps.now())),
  route('GET', '/api/v1/imports', 'operator', c => register.listImports(c.env.LEDGER, c.scope, c.deps.now())),
  route('GET', '/api/v1/imports/item', 'operator', c => register.getImport(c.env.LEDGER, c.scope, idParam(c, 'imp'), c.deps.now())),
  route('POST', '/api/v1/imports/item/apply', 'operator', async c =>
    register.applyImport(c.env.LEDGER, c.scope, idParam(c, 'imp'), await readJson(c.request, MAX_LARGE_JSON), c.requestId, c.deps.now())),
  route('POST', '/api/v1/imports/item/discard', 'operator', async c => { const id = idParam(c, 'imp'); await readJson(c.request); return register.discardImport(c.env.LEDGER, c.scope, id, c.requestId, c.deps.now()) }),
  route('GET', '/api/v1/assess', 'operator', async c => {
    const wallet = oneParam(c.url, 'wallet', true)!, asset = oneParam(c.url, 'asset', true)!, proposal = oneParam(c.url, 'proposal', false)
    findAsset(asset)   // a bad asset or proposal is 400 before any chain read
    register.proposalOf(proposal)
    await refreshFor(c, wallet)   // a refresh when the newest observation is over 60 s old
    return register.assess(c.env.LEDGER, c.env.RECEIPT_KEYS, c.scope, wallet, asset, proposal, c.deps.now())
  }),
  route('POST', '/api/v1/assess/replay', 'operator', async c => register.replay(c.env.LEDGER, c.env.RECEIPT_KEYS, c.scope, await readJson(c.request, MAX_LARGE_JSON), c.deps.now())),
  route('GET', '/api/v1/schedule', 'operator', c => register.schedule(c.env.LEDGER, c.scope, oneParam(c.url, 'wallet', true)!, oneParam(c.url, 'asset', true)!,
    oneParam(c.url, 'days', true)!, c.deps.now())),
  route('GET', '/api/v1/coverage', 'operator', c => register.coverage(c.env.LEDGER, c.scope, c.deps.now())),
  route('PUT', '/api/v1/workspace/reviewed', 'operator', async c => { await readJson(c.request); return store.markReviewed(c.env.LEDGER, c.scope, c.requestId, c.deps.now()) }),
  route('GET', '/api/v1/agents', 'operator', async c => ({agents: await store.listAgents(c.env.LEDGER, c.scope)})),
  route('POST', '/api/v1/agents', 'operator', async c => {
    const body = await readJson(c.request)
    return store.createAgent(c.env.LEDGER, c.scope, body, await createRequest(c.request, 'agent', body), c.requestId, c.deps.now())
  }),
  route('PUT', '/api/v1/agents/item/grants', 'operator', async c => store.setGrants(c.env.LEDGER, c.env.CONTROL, guard(c.env), c.scope, idParam(c, 'agt'), await readJson(c.request), c.requestId, c.deps.now())),
  route('POST', '/api/v1/agents/item/revoke', 'operator', async c => { const id = idParam(c, 'agt'); await readJson(c.request); return store.revokeAgent(c.env.LEDGER, c.env.CONTROL, guard(c.env), c.scope, id, c.requestId, c.deps.now()) }),
  route('GET', '/api/v1/export', 'operator', c => store.exportWorkspace(c.env.LEDGER, c.scope, c.deps.now())),
  route('POST', '/api/v1/workspace/delete', 'operator', async c => store.deleteWorkspace(c.env.LEDGER, c.env.CONTROL, guard(c.env), c.scope, await readJson(c.request), c.deps.now())),
  // The size limit applies while reading, before any parsing. The preview is stored; apply is separate.
  created('POST', '/api/v1/imports', async c => register.previewImport(c.env.LEDGER, c.scope, await readBody(c.request, MAX_IMPORT_BYTES), c.requestId, c.deps.now())),
  // The agent REST mirror of the six MCP tools (P7): GET only, each calling the same function as MCP.
  ...Object.values(TOOLS).map(tool => route('GET', tool.path, 'agent', c => tool.run(agentCtx(c), restArgs(tool, c.url)), tool.name))
]

// What an agent tool call runs with. The wallet grants were read during authentication of this request.
export function agentCtx(c: Pick<Ctx, 'env' | 'deps' | 'scope' | 'grants' | 'entry'> & {request?: Request}): AgentCtx {
  return {db: c.env.LEDGER, receiptKeys: c.env.RECEIPT_KEYS, scope: c.scope, wallets: c.grants!.wallets, nowMs: c.deps.now(),
    refresh: walletId => refreshFor(c as Ctx, walletId)}
}

// What every route is, for the read-only inventory test (P7). /mcp is listed separately: POST by protocol,
// agent-only, and every tool behind it is one of the GET routes below.
// A function, not a constant: workerd accepts only handlers as named exports of the entry module.
export function routeInventory() { return ROUTES.map(r => ({method: r.method, template: r.template, kind: r.kind, tool: r.tool ?? null})) }

function oneParam(url: URL, name: string, required: boolean): string | null {
  const values = url.searchParams.getAll(name)
  if (values.length > 1 || (required && values.length === 0) || values[0] === '') throw new HttpError(400, 'invalid_request', name)
  return values[0] ?? null
}

// Workspace binding. Every tab of a browser shares one Access session, so a tab loaded for one workspace can
// send a request after another tab signed the browser in to a different one. The dashboard states the workspace it
// believes it acts on; a request whose workspace differs from the signed-in one is refused before anything is read,
// written, refreshed or reserved. The header only narrows: the scope still comes from the Access identity alone, and
// the header never selects or widens it. It is required on every operator route except GET /api/v1/me, which is how
// the dashboard learns its workspace in the first place (428 workspace_required when missing).
const WORKSPACE_HEADER = 'x-tenorlock-workspace'
const WORKSPACE_ID = /^wsp_[0-9a-f]{32}$/
const UNBOUND = 'GET /api/v1/me'
function checkWorkspaceBinding(request: Request, scope: WorkspaceScope, route: string) {
  const stated = request.headers.get(WORKSPACE_HEADER)
  if (stated === null) {
    if (route === UNBOUND) return
    throw new HttpError(428, 'workspace_required')
  }
  if (!WORKSPACE_ID.test(stated) || stated !== scope.workspaceId) throw new HttpError(409, 'workspace_mismatch')
}

const HEADERS = {'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer'}
const json = (status: number, body: unknown, extra: Record<string, string> = {}) => new Response(JSON.stringify(body), {status, headers: {...HEADERS, ...extra}})

export type Logger = (line: string) => void
const guard = (env: AppEnv): store.Guard => ({checkpoint: env.CHECKPOINT, epoch: env.CONTROL_EPOCH})

// MCP for agents (P7). Authentication, both rate limits and the grant lookup run first, exactly as for the agent
// REST routes, and the body is read under a size limit, all before the MCP SDK sees the request. Errors before
// that point are the app's JSON errors; tool errors inside MCP carry the same codes (src/app/mcp.ts).
const JSON_ARRAY = /^[ \t\n\r]*\[/   // JSON whitespace (RFC 8259), then an array
async function mcpRequest(request: Request, env: AppEnv, deps: Deps, entry: LogEntry): Promise<Response> {
  entry.route = `${request.method} /mcp`
  if (request.method !== 'POST') throw new HttpError(405, 'method_not_allowed')
  // An MCP client is not a browser, and browsers send Origin on every POST, so any Origin is refused here, before
  // the rate limiter, authentication or the SDK (the MCP transport spec requires Origin validation). Leaving
  // out CORS headers would not do this: a cross-site "simple" request still reaches the server.
  if (request.headers.has('origin')) throw new HttpError(403, 'csrf_rejected')
  accessConfig(env)
  await rateLimit(env, 'ip:' + (request.headers.get('cf-connecting-ip') ?? 'unknown'))
  const scope = await authenticateAgent(request, env, deps)
  entry.workspace_id = scope.workspaceId
  entry.agent_id = scope.agentId
  await rateLimit(env, 'agt:' + scope.agentId)
  const grants = await store.agentGrants(env.LEDGER, scope, scope.agentId!)
  if (!grants.tools.size) throw new HttpError(403, 'forbidden_scope')
  const body = await readBody(request, MAX_MCP_BYTES)
  // One JSON-RPC message per POST (the MCP 2025-11-25 transport says the body MUST be a single request,
  // notification or response). A top-level array, well-formed or not, is refused here, before the SDK sees it, so
  // no tool runs, nothing refreshes and nothing is written. The check is on the first non-whitespace byte only.
  if (JSON_ARRAY.test(body)) throw new HttpError(400, 'batch_not_supported')
  const { serveMcp } = await import('./mcp.ts')
  const served = await serveMcp(request, body, agentCtx({env, deps, scope, grants, entry}), grants.tools)
  const headers = new Headers(served.headers)
  for (const [k, v] of Object.entries(HEADERS)) if (k !== 'content-type') headers.set(k, v)
  return new Response(served.body, {status: served.status, headers})
}

export async function handle(request: Request, env: AppEnv, deps: Deps, log: Logger = console.log): Promise<Response> {
  const started = deps.now()
  const requestId = crypto.randomUUID()
  const url = new URL(request.url)
  const entry: LogEntry = {request_id: requestId, route: 'unmatched'}
  // The workspace this operator request was answered for, sent back on every answer after sign-in.
  let echoWorkspace: string | null = null
  // A path that is not one of the fixed routes writes no log line: the platform would attach that path, and
  // whatever a caller put in it, to the line. Such requests still show in the request counts by status.
  let known = false
  let response: Response
  try {
    if (url.pathname === '/mcp') {
      known = true
      response = await mcpRequest(request, env, deps, entry)
      entry.status = response.status
      entry.duration_ms = deps.now() - started
      log(await pseudonymLine(entry, env.LOG_PSEUDONYM_KEY))
      return response
    }
    const candidates = ROUTES.filter(r => r.template === url.pathname)
    known = candidates.length > 0
    if (!known) throw new HttpError(404, 'not_found')
    const found = candidates.find(r => r.method === request.method)
    if (!found) throw new HttpError(405, 'method_not_allowed')
    entry.route = `${found.method} ${found.template}`
    accessConfig(env)   // fails closed (503) when any auth setting or binding is missing
    // A first, cheap limit by client address runs before any signature check.
    await rateLimit(env, 'ip:' + (request.headers.get('cf-connecting-ip') ?? 'unknown'))
    if (found.kind === 'operator' && found.write) checkCsrf(request, env.APP_ORIGIN!)
    const scope = found.kind === 'operator' ? await authenticateOperator(request, env, deps) : await authenticateAgent(request, env, deps)
    entry.workspace_id = scope.workspaceId
    entry.agent_id = scope.agentId
    if (found.kind === 'operator') {
      echoWorkspace = scope.workspaceId
      checkWorkspaceBinding(request, scope, `${found.method} ${found.template}`)
    }
    // Operators and each agent have their own key, so an agent cannot use up its operator's allowance.
    await rateLimit(env, scope.agentId ? 'agt:' + scope.agentId : 'op:' + scope.workspaceId)
    const grants = found.kind === 'agent' ? await store.agentGrants(env.LEDGER, scope, scope.agentId!) : null
    if (grants && (!found.tool || !grants.tools.has(found.tool))) throw new HttpError(403, 'forbidden_scope')
    const ctx: Ctx = {request, env, deps, scope, url, requestId, entry, grants}
    const body = await found.handler(ctx)
    if (body === undefined) throw new HttpError(500, 'internal_error')   // never an empty success
    // A repeat of a keyed create is answered 200 with the original result, marked as a replay.
    response = ctx.replayed ? json(200, body, {'idempotent-replay': 'true'})
      : json(found.created || (found.write && found.template === '/api/v1/agents') ? 201 : 200, body)
  } catch (error) {
    const e = toHttpError(error)
    entry.error = e.code
    if (error instanceof Suspended) entry.detail = error.detail
    const extra: Record<string, string> = e.status === 429 ? {'retry-after': '60'} : e.status === 405 ? {allow: url.pathname === '/mcp' ? 'POST' : 'GET, POST, PUT, PATCH'} : {}
    response = json(e.status, errorBody(e), extra)
  }
  if (echoWorkspace) response.headers.set(WORKSPACE_HEADER, echoWorkspace)
  entry.status = response.status
  entry.duration_ms = deps.now() - started
  if (known) log(await pseudonymLine(entry, env.LOG_PSEUDONYM_KEY))
  return response
}

// The Cache API holds public chain reads for 30 s, keyed by chain and address. Best effort: a failure is a miss.
const workerCache: observe.ReadCache = {
  async get(key) {
    const hit = await caches.default.match(new Request('https://chain-cache.invalid/' + key))
    return hit ? await hit.json() as observe.CachedRead : null
  },
  async put(key, value) {
    await caches.default.put(new Request('https://chain-cache.invalid/' + key),
      new Response(JSON.stringify(value), {headers: {'content-type': 'application/json', 'cache-control': `max-age=${observe.CACHE_TTL_MS / 1000}`}}))
  }
}

// Daily asset verification, for a cron trigger. No trigger is configured yet: adding one is part of P8.
// It never promotes an asset; promotion is an owner step after the gated live check (P6B).
export async function scheduledVerification(env: AppEnv, deps: Deps, log: Logger = console.log) {
  const endpoint = rpcEndpoint(env.CHAIN_RPC_URL)
  if (!endpoint) return null
  let requests = 0
  const reserve = endpoint.sourceId === 'public_rpc' ? () => reserveRpc({ledger: env.LEDGER, control: env.CONTROL}, endpoint.sourceId, 'asset_verification', deps.now()) : undefined
  const reader = new RpcChainReader({url: endpoint.url, fetch: deps.chainFetch ?? deps.fetch, onRequest: () => { requests++ }, reserve}, endpoint.sourceId)
  let report
  try { report = await observe.verifyAssets(env.LEDGER, reader, deps.now()) } catch (error) {
    if (!(error instanceof RpcBudgetError)) throw error
    log(logLine({request_id: crypto.randomUUID(), route: 'scheduled asset-verification', status: 200, rpc: 'rpc_budget', rpc_requests: requests}))
    return null
  }
  log(logLine({request_id: crypto.randomUUID(), route: 'scheduled asset-verification', status: 200, rpc: report.status, rpc_requests: requests}))
  return report
}

export default {
  fetch: (request: Request, env: AppEnv) => handle(request, env, {fetch: (input, init) => fetch(input, init), now: () => Date.now(),
    chainFetch: (input, init) => fetch(input, init), cache: workerCache}),
  scheduled: (_controller: ScheduledController, env: AppEnv, ctx: ExecutionContext) => {
    ctx.waitUntil(scheduledVerification(env, {fetch: (input, init) => fetch(input, init), now: () => Date.now()}))
  }
}
