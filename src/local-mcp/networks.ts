// The networks, contracts and public hosts that the local tools may read. Data only, and the only place for it: a test refuses these
// names, numbers and addresses everywhere else, and every other one here. Which network and endpoint are used is the user's setting.
import type { Coin } from '../chain/balance.ts'

export type WalletNetwork = {readonly setting: string, readonly chainId: number, readonly name: string, readonly publicRpc: string, readonly coins: Readonly<Record<'ETH' | 'USDG', Coin>>}
const network = (setting: string, chainId: number, name: string, publicRpc: string, usdg: string): WalletNetwork => Object.freeze({setting, chainId, name, publicRpc, coins: Object.freeze({
  ETH: Object.freeze({assetId: `eip155:${chainId}/slip44:60`, kind: 'native', contract: null, decimals: 18}),
  // The decimals are what is expected. Every reading asks the contract and refuses on a difference.
  USDG: Object.freeze({assetId: `eip155:${chainId}/erc20:${usdg}`, kind: 'erc20', contract: usdg, decimals: 6})})})

export const networkOfChain = (chainId: number | null | undefined) => WALLET_NETWORKS.find(n => n.chainId === chainId)?.setting ?? null
export const WALLET_NETWORKS: readonly WalletNetwork[] = Object.freeze([
  network('robinhood', 4663, 'Robinhood Chain', 'https://rpc.mainnet.chain.robinhood.com', '0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168'),
  network('robinhood-testnet', 46630, 'Robinhood Chain Testnet', 'https://rpc.testnet.chain.robinhood.com', '0x7E955252E15c84f5768B83c41a71F9eba181802F')])
