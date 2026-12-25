// The direct way from the published 0.2.0 to this version. The fixture was made with the published package: every call with its answer, and the rows of its file.
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { FILE } from '../src/local-mcp/store.ts'
import { LOCAL_TOOLS } from '../src/local-mcp/tools.ts'
import { setup } from './fixtures/local-mcp/chain-world.mjs'
import { Database, TEMP, world } from './fixtures/local-mcp/world.mjs'

const OLD = JSON.parse(readFileSync(new URL('./fixtures/local-mcp/made-by-0.2.0.json', import.meta.url), 'utf8')), LISTS = OLD.calls.slice(-5)
let files = 0
// The file as 0.2.0 left it, row for row.
function oldFile() {
  const folder = join(TEMP, `from-old-${++files}`), file = join(folder, FILE)
  mkdirSync(folder, {mode: 0o700})
  const db = new Database(file)
  db.exec(`PRAGMA foreign_keys = OFF; PRAGMA user_version = ${OLD.user_version}; PRAGMA application_id = ${OLD.application_id}`)
  for (const x of OLD.schema.filter(x => x.type === 'table')) db.exec(x.sql)
  for (const [table, rows] of Object.entries(OLD.rows)) { if (table === 'sqlite_sequence') db.exec('DELETE FROM sqlite_sequence'); for (const r of rows) db.prepare(`INSERT INTO ${table} (${Object.keys(r).join(', ')}) VALUES (${Object.keys(r).map(() => '?').join(', ')})`).run(...Object.values(r)) }
  for (const x of OLD.schema.filter(x => x.type !== 'table')) db.exec(x.sql)
  db.close()
  return file
}
const plain = x => JSON.parse(JSON.stringify(x))
const dump = db => plain({version: db.prepare('PRAGMA user_version').get(), id: db.prepare('PRAGMA application_id').get(), schema: db.prepare("SELECT type, name, sql FROM sqlite_schema WHERE sql IS NOT NULL AND name NOT LIKE 'sqlite_%' ORDER BY name").all(),
  rows: Object.fromEntries(Object.keys(OLD.rows).map(t => [t, db.prepare(`SELECT * FROM ${t}`).all()]))})
// IDs and folders are other ones each time: each ID becomes its place in the order in which it was first seen.
const names = folder => { const seen = new Map(); return x => JSON.parse(JSON.stringify(x).replaceAll(folder, 'FOLDER').replace(/\b(obl|pay|run|wsp|acc|ws)_[0-9a-f]{32}/g, id => { if (!seen.has(id)) seen.set(id, `${id.slice(0, 3)}-${seen.size + 1}`); return seen.get(id) })) }
const parts = (a, b, at = '', out = []) => {
  if (JSON.stringify(a) === JSON.stringify(b)) return out
  if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object') return [...out, at]
  for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) out = parts(a[k] ?? null, b[k] ?? null, Array.isArray(a) ? at + '[]' : `${at}.${k}`, out)
  return [...new Set(out)]
}

test('LU1. a file of 0.2.0 with every kind of entry: the same lists and figures, no row changed, and every old tool goes on with it', async () => {
  const file = oldFile(), w = world({file, time: plain(OLD.clock)}), before = w.raw(dump)
  assert.deepEqual(before.rows, OLD.rows)
  w.time.up += 60_000                                                                         // so that a needless note of the time would be seen in the file
  for (const {tool, args, answer} of LISTS) {
    const now = plain(await w.ok(tool, args))
    // New: how many budgets and holds there are.
    if (tool === 'records_info') { assert.deepEqual([now.budgets, now.live_holds], [0, 0]); delete now.budgets; delete now.live_holds; assert.equal(now.file, file); now.file = answer.file; now.summary = answer.summary }
    assert.deepEqual(now, answer, tool)
  }
  assert.deepEqual(w.raw(dump), before, 'looking changes nothing')

  const usd = async () => (await w.ok('get_overview', {unit: 'USD'})).positions[0], was = await usd(), rent = LISTS[1].answer.commitments.find(c => c.label === 'Rent')
  const paid = await w.ok('record_payment', {commitment_id: rent.commitment_id, amount: rent.amount, date: '2026-12-15', in_balance: 'no', balance_number: was.balance_number})
  assert.deepEqual([paid.commitment.status, (await usd()).available], ['settled', was.available], 'an old commitment is paid here and counted once')
  await w.ok('undo_payment', {payment_id: paid.payment.payment_id})
  assert.equal((await usd()).available, was.available)
  const held = await w.ok('hold_funds', {commitment_id: rent.commitment_id, amount: rent.amount})
  assert.equal((await usd()).available, was.available, 'money on hold for an old commitment is a part of it')
  await w.ok('release_hold', {hold_id: held.hold.hold_id})
  await w.add('1'); await w.ok('set_reserve', {unit: 'USD', amount: '101'}); await w.ok('check_with_records', {unit: 'USD', amount: '1'})

  // Nothing of the old file is lost, and nothing keeps 0.2.0 from going on with it.
  const after = w.raw(dump)
  assert.deepEqual([after.version, after.id, after.schema], [before.version, before.id, before.schema])
  assert.deepEqual([after.rows.meta[0].min_reader, after.rows.meta[0].min_writer], [before.rows.meta[0].min_reader, before.rows.meta[0].min_writer])
  for (const table of ['changes', 'balances', 'reserves', 'checks', 'requests', 'accounts', 'payments']) {
    assert.deepEqual(after.rows[table].slice(0, before.rows[table].length), before.rows[table], table)
  }
})

test('LU2. the calls of every tool of 0.2.0, made again here: the same answers, except where it is written down', async () => {
  // Tool and place of what is different, and why.
  const KNOWN = {
    'add_commitment.summary': 'a repeated call also says since when it is saved', 'record_payment.summary': 'a repeated call also says since when it is recorded',
    'records_info.budgets': 'new: how many budgets there are', 'records_info.live_holds': 'new: how many holds have not ended'
  }
  const w = world({time: {...OLD.clock}}), folder = join(w.file, '..'), was = names('FOLDER'), is = names(folder), ids = new Map(), found = {}
  let session = 1, at = w
  for (const {at: when, session: s, tool, args, answer} of OLD.calls) {
    w.time.up += Date.parse(when) - w.time.ms; w.time.ms = Date.parse(when)
    if (s !== session) { at.close(); at = world({file: w.file, time: w.time}); session = s }
    const r = await at.call(tool, JSON.parse(JSON.stringify(args).replace(/\b(obl|pay)_[0-9a-f]{32}/g, id => ids.get(id)))), now = plain(r.structuredContent)
    const from = JSON.stringify(answer).match(/\b(obl|pay)_[0-9a-f]{32}/g) ?? [], to = JSON.stringify(now).match(/\b(obl|pay)_[0-9a-f]{32}/g) ?? []
    from.filter((id, i) => from.indexOf(id) === i).forEach((id, i) => { if (!ids.has(id)) ids.set(id, to.filter((x, j) => to.indexOf(x) === j)[i]) })
    for (const p of parts(was(answer), is(now))) (found[`${tool}${p}`] ??= []).push([args, answer.summary ?? answer.problems, now.summary ?? now.problems])
  }
  assert.deepEqual(Object.keys(found).filter(k => !KNOWN[k]), [], JSON.stringify(found, null, 1).slice(0, 9000))
  assert.deepEqual(Object.keys(KNOWN).filter(k => !found[k]), [])
  const tools = new Set(OLD.calls.map(c => c.tool))
  assert.equal(tools.size, 15, 'with check_payment, which keeps no records, these are the 16 tools of 0.2.0')
  for (const name of tools) assert.ok(LOCAL_TOOLS[name], name)
})

test('LU3. a wallet is set up for a file of 0.2.0: the first reading asks about its payments, nothing old is lost, and the form of the file stays', async () => {
  const file = oldFile(), w = setup({file, time: plain(OLD.clock)}), before = w.raw(dump), unit = 'USDG', others = async () => (await w.ok('get_overview')).positions.filter(p => p.unit !== unit), was = await others()
  await w.ok('set_reserve', {unit, amount: '100'}); const c = (await w.ok('add_commitment', {unit, amount: '300', label: 'Hosting'})).commitment.commitment_id
  await w.ok('set_balance', {unit, amount: '1300'}); const pay = (await w.ok('record_payment', {commitment_id: c, amount: '300', in_balance: 'no', balance_number: await w.number()})).payment.payment_id
  const [old] = (await w.ok('get_overview', {unit})).positions; assert.equal(old.available, '900')
  const asked = (await w.call('read_balance', {unit})).structuredContent
  assert.deepEqual([asked.error, asked.payments.map(p => p.payment_id)], ['payments_not_placed', [pay]])
  assert.deepEqual((await w.ok('get_overview', {unit})).positions[0].available, '900', 'asking changes no figure')
  assert.equal((await w.ok('read_balance', {unit, reading_id: asked.reading_id, payments: [{payment_id: pay, in_balance: 'yes'}]})).now.available, '900')
  assert.deepEqual(await others(), was, 'the other currencies are as they were')
  const after = w.raw(dump)
  assert.deepEqual([after.version, after.id, after.schema], [before.version, before.id, before.schema])
  assert.deepEqual([after.rows.meta[0].min_reader, after.rows.meta[0].min_writer], [before.rows.meta[0].min_reader, before.rows.meta[0].min_writer])
  for (const table of ['changes', 'balances', 'reserves', 'checks', 'requests', 'accounts', 'payments', 'commitments'].filter(t => before.rows[t])) assert.deepEqual(after.rows[table].slice(0, before.rows[table].length), before.rows[table], table)
})

test('LU4. an older program took back a payment that was marked as paid from elsewhere or as matched: it is shown without the mark, and the records can be exported', async () => {
  for (const mark of ['elsewhere', 'matched/2026-12-23', `matched/2026-12-23/7/0x${'a'.repeat(64)}/0x${'b'.repeat(64)}/3/40000000000000000000/final`]) {
    const w = setup(), unit = 'USDG'; await w.ok('set_reserve', {unit, amount: '0'}); await w.read(); const p = (await w.pay('40')).payment.payment_id; await w.pay('9', {in_balance: 'elsewhere'}); await w.typed('960', {payments: [{payment_id: p, in_balance: 'yes'}]})
    // What 0.2.0 and 0.4.0 leave behind: the state changes, the mark stays. Tried with both published programs.
    w.raw(db => db.prepare(`UPDATE payments SET external_ref = ?, status = 'voided' WHERE id = ?`).run(mark, p))
    const [undone] = (await w.ok('list_payments', {unit, status: 'undone'})).payments; assert.deepEqual([undone.payment_id, undone.in_balance, undone.matched_with_transfer_of], [p, 'yes', undefined], mark)
    const {payments} = JSON.parse(readFileSync((await w.ok('export_records')).file.replace(/^~/, homedir()), 'utf8')); assert.deepEqual(payments.map(p => [p.status, p.paid_elsewhere, p.match]), [['voided', undefined, undefined], ['recorded', true, undefined]], mark)
  }
})
