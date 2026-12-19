// Handcrafted JSON-RPC fixtures for the chain reader (P6A, D20). Everything here is synthetic: invented
// addresses, block hashes, times and balances. No response was recorded from a real node, and nothing here
// shows that the Robinhood Chain RPC supports the "safe" or "finalized" tags. Only the live check (P6B) can.
//
// fakeRpc() returns a fetch that answers JSON-RPC batches from an in-memory chain. Switches let a test inject
// each failure the reader must handle: timeouts, HTTP statuses, rate limits, a wrong chain, missing code,
// wrong decimals or symbol, oversized values, malformed replies and reorgs.
import { createHash } from 'node:crypto'
import { USDG } from './app-world.mjs'

export const USDG_CONTRACT = USDG.split(':').at(-1).toLowerCase()
export const word = n => '0x' + BigInt(n).toString(16).padStart(64, '0')
export const quantity = n => '0x' + BigInt(n).toString(16)
export const abiString = s => {
  const hex = Buffer.from(s, 'utf8').toString('hex')
  return '0x' + word(32).slice(2) + word(hex.length / 2).slice(2) + hex.padEnd(Math.ceil(hex.length / 64) * 64 || 0, '0')
}
export const blockHash = (n, fork = 'a') => '0x' + createHash('sha256').update(`synthetic-${fork}-${n}`).digest('hex')

export function fakeRpc(options = {}) {
  const state = {
    chainId: '0xb626',
    head: 1_000_000n,                         // block number of "latest"
    headTime: options.headTime ?? 0,          // seconds since epoch, set by the test from its clock
    fork: 'a',                                // the hash family; a reorg changes it
    safeLag: 40n, finalLag: 4000n,            // safe = head - 40, finalized = head - 4000
    tags: {safe: true, finalized: true},      // unsupported tags answer with an error
    balances: new Map(),                      // lower-case address -> {eth: bigint, usdg: bigint}
    code: true, decimals: 6n, symbol: 'USDG',
    http: [],                                 // statuses to answer before normal replies, e.g. [503, 503]
    hang: 0,                                  // this many requests never answer (they time out)
    override: null,                           // (calls, n) => raw Response | undefined, for malformed replies
    perCall: null,                            // (call) => {result} | {error} | undefined, per JSON-RPC call
    pinnedForkOnce: null,                     // the hash family the pinned block reports on the next request 2
    ...options.state
  }
  const requests = []
  const blockAt = (n, fork = state.fork) => ({number: quantity(n), hash: blockHash(n, fork), timestamp: quantity(state.headTime - Number(state.head - n)),
    parentHash: blockHash(n - 1n, fork), transactions: []})
  const answer = call => {
    const custom = state.perCall?.(call)
    if (custom !== undefined) return custom
    const [a, b] = call.params
    switch (call.method) {
      case 'eth_chainId': return {result: state.chainId}
      case 'eth_blockNumber': return {result: quantity(state.head)}
      case 'eth_getBlockByNumber': {
        if (a === 'latest') return {result: blockAt(state.head)}
        if (a === 'safe' || a === 'finalized') return state.tags[a] ? {result: blockAt(state.head - (a === 'safe' ? state.safeLag : state.finalLag))}
          : {error: {code: -32602, message: `invalid block tag ${a}`}}
        const n = BigInt(a)
        if (n > state.head) return {result: null}
        const fork = state.pinnedForkOnce ?? state.fork
        if (state.pinnedForkOnce !== null && state.pinnedForkOnce !== undefined) state.pinnedForkOnce = null
        return {result: blockAt(n, fork)}
      }
      case 'eth_getBalance': return {result: quantity(state.balances.get(a)?.eth ?? 0n)}
      case 'eth_getCode': return {result: state.code ? '0x6080604052' : '0x'}
      case 'eth_call': {
        if (a.to !== USDG_CONTRACT || !state.code) return {result: '0x'}
        if (a.data === '0x313ce567') return {result: word(state.decimals)}
        if (a.data === '0x95d89b41') return {result: abiString(state.symbol)}
        if (a.data.startsWith('0x70a08231')) return {result: word(state.balances.get('0x' + a.data.slice(-40))?.usdg ?? 0n)}
        return {error: {code: 3, message: 'execution reverted'}}
      }
      default: return {error: {code: -32601, message: 'method not found'}}
    }
  }
  const fetch = async (url, init) => {
    const calls = JSON.parse(init.body)
    requests.push({url, method: init.method, headers: Object.fromEntries(new Headers(init.headers)), redirect: init.redirect, calls})
    if (state.hang > 0) {
      state.hang--
      return new Promise((_, reject) => init.signal.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError'))))
    }
    if (state.http.length) {
      const status = state.http.shift()
      return new Response(status === 301 ? '' : '{"error":"synthetic"}', {status, headers: status === 301 ? {location: 'https://elsewhere.example/'} : {}})
    }
    const custom = state.override?.(calls, requests.length)
    if (custom) return custom
    const reply = calls.map(c => ({jsonrpc: '2.0', id: c.id, ...answer(c)}))
    return new Response(JSON.stringify(reply), {headers: {'content-type': 'application/json'}})
  }
  return {fetch, state, requests, methods: () => requests.flatMap(r => r.calls.map(c => c.method))}
}

// A test-only cache with the same contract as the Worker's Cache API wrapper.
export function memoryCache() {
  const map = new Map()
  return {map, async get(key) { return map.get(key) ?? null }, async put(key, value) { map.set(key, structuredClone(value)) }}
}
