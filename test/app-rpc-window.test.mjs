// D32 RPC acceptance checks for the window (with app-rpc-budget.test.mjs, B1 to B8): independent callers on their
// own database connections, failures and reorg re-reads each taking exactly one unit in both stores, and restores
// of either database, or a Worker rollback, never reopening a consumed or expired window. Offline: the endpoint
// setting is the public one, but every request goes to the in-process fake, which counts what would have left.
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { T0 } from './app-world.mjs'
import { fakeRpc } from './chain-fixtures.mjs'
import { PUBLIC_TESTNET_RPC, RpcChainReader } from '../src/chain/reader.ts'
import { RpcBudgetError, rpcBatch } from '../src/chain/rpc.ts'
import { reserveRpc } from '../src/app/budget.ts'
import { ASSETS } from '../src/core.ts'
import { d1, ledger, control } from '../scripts/d1.mjs'

const A1 = '0x1111111111111111111111111111111111111111'
const iso = ms => new Date(ms).toISOString().slice(0, 19) + 'Z'
const window = (db, {id = 'g2b', cap = 80, until = T0 + 3_600_000} = {}) =>
  db.raw.prepare(`INSERT INTO rpc_budget (id, source_id, cap, used, starts_at, expires_at, subjects, created_at) VALUES (?, 'public_rpc', ?, 0, ?, ?, ?, ?)`)
    .run(id, cap, iso(T0 - 60_000), iso(until), JSON.stringify([A1.toLowerCase()]), iso(T0 - 60_000))
const ledgerUsed = db => db.raw.prepare('SELECT coalesce(sum(used), 0) AS n FROM rpc_budget').get().n
const controlUsed = db => db.raw.prepare('SELECT coalesce(sum(used), 0) AS n FROM rpc_spend').get().n
const files = () => { const dir = mkdtempSync(join(tmpdir(), 'tlk-window-')); return {dir, ledger: join(dir, 'ledger.sqlite'), control: join(dir, 'control.sqlite')} }
const copy = (db, path) => { db.raw.exec(`VACUUM INTO '${path}'`); return path }
const ok = () => new Response(JSON.stringify([{jsonrpc: '2.0', id: 1, result: '0xb626'}]), {status: 200})

test('W1. independent callers, each on its own connections, share one ceiling: 120 attempts at a cap of 80 send 80', async () => {
  const f = files()
  window(ledger(f.ledger), {cap: 80})
  control(f.control)
  let sent = 0
  // Two callers standing in for two isolates: separate connections to the same two databases.
  const caller = () => ({stores: {ledger: d1(f.ledger), control: d1(f.control)}})
  const callers = [caller(), caller()]
  const attempt = c => rpcBatch({url: PUBLIC_TESTNET_RPC, retries: 0, sleep: async () => {},
    fetch: async () => { sent++; await new Promise(r => setTimeout(r, 1)); return ok() },
    reserve: () => reserveRpc(c.stores, 'public_rpc', A1, T0)}, [{method: 'eth_chainId', params: []}])
  const outcomes = await Promise.allSettled(Array.from({length: 120}, (_, i) => attempt(callers[i % 2])))
  assert.equal(sent, 80)
  assert.equal(outcomes.filter(o => o.status === 'fulfilled').length, 80)
  assert.ok(outcomes.filter(o => o.status === 'rejected').every(o => o.reason instanceof RpcBudgetError && o.reason.reason === 'no_unit'))
  assert.deepEqual([ledgerUsed(d1(f.ledger)), controlUsed(d1(f.control))], [80, 80])
})

test('W2. failed attempts, retries and reorg re-reads each take exactly one unit in both stores', async () => {
  const scenarios = {
    'a clean read': {},
    'two 503s, then answers': {http: [503, 503]},
    'a reorg between the two requests (read again once)': {pinnedForkOnce: 'b'},
    'a reorg and a 503': {pinnedForkOnce: 'b', http: [503]}
  }
  for (const [name, state] of Object.entries(scenarios)) {
    const db = ledger(), ctl = control()
    window(db, {cap: 80})
    const rpc = fakeRpc({headTime: Math.floor(T0 / 1000), state: {...state, balances: new Map([[A1.toLowerCase(), {eth: 1n, usdg: 1n}]])}})
    let sent = 0
    const reader = new RpcChainReader({url: PUBLIC_TESTNET_RPC, fetch: (...args) => { sent++; return rpc.fetch(...args) }, sleep: async () => {}, random: () => 0,
      reserve: () => reserveRpc({ledger: db, control: ctl}, 'public_rpc', A1, T0)}, 'public_rpc')
    const read = await reader.readBalances(A1, ASSETS)
    assert.equal(read.status, 'ok', name)
    assert.ok(sent >= 2, name)
    assert.deepEqual([ledgerUsed(db), controlUsed(ctl)], [sent, sent], `${name}: one unit per request that left`)
  }
})

test('W3. a restore of either database alone cannot reopen a consumed window', async () => {
  const f = files()
  const db = ledger(f.ledger), ctl = control(f.control)
  window(db, {cap: 4})
  const before = {ledger: copy(db, join(f.dir, 'ledger-before.sqlite')), control: copy(ctl, join(f.dir, 'control-before.sqlite'))}
  for (let i = 0; i < 4; i++) await reserveRpc({ledger: db, control: ctl}, 'public_rpc', A1, T0)
  await assert.rejects(reserveRpc({ledger: db, control: ctl}, 'public_rpc', A1, T0), RpcBudgetError, 'consumed')
  // The ledger restored to before any spend: its count is 0 again, but the control copy still says 4.
  const oldLedger = d1(before.ledger)
  await assert.rejects(reserveRpc({ledger: oldLedger, control: ctl}, 'public_rpc', A1, T0), e => e.reason === 'no_unit', 'ledger restored')
  assert.equal(ledgerUsed(oldLedger), 0, 'and nothing was taken from the restored ledger')
  // The control database restored instead: the ledger still says 4, so its window is not even found.
  await assert.rejects(reserveRpc({ledger: db, control: d1(before.control)}, 'public_rpc', A1, T0), e => e.reason === 'no_unit', 'control restored')
  // Both restored to one older point is the dual-rollback case (D32 item 2, residual 10): the stores agree, so the
  // window reopens until its fixed expiry. Recorded here so it cannot be mistaken for covered; the checkpoint is to
  // close it. After the expiry, even this case refuses (W4).
  await reserveRpc({ledger: d1(before.ledger), control: d1(before.control)}, 'public_rpc', A1, T0)
})

test('W4. an expired window cannot reopen: not by restoring either or both databases, not by a Worker rollback', async () => {
  const f = files()
  const db = ledger(f.ledger), ctl = control(f.control)
  window(db, {cap: 80, until: T0 + 60_000})
  await reserveRpc({ledger: db, control: ctl}, 'public_rpc', A1, T0)
  const during = {ledger: copy(db, join(f.dir, 'l.sqlite')), control: copy(ctl, join(f.dir, 'c.sqlite'))}
  const later = T0 + 61_000   // the fixed expiry has passed: no restore changes the clock
  for (const [name, stores] of [['as is', {ledger: db, control: ctl}], ['ledger restored', {ledger: d1(during.ledger), control: ctl}],
    ['control restored', {ledger: db, control: d1(during.control)}], ['both restored', {ledger: d1(during.ledger), control: d1(during.control)}]])
    await assert.rejects(reserveRpc(stores, 'public_rpc', A1, later), e => e.reason === 'no_unit', name)
  // A Worker rollback changes code and variables, not D1: the reader of a build that still has CHAIN_RPC_URL set
  // reserves through the same window, so it sends nothing (also B6, through the app).
  let sent = 0
  const rolledBack = new RpcChainReader({url: PUBLIC_TESTNET_RPC, fetch: async () => { sent++; return ok() },
    reserve: () => reserveRpc({ledger: db, control: ctl}, 'public_rpc', A1, later)}, 'public_rpc')
  await assert.rejects(rolledBack.readBalances(A1, ASSETS), RpcBudgetError)
  assert.equal(sent, 0)
})

test('W5. missing, exhausted or unavailable budgets refuse before any network attempt', async () => {
  let sent = 0
  const attempt = stores => rpcBatch({url: PUBLIC_TESTNET_RPC, retries: 2, sleep: async () => {}, fetch: async () => { sent++; return ok() },
    reserve: () => reserveRpc(stores, 'public_rpc', A1, T0)}, [{method: 'eth_chainId', params: []}])
  const empty = ledger()
  const exhausted = ledger(); window(exhausted, {cap: 1})
  const exhaustedControl = control(); await reserveRpc({ledger: exhausted, control: exhaustedControl}, 'public_rpc', A1, T0)
  sent = 0
  const down = {prepare: () => { throw new Error('D1 down') }}
  for (const [name, stores] of [['no window row', {ledger: empty, control: control()}], ['exhausted', {ledger: exhausted, control: exhaustedControl}],
    ['ledger unavailable', {ledger: down, control: control()}], ['control unavailable', {ledger: exhausted, control: down}], ['no bindings', {ledger: undefined, control: undefined}]])
    await assert.rejects(attempt(stores), RpcBudgetError, name)
  assert.equal(sent, 0, 'not one request left, and no retry was attempted')
})
