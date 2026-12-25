// Token transfers on the made-up chain of chain-fixtures.mjs: events, and endpoints that limit, cut or bend their lists.
import { createHash } from 'node:crypto'
import { blockHash, quantity, word } from '../../chain-fixtures.mjs'
export const TRANSFER = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef'
const pad = a => '0x' + a.slice(2).toLowerCase().padStart(64, '0')
export const txHash = name => '0x' + createHash('sha256').update(`tx-${name}`).digest('hex')
// limits: most blocks or results for one question (more is refused), cut: silently no more than this many.
export function withLogs(rpc, {contract, limits = {}} = {}) {
  const list = [], old = rpc.state.perCall; let count = 0; Object.assign(rpc, {limits, list, bend: null})
  rpc.state.perCall = c => {
    if (c.method !== 'eth_getLogs') return old?.(c)
    const {address, fromBlock, toBlock, topics} = c.params[0], [a, b] = [BigInt(fromBlock), BigInt(toBlock)]
    if (limits.blocks && b - a + 1n > BigInt(limits.blocks)) return {error: {code: -32602, message: 'query exceeds max block range'}}
    let r = list.filter(x => x.n >= a && x.n <= b && x.contract === address && topics[0] === TRANSFER && pad(x.from) === topics[1]).map(x => ({address: x.contract, topics: [TRANSFER, pad(x.from), pad(x.to)], data: word(x.amount), blockNumber: quantity(x.n),
      blockHash: x.hash ?? blockHash(x.n, rpc.state.fork), transactionHash: x.tx, logIndex: quantity(x.log), transactionIndex: '0x0', removed: false}))
    if (limits.results && r.length > limits.results) return {error: {code: -32005 - 1, message: 'query returned more than the allowed results'}}
    if (limits.cut) r = r.slice(0, limits.cut)
    return {result: rpc.bend ? rpc.bend(r) : r}
  }
  // One transfer in block n. The same `tx` twice: two transfers of one transaction.
  rpc.transfer = (n, from, to, amount, more = {}) => { const x = {n: BigInt(n), from: from.toLowerCase(), to: to.toLowerCase(), amount: BigInt(amount), tx: more.tx ?? txHash(++count), log: more.log ?? count, contract: (more.contract ?? contract).toLowerCase(), ...(more.hash ? {hash: more.hash} : {})}; list.push(x); return x }
  return rpc
}
