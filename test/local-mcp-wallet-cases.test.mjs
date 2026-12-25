// Single courses of events with a wallet in which a figure, a question or a sentence would easily go wrong.
// All answers of the network are made up. Nothing leaves this computer.
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { FEATURES, readRecords } from '../src/records.ts'
import { A, B, setup } from './fixtures/local-mcp/chain-world.mjs'
import { MIN } from './fixtures/local-mcp/world.mjs'
import { blockHash } from './chain-fixtures.mjs'

const unit = 'USDG', id = r => r.payment.payment_id, ids = l => l.map(p => p.payment_id)
const path = r => r.file.replace(/^~/, homedir()), records = r => readRecords(readFileSync(path(r), 'utf8'), {supports: [...FEATURES]}, '2026-12-25T00:00:00Z')
const refused = async (w, name, a) => { const r = await w.call(name, a); assert.equal(r.isError, true, r.content[0].text); return {...r.structuredContent, text: r.content[0].text} }
const start = async (o = {}) => { const w = setup(o); await w.ok('set_reserve', {unit, amount: '0'}); await w.read(); return w }
const now = async (w, u = unit) => (await w.ok('get_overview', {unit: u})).positions[0]
const listed = async (w, p) => (await w.ok('list_payments', {unit})).payments.find(x => x.payment_id === p)
// The user confirms the first thing that fits.
const match = async (w, p) => { const r = await w.compare(), s = r.suggested.find(x => ids(x.payments).includes(p)); return w.ok('confirm_match', {payment_ids: [p], transfer_id: s.transfer.transfer_id}) }

test('WC1. the first question about payments names "elsewhere": before it a card payment was already recorded', async () => {
  for (const typed of [false, true]) {
    const w = setup(); await w.ok('set_reserve', {unit, amount: '0'}); if (typed) await w.typed('1300')
    const card = id(await w.ok('record_payment', {unit, amount: '300', ...(typed ? {in_balance: 'no', balance_number: 1} : {})}))
    const q = await refused(w, 'read_balance', {unit}); assert.equal(q.error, 'payments_not_placed'); assert.match(q.text, /by card, the answer is "elsewhere"/)
    assert.equal((await w.read({reading_id: q.reading_id, payments: [{payment_id: card, in_balance: 'elsewhere'}]})).now.available, '1000')
  }
})
test('WC2. ETH first and then USDG from the same reading: a confirmed match is known there as well', async () => {
  for (const order of [['ETH', unit], [unit, 'ETH']]) {
    const w = await start(), a = id(await w.pay('40')); w.wait(); w.move(40); await match(w, a); w.wait(); w.set(960)
    for (const u of order) await w.ok('read_balance', {unit: u})
    assert.deepEqual([(await now(w)).available, (await listed(w, a)).in_balance], ['960', 'yes'], order.join())
    // And the other way round: a transfer after the block of the reading is not in it, whatever is said.
    const b = id(await w.pay('10')); w.wait(); const asked = await refused(w, 'read_balance', {unit}); assert.deepEqual(ids(asked.payments), [b])
  }
})
test('WC3. the block of the balance was replaced: the number of a block does not say what the balance contains', async () => {
  // Read before the replacement; on the new chain the transfer has a smaller number, but it was not in what was read.
  const w = await start(), a = id(await w.pay('100')); w.wait(); w.rpc.state.fork = 'b'; w.move(100, {ago: 125}); w.set(900)
  const x = await match(w, a); assert.deepEqual([x.now.available, x.now.available_at_most, x.in_balance_not_known, x.payments[0].in_balance], ['900', '1000', [a], 'unknown']); assert.match(x.summary, /is not known.*is subtracted until the next reading/)
  w.wait(); assert.equal((await w.read()).now.available, '900', 'the next reading settles it without a question')
  // Read with the transfer in it; on the new chain it has a larger number.
  const v = setup(); v.set(900); await v.ok('set_reserve', {unit, amount: '0'}); await v.read(); const p = id(await v.pay('100', {in_balance: 'yes'})); v.wait(); v.rpc.state.fork = 'b'; v.move(100, {ago: 60})
  const y = await match(v, p); assert.deepEqual([y.now.available, y.now.available_at_most, y.in_balance_not_known], ['800', '900', [p]]); v.wait(); assert.equal((await v.read()).now.available, '900')
  // A list from before a newer reading, on the other chain.
  const u = await start(), c = id(await u.pay('100')); u.wait(); u.move(100); const r = await u.compare(); u.wait(); u.rpc.state.fork = 'b'; u.rpc.list.length = 0
  const q = await refused(u, 'read_balance', {unit}); await u.read({reading_id: q.reading_id, payments: [{payment_id: c, in_balance: 'no'}]})
  const z = await u.ok('confirm_match', {payment_ids: [c], transfer_id: r.suggested[0].transfer.transfer_id}); assert.deepEqual([z.now.available, z.now.available_at_most, z.balance_is_newer], ['900', undefined, true], 'the answer of the user stays')
  // The endpoint does not show the block of the balance.
  const k = await start(), d = id(await k.pay('100')); k.wait(); k.move(100, {ago: 30}); const old = k.rpc.state.perCall; k.rpc.state.perCall = c => c.method === 'eth_getBlockByNumber' && c.params[0] === '0x' + (1_000_000).toString(16) ? {error: {code: -32000, message: 'no'}} : old(c)
  assert.deepEqual((await match(k, d)).in_balance_not_known, [d])
})
test('WC4. answers within a minute of a reading are refused by name, and count after the minute', async () => {
  const w = await start(), a = id(await w.pay('100', {in_balance: 'yes'})); w.wait(); await w.read(); w.wait(20_000); const sent = w.sent()
  for (const more of [{correction: true, payments: [{payment_id: a, in_balance: 'no'}]}, {payments: [{payment_id: 'pay_' + '0'.repeat(32), in_balance: 'yes'}]}, {still_included: true}]) {
    const r = await refused(w, 'read_balance', {unit, ...more}); assert.equal(r.error, 'answers_not_used'); assert.match(r.text, /was not used.*must not be sent for the next one\. In 40 seconds, call read_balance/)
  }
  assert.equal(w.sent(), sent); assert.equal((await w.read()).repeated, true); w.wait(41_000)
  assert.equal((await w.read({correction: true, payments: [{payment_id: a, in_balance: 'no'}]})).now.available, '900')
})
test('WC5. a match that came with a file is taken back: whether the balance contains the payment is not known any more', async () => {
  const w = await start(), a = id(await w.pay('100')); w.wait(); w.move(100); await match(w, a); w.wait(); w.set(900); await w.read()
  const n = setup(); await n.ok('import_records', {path: path(await w.ok('export_records'))}); assert.equal((await now(n)).available, '900')
  const r = await n.ok('confirm_match', {payment_ids: [a], take_back: true}); assert.deepEqual([r.payments[0].in_balance, r.now.available, r.now.available_at_most], ['unknown', '800', '900']); assert.match(r.summary, /not known any more/)
})
test('WC6. another wallet in the settings: the question comes for a coin that was never read as well, and only once', async () => {
  const w = await start(), o = setup({address: B, file: w.file, time: w.time, node: w.rpc}); o.set(400, 3); w.wait(); const sent = w.sent()
  assert.equal((await refused(o, 'read_balance', {unit: 'ETH'})).error, 'other_wallet'); assert.equal(w.sent(), sent)
  const r = await o.read({unit: 'ETH', change_wallet: true}); assert.equal(r.now.balance, '3')
  const usdg = await now(o); assert.deepEqual([usdg.balance, usdg.balance_of_the_wallet_before], ['1000', true]); assert.match((await o.ok('get_overview', {unit})).summary, /from the wallet that was in the settings before\. Read it again/)
  assert.deepEqual([(await o.read()).now.balance, (await now(o)).balance_of_the_wallet_before], ['400', undefined])
  w.wait(); assert.equal((await refused(w, 'read_balance', {unit: 'ETH'})).error, 'other_wallet', 'and back')
})
test('WC7. a reading that waits for an answer did not fail: not in an answer, not in a file, and not while another program reads', async () => {
  const w = await start(), a = id(await w.pay('100')); w.wait(); const q = await refused(w, 'read_balance', {unit}), waits = await now(w)
  assert.deepEqual([waits.failed_reading, waits.reading_waits_for_an_answer], [undefined, {at: '2026-12-23T12:02:00Z'}]); const text = (await w.ok('get_overview', {unit})).summary; assert.match(text, /is not saved yet, because it asked about payments/); assert.doesNotMatch(text, /failed|stopped/)
  w.wait(5 * MIN); assert.equal((await now(w)).failed_reading, undefined, 'also later'); assert.equal(records(await w.ok('export_records')).records.accounts[0].failed_reading, undefined)
  await w.read({reading_id: q.reading_id, payments: [{payment_id: a, in_balance: 'no'}]}); assert.equal((await now(w)).reading_waits_for_an_answer, undefined)
  // A second program asks while the first one is waiting for the network.
  w.wait(); let go; const gate = new Promise(done => { go = done }), real = w.rpc.fetch; w.rpc.fetch = async (...x) => { await gate; return real(...x) }
  const other = setup({file: w.file, time: w.time, node: w.rpc}), under_way = w.call('read_balance', {unit}); await new Promise(r => setTimeout(r, 50))
  assert.deepEqual([(await now(other)).failed_reading, records(await other.ok('export_records')).records.accounts[0].failed_reading], [undefined, undefined]); go(); await under_way
  // A program that was stopped is still told, and so is what failed after the question.
  w.wait(); w.rpc.fetch = real; w.rpc.state.http = [429]; await refused(w, 'read_balance', {unit}); assert.equal((await now(w)).failed_reading.reason, 'rpc_rate_limited')
})
test('WC8. a call that saves nothing leaves nothing that shows, and a file can still be opened', async () => {
  const w = await start(), file = await w.ok('export_records')
  w.wait(); w.rpc.state.http = [500, 500, 500, 500]; const r = await refused(w, 'read_balance', {unit: 'ETH'}); assert.deepEqual([r.error, r.now], ['rpc_unavailable', undefined])
  await refused(w, 'read_balance', {unit: 'ETH'})
  assert.deepEqual([(await w.ok('get_overview')).positions.map(p => p.unit), records(await w.ok('export_records')).records.accounts.map(a => a.unit)], [[unit], [unit]])
  const n = setup(); n.rpc.state.http = [500, 500, 500, 500]; await refused(n, 'read_balance', {unit}); assert.equal((await n.ok('get_overview')).saved, false)
  assert.equal((await n.ok('import_records', {path: path(file)})).positions[0].balance, '1000')
})
test('WC9. an earlier version answered "no" for a payment marked "elsewhere": the mark gives way, and a file can be saved', async () => {
  for (const said of ['no', 'unknown']) {
    const w = await start(), a = id(await w.pay('40', {in_balance: 'elsewhere'})); w.raw(db => db.prepare('UPDATE payments SET in_balance = ?, in_balance_seq = NULL WHERE id = ?').run(said, a))
    assert.deepEqual([(await listed(w, a)).in_balance, (await now(w)).available], [said, '960']); const r = records(await w.ok('export_records')); assert.deepEqual([r.ok, r.records.payments[0].paid_elsewhere], [true, undefined])
    w.wait(); w.move(40); assert.equal((await match(w, a)).payments[0].in_balance, 'no')
  }
})
test('WC10. an endpoint with small steps: every answer goes on where the last one stopped, until the day is read', async () => {
  const w = await start(), a = id(await w.pay('40')); w.wait(); w.move(40); w.rpc.limits.blocks = 10; let from = '2026-12-23', r, n = 0, until = ''
  do { w.wait(); r = await w.compare(from); if (!r.read.complete) { assert.ok(r.read.last_time > until && r.read.go_on_from === r.read.last_time); assert.match(r.summary, new RegExp(`ask again with from ${r.read.last_time} and to 2026-12-23\\. Transfers of that second are then shown again`)); from = until = r.read.go_on_from } } while (!r.read.complete && ++n < 40)
  assert.deepEqual([r.read.complete, r.suggested.map(s => ids(s.payments))], [true, [[a]]]); assert.ok(n > 2)
  for (const [bad, code] of [['2026-12-23T25:00:00Z', 'invalid_date'], ['2026-12-23T10:00', 'invalid_date'], ['2026-12-24T00:00:00Z', 'future_date']]) assert.equal((await refused(w, 'compare_payments', {unit, from: bad})).problems[0].code, code)
  // One block that the endpoint never answers for: said as it is, instead of the same advice for ever.
  const v = await start(), old = v.rpc.state.perCall; v.rpc.state.perCall = c => c.method === 'eth_getLogs' && BigInt(c.params[0].fromBlock) <= 999_000n && BigInt(c.params[0].toBlock) >= 999_000n ? {error: {code: -32602, message: 'no'}} : old(c)
  v.wait(); const one = await v.compare(); assert.equal(one.read.stopped, 'steps_too_small'); v.wait(); const two = await v.compare(one.read.go_on_from); assert.equal(two.read.go_on_from, null); assert.match(two.summary, /cannot get further with this endpoint/); assert.doesNotMatch(two.summary, /ask again with from/i)
})
test('WC11. "Fits" says when not all the days were read, and too many ways are said as they are', async () => {
  const w = await start(), a = id(await w.pay('50', {date: '2026-12-22'})); w.wait(); w.move(50); w.rpc.transfer(1_000_000 - 50_000, A, B, 50_000_000n)
  const r = await w.compare(); assert.equal(r.suggested[0].whole_time_read, false); assert.match(r.summary, /may be payment.*not all the days it may have been made were read, so another transfer may fit as well/)
  w.wait(); assert.deepEqual((await w.compare('2026-12-21')).several_ways.map(s => ids(s.payments)), [[a]])
  const v = await start(); for (let i = 0; i < 22; i++) await v.pay(String((100_000_000 + 2 ** i) / 1e6)); v.wait(); v.move(1100.5)
  const x = await v.compare(); assert.deepEqual([x.not_decided.length, x.not_decided[0].payments.length, x.not_found, x.not_recorded], [1, 22, [], []]); assert.match(x.summary, /Not decided, because there are too many ways to try/)
})
test('WC12. a question about coins of a test network says so, before anything of the network is saved', async () => {
  const t = setup({network: 'robinhood-testnet'}); await t.ok('record_payment', {unit, amount: '5'})
  const q = await refused(t, 'read_balance', {unit, trial_records: true}); assert.equal(q.test_network, true); assert.match(q.text, /1000 USDG in the wallet 0x1111\.\.\.1111 on Robinhood Chain Testnet.*the figures are not real money\.$/)
  const w = setup(); await w.ok('record_payment', {unit, amount: '5'}); assert.doesNotMatch((await refused(w, 'read_balance', {unit})).text, /real money/)
})
test('WC13. a typed balance: no question about payments from elsewhere, and a match that goes is named', async () => {
  const w = await start(), card = id(await w.pay('50', {in_balance: 'elsewhere'})); const r = await w.typed('1000', {date: '2026-12-23'}); assert.deepEqual([r.now.available, (await listed(w, card)).in_balance], ['1000', 'elsewhere'])
  const v = await start(), a = id(await v.pay('40')); v.wait(); v.move(40); await match(v, a)
  const x = await v.typed('960', {correction: true, payments: [{payment_id: a, in_balance: 'elsewhere'}]}); assert.deepEqual([x.matches_removed, x.now.available], [[a], '960']); assert.match(x.summary, /was matched with a transfer.*was taken away/)
  const u = await start(), b = id(await u.pay('40')); u.wait(); u.move(40); await match(u, b); u.wait(); u.rpc.state.fork = 'b'
  const q = await refused(u, 'read_balance', {unit}); assert.deepEqual((await u.read({reading_id: q.reading_id, payments: [{payment_id: b, in_balance: 'elsewhere'}]})).matches_removed, [b], 'named once')
})
test('WC14. a block number that was too high once: a way out, only with the yes of the user, and every payment is asked about', async () => {
  const w = setup(), real = w.rpc.fetch; await w.ok('set_reserve', {unit, amount: '0'}); await w.read(); const a = id(await w.pay('40')); w.wait(); w.move(40); await match(w, a); w.wait(); w.set(960)
  w.rpc.fetch = (...x) => { w.rpc.state.head = 2_000_000n; return real(...x) }; await w.read(); await w.read({unit: 'ETH'}); w.rpc.fetch = real
  w.wait(); const stuck = await refused(w, 'read_balance', {unit}); assert.equal(stuck.error, 'node_behind'); assert.match(stuck.text, /take that match back with confirm_match and take_back true.*Only if the user confirms.*start_over true/)
  w.wait(); const q = await refused(w, 'read_balance', {unit, start_over: true}); assert.deepEqual([q.error, ids(q.payments)], ['confirm_included', [a]])
  const r = await w.read({reading_id: q.reading_id, still_included: true}); assert.deepEqual([r.now.available, r.matches_removed], ['960', [a]])
  w.wait(); assert.equal((await w.read()).now.available, '960', 'later readings work again'); w.wait(); assert.equal((await w.read({unit: 'ETH'})).now.balance, '1')
})
test('WC15. "read within the last minute" is only said if it was: an old answer after a failed attempt', async () => {
  const w = await start(), a = id(await w.pay('40')); w.wait(); const q = await refused(w, 'read_balance', {unit}); w.wait(13 * MIN); w.rpc.state.http = [500, 500, 500, 500]; await refused(w, 'read_balance', {unit})
  await w.read({reading_id: q.reading_id, payments: [{payment_id: a, in_balance: 'no'}]}); assert.equal((await refused(w, 'read_balance', {unit})).error, 'read_too_soon')
})
test('WC16. a match that was confirmed after the reading is not decided by that reading', async () => {
  const w = await start(), a = id(await w.pay('40')), b = id(await w.pay('5')); w.wait(); const q = await refused(w, 'read_balance', {unit}); w.wait(); w.move(40); await match(w, a)
  const r = await refused(w, 'read_balance', {unit, reading_id: q.reading_id, payments: [{payment_id: b, in_balance: 'no'}]}); assert.equal(r.error, 'reading_overtaken'); assert.match(r.text, /a match was saved since this reading/)
})

const nearly = (w, f) => { const real = w.rpc.fetch; w.rpc.fetch = (...x) => { f(); return real(...x) }; return () => { w.rpc.fetch = real } }
test('WC17. a match is confirmed after a newer reading: what the user said about that balance stays, and no false reason is given', async () => {
  for (const [said, more] of [['yes', '900'], ['unknown', '800']]) {
    const w = await start(), a = id(await w.pay('100')); w.wait(); w.move(100); const r = await w.compare(); w.wait(); w.set(900)
    const q = await refused(w, 'read_balance', {unit}); await w.read({reading_id: q.reading_id, payments: [{payment_id: a, in_balance: said}]})
    const x = await w.ok('confirm_match', {payment_ids: [a], transfer_id: r.suggested[0].transfer.transfer_id}); assert.deepEqual([x.now.available, x.payments[0].in_balance, x.in_balance_not_known, x.balance_is_newer], [more, said, undefined, true])
    assert.match(x.summary, /The balance is from a block after this transfer, but this comparison did not check it\. So what was saved about it and the payment stays as it is/); assert.doesNotMatch(x.summary, /could not be found|stays subtracted/); w.wait(); assert.equal((await w.read()).now.available, '900')
  }
  // A final transfer is in every later balance, whatever was said.
  const w = await start(), a = id(await w.pay('100')); w.wait(); w.move(100); w.wait(80 * MIN); const r = await w.compare(); assert.equal(r.suggested[0].transfer.finality, 'final'); w.wait(); w.set(900)
  const q = await refused(w, 'read_balance', {unit}); await w.read({reading_id: q.reading_id, payments: [{payment_id: a, in_balance: 'no'}]})
  const x = await w.ok('confirm_match', {payment_ids: [a], transfer_id: r.suggested[0].transfer.transfer_id}); assert.deepEqual([x.now.available, x.in_balance_changed, x.balance_is_newer], ['900', [a], undefined])
})
test('WC18. a block number that was too high does not say that the balance contains a later payment', async () => {
  for (const settled of ['posted', 'final']) {
    const w = await start(), a = id(await w.pay('40')); w.wait(); const back = nearly(w, () => { w.rpc.state.head = 2_000_000n; if (settled === 'final') w.rpc.state.finalLag = 0n })
    const q = await refused(w, 'read_balance', {unit}); await w.read({reading_id: q.reading_id, payments: [{payment_id: a, in_balance: 'no'}]}); back(); w.rpc.state.finalLag = 4000n; assert.equal((await now(w)).available, '960')
    w.wait(); w.move(40); w.set(960); w.wait(80 * MIN); assert.equal((await refused(w, 'read_balance', {unit})).error, 'node_behind')
    const x = await match(w, a); assert.deepEqual([x.now.available, x.now.available_at_most, x.in_balance_not_known], ['960', '1000', [a]], settled)
  }
})
test('WC19. answers that were not used are not to be sent again for the next balance: the way that is named asks about that one', async () => {
  const w = await start(), a = id(await w.pay('100')); w.wait(); const q = await refused(w, 'read_balance', {unit}); await w.read({reading_id: q.reading_id, payments: [{payment_id: a, in_balance: 'yes'}]}); w.wait(20_000)
  const no = await refused(w, 'read_balance', {unit, correction: true, payments: [{payment_id: a, in_balance: 'no'}]}); assert.equal(no.error, 'answers_not_used'); assert.doesNotMatch(no.text, /Send the same/); assert.match(no.text, /with correction true and without payments.*ask the user then/)
  w.wait(10_000); w.move(100); w.set(900); w.wait(31_000); const again = await refused(w, 'read_balance', {unit, correction: true}); assert.deepEqual([again.error, ids(again.payments), again.reading.amount], ['payments_not_placed', [a], '900'])
  assert.equal((await w.read({reading_id: again.reading_id, correction: true, payments: [{payment_id: a, in_balance: 'yes'}]})).now.available, '900')
  assert.match((await refused(w, 'read_balance', {unit, still_included: true})).text, /with unit only/)
})
test('WC20. starting over: the other coin from the same reading leaves the first one as it is', async () => {
  const w = await start(); await w.read({unit: 'ETH'}); const a = id(await w.pay('40')), card = id(await w.pay('70', {in_balance: 'elsewhere'})); w.wait(); w.move(40); w.set(960)
  const back = nearly(w, () => { w.rpc.state.head = 2_000_000n }), q0 = await refused(w, 'read_balance', {unit}); await w.read({reading_id: q0.reading_id, payments: [{payment_id: a, in_balance: 'yes'}]}); await w.read({unit: 'ETH'}); back(); w.wait()
  const q = await refused(w, 'read_balance', {unit, start_over: true}); assert.match(q.text, /by card, the answer is "elsewhere"/); await w.read({reading_id: q.reading_id, still_included: true}); await match(w, a); w.wait(20_000)
  assert.equal((await w.ok('read_balance', {unit: 'ETH'})).reading.block_time, q.reading.block_time, 'the same reading')
  w.wait(); assert.deepEqual((await w.compare()).confirmed.map(p => p.payment_id), [a]); const r = await w.read(); assert.deepEqual([r.now.available, r.matches_removed, (await listed(w, card)).in_balance], ['960', undefined, 'elsewhere'])
  // Only ETH starts over. USDG is asked about, but its transfers can be compared and a card payment stays one.
  const v = await start(), c = id(await v.pay('70', {in_balance: 'elsewhere'})), p = id(await v.pay('30', {in_balance: 'yes'})); await v.read({unit: 'ETH'}); v.wait(); await v.read({unit: 'ETH', start_over: true}); assert.equal((await v.compare()).not_compared.elsewhere, 1); v.wait()
  const ask = await refused(v, 'read_balance', {unit}); assert.deepEqual([ask.error, ids(ask.payments)], ['confirm_included', [p]]); await v.read({reading_id: ask.reading_id, still_included: true}); assert.equal((await listed(v, c)).in_balance, 'elsewhere')
})
test('WC21. starting over and another wallet: the old balance of the other coin still says whose it is', async () => {
  for (const together of [false, true]) {
    const w = await start(); w.set(1000, 5); w.wait(); await w.read({unit: 'ETH'}); w.wait(); if (!together) { await w.read({start_over: true}); w.wait() }
    const o = setup({address: B, file: w.file, time: w.time, node: w.rpc}); o.set(400, 0.1); await o.read({change_wallet: true, ...(together ? {start_over: true} : {})})
    const eth = await now(o, 'ETH'); assert.deepEqual([eth.balance, eth.balance_of_the_wallet_before], ['5', true]); assert.match((await o.ok('check_with_records', {unit: 'ETH', amount: '4'})).summary, /from the wallet that was in the settings before/)
  }
})
test('WC22. a day without a block on its first and last second was read completely', async () => {
  const w = await start(), old = w.rpc.state.perCall, T0 = Date.parse('2026-12-23T12:00:00Z') / 1000 - 5, newest = () => 1_000_000 + Math.floor((w.time.ms / 1000 - T0) / 12)
  w.rpc.state.perCall = c => { if (c.method !== 'eth_getBlockByNumber') return old(c); const [t] = c.params, n = t === 'latest' ? newest() : t === 'safe' ? newest() - 4 : t === 'finalized' ? newest() - 40 : Number(t); return {result: n > newest() ? null : {number: '0x' + n.toString(16), hash: blockHash(BigInt(n)), timestamp: '0x' + (T0 + (n - 1_000_000) * 12).toString(16)}} }
  const a = id(await w.pay('20', {date: '2026-12-22'})), b = id(await w.pay('35', {date: '2026-12-22'})); w.wait(); w.rpc.transfer(1_000_000 - 8000, A, B, 20_000_000n)
  const r = await w.compare('2026-12-22', {to: '2026-12-22'}); assert.deepEqual([r.read.first_time, r.read.last_time, r.read.complete], ['2026-12-22T00:00:07Z', '2026-12-22T23:59:55Z', true])
  assert.deepEqual([r.suggested.map(s => [ids(s.payments), s.whole_time_read]), r.not_found.map(p => [p.payment_id, p.whole_time_read])], [[[[a], true]], [[b, true]]]); assert.doesNotMatch(r.summary, /not all the days/)
})
test('WC23. a block with exactly 50 transfers: the rest of the day is read, and the answer says that this list may have been cut', async () => {
  for (const [many, blocks, amount] of [[50, 0, 1n], [150, 1000, 1n], [100, 10, 1n], [1000, 0, 0n]]) {
    const w = await start(), late = id(await w.pay('20')), other = id(await w.pay('33')); if (blocks) w.rpc.limits.blocks = blocks
    for (let i = 0; i < many; i++) w.rpc.transfer(1_000_000 - 10_800, A, B, amount, {tx: '0x' + 'e'.repeat(64), log: i})
    if (many === 50) for (let i = 0; i < 49; i++) w.rpc.transfer(1_000_000 - 3000 + i, A, B, 0n)      // a list of 51 would show that nothing is cut at 50
    w.rpc.transfer(1_000_000 - 3600, A, B, 20_000_000n); w.wait()
    let r = await w.compare(); const fits = [...r.suggested]; for (let n = 0; r.read.go_on_from; n++) { assert.ok(n < 20); w.wait(); r = await w.compare(r.read.go_on_from); fits.push(...r.suggested) }
    assert.ok(r.read.last_time >= '2026-12-23T12:01:58Z'); if (blocks !== 10) assert.equal(r.read.complete, false, 'not complete if a list in it may have been cut')
    if (!blocks) assert.deepEqual(r.read.blocks_maybe_cut.map(b => b.time), ['2026-12-23T08:59:58Z']); assert.ok(fits.some(s => ids(s.payments).includes(late)), 'found after that block')
    if (!blocks) { assert.match(r.summary, /The list of transfers of one block, at 2026-12-23T08:59:58Z, has a round number of entries\. The endpoint may have cut it there, so there may be more transfers/); assert.deepEqual(r.not_found.map(p => [p.payment_id, p.whole_time_read]), [[other, false]]) }
  }
})
test('WC24. a slow endpoint: the part that was read in time is given, with where to go on, until all is read', async () => {
  const w = setup({deadline_ms: 1500}); await w.ok('set_reserve', {unit, amount: '0'}); await w.read(); const a = id(await w.pay('20')); w.rpc.transfer(1_000_000 - 600, A, B, 20_000_000n); w.rpc.limits.blocks = 100; w.wait()
  const real = w.rpc.fetch; w.rpc.fetch = async (...x) => { await new Promise(done => setTimeout(done, 45)); return real(...x) }
  let r = await w.compare(), n = 1; assert.equal(r.read.stopped, 'too_slow'); assert.match(r.summary, /so slowly that the time for one comparison was over\. To go on where it stopped/)
  for (; r.read.go_on_from; n++) { assert.ok(n < 12); const from = r.read.go_on_from; w.wait(); r = await w.compare(from); assert.ok(r.read.last_time > from) }
  assert.deepEqual([r.read.complete, r.suggested.map(s => ids(s.payments))], [true, [[a]]])
  // One answer that never comes: what was read before it is not lost.
  const v = setup({deadline_ms: 1500}); await v.ok('set_reserve', {unit, amount: '0'}); await v.read(); v.rpc.limits.blocks = 10_000; v.wait(); const quick = v.rpc.fetch; let logs = 0
  v.rpc.fetch = (to, init) => /eth_getLogs/.test(init.body) && ++logs > 4 ? new Promise((_, no) => init.signal.addEventListener('abort', () => no(new Error('aborted')))) : quick(to, init)
  const part = await v.compare(); assert.deepEqual([part.read.stopped, part.read.complete, part.read.go_on_from === part.read.last_time], ['too_slow', false, true])
})
const names = list => list.map(p => p.payment_id).sort()
test('WC25. a payment of the same amount and several that are as much together: the pair stays, the second way is named, and nothing disappears', async () => {
  const w = await start(), [a, b] = [id(await w.pay('100')), id(await w.pay('50'))]; w.wait(); w.move(150); w.move(100, {ago: 9}); const r = await w.compare(), [open] = r.not_recorded
  assert.deepEqual([r.suggested.map(s => [s.transfer.amount, ids(s.payments)]), r.several_ways, open.amount, open.together_as_much, r.not_found.map(p => [p.payment_id, p.fits_with_others])], [[['100', [a]]], [], '150', {payment_ids: [a, b], more_ways: false}, [[b, [open.transfer_id]]]])
  assert.match(r.summary, new RegExp(`Recorded, but not found in these blocks: payment ${b} of 50 [^;]*, but together with others it is as much as transfer ${open.transfer_id}\\.`)); assert.match(r.summary, new RegExp(`Also possible: payment ${a} of 100 and payment ${b} of 50 are together as much as transfer ${open.transfer_id} of 150\\.`))
  // The second way can be confirmed as it was named.
  const x = await w.ok('confirm_match', {payment_ids: open.together_as_much.payment_ids, transfer_id: open.transfer_id}); assert.equal(x.payments.length, 2)
  const v = await start(), all = []; for (const x of ['50', '25', '25']) all.push(id(await v.pay(x))); v.wait(); v.move(50); const s = await v.compare(), [one] = s.suggested
  assert.deepEqual([ids(one.payments), [...one.together_as_much.payment_ids].sort(), names(s.not_found), s.not_found.every(p => p.fits_with_others[0] === one.transfer.transfer_id)], [[all[0]], all.slice(1).sort(), all.slice(1).sort(), true]); assert.match(s.summary, /of 25 and payment \S+ of 25 are together as much as transfer \S+ of 50\./)
})
test('WC28. ordinary bills, each with its own transfer: all are suggested, and a transfer that nobody recorded is still named', async () => {
  const w = await start(), bills = []; for (const x of ['20', '30', '50', '12.49', '3.99', '27.15', '8.05', '41.3', '19.99', '5.75', '63.2', '14.88', '9.41', '33.07']) { bills.push(id(await w.pay(x))); w.move(Number(x)); w.wait(2000) }
  w.move(210.55); const lost = id(await w.pay('4.44')); w.wait(); const r = await w.compare()
  assert.deepEqual([r.suggested.length, r.suggested.flatMap(s => ids(s.payments)).sort(), r.several_ways, r.not_decided, r.not_recorded.map(t => t.amount), names(r.not_found)], [14, [...bills].sort(), [], undefined, ['210.55'], [lost]]); assert.match(r.summary, /Left the wallet, but is not recorded: transfer \S+ of 210\.55/)
  const fifty = r.suggested.find(s => s.transfer.amount === '50'); assert.equal(fifty.together_as_much.payment_ids.length > 1, true)
})
test('WC29. a balance of a block before the transfer does not contain it, also if it was saved after the comparison: a mistaken yes is not kept', async () => {
  for (const how of ['behind', 'old question']) for (const [said, want] of [['yes', ['900', '1000', 'unknown']], ['unknown', ['900', '1000', 'unknown']], ['no', ['900', undefined, 'no']]]) {
    const w = await start(), a = id(await w.pay('100')); w.wait(); let q, r
    if (how === 'old question') q = await refused(w, 'read_balance', {unit})
    if (how === 'old question') w.wait()
    w.move(100, {ago: 3}); if (how === 'old question') { w.set(900); w.wait(5000) }
    r = await w.compare()
    if (how === 'behind') { w.wait(3000); w.set(1000); const back = nearly(w, () => { w.rpc.state.head -= 10n; w.rpc.state.headTime -= 10 }); q = await refused(w, 'read_balance', {unit}); back() }
    assert.ok(q.reading.block_time < r.suggested[0].transfer.time); w.set(900); await w.read({reading_id: q.reading_id, payments: [{payment_id: a, in_balance: said}]})
    const x = await w.ok('confirm_match', {payment_ids: [a], transfer_id: r.suggested[0].transfer.transfer_id}); assert.deepEqual([x.now.available, x.now.available_at_most, x.payments[0].in_balance, x.balance_is_newer], [...want, undefined], how + said); assert.doesNotMatch(x.summary, /from a block after/)
    assert.match(x.summary, said === 'no' ? /what was saved as not in the balance stays so: the balance is from a block before this transfer/ : /is not known: the balance is from a block before this transfer/); assert.equal((await w.ok('check_with_records', {unit, amount: '950'})).fits, said === 'no' ? false : null, 'never a plain yes')
    w.wait(); assert.equal((await w.read()).now.available, '900')
  }
})
test('WC30. a final reading with a number that was too high, which the chain has passed by now: number and time contradict each other, so it is not known', async () => {
  for (const said of ['no', 'yes']) {
    const w = await start(), a = id(await w.pay('40')); w.wait(); const lag = w.rpc.state.finalLag, head = w.rpc.state.head, back = nearly(w, () => { w.rpc.state.head += 1000n; w.rpc.state.finalLag = 0n })
    const q = await refused(w, 'read_balance', {unit}); await w.read({reading_id: q.reading_id, payments: [{payment_id: a, in_balance: said}]}); back(); w.rpc.state.finalLag = lag
    w.wait(); w.move(40); w.set(960); w.wait(30 * MIN); const x = await match(w, a); assert.deepEqual([x.now.available, x.now.available_at_most, x.in_balance_changed, x.in_balance_not_known], ['960', '1000', undefined, [a]]); assert.match(x.summary, /the number and the time of the block of that balance contradict each other/)
    w.wait(); assert.equal((await w.read()).now.available, '960')
  }
})
test('WC26. an old question that is asked again later: the time is that of the reading, and a newer failure is still told', async () => {
  const w = await start(), a = id(await w.pay('40')); w.wait(); const q = await refused(w, 'read_balance', {unit}); w.wait(5 * MIN); w.rpc.state.http = [429]; await refused(w, 'read_balance', {unit}); w.wait(MIN)
  assert.equal((await refused(w, 'read_balance', {unit, reading_id: q.reading_id})).error, 'payments_not_placed'); const x = await now(w); assert.deepEqual([x.failed_reading?.reason, x.reading_waits_for_an_answer], ['rpc_rate_limited', undefined])
  assert.equal((await w.read({reading_id: q.reading_id, payments: [{payment_id: a, in_balance: 'no'}]})).now.available, '960')
  // The question about the other coin comes later than the reading.
  const v = await start(), e = id(await v.ok('record_payment', {unit: 'ETH', amount: '1'})); v.wait(); await v.read(); v.wait(30_000); const y = await refused(v, 'read_balance', {unit: 'ETH'}); assert.deepEqual(ids(y.payments), [e]); assert.equal((await now(v, 'ETH')).reading_waits_for_an_answer.at, '2026-12-23T12:02:00Z')
})
// An endpoint that is `behind` seconds behind and gives its block a number that is `plus` too high. The balance is that of the older block.
const wrongBlock = (w, {behind = 0, plus = 0, ahead = 0, final = false}) => {
  const st = w.rpc.state, old = st.perCall
  st.perCall = c => { if (c.method !== 'eth_getBlockByNumber') return old(c); const real = st.head - BigInt(behind), says = real + BigInt(plus), [t] = c.params, n = t === 'latest' ? says : t === 'finalized' ? final ? says : real - 4000n : t === 'safe' ? real - 40n : BigInt(t), own = n === says ? real : n
    return {result: n > says ? null : {number: '0x' + n.toString(16), hash: blockHash(own), timestamp: '0x' + (st.headTime - Number(st.head - own) + (n === says ? ahead : 0)).toString(16)}} }
  return () => { st.perCall = old }
}
test('WC31. an endpoint that is behind and gives a number that is too high: such a balance is not saved beside a matched payment', async () => {
  for (const final of [false, true]) for (const plus of [5, 20, 1000, 1_000_000]) for (const by of ['USDG', 'ETH']) {
    const w = await start(), a = id(await w.pay('100')); w.wait(10 * MIN); w.move(100, {ago: 3}); if (final) w.rpc.state.finalLag = 0n; await match(w, a); w.rpc.state.finalLag = 4000n; assert.equal((await now(w)).available, '900')
    w.wait(5000); const back = wrongBlock(w, {behind: 12, plus, final}); w.set(1000); const r = await refused(w, 'read_balance', {unit: by}); assert.equal(r.error, 'node_behind', `${final} ${plus}`); assert.match(r.text, /The balance was not read\. The block that the endpoint named does not fit an earlier reading or a matched transfer\. Nothing was changed/)
    const x = await now(w); assert.deepEqual([x.available, x.failed_reading?.reason], ['900', by === 'ETH' ? undefined : 'node_behind']); assert.equal((await w.ok('check_with_records', {unit, amount: '950'})).fits, false)
    back(); w.set(900); w.wait(); assert.equal((await w.read()).now.available, '900', 'the next right answer counts at once')
  }
  // Only behind, or only another number: nothing contradicts anything, and what the block says is used.
  const w = await start(), a = id(await w.pay('100')); w.wait(10 * MIN); w.move(100, {ago: 3}); await match(w, a); w.wait(); const back = wrongBlock(w, {plus: 20}); w.set(900); assert.equal((await w.read()).now.available, '900'); back()
})
test('WC32. the same beside an earlier reading: a payment that was in that balance is not carried into an older one', async () => {
  const w = await start(); w.wait(10 * MIN); w.move(100, {ago: 3}); w.set(900); await w.read(); const a = id(await w.pay('100', {in_balance: 'yes'})); assert.equal((await now(w)).available, '900')
  w.wait(61_000); const back = wrongBlock(w, {behind: 90, plus: 200}); w.set(1000); assert.equal((await refused(w, 'read_balance', {unit})).error, 'node_behind'); assert.equal((await now(w)).available, '900'); back(); w.set(900); w.wait()
  assert.equal((await w.read({still_included: true})).now.available, '900'); assert.equal((await listed(w, a)).in_balance, 'yes')
  // An earlier reading that was called final counts without asking the chain again. So it is compared as well, also if its number was wrong.
  const f = await start(), p = id(await f.pay('59')); f.wait(10 * MIN); f.move(59, {ago: 180}); f.set(941); const odd = wrongBlock(f, {behind: 19, plus: 24, final: true}), ask = await refused(f, 'read_balance', {unit}); await f.read({reading_id: ask.reading_id, payments: [{payment_id: p, in_balance: 'yes'}]}); odd()
  f.wait(5 * MIN); const late = wrongBlock(f, {behind: 600, plus: 700}); f.set(1000); const no = await f.call('read_balance', {unit}); assert.equal(no.structuredContent.error, 'node_behind'); assert.equal((await now(f)).available, '941'); late()
  // Whoever starts over compares with nothing.
  w.wait(); const bad = wrongBlock(w, {behind: 300, plus: 900}); const q = await refused(w, 'read_balance', {unit, start_over: true}); assert.equal(q.error, 'confirm_included'); bad()
})
test('WC38. a reading whose number and time were both too high does not make a later transfer a part of that balance', async () => {
  for (const plus of [800, 1_000_000]) for (const ahead of [600, 800]) for (const pending of [false, true]) {
    const w = await start(), a = id(await w.pay('100')); w.wait(10 * MIN); w.rpc.state.finalLag = 0n; const back = wrongBlock(w, {plus, ahead}), q = await refused(w, 'read_balance', {unit}); assert.equal(q.error, 'payments_not_placed')
    const answer = () => w.read({reading_id: q.reading_id, payments: [{payment_id: a, in_balance: 'no'}]}); if (!pending) assert.equal((await answer()).now.available, '900'); back(); w.wait(MIN); w.move(100); w.set(900); w.wait(30_000)
    const c = await w.compare(); assert.equal(c.suggested.length, 1); if (pending) { w.wait(1000); assert.equal((await answer()).now.available, '900') }
    const r = await w.ok('confirm_match', {payment_ids: [a], transfer_id: c.suggested[0].transfer.transfer_id}), why = `${plus} ${ahead} ${pending}`
    // Asked before the comparison and answered after it: what the user said stays. Otherwise nobody knows it.
    assert.deepEqual([r.now.available, r.now.available_at_most ?? null, (await listed(w, a)).in_balance], pending ? ['900', null, 'no'] : ['900', '1000', 'unknown'], why); assert.equal((await w.ok('check_with_records', {unit, amount: '950'})).fits === true, false, why)
    w.wait(20 * MIN); assert.equal((await w.read(plus > 1000 ? {start_over: true, payments: [{payment_id: a, in_balance: 'yes'}]} : {})).now.available, '900', why); assert.equal((await listed(w, a)).in_balance, 'yes')
  }
})
test('WC39. an honest reading after the comparison goes on counting: it contains the final transfer', async () => {
  const w = await start(), a = id(await w.pay('100')); w.wait(10 * MIN); w.rpc.state.finalLag = 0n; w.move(100, {ago: 3}); w.set(900); const c = await w.compare(); w.wait()
  const q = await refused(w, 'read_balance', {unit}); await w.read({reading_id: q.reading_id, payments: [{payment_id: a, in_balance: 'unknown'}]}); assert.equal((await listed(w, a)).in_balance, 'unknown')
  const r = await w.ok('confirm_match', {payment_ids: [a], transfer_id: c.suggested[0].transfer.transfer_id}); assert.deepEqual([r.now.available, (await listed(w, a)).in_balance], ['900', 'yes'])
})
test('WC40. a reading that was called final is looked for as well before it decides about a transfer', async () => {
  const w = await start(), a = id(await w.pay('100')); w.wait(10 * MIN); w.rpc.state.finalLag = 0n; const back = wrongBlock(w, {plus: 100, ahead: 100, final: true}), q = await refused(w, 'read_balance', {unit}); await w.read({reading_id: q.reading_id, payments: [{payment_id: a, in_balance: 'no'}]}); back()
  w.wait(30_000); w.move(100); w.set(900); w.wait(3 * MIN); await match(w, a); const x = await now(w); assert.deepEqual([x.available, x.available_at_most, (await listed(w, a)).in_balance], ['900', '1000', 'unknown'])
})
test('WC41. a transfer from the future is not used, so it cannot stop every later reading', async () => {
  const w = await start(), a = id(await w.pay('100')); w.wait(10 * MIN); w.move(100, {ago: 60}); const st = w.rpc.state, old = st.perCall, n = '0x' + BigInt(w.head() - 60).toString(16); let list = false
  st.perCall = c => { if (c.method === 'eth_getLogs') list = true; const r = old(c); return list && c.method === 'eth_getBlockByNumber' && c.params[0] === n ? {result: {number: n, hash: blockHash(BigInt(n)), timestamp: '0x' + (Date.parse('2058-01-01T00:00:00Z') / 1000).toString(16)}} : r }
  const r = await refused(w, 'compare_payments', {unit, from: '2026-12-23'}); assert.equal(r.error, 'rpc_invalid_response'); st.perCall = old; w.wait(); await match(w, a); w.set(900); w.wait(); assert.equal((await w.read()).now.available, '900')
})
test('WC33. the time of a matched transfer stays on this computer', async () => {
  const w = await start(), a = id(await w.pay('100')); w.wait(); w.move(100); const time = (await w.compare()).suggested[0].transfer.time; w.wait(); await match(w, a); const r = await w.ok('export_records'), text = readFileSync(r.file.replace(/^~/, homedir()), 'utf8')
  assert.ok(!text.includes(time) && !text.includes(time.slice(11, 19)), 'only the day is in the file'); assert.ok(text.includes('"day": "2026-12-23"'))
})
test('WC34. one transfer for two payments that were answered differently: every sentence says of which payment it speaks', async () => {
  const w = await start(), [a, b] = [id(await w.pay('60')), id(await w.pay('40'))]; w.wait(); w.move(100, {ago: 3}); const r = await w.compare(); w.wait(3000); w.set(1000); const back = wrongBlock(w, {behind: 10}), q = await refused(w, 'read_balance', {unit}); back(); w.set(900)
  await w.read({reading_id: q.reading_id, payments: [{payment_id: a, in_balance: 'yes'}, {payment_id: b, in_balance: 'no'}]}); const x = await w.ok('confirm_match', {payment_ids: [a, b], transfer_id: r.suggested[0].transfer.transfer_id})
  assert.match(x.summary, new RegExp(`Whether the balance contains ${a} is not known: .* It is subtracted until the next reading\\. For ${b}, what was saved as not in the balance stays so: the balance is from a block before this transfer\\.`)); assert.deepEqual([x.now.available, x.now.available_at_most], ['900', '960'])
})
test('WC35. a transfer that is used in part: other payments are as much as what is left of it', async () => {
  const w = await start(), [a] = [id(await w.pay('100')), id(await w.pay('20')), id(await w.pay('30')), id(await w.pay('50'))]; w.wait(); w.move(150); let r = await w.compare(); const [t] = [...r.several_ways.flatMap(g => g.transfers), ...r.not_recorded, ...r.suggested.map(s => s.transfer)]; await w.ok('confirm_match', {payment_ids: [a], transfer_id: t.transfer_id}); w.wait(); r = await w.compare()
  assert.match(r.summary, /Also possible: payment \S+ of 30 and payment \S+ of 20 are together as much as what is left of transfer trf_\w+, which is 50\./); assert.match(r.summary, /but together with others it is as much as what is left of transfer trf_/)
})
test('WC36. many round amounts: the text stays short enough to read, and the structured answer keeps everything', async () => {
  const w = await start(); w.set(100_000); w.wait(); await w.read(); for (let i = 1; i <= 30; i++) { await w.pay(String(i)); w.move(i, {ago: 40 - i}) } for (let i = 0; i < 20; i++) w.move(300 + i, {ago: 80 + i}); w.wait(); const r = await w.compare()
  assert.ok(r.summary.length < 13_000, String(r.summary.length)); assert.deepEqual([r.suggested.length, r.not_recorded.length], [30, 20]); assert.ok([...r.suggested.slice(4), ...r.not_recorded].every(t => t.together_as_much || t.sums_tried === false)); assert.match(r.summary, /\d+ payments are together as much as transfer/); assert.match(r.summary, /; and the same for \d+ more transfers\./)
  // The remark of an open group stands behind the list, so it cannot be read as a part of it.
  const v = await start(); for (const x of ['50', '50', '20', '30']) await v.pay(x); v.wait(); v.move(50); assert.match((await v.compare()).summary, /More than one way fits, so only the user can say: transfer \S+ of 50 \([^)]*\) and payment \S+ of 50 \([^)]*\), payment \S+ of 50 \([^)]*\)\..* Also possible: payment \S+ of 30 and payment \S+ of 20 are together as much as transfer \S+ of 50\./)
})
test('WC37. with a balance that was read, the notice says so. With one that was typed it is the same as ever', async () => {
  const read = 'figures that were given to this tool or read from the wallet in its settings, and saved on this computer', typed = 'figures that were given to this tool and saved on this computer', w = await start()
  for (const [tool, input] of [['get_overview', {unit}], ['check_with_records', {unit, amount: '1'}], ['hold_funds', {unit, amount: '5000'}]]) { const r = await w.ok(tool, input); assert.ok(r.summary.includes(read) && r.notice.includes(read), tool) }
  assert.match((await w.ok('try_scenario', {unit, change: 'set_reserve', amount: '5'})).summary, /given to this tool or read from the wallet in its settings; TENORLOCK did not check/)
  await w.typed('900'); const r = await w.ok('get_overview', {unit}); assert.ok(r.notice.includes(typed) && !r.summary.includes('read from the wallet in its settings'))
})
// The closing sentence if no list has an entry. It says what was compared, never that nothing is recorded.
const NOTHING = found => ` ${found}, and no recorded payment was compared. Days are counted in UTC, so a payment made around midnight can belong to the day before or after.`, CLAIM = /(?:was|is) recorded(?: for these days)? and no transfer|[Nn]o payment (?:in USDG )?(?:was|is) recorded/
test('WC42. only a part of the days was read: the payments of the other days are named, and never said not to be recorded', async () => {
  const w = await start(), a = id(await w.pay('12.5', {date: '2026-12-22'})); w.rpc.transfer(1_000_000 - 80_000, A, B, 12_500_000n); w.wait(); w.rpc.limits.blocks = 50
  const NONE = ' No transfer was found, and no recorded payment', PART = NOTHING('In the part that was read, no transfer was found'), NAMED = /Not compared, because their days were not read \((\d+)\): payment/
  // Two days before the payment, and one: the day more or less does not make it a payment of the part that was read.
  for (const from of ['2026-12-20', '2026-12-21']) {
    const r = await w.compare(from); w.wait()
    assert.deepEqual([r.read.complete, r.read.stopped, ids(r.payments_not_read), r.not_found, r.suggested], [false, 'own_request_limit', [a], [], []]); assert.ok(r.read.last_time < '2026-12-22')
    assert.ok(r.summary.includes(PART) && !r.summary.includes(NONE), r.summary); assert.equal(NAMED.exec(r.summary)[1], '1'); assert.ok(r.summary.includes(`payment ${a} of 12.5 (2026-12-22)`))
  }
  // Something was found in the part that was read.
  const b = id(await w.pay('7', {date: '2026-12-20'})); w.rpc.transfer(1_000_000 - 3 * 86400 - 42_000, A, B, 7_000_000n); w.wait()
  let r = await w.compare('2026-12-20'); assert.deepEqual([r.suggested.map(x => ids(x.payments)), ids(r.payments_not_read)], [[[b]], [a]]); assert.match(r.summary, NAMED); assert.ok(!r.summary.includes(NONE) && !r.summary.includes(PART))
  // The day of the payment is read in part: it is not found there, as before, and in no second place.
  w.wait(); r = await w.compare('2026-12-22'); assert.deepEqual([ids(r.not_found), r.not_found[0].whole_time_read, r.payments_not_read], [[a], false, []]); assert.doesNotMatch(r.summary, NAMED)
  // All was read: nothing is left to name, and the sentence is the old one. Then the match is confirmed, and is named as that.
  w.rpc.limits.blocks = 0; w.wait(); r = await w.compare('2026-12-20'); assert.deepEqual([r.read.complete, r.payments_not_read, r.suggested.length], [true, undefined, 2])
  await w.ok('confirm_match', {payment_ids: [a], transfer_id: r.suggested.find(x => ids(x.payments).includes(a)).transfer.transfer_id})
  w.wait(); r = await w.compare('2026-12-17', {to: '2026-12-18'}); assert.equal(r.payments_not_read, undefined); assert.ok(r.summary.includes(NONE) && !r.summary.includes(PART))
  w.rpc.limits.blocks = 50; w.wait(); r = await w.compare('2026-12-21'); assert.deepEqual([r.payments_not_read, r.confirmed, r.confirmed_not_read.map(p => [p.payment_id, p.day])], [[], [], [[a, '2026-12-22']]]); assert.match(r.summary, /Confirmed before, with a transfer that is not in the blocks read here: payment \S+ of 12\.5 \(2026-12-22\), its transfer is on 2026-12-22\. In the part that was read, no transfer was found\./)
  // Many of them: all are counted and in the structured answer, twenty are in the text.
  for (let i = 0; i < 24; i++) await w.pay(String(100 + i), {date: '2026-12-23'})
  w.wait(); r = await w.compare('2026-12-21'); assert.deepEqual([r.payments_not_read.length, r.confirmed_not_read.length], [24, 1]); assert.equal(NAMED.exec(r.summary)[1], '24'); assert.match(r.summary, /; and 4 more\./)
  // The limit of this program and a refusal of the endpoint have different names, also in the middle of a comparison.
  const old = w.rpc.state.perCall; let n = 0; w.rpc.state.perCall = c => c.method === 'eth_getLogs' && ++n > 200 ? {error: {code: -32005, message: 'limit'}} : old(c)
  w.wait(); r = await w.compare('2026-12-21'); assert.equal(r.read.stopped, 'rpc_rate_limited'); assert.equal(r.payments_not_read.length, 24); assert.match(r.summary, /refused because of too many requests/)
})
test('WC43. wherever the reading ends, every payment of the days asked about is named', async () => {
  let seed = 11, parts = 0, settled = 0; const pick = n => (seed = seed * 48271 % 2147483647) % n, day = n => new Date(Date.parse('2026-12-23') - n * 86_400_000).toISOString().slice(0, 10)
  for (let round = 0; round < 12; round++) {
    const w = await start(), all = new Map()
    for (let i = 0; i < 12; i++) { const ago = pick(6), usd = 1 + pick(9); all.set(id(await w.pay(String(usd), {date: day(ago)})), day(ago)); if (pick(2)) w.rpc.transfer(1_000_000 - ago * 86400 - pick(40_000), A, B, BigInt(usd) * 1_000_000n) }
    // In every second round some are confirmed first, also with a transfer of the day before or after.
    if (round % 2) { w.wait(); const known = await w.compare('2026-12-15'); for (const x of known.suggested) if (pick(4)) await w.ok('confirm_match', {payment_ids: ids(x.payments), transfer_id: x.transfer.transfer_id}); settled += known.suggested.length }
    w.rpc.limits.blocks = [50, 200, 700, 1500][pick(4)]; w.wait(); const from = day(1 + pick(5)), r = await w.compare(from), text = JSON.stringify({...r, summary: ''}); if (!r.read.complete) parts++
    for (const [p, d] of all) if (d >= from) assert.ok(text.includes(p), `round ${round}: ${p} of ${d} is missing, asked from ${from}, read until ${r.read.last_time}`)
    const twice = ids(r.payments_not_read ?? []).filter(p => JSON.stringify({...r, summary: '', payments_not_read: []}).replace(/"together_as_much":\{[^}]*\}/g, '').includes(p)); assert.deepEqual(twice, [])
    if ([...all.values()].some(d => d >= from)) assert.doesNotMatch(r.summary, /no recorded payment/)
    for (const p of ids(r.payments_not_read ?? [])) assert.ok(all.get(p) > r.read.last_time.slice(0, 10))
  }
  assert.ok(parts > 5 && settled > 5, `${parts} of them read only in part, ${settled} could be confirmed`)
})
test('WC44. a confirmed payment of the days asked about is named, wherever its transfer is, and "nothing recorded" is only said if it is so', async () => {
  const NONE = /no recorded payment/, DAY = 86400, w = await start(), at = (ago, usd) => w.rpc.transfer(1_000_000 - ago, A, B, BigInt(usd) * 1_000_000n), figures = async () => { const {balance_age_minutes, as_of, ...p} = await now(w); return p }
  // The head is 23 December, 12:00. Payments of the 21st, with transfers on the 20th at 20:00 and on the 22nd at 04:00, and one without a day.
  const early = id(await w.pay('8', {date: '2026-12-21'})), late = id(await w.pay('9', {date: '2026-12-21'})), undated = id(await w.pay('10')); at(2 * DAY + 16 * 3600, 8); at(DAY + 8 * 3600, 9); at(5 * DAY, 10)
  const one = {to: '2026-12-21'}, confirmed = r => (r.confirmed_not_read ?? []).map(p => [p.payment_id, p.day]); w.wait()
  let r = await w.compare('2026-12-21', one); assert.deepEqual([r.read.complete, ids(r.not_found).sort(), r.confirmed_not_read], [true, [early, late, undated].sort(), undefined])
  w.wait(); r = await w.compare('2026-12-16'); for (const s of r.suggested) await w.ok('confirm_match', {payment_ids: ids(s.payments), transfer_id: s.transfer.transfer_id}); const before = await figures()
  // All was read, and the transfers lie on the day before and after.
  w.wait(); r = await w.compare('2026-12-21', one); assert.deepEqual([r.read.complete, r.confirmed, confirmed(r), r.payments_not_read], [true, [], [[early, '2026-12-20'], [late, '2026-12-22']], undefined])
  assert.ok(r.summary.includes(`Confirmed before, with a transfer that is not in the blocks read here: payment ${early} of 8 (2026-12-21), its transfer is on 2026-12-20; payment ${late} of 9 (2026-12-21), its transfer is on 2026-12-22. No transfer was found.`), r.summary); assert.doesNotMatch(r.summary, NONE); assert.ok(!r.summary.includes(undated))
  // With the days of the transfers they are confirmed as ever, and nothing is named twice.
  w.wait(); r = await w.compare('2026-12-20'); assert.deepEqual([ids(r.confirmed).sort(), r.confirmed_not_read], [[early, late].sort(), undefined])
  // A transfer of the day asked about counts too, whatever day was stated.
  w.wait(); r = await w.compare('2026-12-20', {to: '2026-12-20'}); assert.deepEqual([ids(r.confirmed), r.confirmed_not_read], [[early], undefined])
  // Only a part is read, and it ends between the stated day and the transfer: the day was read, so that is not the reason.
  w.rpc.limits.blocks = 400; w.wait(); r = await w.compare('2026-12-21'); const end = r.read.last_time; assert.ok(!r.read.complete && end > '2026-12-22' && end < '2026-12-22T04', end)
  assert.deepEqual([confirmed(r), r.payments_not_read], [[[early, '2026-12-20'], [late, '2026-12-22']], []]); assert.doesNotMatch(r.summary, /their days were not read/); assert.doesNotMatch(r.summary, NONE); assert.match(r.summary, /In the part that was read, no transfer was found\./)
  // Days without any payment: the sentence is there, also for a payment without a day whose transfer was on another one.
  w.rpc.limits.blocks = 0; w.wait(); r = await w.compare('2026-12-22T05:00:00Z', {to: '2026-12-22'}); assert.ok(r.summary.includes(NOTHING('No transfer was found')), r.summary); assert.equal(r.confirmed_not_read, undefined)
  assert.deepEqual(await figures(), before, 'comparing changes no figure')
  // A payment that was not made from this wallet is recorded as well.
  await w.pay('5', {date: '2026-12-22', in_balance: 'elsewhere'}); w.wait(); r = await w.compare('2026-12-22T05:00:00Z', {to: '2026-12-22'}); assert.doesNotMatch(r.summary, NONE); assert.match(r.summary, /No transfer was found\. Not compared: 1 payment saved as not made from this wallet\./)
})
test('WC45. if no list has an entry, the answer says what was compared: never that nothing is recorded, and "no transfer" only if none was read', async () => {
  // East of UTC: recorded on the 24th at 05:00 by the user's own clock, which is the 23rd at 20:00 in UTC. The transfer was ten minutes before.
  const east = await start(); east.time.ms = Date.parse('2026-12-23T20:00:00Z'); await east.read(); const a = id(await east.pay('8', {date: '2026-12-24'})); east.move(8, {ago: 600})
  east.wait(); const s = (await east.compare()).suggested[0]; await east.ok('confirm_match', {payment_ids: ids(s.payments), transfer_id: s.transfer.transfer_id}); assert.deepEqual(ids(s.payments), [a])
  east.time.ms = Date.parse('2026-12-25T12:00:00Z'); let r = await east.compare('2026-12-24'); assert.doesNotMatch(r.summary, CLAIM)
  assert.ok(r.summary.includes(NOTHING('No transfer was found')), r.summary)
  // Going on from a time of day: the payment of that morning belongs to the part before.
  const on = await start(); await on.pay('8', {date: '2026-12-23'}); on.time.ms += 86_400_000
  r = await on.compare('2026-12-23T14:20:00Z', {to: '2026-12-23'}); assert.ok(r.summary.includes(NOTHING('No transfer was found')), r.summary); assert.doesNotMatch(r.summary, CLAIM)
  // The block of a confirmed transfer was replaced, and it is now four seconds later, on the next day.
  const moved = await start(), midnight = Date.parse('2026-12-22T00:00:00Z'), ago = () => Math.floor((moved.time.ms - midnight) / 1000)
  const b = id(await moved.pay('8', {date: '2026-12-21'})), tx = moved.move(8, {ago: ago() + 2}); moved.wait(); const m = (await moved.compare('2026-12-21')).suggested[0]; await moved.ok('confirm_match', {payment_ids: [b], transfer_id: m.transfer.transfer_id})
  moved.rpc.state.fork = 'b'; tx.n += 4n; moved.wait(); r = await moved.compare('2026-12-22'); assert.ok(r.read.complete)
  assert.deepEqual([r.confirmed, r.confirmed_but_gone, r.suggested, r.several_ways, r.not_found, r.not_recorded].flat(), []); assert.match(r.summary, / Nothing could be compared in this time\. Ask again with other days, for example one more before or after\./); assert.doesNotMatch(r.summary, /no transfer was found/i); assert.doesNotMatch(r.summary, CLAIM)
  // With both days it is said that the transfer of this match is not there any more.
  moved.wait(); r = await moved.compare('2026-12-21'); assert.ok(r.summary.includes(b), r.summary); assert.doesNotMatch(r.summary, CLAIM)
})
