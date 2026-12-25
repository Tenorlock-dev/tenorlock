// The networks a balance may be read from. One entry per network; a reader is given one of them and accepts no other
// chain. A program that needs another network passes its own entry, so nothing here has to know it.
export type Network = {
  readonly chainId: number, readonly name: string,
  readonly publicRpc: string | null      // the operator's own public endpoint, if it has one
}
export const NETWORKS: readonly Network[] = Object.freeze([
  Object.freeze({chainId: 46630, name: 'Robinhood Chain Testnet', publicRpc: 'https://rpc.testnet.chain.robinhood.com'})
])
export function networkOf(chainId: number): Network {
  const found = NETWORKS.find(n => n.chainId === chainId)
  if (!found) throw new Error('Unknown network')
  return found
}
