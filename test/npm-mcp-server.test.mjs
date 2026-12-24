// The built file of @tenorlock-dev/mcp as a running program: protocol, streams, answers, and no network.
import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { MCP_CLIENT, MCP_ROUTE, without } from './packages.mjs'
import { TOOL, TOOL_NAME, checkPayment } from '../src/public-mcp/check-payment.ts'
import { LOCAL_TOOLS, inputSchema } from '../src/local-mcp/tools.ts'
import { assess, formatUnits, parseHumanAmount } from '../src/core.ts'

const skip = without(['vite', ...MCP_ROUTE, MCP_CLIENT])
const TEMP = mkdtempSync(join(tmpdir(), 'tenorlock-npm-run-'))
after(() => rmSync(TEMP, {recursive: true, force: true}))
let file
const built = async () => file ??= (await (await import('../packages/mcp/build.mjs')).buildPackage(TEMP)).file

const ARGS = {unit: 'USD', balance: '9000', reserve: '1000', payment: '1200', commitments: [{amount: '3200', due: '2026-12-28'}, {amount: '4300'}]}
const message = (id, method, params) => ({jsonrpc: '2.0', id, method, params})
const HELLO = message('hello', 'initialize', {protocolVersion: '2025-11-25', capabilities: {}, clientInfo: {name: 'test', version: '0'}})
const call = (id, args) => message(id, 'tools/call', {name: TOOL_NAME, arguments: args})
const VERSION = JSON.parse(readFileSync(new URL('../packages/mcp/package.json', import.meta.url), 'utf8')).version
const line = m => (typeof m === 'string' ? m : JSON.stringify(m)) + '\n'

// Starts the program, sends the messages, at most eight ahead of the answers when `paced`, closes its input once every expected answer is there, and waits for its end.
async function session(messages, {expect = messages.length, node = [], wait = 0, paced = false, env = {}} = {}) {
  const child = spawn(process.execPath, [...node, await built()], {env: {PATH: process.env.PATH, TENORLOCK_DATA_DIR: join(TEMP, 'untouched'), ...env}})
  let out = '', err = '', ended = false, sent = 0, got = 0
  const send = () => { while (sent < messages.length && (!paced || sent < got + 8)) child.stdin.write(line(messages[sent++])) }
  const end = () => { if (!ended) { ended = true; setTimeout(() => child.stdin.end(), wait) } }
  child.stdin.on('error', () => {})
  child.stderr.setEncoding('utf8').on('data', d => { err += d })
  child.stdout.setEncoding('utf8').on('data', d => { out += d; got += d.split('\n').length - 1; send(); if (got >= expect) end() })
  if (!expect) end()
  const late = setTimeout(() => child.kill('SIGKILL'), 50_000)
  send()
  const [code, signal] = await new Promise(done => child.on('close', (...how) => done(how)))
  clearTimeout(late)
  const lines = out.split('\n').filter(Boolean)
  return {code, signal, out, err, answers: new Map(lines.map(l => JSON.parse(l)).map(m => { assert.equal(m.jsonrpc, '2.0'); return [m.id, m] }))}
}

test('NPS1. start, tool list and calls with the official client, in both protocol generations', {skip}, async () => {
  const { Client } = await import('@modelcontextprotocol/client')
  const { StdioClientTransport } = await import('@modelcontextprotocol/client/stdio')
  for (const [options, version] of [[{}, '2025-11-25'], [{versionNegotiation: {mode: 'auto'}}, '2026-07-28']]) {
    const client = new Client({name: 'test', version: '0'}, options)
    await client.connect(new StdioClientTransport({command: process.execPath, args: [await built()], stderr: 'ignore'}))
    try {
      assert.equal(client.getNegotiatedProtocolVersion(), version)
      assert.deepEqual([client.getServerVersion().name, client.getServerVersion().version], ['tenorlock', VERSION])
      assert.match(client.getInstructions(), /Ask the user for any missing figure/)
      const {tools} = await client.listTools()
      assert.deepEqual(tools.map(t => t.name), ['check_payment', ...Object.keys(LOCAL_TOOLS)])
      for (const t of tools.slice(1)) assert.deepEqual([t.description, t.inputSchema], [LOCAL_TOOLS[t.name].description, JSON.parse(JSON.stringify(inputSchema(LOCAL_TOOLS[t.name])))], t.name)
      assert.deepEqual([tools[0].description, tools[0].inputSchema, tools[0].annotations], [TOOL.description, JSON.parse(JSON.stringify(TOOL.inputSchema)), TOOL.annotations])
      const good = await client.callTool({name: TOOL_NAME, arguments: ARGS})
      assert.deepEqual([good.isError, good.structuredContent.fits, good.structuredContent.shortfall], [undefined, false, '700'])
      assert.ok(Math.abs(Date.parse(good.structuredContent.as_of) - Date.now()) < 60_000, 'the clock of this computer')
      assert.deepEqual(good.structuredContent, checkPayment(ARGS, Date.parse(good.structuredContent.as_of)).structuredContent)
      // A missing figure is a question for the user, never zero.
      for (const field of Object.keys(ARGS)) {
        const {[field]: _, ...rest} = ARGS
        const bad = await client.callTool({name: TOOL_NAME, arguments: rest})
        assert.deepEqual([bad.isError, bad.structuredContent.problems.map(p => [p.field, p.code])], [true, [[field, 'missing']]])
      }
      for (const [change, code] of [[{payment: '1,200'}, 'ambiguous_separator'], [{balance: 9000}, 'not_text'], [{reserve: '-1'}, 'signed_amount'], [{commitments: [{amount: '0'}]}, 'zero_amount'], [{commitments: [{amount: '1', due: '2026-02-30'}]}, 'invalid_date'], [{iban: 'x'}, 'unknown_field']]) {
        const bad = await client.callTool({name: TOOL_NAME, arguments: {...ARGS, ...change}})
        assert.deepEqual([bad.isError, bad.structuredContent.problems[0].code], [true, code])
      }
    } finally { await client.close() }
  }
})

test('NPS2. 1,200 generated cases: the same answers as the tool itself, and the figures of the engine itself', {skip}, async () => {
  let seed = 20261223
  const random = n => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return Math.floor(seed / 2 ** 32 * n) }
  const digits = n => Array.from({length: n}, () => random(10)).join('')
  const amount = () => { const places = [0, 0, 2, 6, 18][random(5)]; return String(random(10 ** (1 + random(7)))) + (places ? '.' + digits(places) : '') }
  const due = () => new Date(Date.now() + (random(90) - 25) * 86_400_000).toISOString().slice(0, 10)
  const wrong = [a => { delete a[Object.keys(a)[random(5)]] }, a => { a.balance = '1,000' }, a => { a.payment = random(1000) }, a => { a.reserve = '-' + amount() }, a => { a.unit = '$' },
    a => { a.commitments = {} }, a => { a.commitments = Array(101).fill({amount: '1'}) }, a => { a.commitments = [{amount: amount(), due: '2026-13-01'}] }, a => { a.commitments = [{due: due()}] }, a => { a.name = 'x' }]
  const cases = Array.from({length: 1200}, (_, i) => {
    const args = {unit: ['USD', 'EUR', 'USDC'][random(3)], balance: amount(), reserve: amount(), payment: amount(),
      commitments: Array.from({length: random(20) ? random(8) : 100}, () => ({amount: '1' + amount(), ...(random(6) ? {due: due()} : {})}))}
    if (i % 5 === 0) wrong[random(wrong.length)](args)
    return JSON.parse(JSON.stringify(args))
  })
  const {answers, code, err} = await session([HELLO, ...cases.map((args, i) => call(i, args))], {paced: true})
  assert.deepEqual([code, err, answers.size], [0, '', cases.length + 1])
  let good = 0
  for (const [i, args] of cases.entries()) {
    const local = answers.get(i).result
    const now = local.isError ? Date.now() : Date.parse(local.structuredContent.as_of)
    assert.deepEqual(local, JSON.parse(JSON.stringify(checkPayment(args, now))), `case ${i}`)
    if (local.isError) continue
    good++
    const units = text => parseHumanAmount(text, 18, 'amount'), human = value => formatUnits(value, 18)
    const r = assess(units(args.balance), units(args.reserve), args.commitments.map(c => units(c.amount)), units(args.payment)), d = local.structuredContent
    assert.deepEqual([d.fits, d.committed, d.available, d.after_payment, d.shortfall], [r.fits, human(r.committed), human(r.available), human(r.after), human(r.shortfall)], `case ${i}`)
  }
  assert.deepEqual([good, cases.length - good], [960, 240])
})

test('NPS3. only protocol messages on standard output; diagnostics are fixed texts; broken and huge input does no harm', {skip}, async () => {
  const FIGURE = '7703177', args = {...ARGS, balance: FIGURE}
  const NOTE = 'tenorlock-mcp: A message was unreadable or too large and got no answer.\n'
  const quiet = await session([HELLO, call(1, args)])
  assert.deepEqual([quiet.code, quiet.signal, quiet.err], [0, null, ''])
  // The SDK skips a line that is no JSON without a word, and reports JSON that is no message.
  const broken = [FIGURE, '[]', '{}', `{"jsonrpc":"2.0","id":5,"method":${FIGURE}}`]
  const r = await session([HELLO, `{"balance":${FIGURE}`, ...broken, call(1, args)], {expect: 2})
  assert.deepEqual([r.code, r.err, r.answers.get(1).result.structuredContent.balance], [0, NOTE.repeat(broken.length), FIGURE])
  // Refusals and protocol errors: no figure in them, and nothing in the diagnostics.
  const refused = await session([HELLO, call(1, {...args, balance: FIGURE + ' USD'}), call(2, {...args, balance: FIGURE.repeat(150_000)}), call(3, {...args, commitments: Array(200_000).fill({amount: FIGURE})}),
    message(4, 'tools/call', {name: 'other', arguments: args}), message(5, 'other/method', args), call(6, ARGS)])
  assert.deepEqual([1, 2, 3].map(id => refused.answers.get(id).result.structuredContent.problems[0].code), ['invalid_amount', 'invalid_amount', 'too_many'])
  assert.deepEqual([4, 5].map(id => refused.answers.get(id).error.code), [-32602, -32601])
  assert.equal(refused.answers.get(6).result.structuredContent.shortfall, '700')
  assert.deepEqual([refused.code, refused.err, refused.out.includes(FIGURE)], [0, '', false])
  // A line above 10 MB: the program says so and ends in order.
  const huge = await session([HELLO, FIGURE.repeat(1_600_000)], {expect: 9})
  assert.deepEqual([huge.code, huge.signal, huge.err, huge.answers.size], [0, null, NOTE, 1])
})

test('NPS4. it ends by itself when the app closes the connection, also in the middle of a message', {skip}, async () => {
  for (const messages of [[], [HELLO], [HELLO, '{"jsonrpc":"2.0","id":2,"meth']]) {
    const start = Date.now(), r = await session(messages, {expect: Math.min(messages.length, 1)})
    assert.deepEqual([r.code, r.signal, r.err.includes('jsonrpc')], [0, null, false])
    assert.ok(Date.now() - start < 10_000)
  }
})

// Writes a word to standard error for every attempt to reach a network or to start a program.
const RECORDER = `import net from 'node:net'; import dns from 'node:dns'; import dgram from 'node:dgram'; import cp from 'node:child_process'; import {syncBuiltinESMExports} from 'node:module'
const watch = (o, k) => { const f = o[k]; o[k] = function (...a) { process.stderr.write('ATTEMPT ' + k + '\\n'); return f.apply(this, a) } }
watch(net.Socket.prototype, 'connect'); watch(net.Server.prototype, 'listen'); watch(dns, 'lookup'); watch(dgram, 'createSocket'); watch(cp, 'spawn'); watch(globalThis, 'fetch'); syncBuiltinESMExports()\n`
const recorder = extra => ['--import', 'data:text/javascript,' + encodeURIComponent(RECORDER + extra)]

test('NPS5. no attempt to reach a network, by a recorder that notices one', {skip}, async () => {
  const messages = [HELLO, message(1, 'tools/list', {}), call(2, ARGS), call(3, {}), message(4, 'other/method', {})]
  const r = await session(messages, {node: recorder(''), wait: 300})
  assert.deepEqual([r.code, r.err, r.answers.size], [0, '', messages.length])
  const planted = await session(messages, {node: recorder(`setTimeout(() => { net.connect(9, '127.0.0.1').on('error', () => {}); fetch('http://127.0.0.1:9').catch(() => {}) }, 1)`), wait: 300})
  for (const word of ['connect', 'fetch']) assert.match(planted.err, new RegExp('ATTEMPT ' + word))
})

const tool = (id, name, args = {}) => message(id, 'tools/call', {name, arguments: args})
// Older versions of Node announce their built-in database as experimental, once and on standard error.
const NODE_NOTE = /^\(node:\d+\) ExperimentalWarning: SQLite is an experimental feature.*\n\(Use `node --trace-warnings.*\n$/
const withoutNote = err => err.replace(NODE_NOTE, '')

test('NPS6. check_payment needs nothing of the saved figures: it opens no file and works when saving is impossible', {skip}, async () => {
  const untouched = await session([HELLO, message(1, 'tools/list', {}), call(2, ARGS)])
  assert.deepEqual([untouched.code, untouched.err, existsSync(join(TEMP, 'untouched'))], [0, '', false])
  writeFileSync(join(TEMP, 'a-file'), 'not a folder')
  mkdirSync(join(TEMP, 'foreign')); writeFileSync(join(TEMP, 'foreign/workspace.db'), 'Some other text. '.repeat(100))
  const save = tool(1, 'add_commitment', {unit: 'USD', amount: '5'})
  for (const [options, code] of [[{node: ['--no-experimental-sqlite']}, 'old_node'], [{env: {TENORLOCK_DATA_DIR: join(TEMP, 'a-file')}}, 'cannot_save'], [{env: {TENORLOCK_DATA_DIR: 'relative'}}, 'invalid_folder'], [{env: {TENORLOCK_AGENT: 'two\nlines'}}, 'invalid_agent'], [{env: {TENORLOCK_DATA_DIR: join(TEMP, 'foreign')}}, 'foreign_file']]) {
    const r = await session([HELLO, call(0, ARGS), save, call(2, ARGS)], options)
    assert.deepEqual([r.code, withoutNote(r.err), r.answers.get(1).result.structuredContent.error, ...[0, 2].map(id => r.answers.get(id).result.structuredContent.shortfall)], [0, '', code, '700', '700'], code)
  }
  assert.equal(existsSync(join(TEMP, 'untouched')), false)
})

test('NPS7. what one program saves, the next one finds; no network, and no figure or label in the diagnostics', {skip}, async () => {
  const env = {TENORLOCK_DATA_DIR: join(TEMP, 'kept')}, LABEL = 'Uniquelabel'
  const first = await session([HELLO, tool(1, 'add_commitment', {unit: 'USD', amount: '7703177', label: LABEL}), tool(2, 'set_reserve', {unit: 'USD', amount: '100'}), tool(3, 'set_balance', {unit: 'USD', amount: '7703377'})], {env, node: recorder(''), wait: 300})
  const second = await session([HELLO, tool(1, 'check_with_records', {unit: 'USD', amount: '100.01'}), tool(2, 'list_commitments')], {env, node: recorder(''), wait: 300})
  assert.deepEqual([second.answers.get(1).result.structuredContent.fits, second.answers.get(1).result.structuredContent.shortfall, second.answers.get(2).result.structuredContent.commitments[0].label], [false, '0.01', LABEL])
  for (const r of [first, second]) assert.deepEqual([r.code, withoutNote(r.err)], [0, ''])
})

test('NPS8. two programs as they are installed, each with its own name: one holds, the other sees who and is told what is left', {skip}, async () => {
  const env = {TENORLOCK_DATA_DIR: join(TEMP, 'shared')}, usd = {unit: 'USD'}
  const first = await session([HELLO, tool(1, 'set_reserve', {...usd, amount: '0'}), tool(2, 'set_balance', {...usd, amount: '100'}), tool(3, 'hold_funds', {...usd, amount: '60'})], {env: {...env, TENORLOCK_AGENT: 'Planner'}, paced: true})
  const second = await session([HELLO, tool(1, 'hold_funds', {...usd, amount: '60'}), tool(2, 'list_holds')], {env: {...env, TENORLOCK_AGENT: 'Buyer'}, paced: true})
  const of = (r, id) => r.answers.get(id).result.structuredContent
  assert.deepEqual([of(first, 3).held, of(second, 1).held, of(second, 1).shortfall, of(second, 2).holds.map(h => [h.amount, h.agent, h.this_session])], [true, false, '20', [['60', 'Planner', false]]])
})

test('NPS9. a what-if from the installed program leaves no trace for the next one', {skip}, async () => {
  const env = {TENORLOCK_DATA_DIR: join(TEMP, 'whatif')}, usd = {unit: 'USD'}, of = (r, id) => r.answers.get(id).result.structuredContent
  const first = await session([HELLO, tool(1, 'set_reserve', {...usd, amount: '100'}), tool(2, 'set_balance', {...usd, amount: '1000'}), tool(3, 'try_scenario', {...usd, change: 'balance_falls', percent: 50, payment: '500'})], {env, paced: true})
  const second = await session([HELLO, tool(1, 'get_overview', usd), tool(2, 'list_checks')], {env, paced: true})
  assert.deepEqual([of(first, 3).what_if, of(first, 3).verdict, of(first, 3).shortfall, of(first, 3).now.available], [true, 'does_not_fit', '100', '900'])
  assert.deepEqual([of(second, 1).positions[0].available, of(second, 2).checks], ['900', []])
})

test('NPS10. records in which the published 0.2.0 undid a payment: the installed program asks before anything is paid, until the amount is entered', {skip}, async () => {
  // The file was written by 0.2.0. Both bills were 1000, 900 paid by mistake, then 400, and the 900 undone. "Loan" was then corrected by hand to 600.
  const env = {TENORLOCK_DATA_DIR: join(TEMP, 'undone')}, path = fileURLToPath(new URL('./fixtures/local-mcp/undone-by-0.2.0.json', import.meta.url)), of = (r, id) => r.answers.get(id).result
  const go = async (...calls) => { const r = await session([HELLO, ...calls.map(([name, args], i) => tool(i + 1, name, args))], {env, paced: true}); return calls.map((_, i) => of(r, i + 1)) }
  const DO_NOT = /Do not pay yet\. A payment for this commitment may not be counted correctly, see below\..* To check: payment pay_\w+ of 400 USD, 100 USD of it\./
  const [, listed, payments] = await go(['import_records', {path}], ['list_commitments', {}], ['list_payments', {}])
  const bill = label => listed.structuredContent.commitments.find(c => c.label === label), left = label => payments.structuredContent.payments.find(p => p.commitment_id === bill(label).commitment_id && p.amount === '400').payment_id
  for (const [label, owed] of [['Rent', '900'], ['Loan', '600']]) {
    const id = bill(label).commitment_id, now = async () => (await go(['list_commitments', {status: 'all'}]))[0].structuredContent.commitments.find(c => c.commitment_id === id)
    assert.equal(bill(label).amount, owed)
    const [paid] = await go(['record_payment', {commitment_id: id, amount: '100', in_balance: 'no', balance_number: 1, separate: true}]), [undone, again] = await go(...Array(2).fill(['undo_payment', {payment_id: paid.structuredContent.payment.payment_id}]))
    assert.match(undone.content[0].text, DO_NOT); assert.deepEqual([undone.structuredContent.payments_to_check, undone.structuredContent.commitment.amount], [[{payment_id: left(label), amount: '400', counted: '100'}], owed])
    assert.deepEqual([again.structuredContent.repeated, again.structuredContent.payments_to_check], [true, undefined])
    // The word to pay is held back as well.
    const [held] = await go(['hold_funds', {commitment_id: id, amount: owed}]), hold_id = held.structuredContent.hold.hold_id
    assert.deepEqual(held.structuredContent.payments_not_counted_in_full, [{payment_id: left(label), amount: '400', counted: '100'}])
    const [start] = await go(['start_payment', {hold_id, request_key: 'start-' + label}]); assert.equal(start.isError, true); assert.match(start.content[0].text, /Do not pay yet\. A payment is recorded for this commitment that does not count in full/)
    await go(['release_hold', {hold_id, other_agent: true}])
    // Cancelled and opened again.
    await go(['set_commitment_status', {commitment_id: id, revision: (await now()).revision, status: 'cancelled'}])
    const [open] = await go(['set_commitment_status', {commitment_id: id, revision: (await now()).revision, status: 'open'}])
    assert.match(open.content[0].text, DO_NOT); assert.deepEqual([open.structuredContent.commitment.amount, open.structuredContent.payments_to_check.map(p => p.payment_id)], [owed, [left(label)]])
    // The amount is entered: from then on nothing is asked, and the payment can be started.
    await go(['update_commitment', {commitment_id: id, revision: (await now()).revision, amount: '600'}])
    const [more] = await go(['record_payment', {commitment_id: id, amount: '100', in_balance: 'no', balance_number: 1, separate: true}]), [calm] = await go(['undo_payment', {payment_id: more.structuredContent.payment.payment_id}])
    assert.deepEqual([calm.structuredContent.payments_to_check, calm.structuredContent.commitment.amount], [undefined, '600']); assert.doesNotMatch(calm.content[0].text, /Do not pay/)
    const hold = (await go(['hold_funds', {commitment_id: id, amount: '600'}]))[0].structuredContent; assert.deepEqual([hold.held, hold.payments_not_counted_in_full], [true, undefined])
    const [ended] = await go(['release_hold', {hold_id: hold.hold.hold_id, other_agent: true}]); assert.equal(ended.isError, undefined)
  }
})
