// Money on hold with several programs at once: every program here is a real process, and time is the real clock of the computer.
// Needs no packages.
import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as sqlite from 'node:sqlite'

const Database = sqlite.Database ?? sqlite.DatabaseSync
const TEMP = mkdtempSync(join(tmpdir(), 'tenorlock-race-')), SOURCE = new URL('../src/local-mcp/', import.meta.url).href
const children = new Set()
after(() => { for (const c of children) c.kill('SIGKILL'); rmSync(TEMP, {recursive: true, force: true}) })
const PROGRAM = join(TEMP, 'program.mjs')
// Beside the tools it answers "hold_for", a hold whose length is given in milliseconds: the tool itself counts in minutes.
writeFileSync(PROGRAM, `import { createInterface } from 'node:readline'
import { openStore } from '${SOURCE}store.ts'
import { callTool } from '${SOURCE}tools.ts'
import { holdFunds } from '${SOURCE}workspace.ts'
import 'node:sqlite'
const at = {store: openStore({file: process.argv[2], wait_ms: 60_000})}
const holdFor = async q => { const {hold} = await at.store.writeIfThere(tx => holdFunds(tx, {unit: 'USD', commitment_id: null, budget_id: null, budget_only: false, label: null, separate: true, ...q})); return {structuredContent: {hold_id: hold?.id ?? null}} }
for await (const line of createInterface({input: process.stdin})) { const {id, name, args, after} = JSON.parse(line)
  const go = () => (name === 'hold_for' ? holdFor(args) : callTool(name, args, at, Date.now())).then(r => process.stdout.write(JSON.stringify({id, r}) + '\\n'))
  if (after) setTimeout(go, after); else go() }`)

function program(file) {
  const child = spawn(process.execPath, ['--no-warnings', '--experimental-strip-types', PROGRAM, file], {stdio: ['pipe', 'pipe', 'inherit']}), waiting = new Map()
  children.add(child)
  let rest = '', n = 0
  const gone = new Promise(done => child.on('close', () => { children.delete(child); done() }))
  child.stdout.setEncoding('utf8').on('data', d => { rest += d; for (let i; (i = rest.indexOf('\n')) >= 0; rest = rest.slice(i + 1)) { const {id, r} = JSON.parse(rest.slice(0, i)); waiting.get(id)(r); waiting.delete(id) } })
  const call = (name, args = {}, after = 0) => new Promise(done => { const id = ++n; waiting.set(id, done); child.stdin.write(JSON.stringify({id, name, args, after}) + '\n') })
  const ok = async (name, args, after) => { const r = await call(name, args, after); assert.equal(r.isError, undefined, `${name}: ${r.content?.[0].text}`); return r.structuredContent }
  return {call, ok, end: () => { child.stdin.end(); return gone }}
}
const read = (file, sql) => { const db = new Database(file, {readOnly: true}); try { return db.prepare(sql).all() } finally { db.close() } }
const sound = file => { assert.equal(read(file, 'PRAGMA integrity_check')[0].integrity_check, 'ok'); assert.deepEqual(read(file, 'PRAGMA foreign_key_check'), []) }
const wait = ms => new Promise(done => setTimeout(done, ms))
// How often each race is repeated; more for a longer run.
const ROUNDS = Number(process.env.RACE_ROUNDS ?? 1)
const usd = {unit: 'USD'}, ZEROS = '0'.repeat(18)
async function six(name, balance = '1000') {
  const file = join(TEMP, name, 'workspace.db'), all = Array.from({length: 6}, () => program(file))
  await all[0].ok('set_reserve', {...usd, amount: '0'})
  if (balance) await all[0].ok('set_balance', {...usd, amount: balance})
  await Promise.all(all.map(p => p.ok('get_overview')))
  return {file, all, end: async () => { await Promise.all(all.map(p => p.end())); sound(file) }}
}
// What is held, added up without the program.
const held = file => { const rows = read(file, `SELECT amount FROM holds WHERE state IN ('active', 'paying')`); return [rows.length, String(rows.reduce((n, r) => n + BigInt(r.amount), 0n))] }

for (const [name, balance, limit, more] of [['the account', '1000', null, {}], ['the budget', '1000000', '1000', {}], ['both', '1000', '1000', {}], ['a budget without a balance', null, '1000', {budget_only: true}]]) {
  test(`LR1. six programs ask 600 times for 7 of 1,000, against ${name}: exactly 994 are held, every time`, async () => {
    for (let round = 0; round < ROUNDS; round++) {
      const {file, all, end} = await six(`${name.replaceAll(' ', '-')}-${round}`, balance)
      const budget_id = limit && (await all[0].ok('set_budget', {...usd, amount: limit, period: round % 2 ? 'once' : 'month'})).budget_id
      const args = {...(budget_id ? {budget_id} : usd), ...more, amount: '7', separate: true}
      const answers = (await Promise.all(all.map(async p => { const list = []; for (let i = 0; i < 100; i++) list.push(await p.ok('hold_funds', args)); return list }))).flat()
      const yes = answers.filter(a => a.held)
      assert.deepEqual([answers.length, yes.length, new Set(yes.map(a => a.hold.hold_id)).size], [600, 142, 142])
      assert.deepEqual(new Set(answers.filter(a => !a.held).map(a => a.verdict)), new Set(['does_not_fit']))
      assert.deepEqual(held(file), [142, '994' + ZEROS])
      assert.deepEqual(read(file, `SELECT verdict, count(*) n, count(hold_id) h FROM checks GROUP BY verdict ORDER BY verdict`).map(r => [r.verdict, r.n, r.h]), [['does_not_fit', 458, 0], ['fits', 142, 142]])
      // Every program that got money was told the right rest: 142 different ones, none twice.
      if (balance && !limit) assert.deepEqual(yes.map(a => Number(a.now.available)).sort((a, b) => a - b), Array.from({length: 142}, (_, i) => 6 + 7 * i))
      assert.equal((await Promise.all(all.map(p => p.ok('hold_funds', {...args, amount: '6.000000000000000001'})))).filter(a => a.held).length, 0)
      assert.equal((await Promise.all(all.map(p => p.ok('hold_funds', {...args, amount: '6'})))).filter(a => a.held).length, 1)
      await end()
    }
  })
}

test('LR2. six programs start the payment of one hold at one moment, sixty times: one of them may pay, with one key and with six', async () => {
  const {file, all, end} = await six('start', '1000000')
  let winners = new Set()
  for (let round = 0; round < 60; round++) {
    const {hold_id} = (await all[round % 6].ok('hold_funds', {...usd, amount: '1', separate: true})).hold
    const answers = await Promise.all(all.map((p, i) => p.call('start_payment', {hold_id, request_key: round % 2 ? 'everybody-the-same' : `key-of-program-${i}`})))
    const yes = answers.flatMap((r, i) => r.isError ? [] : [i])
    assert.equal(yes.length, 1)
    assert.deepEqual(new Set(answers.filter(r => r.isError).map(r => r.structuredContent.error)), new Set(['already_started']))
    winners.add(yes[0])
  }
  assert.equal(read(file, `SELECT count(*) n FROM changes WHERE kind = 'start_payment'`)[0].n, 60)
  assert.ok(winners.size > 1, 'not always the same program')
  await end()
})

test('LR2b. six programs with plenty of money want to pay the same bill at one moment, forty times: one holds it, and one may pay', async () => {
  const {all, end} = await six('bill', '1000000'), holders = new Set(), payers = new Set()
  const only = (answers, code) => {
    const yes = answers.flatMap((r, i) => r.isError ? [] : [i])
    assert.deepEqual([yes.length, new Set(answers.filter(r => r.isError).map(r => r.structuredContent.error))], [1, new Set([code])])
    return yes[0]
  }
  for (let round = 0; round < 40; round++) {
    const {commitment_id} = (await all[round % 6].ok('add_commitment', {...usd, amount: '700', separate: true})).commitment, want = {commitment_id, amount: '700'}
    const first = await Promise.all(all.map(p => p.call('hold_funds', want)))
    holders.add(only(first, 'commitment_on_hold'))
    // Even if every one of them says that it means a further payment, only one is told to pay.
    const holds = await Promise.all(all.map(async (p, i) => first[i].isError ? (await p.ok('hold_funds', {...want, separate: true})).hold.hold_id : first[i].structuredContent.hold.hold_id))
    const paying = await Promise.all(all.map((p, i) => p.call('start_payment', {hold_id: holds[i], request_key: `payer-${i}-in-round-${round}`, pay_anyway: true}))), who = only(paying, 'other_payment_started')
    payers.add(who)
    // Once it is recorded, the others are told that it is paid.
    await all[who].ok('record_payment', {hold_id: holds[who], amount: '700', in_balance: 'no', balance_number: 1, separate: true})
    const late = await Promise.all(all.map((p, i) => i === who ? null : p.call('start_payment', {hold_id: holds[i], request_key: `payer-${i}-in-round-${round}`, pay_anyway: true})))
    assert.deepEqual(new Set(late.filter(r => r).map(r => r.structuredContent.error)), new Set(['commitment_paid']))
    await Promise.all(all.map((p, i) => i === who ? null : p.ok('release_hold', {hold_id: holds[i]})))
  }
  assert.ok(holders.size > 1 && payers.size > 1, 'not always the same program')
  await end()
})

test('LR3. the last money and a hold that ends meanwhile, with the real clock: freed once, given once', async () => {
  const {file, all, end} = await six('again', '10')
  for (let round = 0; round < 25; round++) {
    const {hold_id} = await all[0].ok('hold_for', {amount: '10' + ZEROS, ttl_ms: 40})
    assert.ok(hold_id)
    let given = []
    for (let i = 0; i < 100 && !given.length; i++) given = (await Promise.all(all.map(p => p.ok('hold_funds', {...usd, amount: '10', separate: true})))).filter(a => a.held)
    assert.equal(given.length, 1)
    assert.equal(read(file, `SELECT state FROM holds WHERE id = '${hold_id}'`)[0].state, 'expired')
    assert.deepEqual(held(file), [1, '10' + ZEROS])
    await Promise.all(all.map(p => p.call('release_hold', {hold_id: given[0].hold.hold_id, other_agent: true})))
  }
  await end()
})

test('LR4. a hold ends at the moment its payment is started or recorded, with the real clock: one order of events, and the money counts once', async () => {
  const {file, all, end} = await six('settle', '100000'), seen = {started: 0, expired: 0, in_time: 0, late: 0, committed: 0}
  let balance = 100000
  const kinds = id => read(file, `SELECT kind FROM changes WHERE entity = 'hold' AND entity_id = '${id}' ORDER BY seq`).map(r => r.kind).join()
  for (let round = 0; round < 90; round++) {
    const [a, b, c, d] = [0, 1, 2, 3].map(i => all[(round + i) % 6]), at = 40 + Math.floor(round / 3) * 7 % 10 * 14, way = round % 3         // the hold ends after 150 ms; the calls arrive from well before to well after that
    const {hold_id} = await a.ok('hold_for', {amount: '10' + ZEROS, ttl_ms: 150})
    const busy = [c.ok('check_with_records', {...usd, amount: '1'}, at), d.ok('get_overview', {}, at)]
    if (way === 0) {
      const r = await b.call('start_payment', {hold_id, request_key: `start-in-round-${round}`}, at)
      await Promise.all(busy); await wait(170)
      const now = (await c.ok('get_overview')).positions[0]
      if (r.isError) { assert.equal(r.structuredContent.error, 'hold_expired'); assert.deepEqual([kinds(hold_id), now.available], ['create,expire', String(balance)]); seen.expired++ }
      else { assert.deepEqual([kinds(hold_id), now.available], ['create,start_payment', String(balance - 10)]); seen.started++; await b.ok('release_hold', {hold_id, not_paid: true, other_agent: true}) }
    } else if (way === 1) {
      const pay = {hold_id, amount: '10', in_balance: 'no', balance_number: 1}
      const answers = await Promise.all([b.ok('record_payment', pay, at), c.ok('record_payment', pay, at)])
      await Promise.all(busy); await wait(170)
      balance -= 10
      assert.deepEqual([answers.filter(r => !r.repeated).length, (await d.ok('get_overview')).positions[0].available], [1, String(balance)])
      const late = answers[0].conflict === 'late'
      assert.deepEqual([answers[1].conflict, kinds(hold_id)], [answers[0].conflict, late ? 'create,expire,settle' : 'create,settle'])
      seen[late ? 'late' : 'in_time']++
    } else {
      const r = await b.call('commit_hold', {hold_id}, at)
      await Promise.all(busy); await wait(170)
      if (r.isError) assert.deepEqual([r.structuredContent.error, kinds(hold_id)], ['hold_expired', 'create,expire'])
      else { balance -= 10; seen.committed++; assert.match(kinds(hold_id), /^create,convert$/) }
      assert.equal((await d.ok('get_overview')).positions[0].available, String(balance))
    }
  }
  assert.ok(Object.values(seen).every(n => n > 0), `both orders happened: ${JSON.stringify(seen)}`)
  await end()
})

test('LR5. everything at once: whatever six programs do, no more is held than there is, and at the end the figures agree with the rows', async () => {
  const {file, all, end} = await six('mixed', '500'), {budget_id} = await all[0].ok('set_budget', {...usd, amount: '300', period: 'once'})
  let seed = 20261224
  const random = n => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return Math.floor(seed / 2 ** 32 * n) }
  let stop = false, lowest = Infinity
  const watch = (async () => { while (!stop) { const p = (await all[5].ok('get_overview')).positions[0]; lowest = Math.min(lowest, Number(p.available)); const used = p.budgets[0].used[0]; assert.equal(used.exceeded, false); await wait(5) } })()
  await Promise.all(all.slice(0, 5).map(async (p, who) => {
    for (let i = 0; i < 50; i++) {
      const r = await p.ok('hold_funds', {...(random(2) ? {budget_id} : usd), amount: String(10 + random(60)), separate: true})
      if (!r.held) continue
      const {hold_id, amount} = r.hold, next = random(5)
      if (next === 0) await p.ok('release_hold', {hold_id})
      if (next === 1) { await p.ok('start_payment', {hold_id, request_key: `program-${who}-${i}`}); await p.ok('release_hold', {hold_id, not_paid: true}) }
      if (next === 2) { const c = (await p.ok('commit_hold', {hold_id})).commitment; await p.ok('set_commitment_status', {commitment_id: c.commitment_id, revision: 1, status: 'cancelled'}) }
      if (next === 3) { const {payment} = await p.ok('record_payment', {hold_id, amount, in_balance: 'no', balance_number: 1}); if (random(3)) await p.ok('undo_payment', {payment_id: payment.payment_id}) }
      if (next === 4) { await p.ok('extend_hold', {hold_id, minutes: 90}); await p.ok('release_hold', {hold_id}) }
    }
  }))
  stop = true; await watch
  const sum = sql => read(file, sql).reduce((n, r) => n + BigInt(r.x), 0n)
  const taken = sum(`SELECT amount x FROM holds WHERE state IN ('active', 'paying')`) + sum(`SELECT amount x FROM payments WHERE status = 'recorded'`) + sum(`SELECT outstanding x FROM commitments WHERE status = 'open'`)
  const now = (await all[2].ok('get_overview')).positions[0]
  assert.equal(BigInt(now.available), 500n - taken / 10n ** 18n)
  assert.ok(lowest >= 0 && lowest < 500, `lowest seen: ${lowest}`)
  await end()
})
