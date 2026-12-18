// The default synthetic snapshot shown on Home, in atomic units (scale 6, asset DEMO).
// site/tests/build.test.mjs checks these against the real handler's response, so they cannot drift.
// W2 replaces the static card with a live one calling /api/v1/demo.
export const example = {
  asset: 'DEMO',
  decimals: 6,
  balance: '1000000000',
  committed: '700000000',
  reserve: '150000000',
  available: '150000000',
  proposal: '200000000',
  shortfall: '50000000',
  obligations: 5,
} as const
