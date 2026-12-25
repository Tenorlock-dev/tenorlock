// The shared balance reader, on synthetic replies only. No request leaves the process.
// It is compared with the wallet reader and the holder check.
import test from 'node:test'
import assert from 'node:assert/strict'
import { ASSETS } from '../src/core.ts'
import { readBalances } from '../src/chain/balance.ts'
import { NETWORKS, networkOf } from '../src/chain/networks.ts'
import { RpcBudgetError } from '../src/chain/rpc.ts'
import { PUBLIC_TESTNET_RPC, RpcChainReader } from '../src/chain/reader.ts'
import { readHolderBalance } from '../src/lab/holder.ts'
import { abiString, blockHash, fakeRpc, quantity } from './chain-fixtures.mjs'

const ADDR = '0x1111111111111111111111111111111111111111', URL = 'http://127.0.0.1:1/'
const NOW_S = Date.parse('2026-12-18T12:00:00Z') / 1000
const TEST = networkOf(46630), USDG = ASSETS[1], TOKEN = USDG.contract.toLowerCase()
const transport = (rpc, extra = {}) => ({url: URL, fetch: rpc.fetch, timeoutMs: 25, sleep: async () => {}, random: () => 0.5, ...extra})

// One synthetic node for all three readers: it answers calls pinned by number as well as by hash.
function node({eth = 2n * 10n ** 18n, usdg = 1_234_560_000n, ...state} = {}) {
  const rpc = fakeRpc({headTime: NOW_S, state})
  rpc.state.balances.set(ADDR, {eth, usdg})
  return rpc
}
const read = (rpc, {coins = ASSETS, network = TEST, at = 'latest', address = ADDR, ...extra} = {}) => readBalances(transport(rpc, extra), network, address, coins, at)
const wallet = rpc => new RpcChainReader(transport(rpc), 'fixture').readBalances(ADDR, ASSETS)
const holder = rpc => readHolderBalance(transport(rpc), {chainHex: '0xb626', token: TOKEN, decimals: 6}, ADDR)
const unavailable = errorCode => ({status: 'unavailable', errorCode})

test('CB1. both coins at one block, two requests, nothing sent but public parameters', async () => {
  const rpc = node(), r = await read(rpc, {address: ADDR.toUpperCase().replace('0X', '0x')})
  assert.deepEqual(r, {status: 'ok', chainId: 46630, block: {number: '1000000', hash: blockHash(1_000_000n), time: '2026-12-18T12:00:00Z'}, finality: 'soft',
    assets: [{assetId: ASSETS[0].assetId, status: 'ok', amount: '2000000000000000000'}, {assetId: USDG.assetId, status: 'ok', amount: '1234560000'}]})
  const pin = {blockHash: blockHash(1_000_000n), requireCanonical: true}
  assert.deepEqual(rpc.requests.map(q => q.calls.map(c => [c.method, c.params])), [
    [['eth_chainId', []], ['eth_getBlockByNumber', ['latest', false]], ['eth_getBlockByNumber', ['safe', false]], ['eth_getBlockByNumber', ['finalized', false]]],
    [['eth_getBalance', [ADDR, pin]], ['eth_call', [{to: TOKEN, data: '0x313ce567'}, pin]], ['eth_call', [{to: TOKEN, data: '0x70a08231' + '0'.repeat(24) + ADDR.slice(2)}, pin]]]])
})

test('CB2. the final block on request, with its own number and hash, and no other tag asked', async () => {
  const rpc = node(), r = await read(rpc, {at: 'finalized'})
  assert.deepEqual([r.block.number, r.block.hash, r.finality], ['996000', blockHash(996_000n), 'final'])
  assert.deepEqual(rpc.requests[0].calls.map(c => c.params[0]), [undefined, 'finalized'])
  assert.equal(rpc.requests[1].calls[0].params[1].blockHash, blockHash(996_000n))
})

test('CB3. a node that does not say which block is final gives no answer there, and "unknown" beside the newest block', async () => {
  for (const missing of [{perCall: c => c.params[0] === 'finalized' ? {result: null} : undefined}, {tags: {safe: false, finalized: false}}])
    assert.deepEqual(await read(node(missing), {at: 'finalized'}), unavailable('finality_unsupported'))
  assert.equal((await read(node({tags: {safe: false, finalized: false}}))).finality, 'unknown')
  assert.equal((await read(node({tags: {safe: false, finalized: true}}))).finality, 'unknown')
  assert.equal((await read(node({safeLag: 0n}))).finality, 'posted')
  assert.equal((await read(node({safeLag: 0n, finalLag: 0n}))).finality, 'final')
})

test('CB4. the decimals of a token are checked on every read; one wrong token never spoils or hides the other coin', async () => {
  const token = async (state, coins) => (await read(node(state), {coins})).assets
  assert.deepEqual(await token({decimals: 18n}), [{assetId: ASSETS[0].assetId, status: 'ok', amount: '2000000000000000000'},
    {assetId: USDG.assetId, status: 'asset_mismatch', errorCode: 'decimals_mismatch'}])
  const one = async state => (await token(state, [USDG]))[0].errorCode
  assert.equal(await one({decimals: 2n ** 255n}), 'decimals_mismatch')
  assert.equal(await one({code: false}), 'missing_code')
  const only = (data, answer) => ({perCall: c => c.method === 'eth_call' && c.params[0].data.startsWith(data) ? answer : undefined})
  for (const data of ['0x313ce567', '0x70a08231']) {
    assert.equal(await one(only(data, {result: '0x'})), 'missing_code', data)
    assert.equal(await one(only(data, {result: abiString('6')})), 'bad_return', data)
    assert.equal(await one(only(data, {result: null})), 'bad_return', data)
    assert.equal(await one(only(data, {error: {code: 3, message: 'execution reverted'}})), 'call_reverted', data)
  }
})

test('CB5. another chain is refused before any balance is asked, and the network is a parameter', async () => {
  for (const chainId of ['0x1237', '0x1', '0xb627']) {
    const rpc = node({chainId})
    assert.deepEqual(await read(rpc), {status: 'chain_mismatch', chainId})
    assert.equal(rpc.requests.length, 1)
  }
  assert.equal((await read(node({chainId: '0x7a69'}), {network: {chainId: 31337}})).chainId, 31337)
  assert.deepEqual(await read(node(), {network: {chainId: 31337}}), {status: 'chain_mismatch', chainId: '0xb626'})
  assert.deepEqual(await read(node({chainId: 46630})), unavailable('rpc_invalid_response'))
})

test('CB6. a block that disappears between the two requests is read again once, then there is no answer', async () => {
  // The first `times` requests that name a block by its hash are answered as if that block did not exist.
  const gone = times => {
    const rpc = node({perCall: c => c.params[1]?.blockHash && Math.ceil(rpc.requests.length / 2) <= times ? {error: {code: -32000, message: 'header not found'}} : undefined})
    return rpc
  }
  const once = gone(1)
  assert.equal((await read(once)).status, 'ok')
  assert.equal(once.requests.length, 4)
  assert.deepEqual(await read(gone(2)), unavailable('block_replaced'))
  assert.deepEqual(await read(gone(2), {coins: [ASSETS[0]]}), unavailable('block_replaced'))
})

test('CB7. transport troubles: named, no amount, and a rate limit is not repeated', async () => {
  assert.deepEqual(await read(node({hang: 3})), unavailable('rpc_unavailable'))
  assert.deepEqual(await read(node({http: [503, 503, 503]})), unavailable('rpc_unavailable'))
  assert.equal((await read(node({http: [503, 503]}))).status, 'ok')
  const limited = node({http: [429]})
  assert.deepEqual(await read(limited), unavailable('rpc_rate_limited'))
  assert.equal(limited.requests.length, 1)
  for (const method of ['eth_chainId', 'eth_getBlockByNumber', 'eth_getBalance', 'eth_call'])
    assert.deepEqual(await read(node({perCall: c => c.method === method ? {error: {code: -32005, message: 'limit'}} : undefined})), unavailable('rpc_rate_limited'), method)
  assert.deepEqual(await read(node({perCall: c => c.params[0] === 'finalized' ? {error: {code: 429, message: 'limit'}} : undefined}), {at: 'finalized'}), unavailable('rpc_rate_limited'))
  for (const override of [() => new Response('not json'), () => new Response('x'.repeat(70_000)), calls => new Response(JSON.stringify(calls.slice(1).map(c => ({jsonrpc: '2.0', id: c.id, result: '0x0'}))))])
    assert.deepEqual(await read(node({override})), unavailable('rpc_invalid_response'))
})

test('CB8. malformed blocks and amounts are refused; the largest possible balance is exact', async () => {
  const head = change => node({perCall: c => c.params[0] === 'latest' ? {result: {number: '0x1', hash: blockHash(1n), timestamp: '0x1', ...change}} : undefined})
  for (const change of [{number: '1'}, {number: '0x01'}, {number: null}, {hash: '0x1'}, {timestamp: quantity(253_402_300_800n)}, {timestamp: undefined}])
    assert.deepEqual(await read(head(change)), unavailable('rpc_invalid_response'), JSON.stringify(change))
  assert.equal((await read(head({}))).block.time, '1970-01-01T00:00:01Z')
  for (const result of ['0x', '', null, 5, '0x' + '1'.repeat(65), '-0x1'])
    assert.deepEqual(await read(node({perCall: c => c.method === 'eth_getBalance' ? {result} : undefined})), unavailable('rpc_invalid_response'), String(result))
  const max = 2n ** 256n - 1n
  assert.deepEqual((await read(node({eth: max, usdg: max}))).assets.map(a => a.amount), [String(max), String(max)])
  assert.deepEqual((await read(node({eth: 0n, usdg: 0n}))).assets.map(a => a.amount), ['0', '0'], 'a real zero is a zero')
})

test('CB9. mistakes of the program throw, and a refused request budget reaches the caller unchanged', async () => {
  const rpc = node()
  for (const [address, coins] of [['0x1', ASSETS], [ADDR + '1', ASSETS], [ADDR, []], [ADDR, [{...USDG, contract: null}]], [ADDR, [{...ASSETS[0], contract: TOKEN}]]])
    await assert.rejects(read(rpc, {address, coins}), /Invalid (address|asset)/)
  assert.equal(rpc.requests.length, 0)
  await assert.rejects(read(rpc, {reserve: async () => { throw new RpcBudgetError('ceiling') }}), RpcBudgetError)
  assert.equal(rpc.requests.length, 0)
})

// Nine situations, three readers. The old ones word their answers differently, so each is brought to: the amount, or none.
const hashOnly = {perCall: c => c.params[1]?.requireCanonical ? {error: {code: -32000, message: 'header not found'}} : undefined}
const situations = [
  ['all well', () => node(), 1_234_560_000n],
  ['a real zero', () => node({usdg: 0n}), 0n],
  ['the largest amount', () => node({usdg: 2n ** 256n - 1n}), 2n ** 256n - 1n],
  ['another chain', () => node({chainId: '0x1237'}), null],
  ['no contract code', () => node({code: false}), null],
  ['a malformed amount', () => node({perCall: c => c.params[0]?.data?.startsWith('0x70a08231') ? {result: '0x1'} : undefined}), null],
  ['a timeout', () => node({hang: 3}), null],
  ['a rate limit', () => node({http: [429]}), null],
  ['a reply that is no JSON', () => node({override: () => new Response('<html>')}), null]
]
test('CB10. in nine situations the new reader and both old ones give the same amount, or all give none', async () => {
  assert.equal(situations.length, 9)
  const amount = r => { const a = r.status === 'ok' ? r.assets.find(x => x.assetId === USDG.assetId) : null; return a?.status === 'ok' ? BigInt(a.amount) : null }
  for (const [name, make, want] of situations) {
    assert.equal(amount(await read(make())), want, `${name}: newest block`)
    assert.equal(amount(await read(make(), {at: 'finalized', coins: [USDG]})), want, `${name}: final block`)
    assert.equal(amount(await wallet(make())), want, `${name}: wallet reader`)
    const h = await holder(make())
    assert.equal(h.status === 'ok' ? h.balance : null, want, `${name}: holder check`)
  }
})
test('CB11. for the wallet reader the whole answer is equal, except where the new one is stricter: other decimals', async () => {
  const states = [() => ({}), () => ({safeLag: 0n}), () => ({safeLag: 0n, finalLag: 0n}), () => ({tags: {safe: false, finalized: false}}), () => ({code: false}),
    () => ({chainId: '0x1'}), () => ({http: [429]}), () => ({hang: 3}), () => ({override: () => new Response('[]')})]
  for (const state of states) {
    const {safe, finalized, ...old} = await wallet(node(state()))   // the old one also returns the two block numbers
    assert.deepEqual(await read(node(state())), old, String(state))
  }
  const other = {decimals: 18n}
  assert.equal((await wallet(node(other))).assets[1].status, 'ok', 'why the new reader checks it every time')
  assert.equal((await read(node(other))).assets[1].errorCode, 'decimals_mismatch')
  assert.deepEqual(await holder(node(other)), {status: 'could_not_check', reason: 'decimals_mismatch'})
  assert.deepEqual([await holder(node(hashOnly)), await read(node(hashOnly))], [{status: 'could_not_check', reason: 'block_not_canonical'}, unavailable('block_replaced')])
})

test('CB12. the network list holds the test network only, equal to the constants in use, and an unknown one is refused', () => {
  assert.deepEqual(NETWORKS.map(n => [n.chainId, n.publicRpc]), [[46630, PUBLIC_TESTNET_RPC]])
  assert.equal(ASSETS.every(a => a.chainId === NETWORKS[0].chainId), true)
  assert.throws(() => networkOf(1), /Unknown network/)
  assert.throws(() => { NETWORKS[0].chainId = 1 }, TypeError)
})
