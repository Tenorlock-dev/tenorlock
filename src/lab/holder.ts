// Reads one address's balance of the configured token, for the holder check. Standard ERC-20 only:
//   1. one batch: eth_chainId and the finalized block (eth_getBlockByNumber "finalized");
//   2. one batch: decimals() and balanceOf(address), both pinned to that block by hash with requireCanonical
//      (EIP-1898), so both answers come from one finalized, canonical block.
// Nothing else is called: no logs, no code read, no pool, price, fee or launchpad contract.
//
// Any doubt is "could not check", never a zero balance and never "below threshold": a wrong chain, an unsupported
// or null finalized tag, a reorg, missing contract code (an empty decimals() result), different decimals, a
// malformed or oversized reply, a timeout, a rate limit or a reached RPC cap. A purchase counts only once its
// block is finalized, so a fresh buyer may have to wait.
import { rpcBatch, RpcBudgetError, RpcError, RATE_LIMIT_CODES, type RpcAnswer, type Transport } from '../chain/rpc.ts'
import { quantity } from '../chain/reader.ts'
import type { LabConfig } from './config.ts'

export const SELECTOR = {decimals: '0x313ce567', balanceOf: '0x70a08231'}
export type PinnedBlock = { number: string, hash: string }
export type HolderRead =
  | { status: 'ok', balance: bigint, block: PinnedBlock }
  | { status: 'could_not_check', reason: string }

const HASH = /^0x[0-9a-f]{64}$/
const WORD = /^0x[0-9a-f]{64}$/

function answer(a: RpcAnswer, what: string): unknown {
  if (a.ok) return a.result
  if (RATE_LIMIT_CODES.has(a.code)) throw new RpcError('rpc_rate_limited', what)
  throw new RpcError('rpc_unavailable', what)
}

function pinned(v: unknown): PinnedBlock | null {
  if (!v || typeof v !== 'object') return null
  const b = v as {number?: unknown, hash?: unknown}
  if (typeof b.hash !== 'string' || !HASH.test(b.hash.toLowerCase())) return null
  return {number: String(quantity(b.number, 'finalized.number')), hash: b.hash.toLowerCase()}
}

// One 32-byte word. '0x' (no code at the address) and anything else malformed return null.
function word(v: unknown): bigint | 'empty' | null {
  if (v === '0x') return 'empty'
  if (typeof v !== 'string' || !WORD.test(v.toLowerCase())) return null
  return BigInt(v)
}

export async function readHolderBalance(transport: Transport, config: Pick<LabConfig, 'chainHex' | 'token' | 'decimals'>,
  address: string): Promise<HolderRead> {
  const fail = (reason: string): HolderRead => ({status: 'could_not_check', reason})
  if (!/^0x[0-9a-f]{40}$/.test(address)) return fail('bad_address')
  try {
    const [chain, finalized] = await rpcBatch(transport, [
      {method: 'eth_chainId', params: []},
      {method: 'eth_getBlockByNumber', params: ['finalized', false]}])
    const chainId = answer(chain, 'eth_chainId')
    if (typeof chainId !== 'string' || chainId.toLowerCase() !== config.chainHex) return fail('chain_mismatch')
    if (!finalized.ok || finalized.result === null) return fail('finality_unsupported')
    const block = pinned(finalized.result)
    if (!block) return fail('bad_block')
    const at = {blockHash: block.hash, requireCanonical: true}
    const [dec, bal] = await rpcBatch(transport, [
      {method: 'eth_call', params: [{to: config.token, data: SELECTOR.decimals}, at]},
      {method: 'eth_call', params: [{to: config.token, data: SELECTOR.balanceOf + '0'.repeat(24) + address.slice(2)}, at]}])
    // A non-canonical or unknown block hash answers with an error: the chain moved under us.
    if (!dec.ok && !RATE_LIMIT_CODES.has(dec.code)) return fail('block_not_canonical')
    const decimals = word(answer(dec, 'decimals'))
    if (decimals === 'empty') return fail('missing_code')
    if (decimals === null) return fail('bad_decimals')
    if (decimals !== BigInt(config.decimals)) return fail('decimals_mismatch')
    if (!bal.ok && !RATE_LIMIT_CODES.has(bal.code)) return fail('block_not_canonical')
    const balance = word(answer(bal, 'balanceOf'))
    if (balance === 'empty') return fail('missing_code')
    if (balance === null) return fail('bad_balance')
    return {status: 'ok', balance, block}
  } catch (error) {
    if (error instanceof RpcBudgetError) return fail('rpc_cap')
    if (error instanceof RpcError) return fail(error.code)
    return fail('unexpected')
  }
}
