// read_balance and the records: what is asked, what counts, what is never sent twice, and what a file and an older program see.
// All answers of the network are made up. Nothing leaves this computer.
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { openWallet } from '../src/local-mcp/network.ts'
import { INSTRUCTIONS, LOCAL_TOOLS, WALLET_INSTRUCTIONS, WALLET_TOOLS, callTool, inputSchema } from '../src/local-mcp/tools.ts'
import { FEATURES, readRecords } from '../src/records.ts'
import { blockHash } from './chain-fixtures.mjs'
import { A, B, KEY, setup } from './fixtures/local-mcp/chain-world.mjs'
import { MIN, START, TEMP, world } from './fixtures/local-mcp/world.mjs'

const file = r => readFileSync(r.file.replace(/^~/, homedir()), 'utf8')
const ids = r => r.payments.map(p => p.payment_id)

test('LW1. a reading is saved as the balance, with its network, its block and its age; the endpoint and the full address are in no answer', async () => {
  const w = setup()
  await w.ok('set_reserve', {unit: 'USDG', amount: '100'})
  const r = await w.read()
  assert.deepEqual([r.reading.amount, r.reading.network, r.reading.wallet, r.now.balance, r.now.available, r.now.balance_source, r.now.balance_age_minutes, r.now.network], ['1000', 'robinhood', '0x1111...1111', '1000', '900', 'wallet', 0, 'robinhood'])
  assert.match(r.summary, /^Read and saved: 1000 USDG in the wallet 0x1111\.\.\.1111 on Robinhood Chain.*Available = balance 1000 USDG \(read from the wallet less than a minute ago\)/)
  w.raw(db => assert.deepEqual({...db.prepare(`SELECT source, status, block_number, block_hash, finality FROM balances WHERE status = 'ok'`).get()}, {source: 'wallet', status: 'ok', block_number: '1000000', block_hash: blockHash(1_000_000n), finality: 'soft'}))
  w.wait(16 * MIN)
  const old = await w.ok('get_overview', {unit: 'USDG'})
  assert.deepEqual([old.positions[0].balance_is_old, old.positions[0].available, old.positions[0].balance_age_minutes], [true, '900', 16])
  assert.match(old.summary, /read from the wallet 16 minutes ago.*read more than 15 minutes ago. It still counts/)
  const all = JSON.stringify([r, old, await w.ok('records_info'), await w.ok('export_records'), await w.ok('list_checks')])
  assert.doesNotMatch(all, new RegExp(`${KEY}|node\\.example|${A}`)); assert.doesNotMatch(JSON.stringify(w.raw(db => ['balances', 'accounts', 'changes', 'requests'].map(t => db.prepare(`SELECT * FROM ${t}`).all()))), new RegExp(`${KEY}|node\\.example`))
})

test('LW2. at most one request a minute, for all programs together, and also after a failure; the other coin of the same block needs none', async () => {
  const w = setup(), other = setup({node: w.rpc, file: w.file, time: w.time})
  await w.read()
  const sent = w.sent()
  w.wait(30_000)
  const again = await w.read()
  assert.deepEqual([again.repeated, w.sent()], [true, sent]); assert.match(again.summary, /^This wallet was read within the last minute, so it was not read again\./)
  const no = await other.no('read_balance', {unit: 'ETH'}, 'unit read_too_soon'); assert.match(no.problems[0].message, /Try again in 30 seconds/)
  assert.equal((await w.read({unit: 'ETH'})).now.balance, '1'); assert.equal(w.sent(), sent)
  w.wait(31_000)
  w.rpc.state.http = [500, 500, 500, 500]
  await other.no('read_balance', {unit: 'ETH'}, 'unit rpc_unavailable')
  const after = w.sent()
  await w.no('read_balance', {unit: 'USDG'}, 'unit read_too_soon'); assert.equal(w.sent(), after)
})

test('LW3. what a reading asks: a payment not known to be in it; and never again what an earlier reading of this wallet contained', async () => {
  const w = setup()
  await w.ok('set_reserve', {unit: 'USDG', amount: '0'}); await w.read()
  const one = (await w.pay('100')).payment.payment_id
  assert.equal(await w.ok('get_overview', {unit: 'USDG'}).then(r => r.positions[0].available), '900')
  w.set(900); w.wait()
  const asked = await w.no('read_balance', {unit: 'USDG'}, 'payments payments_not_placed'), sent = w.sent()
  assert.deepEqual([ids(asked), asked.reading.amount, asked.now.balance, asked.now.available], [[one], '900', '1000', '900'], 'the figure is shown, but not used')
  const text = (await w.call('read_balance', {unit: 'USDG', reading_id: asked.reading_id})).content[0].text
  assert.match(text, /not saved and not used yet: 900 USDG.*reading_id rdg_/); assert.match(text, /"elsewhere"/)
  const saved = await w.read({reading_id: asked.reading_id, payments: [{payment_id: one, in_balance: 'yes'}]})
  assert.deepEqual([saved.now.balance, saved.now.available, saved.unexplained_fall, w.sent()], ['900', '900', undefined, sent])
  await w.no('read_balance', {unit: 'USDG', reading_id: asked.reading_id}, 'reading_id reading_overtaken'); await w.no('read_balance', {unit: 'USDG', reading_id: asked.reading_id}, 'reading_id reading_gone')
  w.wait()
  assert.equal((await w.read()).now.available, '900', 'no question: it was in the last reading, and that block is still there')
  // The block of the last reading was replaced: then the payments in it are asked about again.
  w.wait(); w.rpc.state.fork = 'b'
  const replaced = await w.no('read_balance', {unit: 'USDG'}, 'still_included confirm_included')
  assert.deepEqual(ids(replaced), [one])
  assert.equal((await w.read({reading_id: replaced.reading_id, still_included: true})).now.available, '900')
})

test('LW4. a payment by card or from another wallet: "elsewhere" is never subtracted, never asked about again, and can be undone without a new balance', async () => {
  const w = setup()
  await w.ok('set_reserve', {unit: 'USDG', amount: '0'}); await w.read()
  const bill = (await w.ok('add_commitment', {unit: 'USDG', amount: '300', label: 'Rent'})).commitment.commitment_id
  const paid = await w.pay('300', {commitment_id: bill, in_balance: 'elsewhere'})
  assert.deepEqual([paid.commitment.status, paid.payment.in_balance, paid.now.available, paid.now.paid_not_in_balance], ['settled', 'elsewhere', '1000', '0'])
  const late = (await w.pay('50')).payment.payment_id
  w.wait()
  const asked = await w.no('read_balance', {unit: 'USDG'}, 'payments payments_not_placed'); assert.deepEqual(ids(asked), [late])
  assert.equal((await w.read({reading_id: asked.reading_id, payments: [{payment_id: late, in_balance: 'elsewhere'}]})).now.available, '1000')
  for (const fork of ['a', 'b', 'b']) { w.rpc.state.fork = fork; w.wait(); assert.equal((await w.read()).now.available, '1000', 'also after a replaced block') }
  assert.match((await w.ok('list_payments', {unit: 'USDG'})).summary, /not paid from this wallet/)
  const undone = await w.ok('undo_payment', {payment_id: paid.payment.payment_id})
  assert.deepEqual([undone.balance_needed, undone.now.available, undone.commitment.status], [false, '700', 'open'])
  // The same for one that the reading contains: what was read is right, only the entry was wrong.
  const wrong = await w.pay('40', {in_balance: 'yes'}); assert.equal((await w.ok('undo_payment', {payment_id: wrong.payment.payment_id})).balance_needed, false)
  assert.deepEqual([(await w.ok('get_overview', {unit: 'USDG'})).positions[0].balance_needed, (await w.ok('get_overview', {unit: 'USDG'})).positions[0].available], [false, '700'])
  // Corrected: every answer is given anew, and a plain "yes" takes the mark away.
  w.wait()
  const fix = await w.no('read_balance', {unit: 'USDG', correction: true}, 'payments payments_not_placed'); assert.deepEqual(ids(fix), [late])
  await w.read({reading_id: fix.reading_id, correction: true, payments: [{payment_id: late, in_balance: 'yes'}]})
  assert.equal((await w.ok('list_payments', {unit: 'USDG'})).payments.find(p => p.payment_id === late).in_balance, 'yes')
  // Where there is no wallet the answer means nothing.
  const t = setup(); await t.typed('5'); await t.no('record_payment', {unit: 'USDG', amount: '1', in_balance: 'elsewhere', balance_number: 1}, 'in_balance elsewhere_needs_wallet')
})

test('LW5. a payment started after the reading is not in it: "yes" is refused, and the next reading settles it', async () => {
  const w = setup()
  await w.ok('set_reserve', {unit: 'USDG', amount: '0'}); await w.read()
  const hold = (await w.ok('hold_funds', {unit: 'USDG', amount: '200'})).hold.hold_id
  await w.ok('start_payment', {hold_id: hold, request_key: 'pay-one-1'})
  for (const in_balance of ['yes', 'unknown']) assert.match((await w.no('record_payment', {hold_id: hold, amount: '200', in_balance, balance_number: await w.number()}, 'in_balance started_after_reading')).problems[0].message, /next reading settles it/)
  const paid = await w.ok('record_payment', {hold_id: hold, amount: '200', balance_number: await w.number()})
  assert.deepEqual([paid.payment.in_balance, paid.now.available], ['no', '800'], 'decided by the order of the records, so nothing is asked')
  // Started, then read again: nobody knows, so it is called doubtful until it is recorded.
  const next = (await w.ok('hold_funds', {unit: 'USDG', amount: '100'})).hold.hold_id
  await w.ok('start_payment', {hold_id: next, request_key: 'pay-two-2'})
  w.wait(); w.set(700)
  const asked = await w.no('read_balance', {unit: 'USDG'}, 'payments payments_not_placed')
  const r = await w.read({reading_id: asked.reading_id, payments: [{payment_id: paid.payment.payment_id, in_balance: 'yes'}]})
  assert.deepEqual([r.now.available, r.now.available_at_most, r.now.started_payments_in_doubt.map(h => h.hold_id), r.unexplained_fall], ['600', '700', [next], '100']); assert.match(r.summary, /A payment that was started, see below, can be the reason/)
  await w.no('record_payment', {hold_id: next, amount: '100', balance_number: await w.number()}, 'in_balance in_balance_required')
  assert.equal((await w.ok('record_payment', {hold_id: next, amount: '100', in_balance: 'yes', balance_number: await w.number()})).now.available, '700')
})

test('LW6. a failed reading gives no figure: the last one stays with its age and the reason, never zero', async () => {
  const w = setup()
  const first = await w.no('read_balance', {unit: 'USDG'}, 'unit rpc_unavailable').catch(() => null); assert.equal(first, null, 'the made-up chain answers')
  for (const [state, code] of [[{http: [500, 500, 500, 500]}, 'rpc_unavailable'], [{http: [429, 429, 429, 429]}, 'rpc_rate_limited'], [{chainId: '0x1'}, 'chain_mismatch'], [{decimals: 18n}, 'decimals_mismatch']]) {
    w.wait(); const kept = {...w.rpc.state}; Object.assign(w.rpc.state, state)
    const r = await w.no('read_balance', {unit: 'USDG'}, `unit ${code}`), text = (await w.ok('get_overview', {unit: 'USDG'})).summary
    assert.deepEqual([r.now.balance, r.now.failed_reading.reason], ['1000', code]); assert.match(r.problems[0].message, /was not read.*no new figure; never take it for zero/)
    assert.match(text, /balance 1000 USDG|Balance 1000 USDG/); assert.match(text, /A later reading of the balance failed, at 2026-12-23T/)
    Object.assign(w.rpc.state, kept, {http: []})
  }
  w.wait(); const good = await w.read(); assert.equal(good.now.failed_reading, undefined)
  const none = setup(); none.rpc.state.http = [500, 500, 500, 500]
  const r = await none.no('read_balance', {unit: 'USDG'}, 'unit rpc_unavailable'); assert.equal(r.now, undefined); assert.equal((await none.ok('get_overview')).saved, false, 'nothing was saved, so nothing shows')
  // A program that was stopped during a reading leaves the attempt.
  w.raw(db => db.prepare(`INSERT INTO balances (account_id, source, status, run_id, recorded_at) SELECT id, 'wallet', 'reading', 'x', '2026-12-23T13:00:00Z' FROM accounts WHERE unit = 'USDG'`).run())
  assert.equal((await w.ok('get_overview', {unit: 'USDG'})).positions[0].failed_reading.reason, 'interrupted')
})

test('LW7. another wallet: nothing is read before the user agreed; then every payment is asked about, also what was paid from elsewhere', async () => {
  const w = setup()
  await w.ok('set_reserve', {unit: 'USDG', amount: '0'}); await w.read()
  const card = (await w.pay('10', {in_balance: 'elsewhere'})).payment.payment_id, old = (await w.pay('20', {in_balance: 'yes'})).payment.payment_id
  const other = setup({address: B, file: w.file, time: w.time, node: w.rpc}); other.set(400); w.wait()
  const sent = w.sent()
  await other.no('read_balance', {unit: 'USDG'}, 'change_wallet other_wallet'); assert.equal(w.sent(), sent, 'nothing was sent')
  const asked = await other.no('read_balance', {unit: 'USDG', change_wallet: true}, 'still_included confirm_included')
  assert.deepEqual(ids(asked).sort(), [card, old].sort()); assert.equal(asked.now.balance, '1000')
  const r = await other.read({reading_id: asked.reading_id, still_included: true})
  assert.deepEqual([r.now.balance, r.now.available, r.unexplained_fall], ['400', '400', undefined], 'the two wallets are not compared')
  assert.deepEqual((await other.ok('list_payments', {unit: 'USDG'})).payments.map(p => p.in_balance), ['yes', 'yes'])
  w.wait(); await w.no('read_balance', {unit: 'USDG'}, 'change_wallet other_wallet')
})

test('LW8. records belong to one network: a test network never stands among real records, and every answer from trial records says so', async () => {
  const w = setup(); await w.read(); w.wait()
  const trial = setup({network: 'robinhood-testnet', file: w.file, time: w.time})
  for (const more of [{}, {change_wallet: true}, {trial_records: true}]) await trial.no('read_balance', {unit: 'ETH', ...more}, 'input other_network')
  assert.equal(trial.sent(), 0)
  // Something is saved, and nobody knows whether it is real.
  const t = setup({network: 'robinhood-testnet'}); await t.ok('add_commitment', {unit: 'USD', amount: '5'})
  await t.no('read_balance', {unit: 'ETH'}, 'trial_records trial_or_real'); assert.equal(t.sent(), 0)
  const r = await t.ok('read_balance', {unit: 'ETH', trial_records: true}); assert.deepEqual([r.now.balance, r.test_network, r.network], ['1', true, 'robinhood-testnet'])
  for (const [name, args] of [['get_overview', {}], ['list_commitments', {}], ['check_with_records', {unit: 'USD', amount: '1'}], ['set_reserve', {unit: 'EUR', amount: '1'}], ['records_info', {}], ['export_records', {}], ['undo_payment', {payment_id: 'pay_' + '0'.repeat(32)}], ['set_balance', {unit: 'ETH'}]]) {
    const x = await t.call(name, args)
    if (name === 'set_balance') continue                                    // a call that was not understood says nothing about the records
    assert.match(x.content[0].text, /These records are for a trial on Robinhood Chain Testnet: the figures are not real money\.$/, name); assert.equal(x.structuredContent.test_network, true)
    if (!x.isError) assert.equal(x.structuredContent.summary, x.content[0].text)
  }
  const main = setup({file: t.file, time: t.time}); t.wait(); await main.no('read_balance', {unit: 'USDG'}, 'input other_network'); assert.equal(main.sent(), 0)
  // An empty place needs no question.
  assert.equal((await setup({network: 'robinhood-testnet'}).ok('read_balance', {unit: 'ETH'})).test_network, true)
  assert.doesNotMatch((await w.ok('get_overview')).summary, /trial/)
})

test('LW9. more left the wallet than was recorded: a remark with the fees of ETH, and no figure is changed by it', async () => {
  const w = setup(); await w.ok('set_reserve', {unit: 'ETH', amount: '0'}); await w.ok('set_reserve', {unit: 'USDG', amount: '0'})
  await w.read(); assert.equal((await w.read({unit: 'ETH'})).unexplained_fall, undefined)
  const next = async (unit, usd, eth) => { w.set(usd, eth); w.wait(); return w.read({unit}) }
  let r = await next('ETH', 1000, 0.9995); assert.deepEqual([r.unexplained_fall, r.now.available], ['0.0005', '0.9995']); assert.match(r.summary, /Network fees alone can be the reason\./); assert.doesNotMatch(r.summary, /not recorded/)
  r = await next('ETH', 1000, 0.9); assert.match(r.summary, /not recorded.*A part of it can be network fees/)
  r = await next('ETH', 1000, 1.5); assert.equal(r.unexplained_fall, undefined)
  r = await next('USDG', 940, 1.5); assert.deepEqual([r.unexplained_fall, r.now.available], ['60', '940']); assert.match(r.summary, /not recorded\. If so, the money has already left the balance, and its open commitment is still subtracted as well\./); assert.doesNotMatch(r.summary, /fees/)
})

test('LW10. the settings were removed, or are wrong: the balance still counts with its age, and a typed one can follow', async () => {
  const w = setup(); await w.ok('set_reserve', {unit: 'USDG', amount: '0'}); await w.read(); w.wait(3 * 60 * MIN)
  const plain = world({file: w.file, time: w.time}), seen = await plain.ok('get_overview', {unit: 'USDG'})
  assert.deepEqual([seen.positions[0].available, seen.positions[0].balance_is_old], ['1000', true]); assert.match(seen.summary, /read from the wallet 3 hours ago.*this AI app has no wallet in its settings any more: ask the user/)
  const card = await plain.no('record_payment', {unit: 'USDG', amount: '5', balance_number: seen.positions[0].balance_number}, 'in_balance in_balance_required'); assert.match(card.problems[0].message, /the answer is "elsewhere"/)
  assert.equal((await plain.ok('set_balance', {unit: 'USDG', amount: '800', balance_number: seen.positions[0].balance_number})).now.balance_source, undefined)
  const wrong = world({wallet: openWallet({TENORLOCK_NETWORK: 'x', TENORLOCK_RPC_URL: `http://node.example/${KEY}`, TENORLOCK_WALLET: '0x12'})})
  const r = await wrong.no('read_balance', {unit: 'ETH'}, 'TENORLOCK_NETWORK unknown_network', 'TENORLOCK_RPC_URL invalid_endpoint', 'TENORLOCK_WALLET invalid_address')
  assert.doesNotMatch(JSON.stringify(r), new RegExp(`${KEY}|node.example|0x12`))
})

test('LW11. a file: the network, the source, a failed reading and the answers go with it, the wallet does not; a reading after opening it asks again', async () => {
  const w = setup(); await w.ok('set_reserve', {unit: 'USDG', amount: '0'}); await w.read()
  const inside = (await w.pay('20', {in_balance: 'yes'})).payment.payment_id, card = (await w.pay('10', {in_balance: 'elsewhere'})).payment.payment_id
  w.wait(); w.rpc.state.http = [429, 429, 429, 429]; await w.no('read_balance', {unit: 'USDG'}, 'unit rpc_rate_limited')
  const out = await w.ok('export_records'), text = file(out), {records} = readRecords(text, {supports: FEATURES}, '2026-12-24T12:00:00Z'), [a] = records.accounts
  assert.match(out.summary, /belong to a wallet on Robinhood Chain.*no address, block or transaction.*Versions before 0\.5\.0/)
  assert.deepEqual([records.version, a.network, a.balance, a.failed_reading], [2, 'robinhood', {amount: '1000' + '0'.repeat(18), as_of: '2026-12-23T11:59:58Z', recorded_at: '2026-12-23T12:00:00Z', source: 'wallet'}, {at: '2026-12-23T12:02:00Z', reason: 'rpc_rate_limited'}])
  assert.deepEqual(records.payments.map(p => [p.id, p.in_balance, p.paid_elsewhere]), [[inside, 'yes', undefined], [card, 'yes', true]])
  assert.doesNotMatch(text, new RegExp(`${KEY}|0x|1{40}|1000000"|node`), 'no address, block or endpoint')
  const path = join(TEMP, 'wallet-out.json'); writeFileSync(path, text)
  const n = setup({time: w.time}); const opened = await n.ok('import_records', {path})
  assert.deepEqual([opened.positions[0].balance_source, opened.positions[0].network, opened.positions[0].available, opened.positions[0].failed_reading.reason], ['wallet', 'robinhood', '1000', 'rpc_rate_limited'])
  assert.deepEqual(JSON.parse(file(await n.ok('export_records'))).accounts, records.accounts, 'saving it again gives the same')
  n.set(1000); n.wait(); const asked = await n.no('read_balance', {unit: 'USDG'}, 'still_included confirm_included'); assert.deepEqual(ids(asked).sort(), [inside, card].sort(), 'which wallet it was is not in the file, so what was paid from elsewhere is asked about as well')
  assert.equal((await n.read({reading_id: asked.reading_id, still_included: true})).now.available, '1000')
  // A trial stays a trial.
  const t = setup({network: 'robinhood-testnet'}); await t.ok('read_balance', {unit: 'ETH'}); writeFileSync(path, file(await t.ok('export_records')))
  const m = setup(); assert.equal((await m.ok('import_records', {path})).test_network, true); await m.no('read_balance', {unit: 'ETH'}, 'input other_network')
})

test('LW12. what the AI app is told: nothing of a wallet without the settings; with them three tools more, and no field for an address or an endpoint', async () => {
  assert.deepEqual(Object.keys(WALLET_TOOLS), ['read_balance', 'compare_payments', 'confirm_match']); assert.ok(Object.keys(WALLET_TOOLS).every(n => !Object.hasOwn(LOCAL_TOOLS, n)))
  assert.deepEqual([Object.keys(WALLET_TOOLS.compare_payments.fields), Object.keys(WALLET_TOOLS.confirm_match.fields)], [['unit', 'from', 'to'], ['payment_ids', 'transfer_id', 'take_back']])
  const {properties} = inputSchema(WALLET_TOOLS.read_balance, true); assert.deepEqual(Object.keys(properties), ['unit', 'reading_id', 'payments', 'still_included', 'correction', 'change_wallet', 'trial_records', 'start_over'])
  assert.doesNotMatch(JSON.stringify(Object.values(LOCAL_TOOLS).map(t => inputSchema(t))), /"elsewhere"|\\"elsewhere/); assert.match(JSON.stringify(inputSchema(LOCAL_TOOLS.record_payment, true)), /"elsewhere"/)
  assert.ok(WALLET_TOOLS.read_balance.description.length < 700); assert.doesNotMatch(INSTRUCTIONS, /read_balance/)
  assert.doesNotMatch(WALLET_INSTRUCTIONS + JSON.stringify(Object.values(WALLET_TOOLS).map(t => [t.title, t.description, inputSchema(t, true)])), /[\u2013\u2014]|\bfree\b|\bsafe\b/i)
  const r = await callTool('read_balance', {unit: 'ETH', address: A, url: 'https://evil.example'}, setup().at, START); assert.equal(r.structuredContent.problems[0].code, 'unknown_field')
})

test('LW13. only the currency that was read belongs to the wallet: the others keep their questions, answers and names', async () => {
  const w = setup(), usd = {unit: 'USD', amount: '10', separate: true}; await w.read(); await w.ok('set_balance', {unit: 'USD', amount: '100'})
  const refusal = async (a, n) => { const r = await w.call('record_payment', a); assert.equal(r.isError, true); assert.equal(/"elsewhere"/.test(r.content[0].text), n, r.content[0].text); return r.structuredContent.error }
  assert.equal(await refusal(usd, false), 'balance_number_missing'); assert.equal(await refusal({...usd, balance_number: await w.number('USD')}, false), 'in_balance_required')
  assert.equal(await refusal({...usd, unit: 'USDG'}, true), 'balance_number_missing'); assert.equal(await refusal({...usd, unit: 'USDG', balance_number: await w.number()}, true), 'in_balance_required')
  assert.equal((await w.call('record_payment', {...usd, in_balance: 'elsewhere', balance_number: await w.number('USD')})).structuredContent.error, 'elsewhere_needs_wallet')
  const all = (await w.ok('get_overview')).positions; assert.deepEqual(all.map(p => [p.unit, p.network]).sort(), [['USD', undefined], ['USDG', 'robinhood']])
})
