// The outbound RPC ceiling: every attempt to the public testnet endpoint is reserved
// in rpc_budget before it is sent. Offline: the "public" endpoint is the configured URL, but every request goes
// to an in-process fake fetch that counts what would have left. No socket is opened.
import test from 'node:test'
import assert from 'node:assert/strict'
import { ALICE, T0, world } from './app-world.mjs'
import { fakeRpc } from './chain-fixtures.mjs'
import { PUBLIC_TESTNET_RPC, RpcChainReader } from '../src/chain/reader.ts'
import { RpcBudgetError, rpcBatch } from '../src/chain/rpc.ts'
import { reserveRpc } from '../src/app/budget.ts'
import { scheduledVerification } from '../src/app/app.ts'
import { ASSETS } from '../src/core.ts'
import { ledger, control } from '../scripts/d1.mjs'

const A1 = '0x1111111111111111111111111111111111111111', A2 = '0x2222222222222222222222222222222222222222'
const iso = ms => new Date(ms).toISOString().slice(0, 19) + 'Z'
function budget(db, {id = 'g2b', cap = 80, from = T0 - 60_000, until = T0 + 3_600_000, subjects = [A1], used = 0} = {}) {
  db.raw.prepare(`INSERT INTO rpc_budget (id, source_id, cap, used, starts_at, expires_at, subjects, created_at) VALUES (?, 'public_rpc', ?, ?, ?, ?, ?, ?)`)
    .run(id, cap, used, iso(from), iso(until), JSON.stringify(subjects.map(s => s.toLowerCase())), iso(from))
}
const used = db => db.raw.prepare("SELECT coalesce(sum(used), 0) AS n FROM rpc_budget").get().n

// A world whose chain setting is the real public endpoint, answered by the fake.
function publicWorld() {
  const w = world()
  const rpc = fakeRpc({headTime: Math.floor(T0 / 1000)})
  for (const a of [A1, A2]) rpc.state.balances.set(a, {eth: 10n ** 18n, usdg: 2_500_000_000n})
  w.env.CHAIN_RPC_URL = PUBLIC_TESTNET_RPC
  Object.assign(w.deps, {chainFetch: rpc.fetch, sleep: async () => {}, random: () => 0, cache: null})
  return {w, rpc}
}
async function wallet(w, address = A1) {
  await w.as(ALICE, 'GET', '/api/v1/me')
  const r = await w.as(ALICE, 'POST', '/api/v1/wallets', {address, label: 'Synthetic treasury'})
  assert.equal(r.status, 200, JSON.stringify(r.body))
  return r.body.id
}
const observations = w => w.env.LEDGER.raw.prepare('SELECT count(*) AS n FROM observations').get().n

test('B1 the public endpoint with no budget window sends nothing and writes nothing', async () => {
  const {w, rpc} = publicWorld()
  const id = await wallet(w)
  const r = await w.as(ALICE, 'POST', `/api/v1/wallets/item/observe?id=${id}`, {})
  assert.equal(r.status, 200)
  assert.equal(r.body.refreshed, false)
  assert.equal(r.body.skipped_reason, 'rpc_budget')
  assert.equal(rpc.requests.length, 0)
  assert.equal(observations(w), 0)
})

test('B2 an open window: each attempt takes one unit, and the read works as before', async () => {
  const {w, rpc} = publicWorld()
  budget(w.env.LEDGER)
  const id = await wallet(w)
  const r = await w.as(ALICE, 'POST', `/api/v1/wallets/item/observe?id=${id}`, {})
  assert.equal(r.body.refreshed, true)
  assert.equal(r.body.observations.find(o => /erc20/.test(o.asset_id)).amount, '2500000000')
  assert.equal(rpc.requests.length, 2)
  assert.equal(used(w.env.LEDGER), 2, 'one unit per HTTP attempt')
})

test('B3 retries and reorg re-reads each take a unit; a refused unit stops the read with nothing sent', async () => {
  const {w, rpc} = publicWorld()
  budget(w.env.LEDGER, {cap: 3})
  const id = await wallet(w)
  rpc.state.http = [503, 503]   // the first request needs three attempts, which uses the whole window
  const r = await w.as(ALICE, 'POST', `/api/v1/wallets/item/observe?id=${id}`, {})
  assert.equal(r.body.refreshed, false)
  assert.equal(r.body.skipped_reason, 'rpc_budget')
  assert.equal(rpc.requests.length, 3, 'three attempts left; the fourth (the second request) was never sent')
  assert.equal(used(w.env.LEDGER), 3)
  assert.equal(observations(w), 0, 'an incomplete read stores nothing')
})

test('B4 the boundary under concurrency: 100 attempts at once against a cap of 80, exactly 80 leave', async () => {
  const db = ledger(), ctl = control()
  budget(db, {cap: 80})
  let sent = 0
  const transport = {url: PUBLIC_TESTNET_RPC, retries: 0, sleep: async () => {},
    // The fake yields before answering, so all 100 attempts are in flight at once.
    fetch: async () => { sent++; await new Promise(r => setTimeout(r, 1)); return new Response(JSON.stringify([{jsonrpc: '2.0', id: 1, result: '0xb626'}]), {status: 200}) },
    reserve: () => reserveRpc({ledger: db, control: ctl}, 'public_rpc', A1, T0)}
  const outcomes = await Promise.allSettled(Array.from({length: 100}, () => rpcBatch(transport, [{method: 'eth_chainId', params: []}])))
  assert.equal(sent, 80)
  assert.equal(outcomes.filter(o => o.status === 'fulfilled').length, 80)
  assert.ok(outcomes.filter(o => o.status === 'rejected').every(o => o.reason instanceof RpcBudgetError))
  assert.equal(used(db), 80)
  assert.equal(ctl.raw.prepare('SELECT used FROM rpc_spend').get().used, 80, 'the control copy agrees')
  // The table itself refuses an overshoot, whatever the code does.
  assert.throws(() => db.raw.prepare("UPDATE rpc_budget SET used = used + 1").run(), /CHECK constraint/)
})

test('B5 a window refuses outside its time, for an unlisted address, and when the accounting fails', async () => {
  const cases = [
    ['not started', {from: T0 + 60_000, until: T0 + 3_600_000}, A1],
    ['expired', {from: T0 - 7_200_000, until: T0 - 1}, A1],
    ['address not listed', {}, A2],
    ['cap 0', {cap: 0}, A1]]
  for (const [name, options, address] of cases) {
    const db = ledger()
    budget(db, options)
    await assert.rejects(reserveRpc({ledger: db, control: control()}, 'public_rpc', address, T0), RpcBudgetError, name)
    assert.equal(used(db), 0, name)
  }
  const broken = {prepare: () => ({bind: () => ({first: async () => { throw new Error('D1_ERROR: storage') }})})}
  await assert.rejects(reserveRpc({ledger: broken, control: control()}, 'public_rpc', A1, T0), e => e instanceof RpcBudgetError && e.reason === 'accounting_failed')
  const healthy = ledger(); budget(healthy, {})
  await assert.rejects(reserveRpc({ledger: healthy, control: broken}, 'public_rpc', A1, T0), e => e instanceof RpcBudgetError && e.reason === 'accounting_failed', 'control failing')
  await assert.rejects(reserveRpc({ledger: healthy, control: undefined}, 'public_rpc', A1, T0), e => e instanceof RpcBudgetError && e.reason === 'accounting_failed', 'control missing')
  assert.equal(used(healthy), 0, 'nothing taken in the ledger when the control copy fails')
  let sent = 0
  const reader = new RpcChainReader({url: PUBLIC_TESTNET_RPC, fetch: async () => { sent++; return new Response('[]') },
    reserve: () => { throw new Error('anything') }}, 'public_rpc')
  await assert.rejects(reader.readBalances(A1, ASSETS), RpcBudgetError)
  assert.equal(sent, 0, 'any failure to reserve sends nothing')
})

test('B6 a closed window stays closed after a Worker rollback: the setting alone opens nothing', async () => {
  // A rollback restores a version's code and variables, not D1. With CHAIN_RPC_URL still set and the window
  // expired (or used up), no request leaves.
  const {w, rpc} = publicWorld()
  budget(w.env.LEDGER, {from: T0 - 7_200_000, until: T0 - 60_000})
  const id = await wallet(w)
  const r = await w.as(ALICE, 'POST', `/api/v1/wallets/item/observe?id=${id}`, {})
  assert.equal(r.body.skipped_reason, 'rpc_budget')
  assert.equal(rpc.requests.length, 0)
})

test('B7 the loopback fixture needs no window (local development and the scripted journey are unchanged)', async () => {
  const {w, rpc} = publicWorld()
  w.env.CHAIN_RPC_URL = 'http://127.0.0.1:8792/'
  const id = await wallet(w)
  const r = await w.as(ALICE, 'POST', `/api/v1/wallets/item/observe?id=${id}`, {})
  assert.equal(r.body.refreshed, true)
  assert.equal(rpc.requests.length, 2)
  assert.equal(used(w.env.LEDGER), 0)
})

test('B8 scheduled asset verification goes through the same ceiling', async () => {
  const {w, rpc} = publicWorld()
  const lines = []
  assert.equal(await scheduledVerification(w.env, {...w.deps, fetch: w.deps.chainFetch}, l => lines.push(l)), null)
  assert.equal(rpc.requests.length, 0)
  assert.match(lines.join('\n'), /rpc_budget/)
  budget(w.env.LEDGER, {subjects: ['asset_verification']})
  const report = await scheduledVerification(w.env, {...w.deps, fetch: w.deps.chainFetch}, () => {})
  assert.ok(report)
  assert.equal(used(w.env.LEDGER), rpc.requests.length)
})
