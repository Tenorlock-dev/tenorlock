// What-if questions to the saved records. Figures are made up. A what-if must show what really doing the change would show, and must leave the file alone.
import test from 'node:test'
import assert from 'node:assert/strict'
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { FILE } from '../src/local-mcp/store.ts'
import { INSTRUCTIONS, LOCAL_TOOLS, WHAT_IF_NOTICE } from '../src/local-mcp/tools.ts'
import { DAY, MIN, START, TEMP, started, world } from './fixtures/local-mcp/world.mjs'

const usd = {unit: 'USD'}
const ask = async (w, q) => { const r = await w.ok('try_scenario', q); assert.equal(r.what_if, true); return r }
const dump = w => w.raw(db => Object.fromEntries(db.prepare(`SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name`).all().map(({name}) => [name, db.prepare(`SELECT * FROM "${name}"`).all()])))
const figures = ({as_of, balance_number, balance_saved_at, balance_date, balance_is_old, budgets, ...rest}) => rest

test('LW1. every change gives the exact figures, and the saved ones beside them', async () => {
  const w = await started('1000', '100'), rent = (await w.add('500', {due: '2027-01-10', label: 'Rent'})).commitment_id
  await w.add('100')
  for (const [q, verdict, left, shortfall, more] of [
    [{...usd, payment: '300'}, 'fits', '0', null, {}], [{...usd, payment: '300.000000000000000001'}, 'does_not_fit', '-0.000000000000000001', '0.000000000000000001', {}],
    [{...usd, change: 'balance_falls', percent: 20}, 'fits', '100', null, {balance: '800'}], [{...usd, change: 'balance_falls', percent: 20, payment: '200'}, 'does_not_fit', '-100', '100', {balance: '800'}],
    [{...usd, change: 'balance_falls', amount: '300'}, 'fits', '0', null, {balance: '700'}], [{...usd, change: 'balance_falls', percent: 100}, 'does_not_fit', '-700', '700', {balance: '0'}],
    [{...usd, change: 'balance_rises', amount: '50.5'}, 'fits', '350.5', null, {balance: '1050.5'}], [{...usd, change: 'set_reserve', amount: '0'}, 'fits', '400', null, {reserve: '0'}],
    [{...usd, change: 'add_commitment', amount: '400', due: '2026-12-30'}, 'does_not_fit', '-100', '100', {committed: '1000', commitment_count: 3}],
    [{change: 'pay_commitment', commitment_id: rent}, 'fits', '300', null, {committed: '100', commitment_count: 1, paid_not_in_balance: '500'}],
    [{change: 'pay_commitment', commitment_id: rent, amount: '200'}, 'fits', '300', null, {committed: '400', paid_not_in_balance: '200'}],
    [{change: 'cancel_commitment', commitment_id: rent, payment: '801'}, 'does_not_fit', '-1', '1', {committed: '100', available: '800'}],
    [{change: 'move_due_date', commitment_id: rent, due: '2027-03-01'}, 'fits', '300', null, {committed: '600'}]]) {
    const r = await ask(w, q), why = JSON.stringify(q)
    assert.deepEqual([r.verdict, r.fits, r.left, r.shortfall], [verdict, verdict === 'fits', left, shortfall], why)
    for (const [k, v] of Object.entries(more)) assert.equal(r.hypothetical[k], v, `${why} ${k}`)
    assert.deepEqual([r.now.balance, r.now.reserve, r.now.committed, r.now.available], ['1000', '100', '600', '300'], why)
  }
  assert.equal((await ask(w, {change: 'move_due_date', commitment_id: rent, due: '2027-03-01'})).hypothetical.schedule.due_after_day_30, '500')
  // A share that does not come out even: the fall is rounded up, never down.
  const tiny = await started('0.000000000000000001')
  assert.deepEqual(await ask(tiny, {...usd, change: 'balance_falls', percent: 33}).then(r => [r.hypothetical.balance, r.left]), ['0', '0'])
  await tiny.balance('0.000000000000000010'); assert.equal((await ask(tiny, {...usd, change: 'balance_falls', percent: 33})).left, '0.000000000000000006')
  // The words of a fall and of a rise, and a label in quotation marks.
  assert.match((await ask(w, {...usd, change: 'balance_falls', percent: 20})).summary, / If the balance fell by 20 percent, everything/); assert.match((await ask(w, {...usd, change: 'balance_falls', amount: '7'})).summary, / If the balance fell by 7 USD, everything/)
  assert.match((await ask(w, {...usd, change: 'balance_rises', amount: '7'})).summary, / If the balance rose by 7 USD, everything/); assert.match((await ask(w, {change: 'cancel_commitment', commitment_id: rent})).summary, / If the commitment "Rent" of 500 USD were cancelled, everything/)
})

test('LW2. a what-if shows what really doing it shows: 150 random changes, each done in a copy of the file', async () => {
  let seed = 7
  const next = n => { seed = (seed * 1103515245 + 12345) % 2147483648; return Math.floor(seed / 2147483648 * n) }, some = n => String(1 + next(n))
  for (let round = 0; round < 15; round++) {
    const w = await started(some(1500), some(200)), ids = []
    for (let i = 0; i < 3; i++) ids.push((await w.add(some(400), next(2) ? {due: `2027-0${1 + next(4)}-10`} : {})))
    if (next(2)) await w.pay(some(90), {in_balance: ['no', 'unknown'][next(2)]})
    if (next(2)) await w.call('hold_funds', {...usd, amount: some(60)})
    for (let i = 0; i < 10; i++) {
      const c = ids[next(3)], amount = some(300), id = {commitment_id: c.commitment_id}, seen = {balance_number: await w.number()}
      const file = join(TEMP, `copy-${round}-${i}`, FILE)
      mkdirSync(dirname(file), {recursive: true, mode: 0o700}); w.raw(db => db.exec('PRAGMA wal_checkpoint(TRUNCATE)')); copyFileSync(w.file, file)
      const real = world({file}), open = (await real.ok('list_payments', {})).payments.filter(p => p.in_balance !== 'yes').map(p => ({payment_id: p.payment_id, in_balance: p.in_balance}))
      const balance = Number((await w.ok('get_overview', usd)).positions[0].balance)
      const [q, name, args] = [
        [{...usd, change: 'add_commitment', amount, due: '2027-02-01'}, 'add_commitment', {...usd, amount, due: '2027-02-01', separate: true}],
        [{...id, change: 'pay_commitment'}, 'record_payment', {...id, ...seen, amount: c.amount, in_balance: 'no', separate: true}],
        [{...id, change: 'pay_commitment', amount: '1'}, 'record_payment', {...id, ...seen, amount: '1', in_balance: 'no', separate: true}],
        [{...id, change: 'cancel_commitment'}, 'set_commitment_status', {...id, revision: 1, status: 'cancelled'}],
        [{...id, change: 'move_due_date', due: '2027-05-05'}, 'update_commitment', {...id, revision: 1, due: '2027-05-05'}],
        [{...usd, change: 'set_reserve', amount}, 'set_reserve', {...usd, amount}],
        [{...usd, change: 'balance_rises', amount}, 'set_balance', {...usd, ...seen, amount: String(balance + Number(amount)), payments: open}]][next(7)]
      const payment = next(2) ? some(900) : undefined, r = await ask(w, {...q, payment})
      await real.ok(name, args)
      const {schedule, ...position} = (await real.ok('get_overview', usd)).positions[0], {schedule: due, ...tried} = r.hypothetical
      assert.deepEqual([figures(tried), due], [figures(position), schedule], JSON.stringify(q))
      if (payment) { const check = await real.ok('check_with_records', {...usd, amount: payment}); assert.deepEqual([r.verdict, r.left], [check.verdict, check.after ?? check.left_after ?? r.left], JSON.stringify({q, payment})) }
      real.close()
    }
    w.close()
  }
})

test('LW3. nothing in the file changes, whatever is asked, and no file is made for a question', async () => {
  const w = await started('1000'), rent = (await w.add('500', {label: 'Rent'})).commitment_id, usual = {commitment_id: rent}
  const budget_id = (await w.ok('set_budget', {...usd, amount: '300', period: 'month', label: 'Food'})).budget_id
  await w.pay('40', {in_balance: 'unknown'}); await w.add('30', {budget_id})
  const hold = await w.ok('hold_funds', {...usd, amount: '100', minutes: 60}); await w.ok('hold_funds', {...usd, amount: '50', budget_id})
  await w.ok('start_payment', {hold_id: hold.hold.hold_id, request_key: 'start-one-payment'}); await w.ok('check_with_records', {...usd, amount: '5'})
  const bytes = () => { w.raw(db => db.exec('PRAGMA wal_checkpoint(TRUNCATE)')); return readFileSync(w.file).toString('base64') }, files = () => readdirSync(dirname(w.file)).filter(f => !/-(wal|shm)$/.test(f)).sort()
  const rows = dump(w), before = bytes(), names = files()
  for (const q of [{payment: '10'}, {change: 'add_commitment', amount: '5'}, {change: 'balance_falls', percent: 50}, {change: 'balance_falls', amount: '1'}, {change: 'balance_rises', amount: '1', payment: '2'}, {change: 'set_reserve', amount: '9'}]) await ask(w, {...usd, ...q})
  for (const q of [{change: 'pay_commitment'}, {change: 'pay_commitment', amount: '3'}, {change: 'cancel_commitment', payment: '1'}, {change: 'move_due_date', due: '2027-01-01'}]) await ask(w, {...usual, ...q})
  await w.no('try_scenario', {...usd, change: 'balance_falls', amount: '99999'}, 'amount below_zero'); await w.no('try_scenario', {...usual, change: 'pay_commitment', amount: '501'}, 'amount more_than_open')
  assert.deepEqual(dump(w), rows); assert.equal(bytes(), before, 'byte for byte'); assert.deepEqual(files(), names)
  assert.equal((await w.ok('list_checks')).checks.length, 3, 'a what-if is no check')
  // Two things are stored as with every reading call, and nothing of the question: that the time of a hold is over, and
  // after a restart of the computer, once, the time that a hold has left.
  await w.ok('hold_funds', {...usd, amount: '7', minutes: 600}); w.later(61 * MIN); w.time.boot = 'two'; w.time.up = 5000
  const other = world({file: join(TEMP, 'only-read', FILE)})
  mkdirSync(dirname(other.file), {recursive: true, mode: 0o700}); copyFileSync(w.file, other.file)
  const read = world({file: other.file, time: {...w.time}}); await read.ok('list_holds'); await ask(w, {...usd, payment: '10'})
  const plain = d => JSON.stringify(d).replaceAll(/run_[0-9a-f]{32}/g, 'run')
  const first = plain(dump(w)); assert.equal(first, plain(dump(read))); assert.notEqual(first, plain(rows))
  await ask(w, {...usd, payment: '10'}); assert.equal(plain(dump(w)), first, 'once')
  const empty = world(), r = await ask(empty, {...usd, payment: '10'})
  assert.deepEqual([r.verdict, r.left, r.hypothetical, r.now, r.missing], ['unknown', null, null, null, ['balance', 'reserve']])
  await empty.no('try_scenario', {...usual, change: 'cancel_commitment'}, 'commitment_id not_found')
  assert.equal(existsSync(empty.file), false)
})

test('LW4. what is missing is named and never becomes zero', async () => {
  const w = world(), id = (await w.add('50')).commitment_id
  for (const q of [{...usd, payment: '1'}, {...usd, change: 'balance_falls', percent: 10}, {...usd, change: 'balance_rises', amount: '100'}, {commitment_id: id, change: 'pay_commitment'}, {...usd, change: 'set_reserve', amount: '0', payment: '5'}]) {
    const r = await ask(w, q)
    assert.deepEqual([r.verdict, r.fits, r.left, r.shortfall], ['unknown', null, null, null], JSON.stringify(q))
    assert.ok(r.missing.includes('balance'), JSON.stringify(q)); assert.match(r.summary, /The result is unknown: no balance/)
  }
  // An assumed reserve is a fair question once the balance is known. The saved state stays unknown.
  await w.balance('100')
  assert.deepEqual((await ask(w, {...usd, payment: '10'})).missing, ['reserve'])
  assert.deepEqual(await ask(w, {...usd, change: 'balance_falls', amount: '1'}).then(r => [r.verdict, r.left, r.hypothetical.balance, r.hypothetical.available]), ['unknown', null, '99', null])
  const r = await ask(w, {...usd, change: 'set_reserve', amount: '0', payment: '10'})
  assert.deepEqual([r.verdict, r.left, r.now.available, r.now.missing], ['fits', '40', null, ['reserve']])
  assert.match(r.summary, /Saved now: Available in USD is unknown: no reserve saved/)
})

test('LW5. an old balance, payments in doubt, holds and any currency are taken as they are', async () => {
  const w = await started('100', '0', {}); await w.pay('30', {in_balance: 'unknown'})
  assert.deepEqual(await ask(w, {...usd, payment: '80'}).then(r => [r.verdict, r.fits, r.left]), ['unclear', null, '-10'])
  const doubt = await ask(w, {...usd, change: 'balance_falls', amount: '80'})
  assert.deepEqual([doubt.verdict, doubt.fits], ['unclear', null]); assert.match(doubt.summary, /not clear whether everything saved would be covered\. It depends on.* It would be up to 20 USD if the balance already contains/)
  assert.deepEqual(await ask(w, {...usd, change: 'balance_falls', amount: '100', payment: '1'}).then(r => [r.verdict, r.shortfall]), ['does_not_fit', '31'])
  w.later(30 * DAY)
  assert.match((await ask(w, {...usd, payment: '1'})).summary, /more than 7 days old/)
  await w.ok('set_balance', {unit: 'TOKEN9', amount: '0.5'}); await w.ok('set_reserve', {unit: 'TOKEN9', amount: '0.1'})
  assert.equal((await ask(w, {unit: 'token9', change: 'balance_falls', percent: 33})).left, '0.235')
  const h = await started('1000'), rent = (await h.add('500')).commitment_id
  await h.ok('hold_funds', {commitment_id: rent, amount: '400'})
  assert.equal((await ask(h, {...usd, payment: '500'})).left, '0', 'the hold is a part of the commitment')
  assert.equal((await ask(h, {commitment_id: rent, change: 'pay_commitment', amount: '100'})).left, '500')
  const paid = await h.no('try_scenario', {commitment_id: rent, change: 'pay_commitment'}, 'commitment_id commitment_held'), cancelled = await h.no('try_scenario', {commitment_id: rent, change: 'cancel_commitment'}, 'commitment_id commitment_held')
  assert.match(JSON.stringify(paid), /the available amount stays as it is/); assert.match(JSON.stringify(cancelled), /a what-if is no reason to release a hold/)
  await h.no('set_commitment_status', {commitment_id: rent, revision: 1, status: 'cancelled'}, 'commitment_id commitment_held')
})

test('LW6. a question that is not whole, or has a field without a meaning, is refused by name', async () => {
  const w = await started('1000'), id = (await w.add('500')).commitment_id
  for (const [q, ...codes] of [[{}, 'change nothing_to_try'], [usd, 'change nothing_to_try'], [{payment: '1'}, 'unit missing'], [{...usd, payment: '1', amount: '1'}, 'amount needs_change'], [{commitment_id: id, payment: '1'}, 'commitment_id needs_change'], [{...usd, payment: '1', due: '2027-01-01', percent: 5}, 'percent needs_change', 'due needs_change'], [{...usd, payment: '0'}, 'payment zero_amount'],
    [{...usd, change: 'balance_falls'}, 'amount amount_or_percent'], [{...usd, change: 'balance_falls', amount: '1', percent: 1}, 'amount amount_or_percent'], [{...usd, change: 'balance_falls', percent: 101}, 'percent invalid_percent'], [{...usd, change: 'balance_falls', percent: 1.5}, 'percent invalid_percent'],
    [{...usd, change: 'balance_rises', percent: 5}, 'amount missing', 'percent not_for_change'], [{...usd, change: 'add_commitment', amount: '0'}, 'amount zero_amount'], [{...usd, change: 'set_reserve', amount: '1', due: '2027-01-01'}, 'due not_for_change'],
    [{...usd, change: 'pay_commitment'}, 'commitment_id missing'], [{change: 'move_due_date', commitment_id: id}, 'due missing'], [{unit: 'EUR', change: 'cancel_commitment', commitment_id: id}, 'unit mixed_units'],
    [{...usd, change: 'balance_rises', amount: '999999999999999999'}, 'amount amount_out_of_range'], [{...usd, change: ['balance_falls', 'set_reserve'], amount: '1'}, 'change invalid_choice'], [{...usd, changes: [], payment: '1'}, 'input unknown_field']]) await w.no('try_scenario', q, ...codes)
  const text = async q => (await w.call('try_scenario', q)).content[0].text, check = 'Whether paying a saved commitment fits is answered by check_with_records with commitment_id.'
  assert.equal(await text({commitment_id: id, payment: '1'}), 'Not done. commitment_id: This field belongs to a change. Leave it out, or name the change. ' + check)
  assert.equal(await text({...usd, payment: '1', due: '2027-01-01'}), 'Not done. due: This field belongs to a change. Leave it out, or name the change.')
  assert.match(await text({...usd, change: 'cancel_commitment'}), /commitment_id: This is missing\. Find the commitment with list_commitments, and ask the user which one is meant\./); assert.match(await text({commitment_id: id, change: 'move_due_date'}), /due: This is missing\. Ask the user for it/)
  await w.ok('check_with_records', {commitment_id: id, amount: '1'})      // the way that is named works
  await w.ok('set_commitment_status', {commitment_id: id, revision: 1, status: 'cancelled'})
  for (const q of [{change: 'pay_commitment'}, {change: 'cancel_commitment'}, {change: 'move_due_date', due: '2027-01-01'}]) assert.equal((await w.call('try_scenario', {...q, commitment_id: id})).isError, true, q.change)
})

test('LW7. every answer says first and last that it is a what-if, and nothing points to views that are not here', async () => {
  const w = await started('1000'), id = (await w.add('500')).commitment_id, tool = LOCAL_TOOLS.try_scenario
  for (const q of [{...usd, payment: '1'}, {...usd, payment: '5000'}, {unit: 'EUR', payment: '1'}, {...usd, change: 'balance_falls', percent: 9}, {change: 'cancel_commitment', commitment_id: id}]) {
    const r = await ask(w, q)
    assert.match(r.summary, /^What-if, not the saved state\. /); assert.ok(r.summary.endsWith(WHAT_IF_NOTICE)); assert.equal(r.notice, WHAT_IF_NOTICE)
    assert.doesNotMatch(r.summary, /Budgets/)
  }
  await w.ok('set_budget', {...usd, amount: '1', period: 'once'})
  const r = await ask(w, {...usd, payment: '5'})
  assert.match(r.summary, / Budgets are not part of a what-if\.$/, 'said when there is one'); assert.equal(r.now.budgets, undefined)
  assert.deepEqual(tool.annotations, LOCAL_TOOLS.get_overview.annotations)
  const words = [tool.title, tool.description, WHAT_IF_NOTICE, INSTRUCTIONS, ...Object.values(tool.fields).map(f => f.schema.description)].join('\n')
  assert.doesNotMatch(words, /income is late/); assert.match(INSTRUCTIONS, /what if the balance falls by 20 percent.*Income that is only expected is not in the saved figures\./)
  assert.doesNotMatch(words, /holder|token holder|compar|side by side|largest|break.?even|premium|several (what|scen)/i); assert.match(INSTRUCTIONS, /try_scenario/)
})
test('LW8. a what-if about a commitment with money on hold names the hold, who made it, and that its payment was started', async () => {
  const w = await started('1000', '0', {agent: 'Planner'}), commitment_id = (await w.add('500', {label: 'Rent'})).commitment_id, buyer = world({file: w.file, time: w.time, agent: 'Buyer'})
  const move = {commitment_id, change: 'move_due_date', due: '2027-03-01'}, whole = {commitment_id, change: 'pay_commitment'}, off = {commitment_id, change: 'cancel_commitment'}
  assert.equal((await ask(w, move)).holds_for_this_commitment, undefined)
  const {hold_id} = (await buyer.ok('hold_funds', {commitment_id, amount: '400'})).hold, started_text = / A payment for it was already started and may have been made\. Ask the user\./
  const line = state => new RegExp(`hold ${hold_id} of 400 USD, ${state}.*made by "Buyer"`)
  for (const q of [whole, off]) { const r = await w.no('try_scenario', q, 'commitment_id commitment_held'), text = (await w.call('try_scenario', q)).content[0].text; assert.match(text, line('active')); assert.doesNotMatch(text, started_text); assert.deepEqual(r.holds.map(h => [h.hold_id, h.agent]), [[hold_id, 'Buyer']]) }
  for (const q of [move, {...whole, amount: '100'}]) { const r = await ask(w, q); assert.match(r.summary, new RegExp(' Money is on hold for this commitment: ' + line('active').source + '\\. Saved now')); assert.doesNotMatch(r.summary, started_text); assert.deepEqual(r.holds_for_this_commitment.map(h => h.hold_id), [hold_id]) }
  await buyer.ok('start_payment', {hold_id, request_key: 'buyer-pays-rent'})
  for (const q of [whole, off]) { const text = (await w.call('try_scenario', q)).content[0].text; assert.match(text, line('paying \\(its payment was started\\)')); assert.match(text, started_text) }
  assert.match((await ask(w, move)).summary, started_text)
  // A question that names no commitment is not about this hold.
  assert.doesNotMatch((await ask(w, {...usd, payment: '1'})).summary, /on hold for this commitment/)
})
