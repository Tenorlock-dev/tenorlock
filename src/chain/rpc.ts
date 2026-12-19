// A minimal JSON-RPC 2.0 batch client for read-only calls (MVP-PLAN §7, §10). It replaces viem: the reader
// needs six methods, and a hand-written client keeps the module dependency-free and small (D20).
//
// - One POST per batch. A batch is one subrequest.
// - Timeout of 3 s per attempt. At most 2 retries with jitter, only after a timeout, a network error or a 5xx.
//   A 429 is never retried: retrying a rate limit makes it worse.
// - Redirects are refused, so a response cannot come from a host other than the configured one.
// - No credentials, cookies or keys are sent (a Worker's fetch carries none). The body holds only method names
//   and public parameters.
// - The reply is size-capped and checked strictly: an array, one answer per request id, each with exactly one
//   of result or error.
export type RpcCall = { method: string, params: unknown[] }
export type RpcAnswer = { ok: true, result: unknown } | { ok: false, code: number, message: string }
export type RpcFailure = 'rpc_unavailable' | 'rpc_rate_limited' | 'rpc_invalid_response'
export class RpcError extends Error {
  readonly code: RpcFailure
  readonly detail: string
  constructor(code: RpcFailure, detail: string) { super(`${code}: ${detail}`); this.code = code; this.detail = detail }
}
export type Transport = {
  url: string
  fetch: typeof fetch
  timeoutMs?: number                    // default 3000
  retries?: number                      // default 2
  sleep?: (ms: number) => Promise<void>
  random?: () => number
  maxBytes?: number                     // default 65,536
  onRequest?: () => void                // counts subrequests
  // Called before every attempt, retries included. It throws RpcBudgetError to refuse; then nothing is sent and
  // nothing is retried (src/app/budget.ts). Any other error from it is treated the same way: fail closed.
  reserve?: () => Promise<void>
}
// A refused or failed reservation. Deliberately not an RpcError: it is never retried, never stored as a chain
// outcome, and the caller treats the read as not attempted.
export class RpcBudgetError extends Error {
  readonly reason: string
  constructor(reason: string) { super(`rpc_budget: ${reason}`); this.reason = reason }
}
export const RATE_LIMIT_CODES = new Set([-32005, -32090, 429])
export const DEFAULT_TIMEOUT_MS = 3000   // per attempt (MVP-PLAN §10)
export const DEFAULT_RETRIES = 2

export async function rpcBatch(t: Transport, calls: RpcCall[]): Promise<RpcAnswer[]> {
  const body = JSON.stringify(calls.map((c, i) => ({jsonrpc: '2.0', id: i + 1, method: c.method, params: c.params})))
  const retries = t.retries ?? DEFAULT_RETRIES
  const sleep = t.sleep ?? (ms => new Promise(r => setTimeout(r, ms)))
  const random = t.random ?? Math.random
  let last: RpcError = new RpcError('rpc_unavailable', 'no attempt')
  for (let attempt = 0; attempt <= retries; attempt++) {
    if (attempt > 0) await sleep(Math.round(100 * attempt + random() * 200))
    try {
      return parseReply(await post(t, body), calls.length)
    } catch (error) {
      if (!(error instanceof RpcError)) throw error
      last = error
      if (error.code !== 'rpc_unavailable' || error.detail === 'http_4xx') break   // only transient failures are retried
    }
  }
  throw last
}

async function post(t: Transport, body: string): Promise<string> {
  if (t.reserve) {
    try { await t.reserve() } catch (error) { throw error instanceof RpcBudgetError ? error : new RpcBudgetError('accounting_failed') }
  }
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), t.timeoutMs ?? DEFAULT_TIMEOUT_MS)
  t.onRequest?.()
  try {
    let response: Response
    try {
      response = await t.fetch(t.url, {method: 'POST', body, redirect: 'manual', signal: controller.signal,
        headers: {'content-type': 'application/json', accept: 'application/json'}})
    } catch {
      throw new RpcError('rpc_unavailable', controller.signal.aborted ? 'timeout' : 'network')
    }
    if (response.status === 429) throw new RpcError('rpc_rate_limited', 'http_429')
    if (response.status >= 500) throw new RpcError('rpc_unavailable', 'http_5xx')
    if (response.status !== 200) throw new RpcError('rpc_unavailable', 'http_4xx')   // includes 3xx: redirects are refused
    return await readCapped(response, t.maxBytes ?? 65_536, controller)
  } finally {
    clearTimeout(timer)
  }
}

async function readCapped(response: Response, max: number, controller: AbortController): Promise<string> {
  const declared = Number(response.headers.get('content-length'))
  if (Number.isFinite(declared) && declared > max) throw new RpcError('rpc_invalid_response', 'too_large')
  if (!response.body) return ''
  const reader = response.body.getReader()
  const parts: Uint8Array[] = []
  let size = 0
  try {
    for (;;) {
      const {done, value} = await reader.read()
      if (done) break
      size += value.byteLength
      if (size > max) { controller.abort(); throw new RpcError('rpc_invalid_response', 'too_large') }
      parts.push(value)
    }
  } catch (error) {
    if (error instanceof RpcError) throw error
    throw new RpcError('rpc_unavailable', controller.signal.aborted ? 'timeout' : 'network')
  }
  const all = new Uint8Array(size)
  let off = 0
  for (const p of parts) { all.set(p, off); off += p.byteLength }
  try { return new TextDecoder('utf-8', {fatal: true}).decode(all) } catch { throw new RpcError('rpc_invalid_response', 'not_utf8') }
}

function parseReply(text: string, n: number): RpcAnswer[] {
  let data: unknown
  try { data = JSON.parse(text) } catch { throw new RpcError('rpc_invalid_response', 'not_json') }
  // A single error object for the whole batch: the server refused the batch (rate limit or batch not allowed).
  if (data && typeof data === 'object' && !Array.isArray(data)) {
    const e = (data as {error?: {code?: unknown}}).error
    if (e && typeof e === 'object' && RATE_LIMIT_CODES.has(e.code as number)) throw new RpcError('rpc_rate_limited', 'batch_error')
    throw new RpcError('rpc_invalid_response', 'not_array')
  }
  if (!Array.isArray(data) || data.length !== n) throw new RpcError('rpc_invalid_response', 'batch_shape')
  const out: (RpcAnswer | undefined)[] = new Array(n)
  for (const item of data) {
    if (!item || typeof item !== 'object' || (item as {jsonrpc?: unknown}).jsonrpc !== '2.0') throw new RpcError('rpc_invalid_response', 'item_shape')
    const {id} = item as {id?: unknown}
    if (!Number.isInteger(id) || (id as number) < 1 || (id as number) > n || out[(id as number) - 1]) throw new RpcError('rpc_invalid_response', 'item_id')
    const hasResult = Object.hasOwn(item, 'result'), hasError = Object.hasOwn(item, 'error')
    if (hasResult === hasError) throw new RpcError('rpc_invalid_response', 'item_shape')
    if (hasResult) out[(id as number) - 1] = {ok: true, result: (item as {result: unknown}).result}
    else {
      const e = (item as {error: unknown}).error as {code?: unknown, message?: unknown}
      if (!e || typeof e !== 'object' || !Number.isInteger(e.code)) throw new RpcError('rpc_invalid_response', 'error_shape')
      out[(id as number) - 1] = {ok: false, code: e.code as number, message: typeof e.message === 'string' ? e.message.slice(0, 200) : ''}
    }
  }
  return out as RpcAnswer[]
}
