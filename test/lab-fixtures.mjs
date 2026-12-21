// Shared synthetic world for the holder lab tests. Not a test file itself. Everything here is synthetic:
// - three test-only secp256k1 private scalars derived from public labels. TEST ONLY: never funded, never used in
//   a rehearsal or any deployment; synthetic keys only, never a real wallet;
// - a synthetic token address, served only by the fake RPC;
// - a fake RPC built on fakeRpc (test/chain-fixtures.mjs, unchanged) that throws on any URL but the fixture URL and
//   models EIP-1898 {blockHash, requireCanonical};
// - a fake Turnstile, an in-memory rate limiter, fake static assets and an isolated in-memory D1 (scripts/d1.mjs);
// - globalThis.fetch replaced by a function that throws, so nothing can reach the network.
import { createHash } from 'node:crypto'
import { d1 } from '../scripts/d1.mjs'
import { fakeRpc, word } from './chain-fixtures.mjs'
import { keccak256 } from '../src/chain/keccak.ts'
import { toChecksumAddress } from '../src/chain/address.ts'
import { createLabWorker } from '../src/lab/worker.ts'
import { SITEVERIFY_URL } from '../src/lab/turnstile.ts'

export function noNetwork() {
  globalThis.fetch = async url => { throw new Error(`network access attempted in a lab test: ${String(url).slice(0, 40)}`) }
}
noNetwork()

const sha256 = text => createHash('sha256').update(text).digest()

// ---- Test-only secp256k1 arithmetic, used only to derive the synthetic keys' addresses ------------------------
const P = 2n ** 256n - 2n ** 32n - 977n
export const N = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n
const G = [0x79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798n, 0x483ada7726a3c4655da4fbfc0e1108a8fd17b448a68554199c47d08ffb10d4b8n]
const mod = (a, m = P) => ((a % m) + m) % m
const inv = a => { let r = 1n, b = mod(a), e = P - 2n; while (e) { if (e & 1n) r = r * b % P; b = b * b % P; e >>= 1n } return r }
function add(p, q) {
  if (!p) return q
  if (!q) return p
  if (p[0] === q[0] && mod(p[1] + q[1]) === 0n) return null
  const l = p[0] === q[0] ? mod(3n * p[0] * p[0] * inv(2n * p[1])) : mod((q[1] - p[1]) * inv(q[0] - p[0]))
  const x = mod(l * l - p[0] - q[0])
  return [x, mod(l * (p[0] - x) - p[1])]
}
function multiply(k) { let r = null, a = G; while (k) { if (k & 1n) r = add(r, a); a = add(a, a); k >>= 1n } return r }
const hex32 = n => n.toString(16).padStart(64, '0')

export function syntheticScalar(n) {
  const k = BigInt('0x' + sha256(`tenorlock-lab-synthetic-key-${n}`).toString('hex')) % N
  if (k === 0n) throw new Error('a zero scalar is not a key')
  return k
}
export function addressOf(scalar) {
  if (scalar <= 0n || scalar >= N) throw new Error('scalar out of range')
  const [x, y] = multiply(scalar)
  const hash = keccak256(Buffer.from(hex32(x) + hex32(y), 'hex'))
  return toChecksumAddress('0x' + Buffer.from(hash.slice(12)).toString('hex'))
}
// An independent ECDSA check (textbook verification with the arithmetic above), to cross-check the library.
export function publicPoint(scalar) { return multiply(scalar) }
export function ecdsaVerify(digest, r, s, Q) {
  if (r <= 0n || r >= N || s <= 0n || s >= N) return false
  const invN = a => { let x = 1n, b = ((a % N) + N) % N, e = N - 2n; while (e) { if (e & 1n) x = x * b % N; b = b * b % N; e >>= 1n } return x }
  const z = BigInt('0x' + Buffer.from(digest).toString('hex')) % N, w = invN(s)
  const mul = (k, pt) => { let out = null, acc = pt; while (k) { if (k & 1n) out = add(out, acc); acc = add(acc, acc); k >>= 1n } return out }
  const R = add(mul(z * w % N, G), mul(r * w % N, Q))
  return R !== null && R[0] % N === r
}
export const KEYS = [1, 2, 3].map(n => { const scalar = syntheticScalar(n); return {n, scalar, address: addressOf(scalar)} })

// ---- A fake verifier for the dependency-free path ------------------------------------------------------------
// fakeSign returns a well-formed, low-s 65-byte signature and records who "signed" what. The fake recovers the
// recorded signer only for the exact message; any other message gives an unrelated address, as real recovery does.
export function fakeVerifier() {
  const signed = new Map()
  let calls = 0
  return {
    get calls() { return calls },
    sign(key, message) {
      const h = sha256(`${key.n}|${message}`).toString('hex')
      const signature = '0x' + '5a' + h.slice(2) + '2b' + h.slice(2) + '1b'
      signed.set(signature, {message, address: key.address.toLowerCase()})
      return signature
    },
    async recoverPersonalSigner(message, signature) {
      calls++
      const entry = signed.get(signature)
      if (!entry) return null
      return entry.message === message ? entry.address : '0x' + sha256(message + signature).toString('hex').slice(0, 40)
    }
  }
}

// ---- Settings ---------------------------------------------------------------------------------------------------
export const ORIGIN = 'https://lab.tenorlock.test'
export const HOST = 'lab.tenorlock.test'
export const FIXTURE_URL = 'http://127.0.0.1:1/'
export const TOKEN = toChecksumAddress('0x7e57000000000000000000000000000000000001')
export const OTHER_TOKEN = toChecksumAddress('0x7e57000000000000000000000000000000000002')
export const THRESHOLD = 1000n * 10n ** 18n   // synthetic: not a real economic threshold
export const T0 = Date.parse('2026-12-21T12:00:00Z')
const b64 = label => sha256(label).toString('base64url')
export const PASS_KEY_1 = `k1:${b64('tenorlock-lab-synthetic-pass-key-1')}`
export const PASS_KEY_2 = `k2:${b64('tenorlock-lab-synthetic-pass-key-2')}`

// The local fixture node is accepted only on the testnet chain, so the default world is testnet. A mainnet
// configuration needs a provider URL; this synthetic one is never fetched (the fake RPC throws on any other URL).
export const MAINNET_RPC_URL = 'https://robinhood-mainnet.g.alchemy.com/v2/synthetic000'
export const mainnetSettings = (overrides = {}) => settings({LAB_CHAIN_ID: '4663', LAB_RPC_URL: MAINNET_RPC_URL, ...overrides})
export function settings(overrides = {}) {
  return {
    LAB_ORIGIN: ORIGIN, LAB_CHAIN_ID: '46630', TOKEN_ADDRESS: TOKEN, TOKEN_DECIMALS: '18', HOLDER_THRESHOLD: String(THRESHOLD),
    PASS_TTL_S: '86400', FANOUT_PER_DAY: '5', RPC_DAILY_CAP: '1000', LAB_RPC_URL: FIXTURE_URL,
    LAB_PASS_KEYS: PASS_KEY_1, LAB_ADDRESS_KEY: b64('tenorlock-lab-synthetic-address-key'),
    TURNSTILE_SECRET: 'synthetic-turnstile-secret', HOLDER_UNLOCK: 'on', ...overrides
  }
}

// ---- Fake RPC -------------------------------------------------------------------------------------------------
// state.finality: 'ok' | 'null' | 'error'; state.reorg: true makes every pinned call fail as non-canonical.
export function labRpc(options = {}) {
  const extra = {finality: 'ok', reorg: false, tokenCode: true, decimals: 18n, token: TOKEN.toLowerCase(), holdings: new Map(), ...options.lab}
  const base = fakeRpc({state: {chainId: '0xb626', ...options.state, perCall: call => perCall(call)}})
  let lastFinalized = null
  function perCall(call) {
    if (call.method === 'eth_getBlockByNumber' && call.params[0] === 'finalized') {
      if (extra.finality === 'null') return {result: null}
      if (extra.finality === 'error') return {error: {code: -32602, message: 'invalid block tag finalized'}}
      return undefined
    }
    if (call.method !== 'eth_call') return undefined
    const [tx, at] = call.params
    if (!at || typeof at !== 'object' || at.requireCanonical !== true || typeof at.blockHash !== 'string') return {error: {code: -32602, message: 'not pinned'}}
    if (extra.reorg || (lastFinalized && at.blockHash !== lastFinalized)) return {error: {code: -32000, message: 'header not found'}}
    if (tx.to !== extra.token || !extra.tokenCode) return {result: '0x'}
    if (tx.data === '0x313ce567') return {result: word(extra.decimals)}
    if (tx.data.startsWith('0x70a08231') && tx.data.length === 74) return {result: word(extra.holdings.get('0x' + tx.data.slice(-40)) ?? 0n)}
    return {error: {code: 3, message: 'execution reverted'}}
  }
  const fetch = async (url, init) => {
    if (url !== FIXTURE_URL) throw new Error(`fake RPC: unexpected URL ${String(url).slice(0, 40)}`)
    const response = await base.fetch(url, init)
    // Remember the finalized hash this node reported, so pinned calls can be checked against it.
    try {
      const body = await response.clone().json()
      const calls = JSON.parse(init.body)
      calls.forEach((c, i) => { if (c.method === 'eth_getBlockByNumber' && c.params[0] === 'finalized' && body[i]?.result?.hash) lastFinalized = body[i].result.hash })
    } catch { /* malformed replies are the test's intent */ }
    return response
  }
  return {fetch, state: base.state, lab: extra, requests: base.requests, methods: base.methods,
    hold(address, amount) { extra.holdings.set(address.toLowerCase(), amount) }}
}

// ---- Fake Turnstile, rate limiter and assets ----------------------------------------------------------------------
export function fakeTurnstile(reply = {success: true, hostname: HOST, action: 'lab_challenge'}) {
  const t = {reply, status: 200, calls: 0, fail: false}
  t.fetch = async (url, init) => {
    if (url !== SITEVERIFY_URL) throw new Error('fake Turnstile: unexpected URL')
    t.calls++
    if (t.fail) throw new TypeError('network down')
    void init
    return new Response(typeof t.reply === 'string' ? t.reply : JSON.stringify(t.reply), {status: t.status})
  }
  return t
}
export function fakeLimiter(limit = 100) {
  const counts = new Map()
  return {async limit({key}) { const n = (counts.get(key) ?? 0) + 1; counts.set(key, n); return {success: n <= limit} }}
}
export const PREMIUM_BODY = 'export const compare = "gated chunk (synthetic)"'
export const fakeAssets = () => ({
  async fetch(request) {
    const path = new URL(request.url).pathname
    return new Response(path === '/premium/compare.js' ? PREMIUM_BODY : 'free simulator', {headers: {'content-type': 'text/javascript', 'cache-control': 'public, max-age=3600'}})
  }
})

// ---- A whole world -------------------------------------------------------------------------------------------------
export function world(options = {}) {
  const db = options.db ?? d1(':memory:', 'migrations-lab')
  const rpc = labRpc(options.rpc)
  const turnstile = fakeTurnstile()
  const verifier = options.verifier ?? fakeVerifier()
  const logs = []
  const clock = {now: options.now ?? T0}
  const env = {...settings(options.settings), LAB: db, ASSETS: fakeAssets(), LAB_RATE_LIMIT: fakeLimiter(options.ipLimit), ...options.env}
  const fetchDeps = options.globalFetch ? {} : {rpcFetch: rpc.fetch, turnstileFetch: turnstile.fetch}
  const worker = createLabWorker({verifier, ...fetchDeps, now: () => clock.now,
    log: line => logs.push(line), rpcSleep: async () => {}})
  const call = (path, {method = 'POST', body, headers = {}, base = ORIGIN} = {}) => worker.fetch(new Request(base + path, {method,
    headers: {...(method === 'POST' ? {origin: ORIGIN, 'content-type': 'application/json'} : {}), 'cf-connecting-ip': '203.0.113.7', ...headers},
    body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body)}), env)
  async function challenge(key) {
    const r = await call('/api/lab/challenge', {body: {address: key.address, turnstile: 'synthetic-token'}})
    return {response: r, body: await r.json()}
  }
  async function signIn(key, {signer = key} = {}) {
    const {body} = await challenge(key)
    const signature = verifier.sign(signer, body.message)
    const r = await call('/api/lab/verify', {body: {message: body.message, signature}})
    return {response: r, body: await r.clone().json(), message: body.message, signature}
  }
  return {db, rpc, turnstile, verifier, logs, clock, env, worker, call, challenge, signIn}
}

export const cookieOf = response => (response.headers.get('set-cookie') ?? '').split(';')[0]
