// Shared synthetic world for the P7 agent tests (REST and MCP). Not a test file itself.
import assert from 'node:assert/strict'
import { ALICE, T0, world, setup, newAgent } from './app-world.mjs'
import { fakeRpc } from './chain-fixtures.mjs'
import { AGENT_TOOLS } from '../src/app/agent.ts'

export const usdg = n => String(BigInt(n) * 1_000_000n)
export const A1 = '0x1111111111111111111111111111111111111111'
export const A2 = '0x2222222222222222222222222222222222222222'
export const ALL_TOOLS = AGENT_TOOLS.map(t => t.name)
export const grantsFor = (wallets, tools = ALL_TOOLS) => [...wallets.map(value => ({kind: 'wallet', value})), ...tools.map(value => ({kind: 'tool', value}))]

// Alice with two wallets (one granted), a reserve, two obligations (one escrow-funded) and chain reads on.
export async function agentWorld() {
  const w = world()
  const rpc = fakeRpc({headTime: Math.floor(T0 / 1000)})
  rpc.state.balances.set(A1.toLowerCase(), {eth: 3n * 10n ** 18n, usdg: BigInt(usdg(1000))})
  rpc.state.balances.set(A1, {eth: 3n * 10n ** 18n, usdg: BigInt(usdg(1000))})
  w.env.CHAIN_RPC_URL = 'http://127.0.0.1:8792/'
  Object.assign(w.deps, {chainFetch: rpc.fetch, sleep: async () => {}, random: () => 0})
  const a = await setup(w, ALICE, 'svc-a.access', {address: A1, label: 'Synthetic treasury'})
  // setup() inserts its obligation without revision history; replace it with one made through the API, so receipts replay.
  w.env.LEDGER.raw.prepare('DELETE FROM obligations WHERE id = ?').run(a.obligation)
  const made = await w.as(ALICE, 'POST', '/api/v1/obligations', {wallet_id: a.wallet, asset_id: 'USDG', category: 'debt', funding: 'unfunded',
    outstanding: '125000000', due_at: '2026-12-20', label: 'Synthetic payroll run'})
  assert.equal(made.status, 201, JSON.stringify(made.body))
  const other = (await w.as(ALICE, 'POST', '/api/v1/wallets', {address: A2, label: 'Synthetic payroll'})).body.id
  assert.equal((await w.as(ALICE, 'PUT', `/api/v1/reserves/item?wallet=${a.wallet}&asset=USDG`, {amount: usdg(100)})).status, 200)
  const escrow = await w.as(ALICE, 'POST', '/api/v1/obligations', {wallet_id: a.wallet, asset_id: 'USDG', category: 'debt', funding: 'escrow_funded',
    escrow_funded_amount: usdg(40), outstanding: '0', due_at: '2026-12-22', label: 'Synthetic escrowed invoice'})
  assert.equal(escrow.status, 201, JSON.stringify(escrow.body))
  await w.as(ALICE, 'POST', '/api/v1/obligations', {wallet_id: other, asset_id: 'USDG', category: 'debt', funding: 'escrow_funded',
    escrow_funded_amount: usdg(5), outstanding: '0', due_at: '2026-12-23', label: 'Other wallet escrow'})
  const agent = await newAgent(w, ALICE, grantsFor([a.wallet]))
  return {w, rpc, a, other, token: agent.token, agentId: agent.agent.id}
}
export const call = (w, token, path) => w.agent('svc-a.access', token, path)
