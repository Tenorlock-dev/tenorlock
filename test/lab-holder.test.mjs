// Holder lab balance reads, on the testnet chain locally and on a mainnet configuration for the chain checks. Fake RPC only: it throws on any URL but the fixture URL.
import test from 'node:test'
import assert from 'node:assert/strict'
import { readHolderBalance } from '../src/lab/holder.ts'
import { labConfig } from '../src/lab/config.ts'
import { RpcBudgetError } from '../src/chain/rpc.ts'
import { KEYS, labRpc, settings, mainnetSettings, THRESHOLD, TOKEN, OTHER_TOKEN, FIXTURE_URL, world } from './lab-fixtures.mjs'

const config = labConfig(settings())
const ADDR = KEYS[0].address.toLowerCase()
const transport = (rpc, extra = {}) => ({url: FIXTURE_URL, fetch: rpc.fetch, sleep: async () => {}, timeoutMs: 50, ...extra})
const read = (rpc, cfg = config, extra) => readHolderBalance(transport(rpc, extra), cfg, ADDR)

test('LH1. exactly the threshold passes and one base unit below refuses, compared as integers', async () => {
  const w = world()
  w.rpc.hold(KEYS[0].address, THRESHOLD)
  w.rpc.hold(KEYS[1].address, THRESHOLD - 1n)
  assert.equal((await w.signIn(KEYS[0])).response.status, 200)
  const low = await w.signIn(KEYS[1])
  assert.deepEqual([low.response.status, low.body], [403, {outcome: 'below_threshold'}])
  // A balance far beyond 2^53 is exact.
  const rpc = labRpc()
  rpc.hold(ADDR, 2n ** 200n + 1n)
  assert.equal((await read(rpc)).balance, 2n ** 200n + 1n)
})

test('LH2. a chain mismatch is refused, including a testnet node against a 4663 config', async () => {
  for (const chainId of ['0x1237', '0x1', '0xb627']) {
    const rpc = labRpc({state: {chainId}})
    assert.deepEqual(await read(rpc), {status: 'could_not_check', reason: 'chain_mismatch'}, chainId)
    assert.ok(!rpc.methods().includes('eth_call'))
  }
  const mainnet = labConfig(mainnetSettings())
  assert.equal((await read(labRpc(), mainnet)).reason, 'chain_mismatch')
  assert.equal((await read(labRpc({state: {chainId: '0x1237'}}), mainnet)).status, 'ok')
})

test('LH3. different decimals refuse; missing code (an empty decimals() result) is could_not_check', async () => {
  const rpc = labRpc({lab: {decimals: 6n}})
  assert.deepEqual(await read(rpc), {status: 'could_not_check', reason: 'decimals_mismatch'})
  const empty = labRpc({lab: {tokenCode: false}})
  assert.deepEqual(await read(empty), {status: 'could_not_check', reason: 'missing_code'})
  assert.ok(!empty.methods().includes('eth_getCode'))
})

test('LH4. timeout, HTTP 5xx, malformed and oversized replies give could_not_check, never zero', async () => {
  const cases = [
    labRpc({state: {hang: 3}}),
    labRpc({state: {http: [503, 503, 503]}}),
    labRpc({state: {override: () => new Response('not json')}}),
    labRpc({state: {override: () => new Response('x'.repeat(70_000))}}),
    labRpc({state: {override: (calls, n) => n === 2 ? new Response(JSON.stringify(calls.map(c => ({jsonrpc: '2.0', id: c.id, result: '0x' + 'f'.repeat(66)})))) : undefined}})]
  for (const rpc of cases) {
    const r = await read(rpc)
    assert.equal(r.status, 'could_not_check')
    assert.ok(!('balance' in r))
  }
})

test('LH5. a 429 is not retried; a reached daily cap refuses before anything is sent', async () => {
  const limited = labRpc({state: {http: [429]}})
  assert.deepEqual(await read(limited), {status: 'could_not_check', reason: 'rpc_rate_limited'})
  assert.equal(limited.requests.length, 1)
  const capped = labRpc()
  const r = await read(capped, config, {reserve: async () => { throw new RpcBudgetError('cap_reached') }})
  assert.deepEqual(r, {status: 'could_not_check', reason: 'rpc_cap'})
  assert.equal(capped.requests.length, 0)
  // Through the Worker: a cap of 1 allows the first batch only.
  const w = world({settings: {RPC_DAILY_CAP: '1'}})
  w.rpc.hold(KEYS[0].address, THRESHOLD)
  const out = await w.signIn(KEYS[0])
  assert.deepEqual([out.response.status, out.body], [503, {outcome: 'could_not_check'}])
  assert.equal(w.rpc.requests.length, 1)
})

test('LH6. decimals and balanceOf are pinned to the finalized block by hash with requireCanonical; a reorg is could_not_check', async () => {
  const rpc = labRpc()
  rpc.hold(ADDR, 5n)
  const r = await read(rpc)
  assert.equal(r.status, 'ok')
  const finalized = rpc.requests[0].calls[1]
  assert.deepEqual(finalized.params, ['finalized', false])
  for (const call of rpc.requests[1].calls) assert.deepEqual(call.params[1], {blockHash: r.block.hash, requireCanonical: true})
  assert.equal(r.block.number, String(rpc.state.head - rpc.state.finalLag))
  const reorged = labRpc({lab: {reorg: true}})
  assert.deepEqual(await read(reorged), {status: 'could_not_check', reason: 'block_not_canonical'})
})

test('LH7. only eth_chainId, eth_getBlockByNumber and eth_call to the token with the decimals and balanceOf selectors', async () => {
  const rpc = labRpc()
  await read(rpc)
  const calls = rpc.requests.flatMap(r => r.calls)
  assert.deepEqual(calls.map(c => c.method), ['eth_chainId', 'eth_getBlockByNumber', 'eth_call', 'eth_call'])
  const eth = calls.filter(c => c.method === 'eth_call')
  assert.deepEqual(eth.map(c => c.params[0].to), [TOKEN.toLowerCase(), TOKEN.toLowerCase()])
  assert.equal(eth[0].params[0].data, '0x313ce567')
  assert.equal(eth[1].params[0].data, '0x70a08231' + '0'.repeat(24) + ADDR.slice(2))
  assert.ok(rpc.requests.every(r => r.url === FIXTURE_URL && r.redirect === 'manual'))
})

test('LH8. a null or unsupported finalized tag is could_not_check, never below_threshold', async () => {
  for (const finality of ['null', 'error']) {
    const rpc = labRpc({lab: {finality}})
    assert.deepEqual(await read(rpc), {status: 'could_not_check', reason: 'finality_unsupported'})
    const w = world({rpc: {lab: {finality}}})
    w.rpc.hold(KEYS[0].address, THRESHOLD)
    const out = await w.signIn(KEYS[0])
    assert.deepEqual([out.response.status, out.body], [503, {outcome: 'could_not_check'}])
  }
})

test('LH9. swapping the configured token changes only eth_call.to', async () => {
  const a = labRpc(), b = labRpc({lab: {token: OTHER_TOKEN.toLowerCase()}})
  await read(a)
  await read(b, labConfig(settings({TOKEN_ADDRESS: OTHER_TOKEN})))
  const strip = rpc => JSON.stringify(rpc.requests.map(r => r.calls.map(c => c.method === 'eth_call' ? {...c, params: [{...c.params[0], to: 'TOKEN'}, c.params[1]]} : c)))
  assert.equal(strip(a), strip(b))
  assert.equal(b.requests[1].calls[0].params[0].to, OTHER_TOKEN.toLowerCase())
  assert.notEqual(a.requests[1].calls[0].params[0].to, b.requests[1].calls[0].params[0].to)
})
