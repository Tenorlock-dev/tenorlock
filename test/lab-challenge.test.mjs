// Holder lab challenges, nonces and Turnstile. Fakes only; no network.
import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { buildMessage } from '../src/siwe.ts'
import { labConfig, STATEMENT } from '../src/lab/config.ts'
import { turnstileOk } from '../src/lab/turnstile.ts'
import { KEYS, world, settings, mainnetSettings, THRESHOLD, T0, HOST, ORIGIN, fakeTurnstile, cookieOf } from './lab-fixtures.mjs'

const nonceOf = message => /\nNonce: ([A-Za-z0-9]+)\n/.exec(message)[1]

test('LC1. the challenge names this lab, the configured chain, the statement, a 10-minute expiry and a fresh nonce; only the nonce hash is stored', async () => {
  const w = world()
  const {response, body} = await w.challenge(KEYS[0])
  assert.equal(response.status, 200)
  const lines = body.message.split('\n')
  assert.equal(lines[0], `${HOST} wants you to sign in with your Ethereum account:`)
  assert.equal(lines[1], KEYS[0].address)
  assert.equal(lines[3], STATEMENT)
  assert.equal(lines[5], `URI: ${ORIGIN}/`)
  assert.equal(lines[7], 'Chain ID: 46630')
  assert.equal(lines[9], 'Issued At: 2026-12-21T12:00:00Z')
  assert.equal(lines[10], 'Expiration Time: 2026-12-21T12:10:00Z')
  const second = await w.challenge(KEYS[0])
  assert.notEqual(nonceOf(second.body.message), nonceOf(body.message))
  const rows = w.db.raw.prepare('SELECT * FROM lab_challenge').all()
  assert.equal(rows.length, 2)
  const nonce = nonceOf(body.message)
  assert.ok(rows.some(r => r.nonce_hash === createHash('sha256').update(nonce).digest('hex')))
  assert.ok(!JSON.stringify(rows).includes(nonce))
  assert.ok(!JSON.stringify(rows).toLowerCase().includes(KEYS[0].address.slice(2).toLowerCase()))
})

test('LC2. replay: the same message and signature are refused the second time, also when two verifies race', async () => {
  const w = world()
  w.rpc.hold(KEYS[0].address, THRESHOLD)
  const first = await w.signIn(KEYS[0])
  assert.equal(first.response.status, 200)
  const again = await w.call('/api/lab/verify', {body: {message: first.message, signature: first.signature}})
  assert.equal(again.status, 400)
  assert.deepEqual(await again.json(), {outcome: 'replayed'})
  // Two concurrent verifies of one fresh message: exactly one passes.
  const {body} = await w.challenge(KEYS[0])
  const sig = w.verifier.sign(KEYS[0], body.message)
  const both = await Promise.all([1, 2].map(() => w.call('/api/lab/verify', {body: {message: body.message, signature: sig}})))
  assert.deepEqual(both.map(r => r.status).sort(), [200, 400])
})

test('LC3. expired, another domain, another URI and another chain are refused', async () => {
  const w = world()
  w.rpc.hold(KEYS[0].address, THRESHOLD)
  const {body} = await w.challenge(KEYS[0])
  w.clock.now = T0 + 10 * 60_000
  const late = await w.call('/api/lab/verify', {body: {message: body.message, signature: w.verifier.sign(KEYS[0], body.message)}})
  assert.deepEqual([late.status, await late.json()], [400, {outcome: 'expired'}])
  w.clock.now = T0
  const config = labConfig(settings())
  const forged = [
    {...config.siwe, domain: 'evil.example', uri: 'https://evil.example/'},
    {...config.siwe, uri: ORIGIN + '/other/'},
    {...config.siwe, chainId: 4663}]
  for (const siwe of forged) {
    const message = buildMessage(siwe, {address: KEYS[0].address, nonce: nonceOf(body.message), issuedAtMs: T0})
    const r = await w.call('/api/lab/verify', {body: {message, signature: w.verifier.sign(KEYS[0], message)}})
    assert.deepEqual([r.status, await r.json()], [400, {outcome: 'invalid_message'}], siwe.domain + siwe.uri + siwe.chainId)
  }
  // The reverse: a testnet message against a mainnet lab (refused before any RPC).
  const t = world({settings: mainnetSettings()})
  const testnet = buildMessage(config.siwe, {address: KEYS[0].address, nonce: 'k3Qx9VbN2mWp7Lr4aaaa', issuedAtMs: T0})
  const r = await t.call('/api/lab/verify', {body: {message: testnet, signature: t.verifier.sign(KEYS[0], testnet)}})
  assert.deepEqual([r.status, await r.json()], [400, {outcome: 'invalid_message'}])
  assert.equal(w.rpc.requests.length, 0)
})

test('LC4. a Turnstile failure, timeout or malformed reply refuses before any nonce is issued and before any RPC', async () => {
  for (const breakIt of [t => { t.reply = {success: false} }, t => { t.fail = true }, t => { t.reply = 'not json' }, t => { t.status = 500 }]) {
    const w = world()
    breakIt(w.turnstile)
    const {response, body} = await w.challenge(KEYS[0])
    assert.deepEqual([response.status, body], [403, {outcome: 'turnstile_failed'}])
    assert.equal(w.db.raw.prepare('SELECT count(*) AS n FROM lab_challenge').get().n, 0)
    assert.equal(w.rpc.requests.length, 0)
  }
  // A hung siteverify times out and refuses.
  const hang = async (url, init) => new Promise((_, reject) => init.signal.addEventListener('abort', () => reject(new Error('aborted'))))
  assert.equal(await turnstileOk(hang, {secret: 's', token: 't', hostname: HOST}, 20), false)
  // A missing or oversized token never reaches siteverify.
  const t = fakeTurnstile()
  for (const token of [undefined, '', 'x'.repeat(2049), 7]) assert.equal(await turnstileOk(t.fetch, {secret: 's', token, hostname: HOST}), false)
  assert.equal(t.calls, 0)
})

test('LC5. a siteverify success for another hostname or another action is refused', async () => {
  for (const reply of [{success: true, hostname: 'evil.example', action: 'lab_challenge'}, {success: true, hostname: HOST, action: 'login'},
    {success: true, hostname: HOST}, {success: 'true', hostname: HOST, action: 'lab_challenge'}]) {
    const w = world()
    w.turnstile.reply = reply
    const {response} = await w.challenge(KEYS[0])
    assert.equal(response.status, 403, JSON.stringify(reply))
  }
})

test('LC6. retention: per-day pass counts (keyed address references) are deleted once older than the current UTC day and the two before it', async () => {
  const { ISSUE_KEEP_DAYS } = await import('../src/lab/challenge.ts')
  assert.equal(ISSUE_KEEP_DAYS, 2)
  const w = world()
  const key = 'a'.repeat(64)
  const insert = w.db.raw.prepare('INSERT INTO lab_issue (day, address_key, count) VALUES (?, ?, 1)')
  for (const day of ['2026-12-17', '2026-12-18', '2026-12-19', '2026-12-20', '2026-12-21']) insert.run(day, key)
  const days = () => w.db.raw.prepare('SELECT day FROM lab_issue ORDER BY day').all().map(r => r.day)
  // T0 is 2026-12-21: the prune runs with each new challenge and keeps 12-19, 12-20 and 12-21.
  assert.equal((await w.challenge(KEYS[0])).response.status, 200)
  assert.deepEqual(days(), ['2026-12-19', '2026-12-20', '2026-12-21'])
  // A day later, 12-19 goes too.
  w.clock.now = T0 + 86_400_000
  assert.equal((await w.challenge(KEYS[0])).response.status, 200)
  assert.deepEqual(days(), ['2026-12-20', '2026-12-21'])
  // A refused challenge (Turnstile) issues nothing and prunes nothing, like the challenge prune.
  w.clock.now = T0 + 3 * 86_400_000
  w.turnstile.reply = {success: false}
  assert.equal((await w.challenge(KEYS[0])).response.status, 403)
  assert.deepEqual(days(), ['2026-12-20', '2026-12-21'])
})

// ---- The scheduled cleanup (the Worker's cron handler) ------------------------------------------------------------
const at = iso => Date.parse(iso)
const DAYS = ['2026-12-18', '2026-12-19', '2026-12-20', '2026-12-21']
function seed(w) {
  const key = 'b'.repeat(64)
  for (const day of DAYS) {
    w.db.raw.prepare('INSERT INTO lab_issue (day, address_key, count) VALUES (?, ?, 1)').run(day, key)
    w.db.raw.prepare('INSERT INTO lab_rpc_spend (day, used) VALUES (?, 3)').run(day)
  }
}
const rows = (w, table, column) => w.db.raw.prepare(`SELECT ${column} AS v FROM ${table} ORDER BY ${column}`).all().map(r => r.v)
const cron = w => w.worker.scheduled({cron: '5 * * * *', scheduledTime: w.clock.now}, w.env)

test('LC7. scheduled cleanup at the UTC day boundary: 23:59:59 keeps the day and the two after it, 00:00:00 drops the oldest; challenges go a day after expiry', async () => {
  const w = world()
  seed(w)
  w.clock.now = at('2026-12-21T23:59:59Z')
  const keepExact = w.clock.now - 86_400_000, dropJust = keepExact - 1
  const nonce = n => n.toString(16).padStart(64, '0')
  w.db.raw.prepare('INSERT INTO lab_challenge (nonce_hash, expires_at, used_at) VALUES (?, ?, NULL)').run(nonce(1), keepExact)
  w.db.raw.prepare('INSERT INTO lab_challenge (nonce_hash, expires_at, used_at) VALUES (?, ?, 5)').run(nonce(2), dropJust)
  await cron(w)
  assert.deepEqual(rows(w, 'lab_issue', 'day'), DAYS.slice(1))
  assert.deepEqual(rows(w, 'lab_rpc_spend', 'day'), DAYS.slice(1))
  assert.deepEqual(rows(w, 'lab_challenge', 'nonce_hash'), [nonce(1)])
  w.clock.now = at('2026-12-22T00:00:00Z')
  await cron(w)
  assert.deepEqual(rows(w, 'lab_issue', 'day'), DAYS.slice(2))
  assert.deepEqual(rows(w, 'lab_rpc_spend', 'day'), DAYS.slice(2))
  assert.deepEqual(rows(w, 'lab_challenge', 'nonce_hash'), [])
  const log = JSON.parse(w.logs.at(-1))
  assert.deepEqual(log, {lab: 'cleanup', outcome: 'ok', challenges: 1, issues: 1, spend: 1})
  assert.ok(!w.logs.join('\n').includes('b'.repeat(64)), 'no cleanup log line carries the seeded key')
})

test('LC8. scheduled cleanup is idempotent and safe on an empty database, and runs while the holder routes are off', async () => {
  const empty = world({settings: {HOLDER_UNLOCK: 'off'}})
  await cron(empty)
  assert.deepEqual(JSON.parse(empty.logs.at(-1)), {lab: 'cleanup', outcome: 'ok', challenges: 0, issues: 0, spend: 0})
  const w = world({settings: {HOLDER_UNLOCK: 'off'}})
  seed(w)
  w.clock.now = at('2026-12-22T12:00:00Z')
  await cron(w)
  const after = rows(w, 'lab_issue', 'day')
  await cron(w)
  await cron(w)
  assert.deepEqual(rows(w, 'lab_issue', 'day'), after)
  assert.deepEqual(after, DAYS.slice(2))
  assert.ok(!w.logs.join('\n').includes('b'.repeat(64)), 'no cleanup log line carries the seeded key')
  assert.deepEqual(JSON.parse(w.logs.at(-1)), {lab: 'cleanup', outcome: 'ok', challenges: 0, issues: 0, spend: 0})
})

test('LC9. scheduled cleanup is bounded: one run deletes at most PURGE_BATCH x PURGE_ROUNDS rows a table; the next run takes the rest', async () => {
  const { PURGE_BATCH, PURGE_ROUNDS } = await import('../src/lab/challenge.ts')
  const w = world()
  const limit = PURGE_BATCH * PURGE_ROUNDS
  const insert = w.db.raw.prepare('INSERT INTO lab_challenge (nonce_hash, expires_at, used_at) VALUES (?, ?, NULL)')
  w.db.raw.exec('BEGIN')
  for (let i = 0; i < limit + 7; i++) insert.run(i.toString(16).padStart(64, '0'), 1)
  w.db.raw.exec('COMMIT')
  await cron(w)
  assert.equal(JSON.parse(w.logs.at(-1)).challenges, limit)
  assert.equal(rows(w, 'lab_challenge', 'nonce_hash').length, 7)
  await cron(w)
  assert.equal(JSON.parse(w.logs.at(-1)).challenges, 7)
  assert.equal(rows(w, 'lab_challenge', 'nonce_hash').length, 0)
})

test('LC10. a failed cleanup run is logged without any identifier and rethrown; the next run recovers', async () => {
  const w = world()
  seed(w)
  w.clock.now = at('2026-12-22T12:00:00Z')
  const real = w.env.LAB
  w.env.LAB = {prepare() { throw new Error('D1 down: ' + 'b'.repeat(64)) }}
  await assert.rejects(cron(w), /lab cleanup failed/)
  assert.deepEqual(JSON.parse(w.logs.at(-1)), {lab: 'cleanup', outcome: 'failed', reason: 'database'})
  assert.ok(!w.logs.join('\n').includes('bbbb'))
  w.env.LAB = undefined
  await assert.rejects(cron(w), /lab cleanup failed/)
  assert.deepEqual(JSON.parse(w.logs.at(-1)), {lab: 'cleanup', outcome: 'failed', reason: 'no_database'})
  assert.deepEqual(rows(w, 'lab_issue', 'day'), DAYS)
  w.env.LAB = real
  await cron(w)
  assert.deepEqual(rows(w, 'lab_issue', 'day'), DAYS.slice(2))
})

test('LC11. the cleanup leaves live passes, open challenges and today\'s pass count alone', async () => {
  const w = world()
  w.rpc.hold(KEYS[0].address, THRESHOLD)
  w.rpc.hold(KEYS[1].address, THRESHOLD)
  const signed = await w.signIn(KEYS[0])
  assert.equal(signed.response.status, 200, JSON.stringify(signed.body))
  const cookie = cookieOf(signed.response)
  const open = await w.challenge(KEYS[1])
  assert.equal(open.response.status, 200)
  const before = w.db.raw.prepare('SELECT day, address_key, count FROM lab_issue').all()
  const challengesBefore = rows(w, 'lab_challenge', 'nonce_hash')
  w.clock.now = T0 + 60_000
  await cron(w)
  assert.deepEqual(w.db.raw.prepare('SELECT day, address_key, count FROM lab_issue').all(), before)
  assert.deepEqual(rows(w, 'lab_challenge', 'nonce_hash'), challengesBefore)
  assert.equal((await w.call('/premium/compare.js', {method: 'GET', headers: {cookie}})).status, 200)
  const r = await w.call('/api/lab/verify', {body: {message: open.body.message, signature: w.verifier.sign(KEYS[1], open.body.message)}})
  assert.equal(r.status, 200)
  // The replay protection survives the run: the used nonce is still refused.
  const again = await w.call('/api/lab/verify', {body: {message: signed.message, signature: signed.signature}})
  assert.equal((await again.json()).outcome, 'replayed')
})
