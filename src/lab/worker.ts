// The public holder lab Worker (tenorlock-holder-lab). It proves that a visitor controls a wallet holding at least
// the configured amount of the token, and then lets that browser load the gated lab features for a while.
//
// Routes (fixed paths; no address, signature or nonce ever appears in a URL):
//   POST /api/lab/challenge  {address, turnstile}   -> 200 {outcome: "challenge", message}
//   POST /api/lab/verify     {message, signature}   -> 200 {outcome: "holder"} and the pass cookie, or a refusal
//   POST /api/lab/signout                           -> 200 {outcome: "signed_out"}, cookie cleared
//   GET  /premium and /premium/*                    -> the gated file with a valid pass; 404 otherwise
// Paths are canonicalized before routing (each segment decoded once, repeated slashes collapsed, lower case), so
// no spelling of /premium reaches the static files unchecked. A raw path with an encoded slash or backslash, a
// backslash, a double slash, a double encoding or a bad escape is refused with 404.
// Every reply body is {"outcome": "<code>"} (plus the message on a challenge). "could_not_check" (503) and
// "below_threshold" (403) are always distinct. HOLDER_UNLOCK off turns the holder routes off and leaves the free
// simulator (static files) untouched.
//
// Verify order: parse the message, look up the nonce, check the signature, consume the nonce, reserve a pass slot
// for the day, reserve RPC, read the balance, then mint. A bad signature never consumes a nonce; a refused slot
// costs no RPC; a failed or low read gives the slot back.
//
// Logs: one line per request with the route, status and outcome codes only. Never an address, signature,
// message, nonce, IP, cookie or the RPC URL.
import { parseMessage, SiweError } from '../siwe.ts'
import { checkAddress } from '../chain/address.ts'
import type { Transport } from '../chain/rpc.ts'
import { labConfig, holderUnlockOn, LabConfigError, type LabConfig, type LabSettings } from './config.ts'
import { signatureParts, type SignatureVerifier } from './verifier.ts'
import { issueChallenge, nonceState, consumeNonce, purgeExpired, type PurgeCounts } from './challenge.ts'
import { recordCleanupSuccess, recordCleanupFailure, readCleanupStatus, cleanupHealth, type CleanupStatus } from './health.ts'
import { turnstileOk, LOCAL_STUB_TOKEN } from './turnstile.ts'
import { withSecurityHeaders } from './headers.ts'
import { reserveIssue, releaseIssue, rpcReservation, utcDay } from './limits.ts'
import { readHolderBalance } from './holder.ts'
import { addressKey, mintPass, verifyPass, passCookie, clearPassCookie, readPassCookie } from './pass.ts'

// The lab's bindings, typed here: the generated worker-configuration.d.ts describes the public site Worker only.
export type LabRateLimiter = { limit(options: {key: string}): Promise<{success: boolean}> }
export type LabEnv = LabSettings & {
  LAB?: D1Database
  ASSETS?: Fetcher
  LAB_RATE_LIMIT?: LabRateLimiter
}
export type LabDeps = {
  verifier: SignatureVerifier
  rpcFetch?: typeof fetch
  turnstileFetch?: typeof fetch
  now?: () => number
  log?: (line: string) => void
  rpcSleep?: (ms: number) => Promise<void>
}
export type Outcome = 'challenge' | 'holder' | 'below_threshold' | 'could_not_check' | 'invalid_message' | 'invalid_signature' |
  'expired' | 'replayed' | 'limit' | 'rate_limited' | 'unlock_off' | 'unavailable' | 'turnstile_failed' | 'bad_request' | 'not_found' |
  'method_not_allowed' | 'unsupported_media_type' | 'too_large' | 'forbidden_origin' | 'signed_out' | 'available'

const MAX_BODY = 4096
const ROUTES: Record<string, 'POST' | 'GET'> = {'/api/lab/status': 'GET', '/api/lab/challenge': 'POST', '/api/lab/verify': 'POST', '/api/lab/signout': 'POST'}

class Refusal extends Error {
  status: number
  outcome: Outcome
  reason: string | null
  constructor(status: number, outcome: Outcome, reason: string | null = null) { super(outcome); this.status = status; this.outcome = outcome; this.reason = reason }
}

const json = (status: number, body: Record<string, string>, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), {status, headers: {'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store',
    'x-content-type-options': 'nosniff', ...headers}})

function settings(env: LabEnv): LabConfig {
  try { return labConfig(env) } catch (error) {
    if (error instanceof LabConfigError) throw new Refusal(503, 'unavailable', 'config')
    throw error
  }
}

async function readJson(request: Request, origin: string): Promise<Record<string, unknown>> {
  if (request.headers.get('origin') !== origin) throw new Refusal(403, 'forbidden_origin')
  const type = request.headers.get('content-type') ?? ''
  if (!/^application\/json(\s*;|$)/i.test(type)) throw new Refusal(415, 'unsupported_media_type')
  const bytes = await readCappedBody(request)
  let data: unknown
  try { data = JSON.parse(new TextDecoder('utf-8', {fatal: true}).decode(bytes)) } catch { throw new Refusal(400, 'bad_request') }
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Refusal(400, 'bad_request')
  return data as Record<string, unknown>
}

// The body, read as a stream and abandoned as soon as it passes MAX_BODY, whether or not a length was declared.
async function readCappedBody(request: Request): Promise<Uint8Array> {
  const declared = Number(request.headers.get('content-length'))
  if (Number.isFinite(declared) && declared > MAX_BODY) throw new Refusal(413, 'too_large')
  if (!request.body) return new Uint8Array(0)
  const reader = request.body.getReader()
  const parts: Uint8Array[] = []
  let size = 0
  for (;;) {
    let chunk: ReadableStreamReadResult<Uint8Array>
    try { chunk = await reader.read() } catch { throw new Refusal(400, 'bad_request', 'body') }
    if (chunk.done) break
    size += chunk.value.byteLength
    if (size > MAX_BODY) {
      try { await reader.cancel() } catch { /* already closed */ }
      throw new Refusal(413, 'too_large')
    }
    parts.push(chunk.value)
  }
  const all = new Uint8Array(size)
  let offset = 0
  for (const part of parts) { all.set(part, offset); offset += part.byteLength }
  return all
}

// One request per IP per window for each route, through the lab's rate-limit binding. Missing or failing: refuse.
async function rateLimit(request: Request, env: LabEnv, prefix: 'lab' | 'lab-verify'): Promise<void> {
  if (!env.LAB_RATE_LIMIT) throw new Refusal(503, 'unavailable', 'no_rate_limit')
  const ip = request.headers.get('cf-connecting-ip') ?? 'unknown'
  let allowed = false
  try { allowed = (await env.LAB_RATE_LIMIT.limit({key: `${prefix}:${ip}`})).success } catch { throw new Refusal(503, 'unavailable', 'rate_limit') }
  // Its own outcome, so the page never words an IP limit as the per-account daily pass limit ('limit').
  if (!allowed) throw new Refusal(429, 'rate_limited', 'ip')
}

// The routing form of a raw URL path, or null when the path must be refused (404). Each segment is decoded once;
// a segment that fails to decode, or that still holds an escape after decoding (double encoding), is refused, as
// is any encoded slash or backslash, a literal backslash or an empty segment (a double slash).
export function canonicalPath(raw: string): string | null {
  if (!raw.startsWith('/') || /%2f|%5c|\\|\/\//i.test(raw)) return null
  const segments = raw.slice(1).split('/')
  const decoded: string[] = []
  for (const segment of segments) {
    let text: string
    try { text = decodeURIComponent(segment) } catch { return null }
    if (/[%\/\\]/.test(text) || /[\u0000-\u001f\u007f]/.test(text)) return null
    decoded.push(text)
  }
  return '/' + decoded.join('/').toLowerCase()
}
const isPremium = (path: string): boolean => path === '/premium' || path.startsWith('/premium/')

function database(env: LabEnv): D1Database {
  if (!env.LAB) throw new Refusal(503, 'unavailable', 'no_database')
  return env.LAB
}

// The runtime's fetch, always called as a plain function: on the Workers runtime, a fetch stored on another object
// and called as its method throws "Illegal invocation".
const globalFetch: typeof fetch = (input, init) => fetch(input, init)
const LOCAL_REQUEST_HOSTS: readonly string[] = ['localhost', '127.0.0.1']

export function createLabWorker(deps: LabDeps) {
  const now = deps.now ?? (() => Date.now())
  const log = deps.log ?? (line => console.log(line))

  async function challenge(request: Request, env: LabEnv, config: LabConfig): Promise<Response> {
    const body = await readJson(request, config.origin)
    let address: string
    try { address = checkAddress(body.address, 'address').address.toLowerCase() } catch { throw new Refusal(400, 'bad_request', 'address') }
    await rateLimit(request, env, 'lab')
    // The local stub also needs the request itself to be served on localhost: a stub configuration that reaches any
    // other host is a misconfiguration and is refused outright.
    if (config.turnstileStub && !LOCAL_REQUEST_HOSTS.includes(new URL(request.url).hostname)) throw new Refusal(503, 'unavailable', 'stub_host')
    const ok = config.turnstileStub ? body.turnstile === LOCAL_STUB_TOKEN
      : await turnstileOk(deps.turnstileFetch ?? globalFetch, {secret: config.turnstileSecret, token: body.turnstile, hostname: config.host})
    if (!ok) throw new Refusal(403, 'turnstile_failed')
    const db = database(env)
    let message: string
    try { message = await issueChallenge(db, config, address, now()) } catch { throw new Refusal(503, 'unavailable', 'database') }
    return json(200, {outcome: 'challenge', message})
  }

  async function verify(request: Request, env: LabEnv, config: LabConfig): Promise<Response> {
    const body = await readJson(request, config.origin)
    // 0. a per-IP limit of its own, before any database read
    await rateLimit(request, env, 'lab-verify')
    const at = now()
    // 1. parse
    if (typeof body.message !== 'string' || typeof body.signature !== 'string') throw new Refusal(400, 'bad_request')
    let fields
    try { fields = parseMessage(config.siwe, body.message, at) } catch (error) {
      if (error instanceof SiweError && error.code === 'expired') throw new Refusal(400, 'expired')
      throw new Refusal(400, 'invalid_message', error instanceof SiweError ? error.code : 'parse')
    }
    const db = database(env)
    // 2. look up the nonce (no write)
    let state
    try { state = await nonceState(db, fields.nonce, at) } catch { throw new Refusal(503, 'unavailable', 'database') }
    if (state === 'expired') throw new Refusal(400, 'expired', 'nonce')
    if (state === 'replayed') throw new Refusal(400, 'replayed')
    // 3. the signature must come from the address the message names
    if (!signatureParts(body.signature)) throw new Refusal(400, 'invalid_signature', 'shape')
    let signer: string | null
    try { signer = await deps.verifier.recoverPersonalSigner(body.message, body.signature) } catch { signer = null }
    const address = fields.address.toLowerCase()
    if (signer === null || signer !== address) throw new Refusal(400, 'invalid_signature')
    // 4. consume the nonce
    let consumed: boolean
    try { consumed = await consumeNonce(db, fields.nonce, at) } catch { throw new Refusal(503, 'unavailable', 'database') }
    if (!consumed) throw new Refusal(400, 'replayed')
    // 5. reserve a pass slot for the day, before any chain read
    const key = await addressKey(config, address)
    const day = utcDay(at)
    let reserved: boolean
    try { reserved = await reserveIssue(db, key, day, config.fanoutPerDay) } catch { throw new Refusal(503, 'unavailable', 'database') }
    if (!reserved) throw new Refusal(429, 'limit', 'fanout')
    // 6 and 7. reserve RPC per attempt, read the balance at a finalized block
    const transport: Transport = {url: config.rpcUrl, fetch: deps.rpcFetch ?? globalFetch, reserve: rpcReservation(db, day, config.rpcDailyCap),
      ...(deps.rpcSleep ? {sleep: deps.rpcSleep} : {})}
    const read = await readHolderBalance(transport, config, address)
    if (read.status !== 'ok' || read.balance < config.threshold) {
      try { await releaseIssue(db, key, day) } catch { /* over-counts: fails safe */ }
      if (read.status !== 'ok') throw new Refusal(503, 'could_not_check', read.reason)
      throw new Refusal(403, 'below_threshold')
    }
    // 8. mint
    const {token} = await mintPass(config, {sub: key, blk: read.block.number, nowMs: at})
    return json(200, {outcome: 'holder'}, {'set-cookie': passCookie(token, config.passTtlS)})
  }

  async function premium(request: Request, env: LabEnv, path: string): Promise<Response> {
    if (!holderUnlockOn(env)) throw new Refusal(404, 'not_found', 'unlock_off')
    const config = settings(env)
    const pass = await verifyPass(config, readPassCookie(request.headers.get('cookie')), now())
    if (!pass || !env.ASSETS) throw new Refusal(404, 'not_found')
    // The asset is fetched by its canonical path, never by the spelling the visitor sent.
    const url = new URL(request.url)
    url.pathname = path
    url.search = ''
    const asset = await env.ASSETS.fetch(new Request(url, {method: request.method, headers: request.headers}))
    const headers = new Headers(asset.headers)
    headers.set('cache-control', 'private, no-store')
    headers.delete('set-cookie')
    return new Response(asset.body, {status: asset.status, headers})
  }

  async function route(request: Request, env: LabEnv, raw: string, path: string | null): Promise<Response> {
    if (path === null) throw new Refusal(404, 'not_found', 'path')
    if (isPremium(path)) {
      if (request.method !== 'GET' && request.method !== 'HEAD') throw new Refusal(405, 'method_not_allowed')
      return premium(request, env, path)
    }
    // API routes match only their exact raw spelling; any other spelling of /api/... is not found.
    const method = raw === path ? ROUTES[path] : undefined
    if (!method) {
      if (path === '/api' || path.startsWith('/api/')) throw new Refusal(404, 'not_found')
      if (env.ASSETS) return env.ASSETS.fetch(request)   // the free simulator: static, no check of any kind
      throw new Refusal(404, 'not_found')
    }
    if (request.method !== method && !(method === 'GET' && request.method === 'HEAD')) throw new Refusal(405, 'method_not_allowed')
    // Whether the holder check can run at all, asked before the page touches a wallet. No body, no cookie, no address.
    if (path === '/api/lab/status') {
      if (!holderUnlockOn(env)) return json(200, {outcome: 'unlock_off'})
      settings(env)
      return json(200, {outcome: 'available'})
    }
    if (path === '/api/lab/signout') {
      if (env.LAB_ORIGIN && request.headers.get('origin') !== env.LAB_ORIGIN) throw new Refusal(403, 'forbidden_origin')
      return json(200, {outcome: 'signed_out'}, {'set-cookie': clearPassCookie()})
    }
    if (!holderUnlockOn(env)) throw new Refusal(503, 'unlock_off')
    const config = settings(env)
    return path === '/api/lab/challenge' ? challenge(request, env, config) : verify(request, env, config)
  }

  return {
    async fetch(request: Request, env: LabEnv): Promise<Response> {
      const raw = new URL(request.url).pathname
      const path = canonicalPath(raw)
      const label = path === null ? 'refused_path' : isPremium(path) ? 'premium' : (raw === path && ROUTES[path] ? path.slice('/api/lab/'.length) : 'other')
      let response: Response, outcome: string, reason: string | null = null
      try {
        response = await route(request, env, raw, path)
        outcome = response.status === 200 ? 'ok' : String(response.status)
      } catch (error) {
        const refusal = error instanceof Refusal ? error : new Refusal(503, 'unavailable', 'unexpected')
        outcome = refusal.outcome
        reason = refusal.reason
        response = refusal.status === 405
          ? json(405, {outcome: 'method_not_allowed'}, {allow: path !== null && (isPremium(path) || ROUTES[path] === 'GET') ? 'GET, HEAD' : 'POST'})
          : json(refusal.status, {outcome: refusal.outcome})
      }
      log(JSON.stringify({lab: label, status: response.status, outcome, reason}))
      return withSecurityHeaders(response)
    },

    // The cron trigger (wrangler.lab.jsonc): deletes expired challenge rows and per-day counts past their retention,
    // whatever the traffic. It needs only the database, not the lab's settings, so it runs even while the holder
    // routes are off. Each run records its result in lab_status (src/lab/health.ts) and logs one line with counts
    // and the cleanup's health, never an identifier. A run counts as a success only once its status row is written.
    // A failure is counted, logged and rethrown so the run shows as failed; the next run deletes whatever this one
    // left, and the lazy purge in issueChallenge stays as a backstop.
    async scheduled(_controller: unknown, env: LabEnv): Promise<void> {
      const at = now()
      let stage: 'no_database' | 'database' | 'status' = 'database'
      let counts: PurgeCounts | null = null
      try {
        if (!env.LAB) { stage = 'no_database'; throw new Error('no_database') }
        // The purge runs first, so the monitoring table can never hold the retention deletes back.
        counts = await purgeExpired(env.LAB, at)
        stage = 'status'
        const previous = await readCleanupStatus(env.LAB)
        await recordCleanupSuccess(env.LAB, at)
        const since = previous?.last_success_at ?? null
        log(JSON.stringify({lab: 'cleanup', outcome: 'ok', ...counts, health: 'ok',
          since_last_success_s: since === null ? null : Math.max(0, Math.floor((at - since) / 1000))}))
      } catch {
        let status: CleanupStatus | null = null
        if (env.LAB) try { status = await recordCleanupFailure(env.LAB, at) } catch { /* the database is down: nothing to count */ }
        const health = status ? cleanupHealth(status, at) : {health: 'unknown', last_success_age_s: null, consecutive_failures: null}
        // The counts of a purge that finished are kept even when its success could not be recorded; a purge that did
        // not finish has none to report (null, never a partial count or a zero).
        log(JSON.stringify({lab: 'cleanup', outcome: 'failed', reason: stage, challenges: counts?.challenges ?? null,
          issues: counts?.issues ?? null, spend: counts?.spend ?? null, ...health}))
        throw new Error('lab cleanup failed')
      }
    }
  }
}
