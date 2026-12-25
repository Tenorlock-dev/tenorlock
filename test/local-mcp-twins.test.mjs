// The same balance typed or read gives the same figures, and both are right.
// One random history is told to two sets of records: one reads its balance from a made-up wallet, the other gets the same amount typed.
// Beside them runs a third count that knows what really happened to the money. It uses nothing of the program.
import test from 'node:test'
import assert from 'node:assert/strict'
import { homedir } from 'node:os'
import { parseHumanAmount } from '../src/core.ts'
import { setup } from './fixtures/local-mcp/chain-world.mjs'

const atoms = text => text.startsWith('-') ? -BigInt(parseHumanAmount(text.slice(1), 18)) : BigInt(parseHumanAmount(text, 18)), E18 = 10n ** 18n
const RUNS = Number(process.env.TWIN_RUNS ?? 5), STEPS = Number(process.env.TWIN_STEPS ?? 40), SEED = Number(process.env.TWIN_SEED ?? 5)

export async function history(seed, count) {
  let s = seed * 2654435761 % 4294967296
  const rnd = n => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return Math.floor(s / 4294967296 * n) }, one = list => list[rnd(list.length)]
  const time = {ms: Date.parse('2026-12-23T12:00:00Z'), up: 1e6, boot: 'one'}, t = setup({time}), log = []; let r = setup({time})
  const both = [r, t], unit = 'USDG'
  // What really happened. order: the count of all events, so that nothing depends on a clock.
  let money = 5000, order = 0, balance = null, reserve = rnd(300)
  const paid = [], bills = [], holds = []                  // paid: {amount, left: order or null when it was paid from elsewhere, ids, sure}
  for (const w of both) await w.ok('set_reserve', {unit, amount: String(reserve)})
  const contained = (p, at) => p.left === null ? 'elsewhere' : p.left < at ? 'yes' : 'no', plain = a => a === 'elsewhere' ? 'yes' : a
  const doubt = a => rnd(8) === 0 ? 'unknown' : a
  const number = w => w.number()
  const recorded = p => p.ids !== null && !p.undone
  async function newBalance(typed) {
    time.ms += 61_000 + rnd(20 * 60_000); time.up += 61_000; order++; r.set(money)
    // Before the first reading "elsewhere" is no answer: there such a payment is simply not to be subtracted.
    const linked = !typed || (await r.ok('get_overview', {unit})).positions?.[0]?.network !== undefined, at = order, answer = {}, all = paid.filter(recorded)
    // The last blocks were replaced: with the same payments in them, or one of them only comes back later.
    let back = null
    if (!typed && rnd(6) === 0) { r.rpc.state.fork = 'f' + order; const gone = all.filter(p => p.said === 'yes' && p.left !== null); if (balance?.read && gone.length && rnd(3)) { back = one(gone); money += back.amount; back.left = order + 0.5; r.set(money); count.dropped++ } }
    let correction = false
    const say = p => answer[p.ids[0]] ??= (a => linked ? a : plain(a))(doubt(contained(p, at)))
    if (typed) {
      const list = all.filter(p => p.said !== 'yes' && p.said !== 'elsewhere'); list.forEach(say)
      await r.ok('set_balance', {unit, amount: String(money), balance_number: await number(r), still_included: true, payments: list.map(p => ({payment_id: p.ids[0], in_balance: answer[p.ids[0]]})) })
    } else {
      if (rnd(9) === 0) {                                    // first a reading that fails: nothing may change
        const before = (await r.ok('get_overview', {unit})).positions[0]; r.rpc.state.http = [500, 500, 500, 500]
        const f = (await r.call('read_balance', {unit})).structuredContent; assert.equal(f.error, 'rpc_unavailable')
        for (const k of ['balance', 'available', 'committed', 'balance_number']) assert.equal(f.now[k], before[k]); time.ms += 61_000; time.up += 61_000
      }
      let q = {unit}
      if (rnd(4) === 0) { await r.ok('read_balance', {unit: 'ETH'}); count.eth++ }      // the other coin first, from the same reading
      for (let turn = 0; ; turn++) {
        assert.ok(turn < 4, 'too many questions')
        const x = (await r.call('read_balance', q)).structuredContent
        if (!x.error) { count.readings++; if (all.length === paid.filter(p => p.left !== null || recorded(p)).length && !holds.some(h => h.paying)) assert.equal(x.unexplained_fall, undefined, log.join('\n')); break }
        count.questions++; q.reading_id = x.reading_id
        // The user can only give an answer that the question names.
        if (x.error === 'payments_not_placed' && x.payments.some(p => all.find(m => m.ids[0] === p.payment_id).left === null)) { assert.match(x.problems[0].message, /"elsewhere"/); if (balance === null) count.cards_first++ }
        if (rnd(3) === 0) { time.ms += 30_000; time.up += 30_000 }
        if (x.error === 'payments_not_placed') q.payments = x.payments.map(p => { const mine = all.find(m => m.ids[0] === p.payment_id); return {payment_id: p.payment_id, in_balance: say(mine)} })
        else if (x.error === 'confirm_included') {
          if (x.payments.some(p => contained(all.find(m => m.ids[0] === p.payment_id), at) === 'no')) { correction = q.correction = true; q.payments = all.map(p => ({payment_id: p.ids[0], in_balance: say(p)})) } else q.still_included = true
        }
        else assert.fail(x.error + ' ' + x.summary)
      }
    }
    // The other one is told the same amount, and the same answers for everything it does not know to be in the balance.
    const ask = correction ? all : all.filter(p => p.said !== 'yes' && p.said !== 'elsewhere')
    for (const p of ask) say(p)
    if (back) assert.ok(correction, 'a payment that vanished with its block is asked about')
    await t.ok('set_balance', {unit, amount: String(money), balance_number: await number(t), ...(correction ? {correction} : {still_included: true}), payments: ask.map(p => ({payment_id: p.ids[1], in_balance: plain(answer[p.ids[0]])}))})
    for (const p of ask) p.said = answer[p.ids[0]]
    for (const h of holds) if (h.paying) h.doubtful = true
    balance = {amount: money, at, read: !typed}
    if (back) money -= back.amount
  }
  const tell = async (p, more = [{}, {}]) => {
    let said = balance === null ? undefined : doubt(contained(p, balance.at))
    // Of a payment started after a reading the program knows it itself.
    const known = p.hold && balance?.read && p.hold.started > balance.at
    if (known && p.left !== null) { assert.equal(contained(p, balance.at), 'no', 'what the program decides is true'); said = 'no' }
    if (known && said === 'unknown') said = 'no'             // refused otherwise, and the refusal says to send "no"
    // While nothing belongs to a wallet, "elsewhere" is no answer: there it is simply not to be subtracted.
    const linked = (await r.ok('get_overview', {unit})).positions?.[0]?.network !== undefined
    p.ids = []
    for (const [i, w] of both.entries()) {
      const in_balance = i === 0 && linked ? said : said && plain(said), silent = i === 0 && known && p.left !== null && rnd(2)
      const x = await w.ok('record_payment', {unit, amount: String(p.amount), separate: true, balance_number: await number(w), ...(silent || said === undefined ? {} : {in_balance}), ...more[i]})
      p.ids.push(x.payment.payment_id)
    }
    p.said = said === undefined ? 'no' : linked ? said : plain(said)
    if (said === undefined && p.left === null) p.later = true
  }
  const settle = (b, n) => { b.owed = Math.max(0, b.owed - n) }
  for (let i = 0; i < STEPS; i++) {
    if (rnd(25) === 0 && balance && !holds.length) {         // the records go on in another folder, after a file was opened there
      const {file} = await r.ok('export_records'); r = both[0] = setup({time, node: r.rpc}); await r.ok('import_records', {path: file.replace(/^~/, homedir())}); count.files++; log.push('opened as a file')
    }
    const k = rnd(20), open = bills.filter(b => b.owed > 0 && !holds.some(h => h.bill === b)), late = paid.filter(p => p.ids === null)
    time.ms += rnd(5 * 60_000); time.up += 1000; order++
    if (k < 3) { const b = {owed: 1 + rnd(400), ids: []}; for (const w of both) b.ids.push((await w.ok('add_commitment', {unit, amount: String(b.owed), separate: true})).commitment.commitment_id); bills.push(b); log.push(`bill ${b.owed}`) }
    else if (k < 7 && open.length) {                         // a bill is paid, from the wallet or by card, and told now or later
      const b = one(open), p = {amount: 1 + rnd(b.owed), left: rnd(4) ? order : null, ids: null, bill: b}
      if (p.left !== null) money -= p.amount
      paid.push(p); log.push(`pay ${p.amount} ${p.left === null ? 'by card' : ''}`)
      if (rnd(3)) { await tell(p, b.ids.map(commitment_id => ({commitment_id}))); settle(b, p.amount) }
    } else if (k < 9 && late.length) { const p = one(late); log.push(`tell ${p.amount}`); if (p.bill && p.bill.owed > 0 && !holds.some(h => h.bill === p.bill)) { const b = p.bill; await tell(p, b.ids.map(commitment_id => ({commitment_id}))); settle(b, p.amount) } else { delete p.bill; await tell(p) } }
    else if (k < 11) {
      const b = open.length && rnd(2) ? one(open) : null, h = {amount: b ? b.owed : 1 + rnd(100), bill: b, ids: []}, answers = []
      for (const [j, w] of both.entries()) answers.push((await w.ok('hold_funds', {unit, amount: String(h.amount), minutes: 1440, ...(b ? {commitment_id: b.ids[j]} : {}), separate: true})))
      assert.equal(answers[0].held, answers[1].held)
      if (answers[0].held) { h.ids = answers.map(a => a.hold.hold_id); holds.push(h) }
      log.push(`hold ${h.amount} ${answers[0].held}`)
    } else if (k < 13 && holds.some(h => !h.paying)) {
      const h = one(holds.filter(h => !h.paying)), a = []
      for (const [j, w] of both.entries()) a.push(await w.call('start_payment', {hold_id: h.ids[j], request_key: `key-${seed}-${i}-aaaa`, pay_anyway: true, not_paid: true}))
      assert.deepEqual(a.map(x => x.isError), [a[0].isError, a[0].isError])
      if (!a[0].isError) { h.paying = true; h.started = order }
      log.push(`start ${h.amount}`)
    } else if (k < 15 && holds.some(h => h.paying)) {
      const h = one(holds.filter(h => h.paying))
      if (!h.payment) { h.payment = {amount: h.amount, left: rnd(6) ? order : null, ids: null, hold: h}; if (h.payment.left !== null) money -= h.amount; h.waiting = rnd(2) }
      if (h.waiting) { h.waiting = 0; log.push('paid, not told yet'); continue }
      holds.splice(holds.indexOf(h), 1); paid.push(h.payment); await tell(h.payment, h.ids.map(hold_id => ({hold_id}))); if (h.bill) settle(h.bill, h.amount)
      log.push(`paid the hold ${h.amount}`)
    } else if (k === 15 && holds.length) { const h = one(holds); if (h.payment) continue; holds.splice(holds.indexOf(h), 1); for (const [j, w] of both.entries()) await w.ok('release_hold', {hold_id: h.ids[j], not_paid: true, other_agent: true}); log.push('release') }
    else if (k === 16 && paid.some(p => recorded(p) && !p.bill && !p.hold)) {        // an entry that was a mistake is undone and told again
      const p = one(paid.filter(p => recorded(p) && !p.bill && !p.hold)); for (const [j, w] of both.entries()) await w.ok('undo_payment', {payment_id: p.ids[j]}); log.push('undo and tell'); await tell(p)
    } else if (k >= 17) { const typed = rnd(6) === 0; await newBalance(typed); log.push(`${typed ? 'typed' : 'read'} ${money}`) }
    else continue
    const [x, y] = await Promise.all(both.map(async w => (await w.ok('get_overview', {unit})).positions[0])), why = `seed ${seed}, step ${i}\n${log.join('\n')}`
    for (const f of ['balance', 'reserve', 'committed', 'held', 'paid_not_in_balance', 'available', 'available_at_most', 'missing', 'commitment_count']) assert.deepEqual(x[f], y[f], `${f}: read and typed differ, ${why}`)
    assert.equal((x.started_payments_in_doubt ?? []).length, (y.started_payments_in_doubt ?? []).length, why); count.compared++
    if (balance === null) continue
    // What is really there: the wallet as it is now, plus what left it without being told, minus the reserve, open bills and holds beyond them.
    const untold = [...paid.filter(p => p.ids === null), ...holds.map(h => h.payment).filter(x => x)].filter(p => p.left !== null && p.left > balance.at).reduce((a, p) => a + p.amount, 0)
    const held = holds.reduce((a, h) => a + (h.bill ? Math.max(0, h.amount - h.bill.owed) : h.amount), 0)
    const truth = BigInt(money + untold + 0 - reserve - bills.reduce((a, b) => a + b.owed, 0) - held) * E18
    // Card payments told while nobody asked about them stay subtracted until the next balance.
    const low = atoms(x.available), high = atoms(x.available_at_most ?? x.available), waiting = paid.some(p => recorded(p) && p.said === 'no' && p.left === null)
    if (waiting) { assert.ok(low <= truth, `never too much, ${why}`); continue }
    if (x.available_at_most === undefined) { assert.equal(low, truth, `available is what is really there, ${why}`); count.exact++ }
    else { assert.ok(low <= truth && truth <= high, `between both, ${why}: ${low} ${truth} ${high}`); count.between++ }
  }
}
test('LT1. random histories: a read and a typed balance give the same figures at every step, and they are what is really there', async () => {
  const count = {compared: 0, exact: 0, between: 0, readings: 0, questions: 0, dropped: 0, eth: 0, files: 0, cards_first: 0}
  for (let n = 0; n < RUNS; n++) await history(SEED * 1000 + n, count)
  if (process.env.TWIN_RUNS) console.log(JSON.stringify(count))
  for (const [k, least] of Object.entries({compared: 20, exact: 6, between: 2, readings: 4, questions: 2})) assert.ok(count[k] >= least * RUNS, `${k}: ${count[k]}`)
})
