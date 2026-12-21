// Asset registry: the two supported assets only, as data. No imports and no logic: src/core.ts reads this table (findAsset)
// and re-exports it, so the dashboard, the API and the agents share one registry. A build that must not carry this
// metadata (the public holder lab bundles: its page and gated modules; the lab Worker's own server code keeps this
// table) replaces this one module with its own registry; it never edits the engine.
export const CHAIN_ID = 46630
export type Asset = {
  readonly assetId: string, readonly chainId: number, readonly kind: 'native' | 'erc20',
  readonly contract: string | null, readonly symbol: string, readonly decimals: number
}
const USDG_TESTNET = '0x7E955252E15c84f5768B83c41a71F9eba181802F'
export const ASSETS: readonly Asset[] = Object.freeze([
  Object.freeze({assetId: 'eip155:46630/slip44:60', chainId: CHAIN_ID, kind: 'native', contract: null, symbol: 'ETH', decimals: 18} as const),
  Object.freeze({assetId: `eip155:46630/erc20:${USDG_TESTNET}`, chainId: CHAIN_ID, kind: 'erc20', contract: USDG_TESTNET, symbol: 'USDG', decimals: 6} as const)
])
