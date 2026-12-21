// Holder lab signature recovery. The recovery itself needs @noble/curves; with nothing installed, the tests that need
// it skip, never pass. The shape checks (src/lab/verifier.ts) need no curve library and always run.
import test from 'node:test'
import assert from 'node:assert/strict'
import { signatureParts, SECP256K1_N, SECP256K1_HALF_N } from '../src/lab/verifier.ts'
import { personalMessageDigest, buildMessage } from '../src/siwe.ts'
import { labConfig } from '../src/lab/config.ts'
import { keccak256 } from '../src/chain/keccak.ts'
import { KEYS, N, addressOf, syntheticScalar, settings, T0, publicPoint, ecdsaVerify } from './lab-fixtures.mjs'
import { without, CURVES } from './packages.mjs'

// Only a checkout with nothing installed skips. Otherwise the library and signature.ts are imported without a guard,
// so a missing or broken library, or any error in signature.ts, fails this file instead of skipping.
const skip = without(CURVES)
const noble = skip ? null : await import('@noble/curves/secp256k1.js')
const signature = skip ? null : await import('../src/lab/signature.ts')

const config = labConfig(settings())
const message = (key, nonce = 'k3Qx9VbN2mWp7Lr4aaaa') => buildMessage(config.siwe, {address: key.address, nonce, issuedAtMs: T0})
const hex = bytes => Buffer.from(bytes).toString('hex')
const scalarBytes = k => Buffer.from(k.toString(16).padStart(64, '0'), 'hex')
// Ethereum's r ‖ s ‖ v (v = 27 + recovery) from noble's recovered format (recovery byte first).
function ethSign(key, text) {
  const rec = noble.secp256k1.sign(personalMessageDigest(text), scalarBytes(key.scalar), {prehash: false, format: 'recovered'})
  return '0x' + hex(rec.slice(1)) + (27 + rec[0]).toString(16)
}

test('LS1. each synthetic key signs the exact lab message, and recovery gives its address', {skip}, async () => {
  for (const key of KEYS) {
    const text = message(key)
    assert.equal(await signature.nobleVerifier.recoverPersonalSigner(text, ethSign(key, text)), key.address.toLowerCase())
  }
})

test('LS2. a high-s signature is refused (no malleable twin)', async () => {
  const r = '1'.padStart(64, '0'), lowS = SECP256K1_HALF_N, highS = SECP256K1_N - 1n
  assert.ok(signatureParts('0x' + r + lowS.toString(16).padStart(64, '0') + '1b'))
  assert.equal(signatureParts('0x' + r + (SECP256K1_HALF_N + 1n).toString(16).padStart(64, '0') + '1b'), null)
  assert.equal(signatureParts('0x' + r + highS.toString(16).padStart(64, '0') + '1c'), null)
})

test('LS2 (real signature). the high-s twin of a real signature is refused by the recovery', {skip}, async () => {
  const key = KEYS[0], text = message(key), sig = ethSign(key, text)
  const s = BigInt('0x' + sig.slice(66, 130)), twin = '0x' + sig.slice(2, 66) + (SECP256K1_N - s).toString(16).padStart(64, '0') + (sig.endsWith('1b') ? '1c' : '1b')
  assert.equal(await signature.nobleVerifier.recoverPersonalSigner(text, twin), null)
})

test('LS3. v outside 27, 28, 0, 1, wrong lengths, non-hex, zero r or s are refused', async () => {
  const body = '1'.padStart(64, '0') + '2'.padStart(64, '0')
  for (const v of ['1b', '1c', '00', '01']) assert.ok(signatureParts('0x' + body + v), v)
  for (const v of ['1d', '02', '25', 'ff']) assert.equal(signatureParts('0x' + body + v), null, v)
  for (const bad of ['0x' + body, '0x' + body + '1b00', '0x' + body.slice(2) + '1b', body + '1b', '0x' + 'g'.repeat(130), 7, null,
    '0x' + '0'.repeat(64) + '2'.padStart(64, '0') + '1b', '0x' + '1'.padStart(64, '0') + '0'.repeat(64) + '1b',
    '0x' + SECP256K1_N.toString(16) + '2'.padStart(64, '0') + '1b'])
    assert.equal(signatureParts(bad), null, String(bad).slice(0, 20))
})

test('LS4. a message changed by one byte recovers a different address', {skip}, async () => {
  const key = KEYS[1], text = message(key), sig = ethSign(key, text)
  const changed = text.replace('Nonce: k', 'Nonce: K')
  assert.notEqual(changed, text)
  assert.notEqual(await signature.nobleVerifier.recoverPersonalSigner(changed, sig), key.address.toLowerCase())
})

test('LS5 (address). published vector: private key 1 is address 0x7E5F4552091A69125d5DfCb7b8C2659029395Bdf', () => {
  assert.equal(addressOf(1n), '0x7E5F4552091A69125d5DfCb7b8C2659029395Bdf')
})

test('LS5. published vector: private key 1 is address 0x7E5F4552091A69125d5DfCb7b8C2659029395Bdf; its signature passes an independent textbook ECDSA check and recovers to it', {skip}, async () => {
  assert.equal(addressOf(1n), '0x7E5F4552091A69125d5DfCb7b8C2659029395Bdf')
  const one = {scalar: 1n, address: '0x7E5F4552091A69125d5DfCb7b8C2659029395Bdf'}
  for (const text of ['hello', message(KEYS[0])]) {
    const sig = ethSign(one, text)
    const r = BigInt('0x' + sig.slice(2, 66)), s = BigInt('0x' + sig.slice(66, 130))
    assert.ok(ecdsaVerify(personalMessageDigest(text), r, s, publicPoint(1n)), 'independent verification')
    assert.ok(!ecdsaVerify(personalMessageDigest(text + ' '), r, s, publicPoint(1n)))
    assert.equal(await signature.nobleVerifier.recoverPersonalSigner(text, sig), one.address.toLowerCase())
  }
  // The same check across the synthetic keys, with the v = 0 / 1 spelling as well.
  for (const key of KEYS) {
    const text = message(key), sig = ethSign(key, text)
    assert.ok(ecdsaVerify(personalMessageDigest(text), BigInt('0x' + sig.slice(2, 66)), BigInt('0x' + sig.slice(66, 130)), publicPoint(key.scalar)))
    const v01 = sig.slice(0, 130) + (sig.endsWith('1b') ? '00' : '01')
    assert.equal(await signature.nobleVerifier.recoverPersonalSigner(text, v01), key.address.toLowerCase())
  }
})

test('LS6 (range). fixture keys are non-zero and below the curve order; a scalar outside that range is refused', () => {
  for (const key of KEYS) {
    assert.ok(key.scalar > 0n && key.scalar < N)
    assert.equal(syntheticScalar(key.n), key.scalar)
  }
  assert.throws(() => addressOf(0n), /scalar out of range/)
  assert.throws(() => addressOf(N), /scalar out of range/)
})

test('LS6. the library derives the same addresses from the fixture keys', {skip}, () => {
  for (const key of KEYS) {
    const pub = noble.secp256k1.getPublicKey(scalarBytes(key.scalar), false)
    assert.equal(pub.length, 65)
    const fromLibrary = '0x' + hex(keccak256(pub.subarray(1)).subarray(12))
    assert.equal(fromLibrary, key.address.toLowerCase())
    const [x, y] = publicPoint(key.scalar)
    assert.equal(hex(pub.subarray(1)), x.toString(16).padStart(64, '0') + y.toString(16).padStart(64, '0'))
  }
})

test('LS7 (extra). with the real verifier, the whole Worker flow issues a pass, and a signature by another key is refused', {skip}, async () => {
  const { world, THRESHOLD } = await import('./lab-fixtures.mjs')
  const real = {sign: (key, text) => ethSign(key, text), recoverPersonalSigner: signature.nobleVerifier.recoverPersonalSigner}
  const w = world({verifier: real})
  w.rpc.hold(KEYS[0].address, THRESHOLD)
  const ok = await w.signIn(KEYS[0])
  assert.deepEqual([ok.response.status, ok.body], [200, {outcome: 'holder'}])
  const wrong = await w.signIn(KEYS[0], {signer: KEYS[1]})
  assert.deepEqual([wrong.response.status, wrong.body], [400, {outcome: 'invalid_signature'}])
  const twin = await w.challenge(KEYS[0])
  const sig = ethSign(KEYS[0], twin.body.message)
  const s = BigInt('0x' + sig.slice(66, 130))
  const high = '0x' + sig.slice(2, 66) + (SECP256K1_N - s).toString(16).padStart(64, '0') + (sig.endsWith('1b') ? '1c' : '1b')
  const r = await w.call('/api/lab/verify', {body: {message: twin.body.message, signature: high}})
  assert.deepEqual([r.status, await r.json()], [400, {outcome: 'invalid_signature'}])
})
