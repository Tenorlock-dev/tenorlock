// The Home lab card logic, checked against the real Worker handler and SQLite adapter. No build needed.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import worker from '../../src/worker.ts'
import { database } from '../../scripts/database.mjs'
import { parseAmount } from '../lib/amount.ts'
import { evaluate, mount } from '../scripts/lab-card.ts'

const { env } = database()
const api = (bindings = env) => async path => worker.fetch(new Request('http://localhost' + path), bindings)

test('parseAmount is exact and strict', () => {
  assert.deepEqual(parseAmount('200'), { ok: true, atomic: '200000000' })
  assert.deepEqual(parseAmount(' 149.999999 '), { ok: true, atomic: '149999999' })
  assert.deepEqual(parseAmount('0.000001'), { ok: true, atomic: '1' })
  assert.deepEqual(parseAmount('007.5'), { ok: true, atomic: '7500000' })
  assert.deepEqual(parseAmount('1'.repeat(30)), { ok: true, atomic: '1'.repeat(30) + '000000' })
  for (const bad of ['', 'abc', '-1', '1.', '.5', '1e3', '1,000', '150.0000001', '1'.repeat(31), '0x10'])
    assert.deepEqual(parseAmount(bad), { ok: false, reason: 'format' }, bad)
  assert.deepEqual(parseAmount('0.000000'), { ok: false, reason: 'zero' })
})

test('evaluate matches the README examples against the real handler', async () => {
  assert.equal((await evaluate('200', api())).message, 'Short by 50.00 DEMO.')
  assert.equal((await evaluate('150', api())).message, 'Fits this snapshot. 0.00 DEMO would still be available.')
  assert.equal((await evaluate('150.000001', api())).message, 'Short by 0.000001 DEMO.')
  assert.equal((await evaluate('0.5', api())).message, 'Fits this snapshot. 149.50 DEMO would still be available.')
})

test('evaluate rejects bad input without calling the API', async () => {
  let calls = 0
  const spy = async () => { calls++; throw new Error('should not be called') }
  assert.equal((await evaluate('abc', spy)).kind, 'invalid')
  assert.equal((await evaluate('0', spy)).message, 'Enter an amount above zero.')
  assert.equal((await evaluate('1.1234567', spy)).message, 'Enter a positive number with up to six decimal places.')
  assert.equal(calls, 0)
})

test('evaluate never turns a failure into a number', async () => {
  const unavailable = { kind: 'unavailable', message: 'Snapshot unavailable. Try again.' }
  assert.deepEqual(await evaluate('200', api({})), unavailable) // handler 503
  assert.deepEqual(await evaluate('200', async () => { throw new TypeError('network') }), unavailable)
  assert.deepEqual(await evaluate('200', async () => new Response('not json')), unavailable)
  const bad = { asset: 'DEMO', decimals: 6, balance: '1000000000', committed: 700000000, reserve: '1', available: '1', after: '1', shortfall: '0', fits: true }
  assert.deepEqual(await evaluate('200', async () => Response.json(bad)), unavailable) // number instead of string
  assert.deepEqual(await evaluate('200', async () => Response.json({ ...bad, committed: '700000000', decimals: 18 })), unavailable)
})

/** Minimal fake DOM for the card's glue code. */
function fakeCard(value) {
  const listeners = {}
  const el = extra => ({ textContent: '', ...extra, addEventListener: (t, f) => { listeners[t] = f } })
  const fields = ['balance', 'committed', 'reserve', 'available'].map(f => el({ dataset: { field: f } }))
  const nodes = { form: el({ hidden: true }), input: el({ value }), output: el() }
  const root = { querySelector: s => nodes[s], querySelectorAll: () => fields }
  return { root, nodes, fields, listeners }
}

test('mount reveals the form and updates figures from the response', async () => {
  const { root, nodes, fields } = fakeCard('150')
  const check = mount(root, api())
  assert.equal(nodes.form.hidden, false)
  await check()
  assert.equal(nodes.output.textContent, 'Fits this snapshot. 0.00 DEMO would still be available.')
  assert.deepEqual(fields.map(f => f.textContent), ['1,000.00', '700.00', '150.00', '150.00'])
})

test('mount ignores a stale response after the input changes', async () => {
  let release
  const slow = path => new Promise(r => { release = () => r(api()(path)) })
  const { root, nodes, listeners } = fakeCard('200')
  const check = mount(root, slow)
  const pending = check()
  listeners.input() // the user edits the amount while the request is in flight
  release()
  await pending
  assert.equal(nodes.output.textContent, '')
})

test('mount does nothing when the card is missing', () => {
  assert.equal(mount(null), undefined)
})
