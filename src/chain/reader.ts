// The Robinhood Chain Testnet reader (MVP-PLAN §10). Read-only. Testnet only: chain ID 46630 is the one accepted
// answer, and nothing falls back to another chain, another token or a substitute value.
//
// A balance read is two batched JSON-RPC requests:
//   1. eth_chainId, eth_getBlockByNumber("latest"), eth_getBlockByNumber("safe"), eth_getBlockByNumber("finalized")
//      gives the chain, block N (number, hash, time) and the finality tags.
//   2. At block N: eth_getBalance (ETH) and eth_call balanceOf (USDG), plus eth_getBlockByNumber(N) to confirm
//      that N still has the same hash, so both balances belong to the block that is recorded.
// Two requests rather than one, because the balance calls must name block N and N is only known after the
// first reply. If block N changed hash between the two (a reorg mid-read), the read is repeated once.
import { ASSETS, CHAIN_ID, MAX_UINT256, type Asset } from '../core.ts'
import { RpcError, rpcBatch, RATE_LIMIT_CODES, type RpcAnswer, type RpcFailure, type Transport } from './rpc.ts'

export const TESTNET_CHAIN_ID_HEX = '0xb626'   // 46630
export const PUBLIC_TESTNET_RPC = 'https://rpc.testnet.chain.robinhood.com'
if (Number.parseInt(TESTNET_CHAIN_ID_HEX, 16) !== CHAIN_ID) throw new Error('Chain ID constants disagree')

export type Finality = 'soft' | 'posted' | 'final' | 'unknown'
export type Block = { number: string, hash: string, time: string }
export type AssetRead =
  | { assetId: string, status: 'ok', amount: string }
  | { assetId: string, status: 'asset_mismatch', errorCode: 'missing_code' | 'bad_return' | 'call_reverted' }
export type ChainRead =
  | { status: 'ok', chainId: number, block: Block, finality: Finality, safe: string | null, finalized: string | null, assets: AssetRead[] }
  | { status: 'chain_mismatch', chainId: string }
  | { status: 'unavailable', errorCode: RpcFailure }
export type CheckResult = { assetId: string, outcome: 'verified' | 'mismatch', codePresent: boolean | null, decimals: number | null, symbol: string | null,
  detail: string | null }
export type Verification =
  | { status: 'ok', block: Block, assets: CheckResult[] }
  | { status: 'chain_mismatch', chainId: string }
  | { status: 'unavailable', errorCode: RpcFailure }

export interface ChainReader {
  readonly sourceId: string
  readBalances(address: string, assets: readonly Asset[]): Promise<ChainRead>
  verifyAssets(): Promise<Verification>
}

// ---- Strict decoding of untrusted replies -------------------------------------------------------------
const QUANTITY = /^0x(0|[1-9a-f][0-9a-f]{0,63})$/   // at most 256 bits, no leading zeros, lower case
const HASH = /^0x[0-9a-f]{64}$/
const WORD = /^0x[0-9a-f]{64}$/
const invalid = (detail: string) => new RpcError('rpc_invalid_response', detail)
export function quantity(v: unknown, what: string): bigint {
  if (typeof v !== 'string' || !QUANTITY.test(v.toLowerCase())) throw invalid(what)
  const n = BigInt(v)
  if (n > MAX_UINT256) throw invalid(what)
  return n
}
function block(v: unknown, what: string): Block {
  if (!v || typeof v !== 'object') throw invalid(what)
  const b = v as {number?: unknown, hash?: unknown, timestamp?: unknown}
  const number = quantity(b.number, what + '.number'), time = quantity(b.timestamp, what + '.timestamp')
  if (typeof b.hash !== 'string' || !HASH.test(b.hash.toLowerCase())) throw invalid(what + '.hash')
  if (time > 253_402_300_799n) throw invalid(what + '.timestamp')   // after 9999-12-31: not a real block time
  return {number: String(number), hash: b.hash.toLowerCase(), time: new Date(Number(time) * 1000).toISOString().replace('.000Z', 'Z')}
}
// A tag the node does not know ("safe" or "finalized") answers with an error or null: unsupported, never assumed.
function optionalBlock(a: RpcAnswer, what: string): bigint | null {
  if (!a.ok || a.result === null) return null
  return BigInt(block(a.result, what).number)
}
function required(a: RpcAnswer, what: string): unknown {
  if (a.ok) return a.result
  if (RATE_LIMIT_CODES.has(a.code)) throw new RpcError('rpc_rate_limited', what)
  throw new RpcError('rpc_unavailable', what)
}
// ABI: a uint256 return is exactly one 32-byte word. '0x' means the address has no code: never read as zero.
function uintWord(v: unknown): bigint | 'missing_code' | 'bad_return' {
  if (v === '0x') return 'missing_code'
  if (typeof v !== 'string' || !WORD.test(v.toLowerCase())) return 'bad_return'
  return BigInt(v)
}
// ABI: a dynamic string (offset 0x20, length, data padded with zeros), at most 64 bytes, valid UTF-8.
export function abiString(v: unknown): string | null {
  if (typeof v !== 'string' || !/^0x([0-9a-f]{64})+$/i.test(v)) return null
  const hex = v.slice(2).toLowerCase()
  if (BigInt('0x' + hex.slice(0, 64)) !== 32n || hex.length < 128) return null
  const length = Number(BigInt('0x' + hex.slice(64, 128)))
  if (length > 64) return null
  const words = Math.ceil(length / 32)
  if (hex.length !== 128 + words * 64) return null
  const data = hex.slice(128, 128 + length * 2), pad = hex.slice(128 + length * 2)
  if (/[^0]/.test(pad)) return null
  try { return new TextDecoder('utf-8', {fatal: true}).decode(Uint8Array.from(data.match(/../g) ?? [], h => Number.parseInt(h, 16))) } catch { return null }
}
const SELECTOR = {balanceOf: '0x70a08231', decimals: '0x313ce567', symbol: '0x95d89b41'}
const balanceOfData = (address: string) => SELECTOR.balanceOf + '0'.repeat(24) + address.slice(2).toLowerCase()
const hexBlock = (n: string) => '0x' + BigInt(n).toString(16)

export function finalityOf(n: bigint, safe: bigint | null, finalized: bigint | null): Finality {
  if (finalized !== null && n <= finalized) return 'final'
  if (safe !== null && n <= safe) return 'posted'
  if (safe !== null) return 'soft'   // N is past the safe block: not yet posted
  return 'unknown'                   // no safe tag: soft and posted cannot be told apart
}

// ---- The reader ------------------------------------------------------------------------------------------
export class RpcChainReader implements ChainReader {
  private readonly transport: Transport
  readonly sourceId: string
  constructor(transport: Transport, sourceId: string) { this.transport = transport; this.sourceId = sourceId }

  async readBalances(address: string, assets: readonly Asset[]): Promise<ChainRead> {
    try {
      for (let attempt = 0; ; attempt++) {
        const head = await rpcBatch(this.transport, [
          {method: 'eth_chainId', params: []},
          {method: 'eth_getBlockByNumber', params: ['latest', false]},
          {method: 'eth_getBlockByNumber', params: ['safe', false]},
          {method: 'eth_getBlockByNumber', params: ['finalized', false]}])
        const chain = required(head[0], 'eth_chainId')
        if (typeof chain !== 'string') throw invalid('eth_chainId')
        if (chain.toLowerCase() !== TESTNET_CHAIN_ID_HEX) {
          quantity(chain, 'eth_chainId')
          return {status: 'chain_mismatch', chainId: chain.toLowerCase()}
        }
        const latest = block(required(head[1], 'latest'), 'latest')
        const safe = optionalBlock(head[2], 'safe'), finalized = optionalBlock(head[3], 'finalized')
        const at = hexBlock(latest.number)
        const pinned = await rpcBatch(this.transport, [
          {method: 'eth_getBlockByNumber', params: [at, false]},
          ...assets.map(a => a.kind === 'native'
            ? {method: 'eth_getBalance', params: [address.toLowerCase(), at]}
            : {method: 'eth_call', params: [{to: a.contract!.toLowerCase(), data: balanceOfData(address)}, at]})])
        const again = block(required(pinned[0], 'pinned'), 'pinned')
        if (again.number !== latest.number) throw invalid('pinned.number')
        if (again.hash !== latest.hash) {
          if (attempt === 0) continue   // block N was replaced between the two requests: read again once
          throw new RpcError('rpc_unavailable', 'reorg_during_read')
        }
        const reads: AssetRead[] = assets.map((a, i) => {
          const answer = pinned[i + 1]
          if (a.kind === 'native') return {assetId: a.assetId, status: 'ok', amount: String(quantity(required(answer, 'eth_getBalance'), 'eth_getBalance'))}
          if (!answer.ok) {
            if (RATE_LIMIT_CODES.has(answer.code)) throw new RpcError('rpc_rate_limited', 'eth_call')
            if (answer.code === 3 || /revert/i.test(answer.message)) return {assetId: a.assetId, status: 'asset_mismatch', errorCode: 'call_reverted'}
            throw new RpcError('rpc_unavailable', 'eth_call')
          }
          const word = uintWord(answer.result)
          return typeof word === 'bigint' ? {assetId: a.assetId, status: 'ok', amount: String(word)} : {assetId: a.assetId, status: 'asset_mismatch', errorCode: word}
        })
        return {status: 'ok', chainId: CHAIN_ID, block: latest, finality: finalityOf(BigInt(latest.number), safe, finalized),
          safe: safe === null ? null : String(safe), finalized: finalized === null ? null : String(finalized), assets: reads}
      }
    } catch (error) {
      if (error instanceof RpcError) return {status: 'unavailable', errorCode: error.code}
      throw error
    }
  }

  // Runtime verification of the asset registry (§10): the chain ID, USDG's code, decimals() and symbol().
  // ETH is native: it is verified by the chain ID, and 18 decimals is the EVM unit.
  async verifyAssets(): Promise<Verification> {
    const usdg = ASSETS.find(a => a.kind === 'erc20')!
    try {
      const r = await rpcBatch(this.transport, [
        {method: 'eth_chainId', params: []},
        {method: 'eth_getBlockByNumber', params: ['latest', false]}])
      const chain = required(r[0], 'eth_chainId')
      if (typeof chain !== 'string') throw invalid('eth_chainId')
      if (chain.toLowerCase() !== TESTNET_CHAIN_ID_HEX) { quantity(chain, 'eth_chainId'); return {status: 'chain_mismatch', chainId: chain.toLowerCase()} }
      const head = block(required(r[1], 'latest'), 'latest')
      const at = hexBlock(head.number), to = usdg.contract!.toLowerCase()
      const c = await rpcBatch(this.transport, [
        {method: 'eth_getCode', params: [to, at]},
        {method: 'eth_call', params: [{to, data: SELECTOR.decimals}, at]},
        {method: 'eth_call', params: [{to, data: SELECTOR.symbol}, at]}])
      const code = required(c[0], 'eth_getCode')
      if (typeof code !== 'string' || !/^0x([0-9a-f]{2})*$/i.test(code)) throw invalid('eth_getCode')
      const codePresent = code.length > 2
      const dec = c[1].ok ? uintWord(c[1].result) : 'bad_return'
      const decimals = typeof dec === 'bigint' && dec <= 255n ? Number(dec) : null
      const symbol = c[2].ok ? abiString(c[2].result) : null
      const problems = [!codePresent && 'missing_code', decimals !== usdg.decimals && 'decimals', symbol !== usdg.symbol && 'symbol'].filter(Boolean)
      const native = ASSETS.find(a => a.kind === 'native')!
      return {status: 'ok', block: head, assets: [
        {assetId: native.assetId, outcome: 'verified', codePresent: null, decimals: native.decimals, symbol: native.symbol, detail: null},
        {assetId: usdg.assetId, outcome: problems.length ? 'mismatch' : 'verified', codePresent, decimals, symbol, detail: problems.length ? problems.join(',') : null}]}
    } catch (error) {
      if (error instanceof RpcError) return {status: 'unavailable', errorCode: error.code}
      throw error
    }
  }
}

// Which endpoints the app may call (D20, MVP-PLAN §10). There is no mainnet configuration: the public testnet RPC
// is the only remote endpoint, and loopback addresses exist for local fixture servers. An unset setting means
// chain reads are off and no request is made. Anything else is refused (fails closed).
export function rpcEndpoint(setting: string | undefined): {url: string, sourceId: string} | null {
  if (setting === undefined || setting === '') return null
  if (setting === PUBLIC_TESTNET_RPC) return {url: setting, sourceId: 'public_rpc'}
  let url: URL
  try { url = new URL(setting) } catch { throw new Error('chain_misconfigured') }
  if ((url.protocol === 'http:' || url.protocol === 'https:') && (url.hostname === '127.0.0.1' || url.hostname === 'localhost') && !url.username && !url.password)
    return {url: url.href, sourceId: 'local_fixture'}
  throw new Error('chain_misconfigured')
}
