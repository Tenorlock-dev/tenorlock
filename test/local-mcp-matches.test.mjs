// Random histories of one wallet with matched payments, matches taken back, blocks that are replaced with and without a reading after it,
// ETH and USDG read in turn, and records that go on in another folder after a file was opened there. The figure is compared with
// what the made-up wallet really holds. Some answers of the endpoint are late, and give a wrong number or not of the same block.
// TWIN_RUNS, TWIN_STEPS and TWIN_SEED make it longer.
import test from 'node:test'
import assert from 'node:assert/strict'
import { homedir } from 'node:os'
import { blockHash, quantity } from './chain-fixtures.mjs'
import { setup } from './fixtures/local-mcp/chain-world.mjs'

const RUNS = Number(process.env.TWIN_RUNS ?? 6), STEPS = Number(process.env.TWIN_STEPS ?? 45), SEED = Number(process.env.TWIN_SEED ?? 3), unit = 'USDG', E18 = 10n ** 18n
const atoms = text => { const [a, b = ''] = text.replace('-', '').split('.'), n = BigInt(a + b.padEnd(18, '0')); return text.startsWith('-') ? -n : n }

async function history(seed, count) {
  let s = seed * 7919 + 11; const rnd = n => (s = s * 48271 % 2147483647) % n, one = list => list[rnd(list.length)]
  let w = setup(); const {rpc, time} = w, forks = [{from: 0, name: 'a'}], log = [], paid = []; let money = 100_000, reading = null, opened = false, fault = null
  const lag = [4000, 4000, 20][rnd(3)]                         // how far the final blocks are behind: what is final is never replaced
  const forkOf = n => forks.findLast(f => n >= f.from).name, hash = n => blockHash(BigInt(n), forkOf(Number(n))), old = rpc.state.perCall
  rpc.state.perCall = c => {
    if (c.method !== 'eth_getBlockByNumber') return old(c)
    const top = Number(rpc.state.head)
    if (fault) {                                             // a block with a number, and perhaps a time, that is not its own
      const real = top - fault.behind, says = real + fault.plus, asked = {latest: says, safe: real - 40, finalized: fault.final ? says : real - lag}[c.params[0]] ?? Number(c.params[0]), n = asked === says ? real : asked
      return {result: asked > says ? null : {number: quantity(asked), hash: hash(n), timestamp: quantity(rpc.state.headTime - (top - n) + (asked === says ? fault.ahead ?? 0 : 0))}}
    }
    const n = {latest: top, safe: Math.max(top - 40, top - lag), finalized: top - lag}[c.params[0]] ?? Number(c.params[0])
    return {result: n > top ? null : {number: quantity(n), hash: hash(n), timestamp: quantity(rpc.state.headTime - (top - n))}}
  }
  w.set(money); await w.ok('set_reserve', {unit, amount: '0'})
  const recorded = () => paid.filter(p => p.id), contained = p => p.card ? 'elsewhere' : reading.has.has(p.move) ? 'yes' : 'no'
  const said = p => { const a = contained(p); return rnd(7) === 0 ? 'unknown' : a }
  // Often just before a payment that is matched or in the last balance, with a number after it: that is where a figure could go wrong.
  const lateBlock = () => {
    // Or the newest block, but with a number and a time that are both too high: the balance is right, and only what comes after it is at risk.
    if (rnd(3) === 0) { const plus = 30 + rnd(770); count.both++; return {behind: 0, plus, ahead: Math.min(800, Math.max(1, plus + [0, 0, 60, -60][rnd(4)])), final: rnd(4) === 0} }
    const marks = paid.filter(p => p.id && p.move && (p.matched || reading.has.has(p.move))).map(p => w.head() - Number(p.move.n)).filter(n => n >= 0 && n < 850), behind = marks.length && rnd(3) ? Math.min(...marks) + 1 + rnd(30) : 1 + rnd(rnd(2) ? 30 : 800)
    return {behind, plus: [0, 5, behind + 5, 1000, -30][rnd(5)], final: rnd(4) === 0}
  }
  const read = async (tries = 0) => {
    const late = reading && !tries && rnd(4) === 0; w.wait(61_000 + (late ? 0 : rnd(9 * 60_000))); let q = {unit}; const earlier = reading, wrong = late ? lateBlock() : null, block = w.head() - (wrong?.behind ?? 0), there = m => m && Number(m.n) <= block
    const again = () => { fault = null; w.set(money); reading = earlier; count.refused++; assert.ok(tries < 12, 'refused for too long\n' + log.join('\n')); w.wait(4 * 60_000); return read(tries + 1) }
    fault = wrong; if (wrong) { count.wrong++; w.set(money + [...new Set(paid.map(p => p.move))].filter(m => m && !there(m)).reduce((a, m) => a + paid.filter(p => p.move === m).reduce((b, p) => b + p.amount, 0), 0)); log.push(`   ${wrong.behind} s behind, number ${wrong.plus}, time ${wrong.ahead ?? 0}`) }
    // What the wallet really held then. Where a transfer lies may change afterwards; what was read does not.
    reading = {block, has: new Set(paid.map(p => p.move).filter(there))}
    if (rnd(3) === 0) { const e = await w.call('read_balance', {unit: 'ETH'}); if (e.structuredContent.error === 'node_behind') return again(); assert.equal(e.isError, undefined, e.content[0].text); count.eth++ }
    for (let turn = 0; ; turn++) {
      assert.ok(turn < 5, 'too many questions')
      const x = (await w.call('read_balance', q)).structuredContent; if (x.error === 'node_behind') return again()
      if (!x.error) { for (const id of x.matches_removed ?? []) { paid.find(p => p.id === id).matched = false; count.removed++ } count.readings++; break }
      const of = p => paid.find(m => m.id === p.payment_id); q.reading_id = x.reading_id
      if (x.payments?.some(p => of(p).card) && x.error === 'payments_not_placed') assert.match(x.problems[0].message, /"elsewhere"/)
      for (const p of x.payments ?? []) assert.ok(!of(p).matched || of(p).replaced, `a matched payment is not asked about while its block stands\n${log.join('\n')}`)
      if (x.error === 'payments_not_placed') q.payments = [...(q.payments ?? []), ...x.payments.filter(p => !q.payments?.some(y => y.payment_id === p.payment_id)).map(p => ({payment_id: p.payment_id, in_balance: said(of(p))}))]
      else if (x.error === 'confirm_included') {
        if (x.payments.some(p => contained(of(p)) === 'no')) { q.correction = true; q.payments = recorded().filter(p => !p.matched || p.replaced).map(p => ({payment_id: p.id, in_balance: said(p)})) } else q.still_included = true
      } else assert.fail(x.error + ' ' + JSON.stringify(x.payments) + '\n' + log.join('\n'))
    }
    for (const p of paid) p.replaced = false
    opened = false; fault = null; w.set(money)
  }
  // Some payments were told before anything was read, also by card.
  for (let n = rnd(4); n > 0; n--) { const card = rnd(2) === 0, amount = 1 + rnd(60), move = card ? null : w.move(amount); if (move) { money -= amount; w.set(money); Object.defineProperty(move, 'hash', {get: () => hash(move.n)}) }
    paid.push({amount, card, move, id: (await w.ok('record_payment', {unit, amount: String(amount), separate: true})).payment.payment_id}) }
  await read()
  for (let i = 0; i < STEPS; i++) {
    if (rnd(22) === 0) {                                     // the records go on in another folder: whole, or only this currency
      const alone = rnd(2) === 0, {file} = await w.ok('export_records', alone ? {unit} : {}); w = setup({time, node: rpc}); w.set(money); await w.ok('import_records', {path: file.replace(/^~/, homedir()), one_currency_only: true})
      for (const p of paid) { p.day = p.matched || p.day; p.matched = false } opened = true; count.files++; log.push(`${i} opened as a file${alone ? ', this currency alone' : ''}`)
    }
    const k = rnd(20), late = paid.filter(p => !p.id); w.wait(1000 * (1 + rnd(200)))
    if (k < 6) {                                             // one transfer for one, two or three payments, or a payment by card
      const card = rnd(5) === 0, parts = Array.from({length: card ? 1 : 1 + (rnd(4) === 0 ? 1 + rnd(2) : 0)}, () => 1 + rnd(60)), sum = parts.reduce((a, b) => a + b, 0)
      const move = card ? null : w.move(sum); if (move) { money -= sum; w.set(money); Object.defineProperty(move, 'hash', {get: () => hash(move.n)}) }
      for (const amount of parts) paid.push({amount, card, move}); log.push(`${i} pay ${parts} ${card ? 'by card' : 'block ' + move.n}`)
    } else if (k < 11 && late.length) {
      const p = one(late), a = said(p); p.id = (await w.pay(String(p.amount), {in_balance: a, ...(rnd(2) ? {date: new Date(time.ms).toISOString().slice(0, 10)} : {})})).payment.payment_id; log.push(`${i} tell ${p.amount} ${a}`)
    } else if (k < 14) { await read(); log.push(`${i} read at ${reading.block}`) }
    else if (k < 17) {
      if (opened) { assert.equal((await w.call('compare_payments', {unit, from: '2026-12-23'})).structuredContent.error, 'read_first'); await read() }
      w.wait(61_000); const day = new Date(time.ms).toISOString().slice(0, 10), r = await w.compare(day > '2026-12-23' ? '2026-12-23' : day), named = [...r.suggested.map(x => x.transfer), ...r.several_ways.flatMap(x => x.transfers), ...r.not_recorded]
      count.compared++; assert.equal(r.read.complete, true)
      for (const p of r.confirmed_but_gone) if (rnd(2)) { const m = paid.find(x => x.id === p.payment_id); assert.ok(m.replaced, 'only what was replaced is called gone'); await w.ok('confirm_match', {payment_ids: [m.id], take_back: true}); m.matched = m.replaced = false; count.back++ }
      // The user knows which payment was which transfer. Here the block, the time and the whole amount tell them apart.
      for (const t of named) {
        const mine = recorded().filter(p => p.move && !p.matched && Date.parse(t.time) / 1000 === rpc.state.headTime - (Number(rpc.state.head) - Number(p.move.n)) && atoms(t.amount) === BigInt(p.move.amount) * 10n ** 12n)
        if (!mine.length || new Set(mine.map(p => p.move)).size > 1 || rnd(4) === 0) continue
        const x = await w.ok('confirm_match', {payment_ids: mine.map(p => p.id), transfer_id: t.transfer_id}); for (const p of mine) { p.matched = true; p.replaced = p.day = false } count.matched += mine.length; count.unsure += x.in_balance_not_known?.length ?? 0; assert.equal(x.repeated, false)
      }
      log.push(`${i} compare`)
    } else if (k === 17 && paid.some(p => p.id && (p.matched || p.day))) { const p = one(paid.filter(p => p.id && (p.matched || p.day))); await w.ok('confirm_match', {payment_ids: [p.id], take_back: true}); p.matched = p.day = false; count.back++; log.push(`${i} take back ${p.amount}`) }
    else if (k === 18 && recorded().length) { const p = one(recorded()); await w.ok('undo_payment', {payment_id: p.id}); delete p.id; p.matched = p.day = false; log.push(`${i} undo ${p.amount}`) }
    else if (k === 19 && lag > 2000) {                                     // the last blocks are replaced; what was in them comes back in the same or a later one
      const from = w.head() - rnd(rnd(2) ? 300 : 2000); forks.push({from, name: 'f' + i}); for (const m of new Set(paid.map(p => p.move).filter(m => m && Number(m.n) >= from))) { m.n = BigInt(Math.min(w.head(), Number(m.n) + rnd(3) * rnd(100))); for (const p of paid) if (p.move === m) p.replaced = true }
      count.replaced++; if (rnd(2)) await read(); else count.unread++; log.push(`${i} blocks replaced from ${from}, last read at ${reading.block}`)
    } else continue
    // What is there: the wallet now, plus what left it after the reading without being told, or was told as something else.
    const x = (await w.ok('get_overview', {unit})).positions[0], untold = paid.filter(p => !p.id && p.move && !reading.has.has(p.move)).reduce((a, p) => a + p.amount, 0)
    const truth = BigInt(money + untold) * E18, low = atoms(x.available), high = atoms(x.available_at_most ?? x.available), why = `seed ${seed}, step ${i}: ${low / E18} ${truth / E18} ${high / E18}\n${log.join('\n')}`
    if (x.available_at_most === undefined) { assert.equal(low, truth, why); count.exact++ } else { assert.ok(low <= truth && truth <= high, why); count.between++ }
  }
}
test('LM50. random histories: matched payments are counted once, whatever is read, taken back, undone or replaced', async () => {
  const count = {readings: 0, compared: 0, matched: 0, removed: 0, back: 0, replaced: 0, unread: 0, unsure: 0, eth: 0, files: 0, wrong: 0, both: 0, refused: 0, exact: 0, between: 0}
  for (let n = 0; n < RUNS; n++) await history(SEED * 1000 + n, count)
  if (process.env.TWIN_RUNS) console.log(JSON.stringify(count))
  for (const [k, least] of Object.entries({readings: 4, compared: 2, matched: 2, exact: 10, eth: 1, files: 0.3, unread: 0.3, wrong: 0.5, both: 0.1, refused: 0.3})) assert.ok(count[k] >= least * RUNS, `${k}: ${count[k]}`)
})
