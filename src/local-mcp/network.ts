// The one file of the local tools that opens a connection: it reads the balance of the one wallet that the user named in the settings
// of the AI app, and its outgoing token transfers, from the endpoint named there. Off unless all three settings are there.
//
// - The endpoint may hold a key. It stays inside openWallet(): it is no field of anything, and no result, error or text carries it.
// - Nothing a tool is given reaches this file. Wallet, network and endpoint come from the settings only.
// - Every request is checked once more before it is sent: only the methods below, this wallet and the known contracts.
// - A failed reading is a name, never an amount and never an empty list.
import { setDefaultResultOrder } from 'node:dns'
import { setDefaultAutoSelectFamilyAttemptTimeout } from 'node:net'
import { checkAddress, toChecksumAddress } from '../chain/address.ts'
import { readBalances, type Coin, type Settledness } from '../chain/balance.ts'
import { TRANSFER, readTransfers, type TransfersRead } from '../chain/transfers.ts'
import { RpcError, rpcBatch, type RpcAnswer, type Transport } from '../chain/rpc.ts'
import { WALLET_NETWORKS, type WalletNetwork } from './networks.ts'

export const NETWORK_VARIABLE = 'TENORLOCK_NETWORK', RPC_VARIABLE = 'TENORLOCK_RPC_URL', WALLET_VARIABLE = 'TENORLOCK_WALLET'
export const DEADLINE_MS = 10_000                // for one reading in all, with every repeat
export const COMPARE_DEADLINE_MS = 30_000        // for one list of transfers in all
export const CLOCK_APART_MS = 15 * 60_000        // a block further from the time of this computer is not used
export const SCALE = 18

export type CoinName = 'ETH' | 'USDG'
export type SeenBlock = {number: string, hash: string}
export type ReadFailure = 'rpc_unavailable' | 'rpc_rate_limited' | 'rpc_invalid_response' | 'block_replaced' | 'chain_mismatch' | 'time_differs' | 'node_behind' |
  'missing_code' | 'bad_return' | 'call_reverted' | 'decimals_mismatch' | 'amount_out_of_range'
export type CoinReading = {ok: true, amount: string} | {ok: false, code: ReadFailure}          // amount: whole number as text at 18 decimals, as in the records
// earlier: is the block of an earlier reading, named by its hash, still part of the chain? null: it could not be checked.
export type Reading = {ok: true, block: SeenBlock & {time: string}, finality: Settledness, earlier: Record<string, boolean | null>, coins: Record<CoinName, CoinReading>} | {ok: false, code: ReadFailure}
export type Moved = {ok: true, read: Extract<TransfersRead, {status: 'ok' | 'empty'}>} | {ok: false, code: ReadFailure | 'history_missing' | 'steps_too_small' | 'too_many' | 'own_request_limit' | 'too_slow'}
export type Wallet = {
  readonly chainId: number, readonly setting: string, readonly network: string, readonly address: string, readonly short: string, readonly coins: Readonly<Record<CoinName, Coin>>
  read(q: {now: number, last: readonly SeenBlock[]}): Promise<Reading>
  // The token transfers out of this wallet from one moment on and before another. Coins without a contract leave no event.
  // named: the block of a reading. The answer says whether it is on the chain that the transfers were read from.
  transfers(q: {now: number, from: string, until: string, named?: SeenBlock | null}): Promise<Moved>
}
// Settings that cannot be used: the name of the setting and what is wrong with it, never its value.
export type WalletProblem = {setting: string, code: 'missing' | 'unknown_network' | 'invalid_endpoint' | 'invalid_address' | 'invalid_checksum'}
export type WalletSettings = {wallet: Wallet, problems: []} | {wallet: null, problems: WalletProblem[]} | null    // null: reading is off

// HTTPS, or a node on this same computer. A name and password in the address are refused, and so is a part that is never sent.
function endpoint(text: string, network: WalletNetwork | undefined): string | null {
  if (text === 'public') return network?.publicRpc ?? ''
  let url: URL
  try { url = new URL(text) } catch { return null }
  const here = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
  return (url.protocol === 'https:' || url.protocol === 'http:' && here) && !url.username && !url.password && !url.hash ? url.href : null
}
export const shortAddress = (address: string) => { const a = toChecksumAddress(address); return `${a.slice(0, 6)}...${a.slice(-4)}` }

type Env = Record<string, string | undefined>
export type Outside = {fetch?: typeof fetch, sleep?: Transport['sleep'], random?: Transport['random'], deadline_ms?: number}     // for tests: nothing else replaces the connection
export function openWallet(env: Env, outside: Outside = {}): WalletSettings {
  const [name, rpc, address] = [NETWORK_VARIABLE, RPC_VARIABLE, WALLET_VARIABLE].map(v => env[v]?.trim() ?? '')
  if (!name && !rpc && !address) return null
  const problems: WalletProblem[] = [], network = WALLET_NETWORKS.find(n => n.setting === name), url = rpc ? endpoint(rpc, network) : ''
  if (!network) problems.push({setting: NETWORK_VARIABLE, code: name ? 'unknown_network' : 'missing'})
  if (!rpc || url === null) problems.push({setting: RPC_VARIABLE, code: rpc ? 'invalid_endpoint' : 'missing'})
  if (!address) problems.push({setting: WALLET_VARIABLE, code: 'missing'})
  else try { checkAddress(address); if (/^0x0{40}$/i.test(address)) throw new Error() } catch (e) { problems.push({setting: WALLET_VARIABLE, code: (e as {code?: string}).code === 'bad_checksum' ? 'invalid_checksum' : 'invalid_address'}) }
  return problems.length ? {wallet: null, problems} : {wallet: walletAt(network!, url!, address.toLowerCase(), outside), problems: []}
}

// The closed list of requests: reading methods only, about this wallet and these contracts, at a named block.
export function closedList(address: string, contracts: readonly (string | undefined)[]) {
  const hex = (v: unknown, digits: number) => typeof v === 'string' && new RegExp(`^0x[0-9a-f]{${digits}}$`).test(v)
  const pinned = (v: any) => hex(v?.blockHash, 64) && v.requireCanonical === true && Object.keys(v).length === 2
  return ({method, params: p}: {method: string, params: any[]}): boolean => {
    if (method === 'eth_chainId') return p.length === 0
    if (method === 'eth_getBlockByNumber') return p.length === 2 && p[1] === false && (['latest', 'safe', 'finalized'].includes(p[0]) || typeof p[0] === 'string' && /^0x(0|[1-9a-f][0-9a-f]{0,15})$/.test(p[0]))
    if (method === 'eth_getBalance') return p.length === 2 && p[0] === address && pinned(p[1])
    if (method === 'eth_call') return p.length === 2 && pinned(p[1]) && Object.keys(p[0]).join() === 'to,data' && typeof p[0].to === 'string' && contracts.includes(p[0].to) &&
      ['0x313ce567', '0x70a08231' + '0'.repeat(24) + address.slice(2)].includes(p[0].data)
    // Only transfers out of this wallet, only of these contracts, and always with both ends of the range.
    if (method === 'eth_getLogs') return p.length === 1 && Object.keys(p[0]).join() === 'address,fromBlock,toBlock,topics' && typeof p[0].address === 'string' && contracts.includes(p[0].address) &&
      [p[0].fromBlock, p[0].toBlock].every(b => typeof b === 'string' && /^0x(0|[1-9a-f][0-9a-f]{0,15})$/.test(b)) && JSON.stringify(p[0].topics) === JSON.stringify([TRANSFER, '0x' + '0'.repeat(24) + address.slice(2)])
    return false
  }
}

function walletAt(network: WalletNetwork, url: string, address: string, outside: Outside): Wallet {
  const {coins, chainId} = network, names = Object.keys(coins) as CoinName[], contracts = names.map(n => coins[n].contract?.toLowerCase())
  // Behind a VPN a connection can take longer than the quarter of a second that Node gives each address before it tries the next one.
  setDefaultResultOrder('ipv4first'); setDefaultAutoSelectFamilyAttemptTimeout(2500)

  const allowed = closedList(address, contracts)

  // The connection for one reading. It ends with it, and refuses every request that is not on the list.
  function connection(until: AbortSignal, more: Partial<Transport> = {}) {
    const state = {refused: false}
    const transport: Transport = {url, ...more, ...(outside.sleep ? {sleep: outside.sleep} : {}), ...(outside.random ? {random: outside.random} : {}),
      fetch: ((to: string, init: RequestInit) => {
        until.throwIfAborted()
        if (to !== url || !(JSON.parse(init.body as string) as {method: string, params: any[]}[]).every(allowed)) { state.refused = true; throw new Error('not allowed') }
        return (outside.fetch ?? fetch)(to, {...init, signal: AbortSignal.any([init.signal!, until])})
      }) as typeof fetch}
    return {state, transport}
  }
  async function reading({now, last}: {now: number, last: readonly SeenBlock[]}, until: AbortSignal): Promise<Reading> {
    const {state, transport} = connection(until, {maxBytes: 1_000_000})
    try {
      const r = await readBalances(transport, {chainId}, address, names.map(n => coins[n]), 'latest')
      if (r.status === 'chain_mismatch') return {ok: false, code: 'chain_mismatch'}
      if (r.status === 'unavailable') return {ok: false, code: r.errorCode as ReadFailure}
      const {block} = r
      if (Math.abs(Date.parse(block.time) - now) > CLOCK_APART_MS) return {ok: false, code: 'time_differs'}
      if (BigInt(block.number) >= 1n << 64n) return {ok: false, code: 'rpc_invalid_response'}       // no request could name the next block
      if (last.some(b => BigInt(block.number) < BigInt(b.number))) return {ok: false, code: 'node_behind'}
      const coin = (name: CoinName): CoinReading => {
        const c = r.assets.find(a => a.assetId === coins[name].assetId)!
        if (c.status !== 'ok') return {ok: false, code: c.errorCode}
        const amount = c.amount === '0' ? '0' : c.amount + '0'.repeat(SCALE - coins[name].decimals)
        return amount.length > 36 ? {ok: false, code: 'amount_out_of_range'} : {ok: true, amount}
      }
      return {ok: true, block, finality: r.finality, earlier: await stillThere(transport, last, block), coins: {ETH: coin('ETH'), USDG: coin('USDG')}}
    } catch (e) { if (e instanceof RpcError) return {ok: false, code: e.code}; throw e } finally { if (state.refused) throw new Error('a request outside the closed list') }
  }
  async function moved({now, from, until: end, named}: {now: number, from: string, until: string, named?: SeenBlock | null}, until: AbortSignal, left: () => number): Promise<Moved> {
    const {state, transport} = connection(until, {maxBytes: 4_000_000, timeoutMs: 6000, retries: 1})
    try {
      const r = await readTransfers(transport, chainId, address, coins.USDG.contract!.toLowerCase(), from, end, named ?? null, left)
      if (r.status === 'chain_mismatch') return {ok: false, code: 'chain_mismatch'}
      if (r.status === 'unavailable') return {ok: false, code: r.errorCode}
      if (Math.abs(Date.parse(r.head.time) - now) > CLOCK_APART_MS) return {ok: false, code: 'time_differs'}
      if (r.status === 'empty') return {ok: true, read: r}
      // The scale of the records, where a transfer that is too large for them cannot be shown.
      const up = '0'.repeat(SCALE - coins.USDG.decimals)
      if (r.transfers.some(t => t.amount.length + up.length > 36)) return {ok: false, code: 'amount_out_of_range'}
      return {ok: true, read: {...r, transfers: r.transfers.map(t => ({...t, amount: t.amount + up}))}}
    } finally { if (state.refused) throw new Error('a request outside the closed list') }
  }
  // A block that was replaced after a reading may have held payments that the new chain does not hold.
  async function stillThere(transport: Transport, last: readonly SeenBlock[], block: SeenBlock): Promise<Record<string, boolean | null>> {
    const known: Record<string, boolean | null> = {}, ask = last.filter(b => b.number !== block.number)
    for (const b of last) if (b.number === block.number) known[b.hash] = b.hash === block.hash
    if (!ask.length) return known
    let answers: RpcAnswer[] = []
    try { answers = await rpcBatch(transport, ask.map(b => ({method: 'eth_getBlockByNumber', params: ['0x' + BigInt(b.number).toString(16), false]}))) } catch (e) { if (!(e instanceof RpcError)) throw e }
    ask.forEach((b, i) => {
      const a = answers[i], found = a?.ok ? (a.result as {number?: unknown, hash?: unknown} | null) : null
      known[b.hash] = typeof found?.hash === 'string' && /^0x[0-9a-f]{64}$/i.test(found.hash) && found.number === '0x' + BigInt(b.number).toString(16) ? found.hash.toLowerCase() === b.hash : null
    })
    return known
  }

  // One after the deadline is over, whatever the other side does.
  async function inTime<T>(work: (stop: AbortSignal, left: () => number) => Promise<T>, ms: number): Promise<T | {ok: false, code: 'rpc_unavailable'}> {
    const stop = new AbortController(), end = performance.now() + ms
    let timer: ReturnType<typeof setTimeout> | undefined
    const late = new Promise<{ok: false, code: 'rpc_unavailable'}>(done => { timer = setTimeout(() => { stop.abort(); done({ok: false, code: 'rpc_unavailable'}) }, ms) })
    try { return await Promise.race([work(stop.signal, () => end - performance.now()), late]) } finally { clearTimeout(timer); stop.abort() }      // nothing goes on after the answer
  }
  let running: Promise<Reading> | null = null
  return {chainId, setting: network.setting, network: network.name, address, short: shortAddress(address), coins,
    // Two calls at the same moment share one reading.
    read: q => running ??= inTime(stop => reading(q, stop), outside.deadline_ms ?? DEADLINE_MS).finally(() => { running = null }),
    transfers: q => inTime((stop, left) => moved(q, stop, left), outside.deadline_ms ?? COMPARE_DEADLINE_MS)}
}
