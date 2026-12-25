// The transfers of one token out of one address, between two moments. The caller passes the network access, as in balance.ts.
//
//   1. the chain ID and the newest block, with the two finality tags
//   2. the first and the last block of the time asked about, by a search over block times
//   3. the Transfer events of this contract from this address, in steps as large as the endpoint allows
//   4. the block of every event found, and the newest block once more: all of it has to belong to one chain
//
// The answer says which blocks were read. If an endpoint refuses, limits or cuts a list, the steps get smaller; if that does not
// help either, the range that was read ends earlier and `stopped` says why. A range that was not read is never an empty one.
// Coins that are not a token leave no event, so this file cannot say anything about them.
import { RATE_LIMIT_CODES, RpcError, rpcBatch, type RpcAnswer, type RpcCall, type RpcFailure, type Transport } from './rpc.ts'
import type { Settledness } from './balance.ts'

export const TRANSFER = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef'      // Transfer(address,address,uint256)
// Some endpoints cut a long list without a word, at a round number. So a list of exactly 50, 100, 150 and so on, or of 1000 and more, is
// asked for again in smaller steps. A single block cannot be asked in smaller steps: its list is used, and maybe_cut names the block.
export const maybeCut = (length: number) => length >= 1000 || length > 0 && length % 50 === 0
export const MOST_TRANSFERS = 500, MOST_REQUESTS = 60, STEPS_AT_ONCE = 10
export type Transfer = {tx: string, log: number, block: string, hash: string, time: string, to: string, amount: string, finality: Settledness}
export type Stopped = 'too_many' | 'steps_too_small' | 'own_request_limit' | 'too_slow' | RpcFailure
export type TransfersRead =
  // zero, own: events without an amount, and transfers to the same address. Nothing left the wallet, so they are only counted.
  // there: is the block that the caller named on this same chain? null: none was named, or it could not be seen.
  | {status: 'ok', from: {block: string, time: string}, to: {block: string, time: string}, head: {number: string, hash: string, time: string}, complete: boolean, stopped: Stopped | null, transfers: Transfer[], zero: number, own: number, maybe_cut: {block: string, time: string}[], there: boolean | null}
  | {status: 'empty', head: {number: string, hash: string, time: string}}      // no block lies between the two moments
  | {status: 'chain_mismatch'}
  | {status: 'unavailable', errorCode: RpcFailure | 'block_replaced' | 'history_missing' | 'steps_too_small' | 'too_many' | 'own_request_limit' | 'too_slow'}

type Head = {number: bigint, hash: string, time: number}
const invalid = (what: string) => new RpcError('rpc_invalid_response', what)
const hex = (n: bigint) => '0x' + n.toString(16), iso = (s: number) => new Date(s * 1000).toISOString().replace('.000Z', 'Z')
const isHash = (v: unknown): v is string => typeof v === 'string' && /^0x[0-9a-f]{64}$/i.test(v)
const limited = (a: RpcAnswer) => !a.ok && RATE_LIMIT_CODES.has(a.code), small = (v: unknown) => typeof v === 'string' ? v.toLowerCase() : ''
function whole(v: unknown, what: string): bigint {
  if (typeof v !== 'string' || !/^0x(0|[1-9a-f][0-9a-f]{0,15})$/i.test(v)) throw invalid(what)
  return BigInt(v)
}
function headOf(v: unknown, what: string): Head {
  const b = (v ?? {}) as {number?: unknown, hash?: unknown, timestamp?: unknown}, time = whole(b.timestamp, what)
  if (!isHash(b.hash) || time > 253_402_300_799n) throw invalid(what)
  return {number: whole(b.number, what), hash: b.hash.toLowerCase(), time: Number(time)}
}
class Replaced extends Error {}
class Missing extends Error {}       // the endpoint does not know a block that is needed
class Enough extends Error {}
class Slow extends Error {}          // the time that is left is needed for the last step

export async function readTransfers(transport: Transport, chainId: number, address: string, contract: string, from: string, until: string, named: {number: string, hash: string} | null = null, left: (() => number) | null = null): Promise<TransfersRead> {
  if (![address, contract].every(a => /^0x[0-9a-f]{40}$/.test(a))) throw new Error('Invalid address')
  const [first, end] = [from, until].map(t => Date.parse(t) / 1000)               // from `first` on, before `end`
  if (!(first < end)) throw new Error('Invalid time')
  let requests = 0, slowest = 0; const all_ms = left?.() ?? 0
  const ask = async (calls: RpcCall[]) => { if (++requests > MOST_REQUESTS) throw new Enough(); const ms = left?.() ?? 0; try { return await rpcBatch(transport, calls) } finally { slowest = Math.max(slowest, ms - (left?.() ?? 0)) } }
  // left: the milliseconds until the caller stops waiting. A part that was read is worth something only if the last step can still be done, so
  // the events are asked for only until a third of the time is left, or more if the last step has much to look at.
  async function inTime(calls: RpcCall[], blocks: number) {
    if (!left) return ask(calls)
    const ms = left() - Math.max(all_ms / 3, slowest * (1 + Math.ceil(blocks / 25)))
    if (ms <= slowest) throw new Slow()
    const answers = ask(calls); answers.catch(() => {}); let timer!: ReturnType<typeof setTimeout>
    try { return await Promise.race([answers, new Promise<never>((_, no) => { timer = setTimeout(() => no(new Slow()), ms) })]) } finally { clearTimeout(timer) }
  }
  const block = (n: bigint): RpcCall => ({method: 'eth_getBlockByNumber', params: [hex(n), false]})

  async function once(): Promise<TransfersRead> {
    const start = await ask([{method: 'eth_chainId', params: []}, ...['latest', 'safe', 'finalized'].map(t => ({method: 'eth_getBlockByNumber', params: [t, false]}))])
    if (start.some(limited)) throw new RpcError('rpc_rate_limited', 'head')
    if (!start[0].ok || !start[1].ok) throw new RpcError('rpc_unavailable', 'head')
    if (whole(start[0].result, 'eth_chainId') !== BigInt(chainId)) return {status: 'chain_mismatch'}
    const head = headOf(start[1].result, 'latest'), [safe, final] = [start[2], start[3]].map(a => a.ok && a.result !== null ? headOf(a.result, 'tag').number : null)
    const newest = {number: String(head.number), hash: head.hash, time: iso(head.time)}
    if (head.time < first) return {status: 'empty', head: newest}

    // ---- The blocks of the time asked about. Times never fall from block to block, so both ends are found by a search.
    const times = new Map<bigint, number>([[head.number, head.time]]); let lost = -1n      // the newest block that the endpoint does not know
    async function look(numbers: bigint[]) {
      const ask_for = [...new Set(numbers)].filter(n => n >= 0n && n < head.number && !times.has(n))
      if (!ask_for.length) return
      const answers = await ask(ask_for.map(block))
      answers.forEach((a, i) => {
        if (limited(a)) throw new RpcError('rpc_rate_limited', 'block')
        if (!a.ok || a.result === null) { if (ask_for[i] > lost) lost = ask_for[i]; return }      // it may not keep old blocks
        const b = headOf(a.result, 'block')
        if (b.number !== ask_for[i]) throw invalid('block.number')
        times.set(b.number, b.time)
      })
    }
    // The first block at or after a moment. low: the last known one before it, or -1.
    const ends = (at: number) => { let low = -1n, high = head.number; for (const [n, t] of times) if (t < at) { if (n > low) low = n } else if (n < high) high = n; return {low: lost > low && lost < high ? lost : low, high} }
    await look([0n, ...Array.from({length: 14}, (_, k) => head.number - 256n * 4n ** BigInt(k))])
    const later = head.time >= end                                                 // is there already a block after the time asked about?
    for (const at of later ? [first, end] : [first]) for (;;) {
      const {low, high} = ends(at)
      if (high - low <= 1n) { if (low === -1n ? high > 0n : low === lost) throw new Missing(); break }
      const size = times.size, before = lost
      const gap = high - low, parts = gap > 16n ? 16n : gap
      await look(Array.from({length: Number(parts) - 1}, (_, k) => low + gap * BigInt(k + 1) / parts))
      if (times.size === size && lost === before) throw invalid('block times')
    }
    const a = ends(first).high, z = later ? ends(end).high - 1n : head.number
    if (z < a) return {status: 'empty', head: newest}

    // ---- The events, from the oldest on, so that what was read is one piece.
    const topics = [TRANSFER, '0x' + '0'.repeat(24) + address.slice(2)], found = new Map<string, Omit<Transfer, 'time' | 'finality'> & {n: bigint}>()
    let next = a, size = z - a + 1n, proven = false, stopped: Stopped | null = null, zero = 0, own = 0, roof = size, good = 0n; const maybe_cut: bigint[] = []
    const smaller = (length: bigint, why: Stopped) => { if (length === 1n) { stopped = why; return } size = length > 4n ? length / 4n : 1n; proven = false; if (why !== 'too_many') roof = size }
    while (next <= z && !stopped) {
      const steps: [bigint, bigint][] = []
      for (let s = next; s <= z && steps.length < (proven ? STEPS_AT_ONCE : 1); s += size) steps.push([s, s + size - 1n < z ? s + size - 1n : z])
      let answers: RpcAnswer[]
      try { answers = await inTime(steps.map(([s, e]) => ({method: 'eth_getLogs', params: [{address: contract, fromBlock: hex(s), toBlock: hex(e), topics}]})), found.size + maybe_cut.length + 4) } catch (e) {
        if (e instanceof Slow) { stopped = 'too_slow'; break }
        if (e instanceof Enough) { stopped = 'own_request_limit'; break }
        if (!(e instanceof RpcError)) throw e
        if (e.code === 'rpc_invalid_response' && e.detail === 'too_large' || e.code === 'rpc_unavailable') { smaller(steps[0][1] - steps[0][0] + 1n, e.code === 'rpc_unavailable' ? e.code : 'steps_too_small'); continue }
        if (e.code === 'rpc_rate_limited') { stopped = e.code; break }
        throw e
      }
      for (const [i, r] of answers.entries()) {
        const [s, e] = steps[i], length = e - s + 1n
        if (limited(r)) { stopped = 'rpc_rate_limited'; break }
        if (!r.ok) { smaller(length, 'steps_too_small'); break }
        if (!Array.isArray(r.result)) throw invalid('logs')
        if (maybeCut(r.result.length) && length > 1n) { smaller(length, 'too_many'); break }
        const here: [string, NonNullable<ReturnType<typeof found.get>>][] = []; let none = 0, self = 0
        for (const v of r.result as Record<string, unknown>[]) {
          // An endpoint that answers with anything else than what was asked is not believed at all.
          const t = v?.topics, n = whole(v?.blockNumber, 'log.block'), log = whole(v?.logIndex, 'log.index')
          if (!Array.isArray(t) || t.length !== 3 || small(t[0]) !== topics[0] || small(t[1]) !== topics[1] || !/^0x0{24}[0-9a-f]{40}$/.test(small(t[2]))) throw invalid('log.topics')
          if (small(v.address) !== contract || !isHash(v.data) || !isHash(v.transactionHash) || !isHash(v.blockHash) || v.removed === true || n < s || n > e) throw invalid('log')
          const amount = BigInt(v.data), to = '0x' + small(t[2]).slice(26)
          if (to === address) { self++; continue }
          if (amount === 0n) { none++; continue }                                   // anyone can cause these for any address
          here.push([`${v.blockHash.toLowerCase()}/${log}`, {n, tx: v.transactionHash.toLowerCase(), log: Number(log), block: String(n), hash: v.blockHash.toLowerCase(), to, amount: String(amount)}])
        }
        if (new Set(here.map(([k]) => k)).size !== here.length) throw invalid('log twice')
        if (found.size + here.length > MOST_TRANSFERS) { smaller(length, 'too_many'); if (length > 1n && found.size >= MOST_TRANSFERS) stopped = 'too_many'; break }
        for (const [k, x] of here) found.set(k, x)
        zero += none; own += self; next = e + 1n; proven = true
        if (!maybeCut(r.result.length)) { if (length > good) good = length; continue }
        // After such a block the steps are as large again as they were before it.
        maybe_cut.push(s); size = good || z - next + 1n; if (size > roof) size = roof; if (size < 1n) size = 1n; proven = false; break
      }
    }
    if (next === a) return {status: 'unavailable', errorCode: stopped ?? 'steps_too_small'}

    // A transaction lies in one block, so its events have one number each.
    if (new Set([...found.values()].map(x => `${x.tx}/${x.log}`)).size !== found.size) throw invalid('log twice')

    // ---- One chain: the block of every event, the last block that was read, and the newest one are still there.
    const last = next - 1n, needed = new Set([...[...found.values()].map(x => x.n), ...maybe_cut, a, last, head.number]), also = named && BigInt(named.number) <= head.number ? BigInt(named.number) : null, numbers = [...new Set([...needed, ...(also === null ? [] : [also])])], seen = new Map<bigint, Head>()
    for (let i = 0; i < numbers.length; i += 25) {
      const some = numbers.slice(i, i + 25), answers = await rpcBatch(transport, some.map(block))
      answers.forEach((r, k) => {
        if (!needed.has(some[k]) && (!r.ok || r.result === null)) return          // only the named one, and it is not known
        if (limited(r)) throw new RpcError('rpc_rate_limited', 'block')
        if (!r.ok) throw new RpcError('rpc_unavailable', 'block')
        if (r.result === null) throw new Replaced()
        const b = headOf(r.result, 'block'); if (b.number !== some[k]) throw invalid('block.number')
        seen.set(b.number, b)
      })
    }
    if (seen.get(head.number)!.hash !== head.hash || [...found.values()].some(x => seen.get(x.n)!.hash !== x.hash)) throw new Replaced()
    // Times never fall from block to block, so none lies after the newest one, nor outside the time asked about.
    const inOrder = [...seen.values()].sort((x, y) => x.number < y.number ? -1 : 1)
    if (inOrder.some((b, i) => i > 0 && b.time < inOrder[i - 1].time) || seen.get(a)!.time < first || seen.get(last)!.time >= end) throw invalid('block times')
    const settled = (n: bigint): Settledness => final !== null && n <= final ? 'final' : safe !== null && n <= safe ? 'posted' : safe !== null ? 'soft' : 'unknown'
    const at = (n: bigint) => iso(seen.get(n)!.time)
    return {status: 'ok', head: newest, from: {block: String(a), time: at(a)}, to: {block: String(last), time: at(last)}, complete: last === z, stopped, zero, own, maybe_cut: maybe_cut.map(n => ({block: String(n), time: at(n)})), there: also === null || !seen.has(also) ? null : seen.get(also)!.hash === named!.hash,
      transfers: [...found.values()].sort((x, y) => x.n < y.n ? -1 : x.n > y.n ? 1 : x.log - y.log).map(({n, ...x}) => ({...x, time: at(n), finality: settled(n)}))}
  }
  for (let attempt = 0; ; attempt++) {
    try { return await once() } catch (e) {
      if (e instanceof Replaced) { if (attempt) return {status: 'unavailable', errorCode: 'block_replaced'}; continue }
      if (e instanceof Missing) return {status: 'unavailable', errorCode: 'history_missing'}
      if (e instanceof Enough) return {status: 'unavailable', errorCode: 'own_request_limit'}
      if (e instanceof RpcError) return {status: 'unavailable', errorCode: e.code}
      throw e
    }
  }
}
