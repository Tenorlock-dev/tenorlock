// The public lab's own asset registry. The lab build puts this module in place of src/assets.ts (see
// lab/vite.config.ts), so the bundles carry no real network, contract, symbol or asset id: the free simulator and the
// holder views compute in plain units with 6 decimal places. It has the same exports and shape as src/assets.ts, and
// the engine (src/core.ts) is not changed.
import type { Asset } from '../../src/assets.ts'

export const CHAIN_ID = 0
export const ASSETS: readonly Asset[] = Object.freeze([
  Object.freeze({assetId: 'lab:units', chainId: CHAIN_ID, kind: 'native', contract: null, symbol: 'units', decimals: 6} as const)
])
