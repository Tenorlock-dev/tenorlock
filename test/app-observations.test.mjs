// Observation query optimization (D30): the index-friendly queries return exactly what the earlier forms
// returned, on named cases and on seeded random histories. The earlier SQL is kept here, verbatim, as the
// reference. Dependency-free: node:sqlite through scripts/d1.mjs, with every ledger migration applied.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { ledger } from '../scripts/d1.mjs'
import { LATEST_AT_SQL, NEWEST_SQL, PRUNE_SQL, OBSERVE_LATEST_SQL } from '../src/app/observe.ts'
import { BALANCES_LATEST_SQL } from '../src/app/agent.ts'
import { coverageLatestSql } from '../src/app/register.ts'

// ---- The earlier forms (before migration 0006), verbatim ----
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
      (SELECT id FROM observations WHERE workspace_id = o.workspace_id AND wallet_id = o.wallet_id AND asset_id = o.asset_id ORDER BY observed_at DESC, id DESC LIMIT 1)`
}
const ETH = 'eip155:46630/slip44:60', USDG = 'eip155:46630/erc20:0x7E955252E15c84f5768B83c41a71F9eba181802F'
const NEW = {
  newest: `SELECT ${NEWEST_SQL} AS v`
}

// ---- Seeding ----
function rng(seed) { return () => { seed |= 0; seed = seed + 0x6D2B79F5 | 0; let t = Math.imul(seed ^ seed >>> 15, 1 | seed); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296 } }
const hex = (n, r) => Array.from({length: n}, () => '0123456789abcdef'[Math.floor(r() * 16)]).join('')
const pad = (prefix, s) => (prefix + s).padEnd(36, '0').slice(0, 36)

function fresh() {
  const db = ledger()
  db.raw.exec('PRAGMA foreign_keys = OFF')   // workspaces and wallets without operators: only the observation SQL is under test
  return db
}
function workspace(db, id) {
  db.raw.prepare("INSERT INTO workspaces (id, operator_id, name, created_at) VALUES (?, ?, 'Synthetic', '2026-12-18T00:00:00Z')").run(id, 'opr_' + id)
}
function wallet(db, ws, id, address, archived = null) {
  db.raw.prepare(`INSERT INTO wallets (workspace_id, id, chain_id, address, address_lc, label, archived_at, created_at)
    VALUES (?, ?, 46630, ?, ?, 'Synthetic', ?, '2026-12-18T00:00:00Z')`).run(ws, id, address, address.toLowerCase(), archived)
}
function observation(db, o) {
  db.raw.prepare(`INSERT INTO observations (workspace_id, id, wallet_id, asset_id, status, amount, block_number, block_hash, block_time, observed_at, finality, source_id, error_code)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'rpc:synthetic', ?)`).run(o.ws, o.id, o.wallet, o.asset, o.status,
    o.status === 'ok' || o.status === 'superseded' ? String(o.amount ?? 1) : null, o.block ?? null, o.hash ?? null, o.block ? o.observedAt : null,
    o.observedAt, o.status === 'ok' ? 'soft' : 'unknown', o.status === 'ok' || o.status === 'superseded' ? null : 'rpc_unavailable')
}
const at = s => new Date(Date.parse('2026-12-18T12:00:00Z') + s * 1000).toISOString().slice(0, 19) + 'Z'

// A random history: two workspaces watching the same address, three wallets each (one archived), and per wallet
// and asset 0, 1 or up to 60 observations, on a coarse clock so that equal timestamps are common.
function randomWorld(seed) {
  const r = rng(seed), db = fresh(), wallets = []
  for (const w of [1, 2]) {
    const ws = pad('wsp_', `${seed}_${w}_`)
    workspace(db, ws)
    for (const k of [1, 2, 3]) {
      const id = pad('wal_', `${seed}_${w}_${k}_`)
      wallet(db, ws, id, '0x' + (k === 1 ? 'ab'.repeat(20) : hex(40, r)), k === 3 ? at(0) : null)
      wallets.push({ws, id})
      for (const asset of [ETH, USDG]) {
        const n = [0, 1, Math.floor(r() * 61)][Math.floor(r() * 3)]
        for (let i = 0; i < n; i++) {
          const status = ['ok', 'ok', 'ok', 'unavailable', 'superseded', 'chain_mismatch', 'asset_mismatch'][Math.floor(r() * 7)]
          const block = status === 'unavailable' || status === 'chain_mismatch' ? null : String(1000 + Math.floor(r() * 40))
          observation(db, {ws, wallet: id, asset, id: 'obs_' + hex(32, r), status, block, hash: block ? '0x' + hex(64, r) : null, observedAt: at(Math.floor(r() * 30)), amount: Math.floor(r() * 1e6)})
        }
      }
    }
  }
  return {db, wallets}
}

const rows = (db, sql, params) => db.raw.prepare(sql).all(...params).map(x => ({...x}))
const sorted = list => [...list].sort((a, b) => JSON.stringify(a) < JSON.stringify(b) ? -1 : 1)
const ids = db => rows(db, 'SELECT workspace_id, id FROM observations ORDER BY workspace_id, id', [])

function compareReads(db, wallets) {
  for (const {ws, id} of wallets) {
    assert.deepEqual(sorted(rows(db, LATEST_AT_SQL, [ws, id])), sorted(rows(db, OLD.latestAt, [ws, id])), 'latest observed_at per asset')
    assert.deepEqual(rows(db, NEW.newest, [ws, id]), rows(db, OLD.newest, [ws, id]), 'newest observed_at of the wallet (refresh guard)')
    assert.deepEqual(rows(db, OBSERVE_LATEST_SQL, [ws, ws, id]), rows(db, OLD.observe, [ws, id]), 'observe: newest per asset')
  }
  for (const ws of new Set(wallets.map(w => w.ws))) {
    const mine = wallets.filter(w => w.ws === ws).map(w => w.id), foreign = wallets.filter(w => w.ws !== ws).map(w => w.id)
    // One wallet, all wallets, and a set that names another workspace's wallet (it must contribute nothing).
    for (const set of [[mine[0]], mine, [mine[1], ...foreign]]) {
      const json = JSON.stringify(set)
      assert.deepEqual(sorted(rows(db, BALANCES_LATEST_SQL, [json, ws, ws])), sorted(rows(db, OLD.balances, [ws, json])), 'agent balances')
    }
    // Coverage only ever looks up the non-archived wallets it reports (and the granted ones, for an agent).
    const live = new Set(rows(db, 'SELECT id FROM wallets WHERE workspace_id = ? AND archived_at IS NULL', [ws]).map(w => w.id))
    const old = rows(db, OLD.coverage, [ws])
    assert.deepEqual(sorted(rows(db, coverageLatestSql(false), [ws])), sorted(old.filter(o => live.has(o.wallet_id))), 'coverage, whole workspace')
    const granted = [mine[0], foreign[0]]
    assert.deepEqual(sorted(rows(db, coverageLatestSql(true), [ws, JSON.stringify(granted)])),
      sorted(old.filter(o => live.has(o.wallet_id) && granted.includes(o.wallet_id))), 'coverage, granted wallets')
  }
}

test('O1 named cases: latest success, latest failure, superseded block, equal timestamps, empty history, another workspace', () => {
  const db = fresh(), A = pad('wsp_', 'a_'), B = pad('wsp_', 'b_')
  workspace(db, A); workspace(db, B)
  const wa = pad('wal_', 'a1_'), wb = pad('wal_', 'b1_'), empty = pad('wal_', 'a2_')
  wallet(db, A, wa, '0x' + 'ab'.repeat(20)); wallet(db, B, wb, '0x' + 'ab'.repeat(20)); wallet(db, A, empty, '0x' + 'cd'.repeat(20))
  const o = (ws, w, asset, id, status, s, block = '1000') => observation(db, {ws, wallet: w, asset, id: pad('obs_', id), status, block: status === 'unavailable' ? null : block, hash: '0x' + '1'.repeat(64), observedAt: at(s)})
  o(A, wa, USDG, 'u1', 'ok', 10); o(A, wa, USDG, 'u2', 'unavailable', 20)        // USDG: the newest is a failure
  o(A, wa, ETH, 'e1', 'superseded', 30); o(A, wa, ETH, 'e2', 'ok', 30)           // ETH: equal timestamps, id decides
  o(A, wa, ETH, 'e0', 'ok', 5)
  o(B, wb, USDG, 'zz', 'ok', 99)                                                  // B is newer, and must never show in A
  const latest = rows(db, OBSERVE_LATEST_SQL, [A, A, wa])
  assert.deepEqual(latest.map(r => [r.asset_id, r.id, r.status]), [[USDG, pad('obs_', 'u2'), 'unavailable'], [ETH, pad('obs_', 'e2'), 'ok']])   // by asset_id, as before
  assert.deepEqual(rows(db, LATEST_AT_SQL, [A, wa]).map(r => r.at).sort(), [at(20), at(30)])
  assert.deepEqual(rows(db, NEW.newest, [A, wa]), [{v: at(30)}])
  assert.deepEqual(rows(db, NEW.newest, [A, empty]), [{v: ''}])
  assert.deepEqual(rows(db, LATEST_AT_SQL, [A, empty]), [])
  assert.deepEqual(rows(db, OBSERVE_LATEST_SQL, [A, A, wb]), [], 'another workspace\'s wallet reads as empty')
  assert.deepEqual(rows(db, BALANCES_LATEST_SQL, [JSON.stringify([wa, wb, empty]), A, A]).map(r => r.id).sort(), [pad('obs_', 'e2'), pad('obs_', 'u2')])
  compareReads(db, [{ws: A, id: wa}, {ws: A, id: empty}, {ws: B, id: wb}])
})

test('O2 the new queries match the earlier forms on 40 random histories', () => {
  for (let seed = 1; seed <= 40; seed++) {
    const {db, wallets} = randomWorld(seed)
    compareReads(db, wallets)
    db.close()
  }
})

test('O3 pruning keeps the same rows as before, per asset, and touches no other wallet or workspace', () => {
  for (let seed = 101; seed <= 130; seed++) {
    for (const keep of [1, 3, 50]) {
      const a = randomWorld(seed), b = randomWorld(seed)
      for (const {ws, id} of a.wallets) {
        a.db.raw.prepare(OLD.prune).run(ws, id, ws, id, keep)
        b.db.raw.prepare(PRUNE_SQL).run(ws, ws, id, ws, id, keep - 1)
        assert.deepEqual(ids(b.db), ids(a.db), `seed ${seed}, keep ${keep}, after pruning ${id}`)
      }
      const most = rows(b.db, 'SELECT max(n) AS m FROM (SELECT count(*) AS n FROM observations GROUP BY workspace_id, wallet_id, asset_id)', [])[0].m
      assert.ok(most === null || most <= keep)
      a.db.close(); b.db.close()
    }
  }
  // One wallet pruned: the same address in the other workspace, and the other wallets, keep everything.
  const {db, wallets} = randomWorld(7), before = ids(db), target = wallets[0]
  db.raw.prepare(PRUNE_SQL).run(target.ws, target.ws, target.id, target.ws, target.id, 0)
  const gone = new Set(before.map(r => r.id)), left = ids(db)
  for (const r of left) gone.delete(r.id)
  for (const id of gone)
    assert.equal(rows(db, 'SELECT 1 FROM observations WHERE id = ?', [id]).length, 0)
  const victims = before.filter(r => !left.some(l => l.id === r.id))
  const owners = new Set(victims.map(v => v.workspace_id))
  assert.ok(owners.size <= 1 && (owners.size === 0 || owners.has(target.ws)))
})

test('O4 query plans: each newest-observation lookup is an index seek on observations_latest_by_id, with no sort', () => {
  const db = fresh()
  const plan = sql => db.raw.prepare('EXPLAIN QUERY PLAN ' + sql).all(...Array(sql.split('?').length - 1).fill('x')).map(r => r.detail).join(' | ')
  for (const [name, sql] of Object.entries({LATEST_AT_SQL, NEWEST: NEW.newest, PRUNE_SQL, OBSERVE_LATEST_SQL, BALANCES_LATEST_SQL,
    coverage: coverageLatestSql(true)})) {
    const p = plan(sql)
    assert.match(p, /observations_latest_by_id/, `${name}: ${p}`)
    assert.doesNotMatch(p, /TEMP B-TREE/, `${name}: ${p}`)
    assert.doesNotMatch(p, /SCAN observations/, `${name}: ${p}`)
  }
  assert.equal(rows(db, "SELECT name FROM sqlite_master WHERE type = 'index' AND name = 'observations_latest'", []).length, 0, 'replaced, not added')
})
