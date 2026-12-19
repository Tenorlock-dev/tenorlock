// P6B diagnostic (P6B is closed: live mode refuses). Labels such as D23 and D24 name the private approval of each
// live run; they are opaque here and are only compared and recorded. Finds out why the script's first request gets no answer within 3 s
// while a curl request with only eth_chainId answered in 1.35 s (run D23).
//
// It sends exactly two requests, one after the other, with Node's fetch, no retry and a 20 s limit each:
//   R1  the script's exact first request: eth_chainId + eth_getBlockByNumber("latest", false)
//   R2  eth_chainId alone, the body curl sent under D23
// For each it records the time to the response headers, the time to the full body, the HTTP status, the
// body size and the response's encoding. It keeps only the chain ID and the block's number, hash, parent hash
// and timestamp. No address is sent. Dry run by default; live mode needs TENORLOCK_P6B_AUTHORIZATION=D24 and
// enough of the shared 36-request P6B budget, and writes its record next to the run records so it is counted.
//
//   node scripts/p6b-diagnose.mjs
//   TENORLOCK_P6B_AUTHORIZATION=D24 node scripts/p6b-diagnose.mjs --execute
import { writeFileSync, mkdirSync } from 'node:fs'
import { PUBLIC_TESTNET_RPC } from '../src/chain/reader.ts'
import { MAX_HTTP_REQUESTS, OUT_DIR, priorRuns, trimReply, failureOf } from './p6b-live-check.mjs'

export const AUTHORIZATION = null      // run D24 is spent and P6B is closed
export const LIMIT_MS = 20_000
export const REQUESTS = [
  {name: 'R1 script first request (chainId + latest block)', calls: [['eth_chainId', []], ['eth_getBlockByNumber', ['latest', false]]]},
  {name: 'R2 eth_chainId alone (the D23 curl body)', calls: [['eth_chainId', []]]},
]
const body = calls => JSON.stringify(calls.map(([method, params], i) => ({jsonrpc: '2.0', id: i + 1, method, params})))

async function timed(fetchImpl, now, calls, limitMs) {
  const started = now()
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), limitMs)
  const out = {}
  try {
    const response = await fetchImpl(PUBLIC_TESTNET_RPC, {method: 'POST', body: body(calls), redirect: 'manual', signal: controller.signal,
      headers: {'content-type': 'application/json', accept: 'application/json'}})
    out.headers_ms = now() - started
    out.status = response.status
    out.content_encoding = response.headers.get('content-encoding')
    out.content_length = response.headers.get('content-length')
    const text = await response.text()
    out.body_ms = now() - started
    out.body_bytes = Buffer.byteLength(text)
    out.response = trimReply(JSON.parse(body(calls)), text)
  } catch (error) {
    out.failed = controller.signal.aborted ? `no answer within ${limitMs / 1000} s` : failureOf(error)
    out.failed_after_ms = now() - started
    if (out.headers_ms !== undefined) out.failed_phase = 'body'
    else out.failed_phase = 'before headers'
  } finally {
    clearTimeout(timer)
  }
  return out
}

export async function main(argv, env, deps = {}) {
  const fetchImpl = deps.fetch ?? globalThis.fetch
  const now = deps.now ?? Date.now
  const outDir = deps.outDir ?? OUT_DIR
  const limitMs = deps.limitMs ?? LIMIT_MS
  if (!argv.includes('--execute')) {
    console.log(`DRY RUN. No request is made. Endpoint: ${PUBLIC_TESTNET_RPC}`)
    for (const r of REQUESTS) console.log(`${r.name}\n  ${body(r.calls)}`)
    console.log(`${REQUESTS.length} HTTP requests, no retry, ${LIMIT_MS / 1000} s limit each.`)
    return {executed: false, requests: REQUESTS.length}
  }
  const authorization = deps.authorization === undefined ? AUTHORIZATION : deps.authorization
  if (authorization === null) throw new Error('Refused: P6B is closed')
  if (env.TENORLOCK_P6B_AUTHORIZATION !== authorization) throw new Error(`Refused: set TENORLOCK_P6B_AUTHORIZATION=${authorization}`)
  const earlier = priorRuns(outDir)
  if (earlier.some(r => r.authorization === authorization)) throw new Error(`Refused: a ${authorization} record already exists`)
  const left = MAX_HTTP_REQUESTS - earlier.reduce((n, r) => n + r.sent, 0)
  if (left < REQUESTS.length) throw new Error(`Refused: only ${Math.max(left, 0)} of the ${MAX_HTTP_REQUESTS} P6B requests are left`)
  const results = []
  for (const r of REQUESTS) {
    const local_sent_at = new Date(now()).toISOString()
    results.push({name: r.name, local_sent_at, ...await timed(fetchImpl, now, r.calls, limitMs)})
  }
  mkdirSync(outDir, {recursive: true})
  const path = `${outDir}/p6b-${new Date(now()).toISOString().slice(0, 10)}-${authorization}-diagnostic.json`
  writeFileSync(path, JSON.stringify({authorization, kind: 'diagnostic, Node fetch', endpoint: PUBLIC_TESTNET_RPC,
    http_requests_sent: REQUESTS.length, node: process.version, results}, null, 2) + '\n')
  for (const r of results) console.log(`${r.name}: ${r.failed ? `${r.failed} (${r.failed_phase}, ${r.failed_after_ms} ms)` :
    `HTTP ${r.status}, headers ${r.headers_ms} ms, body ${r.body_ms} ms, ${r.body_bytes} bytes, encoding ${r.content_encoding ?? 'none'}`}`)
  console.log(`Wrote ${path}.`)
  return {executed: true, path, results}
}

if (import.meta.url === `file://${process.argv[1]}`) main(process.argv.slice(2), process.env).catch(e => { console.error(e.message); process.exit(1) })
