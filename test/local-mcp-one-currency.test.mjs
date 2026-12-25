// A records file with one of several currencies: everything of that currency and nothing of another, and nobody can take it for all.
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { FEATURES, readRecords } from '../src/records.ts'
import { setup } from './fixtures/local-mcp/chain-world.mjs'

const unit = 'USDG', path = r => r.file.replace(/^~/, homedir()), text = r => readFileSync(path(r), 'utf8'), read = r => readRecords(text(r), {supports: [...FEATURES]}, '2026-12-25T00:00:00Z')
const refused = async (w, name, a) => { const r = await w.call(name, a); assert.equal(r.isError, true, r.content[0].text); return {...r.structuredContent, text: r.content[0].text} }
const one = async (w, u) => (await w.ok('get_overview', {unit: u})).positions[0]
const plain = ({as_of, balance_number, balance_age_minutes, balance_is_old, ...p}) => p
async function three() {
  const w = setup(); await w.ok('set_reserve', {unit, amount: '50'}); await w.read(); await w.read({unit: 'ETH'})
  await w.ok('set_balance', {unit: 'EUR', amount: '500'}); await w.ok('set_reserve', {unit: 'EUR', amount: '20'})
  for (const u of [unit, 'EUR']) {
    const n = await w.number(u), budget_id = (await w.ok('set_budget', {unit: u, amount: '300', period: 'month', label: 'Tools ' + u})).budget_id
    const bill = (await w.ok('add_commitment', {unit: u, amount: '100', due: '2027-01-10', label: 'Rent ' + u, budget_id})).commitment.commitment_id
    await w.ok('record_payment', {unit: u, commitment_id: bill, amount: '30', in_balance: 'no', balance_number: n}); await w.ok('record_payment', {unit: u, amount: '7', in_balance: 'no', balance_number: n})
    const undone = (await w.ok('record_payment', {unit: u, amount: '9', in_balance: 'no', balance_number: n})).payment.payment_id; await w.ok('undo_payment', {payment_id: undone})
    await w.ok('hold_funds', {unit: u, amount: '11'}); const ended = (await w.ok('hold_funds', {unit: u, amount: '12'})).hold.hold_id; await w.ok('release_hold', {hold_id: ended})
  }
  return w
}
test('OC1. everything of the currency is in the file and nothing of another; the parts together are the whole', async () => {
  const w = await three(), all = read(await w.ok('export_records')).records, parts = {}
  for (const u of ['ETH', 'EUR', unit]) {
    const r = await w.ok('export_records', {unit: u}), x = read(r); parts[u] = x.records; const left = ['ETH', 'EUR', unit].filter(v => v !== u)
    assert.deepEqual([x.ok, x.records.version, x.records.left_out, r.left_out, x.contents.units, r.units], [true, 2, left, left, [u], [u]]); assert.match(r.file, new RegExp(`/tenorlock-records-${u}-only-[0-9-]+\\.json$`)); assert.match(r.summary, new RegExp(`holds only ${u}\\. Not in it: everything in ${left.join(' and ')}\\. So it is no backup of all records.*Versions before 0\\.5\\.0`))
    assert.equal(r.ended_holds_left_out, u === 'ETH' ? undefined : 1); for (const v of left) assert.ok(!text(r).replace(/"left_out": \[[^\]]*\]/, '').includes(v), `${v} in the file of ${u}`)
  }
  for (const k of ['accounts', 'commitments', 'payments', 'budgets', 'holds']) { const sort = l => [...l].sort((a, b) => a.id < b.id ? -1 : 1); assert.deepEqual(sort(Object.values(parts).flatMap(p => p[k] ?? [])), sort(all[k]), k) }
  assert.deepEqual([parts[unit].payments.length, parts[unit].budgets.length, parts[unit].holds.length, parts[unit].accounts[0].wallet_unit, parts.EUR.accounts[0].network], [3, 1, 1, unit, undefined])
})
test('OC2. with one currency saved it is the full file; with nothing in that currency there is none', async () => {
  const w = setup(); await w.ok('set_balance', {unit: 'EUR', amount: '5'}); const r = await w.ok('export_records', {unit: 'EUR'}), x = read(r)
  assert.deepEqual([x.records.version, x.records.left_out, r.left_out], [1, undefined, undefined]); assert.doesNotMatch(r.file + r.summary, /-only-|holds only|no backup/); assert.equal(text(r), text(await w.ok('export_records')))
  const folder = join(dirname(w.file), 'exports'), before = readdirSync(folder).length, no = await refused(w, 'export_records', {unit: 'USD'}); assert.deepEqual([no.error, readdirSync(folder).length], ['nothing_in_unit', before]); assert.equal((await refused(w, 'export_records', {unit: 'usd'})).problems[0].field, 'unit')
})
test('OC3. a part is opened only after a yes, and is then a workspace of its own', async () => {
  const w = await three(), r = await w.ok('export_records', {unit}), n = setup(), id = async x => (await x.ok('records_info')).workspace_id
  const no = await refused(n, 'import_records', {path: path(r)}); assert.equal(no.error, 'part_of_records'); assert.match(no.text, /holds USDG\. Those records also have ETH and EUR, which are not in it\. Ask the user.*one_currency_only true/); assert.equal((await n.ok('get_overview')).saved, false)
  const yes = await n.ok('import_records', {path: path(r), one_currency_only: true}); assert.deepEqual(yes.left_out, ['ETH', 'EUR']); assert.match(yes.summary, /Only USDG was in this file\. What the original records have in ETH and EUR is not here\./)
  assert.deepEqual(plain(await one(n, unit)), plain(await one(w, unit)), 'the same figures')
  assert.notEqual(await id(n), await id(w)); const again = read(await n.ok('export_records')).records; assert.deepEqual([again.left_out, again.workspace_id], [undefined, await id(n)]); assert.deepEqual(again.payments, read(r).records.payments)
  // A full file needs no yes, and is still the same workspace.
  const m = setup(); assert.equal((await m.ok('import_records', {path: path(await w.ok('export_records')), one_currency_only: true})).left_out, undefined); assert.equal(await id(m), await id(w))
})
test('OC4. the same figures in the part as in the whole, also with a test network, a failed reading and a payment in doubt', async () => {
  const w = setup({network: 'robinhood-testnet'}); await w.ok('set_reserve', {unit, amount: '0'}, {}); await w.read({trial_records: true}); const p = (await w.pay('40')).payment.payment_id; await w.pay('5', {in_balance: 'elsewhere'}); await w.ok('set_balance', {unit: 'USD', amount: '5'})
  w.wait(); const q = await refused(w, 'read_balance', {unit}); await w.read({reading_id: q.reading_id, payments: [{payment_id: p, in_balance: 'unknown'}]}); w.wait(); w.rpc.state.http = [429, 429, 429]; await refused(w, 'read_balance', {unit})
  const r = await w.ok('export_records', {unit}), n = setup({network: 'robinhood-testnet'}); assert.match(r.summary, /not real money/); await n.ok('import_records', {path: path(r), one_currency_only: true})
  const a = await one(n, unit); assert.deepEqual(plain(a), plain(await one(w, unit))); assert.deepEqual([a.available, a.available_at_most, a.failed_reading.reason, a.network], ['960', '1000', 'rpc_rate_limited', 'robinhood-testnet'])
})
test('OC5. a part of the records of a trial says that it is one, also without a currency of the wallet, and that stays after opening', async () => {
  const testnet = {network: 'robinhood-testnet'}, w = setup(testnet); await w.ok('set_reserve', {unit, amount: '0'}); await w.read({trial_records: true}); await w.ok('set_balance', {unit: 'USD', amount: '5000'}); await w.ok('set_reserve', {unit: 'USD', amount: '0'}); await w.ok('add_commitment', {unit: 'USD', amount: '100'})
  const whole = read(await w.ok('export_records')), r = await w.ok('export_records', {unit: 'USD'}), part = read(r); assert.deepEqual([whole.records.trial_network, whole.contents.network, part.records.trial_network, part.contents.network, part.contents.features.includes('trial_network')], [undefined, 'robinhood-testnet', 'robinhood-testnet', 'robinhood-testnet', true])
  assert.match(r.summary, /these figures are from a trial on Robinhood Chain Testnet\. Versions before 0\.5\.0.*refuse to open it/)
  const n = setup(), opened = await n.ok('import_records', {path: path(r), one_currency_only: true}); for (const x of [opened, await n.ok('get_overview'), await n.ok('check_with_records', {unit: 'USD', amount: '1'})]) { assert.equal(x.test_network, true); assert.match(x.summary, /not real money\.$/) }
  n.wait(); assert.equal((await refused(n, 'read_balance', {unit})).error, 'other_network', 'no real figure beside them')
  // Saved again it is whole, and still a trial. The dashboard and earlier versions refuse it instead of showing real money.
  const again = read(await n.ok('export_records')); assert.deepEqual([again.records.version, again.records.left_out, again.records.trial_network], [2, undefined, 'robinhood-testnet'])
  const t = setup(testnet); await t.ok('import_records', {path: path(r), one_currency_only: true}); t.wait(); await t.read(); const both = read(await t.ok('export_records')).records; assert.deepEqual([both.trial_network, both.accounts.map(a => a.network)], [undefined, [undefined, 'robinhood-testnet']], 'the account says it now')
  // On the main network nothing is said.
  const m = await three(); assert.equal(read(await m.ok('export_records', {unit: 'EUR'})).records.trial_network, undefined)
})
