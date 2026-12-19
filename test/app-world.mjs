// Shared synthetic world for the P4 app tests: a fixture key pair and key set, two in-memory D1 databases,
// an injected rate limiter and clock, and helpers that sign requests. Not a test file itself.
import assert from 'node:assert/strict'
import { ledger, control } from '../scripts/d1.mjs'
import { handle } from '../src/app/app.ts'
import { clearJwksCache } from '../src/app/access.ts'
import { fakeCheckpoint } from './checkpoint-fake.mjs'

export const ISSUER = 'https://synthetic-team.cloudflareaccess.example'
export const AUD = 'aud-synthetic-0001'
export const JWKS_URL = ISSUER + '/cdn-cgi/access/certs'
export const ORIGIN = 'https://app.tenorlock.example'
export const ALICE = {sub: 'sub-alice-0001', email: 'alice@synthetic.example'}
export const BOB = {sub: 'sub-bob-0002', email: 'bob@synthetic.example'}
export const SHARED_ADDRESS = '0xabCDeF0123456789AbcdEf0123456789aBCDEF01'   // a valid EIP-55 checksum (P6)
export const USDG = 'eip155:46630/erc20:0x7E955252E15c84f5768B83c41a71F9eba181802F'
export const T0 = Date.parse('2026-12-18T12:00:00Z')
// A synthetic log pseudonym key, never used outside tests.
export const LOG_KEY = Buffer.from(new Uint8Array(32).fill(51)).toString('base64url')
// Synthetic replay-receipt keys (never used outside tests): k2 signs, k1 still verifies after a rotation.
export const RECEIPT_KEYS_ROTATED = () => `k2:${b64u(new Uint8Array(32).fill(34))},k1:${b64u(new Uint8Array(32).fill(17))}`

const b64u = bytes => Buffer.from(bytes).toString('base64url')
export const enc = obj => b64u(new TextEncoder().encode(JSON.stringify(obj)))
const keyPair = () => crypto.subtle.generateKey({name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256'}, true, ['sign', 'verify'])
const signing = await keyPair()
export const stranger = await keyPair()
const jwk = {...await crypto.subtle.exportKey('jwk', signing.publicKey), kid: 'kid-1', alg: 'RS256', use: 'sig'}

export async function jwt(claims, {kid = 'kid-1', alg = 'RS256', key = signing.privateKey, header = {}} = {}) {
  const head = enc({alg, kid, typ: 'JWT', ...header}) + '.' + enc(claims)
  const sig = alg === 'none' ? '' : b64u(new Uint8Array(await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key, new TextEncoder().encode(head))))
  return head + '.' + sig
}

export function world({limit = 1000} = {}) {
  clearJwksCache()
  let now = T0
  const counts = new Map()
  const logs = []
  const jwksCalls = {n: 0, fail: false}
  const k = fakeCheckpoint(() => now)
  const env = {
    CHECKPOINT: k.gate, LOG_PSEUDONYM_KEY: LOG_KEY,
    LEDGER: ledger(), CONTROL: control(),
    RATE_LIMIT: {async limit({key}) { const n = (counts.get(key) ?? 0) + 1; counts.set(key, n); return {success: n <= limit} }},
    ACCESS_ISSUER: ISSUER, ACCESS_AUD: AUD, ACCESS_JWKS_URL: JWKS_URL, APP_ORIGIN: ORIGIN, CONTROL_EPOCH: '1', RECEIPT_KEYS: `k1:${b64u(new Uint8Array(32).fill(17))}`,
    INVITED_OPERATORS: `${ALICE.email}, ${BOB.email}`
  }
  const deps = {
    now: () => now,
    fetch: async url => {
      jwksCalls.n++
      if (jwksCalls.fail || url !== JWKS_URL) throw new TypeError('network down')
      return new Response(JSON.stringify({keys: [jwk]}), {headers: {'content-type': 'application/json'}})
    }
  }
  const w = {
    env, deps, logs, jwksCalls, counts, k,
    advance: ms => { now += ms },
    get now() { return now },
    operatorJwt: (who, extra = {}) => jwt({iss: ISSUER, aud: [AUD], sub: who.sub, email: who.email, type: 'app', iat: Math.floor(now / 1000), nbf: Math.floor(now / 1000), exp: Math.floor(now / 1000) + 3600, ...extra}),
    serviceJwt: (commonName, extra = {}) => jwt({iss: ISSUER, aud: [AUD], sub: '', common_name: commonName, type: 'app', iat: Math.floor(now / 1000), exp: Math.floor(now / 1000) + 3600, ...extra}),
    async call(method, path, {token, bearer, body, headers = {}, raw} = {}) {
      const h = {...headers}
      if (token !== undefined) h['cf-access-jwt-assertion'] = token
      if (bearer) h.authorization = 'Bearer ' + bearer
      if (body !== undefined && raw === undefined) Object.assign(h, {'content-type': 'application/json', origin: ORIGIN, 'x-tenorlock-request': '1'}, headers)
      const request = new Request('https://app.tenorlock.example' + path, {method, headers: h, body: raw ?? (body === undefined ? undefined : JSON.stringify(body))})
      const response = await handle(request, env, deps, line => logs.push(line))
      const text = await response.text()
      assert.ok(text.length > 0, `empty body with status ${response.status} on ${method} ${path}`)   // every response is JSON
      return {status: response.status, body: JSON.parse(text), headers: response.headers}
    },
    async as(who, method, path, body) { return w.call(method, path, {token: await w.operatorJwt(who), body}) },
    async agent(service, bearer, path) { return w.call('GET', path, {token: await w.serviceJwt(service), bearer}) }
  }
  return w
}

// Signs in, adds a wallet and one synthetic obligation, and binds a service identity for the operator.
export async function setup(w, who, service, {address = SHARED_ADDRESS, label = 'Treasury'} = {}) {
  const me = await w.as(who, 'GET', '/api/v1/me')
  assert.equal(me.status, 200)
  const workspace = me.body.workspace.id
  const wallet = await w.as(who, 'POST', '/api/v1/wallets', {address, label})
  assert.equal(wallet.status, 200, JSON.stringify(wallet.body))
  const obligation = 'obl_' + crypto.randomUUID().replaceAll('-', '')
  w.env.LEDGER.raw.prepare(`INSERT INTO obligations (workspace_id, id, wallet_id, asset_id, source_kind, source_ns, source_id, category, funding, status, outstanding, due_at, label, revision)
    VALUES (?, ?, ?, ?, 'manual', 'manual', ?, 'debt', 'unfunded', 'open', '125000000', '2026-12-20T00:00:00Z', ?, 1)`).run(workspace, obligation, wallet.body.id, USDG, obligation, `${label} payroll`)
  w.env.LEDGER.raw.prepare('INSERT INTO operator_service_tokens (workspace_id, operator_id, access_service_identity, created_at) VALUES (?, ?, ?, ?)')
    .run(workspace, me.body.operator.id, service, '2026-12-18T12:00:00Z')
  return {workspace, operator: me.body.operator.id, wallet: wallet.body.id, obligation}
}
export async function newAgent(w, who, grants, extra = {}) {
  const made = await w.as(who, 'POST', '/api/v1/agents', {name: 'Payroll bot', ...extra})
  assert.equal(made.status, 201, JSON.stringify(made.body))
  if (grants) assert.equal((await w.as(who, 'PUT', `/api/v1/agents/item/grants?id=${made.body.agent.id}`, {grants})).status, 200)
  return made.body
}
export const commitmentsPath = wallet => `/api/v1/agent/commitments?wallet_id=${wallet}&asset_id=${encodeURIComponent(USDG)}`
export const full = wallet => [{kind: 'wallet', value: wallet}, {kind: 'tool', value: 'get_commitments'}]

// Wraps a D1 adapter so every statement and batch waits a random 0 to 2 ms first. Concurrent requests then
// interleave at statement boundaries, in an order fixed by the seed.
export function jittered(db, seed) {
  let x = seed >>> 0 || 1
  const rnd = () => { x ^= x << 13; x >>>= 0; x ^= x >>> 17; x ^= x << 5; x >>>= 0; return x / 2 ** 32 }
  const pause = () => new Promise(r => setTimeout(r, Math.floor(rnd() * 3)))
  const wrap = st => ({...st, bind: (...v) => wrap(st.bind(...v)),
    first: async (...a) => { await pause(); return st.first(...a) },
    all: async () => { await pause(); return st.all() },
    run: async () => { await pause(); return st.run() }})
  return {...db, raw: db.raw, prepare: sql => wrap(db.prepare(sql)), batch: async list => { await pause(); return db.batch(list) }}
}
export const backupTo = (db, dir, name) => { const path = `${dir}/${name}-${crypto.randomUUID()}.sqlite`; db.raw.exec(`VACUUM INTO '${path}'`); return path }
