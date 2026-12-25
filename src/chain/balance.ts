// The one way to read balances of an address: any network, native coins and standard ERC-20 tokens, at the newest or at
// the newest final block. The caller passes the network access, so this file opens no connection of its own.
//
// Two batched requests:
//   1. the chain ID and the block. For "latest" also the two finality tags, to say how settled that block is.
//   2. every balance, and decimals() of every token, all pinned to that block by its hash with requireCanonical
//      (EIP-1898). So all answers belong to one block, or there is no answer.
//
// Any doubt gives no amount. A balance is never zero because something failed: a wrong chain, missing contract code, other
// decimals than expected, a block that was replaced, a malformed reply, a timeout or a rate limit are all named.
import { RATE_LIMIT_CODES, RpcError, rpcBatch, type RpcAnswer, type RpcCall, type RpcFailure, type Transport } from './rpc.ts'
import type { Network } from './networks.ts'

export type At = 'latest' | 'finalized'
export type Coin = {readonly assetId: string, readonly kind: 'native' | 'erc20', readonly contract: string | null, readonly decimals: number}
export type BalanceBlock = {number: string, hash: string, time: string}
export type Settledness = 'soft' | 'posted' | 'final' | 'unknown'
export type CoinRead =
  | {assetId: string, status: 'ok', amount: string}
  | {assetId: string, status: 'asset_mismatch', errorCode: 'missing_code' | 'bad_return' | 'call_reverted' | 'decimals_mismatch'}
export type BalanceRead =
  | {status: 'ok', chainId: number, block: BalanceBlock, finality: Settledness, assets: CoinRead[]}
  | {status: 'chain_mismatch', chainId: string}
  // finality_unsupported: the node does not say which block is final. block_replaced: the block was gone twice in a row.
  | {status: 'unavailable', errorCode: RpcFailure | 'finality_unsupported' | 'block_replaced'}

const MAX_UINT256 = (1n << 256n) - 1n
const DECIMALS = '0x313ce567', BALANCE_OF = '0x70a08231'
const invalid = (what: string) => new RpcError('rpc_invalid_response', what)

// ---- Strict decoding of untrusted replies.
function whole(v: unknown, what: string): bigint {   // at most 256 bits, no leading zeros
  if (typeof v !== 'string' || !/^0x(0|[1-9a-f][0-9a-f]{0,63})$/i.test(v)) throw invalid(what)
  const n = BigInt(v)
  if (n > MAX_UINT256) throw invalid(what)
  return n
}
function blockOf(v: unknown, what: string): BalanceBlock {
  if (!v || typeof v !== 'object') throw invalid(what)
  const b = v as {number?: unknown, hash?: unknown, timestamp?: unknown}
  const number = whole(b.number, what + '.number'), time = whole(b.timestamp, what + '.timestamp')
  if (typeof b.hash !== 'string' || !/^0x[0-9a-f]{64}$/i.test(b.hash)) throw invalid(what + '.hash')
  if (time > 253_402_300_799n) throw invalid(what + '.timestamp')   // after the year 9999
  return {number: String(number), hash: b.hash.toLowerCase(), time: new Date(Number(time) * 1000).toISOString().replace('.000Z', 'Z')}
}
const limited = (a: RpcAnswer) => !a.ok && RATE_LIMIT_CODES.has(a.code)
function result(a: RpcAnswer, what: string): unknown {
  if (a.ok) return a.result
  throw new RpcError(limited(a) ? 'rpc_rate_limited' : 'rpc_unavailable', what)
}
// A tag the node does not know answers with an error or null.
const tagged = (a: RpcAnswer, what: string): BalanceBlock | null => {
  if (limited(a)) throw new RpcError('rpc_rate_limited', what)
  return !a.ok || a.result === null ? null : blockOf(a.result, what)
}

class Replaced extends Error {}
// A call to a contract. A revert is the contract's answer; any other error about a pinned block means that it is gone.
function called(a: RpcAnswer, what: string): bigint | 'missing_code' | 'bad_return' | 'call_reverted' {
  if (limited(a)) throw new RpcError('rpc_rate_limited', what)
  if (!a.ok) {
    if (a.code === 3 || /revert/i.test(a.message)) return 'call_reverted'
    throw new Replaced(what)
  }
  if (a.result === '0x') return 'missing_code'
  return typeof a.result === 'string' && /^0x[0-9a-f]{64}$/i.test(a.result) ? BigInt(a.result) : 'bad_return'
}

export async function readBalances(transport: Transport, network: Pick<Network, 'chainId'>, address: string, coins: readonly Coin[], at: At): Promise<BalanceRead> {
  // Mistakes of the calling program, not doubts about the chain.
  if (!/^0x[0-9a-f]{40}$/i.test(address)) throw new Error('Invalid address')
  if (!coins.length || coins.some(c => c.kind === 'erc20' ? !/^0x[0-9a-f]{40}$/i.test(c.contract ?? '') : c.contract !== null)) throw new Error('Invalid asset')
  const holder = address.toLowerCase()
  try {
    for (let attempt = 0; ; attempt++) {
      const tags = at === 'latest' ? ['latest', 'safe', 'finalized'] : ['finalized']
      const head = await rpcBatch(transport, [{method: 'eth_chainId', params: []}, ...tags.map(t => ({method: 'eth_getBlockByNumber', params: [t, false]}))])
      const chain = result(head[0], 'eth_chainId')
      if (whole(chain, 'eth_chainId') !== BigInt(network.chainId)) return {status: 'chain_mismatch', chainId: String(chain).toLowerCase()}
      const block = at === 'latest' ? blockOf(result(head[1], 'latest'), 'latest') : tagged(head[1], 'finalized')
      if (!block) return {status: 'unavailable', errorCode: 'finality_unsupported'}
      const finality = at === 'finalized' ? 'final' : settledness(block, tagged(head[2], 'safe'), tagged(head[3], 'finalized'))

      const pin = {blockHash: block.hash, requireCanonical: true}
      const calls = coins.flatMap((c): RpcCall[] => {
        if (c.kind === 'native') return [{method: 'eth_getBalance', params: [holder, pin]}]
        const to = c.contract!.toLowerCase()
        return [{method: 'eth_call', params: [{to, data: DECIMALS}, pin]}, {method: 'eth_call', params: [{to, data: BALANCE_OF + '0'.repeat(24) + holder.slice(2)}, pin]}]
      })
      const answers = await rpcBatch(transport, calls)
      try {
        let next = 0
        const assets = coins.map((c): CoinRead => {
          if (c.kind === 'native') {
            const a = answers[next++]
            if (!a.ok && !limited(a)) throw new Replaced('eth_getBalance')
            return {assetId: c.assetId, status: 'ok', amount: String(whole(result(a, 'eth_getBalance'), 'eth_getBalance'))}
          }
          const decimals = called(answers[next++], 'decimals'), amount = called(answers[next++], 'balanceOf')
          const mismatch = (errorCode: Extract<CoinRead, {status: 'asset_mismatch'}>['errorCode']): CoinRead => ({assetId: c.assetId, status: 'asset_mismatch', errorCode})
          if (typeof decimals !== 'bigint') return mismatch(decimals)
          if (decimals !== BigInt(c.decimals)) return mismatch('decimals_mismatch')
          return typeof amount === 'bigint' ? {assetId: c.assetId, status: 'ok', amount: String(amount)} : mismatch(amount)
        })
        return {status: 'ok', chainId: network.chainId, block, finality, assets}
      } catch (error) {
        if (!(error instanceof Replaced)) throw error
        if (attempt > 0) return {status: 'unavailable', errorCode: 'block_replaced'}   // once more from the start, then no answer
      }
    }
  } catch (error) {
    if (error instanceof RpcError) return {status: 'unavailable', errorCode: error.code}
    throw error   // a refused request budget is the caller's own decision
  }
}

// How settled the newest block is: final, posted to the parent chain, or neither. Without a "safe" tag it stays unknown.
function settledness(block: BalanceBlock, safe: BalanceBlock | null, finalized: BalanceBlock | null): Settledness {
  const n = BigInt(block.number)
  if (finalized && n <= BigInt(finalized.number)) return 'final'
  if (safe && n <= BigInt(safe.number)) return 'posted'
  return safe ? 'soft' : 'unknown'
}
