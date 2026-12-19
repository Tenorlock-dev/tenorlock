// Observation query bench (D30): local D1 rows read and written for each newest-observation query, before and
// after migration 0006 and the rewritten SQL, with one and three authorized wallets and 0, 1 and 50 observations
// per asset. Local and synthetic only: miniflare's D1 (getPlatformProxy, remote bindings off) in a scratch folder.
//
//   node scripts/obs-bench.mjs [scratch-folder] [--json out.json]
//
// Three variants per query:
//   before        the earlier SQL on the earlier index (observations_latest, 0004)
//   old SQL, new index   the earlier SQL with observations_latest_by_id instead, to show what the index alone does
//   after         the new SQL on the new index (what the app now runs)
// A second workspace watches the same address with 50 observations per asset on each wallet: it must add nothing.
process.env.WRANGLER_SEND_METRICS = 'false'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const ROOT = new URL('..', import.meta.url).pathname
const args = process.argv.slice(2)
const jsonOut = args.includes('--json') ? args[args.indexOf('--json') + 1] : null
const dir = args[0] && !args[0].startsWith('--') ? args[0] : mkdtempSync(join(tmpdir(), 'tlk-obs-bench-'))
execFileSync('npx', ['wrangler', 'd1', 'migrations', 'apply', 'tenorlock-ledger', '--local', '-c', 'wrangler.app.jsonc', '--persist-to', dir],
  {cwd: ROOT, env: {...process.env, WRANGLER_SEND_METRICS: 'false'}, stdio: 'ignore'})

const { getPlatformProxy } = await import('wrangler')
const { LATEST_AT_SQL, NEWEST_SQL, PRUNE_SQL, OBSERVE_LATEST_SQL, KEEP_OBSERVATIONS } = await import('../src/app/observe.ts')
const { BALANCES_LATEST_SQL } = await import('../src/app/agent.ts')
const { coverageLatestSql } = await import('../src/app/register.ts')

const COLUMNS = 'id, asset_id, status, amount, block_number, block_hash, block_time, observed_at, finality, source_id, error_code'
const OLD = {
  latestAt: 'SELECT asset_id, max(observed_at) AS at FROM observations WHERE workspace_id = ? AND wallet_id = ? GROUP BY asset_id',
  newest: `SELECT coalesce((SELECT max(observed_at) FROM observations WHERE workspace_id = ? AND wallet_id = ?), '') AS v`,
  prune: `DELETE FROM observations WHERE workspace_id = ? AND wallet_id = ? AND id NOT IN (SELECT id FROM (SELECT id, row_number() OVER
        (PARTITION BY asset_id ORDER BY observed_at DESC, id DESC) AS n FROM observations WHERE workspace_id = ? AND wallet_id = ?) WHERE n <= ?)`,
  observe: `SELECT ${COLUMNS} FROM observations o WHERE workspace_id = ? AND wallet_id = ? AND id =
      (SELECT id FROM observations WHERE workspace_id = o.workspace_id AND wallet_id = o.wallet_id AND asset_id = o.asset_id ORDER BY observed_at DESC, id DESC LIMIT 1)
      ORDER BY asset_id`,
  balances: `SELECT o.wallet_id, o.asset_id, o.id, o.status, o.amount, o.block_number, o.block_time, o.observed_at, o.finality, o.source_id, o.error_code
      FROM observations o WHERE o.workspace_id = ? AND o.wallet_id IN (SELECT value FROM json_each(?)) AND o.id =
      (SELECT id FROM observations WHERE workspace_id = o.workspace_id AND wallet_id = o.wallet_id AND asset_id = o.asset_id ORDER BY observed_at DESC, id DESC LIMIT 1)`,
  coverage: `SELECT o.wallet_id, o.asset_id, o.status, o.block_time FROM observations o WHERE o.workspace_id = ? AND o.id =
      (SELECT id FROM observations WHERE workspace_id = o.workspace_id AND wallet_id = o.wallet_id AND asset_id = o.asset_id ORDER BY observed_at DESC, id DESC LIMIT 1)`,
  // The two per-asset reads in the assessment inputs (register.ts) did not change; only the index did.
  inputLatest: `SELECT ${COLUMNS} FROM observations WHERE workspace_id = ? AND wallet_id = ? AND asset_id = ? ORDER BY observed_at DESC, id DESC LIMIT 1`,
  inputLastOk: `SELECT ${COLUMNS} FROM observations WHERE workspace_id = ? AND wallet_id = ? AND asset_id = ? AND status = 'ok' ORDER BY observed_at DESC, id DESC LIMIT 1`
}
const ETH = 'eip155:46630/slip44:60', USDG = 'eip155:46630/erc20:0x7E955252E15c84f5768B83c41a71F9eba181802F'
const pad = (p, s) => (p + s).padEnd(36, '0').slice(0, 36)
const at = s => new Date(Date.parse('2026-12-18T12:00:00Z') + s * 1000).toISOString().slice(0, 19) + 'Z'
const INDEX = {
  old: 'CREATE INDEX IF NOT EXISTS observations_latest ON observations(workspace_id, wallet_id, asset_id, observed_at); DROP INDEX IF EXISTS observations_latest_by_id;',
  new: 'CREATE INDEX IF NOT EXISTS observations_latest_by_id ON observations(workspace_id, wallet_id, asset_id, observed_at, id); DROP INDEX IF EXISTS observations_latest;'
}

const proxy = await getPlatformProxy({configPath: join(ROOT, 'wrangler.app.jsonc'), persist: {path: join(dir, 'v3')}, remoteBindings: false})
const db = proxy.env.LEDGER
const results = {matrix: [], inserts: {}}
try {
  const run = async (sql, binds) => (await db.prepare(sql).bind(...binds).all()).meta
  const rw = m => ({read: m.rows_read, written: m.rows_written})

  async function seed(perAsset) {
    await db.batch(['observations', 'wallets', 'workspaces', 'operators'].map(t => db.prepare(`DELETE FROM ${t}`)))
    const wallets = {}
    const statements = []
    for (const w of ['a', 'b']) {
      const ws = pad('wsp_', w + '_'), op = pad('opr_', w + '_')
      statements.push(db.prepare("INSERT INTO operators (id, access_sub, email, created_at) VALUES (?, ?, ?, ?)").bind(op, 'sub-' + w, w + '@synthetic.example', at(0)),
        db.prepare("INSERT INTO workspaces (id, operator_id, name, created_at) VALUES (?, ?, 'Synthetic', ?)").bind(ws, op, at(0)))
      wallets[w] = []
      for (const k of [1, 2, 3]) {
        const id = pad('wal_', `${w}${k}_`), address = '0x' + String(k).repeat(40)
        wallets[w].push(id)
        statements.push(db.prepare(`INSERT INTO wallets (workspace_id, id, chain_id, address, address_lc, label, created_at) VALUES (?, ?, 46630, ?, ?, 'Synthetic', ?)`)
          .bind(ws, id, address, address, at(0)))
        // Workspace a gets perAsset observations; workspace b, the noise, always holds the full 50.
        const n = w === 'a' ? perAsset : KEEP_OBSERVATIONS
        for (const asset of [ETH, USDG]) for (let i = 0; i < n; i++)
          statements.push(db.prepare(`INSERT INTO observations (workspace_id, id, wallet_id, asset_id, status, amount, block_number, block_hash, block_time, observed_at, finality, source_id)
            VALUES (?, ?, ?, ?, 'ok', '1', ?, ?, ?, ?, 'soft', 'rpc:synthetic')`).bind(ws, pad('obs_', `${w}${k}${asset === ETH ? 'e' : 'u'}${String(i).padStart(3, '0')}_`), id, asset,
            String(1000 + i), '0x' + 'a'.repeat(64), at(i), at(i)))
      }
    }
    for (let i = 0; i < statements.length; i += 400) await db.batch(statements.slice(i, i + 400))
    return {ws: pad('wsp_', 'a_'), wallets: wallets.a}
  }

  // One read query, three ways.
  async function three(name, oldSql, oldBinds, newSql, newBinds) {
    await db.exec(INDEX.old.replace(/\n/g, ' ')); const before = rw(await run(oldSql, oldBinds))
    await db.exec(INDEX.new.replace(/\n/g, ' ')); const indexOnly = rw(await run(oldSql, oldBinds)); const after = rw(await run(newSql, newBinds))
    return {query: name, before, old_sql_new_index: indexOnly, after}
  }
  // Pruning writes: measure each variant on the same state, one new observation per asset beyond what is held.
  async function prune(ctx, perAsset) {
    const out = {query: 'refresh: prune to 50 per asset (DELETE)'}
    for (const [key, index, sql, binds] of [
      ['before', 'old', OLD.prune, [ctx.ws, ctx.wallets[0], ctx.ws, ctx.wallets[0], KEEP_OBSERVATIONS]],
      ['old_sql_new_index', 'new', OLD.prune, [ctx.ws, ctx.wallets[0], ctx.ws, ctx.wallets[0], KEEP_OBSERVATIONS]],
      ['after', 'new', PRUNE_SQL, [ctx.ws, ctx.ws, ctx.wallets[0], ctx.ws, ctx.wallets[0], KEEP_OBSERVATIONS - 1]]]) {
      await db.exec(INDEX[index])
      for (const asset of [ETH, USDG])
        await db.prepare(`INSERT INTO observations (workspace_id, id, wallet_id, asset_id, status, amount, block_number, block_hash, block_time, observed_at, finality, source_id)
          VALUES (?, ?, ?, ?, 'ok', '1', '2000', ?, ?, ?, 'soft', 'rpc:synthetic')`).bind(ctx.ws, pad('obs_', `new${key.length}${asset === ETH ? 'e' : 'u'}_`), ctx.wallets[0], asset,
          '0x' + 'b'.repeat(64), at(5000), at(5000)).run()
      const m = rw(await run(sql, binds))
      const held = (await db.prepare('SELECT count(*) AS n FROM observations WHERE workspace_id = ? AND wallet_id = ?').bind(ctx.ws, ctx.wallets[0]).first()).n
      out[key] = {...m, held_after: held}
      await seed(perAsset)   // the next variant starts from the same seeded state
    }
    return out
  }

  for (const perAsset of [0, 1, KEEP_OBSERVATIONS]) {
    const ctx = await seed(perAsset)
    const one = ctx.wallets[0], json1 = JSON.stringify([one]), json3 = JSON.stringify(ctx.wallets)
    const rows = [
      await three('refresh: newest per asset', OLD.latestAt, [ctx.ws, one], LATEST_AT_SQL, [ctx.ws, one]),
      await three('refresh: newest of the wallet (guard)', OLD.newest, [ctx.ws, one], `SELECT ${NEWEST_SQL} AS v`, [ctx.ws, one]),
      await three('observe: newest per asset', OLD.observe, [ctx.ws, one], OBSERVE_LATEST_SQL, [ctx.ws, ctx.ws, one]),
      await three('get_balances: 1 authorized wallet', OLD.balances, [ctx.ws, json1], BALANCES_LATEST_SQL, [json1, ctx.ws, ctx.ws]),
      await three('get_balances: 3 authorized wallets', OLD.balances, [ctx.ws, json3], BALANCES_LATEST_SQL, [json3, ctx.ws, ctx.ws]),
      await three('coverage: workspace (3 wallets)', OLD.coverage, [ctx.ws], coverageLatestSql(false), [ctx.ws]),
      await three('coverage: agent, 1 granted wallet', OLD.coverage, [ctx.ws], coverageLatestSql(true), [ctx.ws, json1]),
      await three('assessment inputs: newest (SQL unchanged)', OLD.inputLatest, [ctx.ws, one, USDG], OLD.inputLatest, [ctx.ws, one, USDG]),
      await three('assessment inputs: last ok (SQL unchanged)', OLD.inputLastOk, [ctx.ws, one, USDG], OLD.inputLastOk, [ctx.ws, one, USDG]),
      await prune(ctx, perAsset)]
    results.matrix.push({observations_per_asset: perAsset, noise_workspace_per_asset: KEEP_OBSERVATIONS, rows})
  }

  // Index writes per inserted observation: the table row plus one entry per index, as local D1 counts them.
  for (const index of ['old', 'new']) {
    await db.exec(INDEX[index])
    const ctx = await seed(1)
    const m = await db.prepare(`INSERT INTO observations (workspace_id, id, wallet_id, asset_id, status, amount, block_number, block_hash, block_time, observed_at, finality, source_id)
      VALUES (?, ?, ?, ?, 'ok', '1', '3000', ?, ?, ?, 'soft', 'rpc:synthetic')`).bind(ctx.ws, pad('obs_', `ins${index}_`), ctx.wallets[0], USDG, '0x' + 'c'.repeat(64), at(9000), at(9000)).run()
    results.inserts[index === 'old' ? 'before (observations_latest)' : 'after (observations_latest_by_id)'] = m.meta.rows_written
  }
  await db.exec(INDEX.new)
} finally { await proxy.dispose() }

for (const m of results.matrix) {
  console.log(`\n${m.observations_per_asset} observations per asset (noise workspace: ${m.noise_workspace_per_asset} per asset on each wallet)`)
  console.log('query'.padEnd(46), 'before r/w'.padStart(11), 'idx only r/w'.padStart(13), 'after r/w'.padStart(11))
  for (const r of m.rows) {
    const f = x => `${x.read}/${x.written}`
    console.log(r.query.padEnd(46), f(r.before).padStart(11), f(r.old_sql_new_index).padStart(13), f(r.after).padStart(11))
  }
}
console.log('\nrows written per inserted observation:', JSON.stringify(results.inserts))
if (jsonOut) writeFileSync(jsonOut, JSON.stringify(results, null, 2) + '\n')
