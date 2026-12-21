// The asset registry after its move into src/assets.ts: the same two assets, the same frozen objects through core,
// and findAsset with the same semantics as before. Pure data; no network.
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import * as core from '../src/core.ts'
import * as registry from '../src/assets.ts'

// The registry exactly as src/core.ts held it before the move.
const BEFORE = {
  chain: 46630,
  assets: [
    {assetId: 'eip155:46630/slip44:60', chainId: 46630, kind: 'native', contract: null, symbol: 'ETH', decimals: 18},
    {assetId: 'eip155:46630/erc20:0x7E955252E15c84f5768B83c41a71F9eba181802F', chainId: 46630, kind: 'erc20',
      contract: '0x7E955252E15c84f5768B83c41a71F9eba181802F', symbol: 'USDG', decimals: 6}
  ]
}

test('AS1. ASSETS and CHAIN_ID are identical to before, frozen, and core re-exports the very same objects', () => {
  assert.equal(core.CHAIN_ID, BEFORE.chain)
  assert.deepEqual(JSON.parse(JSON.stringify(core.ASSETS)), BEFORE.assets)
  assert.deepEqual(core.ASSETS.map(a => Object.keys(a)), BEFORE.assets.map(a => Object.keys(a)), 'same key order')
  assert.equal(core.ASSETS, registry.ASSETS)
  assert.equal(core.CHAIN_ID, registry.CHAIN_ID)
  assert.ok(Object.isFrozen(core.ASSETS) && core.ASSETS.every(Object.isFrozen))
  assert.throws(() => { core.ASSETS.push({}) }, TypeError)
})

test('AS2. findAsset: exact symbol, asset id in any letter case, the same object each time; anything else is unknown_asset', () => {
  const [eth, usdg] = core.ASSETS
  for (const [ref, asset] of [['ETH', eth], ['USDG', usdg], [eth.assetId, eth], [usdg.assetId, usdg], [usdg.assetId.toLowerCase(), usdg],
    [usdg.assetId.toUpperCase(), usdg], ['EIP155:46630/SLIP44:60', eth]]) assert.equal(core.findAsset(ref), asset, ref)
  for (const ref of ['eth', 'usdg', 'Usdg', ' USDG', 'USDG ', usdg.contract, usdg.contract.toLowerCase(), 'eip155:1/slip44:60',
    'eip155:46630/erc20:0x0000000000000000000000000000000000000000', '', undefined, null, 6, {}, ['USDG']]) {
    assert.throws(() => core.findAsset(ref), e => e instanceof core.DomainError && e.code === 'unknown_asset' && e.field === 'asset', String(ref))
  }
})

test('AS3. the engine still resolves both assets: an assessment and a schedule in each, with their own decimals', () => {
  for (const asset of core.ASSETS) {
    const base = {asOf: '2027-01-01T00:00:00Z', walletId: 'w1', assetId: asset.assetId}
    const a = core.assessWallet({...base, assetStatus: 'docs_listed', reserve: '1', pendingConflicts: 0, proposal: '2',
      observation: {walletId: 'w1', assetId: asset.symbol, status: 'ok', amount: '10', blockTime: '2027-01-01T00:00:00Z'},
      obligations: [{id: 'o1', walletId: 'w1', assetId: asset.assetId.toLowerCase(), category: 'debt', funding: 'unfunded', status: 'open',
        outstanding: '3', escrowFundedAmount: null, dueAt: '2027-01-05T00:00:00Z'}]})
    assert.deepEqual([a.asset, a.asset_id, a.decimals, a.chain_id, a.remaining, a.arithmetic_result], [asset.symbol, asset.assetId, asset.decimals, 46630, '4', 'fits'])
    const s = core.scheduleWallet({...base, days: 7, obligations: []})
    assert.deepEqual([s.asset, s.asset_id, s.decimals], [asset.symbol, asset.assetId, asset.decimals])
  }
})

test('AS4. src/assets.ts is data only: no import and no logic of its own', () => {
  const source = readFileSync('src/assets.ts', 'utf8')
  assert.doesNotMatch(source, /^\s*import\s/m)
  assert.doesNotMatch(source, /\bfunction\b|=>|\bfetch\(|Date\.|Math\.random|process\.|globalThis/)
  assert.deepEqual(Object.keys(registry).sort(), ['ASSETS', 'CHAIN_ID'])
})

test('AS5. golden output: every existing asset gives byte-identical results from assessWallet, presentAssessment, scheduleWallet, simulate, the comparison, the exports and the amount helpers', async () => {
  const sc = await import('../app/src/lib/scenarios.ts')
  const am = await import('../app/src/lib/amounts.ts')
  const out = []; const t = f => { try { return f() } catch (e) { return {err: e.code ?? e.message} } }
  const asOf = '2027-01-10T12:00:00Z'
  for (const asset of core.ASSETS) for (const ref of [asset.assetId, asset.symbol]) {
    const ob = (id, amt, due, extra = {}) => ({id, walletId: 'w', assetId: ref, category: 'debt', funding: 'unfunded', status: 'open', outstanding: amt, escrowFundedAmount: null, dueAt: due, ...extra})
    const obligations = [ob('a', '1234567', '2027-01-09T00:00:00Z'), ob('b', '999999999999999999', '2027-01-12T00:00:00Z', {category: 'promise'}),
      ob('c', '0', '2027-02-20T00:00:00Z', {funding: 'escrow_funded', escrowFundedAmount: '5'}), ob('d', '7', '2027-01-01T00:00:00Z', {status: 'settled'}), ob('e', '3', '2027-01-15T23:59:59Z', {funding: 'partially_funded', escrowFundedAmount: '1'})]
    for (const balance of ['0', '1000000000000000000', '115792089237316195423570985008687907853269984665640564039457584007913129639935'])
      for (const proposal of [null, '0', '123456789012345678901234567890']) for (const reserve of [null, '0', '777'])
        for (const status of ['ok', 'unavailable']) {
          const input = {asOf, walletId: 'w', assetId: ref, assetStatus: 'docs_listed', reserve, proposal, pendingConflicts: 0, obligations,
            observation: {walletId: 'w', assetId: ref, status, amount: status === 'ok' ? balance : null, blockTime: status === 'ok' ? '2027-01-10T11:59:00Z' : null}}
          let a; try { a = core.assessWallet(input) } catch (e) { a = {err: e.code ?? e.message} }
          out.push(a)
          try { out.push(core.presentAssessment(a)) } catch (e) { out.push({err: e.message}) }
        }
    for (const days of core.SCHEDULE_WINDOWS) out.push(t(() => core.scheduleWallet({asOf, days, walletId: 'w', assetId: ref, obligations})))
    const base = core.assessWallet({asOf, walletId: 'w', assetId: ref, assetStatus: 'docs_listed', reserve: '777', proposal: null, pendingConflicts: 0, obligations,
      observation: {walletId: 'w', assetId: ref, status: 'ok', amount: '1000000000000000000', blockTime: '2027-01-10T11:59:00Z'}})
    const bl = sc.baselineFromAssessment(JSON.parse(JSON.stringify(base)))
    const changes = [{kind: 'proposal', amount: '123'}, {kind: 'balance_shock_bps', bps: 2500}, {kind: 'add_obligation', amount: '42', dueAt: '2027-01-11T00:00:00Z', category: 'promise'},
      {kind: 'settle', id: 'a'}, {kind: 'partial_payment', id: 'b', amount: '1000'}, {kind: 'move_due_date', id: 'e', dueAt: '2027-03-01T00:00:00Z'},
      {kind: 'set_reserve', amount: '5'}, {kind: 'balance_change', delta: '-999'}, {kind: 'balance_shock_bps', bps: 10000}]
    for (let i = 0; i <= changes.length; i++) { const r = t(() => sc.simulate(bl, changes.slice(0, i))); out.push(r); if (!r.err) out.push(sc.exportCsv(r), sc.exportJson(r), sc.dueTimeline(r)) }
    out.push(t(() => sc.compareScenarios(bl, [{name: 'x', changes: [changes[1]]}, {name: 'y', changes}])))
    for (const t of ['1', '0.000001', '123.456789', '1.1234567', '-1', '1e3']) { out.push(am.toBaseUnits(t, ref)) }
    for (const b of ['0', '1', '-1234567', '1000000000000000000']) out.push(am.signed(b, ref), am.signed(b, ref, {symbol: false}))
  }
  const text = JSON.stringify(out, (k, v) => typeof v === 'bigint' ? 'big:' + v : v)
  // The hash and length of this very probe run on src/core.ts as it was before the registry moved out.
  assert.equal(text.length, 809053)
  assert.equal(createHash('sha256').update(text).digest('hex'), '0905ed3287cfc0a1b0b3c67583b8a121a3c905517e1c7574c5a50ce93e39657a')
})
