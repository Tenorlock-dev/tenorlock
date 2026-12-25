// Recorded payments beside the transfers of a made-up wallet: what is said, what is kept, and what the balance then contains.
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { WALLET_NETWORKS } from '../src/local-mcp/networks.ts'
import { closedList } from '../src/local-mcp/network.ts'
import { FEATURES, readRecords } from '../src/records.ts'
import { A, B, KEY, setup } from './fixtures/local-mcp/chain-world.mjs'
import { TRANSFER } from './fixtures/local-mcp/logs.mjs'

const unit = 'USDG', ids = l => l.map(p => p.payment_id), id = r => r.payment.payment_id
const refused = async (w, name, a) => { const r = await w.call(name, a); assert.equal(r.isError, true, r.content[0].text); return r.structuredContent }
const start = async (o = {}) => { const w = setup(o); await w.ok('set_reserve', {unit, amount: '0'}); await w.read(); return w }
const now = async w => (await w.ok('get_overview', {unit})).positions[0]
const dump = w => w.raw(db => JSON.stringify(['accounts', 'balances', 'payments', 'commitments', 'holds'].map(t => db.prepare(`SELECT * FROM ${t}`).all())) + db.prepare('SELECT revision FROM meta').get().revision)

test('LC1. a comparison names four kinds, says which blocks it read, and changes no figure and no record', async () => {
  const w = await start(), p1 = id(await w.pay('40', {date: '2026-12-23'})), p2 = id(await w.pay('41', {date: '2026-12-23'})), [a, b] = [id(await w.pay('5')), id(await w.pay('5'))]
  w.wait(); w.move(40); w.move(5); w.move(7); w.move(0); w.wait(); const before = dump(w)
  const r = await w.compare()
  assert.equal(dump(w), before)
  assert.deepEqual([r.suggested.map(s => ids(s.payments)), r.several_ways.map(s => ids(s.payments)), ids(r.not_found), r.not_recorded.map(t => t.amount)], [[[p1]], [[a, b]], [p2], ['7']])
  assert.deepEqual([r.read.from_day, r.read.to_day, r.read.complete, r.ignored_transfers.zero_amount], ['2026-12-23', '2026-12-23', true, 1]); assert.equal(r.read.first_time, '2026-12-23T00:00:00Z')
  for (const part of [`blocks ${r.read.first_block} to ${r.read.last_block}`, 'Nothing was changed', 'It does not mean that a payment was not made', 'Payments in ETH are not compared']) assert.ok(r.summary.includes(part), part)
  assert.doesNotMatch(JSON.stringify(r), new RegExp(`${KEY}|node\\.example|${A}|${B}|0x[0-9a-f]{64}`))
})
test('LC2. only a confirmed match is kept, and then the block says whether the balance contains the payment', async () => {
  const w = await start(), early = id(await w.pay('40')), late = id(await w.pay('30'))
  assert.equal((await now(w)).available, '930'); w.wait(); w.move(40, {ago: 30}); w.set(960)
  await w.ok('read_balance', {unit, payments: [{payment_id: early, in_balance: 'unknown'}, {payment_id: late, in_balance: 'no'}]})
  assert.deepEqual([(await now(w)).available, (await now(w)).available_at_most], ['890', '930'])
  w.wait(); w.move(30); const r = await w.compare(), t = p => r.suggested.find(s => ids(s.payments).includes(p)).transfer.transfer_id
  const x = await w.ok('confirm_match', {payment_ids: [early], transfer_id: t(early)}); assert.deepEqual([x.now.available, x.in_balance_changed, x.payments[0].matched_with_transfer_of], ['930', [early], '2026-12-23'])
  const y = await w.ok('confirm_match', {payment_ids: [late], transfer_id: t(late)}); assert.deepEqual([y.now.available, y.in_balance_changed], ['930', undefined], 'after the block of the balance')
  assert.equal((await w.ok('confirm_match', {payment_ids: [late], transfer_id: t(late)})).repeated, true)
  // The next reading asks about neither: their blocks are known.
  w.wait(); w.set(930); const next = await w.read(); assert.equal(next.now.available, '930')
  assert.deepEqual((await w.ok('list_payments', {unit})).payments.map(p => p.in_balance), ['yes', 'yes'])
  // A user who says otherwise is told what stands against it.
  w.wait(); assert.equal((await refused(w, 'read_balance', {unit, payments: [{payment_id: late, in_balance: 'no'}]})).error, 'payment_is_matched')
})
test('LC3. one transfer for several commitments: together at most its amount, and no part twice', async () => {
  const w = await start(), [a, b, c] = [id(await w.pay('40')), id(await w.pay('60')), id(await w.pay('1'))]; w.wait(); w.move(100)
  const r = await w.compare(), t = r.suggested[0].transfer.transfer_id; assert.deepEqual([ids(r.suggested[0].payments).sort(), ids(r.not_found)], [[a, b].sort(), [c]])
  assert.equal((await refused(w, 'confirm_match', {payment_ids: [a, b, c], transfer_id: t})).error, 'match_too_large')
  assert.equal((await w.ok('confirm_match', {payment_ids: [a], transfer_id: t})).transfer.left, '60')
  const over = await w.call('confirm_match', {payment_ids: [b, c], transfer_id: t}); assert.match(over.content[0].text, /Left of this transfer: 60\./)
  assert.equal((await w.ok('confirm_match', {payment_ids: [b], transfer_id: t})).transfer.left, '0')
  assert.equal((await refused(w, 'confirm_match', {payment_ids: [c], transfer_id: t})).error, 'match_too_large')
  w.wait(); const again = await w.compare(); assert.deepEqual([ids(again.confirmed).sort(), again.suggested, again.not_recorded], [[a, b].sort(), [], []])
})
test('LC4. the way back: a match is taken away, and an undone payment frees its transfer', async () => {
  const w = await start(), a = id(await w.pay('40')); w.wait(); w.move(40); w.wait()
  const r = await w.compare(), t = r.suggested[0].transfer.transfer_id, other = id(await w.pay('40'))
  await w.ok('confirm_match', {payment_ids: [a], transfer_id: t}); assert.equal((await refused(w, 'confirm_match', {payment_ids: [other], transfer_id: t})).error, 'match_too_large')
  const back = await w.ok('confirm_match', {payment_ids: [a], take_back: true}); assert.deepEqual([back.repeated, back.payments[0].in_balance, back.payments[0].matched_with_transfer_of], [false, 'unknown', undefined]); assert.match(back.summary, /not known any more/)
  assert.equal((await w.ok('confirm_match', {payment_ids: [a], take_back: true})).repeated, true)
  await w.ok('confirm_match', {payment_ids: [other], transfer_id: t}); await w.ok('undo_payment', {payment_id: other})
  assert.equal((await w.ok('list_payments', {unit, status: 'undone'})).payments[0].matched_with_transfer_of, undefined)
  assert.equal((await w.ok('confirm_match', {payment_ids: [a], transfer_id: t})).transfer.left, '0')
  assert.equal((await refused(w, 'confirm_match', {payment_ids: [other], transfer_id: t})).error, 'match_undone')
  assert.equal((await refused(w, 'confirm_match', {payment_ids: [a], transfer_id: t, take_back: true})).error, 'transfer_or_back'); assert.equal((await refused(w, 'confirm_match', {payment_ids: [a]})).error, 'transfer_or_back')
})
test('LC5. the block of a match is replaced: the match goes, and the payment is asked about again', async () => {
  for (const [http, name] of [[false, 'gone'], [true, 'cannot be seen']]) {
    const w = await start(), a = id(await w.pay('40')); w.wait(); w.move(40, {ago: 5}); w.set(960); const r = await w.compare(); await w.ok('confirm_match', {payment_ids: [a], transfer_id: r.suggested[0].transfer.transfer_id})
    w.wait(); if (http) { const old = w.rpc.state.perCall; w.rpc.state.perCall = c => c.method === 'eth_getBlockByNumber' && /^0x/.test(c.params[0]) ? {error: {code: -32000, message: 'no'}} : old(c) } else { w.rpc.state.fork = 'b'; w.rpc.list.length = 0; w.set(1000) }
    const q = await refused(w, 'read_balance', {unit}); assert.deepEqual([q.error, ids(q.payments)], ['payments_not_placed', [a]], name)
    const x = await w.ok('read_balance', {unit, reading_id: q.reading_id, payments: [{payment_id: a, in_balance: http ? 'yes' : 'no'}]})
    assert.deepEqual([x.matches_removed, x.now.available, (await w.ok('list_payments', {unit})).payments[0].matched_with_transfer_of], http ? [undefined, '960', '2026-12-23'] : [[a], '960', undefined], name)
    if (!http) { w.wait(); assert.deepEqual(ids((await w.compare()).not_found), [a]) }
  }
})
test('LC6. only a transfer that was read, of this wallet, coin and network; nobody can name one', async () => {
  const w = await start(), a = id(await w.pay('40')), usd = (await w.ok('record_payment', {unit: 'USD', amount: '40', separate: true})).payment.payment_id, card = id(await w.pay('40', {in_balance: 'elsewhere'})); w.wait(); w.move(40); w.rpc.transfer(w.head(), B, A, 40_000_000n); w.rpc.transfer(w.head(), A, B, 40_000_000n, {contract: B})
  const r = await w.compare(), t = r.suggested[0].transfer.transfer_id; assert.deepEqual([ids(r.suggested[0].payments), r.not_compared.elsewhere, r.not_recorded], [[a], 1, []])
  assert.equal((await refused(w, 'confirm_match', {payment_ids: [a], transfer_id: 'trf_' + '0'.repeat(32)})).error, 'transfer_gone')
  for (const [p, code] of [[usd, 'match_other_currency'], [card, 'match_elsewhere']]) assert.equal((await refused(w, 'confirm_match', {payment_ids: [p], transfer_id: t})).error, code)
  for (const payment_ids of [[], [a, a], ['x'], 'x', Array(13).fill(a)]) assert.equal((await refused(w, 'confirm_match', {payment_ids, transfer_id: t})).problems?.[0]?.code ?? 'invalid_payment_ids', 'invalid_payment_ids')
  w.wait(16 * 60_000); assert.equal((await refused(w, 'confirm_match', {payment_ids: [a], transfer_id: t})).error, 'transfer_gone')
  const list = closedList(A, [B]), topics = [TRANSFER, '0x' + A.slice(2).padStart(64, '0')], q = {address: B, fromBlock: '0x1', toBlock: '0x2', topics}, ok = p => list({method: 'eth_getLogs', params: [p]})
  assert.equal(ok(q), true); for (const p of [{...q, address: A}, {...q, address: [B]}, {...q, toBlock: 'latest'}, {...q, topics: [TRANSFER]}, {...q, topics: [TRANSFER, null, topics[1]]}, {...q, topics: [TRANSFER, '0x' + B.slice(2).padStart(64, '0')]}, {address: B, topics}, {...q, blockHash: '0x1'}]) assert.equal(ok(p), false, JSON.stringify(p))
})
test('LC7. days, limits and faults: a clear refusal, no list and no change', async () => {
  const w = await start(), ask = a => refused(w, 'compare_payments', {unit, from: '2026-12-23', ...a}), a = id(await w.pay('40')); w.wait(); const sent = w.sent(), before = dump(w)
  for (const [q, code] of [[{unit: 'ETH'}, 'not_comparable'], [{from: '2026-12-24'}, 'future_date'], [{from: '2026-12-22', to: '2026-12-21'}, 'days_wrong'], [{from: '2026-11-22'}, 'too_many_days'], [{unit: 'USD'}, 'invalid_choice'], [{from: '2026-02-30'}, 'invalid_date']]) { const r = await ask(q); assert.equal(r.problems?.[0]?.code ?? r.error, code) }
  assert.equal(w.sent(), sent, 'nothing was sent')
  w.rpc.state.http = [429]; const f = await w.call('compare_payments', {unit, from: '2026-12-23'}); assert.equal(f.structuredContent.error, 'rpc_rate_limited'); assert.match(f.content[0].text, /says nothing about any payment/); assert.equal((await ask({})).error, 'read_too_soon'); assert.equal(dump(w), before)
  w.wait(); w.rpc.limits.blocks = 10; const part = await w.compare(); assert.deepEqual([part.read.complete, part.read.stopped, ids(part.not_found), part.not_found.map(p => p.whole_time_read)], [false, 'own_request_limit', [a], [false]]); assert.match(part.summary, /Only this part of the days/)
  // Before the first reading there is nothing to compare with, and the settings are needed as for a reading.
  const fresh = setup(); assert.equal((await refused(fresh, 'compare_payments', {unit, from: '2026-12-23'})).error, 'read_first'); assert.equal(fresh.sent(), 0)
  await fresh.ok('set_balance', {unit, amount: '5'}); assert.equal((await refused(fresh, 'compare_payments', {unit, from: '2026-12-23'})).error, 'read_first')
})
test('LC8. a records file says the day of a match and nothing else of it; opened again, the day is all that is known', async () => {
  const w = await start(), a = id(await w.pay('40')); w.wait(); const t = w.move(40); w.set(960); const r = await w.compare(); await w.ok('confirm_match', {payment_ids: [a], transfer_id: r.suggested[0].transfer.transfer_id})
  const {file} = await w.ok('export_records'), text = readFileSync(file.replace(/^~/, homedir()), 'utf8'), read = readRecords(text, {supports: [...FEATURES]}, '2026-12-23T13:00:00Z')
  assert.deepEqual([read.ok, read.records.payments[0].match], [true, {day: '2026-12-23'}]); for (const x of [t.tx, A, B, String(t.n), KEY]) assert.ok(!text.includes(x))
  const n = setup(); await n.ok('import_records', {path: file}); assert.equal((await n.ok('list_payments', {unit})).payments[0].matched_with_transfer_of, '2026-12-23')
  const q = await refused(n, 'read_balance', {unit}); assert.deepEqual([q.error, ids(q.payments)], ['payments_not_placed', [a]], 'which transfer it was is not known here')
})
test('LC9. another wallet on the same network: matches with the old one go', async () => {
  const w = await start(), a = id(await w.pay('40')); w.wait(); w.move(40); w.set(960); const r = await w.compare(); await w.ok('confirm_match', {payment_ids: [a], transfer_id: r.suggested[0].transfer.transfer_id})
  const o = setup({address: B, file: w.file, time: w.time}); o.set(500); o.wait(); assert.equal((await refused(o, 'compare_payments', {unit, from: '2026-12-23'})).error, 'other_wallet_compared'); assert.equal(o.sent(), 0)
  const q = await refused(o, 'read_balance', {unit, change_wallet: true}); const x = await o.ok('read_balance', {unit, reading_id: q.reading_id, payments: [{payment_id: a, in_balance: 'no'}], correction: true}); assert.deepEqual(x.matches_removed, [a])
})
test('LC10. a transfer in the very block of the reading is in the balance', async () => {
  const w = await start(), a = id(await w.pay('40')); w.wait(); w.move(40); w.set(960); const r = await w.compare(); assert.equal(r.suggested[0].transfer.time, r.read.last_time)
  assert.equal((await w.ok('confirm_match', {payment_ids: [a], transfer_id: r.suggested[0].transfer.transfer_id})).now.available, '960')          // still the balance of 1000 from before
  const x = await w.read(); assert.deepEqual([x.reading.block_time, x.now.available], [r.read.last_time, '960'])
})
