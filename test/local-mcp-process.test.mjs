// The saved workspace with several programs at once: races, sudden ends, and an older program beside a newer one.
// Every program here is a real process. Needs no packages.
import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as sqlite from 'node:sqlite'

const Database = sqlite.Database ?? sqlite.DatabaseSync
const TEMP = mkdtempSync(join(tmpdir(), 'tenorlock-many-')), SOURCE = new URL('../src/local-mcp/', import.meta.url).href
const children = new Set()
after(() => { for (const c of children) c.kill('SIGKILL'); rmSync(TEMP, {recursive: true, force: true}) })
const PROGRAM = join(TEMP, 'program.mjs')
writeFileSync(PROGRAM, `import { createInterface } from 'node:readline'
import { STEPS, openStore } from '${SOURCE}store.ts'
import { callTool } from '${SOURCE}tools.ts'
import 'node:sqlite'
const format = Number(process.argv[3]), at = {store: openStore({file: process.argv[2], wait_ms: 30_000, format,
  steps: format === 2 ? STEPS : format > 2 ? [...STEPS, {to: 3, min_reader: 3, min_writer: 3, apply: db => db.exec('ALTER TABLE accounts ADD COLUMN extra TEXT')}] : []})}
for await (const line of createInterface({input: process.stdin})) { const {id, name, args} = JSON.parse(line)
  callTool(name, args, at, Date.now()).then(r => process.stdout.write(JSON.stringify({id, r}) + '\\n')) }`)

function program(file, format = 1) {
  const child = spawn(process.execPath, ['--no-warnings', '--experimental-strip-types', PROGRAM, file, String(format)], {stdio: ['pipe', 'pipe', 'inherit']}), waiting = new Map()
  children.add(child)
  let rest = '', n = 0
  const gone = new Promise(done => child.on('close', () => { children.delete(child); for (const end of waiting.values()) end(null); done() }))
  child.stdin.on('error', () => {})
  child.stdout.setEncoding('utf8').on('data', d => { rest += d; for (let i; (i = rest.indexOf('\n')) >= 0; rest = rest.slice(i + 1)) { const {id, r} = JSON.parse(rest.slice(0, i)); waiting.get(id)(r); waiting.delete(id) } })
  // Null: the program ended before it answered.
  const call = (name, args = {}) => new Promise(done => { const id = ++n; waiting.set(id, done); child.stdin.write(JSON.stringify({id, name, args}) + '\n') })
  const ok = async (name, args) => { const r = await call(name, args); assert.equal(r?.isError, undefined, `${name}: ${r?.content[0].text}`); return r.structuredContent }
  return {call, ok, kill: () => { child.kill('SIGKILL'); return gone }, end: () => { child.stdin.end(); return gone }}
}
const read = (file, sql) => { const db = new Database(file); try { return db.prepare(sql).all() } finally { db.close() } }
const sound = file => { assert.equal(read(file, 'PRAGMA integrity_check')[0].integrity_check, 'ok'); assert.deepEqual(read(file, 'PRAGMA foreign_key_check'), []) }
const place = name => join(TEMP, name, 'workspace.db')

test('LP1. six programs start together on nothing: one workspace, and every one of 120 commitments is there once', async () => {
  const file = place('start'), six = Array.from({length: 6}, () => program(file))
  await Promise.all(six.map(async p => { for (let i = 0; i < 20; i++) await p.ok('add_commitment', {unit: 'USD', amount: '1', separate: true}) }))
  const at = (await six[0].ok('get_overview')).positions
  assert.deepEqual(at.map(x => [x.unit, x.committed, x.commitment_count]), [['USD', '120', 120]])
  assert.deepEqual([read(file, 'SELECT count(*) n FROM meta')[0].n, read(file, 'SELECT count(*) n FROM accounts')[0].n, read(file, `SELECT count(*) n FROM changes WHERE entity = 'commitment'`)[0].n], [1, 1, 120])
  sound(file)
  await Promise.all(six.map(p => p.end()))
  assert.deepEqual(readdirSync(join(file, '..')), ['workspace.db'])
})

test('LP1b. programs that are ready and begin at the same instant: one makes the file, and one changes its format', async () => {
  for (let round = 0; round < 6; round++) {
    const file = place(`instant-${round}`), four = Array.from({length: 4}, () => program(file)), newer = Array.from({length: 4}, () => program(file, 3))
    await Promise.all([...four, ...newer].map(p => p.ok('get_overview')))         // running, and nothing is there yet
    await Promise.all(four.map(p => p.ok('add_commitment', {unit: 'USD', amount: '1'})))
    const seen = await Promise.all(newer.map(p => p.ok('get_overview')))
    assert.deepEqual(seen.map(s => s.positions.map(x => x.committed)), Array(4).fill(['4']))
    assert.equal(readdirSync(join(file, '..')).filter(f => f.endsWith('.bak')).length, 1)
    sound(file)
    await Promise.all([...four, ...newer].map(p => p.end()))
  }
})

test('LP2. six programs at one moment: the same key saves once, one new balance wins, one change of a revision wins', async () => {
  const file = place('race'), six = Array.from({length: 6}, () => program(file))
  await six[0].ok('set_reserve', {unit: 'USD', amount: '0'})
  await six[0].ok('set_balance', {unit: 'USD', amount: '1000'})
  for (let round = 1; round <= 10; round++) {
    const added = await Promise.all(six.map(p => p.call('add_commitment', {unit: 'USD', amount: '10', separate: true, request_key: `same-key-${round}`})))
    // One saves. The others are shown what it saved and asked whether they mean the same.
    const [mine, ...more] = added.filter(r => !r.isError), others = added.filter(r => r.isError).map(r => r.structuredContent), {commitment_id} = mine.structuredContent.commitment
    assert.deepEqual([more.length, others.length, new Set(others.map(r => r.error)), new Set(others.map(r => r.commitments[0].commitment_id))], [0, 5, new Set(['request_key_reused']), new Set([commitment_id])])
    const changed = await Promise.all(six.map((p, i) => p.call('update_commitment', {commitment_id, revision: 1, amount: String(20 + i)})))
    assert.deepEqual([changed.filter(r => !r.isError).length, new Set(changed.filter(r => r.isError).map(r => r.structuredContent.error))], [1, new Set(['stale_revision'])])
    const set = await Promise.all(six.map((p, i) => p.call('set_balance', {unit: 'USD', amount: String(1000 + i), balance_number: round})))
    assert.deepEqual([set.filter(r => !r.isError).length, new Set(set.filter(r => r.isError).map(r => r.structuredContent.error))], [1, new Set(['stale_balance'])])
  }
  // Payments from all sides on one commitment: every one counts, and nothing is subtracted twice.
  const big = (await six[0].ok('add_commitment', {unit: 'USD', amount: '100', separate: true})).commitment, before = (await six[0].ok('get_overview')).positions[0]
  await Promise.all(six.map(p => p.ok('record_payment', {commitment_id: big.commitment_id, amount: '10', in_balance: 'no', balance_number: 11, separate: true})))
  const now = (await six[5].ok('get_overview')).positions[0]
  assert.deepEqual([now.available, now.paid_not_in_balance], [before.available, '60'])
  assert.equal(read(file, `SELECT outstanding FROM commitments WHERE id = '${big.commitment_id}'`)[0].outstanding, '40' + '0'.repeat(18))
  sound(file)
  await Promise.all(six.map(p => p.end()))
})

test('LP3. forty sudden ends in the middle of work, each followed by the same request: saved exactly once', async () => {
  const file = place('killed')
  let seed = 20261223, unanswered = 0
  const seen = {'saved before': 0, 'saved now': 0}
  const random = n => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return Math.floor(seed / 2 ** 32 * n) }
  let p = program(file)
  await p.ok('set_reserve', {unit: 'USD', amount: '0'})
  await p.ok('set_balance', {unit: 'USD', amount: '1000000'})
  const total = (await p.ok('add_commitment', {unit: 'USD', amount: '1000'})).commitment.commitment_id
  for (let i = 0; i < 40; i++) {
    const args = {commitment_id: total, amount: '1', in_balance: 'no', balance_number: 1, request_key: `payment-number-${i}`, separate: true}
    await p.ok('get_overview')                                   // it runs and has the file open
    const answer = p.call('record_payment', args)
    await new Promise(done => setTimeout(done, i % 2 ? random(12) : 10 + random(60)))
    await p.kill()
    if (await answer === null) unanswered++
    p = program(file)
    // A new program asks if the ended one had saved it, and saves it if not.
    const again = await p.call('record_payment', args), {error, payments, payment} = again.structuredContent
    if (again.isError) assert.deepEqual([error, payments[0].amount], ['request_key_reused', '1']); else assert.equal(payment.amount, '1')
    seen[again.isError ? 'saved before' : 'saved now']++
    const now = (await p.ok('get_overview')).positions[0]
    assert.deepEqual([now.committed, now.paid_not_in_balance, now.available], [String(1000 - i - 1), String(i + 1), '999000'], `after end ${i + 1}`)
  }
  assert.ok(unanswered > 0 && seen['saved before'] > 0, `at least one program ended before it could answer, and one had saved: ${JSON.stringify(seen)}`)
  assert.equal(read(file, 'SELECT count(*) n FROM payments')[0].n, 40)
  assert.equal(read(file, `SELECT count(*) n FROM changes WHERE entity = 'payment'`)[0].n, 40)
  sound(file)
  await p.end()
})

test('LP3b. sudden ends while a large records file is opened: afterwards all of it is there or nothing, and it can be opened then', async () => {
  const id = (kind, n) => kind + '_' + String(n).padStart(32, '0'), at = '2026-12-01T10:00:00Z', all = 3000
  const path = join(TEMP, 'large.json')
  writeFileSync(path, JSON.stringify({format: 'tenorlock-records', version: 1, scale: 18, workspace_id: id('wsp', 1), revision: 5, saved_at: at, payments: [],
    accounts: [{id: id('acc', 1), unit: 'USD', label: null, is_default: true, status: 'open', revision: 1, created_at: at, balance: null, reserve: null}],
    commitments: Array.from({length: all}, (_, i) => ({id: id('obl', i + 1), account_id: id('acc', 1), category: 'debt', status: 'open', outstanding: '1000000000000000000', due_at: null, label: null, revision: 1, created_at: at}))}))
  const seen = {nothing: 0, all: 0}
  let took = 0
  for (let i = 0; i < 12; i++) {
    const file = place(`large-${i}`)
    let p = program(file)
    await p.ok('get_overview')
    const start = performance.now(), answer = p.call('import_records', {path})
    if (i === 0) { await answer; took = performance.now() - start } else await new Promise(done => setTimeout(done, took * i / 12))
    await p.kill()
    p = program(file)
    const r = await p.ok('get_overview'), there = r.positions?.[0]?.commitment_count ?? 0
    assert.ok(there === 0 || there === all, `${there} of ${all}`)
    seen[there ? 'all' : 'nothing']++
    if (!there) assert.equal((await p.ok('import_records', {path})).positions[0].committed, String(all))
    sound(file)
    await p.end()
  }
  assert.ok(seen.nothing > 2, JSON.stringify(seen))
})

test('LP3c. sudden ends while the very first entry is saved: the next program can always go on', async () => {
  let unanswered = 0
  for (let i = 0; i < 20; i++) {
    const file = place(`first-${i}`), args = {unit: 'USD', amount: '1', request_key: 'the-first-one'}
    let p = program(file)
    await p.call('records_info')
    const answer = p.call('add_commitment', args)
    await new Promise(done => setTimeout(done, i))
    await p.kill()
    if (await answer === null) unanswered++
    p = program(file)
    const again = await p.call('add_commitment', args)
    if (again.isError) assert.equal(again.structuredContent.error, 'request_key_reused')
    assert.equal((await p.ok('list_commitments')).total, 1)
    sound(file)
    await p.end()
  }
  assert.ok(unanswered > 0)
})

test('LP3d. a program that is ended while it writes a records file leaves no file that looks complete', async () => {
  const file = place('limit'), p = program(file)
  for (let i = 0; i < 60; i++) await p.ok('add_commitment', {unit: 'USD', amount: '1', separate: true})
  await p.end()
  // The system ends or refuses it as soon as it writes more than 8 KB into a file. Reading is not limited.
  const r = spawnSync('bash', ['-c', 'ulimit -f 8; exec "$@"', '_', process.execPath, '--no-warnings', '--experimental-strip-types', PROGRAM, file, '1'], {input: JSON.stringify({id: 1, name: 'export_records', args: {}}) + '\n', encoding: 'utf8'})
  assert.doesNotMatch(r.stdout, /Written/)
  const folder = join(file, '..', 'exports')
  assert.ok(existsSync(folder), r.stderr)
  assert.deepEqual(readdirSync(folder).filter(f => f.endsWith('.json')), [])
})

test('LP4. an older program keeps running while a newer one changes the format: it refuses and changes nothing', async () => {
  const file = place('formats'), old = program(file)
  await old.ok('add_commitment', {unit: 'USD', amount: '5'})
  const two = [program(file, 3), program(file, 3)]
  const seen = await Promise.all(two.map(p => p.ok('get_overview')))            // both want to change it, one does
  assert.deepEqual(seen.map(s => s.positions[0].committed), ['5', '5'])
  assert.equal(readdirSync(join(file, '..')).filter(f => f.endsWith('.bak')).length, 1)
  for (const [name, args] of [['add_commitment', {unit: 'USD', amount: '7'}], ['get_overview', {}], ['check_with_records', {unit: 'USD', amount: '7'}]]) {
    const r = await old.call(name, args)
    assert.deepEqual([r.isError, r.structuredContent.error], [true, 'newer_format'], name)
    assert.match(r.content[0].text, /Restart the AI app/)
  }
  await two[0].ok('add_commitment', {unit: 'USD', amount: '7'})
  assert.equal((await two[1].ok('get_overview')).positions[0].committed, '12')
  sound(file)
  await Promise.all([old, ...two].map(p => p.end()))
})

test('LP9. several programs and one repeat: saved once, each entry paid once, and the form of the file changed once', async () => {
  const RENT = {unit: 'USD', amount: '1000', due: '2030-01-04', every_months: 1, label: 'Rent', older_versions_known: true}
  for (let round = 0; round < 4; round++) {
    const file = place(`repeats-${round}`), four = Array.from({length: 4}, () => program(file, 2))
    await four[0].ok('set_reserve', {unit: 'USD', amount: '0'}); await four[0].ok('set_balance', {unit: 'USD', amount: '50000'})
    await Promise.all(four.map(p => p.ok('get_overview')))                          // all have the file open in its old form
    const made = await Promise.all(four.map(p => p.call('set_repeat', RENT)))
    assert.equal(made.filter(r => !r.isError).length, 1, made.map(r => r.content[0].text.slice(0, 90)).join('\n'))
    assert.deepEqual([read(file, 'SELECT count(*) n FROM repeats')[0].n, read(file, 'PRAGMA user_version')[0].user_version], [1, 2])
    // One program changes the form and makes a backup before. If another one then saves the repeat first, it makes its own, in the new form.
    // So there are one or two, never two of the same form, and each is complete and from before the repeat.
    const baks = readdirSync(join(file, '..')).filter(f => f.endsWith('.bak')).sort(), forms = baks.map(f => Number(/\.format-(\d)\./.exec(f)[1]))
    assert.ok(['1', '1,2'].includes(forms.join()), forms.join())
    for (const [i, f] of baks.entries()) { const copy = join(file, '..', f); sound(copy); assert.deepEqual([read(copy, 'PRAGMA user_version')[0].user_version, read(copy, 'SELECT count(*) n FROM balances')[0].n, read(copy, 'SELECT count(*) n FROM reserves')[0].n, forms[i] === 2 ? read(copy, 'SELECT count(*) n FROM repeats')[0].n : 0], [forms[i], 1, 1, 0]) }
    // The entry is not stored yet. Four pay it at the same moment.
    const id = made.find(r => !r.isError).structuredContent.next_due[0].commitment_id
    const paid = await Promise.all(four.map(p => p.call('record_payment', {commitment_id: id, amount: '1000', in_balance: 'no', balance_number: 1})))
    assert.deepEqual([paid.filter(r => !r.isError).length, read(file, 'SELECT count(*) n FROM payments')[0].n, read(file, 'SELECT status FROM commitments').map(c => c.status)], [1, 1, ['settled']])
    // One changes the amount from February on while the others pay February: whatever comes first, nothing is lost or paid twice.
    const next = made.find(r => !r.isError).structuredContent, feb = next.next_due[1].commitment_id
    await Promise.all([four[0].call('set_repeat', {repeat_id: next.repeat.repeat_id, revision: 1, from_month: '2030-02', amount: '1100'}), ...four.slice(1).map(p => p.call('record_payment', {commitment_id: feb, amount: '1000', in_balance: 'no', balance_number: 1}))])
    assert.equal(read(file, `SELECT count(*) n FROM payments WHERE commitment_id = '${feb}'`)[0].n, 1)
    sound(file); await Promise.all(four.map(p => p.end()))
  }
})

test('LP10. a program of the older format beside a newer one: shut out while a repeat runs, and let in again after its end', async () => {
  const file = place('older-beside'), old = program(file, 1), fresh = program(file, 2)
  await old.ok('add_commitment', {unit: 'USD', amount: '5'}); await fresh.ok('get_overview')
  const r = await fresh.ok('set_repeat', {unit: 'USD', amount: '10', due: '2030-01-04', every_months: 1, label: 'Rent', older_versions_known: true})
  for (const [name, args] of [['get_overview', {}], ['add_commitment', {unit: 'USD', amount: '7'}]]) assert.equal((await old.call(name, args)).structuredContent.error, 'newer_format', name)
  assert.equal(read(file, 'SELECT count(*) n FROM commitments')[0].n, 1)
  const e = r.repeat.next; await fresh.ok('set_commitment_status', {commitment_id: e.commitment_id, revision: e.revision, status: 'cancelled', applies_to: 'from_this_one_on'})
  assert.equal((await old.ok('get_overview')).positions[0].committed, '5')
  await old.ok('add_commitment', {unit: 'USD', amount: '7'}); assert.equal((await fresh.ok('get_overview')).positions[0].committed, '12')
  sound(file); await Promise.all([old.end(), fresh.end()])
})
