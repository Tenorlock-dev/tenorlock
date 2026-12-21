// ERC-4361 message builder and strict parser. Pure, offline.
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { buildMessage, parseMessage, personalMessageDigest, checkConfig, SiweError, MAX_LIFETIME_MS } from '../src/siwe.ts'

// EIP-55 example addresses (from the EIP text).
const ADDR = '0x5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAed'
const CONFIG = {domain: 'app.tenorlock.test', uri: 'https://app.tenorlock.test/membership', chainId: 46630,
  statement: 'Prove that you control this address for TENORLOCK membership. This is not a transaction.', maxLifetimeMs: MAX_LIFETIME_MS}
const T0 = Date.parse('2026-12-20T12:00:00Z')
const NONCE = 'k3Qx9VbN2mWp7Lr4'
const code = (fn, expected) => assert.throws(fn, e => e instanceof SiweError && e.code === expected, expected)
const msg = () => buildMessage(CONFIG, {address: ADDR, nonce: NONCE, issuedAtMs: T0})

test('S1. the message follows the ERC-4361 layout exactly, with an expiry ten minutes after issue', () => {
  assert.equal(msg(), [
    'app.tenorlock.test wants you to sign in with your Ethereum account:',
    ADDR, '', CONFIG.statement, '',
    'URI: https://app.tenorlock.test/membership', 'Version: 1', 'Chain ID: 46630', `Nonce: ${NONCE}`,
    'Issued At: 2026-12-20T12:00:00Z', 'Expiration Time: 2026-12-20T12:10:00Z'
  ].join('\n'))
})

test('S2. a built message parses back to its fields inside its lifetime', () => {
  assert.deepEqual(parseMessage(CONFIG, msg(), T0 + 60_000),
    {address: ADDR, nonce: NONCE, issuedAt: '2026-12-20T12:00:00Z', expirationTime: '2026-12-20T12:10:00Z'})
  code(() => parseMessage(CONFIG, msg(), T0 + MAX_LIFETIME_MS), 'expired')
  code(() => parseMessage(CONFIG, msg(), T0 - 6_000), 'not_yet_valid')
  assert.doesNotThrow(() => parseMessage(CONFIG, msg(), T0 - 5_000), 'within the 5 s clock skew')
})

test('S3. every fixed field must match the configuration', () => {
  const swap = (a, b) => msg().replace(a, b)
  code(() => parseMessage(CONFIG, swap('app.tenorlock.test wants', 'evil.example wants'), T0), 'domain_mismatch')
  code(() => parseMessage(CONFIG, swap('URI: https://app.tenorlock.test/membership', 'URI: https://app.tenorlock.test/other'), T0), 'uri_mismatch')
  code(() => parseMessage(CONFIG, swap('Chain ID: 46630', 'Chain ID: 4663'), T0), 'chain_mismatch')
  code(() => parseMessage(CONFIG, swap('Chain ID: 46630', 'Chain ID: 046630'), T0), 'chain_mismatch')
  code(() => parseMessage(CONFIG, swap('Version: 1', 'Version: 2'), T0), 'unsupported_version')
  code(() => parseMessage(CONFIG, swap(CONFIG.statement, 'Sign here.'), T0), 'statement_mismatch')
})

test('S4. anything outside the exact form is refused: extra lines, CR, optional fields, trailing text', () => {
  const m = msg()
  for (const bad of [m + '\n', m + '\nNot Before: 2026-12-20T12:00:00Z', m + '\nResources:\n- https://x', m.replace(/\n/g, '\r\n'),
    m.replace('\n\n' + CONFIG.statement, '\n' + CONFIG.statement), m.replace('Nonce: ', 'Nonce:'), '', 42, null])
    code(() => parseMessage(CONFIG, bad, T0), 'malformed')
  code(() => parseMessage(CONFIG, 'x'.repeat(3000), T0), 'malformed')
  code(() => parseMessage(CONFIG, ' ' + m, T0), 'domain_mismatch')
})

test('S5. addresses must be EIP-55 checksummed; times and nonces must be strict', () => {
  code(() => parseMessage(CONFIG, msg().replace(ADDR, ADDR.toLowerCase()), T0), 'address_not_checksummed')
  code(() => parseMessage(CONFIG, msg().replace(ADDR, '0x5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAeD'), T0), 'address_not_checksummed')
  code(() => buildMessage(CONFIG, {address: 'not an address', nonce: NONCE, issuedAtMs: T0}), 'invalid_address')
  for (const a of ['0xfB6916095ca1df60bB79Ce92cE3Ea74c37c5d359', '0xdbF03B407c01E7cD3CBea99509d93f8DDDC8C6FB', '0xD1220A0cf47c7B9Be7A2E6BA89F429762e7b9aDb'])
    assert.doesNotThrow(() => parseMessage(CONFIG, buildMessage(CONFIG, {address: a, nonce: NONCE, issuedAtMs: T0}), T0), a)
  code(() => parseMessage(CONFIG, msg().replace('2026-12-20T12:10:00Z', '2026-12-20T12:10:00.000Z'), T0), 'invalid_time')
  code(() => parseMessage(CONFIG, msg().replace('2026-12-20T12:10:00Z', '2026-12-20T12:10:01Z'), T0), 'invalid_lifetime')
  code(() => parseMessage(CONFIG, msg().replace('2026-12-20T12:10:00Z', '2026-12-20T12:00:00Z'), T0), 'invalid_lifetime')
  code(() => parseMessage(CONFIG, msg().replace(NONCE, 'short'), T0), 'invalid_nonce')
  code(() => buildMessage(CONFIG, {address: ADDR, nonce: 'has space here!!', issuedAtMs: T0}), 'invalid_nonce')
  code(() => buildMessage(CONFIG, {address: ADDR, nonce: NONCE, issuedAtMs: T0 + 1}), 'invalid_time')
})

test('S6. configuration is checked: domain, HTTPS URI on that domain, chain, statement, lifetime at most ten minutes', () => {
  for (const bad of [{domain: 'App.Example'}, {uri: 'http://app.tenorlock.test/x'}, {uri: 'https://other.test/x'}, {chainId: 0},
    {statement: ''}, {statement: 'two\nlines'}, {maxLifetimeMs: MAX_LIFETIME_MS + 1}])
    code(() => checkConfig({...CONFIG, ...bad}), 'invalid_config')
})

test('S7. the EIP-191 personal_sign digest matches the well-known vector', () => {
  const hex = b => '0x' + [...b].map(x => x.toString(16).padStart(2, '0')).join('')
  assert.equal(hex(personalMessageDigest('hello world')), '0xd9eba16ed0ecae432b71fe008c98cc872bb4cc214d3220a36f365326cf807d68')
  assert.equal(personalMessageDigest(msg()).length, 32)
})

test('S8. src/siwe.ts recovers nothing and fetches nothing; signature recovery exists only in src/lab/signature.ts; the private app request path never uses siwe or lab code', () => {
  const own = readFileSync(new URL('../src/siwe.ts', import.meta.url), 'utf8')
  assert.doesNotMatch(own, /recover|secp256k1|ecrecover|fetch\(/)
  for (const file of ['../src/app/app.ts', '../src/app/auth.ts', '../src/worker.ts', '../src/mcp.ts'])
    assert.doesNotMatch(readFileSync(new URL(file, import.meta.url), 'utf8'), /siwe|\/lab\//, file)
  const files = []
  const walk = dir => { for (const e of readdirSync(dir, {withFileTypes: true})) e.isDirectory() ? walk(`${dir}/${e.name}`) : files.push(`${dir}/${e.name}`) }
  walk('src')
  for (const file of files.filter(f => f !== 'src/lab/signature.ts'))
    assert.doesNotMatch(readFileSync(file, 'utf8'), /secp256k1|ecrecover|@noble\/curves|recoverPublicKey|recoverAddress|verifyMessage/,
      `${file}: recovery belongs in src/lab/signature.ts`)
})
