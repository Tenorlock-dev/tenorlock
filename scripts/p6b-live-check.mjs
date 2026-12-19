// P6B live verification against the public Robinhood Chain Testnet. CLOSED: live mode refuses. Each live run
// needed its own approval from the owner, named by a label (D21, D22, D25); labels are opaque here and are only
// compared and recorded.
//
// By default this prints the exact JSON-RPC requests it would send and makes no network request.
// Live mode needs all of:
//   1. --execute
//   2. TENORLOCK_P6B_AUTHORIZATION=<the decision that authorizes the run>; none is open since P6B closed
//   3. --address equal to the pinned fixture address (AUTHORIZED_ADDRESS)
//   4. no earlier record for this authorization in test/fixtures/live/ (a further run needs a separate approval)
//   5. request budget left: MAX_HTTP_REQUESTS covers every P6B run together, so the requests already sent by
//      earlier records are subtracted
// It only ever calls the public Robinhood Chain Testnet RPC, through the same allowlisted reader the app uses,
// and never sends more than the remaining budget, retries and reorg re-reads included. It writes a trimmed record of public chain data to test/fixtures/live/ and nothing else:
// no database, no Worker, no other host.
//
//   node scripts/p6b-live-check.mjs --address 0x…                                  (dry run: prints the plan)
//   (live mode: closed; a future live verification needs a new approval and a change here)
import { writeFileSync, mkdirSync, readdirSync, existsSync, readFileSync } from 'node:fs'
import net from 'node:net'
import dns from 'node:dns'
import { ASSETS } from '../src/core.ts'
import { checkAddress } from '../src/chain/address.ts'
import { keccak256 } from '../src/chain/keccak.ts'
import { PUBLIC_TESTNET_RPC, RpcChainReader, rpcEndpoint } from '../src/chain/reader.ts'

export const AUTHORIZATION = null      // P6B closed at 25 of 36 requests; runs D21, D22 and D25 are spent
export const AUTHORIZED_ADDRESS = '0xe86477122e38e4f9d6F15faabFB0F2e9fB7962de'   // the synthetic fixture address used for every run
export const MAX_HTTP_REQUESTS = 36       // absolute, for every P6B run together
export const BALANCE_SAMPLES = 5          // balance reads, for the clock-skew samples
export const SAMPLE_SPACING_MS = 15_000   // between samples; the two requests of one read run back to back
export const OUT_DIR = 'docs/evidence/p6b-records'   // a local output folder for run records, never committed (live mode is closed, so nothing writes here)

// Connect over IPv4 only, to the first address, with no 250 ms attempt cut-off (found by diagnostic run D24). On the owner's
// machine every connection to the RPC goes through a VPN: a TCP connect takes about 0.7 s, and IPv6 is routed
// into the tunnel but goes nowhere. Node's default IPv4/IPv6 fallback cuts each attempt at 250 ms, so every IPv4
// attempt was abandoned and the last, IPv6, hung until the 10 s connect limit. Only these scripts change this;
// the app runs in a Worker, which connects over Cloudflare's network.
export function connectViaIpv4() {
  const before = {autoSelectFamily: net.getDefaultAutoSelectFamily(), order: dns.getDefaultResultOrder()}
  dns.setDefaultResultOrder('ipv4first')
  net.setDefaultAutoSelectFamily(false)
  return () => { dns.setDefaultResultOrder(before.order); net.setDefaultAutoSelectFamily(before.autoSelectFamily) }
}

// Why a request failed, as specifically as Node says it ("network" alone was not enough to diagnose a failure).
export const failureOf = error => error?.name === 'AbortError' ? 'timeout' : `network${error?.cause?.code ? ': ' + error.cause.code : ''}`

// Every JSON-RPC call the live check makes, in order, grouped by HTTP request. N is the latest block number
// returned by the request before it.
export function planRequests(address) {
  const usdg = ASSETS.find(a => a.kind === 'erc20').contract.toLowerCase()
  const a = checkAddress(address).address.toLowerCase()
  const verification = [
    {step: 'A1 asset verification: chain and head', calls: [['eth_chainId', []], ['eth_getBlockByNumber', ['latest', false]]]},
    {step: 'A2 asset verification: USDG at block N (sent right after A1)', calls: [['eth_getCode', [usdg, 'N']], ['eth_call', [{to: usdg, data: '0x313ce567'}, 'N']],
      ['eth_call', [{to: usdg, data: '0x95d89b41'}, 'N']]]}]
  const read = i => [
    {step: `B${i}.1 balance read ${i}: chain, head and finality tags${i > 1 ? ` (${SAMPLE_SPACING_MS / 1000} s after read ${i - 1})` : ''}`,
      calls: [['eth_chainId', []], ['eth_getBlockByNumber', ['latest', false]], ['eth_getBlockByNumber', ['safe', false]], ['eth_getBlockByNumber', ['finalized', false]]]},
    {step: `B${i}.2 balance read ${i}: both balances pinned at block N (sent right after B${i}.1)`, calls: [['eth_getBlockByNumber', ['N', false]],
      ['eth_getBalance', [a, 'N']], ['eth_call', [{to: usdg, data: '0x70a08231' + '0'.repeat(24) + a.slice(2)}, 'N']]]}]
  return [...verification, ...Array.from({length: BALANCE_SAMPLES}, (_, i) => read(i + 1)).flat()]
}

// Keep only what a regression fixture needs: block number, hash, parent hash and time; the
// code's size and hash instead of the bytecode; scalar results as returned. Response headers are not kept.
export function trimReply(request, text) {
  let reply
  try { reply = JSON.parse(text) } catch { return {unparsed_bytes: text.length} }
  if (!Array.isArray(reply)) return reply && typeof reply === 'object' ? {error: reply.error ?? null} : {unparsed_bytes: text.length}
  const methodOf = id => request.find(c => c.id === id)?.method
  return reply.map(item => {
    if (!item || typeof item !== 'object') return item
    const method = methodOf(item.id), r = item.result
    if (method === 'eth_getBlockByNumber' && r && typeof r === 'object')
      return {...item, result: {number: r.number, hash: r.hash, parentHash: r.parentHash, timestamp: r.timestamp}}
    if (method === 'eth_getCode' && typeof r === 'string' && /^0x[0-9a-fA-F]*$/.test(r) && r.length % 2 === 0) {
      const bytes = Uint8Array.from(Buffer.from(r.slice(2), 'hex'))
      const {result, ...rest} = item
      return {...rest, code_bytes: bytes.length, code_keccak256: '0x' + Buffer.from(keccak256(bytes)).toString('hex')}
    }
    return item
  })
}

// The only path to the network. It counts every request before it is sent and refuses the 37th outright,
// whatever asks for it (a retry, a reorg re-read or a later sample). A refused request never leaves the machine.
export function cappedFetch(realFetch, log, now, max = MAX_HTTP_REQUESTS) {
  const state = {sent: 0, refused: 0}
  const wrapped = async (url, init) => {
    if (url !== PUBLIC_TESTNET_RPC) throw new Error('refused: not the public testnet RPC')
    if (state.sent >= max) { state.refused++; throw new Error('refused: request cap reached') }
    state.sent++
    const request = JSON.parse(init.body)
    const started = now()
    const entry = {n: state.sent, local_sent_at: new Date(started).toISOString(), request}
    log.push(entry)
    try {
      const response = await realFetch(url, init)
      const text = await response.text()
      Object.assign(entry, {ms: now() - started, status: response.status, response: trimReply(request, text)})
      return new Response(text, {status: response.status, headers: {'content-type': response.headers.get('content-type') ?? 'application/json'}})
    } catch (error) {
      Object.assign(entry, {ms: now() - started, failed: failureOf(error)})
      throw error
    }
  }
  return {fetch: wrapped, state}
}

export async function main(argv, env, deps = {}) {
  const fetchImpl = deps.fetch ?? globalThis.fetch
  const sleep = deps.sleep ?? (ms => new Promise(r => setTimeout(r, ms)))
  const now = deps.now ?? Date.now
  const outDir = deps.outDir ?? OUT_DIR
  const authorized = deps.authorizedAddress ?? AUTHORIZED_ADDRESS
  const authorization = deps.authorization === undefined ? AUTHORIZATION : deps.authorization
  const i = argv.indexOf('--address'), address = i >= 0 ? argv[i + 1] : undefined
  if (!address) throw new Error('--address 0x… is required (the pinned fixture address)')
  const plan = planRequests(address)
  const calls = plan.reduce((n, r) => n + r.calls.length, 0)
  if (!argv.includes('--execute')) {
    console.log(`DRY RUN. No request is made. Endpoint: ${PUBLIC_TESTNET_RPC}`)
    for (const r of plan) console.log(`${r.step}\n  ${JSON.stringify(r.calls)}`)
    const used = priorRuns(outDir).reduce((n, r) => n + r.sent, 0)
    console.log(`${plan.length} HTTP requests, ${calls} JSON-RPC calls. Hard cap: ${MAX_HTTP_REQUESTS} HTTP requests for all P6B runs together, retries and reorg re-reads included; ${Math.max(MAX_HTTP_REQUESTS - used, 0)} left.`)
    return {executed: false, requests: plan.length, calls}
  }
  if (authorization === null) throw new Error('Refused: P6B is closed. A future live verification needs a separate authorization')
  if (env.TENORLOCK_P6B_AUTHORIZATION !== authorization) throw new Error(`Refused: set TENORLOCK_P6B_AUTHORIZATION=${authorization}, the decision that authorizes P6B`)
  if (/^0x0{40}$/.test(authorized) || address.toLowerCase() !== authorized.toLowerCase()) throw new Error('Refused: the address is not the fixture address pinned in this script')
  const earlier = priorRuns(outDir)
  if (earlier.some(r => r.authorization === authorization))
    throw new Error(`Refused: ${outDir} already holds a ${authorization} run record. A further live run needs a separate approval`)
  const budget = MAX_HTTP_REQUESTS - earlier.reduce((n, r) => n + r.sent, 0)
  if (budget < 2) throw new Error(`Refused: only ${Math.max(budget, 0)} of the ${MAX_HTTP_REQUESTS} P6B requests are left`)
  console.log(`Request budget for this run: ${budget} (${MAX_HTTP_REQUESTS} in all, ${MAX_HTTP_REQUESTS - budget} sent by earlier runs).`)

  const restoreNetwork = (deps.network ?? connectViaIpv4)()
  const log = []
  const capped = cappedFetch(fetchImpl, log, now, budget)
  const endpoint = rpcEndpoint(PUBLIC_TESTNET_RPC)
  const reader = new RpcChainReader({url: endpoint.url, fetch: capped.fetch, sleep: deps.retrySleep, timeoutMs: deps.timeoutMs}, endpoint.sourceId)
  const results = {verification: null, reads: [], stopped: null}
  const stop = reason => { results.stopped = reason; restoreNetwork?.(); return finish(outDir, log, results, capped.state, env, now, budget) }

  results.verification = await reader.verifyAssets()
  if (capped.state.refused) return stop('request_cap')
  if (results.verification.status !== 'ok') return stop(`verification_${results.verification.status}${results.verification.errorCode ? '_' + results.verification.errorCode : ''}`)
  if (results.verification.assets.some(a => a.outcome !== 'verified')) return stop('verification_mismatch')
  for (let k = 0; k < BALANCE_SAMPLES; k++) {
    if (budget - capped.state.sent < 2) return stop('request_cap')   // not enough budget left for a whole read
    if (k) await sleep(SAMPLE_SPACING_MS)
    const started = log.length
    const read = await reader.readBalances(address, ASSETS)
    // Skew is measured from the attempt that returned the head block, not from the start of the read: a timed-out
    // attempt before it would otherwise add its 3 s to the figure.
    const head = log.slice(started).findLast(e => e.status === 200 && e.request.length === 4)
    const sentMs = head ? Date.parse(head.local_sent_at) : null
    results.reads.push({head_request_sent: head?.local_sent_at ?? null, read,
      block_time_minus_local_s: read.status === 'ok' && sentMs !== null ? Date.parse(read.block.time) / 1000 - Math.floor(sentMs / 1000) : null})
    if (capped.state.refused) return stop('request_cap')
    if (read.status !== 'ok') return stop(`read_${read.status}${read.errorCode ? '_' + read.errorCode : ''}`)
    if (read.assets.some(a => a.status !== 'ok')) return stop('read_asset_mismatch')
  }
  return stop(null)
}

// Every earlier P6B record, with its authorization and the requests it sent. A record that cannot be read
// counts as having used the whole budget, so a damaged file can never free up requests.
export function priorRuns(outDir) {
  if (!existsSync(outDir)) return []
  return readdirSync(outDir).filter(f => /^p6b-.*\.json$/.test(f)).map(f => {
    try {
      const r = JSON.parse(readFileSync(`${outDir}/${f}`, 'utf8'))
      if (typeof r.authorization !== 'string' || !Number.isInteger(r.http_requests_sent) || r.http_requests_sent < 0) throw new Error('shape')
      return {file: f, authorization: r.authorization, sent: r.http_requests_sent}
    } catch { return {file: f, authorization: null, sent: MAX_HTTP_REQUESTS} }
  })
}

function finish(outDir, log, results, state, env, now, budget) {
  const day = new Date(now()).toISOString().slice(0, 10)
  mkdirSync(outDir, {recursive: true})
  const path = `${outDir}/p6b-${day}-${env.TENORLOCK_P6B_AUTHORIZATION}.json`
  const record = {authorization: env.TENORLOCK_P6B_AUTHORIZATION, endpoint: PUBLIC_TESTNET_RPC, max_http_requests: MAX_HTTP_REQUESTS, budget_this_run: budget,
    http_requests_sent: state.sent, http_requests_refused: state.refused, stopped: results.stopped, results, exchanges: log}
  writeFileSync(path, JSON.stringify(record, (k, v) => typeof v === 'bigint' ? String(v) : v, 2) + '\n')
  console.log(`Wrote ${path}: ${state.sent} HTTP requests sent (budget ${budget}), ${state.refused} refused, stopped: ${results.stopped ?? 'no, completed'}.`)
  return {executed: true, path, requests: state.sent, refused: state.refused, stopped: results.stopped}
}

if (import.meta.url === `file://${process.argv[1]}`) main(process.argv.slice(2), process.env).catch(e => { console.error(e.message); process.exit(1) })
