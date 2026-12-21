// The holder pass and the per-day pass limit.
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { mintPass, verifyPass, addressKey, passCookie, readPassCookie } from '../src/lab/pass.ts'
import { labConfig } from '../src/lab/config.ts'
import { KEYS, settings, mainnetSettings, world, THRESHOLD, T0, PASS_KEY_1, PASS_KEY_2, cookieOf } from './lab-fixtures.mjs'

const config = labConfig(settings())
const SUB = 'a'.repeat(64)

test('LP1. a minted pass verifies; one changed byte, expiry or an unknown key ID refuses', async () => {
  const {token, payload} = await mintPass(config, {sub: SUB, blk: '996000', nowMs: T0})
  assert.deepEqual(await verifyPass(config, token, T0 + 1000), payload)
  const [v, body, mac] = token.split('.')
  const flip = s => (s[5] === 'A' ? 'B' : 'A')
  for (const bad of [`${v}.${body.slice(0, 5)}${flip(body)}${body.slice(6)}.${mac}`, `${v}.${body}.${mac.slice(0, 5)}${flip(mac)}${mac.slice(6)}`,
    `v2.${body}.${mac}`, token + 'x', '', 'v1..'])
    assert.equal(await verifyPass(config, bad, T0), null)
  assert.equal(await verifyPass(config, token, T0 + 86_400_000), null)
  const other = labConfig(settings({LAB_PASS_KEYS: PASS_KEY_2}))
  assert.equal(await verifyPass(other, token, T0), null)
})

test('LP2. removing a key from LAB_PASS_KEYS invalidates every pass made with it; a listed old key still verifies', async () => {
  const {token} = await mintPass(config, {sub: SUB, blk: '1', nowMs: T0})
  const rotated = labConfig(settings({LAB_PASS_KEYS: `${PASS_KEY_2},${PASS_KEY_1}`}))
  assert.ok(await verifyPass(rotated, token, T0))
  const removed = labConfig(settings({LAB_PASS_KEYS: PASS_KEY_2}))
  assert.equal(await verifyPass(removed, token, T0), null)
})

test('LP3. no address in the pass or cookie, and the cookie is __Host-, HttpOnly, Secure, SameSite=Strict, Path=/, at most a day', async () => {
  const w = world()
  w.rpc.hold(KEYS[0].address, THRESHOLD)
  const {response} = await w.signIn(KEYS[0])
  const header = response.headers.get('set-cookie')
  const token = cookieOf(response).split('=')[1]
  const decoded = Buffer.from(token.split('.')[1], 'base64url').toString()
  for (const text of [header, decoded]) assert.ok(!text.toLowerCase().includes(KEYS[0].address.slice(2).toLowerCase()))
  assert.match(header, /^__Host-lab_pass=v1\./)
  for (const part of ['; Path=/', '; Secure', '; HttpOnly', '; SameSite=Strict']) assert.ok(header.includes(part), part)
  assert.ok(!/Domain=/i.test(header))
  assert.ok(Number(/Max-Age=([0-9]+)/.exec(header)[1]) <= 86_400)
  assert.equal(JSON.parse(decoded).sub, await addressKey(config, KEYS[0].address))
  assert.match(passCookie('t', 999_999), /Max-Age=86400;/)
  assert.equal(readPassCookie('a=1; __Host-lab_pass=x; b=2'), 'x')
  assert.equal(readPassCookie('__Host-lab_pass=x; __Host-lab_pass=y'), null)
})

test('LP4. at most N issued passes per address per UTC day, other addresses unaffected, also under concurrency', async () => {
  const w = world({settings: {FANOUT_PER_DAY: '2'}})
  for (const key of KEYS) w.rpc.hold(key.address, THRESHOLD)
  assert.equal((await w.signIn(KEYS[0])).response.status, 200)
  assert.equal((await w.signIn(KEYS[0])).response.status, 200)
  const third = await w.signIn(KEYS[0])
  assert.deepEqual([third.response.status, third.body], [429, {outcome: 'limit'}])
  assert.equal((await w.signIn(KEYS[1])).response.status, 200)
  w.clock.now = T0 + 86_400_000
  assert.equal((await w.signIn(KEYS[0])).response.status, 200)
  // Five concurrent verifies with different nonces against a limit of 2.
  const c = world({settings: {FANOUT_PER_DAY: '2'}})
  c.rpc.hold(KEYS[2].address, THRESHOLD)
  const messages = []
  for (let i = 0; i < 5; i++) messages.push((await c.challenge(KEYS[2])).body.message)
  const results = await Promise.all(messages.map(m => c.call('/api/lab/verify', {body: {message: m, signature: c.verifier.sign(KEYS[2], m)}})))
  assert.equal(results.filter(r => r.status === 200).length, 2)
  assert.equal(results.filter(r => r.status === 429).length, 3)
})

test('LP5. a pass is bound to its chain and origin: a 46630 pass is refused on 4663, and another aud is refused; MACs use crypto.subtle.verify', async () => {
  const testnet = config, mainnet = labConfig(mainnetSettings())
  const {token} = await mintPass(testnet, {sub: SUB, blk: '1', nowMs: T0})
  assert.ok(await verifyPass(testnet, token, T0))
  assert.equal(await verifyPass(mainnet, token, T0), null)
  const {token: m} = await mintPass(mainnet, {sub: SUB, blk: '1', nowMs: T0})
  assert.equal(await verifyPass(testnet, m, T0), null)
  const elsewhere = labConfig(settings({LAB_ORIGIN: 'https://other.tenorlock.test'}))
  const {token: t2} = await mintPass(elsewhere, {sub: SUB, blk: '1', nowMs: T0})
  assert.equal(await verifyPass(config, t2, T0), null)
  const source = readFileSync(new URL('../src/lab/pass.ts', import.meta.url), 'utf8')
  assert.match(source, /crypto\.subtle\.verify\('HMAC'/)
  assert.doesNotMatch(source, /===\s*mac|mac\s*===|sameText/)
})
