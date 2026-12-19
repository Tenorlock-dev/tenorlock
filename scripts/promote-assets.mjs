// Promotes testnet ETH and USDG to chain_verified in the LOCAL app database, from the recorded run D25
// (a live testnet verification). No network: the chain reader is fed by the replay of test/fixtures/p6b-d25.json, and the database is
// the local D1 that `wrangler dev --local` uses for wrangler.app.jsonc. The same verifyAssets code path runs as
// for a live check, so the asset_checks row records block 166415417 and source p6b_d25_record.
//
//   node scripts/promote-assets.mjs            (shows the current state, changes nothing)
//   node scripts/promote-assets.mjs --apply    (promotes; a second run changes nothing)
//
// Staging and production databases are P8 and need their own approval; this script has no remote option.
process.env.WRANGLER_SEND_METRICS = 'false'
const { getPlatformProxy } = await import('wrangler')
const { verifyAssets } = await import('../src/app/observe.ts')
const { loadFixture, replayReader } = await import('./p6b-replay.mjs')

const proxy = await getPlatformProxy({configPath: new URL('../wrangler.app.jsonc', import.meta.url).pathname, remoteBindings: false})
try {
  const db = proxy.env.LEDGER
  const show = async label => {
    const {results} = await db.prepare('SELECT asset_id, verification_status, verified_at, verified_block FROM assets ORDER BY asset_id').all()
    console.log(label)
    for (const r of results) console.log(`  ${r.asset_id}: ${r.verification_status}${r.verified_block ? ` at block ${r.verified_block} (${r.verified_at})` : ''}`)
  }
  await show('Local assets before:')
  if (process.argv.includes('--apply')) {
    const {reader, used} = replayReader(loadFixture(), {count: 2})
    const v = await verifyAssets(db, reader, Date.now(), {promote: true})
    console.log(`Verification replayed from the run D25 record (${used()} recorded exchanges, no network): block ${v.block?.number},`,
      v.assets.map(a => `${a.asset_id.split('/').at(-1)} ${a.outcome}/${a.effect}`).join(', '))
    await show('Local assets after:')
  } else console.log('Nothing changed. Run with --apply to promote.')
} finally {
  await proxy.dispose()
}
