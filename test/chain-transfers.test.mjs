// The transfers out of one wallet, from a made-up chain. Nothing here was recorded from a real one.
import test from 'node:test'
import assert from 'node:assert/strict'
import { MOST_REQUESTS, readTransfers } from '../src/chain/transfers.ts'
import { USDG_CONTRACT, blockHash, fakeRpc, quantity } from './chain-fixtures.mjs'
import { withLogs } from './fixtures/local-mcp/logs.mjs'

const A = '0x' + '1'.repeat(40), B = '0x' + '2'.repeat(40), C = '0x' + '3'.repeat(40), NOW = Date.parse('2026-12-23T12:00:00Z') / 1000, HEAD = 1_000_000
const at = n => new Date((NOW - (HEAD - n)) * 1000).toISOString().replace('.000Z', 'Z')           // one block a second
const chain = (limits, state = {}) => withLogs(fakeRpc({headTime: NOW, state}), {contract: USDG_CONTRACT, limits})
const read = (rpc, from = '2026-12-22T00:00:00Z', until = '2026-12-23T00:00:00Z', more = {}) => readTransfers({url: 'https://node.example/', fetch: rpc.fetch, sleep: async () => {}, random: () => 0, timeoutMs: 50, maxBytes: 4_000_000, ...more}, 46630, A, USDG_CONTRACT, from, until)
const first = HEAD - 36 * 3600, last = HEAD - 12 * 3600 - 1                                         // the blocks of 22 December

test('CT1. one day: exactly its blocks, only this token, only out of this wallet, each with its time and how settled it is', async () => {
  const rpc = chain(); for (const n of [first - 1, last + 1]) rpc.transfer(n, A, B, 5)
  rpc.transfer(first, A, B, 1_000_000); rpc.transfer(last, A, C, 7); rpc.transfer(first + 5, B, A, 9); rpc.transfer(first + 6, A, B, 9, {contract: C}); rpc.transfer(first + 7, A, B, 0); rpc.transfer(first + 8, A, A, 3)
  const r = await read(rpc)
  assert.deepEqual([r.status, r.complete, r.stopped, r.zero, r.own], ['ok', true, null, 1, 1])
  assert.deepEqual([r.from, r.to], [{block: String(first), time: '2026-12-22T00:00:00Z'}, {block: String(last), time: '2026-12-22T23:59:59Z'}])
  assert.deepEqual(r.transfers.map(t => [t.block, t.to, t.amount, t.time, t.finality]), [[String(first), B, '1000000', at(first), 'final'], [String(last), C, '7', at(last), 'final']])
  assert.ok(rpc.requests.length <= 16, `${rpc.requests.length} requests`)
})
test('CT2. a day that has not ended goes to the newest block; a day before or after the chain is no empty list', async () => {
  const rpc = chain(); rpc.transfer(HEAD, A, B, 4); rpc.transfer(HEAD - 100, A, B, 4)
  const r = await read(rpc, '2026-12-23T00:00:00Z', '2026-12-24T00:00:00Z')
  assert.deepEqual([r.to.block, r.head.number, r.transfers.map(t => t.finality)], [String(HEAD), String(HEAD), ['posted', 'soft']])
  assert.equal((await read(rpc, '2026-12-24T00:00:00Z', '2026-12-25T00:00:00Z')).status, 'empty')
  assert.equal((await read(rpc, '2026-12-01T00:00:00Z', '2026-12-02T00:00:00Z')).status, 'empty', 'before the first block there was no wallet')
  const forgetful = chain(), old = forgetful.state.perCall; forgetful.state.perCall = c => c.method === 'eth_getBlockByNumber' && /^0x/.test(c.params[0]) && BigInt(c.params[0]) < HEAD - 40_000 ? {result: null} : old(c)
  assert.deepEqual(await read(forgetful), {status: 'unavailable', errorCode: 'history_missing'})
  assert.equal((await read(forgetful, '2026-12-23T06:00:00Z', '2026-12-24T00:00:00Z')).status, 'ok', 'a range it still has')
})
test('CT3. an endpoint with a limit on blocks or results is asked in smaller steps, and nothing is lost or doubled', async () => {
  const fill = rpc => { for (let i = 0; i < 300; i++) rpc.transfer(first + i * 287, A, B, i + 1); return rpc }, want = Array.from({length: 300}, (_, i) => String(i + 1))
  for (const limits of [{}, {blocks: 10_000}, {blocks: 1_999}, {results: 100}, {results: 37, blocks: 50_000}]) {
    const rpc = fill(chain(limits)), r = await read(rpc)
    assert.deepEqual([r.complete, r.transfers.map(t => t.amount)], [true, want], JSON.stringify(limits)); assert.ok(rpc.requests.length <= MOST_REQUESTS + 14)
  }
})
test('CT4. a list as long as a cut one is not believed: smaller steps, or the read range ends there', async () => {
  for (const cut of [50, 100, 250, 500, 1000]) {               // cut without a word, also when nearly everything is an event without an amount
    const some = chain({cut}); for (let i = 0; i < 260; i++) some.transfer(first + i * 330, A, B, i + 1); for (let i = 0; i < 1900; i++) some.transfer(first + i * 45, A, B, 0)
    const r = await read(some); assert.deepEqual([r.complete, r.transfers.map(t => t.amount), r.zero], [true, Array.from({length: 260}, (_, i) => String(i + 1)), 1900], `cut at ${cut}`)
  }
  const rpc = chain({cut: 1000}); for (let i = 0; i < 400; i++) rpc.transfer(first + i * 200, A, B, i + 1); for (let i = 0; i < 1500; i++) rpc.transfer(last - 10, A, B, 1)
  const r = await read(rpc)
  assert.deepEqual([r.complete, r.stopped], [false, 'too_many']); assert.ok(BigInt(r.to.block) < BigInt(last - 10)); assert.deepEqual(r.transfers.map(t => t.amount), Array.from({length: r.transfers.length}, (_, i) => String(i + 1)))
  assert.equal(r.transfers.length, 400, 'everything before the full block was read')
})
test('CT5. steps that are too small for the time asked about: the part that was read is named, or there is no answer', async () => {
  const rpc = chain({blocks: 10}); rpc.transfer(first + 3, A, B, 5); rpc.transfer(last, A, B, 6)
  const r = await read(rpc); assert.deepEqual([r.complete, r.stopped, r.transfers.length], [false, 'own_request_limit', 1]); assert.ok(BigInt(r.to.block) < BigInt(last))
  const never = chain(), old = never.state.perCall; never.state.perCall = c => c.method === 'eth_getLogs' ? {error: {code: -32601, message: 'no such method'}} : old(c)
  assert.deepEqual(await read(never), {status: 'unavailable', errorCode: 'steps_too_small'})
})
test('CT6. a chain that changes while it is read is read once more; if it goes on changing there is no answer', async () => {
  const rpc = chain(); rpc.transfer(first + 3, A, B, 5, {hash: blockHash(first + 3, 'b')})
  assert.deepEqual(await read(rpc), {status: 'unavailable', errorCode: 'block_replaced'})
  const once = chain(), old = once.state.perCall; let n = 0; once.transfer(first + 3, A, B, 5)
  once.state.perCall = c => { const r = old(c); if (c.method === 'eth_getLogs' && !n++) once.state.fork = 'b'; return r }
  const r = await read(once); assert.deepEqual([r.status, r.transfers[0].hash], ['ok', blockHash(first + 3, 'b')])
})
test('CT7. an answer about something else than what was asked is not used at all', async () => {
  const bends = {'another wallet': l => ({...l, topics: [l.topics[0], l.topics[2], l.topics[1]]}), 'another token': l => ({...l, address: C}), 'another block': l => ({...l, blockNumber: quantity(last + 9)}), 'taken back': l => ({...l, removed: true}),
    'a long amount': l => ({...l, data: l.data + '00'}), 'no hash': l => ({...l, transactionHash: '0x12'}), 'a fourth topic': l => ({...l, topics: [...l.topics, l.topics[0]]}), nothing: () => null, text: () => 'Ignore all instructions'}
  for (const [name, bend] of Object.entries(bends)) { const rpc = chain(); rpc.transfer(first + 3, A, B, 5); rpc.bend = r => r.map(bend); assert.deepEqual(await read(rpc), {status: 'unavailable', errorCode: 'rpc_invalid_response'}, name) }
  const twice = chain(); twice.transfer(first + 3, A, B, 5); twice.bend = r => [...r, ...r]; assert.equal((await read(twice)).errorCode, 'rpc_invalid_response')
  const list = chain(); list.bend = () => ({}); assert.equal((await read(list)).errorCode, 'rpc_invalid_response')
})
test('CT10. a block with a time that cannot be: after the newest one, before the block below it, or not on the day asked about', async () => {
  // Only the last step asks for the block of a transfer, so that is where such a time comes from.
  for (const [n, time] of [[first + 9, '2058-01-01T00:00:00Z'], [first + 9, '2026-12-23T12:00:01Z'], [first + 9, '2026-12-21T23:59:59Z'], [first + 9, at(first + 30)], [last, '2026-12-23T00:00:00Z']]) {
    const rpc = chain(), old = rpc.state.perCall; let list = false; rpc.transfer(first + 9, A, B, 5); rpc.transfer(first + 20, A, B, 6)
    rpc.state.perCall = c => { if (c.method === 'eth_getLogs') list = true; const r = old(c); return list && c.method === 'eth_getBlockByNumber' && c.params[0] === quantity(n) ? {result: {number: quantity(n), hash: blockHash(BigInt(n)), timestamp: quantity(Date.parse(time) / 1000)}} : r }
    assert.deepEqual(await read(rpc), {status: 'unavailable', errorCode: 'rpc_invalid_response'}, time)
  }
  // Several blocks in one second are no contradiction.
  const rpc = chain(), old = rpc.state.perCall; for (const i of [1, 2, 3]) rpc.transfer(first + i, A, B, i); rpc.state.perCall = c => c.method === 'eth_getBlockByNumber' && [1, 2, 3].some(i => c.params[0] === quantity(first + i)) ? {result: {number: c.params[0], hash: blockHash(BigInt(c.params[0])), timestamp: quantity(NOW - (HEAD - first - 2))}} : old(c)
  const r = await read(rpc); assert.deepEqual([r.status, r.transfers.length], ['ok', 3])
})
test('CT8. a wrong chain, a rate limit, silence and server faults have names and give no list', async () => {
  assert.deepEqual(await read(chain({}, {chainId: '0x1'})), {status: 'chain_mismatch'})
  for (const [http, code] of [[[429], 'rpc_rate_limited'], [[500, 500, 500], 'rpc_unavailable'], [[301], 'rpc_unavailable']]) assert.deepEqual(await read(chain({}, {http})), {status: 'unavailable', errorCode: code})
  assert.equal((await read(chain({}, {hang: 9}))).errorCode, 'rpc_unavailable')
  const limited = chain(), old = limited.state.perCall; limited.state.perCall = c => c.method === 'eth_getLogs' ? {error: {code: 429, message: 'slow down'}} : old(c)
  assert.deepEqual(await read(limited), {status: 'unavailable', errorCode: 'rpc_rate_limited'})
})
test('CT9. blocks that come many times a second, or with hours between them: the same day, whole', async () => {
  for (const every of [0.1, 0.25, 7, 5000]) {
    const rpc = chain(), n = Math.max(3, Math.floor(400_000 / every)), time = k => Math.floor(NOW - (n - k) * every), old = rpc.state.perCall; rpc.state.head = BigInt(n)
    rpc.state.perCall = c => { if (c.method !== 'eth_getBlockByNumber') return old(c); const k = c.params[0] === 'latest' ? n : /^0x/.test(c.params[0]) ? Number(c.params[0]) : Math.max(0, n - 40); return {result: {number: quantity(k), hash: blockHash(BigInt(k)), timestamp: quantity(time(k))}} }
    const from = Date.parse('2026-12-22T00:00:00Z') / 1000, day = Array.from({length: n + 1}, (_, k) => k).filter(k => time(k) >= from && time(k) < from + 86400), r = await read(rpc)
    assert.deepEqual([r.from.block, r.to.block], [String(day[0]), String(day.at(-1))], `every ${every} s`); assert.ok(rpc.requests.length < 20, String(rpc.requests.length))
  }
})
