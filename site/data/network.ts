// Robinhood Chain network identifiers, copied from owner decision D1 in docs/DECISIONS.md.
// site/tests/build.test.mjs checks that each value still appears in DECISIONS.md when the local docs/ folder exists.
// Recheck against https://docs.robinhood.com/chain/ before W3 and before launch (W7).
export const checkedOn = '2026-12-18'
export const source = 'https://docs.robinhood.com/chain/connecting/'
export const networks = [
  {
    name: 'Robinhood Chain Testnet',
    chainId: '46630',
    gas: 'ETH',
    rpc: 'https://rpc.testnet.chain.robinhood.com',
    explorer: 'https://explorer.testnet.chain.robinhood.com',
  },
  {
    name: 'Robinhood Chain',
    chainId: '4663',
    gas: 'ETH (18 decimals)',
    rpc: 'https://rpc.mainnet.chain.robinhood.com',
    explorer: 'https://robinhoodchain.blockscout.com',
  },
] as const
