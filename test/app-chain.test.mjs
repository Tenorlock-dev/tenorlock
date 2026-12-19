// P6A in the app: observation lifecycle, refresh before assessment, failures, reorgs, retention, cache,
// asset verification, isolation, concurrency and privacy. Synthetic workspaces and handcrafted JSON-RPC
// fixtures only: every chain request goes to an in-process fake fetch.
import test from 'node:test'
import assert from 'node:assert/strict'
import { ALICE, BOB, USDG, T0, world, jittered } from './app-world.mjs'
import { fakeRpc, memoryCache, blockHash } from './chain-fixtures.mjs'
import { verifyAssets } from '../src/app/observe.ts'
import { RpcChainReader } from '../src/chain/reader.ts'
import { scheduledVerification } from '../src/app/app.ts'
import { WORKSPACE_TABLES } from '../src/app/store.ts'

const ETH = 'eip155:46630/slip44:60'
const A1 = '0x1111111111111111111111111111111111111111'
const usdg = n => String(BigInt(n) * 1_000_000n)
const FIXTURE_URL = 'http://127.0.0.1:8792/'

// A world with chain reads on, served by the synthetic fixture. The fixture's head block follows the clock.
function chainWorld({state = {}, cache = null} = {}) {
  const w = world()
  const rpc = fakeRpc({headTime: Math.floor(T0 / 1000), state})
  rpc.state.balances.set(A1, {eth: 3n * 10n ** 18n, usdg: BigInt(usdg(1000))})
  w.env.CHAIN_RPC_URL = FIXTURE_URL
  Object.assign(w.deps, {chainFetch: rpc.fetch, sleep: async () => {}, random: () => 0, cache})
  const tick = ms => { w.advance(ms); rpc.state.headTime = Math.floor(w.now / 1000); rpc.state.head += BigInt(Math.round(ms / 250)) }
  return {w, rpc, tick}
}
async function signIn(w, who = ALICE, address = A1) {
  const me = (await w.as(who, 'GET', '/api/v1/me')).body
  const wallet = await w.as(who, 'POST', '/api/v1/wallets', {address, label: 'Synthetic treasury'})
  assert.equal(wallet.status, 200, JSON.stringify(wallet.body))
  return {workspace: me.workspace.id, wallet: wallet.body.id}
}
const count = (w, sql, ...a) => w.env.LEDGER.raw.prepare(sql).get(...a).n
const assess = (w, s, asset = 'USDG', who = ALICE) => w.as(who, 'GET', `/api/v1/assess?wallet=${s.wallet}&asset=${asset}`)
const observeNow = (w, s, who = ALICE) => w.as(who, 'POST', `/api/v1/wallets/item/observe?id=${s.wallet}`, {})
async function ready(w, s, {reserve = usdg(100), obligation = usdg(300)} = {}) {
  await w.as(ALICE, 'PUT', `/api/v1/reserves/item?wallet=${s.wallet}&asset=USDG`, {amount: reserve})
  if (obligation) await w.as(ALICE, 'POST', '/api/v1/obligations', {wallet_id: s.wallet, asset_id: 'USDG', category: 'debt', funding: 'unfunded',
    outstanding: obligation, due_at: '2026-12-24', label: 'Synthetic invoice'})
}

// ---- Addresses --------------------------------------------------------------------------------------------
test('O1. wallets and import rows apply EIP-55: a bad mixed-case checksum is refused, lower and upper case are accepted', async () => {
  const w = world()
  await w.as(ALICE, 'GET', '/api/v1/me')
  const bad = await w.as(ALICE, 'POST', '/api/v1/wallets', {address: '0x5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAeD', label: 'Typo'})
  assert.deepEqual([bad.status, bad.body.field, bad.body.reason], [400, 'address', 'bad_checksum'])
  assert.equal((await w.as(ALICE, 'POST', '/api/v1/wallets', {address: '0x123', label: 'Short'})).body.reason, undefined)
  for (const address of ['0x5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAed', '0xFB6916095CA1DF60BB79CE92CE3EA74C37C5D359', '0xdbf03b407c01e7cd3cbea99509d93f8dddc8c6fb'])
    assert.equal((await w.as(ALICE, 'POST', '/api/v1/wallets', {address, label: 'Ok'})).status, 200, address)
  const p = await w.as(ALICE, 'POST', '/api/v1/imports', {schema: 'tenorlock.obligations/v1', source: {namespace: 'ap'}, chain_id: 46630, obligations: [
    {source_id: 'x', wallet: '0x5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAeD', asset: 'USDG', category: 'debt', funding: 'unfunded', status: 'open', outstanding: '1', due_at: '2026-12-25', label: 'x'}]})
  assert.deepEqual([p.body.rows[0].action, p.body.rows[0].reason, p.body.rows[0].field], ['reject', 'bad_checksum', 'wallet'])
})

// ---- Reads off ----------------------------------------------------------------------------------------------
test('O2. chain reads off (no CHAIN_RPC_URL): no request is made and nothing becomes zero', async () => {
  const w = world()
  let calls = 0
  w.deps.chainFetch = async () => { calls++; throw new Error('must not be called') }
  const s = await signIn(w)
  const o = await observeNow(w, s)
  assert.deepEqual([o.status, o.body.refreshed, o.body.skipped_reason, o.body.observations], [200, false, 'reads_disabled', []])
  const a = (await assess(w, s)).body
  assert.deepEqual([a.reliability, a.balance, a.available, a.reasons.includes('balance_unavailable')], ['unavailable', null, null, true])
  assert.equal(calls, 0)
})

// ---- Normal lifecycle ---------------------------------------------------------------------------------------
test('O3. observe stores both assets at one block; within 60 s nothing is read again; history is newest first', async () => {
  const {w, rpc, tick} = chainWorld()
  const s = await signIn(w)
  const o = (await observeNow(w, s)).body
  assert.equal(o.refreshed, true)
  assert.deepEqual(o.observations.map(x => [x.asset_id, x.status, x.amount, x.block_number, x.finality, x.source]),
    [[USDG, 'ok', usdg(1000), '1000000', 'soft', 'local_fixture'], [ETH, 'ok', '3000000000000000000', '1000000', 'soft', 'local_fixture']])
  assert.equal(o.observations[0].block_hash, blockHash(1_000_000n))
  assert.equal(rpc.requests.length, 2)
  tick(59_000)
  assert.deepEqual([(await observeNow(w, s)).body.skipped_reason, rpc.requests.length], ['min_age', 2])
  tick(2_000)
  assert.equal((await observeNow(w, s)).body.refreshed, true)
  assert.equal(rpc.requests.length, 4)
  const h = (await w.as(ALICE, 'GET', `/api/v1/wallets/item/observations?id=${s.wallet}&asset=USDG`)).body.observations
  assert.deepEqual(h.map(x => x.block_number), ['1000244', '1000000'])
  assert.equal((await w.as(ALICE, 'GET', `/api/v1/wallets/item/observations?id=${s.wallet}&asset=DOGE`)).status, 400)
})

test('O4. assessment refreshes an observation older than 60 s, cites its block, and logs no address or amount', async () => {
  const {w, rpc, tick} = chainWorld()
  const s = await signIn(w)
  await ready(w, s)
  let a = (await assess(w, s)).body
  assert.deepEqual([a.reliability, a.balance, a.available, a.freshness, a.observation.block_number, a.observation.finality, a.observation.source, a.last_known],
    ['determinate', usdg(1000), usdg(600), 'current', '1000000', 'soft', 'local_fixture', null])
  assert.equal(rpc.requests.length, 2)
  a = (await assess(w, s)).body
  assert.equal(rpc.requests.length, 2, 'under 60 s: the stored observation is used')
  tick(61_000)
  rpc.state.balances.set(A1, {eth: 0n, usdg: BigInt(usdg(500))})
  a = (await assess(w, s)).body
  assert.deepEqual([a.balance, a.available, a.observation.block_number, rpc.requests.length], [usdg(500), usdg(100), '1000244', 4])
  const lines = w.logs.filter(l => l.includes('/api/v1/assess'))
  assert.deepEqual(JSON.parse(lines.at(-1)).rpc, 'ok')
  assert.deepEqual(JSON.parse(lines.at(-1)).rpc_requests, 2)
  for (const line of w.logs) for (const secret of [A1.slice(2), A1.slice(2).toUpperCase(), usdg(500), usdg(1000), blockHash(1_000_000n).slice(2, 20)])
    assert.ok(!line.includes(secret), `log line leaks ${secret}: ${line}`)
})

// ---- Failures ------------------------------------------------------------------------------------------------
test('O5. a failed refresh makes the assessment unavailable; the old reading appears only as last_known; replay reproduces it', async () => {
  const {w, rpc, tick} = chainWorld()
  const s = await signIn(w)
  await ready(w, s)
  await assess(w, s)
  tick(120_000)
  rpc.state.http.push(429)
  const a = (await assess(w, s)).body
  assert.deepEqual([a.reliability, a.reasons, a.balance, a.available, a.remaining, a.arithmetic_result, a.freshness, a.observation],
    ['unavailable', ['balance_unavailable', 'rpc_rate_limited'], null, null, null, null, null, null])
  assert.deepEqual([a.last_known.balance, a.last_known.block_number, a.last_known.age_seconds], [usdg(1000), '1000000', 120])
  assert.deepEqual([a.latest_observation.status, a.latest_observation.error_code], ['unavailable', 'rpc_rate_limited'])
  const r = (await w.as(ALICE, 'POST', '/api/v1/assess/replay', {receipt: a.replay_receipt})).body
  const {assessment_id, replay_receipt, ...original} = a
  assert.deepEqual(r.replayed, original)
  // The last_known reading is bound too: once it is gone, the replay is 410, never a substitute.
  const backup = w.env.LEDGER.raw.prepare('SELECT * FROM observations WHERE id = ?').get(a.last_known.observation_id)
  w.env.LEDGER.raw.prepare('DELETE FROM observations WHERE id = ?').run(a.last_known.observation_id)
  assert.equal((await w.as(ALICE, 'POST', '/api/v1/assess/replay', {receipt: a.replay_receipt})).status, 410)
  w.env.LEDGER.raw.prepare(`INSERT INTO observations (${Object.keys(backup).join(', ')}) VALUES (${Object.keys(backup).map(() => '?').join(', ')})`).run(...Object.values(backup))
  for (const [state, reasons] of [[{hang: 3}, ['balance_unavailable']], [{http: [503, 503, 503]}, ['balance_unavailable']],
    [{override: () => new Response('nope')}, ['balance_unavailable']]]) {
    tick(61_000)
    Object.assign(rpc.state, state)
    const b = (await assess(w, s)).body
    assert.deepEqual([b.reliability, b.reasons, b.balance], ['unavailable', reasons, null], JSON.stringify(Object.keys(state)))
    rpc.state.override = null
  }
  assert.deepEqual(w.env.LEDGER.raw.prepare("SELECT error_code FROM observations WHERE asset_id = ? AND status = 'unavailable' ORDER BY observed_at").all(USDG)
    .map(x => x.error_code), ['rpc_rate_limited', 'rpc_unavailable', 'rpc_unavailable', 'rpc_invalid_response'])
})

test('O6. wrong chain: chain_mismatch is stored and the assessment is unavailable; no balance call is made', async () => {
  const {w, rpc} = chainWorld({state: {chainId: '0x1217'}})
  const s = await signIn(w)
  await ready(w, s)
  const a = (await assess(w, s)).body
  assert.deepEqual([a.reliability, a.reasons, a.balance, a.freshness], ['unavailable', ['chain_mismatch'], null, null])
  assert.deepEqual(rpc.methods().filter(m => m === 'eth_getBalance' || m === 'eth_call'), [])
  assert.equal(count(w, "SELECT count(*) n FROM observations WHERE status = 'chain_mismatch' AND amount IS NULL"), 2)
})

test('O7. missing USDG code: USDG is asset_mismatch and unavailable, ETH still reads', async () => {
  const {w} = chainWorld({state: {code: false}})
  const s = await signIn(w)
  await ready(w, s)
  await w.as(ALICE, 'PUT', `/api/v1/reserves/item?wallet=${s.wallet}&asset=ETH`, {amount: '0'})
  const u = (await assess(w, s)).body
  assert.deepEqual([u.reliability, u.reasons, u.balance], ['unavailable', ['asset_mismatch'], null])
  const e = (await assess(w, s, 'ETH')).body
  assert.deepEqual([e.reliability, e.balance], ['determinate', '3000000000000000000'])
})

test('O8. a reorg (same block number, new hash) supersedes the stored reading; replay of the old assessment reports it', async () => {
  const {w, rpc, tick} = chainWorld()
  const s = await signIn(w)
  await ready(w, s)
  const before = (await assess(w, s)).body
  tick(61_000)
  rpc.state.head = 1_000_000n            // the node now reports the same height on another branch
  rpc.state.fork = 'b'
  rpc.state.balances.set(A1, {eth: 3n * 10n ** 18n, usdg: BigInt(usdg(900))})
  const after = (await assess(w, s)).body
  assert.deepEqual([after.observation.block_number, after.observation.block_hash, after.balance], ['1000000', blockHash(1_000_000n, 'b'), usdg(900)])
  assert.equal(count(w, "SELECT count(*) n FROM observations WHERE status = 'superseded' AND block_hash = ?", blockHash(1_000_000n)), 2)
  const r = (await w.as(ALICE, 'POST', '/api/v1/assess/replay', {receipt: before.replay_receipt})).body
  assert.deepEqual([r.replayed.balance, r.replayed.reliability, r.replayed.reasons, r.changes_since.observation.reorged], [usdg(1000), 'determinate', [], true])
})

test('O9. freshness follows the block time: 60/61 s, 900/901 s, 5/6 s ahead', async () => {
  const cases = [[-60, 'current', 'determinate', []], [-61, 'aging', 'determinate', []], [-900, 'aging', 'determinate', []],
    [-901, 'stale', 'indeterminate', ['balance_stale']], [5, 'current', 'determinate', []], [6, 'future', 'indeterminate', ['observation_in_future']]]
  for (const [offset, freshness, reliability, reasons] of cases) {
    const {w, rpc} = chainWorld()
    rpc.state.headTime = Math.floor(T0 / 1000) + offset
    const s = await signIn(w)
    await ready(w, s)
    const a = (await assess(w, s)).body
    assert.deepEqual([a.freshness, a.reliability, a.reasons, a.observation_age_seconds, a.warnings], [freshness, reliability, reasons, -offset, offset > 0 && offset <= 5 ? ['clock_skew'] : []], String(offset))
  }
})

test('O10. retention keeps the newest 50 per asset; replay of a pruned observation is 410', async () => {
  const {w, tick} = chainWorld()
  const s = await signIn(w)
  await ready(w, s)
  const first = (await assess(w, s)).body
  for (let i = 0; i < 52; i++) { tick(61_000); await observeNow(w, s) }
  assert.deepEqual(w.env.LEDGER.raw.prepare('SELECT asset_id, count(*) n FROM observations GROUP BY asset_id ORDER BY asset_id').all().map(x => x.n), [50, 50])
  const r = await w.as(ALICE, 'POST', '/api/v1/assess/replay', {receipt: first.replay_receipt})
  assert.deepEqual([r.status, r.body.error], [410, 'replay_expired'])
})

test('O11. the 30 s shared cache serves the same address to a second workspace without a request; counters record it', async () => {
  const cache = memoryCache()
  const {w, rpc, tick} = chainWorld({cache})
  const a = await signIn(w, ALICE)
  const b = await signIn(w, BOB)
  await observeNow(w, a)
  tick(20_000)
  const o = (await observeNow(w, b, BOB)).body
  assert.deepEqual([o.refreshed, rpc.requests.length, o.observations[1].observed_at], [true, 2, '2026-12-18T12:00:00Z'])
  tick(11_000)
  await w.as(BOB, 'POST', '/api/v1/wallets/item/observe?id=' + b.wallet, {})
  assert.equal(rpc.requests.length, 2, 'Bob\'s own minimum age still holds (the cached reading is 31 s old but was stored 11 s ago)')
  tick(50_000)
  await observeNow(w, b, BOB)
  assert.equal(rpc.requests.length, 4, 'past the cache and the minimum age: a new read')
  assert.deepEqual(w.env.LEDGER.raw.prepare('SELECT outcome, reads, requests FROM rpc_usage ORDER BY outcome').all().map(x => [x.outcome, x.reads, x.requests]),
    [['cached', 1, 0], ['ok', 2, 4]])
  assert.ok([...cache.map.keys()].every(k => /^46630:0x[0-9a-f]{40}$/.test(k)))
})

// ---- Isolation, configuration, concurrency -------------------------------------------------------------------
test('O12. another workspace\'s wallet is 404 before any chain request; a bad CHAIN_RPC_URL fails closed', async () => {
  const {w, rpc} = chainWorld()
  const a = await signIn(w)
  await w.as(BOB, 'GET', '/api/v1/me')
  assert.equal((await w.as(BOB, 'POST', `/api/v1/wallets/item/observe?id=${a.wallet}`, {})).status, 404)
  assert.equal((await w.as(BOB, 'GET', `/api/v1/assess?wallet=${a.wallet}&asset=USDG`)).status, 404)
  assert.equal((await w.as(BOB, 'GET', `/api/v1/wallets/item/observations?id=${a.wallet}`)).status, 404)
  assert.equal(rpc.requests.length, 0)
  assert.equal((await w.as(ALICE, 'GET', `/api/v1/assess?wallet=${a.wallet}&asset=DOGE`)).status, 400)
  assert.equal(rpc.requests.length, 0, 'a bad asset is refused before any chain request')
  for (const url of ['https://rpc.chain.robinhood.com', 'https://attacker.example/rpc']) {
    w.env.CHAIN_RPC_URL = url
    const r = await assess(w, a)
    assert.deepEqual([r.status, r.body.error, r.body.reason], [503, 'chain_unavailable', 'chain_misconfigured'], url)
  }
  assert.equal(rpc.requests.length, 0)
})

test('O13. two refreshes at once store one reading; a refresh racing workspace deletion leaves nothing', async () => {
  for (const seed of [1, 2, 3, 4, 5, 6]) {
    const {w} = chainWorld()
    const s = await signIn(w)
    w.env.LEDGER = jittered(w.env.LEDGER, seed)
    const results = await Promise.all([observeNow(w, s), observeNow(w, s)])
    assert.deepEqual(results.map(r => r.status), [200, 200])
    assert.equal(count(w, 'SELECT count(*) n FROM observations'), 2, `seed ${seed}`)
    assert.equal(results.filter(r => r.body.refreshed).length >= 1, true)
    assert.equal(count(w, 'SELECT count(*) n FROM write_guard'), 0)
  }
  for (const seed of [1, 2, 3, 4, 5, 6]) {
    const {w} = chainWorld()
    const s = await signIn(w)
    w.env.LEDGER = jittered(w.env.LEDGER, seed)
    const [o, d] = await Promise.all([observeNow(w, s), w.as(ALICE, 'POST', '/api/v1/workspace/delete', {workspace_id: s.workspace})])
    assert.equal(d.status, 200)
    assert.ok([200, 401, 404].includes(o.status), `seed ${seed}: ${o.status}`)
    for (const t of WORKSPACE_TABLES) assert.equal(count(w, `SELECT count(*) n FROM ${t} WHERE workspace_id = ?`, s.workspace), 0, `seed ${seed}: ${t}`)
  }
})

// ---- Asset verification ------------------------------------------------------------------------------------
test('O14. asset verification: promotion only on request; a mismatch disables USDG, which is then not read at all', async () => {
  const {w, rpc, tick} = chainWorld()
  const s = await signIn(w)
  await ready(w, s)
  const reader = new RpcChainReader({url: FIXTURE_URL, fetch: rpc.fetch}, 'local_fixture')
  let v = await verifyAssets(w.env.LEDGER, reader, w.now)
  assert.deepEqual(v.assets.map(a => [a.outcome, a.effect]), [['verified', 'none'], ['verified', 'none']])
  assert.deepEqual(w.env.LEDGER.raw.prepare('SELECT verification_status s FROM assets ORDER BY asset_id').all().map(x => x.s), ['docs_listed', 'docs_listed'])
  v = await verifyAssets(w.env.LEDGER, reader, w.now, {promote: true})
  assert.deepEqual(w.env.LEDGER.raw.prepare('SELECT verification_status s, verified_block b FROM assets ORDER BY asset_id').all().map(x => [x.s, x.b]),
    [['chain_verified', '1000000'], ['chain_verified', '1000000']])
  // Unavailable changes nothing; a decimals mismatch disables USDG.
  rpc.state.http.push(503, 503, 503)
  v = await verifyAssets(w.env.LEDGER, reader, w.now)
  assert.deepEqual(v.assets.map(a => a.effect), ['none', 'none'])
  rpc.state.decimals = 18n
  v = await verifyAssets(w.env.LEDGER, reader, w.now)
  assert.deepEqual(v.assets.map(a => [a.outcome, a.effect, a.detail]), [['verified', 'none', null], ['mismatch', 'disabled', 'decimals']])
  assert.equal(count(w, "SELECT count(*) n FROM asset_checks"), 8)
  const before = rpc.requests.length
  tick(61_000)
  const a = (await assess(w, s)).body
  // USDG was never read here, so it has no reading at all, and the asset is disabled.
  assert.deepEqual([a.reliability, a.reasons, a.balance], ['unavailable', ['balance_unavailable', 'asset_mismatch'], null])
  assert.deepEqual(rpc.requests.slice(before).flatMap(q => q.calls.map(c => c.method)).filter(m => m === 'eth_call'), [], 'a disabled asset is not read')
  // The scheduled job uses the same check and never promotes.
  w.env.LEDGER.raw.prepare("UPDATE assets SET verification_status = 'docs_listed'").run()
  rpc.state.decimals = 6n
  const logs = []
  const report = await scheduledVerification(w.env, {...w.deps, fetch: rpc.fetch}, line => logs.push(line))
  assert.deepEqual(report.assets.map(a => a.effect), ['none', 'none'])
  assert.deepEqual(JSON.parse(logs[0]).rpc, 'ok')
  assert.equal(await scheduledVerification({...w.env, CHAIN_RPC_URL: undefined}, w.deps), null, 'off without a setting')
})

// ---- Privacy --------------------------------------------------------------------------------------------------
test('O15. what the RPC provider receives: read methods and the watched address only, nothing about the workspace', async () => {
  const {w, rpc, tick} = chainWorld()
  const s = await signIn(w)
  await ready(w, s, {reserve: '987654321', obligation: '135792468'})
  await assess(w, s)
  tick(61_000)
  await observeNow(w, s)
  await verifyAssets(w.env.LEDGER, new RpcChainReader({url: FIXTURE_URL, fetch: rpc.fetch}, 'local_fixture'), w.now)
  const methods = new Set(rpc.methods())
  assert.deepEqual([...methods].sort(), ['eth_call', 'eth_chainId', 'eth_getBalance', 'eth_getBlockByNumber', 'eth_getCode'])
  const sent = JSON.stringify(rpc.requests)
  for (const secret of [s.workspace, s.wallet, ALICE.email, ALICE.sub, 'Synthetic', '987654321', '135792468', 'tenorlock', 'cf-access', 'authorization', 'cookie'])
    assert.ok(!sent.toLowerCase().includes(secret.toLowerCase()), `the RPC request carries ${secret}: ${sent.slice(Math.max(0, sent.indexOf(secret) - 60), sent.indexOf(secret) + 20)}`)
  assert.ok(rpc.requests.every(q => q.url === FIXTURE_URL))
})

test('O16. local promotion from the run D25 record: both assets become chain_verified at block 166415417, with no network', async () => {
  const {loadFixture, replayReader, REPLAY_SOURCE} = await import('../scripts/p6b-replay.mjs')
  const w = world()
  w.deps.chainFetch = async () => { throw new Error('no network') }
  const {reader, used} = replayReader(loadFixture(), {count: 2})
  const v = await verifyAssets(w.env.LEDGER, reader, w.now, {promote: true})
  assert.deepEqual(v.assets.map(a => [a.outcome, a.effect]), [['verified', 'promoted'], ['verified', 'promoted']])
  assert.equal(used(), 2)
  assert.deepEqual(w.env.LEDGER.raw.prepare('SELECT verification_status s, verified_block b FROM assets ORDER BY asset_id').all().map(x => [x.s, x.b]),
    [['chain_verified', '166415417'], ['chain_verified', '166415417']])
  assert.deepEqual(w.env.LEDGER.raw.prepare('SELECT DISTINCT source_id s, block_hash h FROM asset_checks').all().map(x => [x.s, x.h]),
    [[REPLAY_SOURCE, '0xc171d29aebb7decaaea8674078119feda0feb05bfbe06092346b93f8ecccf44d']])
  // Running it again changes nothing: promotion only moves docs_listed assets.
  const again = replayReader(loadFixture(), {count: 2})
  await verifyAssets(w.env.LEDGER, again.reader, w.now, {promote: true})
  assert.equal(w.env.LEDGER.raw.prepare("SELECT count(*) n FROM assets WHERE verification_status = 'chain_verified'").get().n, 2)
})
