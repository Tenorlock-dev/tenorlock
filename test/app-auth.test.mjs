// P4 application-level authorization tests. Synthetic identities and workspaces only.
// Access JWTs are minted with a local test key pair and served from a fixture JWKS through an injected
// fetch. These tests do not exercise real Cloudflare Access; that integration is a separate, later check.
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { d1 } from '../scripts/d1.mjs'
import { handle } from '../src/app/app.ts'
import { clearJwksCache } from '../src/app/access.ts'
import { ISSUER, AUD, JWKS_URL, ORIGIN, ALICE, BOB, SHARED_ADDRESS, USDG, enc, stranger, jwt, world, setup, newAgent, commitmentsPath, full } from './app-world.mjs'
import { LOG_FIELDS } from '../src/app/log.ts'
import { WORKSPACE_TABLES, reapplyDeletions } from '../src/app/store.ts'
import { reinviteOperator } from '../src/app/recovery.ts'


// ---- Owner scenarios -------------------------------------------------------------------------------------

test('1. operator A cannot read operator B obligations or wallets', async () => {
  const w = world()
  const a = await setup(w, ALICE, 'svc-a.access')
  const b = await setup(w, BOB, 'svc-b.access')
  for (const path of [`/api/v1/obligations/item?id=${b.obligation}`, `/api/v1/wallets/item?id=${b.wallet}`, `/api/v1/obligations?wallet_id=${b.wallet}`])
    assert.deepEqual((await w.as(ALICE, 'GET', path)).body, {error: 'not_found'}, path)
  assert.equal((await w.as(ALICE, 'PATCH', `/api/v1/wallets/item?id=${b.wallet}`, {label: 'mine now'})).status, 404)
  const list = await w.as(ALICE, 'GET', '/api/v1/obligations')
  assert.deepEqual(list.body.obligations.map(o => o.id), [a.obligation])
  // Same answer as an ID that never existed, so a probe learns nothing.
  assert.deepEqual((await w.as(ALICE, 'GET', '/api/v1/obligations/item?id=obl_' + '0'.repeat(32))).body, {error: 'not_found'})
})

test('2. two operators watching the same wallet keep independent private records', async () => {
  const w = world()
  const a = await setup(w, ALICE, 'svc-a.access', {label: 'Alice ops'})
  const b = await setup(w, BOB, 'svc-b.access', {address: SHARED_ADDRESS.toLowerCase(), label: 'Bob vendor'})
  assert.notEqual(a.wallet, b.wallet)
  assert.equal((await w.as(ALICE, 'PATCH', `/api/v1/wallets/item?id=${a.wallet}`, {label: 'Alice renamed', archived: true})).status, 200)
  const bobs = (await w.as(BOB, 'GET', '/api/v1/wallets')).body.wallets
  assert.equal(bobs.length, 1)
  assert.equal(bobs[0].label, 'Bob vendor')
  assert.equal(bobs[0].archived_at, null)
  assert.equal(bobs[0].address, SHARED_ADDRESS.toLowerCase(), 'address kept as each operator wrote it')
  // The same address twice in one workspace is a conflict, in any letter case.
  assert.equal((await w.as(ALICE, 'POST', '/api/v1/wallets', {address: SHARED_ADDRESS.toUpperCase().replace('0X', '0x'), label: 'Again'})).status, 409)
  const aExport = (await w.as(ALICE, 'GET', '/api/v1/export')).body
  assert.deepEqual(aExport.obligations.map(o => o.obligation_id), [a.obligation])
  assert.ok(!JSON.stringify(aExport).includes('Bob vendor'))
})

test('3. an agent is denied a wallet outside its grant, and another workspace wallet is not found', async () => {
  const w = world()
  const a = await setup(w, ALICE, 'svc-a.access')
  const second = (await w.as(ALICE, 'POST', '/api/v1/wallets', {address: '0x' + '22'.repeat(20), label: 'Reserve'})).body.id
  const b = await setup(w, BOB, 'svc-b.access')
  const {token} = await newAgent(w, ALICE, full(a.wallet))
  const ok = await w.agent('svc-a.access', token, commitmentsPath(a.wallet))
  assert.equal(ok.status, 200)
  assert.deepEqual(ok.body.commitments.map(c => c.id), [a.obligation])
  assert.deepEqual((await w.agent('svc-a.access', token, commitmentsPath(second))).body, {error: 'forbidden_scope', field: 'wallet_id'})
  assert.deepEqual((await w.agent('svc-a.access', token, commitmentsPath(b.wallet))).body, {error: 'not_found'})
  // An operator cannot grant another workspace's wallet either.
  const agentId = (await w.as(ALICE, 'GET', '/api/v1/agents')).body.agents[0].id
  assert.equal((await w.as(ALICE, 'PUT', `/api/v1/agents/item/grants?id=${agentId}`, {grants: [{kind: 'wallet', value: b.wallet}]})).status, 404)
})

test('3b. agents are default-deny: no grants, or a wallet grant without the tool, is 403', async () => {
  const w = world()
  const a = await setup(w, ALICE, 'svc-a.access')
  const none = await newAgent(w, ALICE, null)
  assert.deepEqual((await w.agent('svc-a.access', none.token, commitmentsPath(a.wallet))).body, {error: 'forbidden_scope'})
  const walletOnly = await newAgent(w, ALICE, [{kind: 'wallet', value: a.wallet}])
  assert.equal((await w.agent('svc-a.access', walletOnly.token, commitmentsPath(a.wallet))).status, 403)
})

test('4. an agent cannot reach operator routes, and an operator session cannot reach agent routes', async () => {
  const w = world()
  const a = await setup(w, ALICE, 'svc-a.access')
  const {token} = await newAgent(w, ALICE, full(a.wallet))
  const service = await w.serviceJwt('svc-a.access')
  for (const [method, path, body] of [['GET', '/api/v1/me'], ['GET', '/api/v1/export'], ['GET', '/api/v1/agents'],
    ['POST', '/api/v1/agents', {name: 'escalate'}], ['POST', '/api/v1/workspace/delete', {workspace_id: a.workspace}]]) {
    const r = await w.call(method, path, {token: service, bearer: token, body})
    assert.equal(r.status, 403, `${method} ${path}`)
    assert.equal(r.body.error, 'forbidden_scope')
  }
  // The bearer alone, with no Access assertion, is not enough for anything.
  assert.equal((await w.call('GET', commitmentsPath(a.wallet), {bearer: token})).status, 401)
  assert.equal((await w.call('GET', '/api/v1/me', {bearer: token})).status, 401)
  const operator = await w.operatorJwt(ALICE)
  assert.equal((await w.call('GET', commitmentsPath(a.wallet), {token: operator, bearer: token})).status, 403)
})

test('5. a revoked agent credential is refused on its next request', async () => {
  const w = world()
  const a = await setup(w, ALICE, 'svc-a.access')
  const {agent, token} = await newAgent(w, ALICE, full(a.wallet))
  assert.equal((await w.agent('svc-a.access', token, commitmentsPath(a.wallet))).status, 200)
  const revoked = await w.as(ALICE, 'POST', `/api/v1/agents/item/revoke?id=${agent.id}`, {})
  assert.equal(revoked.status, 200)
  assert.ok(revoked.body.revoked_at)
  assert.deepEqual((await w.agent('svc-a.access', token, commitmentsPath(a.wallet))).body, {error: 'unauthenticated'})
  // Even if the ledger row were somehow un-revoked, the control database still refuses it.
  w.env.LEDGER.raw.prepare('UPDATE agents SET revoked_at = NULL').run()
  assert.equal((await w.agent('svc-a.access', token, commitmentsPath(a.wallet))).status, 401)
})

test('6. an expired agent credential is refused, and expiry is capped at 90 days', async () => {
  const w = world()
  const a = await setup(w, ALICE, 'svc-a.access')
  const {token, agent} = await newAgent(w, ALICE, full(a.wallet), {expires_at: '2026-12-19T12:00:00Z'})
  assert.equal(agent.expires_at, '2026-12-19T12:00:00Z')
  assert.equal((await w.agent('svc-a.access', token, commitmentsPath(a.wallet))).status, 200)
  w.advance(24 * 3600_000)
  assert.deepEqual((await w.agent('svc-a.access', token, commitmentsPath(a.wallet))).body, {error: 'unauthenticated'})
  const tooLong = await w.as(ALICE, 'POST', '/api/v1/agents', {name: 'Long', expires_at: '2027-03-19T12:00:01Z'})
  assert.deepEqual(tooLong.body, {error: 'invalid_request', field: 'expires_at'})
  for (const bad of ['2026-12-18T11:00:00Z', 'tomorrow', '2027-01-01T00:00:00+01:00'])
    assert.equal((await w.as(ALICE, 'POST', '/api/v1/agents', {name: 'Bad', expires_at: bad})).status, 400, bad)
  const fallback = await newAgent(w, ALICE, null)
  assert.equal(Date.parse(fallback.agent.expires_at) - w.now, 90 * 86400_000)
})

test('7. operator A service identity with agent B bearer is refused (and the reverse)', async () => {
  const w = world()
  const a = await setup(w, ALICE, 'svc-a.access')
  const b = await setup(w, BOB, 'svc-b.access')
  const agentA = await newAgent(w, ALICE, full(a.wallet))
  const agentB = await newAgent(w, BOB, full(b.wallet))
  for (const [service, token, wallet] of [['svc-a.access', agentB.token, b.wallet], ['svc-a.access', agentB.token, a.wallet], ['svc-b.access', agentA.token, a.wallet]])
    assert.deepEqual((await w.agent(service, token, commitmentsPath(wallet))).body, {error: 'unauthenticated'})
  // Unknown or revoked service identities are refused too.
  assert.equal((await w.agent('svc-unknown.access', agentA.token, commitmentsPath(a.wallet))).status, 401)
  w.env.LEDGER.raw.prepare("UPDATE operator_service_tokens SET revoked_at = '2026-12-18T12:00:00Z' WHERE access_service_identity = 'svc-a.access'").run()
  assert.equal((await w.agent('svc-a.access', agentA.token, commitmentsPath(a.wallet))).status, 401)
  // A forged bearer with a real agent ID and a wrong secret fails.
  const forged = agentB.token.slice(0, -4) + (agentB.token.endsWith('AAAA') ? 'BBBB' : 'AAAA')
  assert.equal((await w.agent('svc-b.access', forged, commitmentsPath(b.wallet))).status, 401)
})

async function backup(w, dir) {
  const path = join(dir, `ledger-${crypto.randomUUID()}.sqlite`)
  w.env.LEDGER.raw.exec(`VACUUM INTO '${path}'`)
  return path
}

test('8. a deleted workspace restored from an old backup stays inaccessible, then is purged again', async () => {
  const w = world()
  const dir = mkdtempSync(join(tmpdir(), 'tlk-p4-'))
  const a = await setup(w, ALICE, 'svc-a.access')
  const b = await setup(w, BOB, 'svc-b.access')
  const agentA = await newAgent(w, ALICE, full(a.wallet))
  const old = await backup(w, dir)
  assert.equal((await w.as(ALICE, 'POST', '/api/v1/workspace/delete', {workspace_id: b.workspace})).status, 400, 'must repeat its own ID')
  const deleted = await w.as(ALICE, 'POST', '/api/v1/workspace/delete', {workspace_id: a.workspace})
  assert.equal(deleted.status, 200)
  // The ledger is restored from the backup taken before the deletion.
  w.env.LEDGER = d1(old)
  assert.equal(w.env.LEDGER.raw.prepare('SELECT count(*) n FROM wallets WHERE workspace_id = ?').get(a.workspace).n, 1, 'backup holds the old rows')
  assert.deepEqual((await w.as(ALICE, 'GET', '/api/v1/me')).body, {error: 'unauthenticated'})
  assert.deepEqual((await w.as(ALICE, 'GET', `/api/v1/obligations/item?id=${a.obligation}`)).body, {error: 'unauthenticated'})
  assert.equal((await w.agent('svc-a.access', agentA.token, commitmentsPath(a.wallet))).status, 401)
  const changed = await reapplyDeletions(w.env.LEDGER, w.env.CONTROL, w.now)
  assert.deepEqual(changed, {workspaces: 1, agents: 0, service_identities: 0})
  for (const table of WORKSPACE_TABLES)
    assert.equal(w.env.LEDGER.raw.prepare(`SELECT count(*) n FROM ${table} WHERE workspace_id = ?`).get(a.workspace).n, 0, table)
  // Bob is untouched. Alice stays blocked although still invited, until she is re-invited explicitly.
  assert.equal((await w.as(BOB, 'GET', `/api/v1/obligations/item?id=${b.obligation}`)).status, 200)
  assert.deepEqual((await w.as(ALICE, 'GET', '/api/v1/me')).body, {error: 'unauthenticated'})
  await reinviteOperator(w.env.CONTROL, ALICE.sub, w.now)
  const again = await w.as(ALICE, 'GET', '/api/v1/me')
  assert.equal(again.status, 200)
  assert.notEqual(again.body.workspace.id, a.workspace)
  assert.deepEqual((await w.as(ALICE, 'GET', '/api/v1/wallets')).body.wallets, [])
})

test('9. a revoked credential restored from an old backup stays revoked', async () => {
  const w = world()
  const dir = mkdtempSync(join(tmpdir(), 'tlk-p4-'))
  const a = await setup(w, ALICE, 'svc-a.access')
  const {agent, token} = await newAgent(w, ALICE, full(a.wallet))
  const old = await backup(w, dir)
  await w.as(ALICE, 'POST', `/api/v1/agents/item/revoke?id=${agent.id}`, {})
  w.env.LEDGER = d1(old)
  assert.equal(w.env.LEDGER.raw.prepare('SELECT revoked_at FROM agents WHERE id = ?').get(agent.id).revoked_at, null)
  assert.deepEqual((await w.agent('svc-a.access', token, commitmentsPath(a.wallet))).body, {error: 'unauthenticated'})
  assert.deepEqual(await reapplyDeletions(w.env.LEDGER, w.env.CONTROL, w.now), {workspaces: 0, agents: 1, service_identities: 0})
  assert.ok(w.env.LEDGER.raw.prepare('SELECT revoked_at FROM agents WHERE id = ?').get(agent.id).revoked_at)
  // Running it again changes nothing.
  assert.deepEqual(await reapplyDeletions(w.env.LEDGER, w.env.CONTROL, w.now), {workspaces: 0, agents: 0, service_identities: 0})
})

test('10. when authorization information is unavailable, every request is denied', async () => {
  const cases = {
    'key set unreachable': w => { w.jwksCalls.fail = true },
    'audience not configured': w => { delete w.env.ACCESS_AUD },
    'invite list not configured': w => { delete w.env.INVITED_OPERATORS },
    'control database missing': w => { delete w.env.CONTROL },
    'control database failing': w => { w.env.CONTROL = {prepare() { throw new Error('D1 down') }} },
    'ledger failing': w => { w.env.LEDGER = {prepare() { throw new Error('D1 down') }, batch() { throw new Error('D1 down') }} },
    'rate limiter missing': w => { delete w.env.RATE_LIMIT },
    'rate limiter failing': w => { w.env.RATE_LIMIT = {limit: async () => { throw new Error('down') }} }
  }
  for (const [name, breakIt] of Object.entries(cases)) {
    const w = world()
    const a = await setup(w, ALICE, 'svc-a.access')
    const {token} = await newAgent(w, ALICE, full(a.wallet))
    clearJwksCache()
    breakIt(w)
    const operator = await w.as(ALICE, 'GET', `/api/v1/obligations/item?id=${a.obligation}`)
    const agent = await w.agent('svc-a.access', token, commitmentsPath(a.wallet))
    for (const r of [operator, agent]) {
      assert.ok(r.status === 503 || r.status === 401, `${name}: ${r.status}`)
      assert.ok(!('outstanding' in r.body) && !('commitments' in r.body), name)
    }
  }
})

test('11. logs carry only the allowed fields, never addresses, amounts, labels, emails or tokens', async () => {
  const w = world()
  const a = await setup(w, ALICE, 'svc-a.access', {label: 'Secret label Zeta'})
  const {agent, token} = await newAgent(w, ALICE, full(a.wallet))
  await w.agent('svc-a.access', token, commitmentsPath(a.wallet))
  await w.agent('svc-a.access', token + 'x', commitmentsPath(a.wallet))
  await w.as(ALICE, 'GET', '/api/v1/export')
  await w.as(ALICE, 'POST', '/api/v1/wallets', {address: 'not-an-address-0xdeadbeef', label: 'Another secret label'})
  await w.call('GET', '/api/v1/me', {token: 'garbage.' + ALICE.email})
  await w.as(ALICE, 'POST', `/api/v1/agents/item/revoke?id=${agent.id}`, {})
  // Distinctive values only: short ones like '125' or 'deadbeef' also occur by chance inside random IDs.
  const forbidden = [SHARED_ADDRESS, SHARED_ADDRESS.toLowerCase(), '125000000', 'Secret label', 'Another secret', ALICE.email, ALICE.sub,
    token, token.slice(0, 20), 'svc-a.access', 'not-an-address', 'payroll', 'Payroll bot']
  assert.ok(w.logs.length >= 7)
  for (const line of w.logs) {
    const entry = JSON.parse(line)
    for (const key of Object.keys(entry)) assert.ok(LOG_FIELDS.includes(key), `unexpected log field ${key}`)
    for (const value of forbidden) assert.ok(!line.toLowerCase().includes(value.toLowerCase()), `log leaks ${value}: ${line}`)
    assert.match(entry.request_id, /^[0-9a-f-]{36}$/)
    assert.ok(entry.route === 'unmatched' || /^(GET|POST|PUT|PATCH) \/api\/v1\/[a-z/{}_]+$/.test(entry.route), entry.route)
  }
  // The token is not stored anywhere in either database, only its hash.
  for (const db of [w.env.LEDGER.raw, w.env.CONTROL.raw])
    for (const {name} of db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all())
      assert.ok(!JSON.stringify(db.prepare(`SELECT * FROM "${name}"`).all()).includes(token.slice(41)), name)   // the whole 43-character secret (it can itself contain '_')
})

// ---- Negative tests on the Access assertion ---------------------------------------------------------

test('Access assertions: every malformed, forged or mis-scoped JWT is refused', async () => {
  const w = world()
  await setup(w, ALICE, 'svc-a.access')
  const s = Math.floor(w.now / 1000)
  const base = {iss: ISSUER, aud: [AUD], sub: ALICE.sub, email: ALICE.email, iat: s, nbf: s, exp: s + 600}
  const cases = {
    'missing': undefined,
    'empty': '',
    'not a JWT': 'abc',
    'alg none': await jwt(base, {alg: 'none'}),
    'alg HS256': await jwt(base, {alg: 'HS256'}),
    'unknown kid': await jwt(base, {kid: 'kid-9'}),
    'signed by another key': await jwt(base, {key: stranger.privateKey}),
    'wrong issuer': await jwt({...base, iss: 'https://evil.cloudflareaccess.example'}),
    'wrong audience': await jwt({...base, aud: ['other-app']}),
    'expired': await jwt({...base, exp: s - 31}),
    'not yet valid': await jwt({...base, nbf: s + 31}),
    'no exp': await jwt({...base, exp: undefined}),
    'uninvited email': await jwt({...base, sub: 'sub-mallory', email: 'mallory@synthetic.example'}),
    'person and service at once': await jwt({...base, common_name: 'svc-a.access'}),
    'jku pointing elsewhere': await jwt(base, {key: stranger.privateKey, header: {jku: 'https://evil.example/jwks'}})
  }
  for (const [name, token] of Object.entries(cases)) {
    const r = await w.call('GET', '/api/v1/me', {token})
    assert.equal(r.status, 401, name)
    assert.deepEqual(r.body, {error: 'unauthenticated'}, name)
  }
  // Payload tampering after signing breaks the signature.
  const good = await jwt(base)
  const [h, , sig] = good.split('.')
  assert.equal((await w.call('GET', '/api/v1/me', {token: `${h}.${enc({...base, email: BOB.email, sub: BOB.sub})}.${sig}`})).status, 401)
  assert.equal((await w.call('GET', '/api/v1/me', {token: good})).status, 200)
  // An email in another letter case matches the invite list.
  assert.equal((await w.call('GET', '/api/v1/me', {token: await jwt({...base, email: ALICE.email.toUpperCase()})})).status, 200)
})

test('Access keys: fetched only from the configured URL, cached, and refreshed at most once a minute for unknown kids', async () => {
  const w = world()
  await setup(w, ALICE, 'svc-a.access')
  const before = w.jwksCalls.n
  for (let i = 0; i < 5; i++) await w.as(ALICE, 'GET', '/api/v1/me')
  assert.equal(w.jwksCalls.n, before, 'cached keys are reused')
  for (let i = 0; i < 5; i++) await w.call('GET', '/api/v1/me', {token: await jwt({iss: ISSUER, aud: AUD, sub: 'x', email: ALICE.email, exp: 9e9}, {kid: 'kid-rotated'})})
  assert.ok(w.jwksCalls.n - before <= 1, `unknown kids caused ${w.jwksCalls.n - before} fetches`)
})

// ---- CSRF, input limits and rate limits ---------------------------------------------------------------

test('state-changing operator requests need JSON, the app origin and the custom header', async () => {
  const w = world()
  await setup(w, ALICE, 'svc-a.access')
  const token = await w.operatorJwt(ALICE)
  const body = JSON.stringify({name: 'x'})
  const good = {'content-type': 'application/json', origin: ORIGIN, 'x-tenorlock-request': '1'}
  const cases = {
    'no custom header': {...good, 'x-tenorlock-request': undefined},
    'foreign origin': {...good, origin: 'https://evil.example'},
    'no origin': {...good, origin: undefined},
    'form post': {...good, 'content-type': 'application/x-www-form-urlencoded'},
    'text/plain': {...good, 'content-type': 'text/plain'}
  }
  for (const [name, headers] of Object.entries(cases)) {
    const clean = Object.fromEntries(Object.entries(headers).filter(([, v]) => v !== undefined))
    const r = await w.call('POST', '/api/v1/agents', {token, headers: clean, raw: body})
    assert.deepEqual(r.body, {error: 'csrf_rejected'}, name)
  }
  assert.equal((await w.as(ALICE, 'GET', '/api/v1/agents')).body.agents.length, 0, 'nothing was created')
})

test('import size limit is enforced before parsing; JSON bodies are capped at 16 KiB', async () => {
  const w = world()
  await setup(w, ALICE, 'svc-a.access')
  const token = await w.operatorJwt(ALICE)
  const headers = {'content-type': 'application/json', origin: ORIGIN, 'x-tenorlock-request': '1'}
  // Not valid JSON: a parser would answer 422, so 413 proves the limit came first.
  const huge = '{' + 'x'.repeat(262_144)
  assert.deepEqual((await w.call('POST', '/api/v1/imports', {token, headers, raw: huge})).body, {error: 'payload_too_large'})
  // The same without a Content-Length header (a stream) is stopped while reading.
  const stream = new ReadableStream({start(c) { for (let i = 0; i < 40; i++) c.enqueue(new TextEncoder().encode('y'.repeat(8192))); c.close() }})
  const workspace = (await w.as(ALICE, 'GET', '/api/v1/me')).body.workspace.id
  const r = await handle(new Request(ORIGIN + '/api/v1/imports', {method: 'POST', headers: {...headers, 'cf-access-jwt-assertion': token, 'x-tenorlock-workspace': workspace}, body: stream, duplex: 'half'}), w.env, w.deps, () => {})
  assert.equal(r.status, 413)
  const okFile = {schema: 'tenorlock.obligations/v1', source: {namespace: 'erp-test'}, chain_id: 46630, obligations: []}
  // P5: a valid file under the limit is stored as a preview (201).
  const preview = await w.call('POST', '/api/v1/imports', {token, headers, raw: JSON.stringify(okFile)})
  assert.deepEqual([preview.status, preview.body.status, preview.body.source_ns, preview.body.row_count], [201, 'previewed', 'erp-test', 0])
  assert.equal((await w.call('POST', '/api/v1/imports', {token, headers, raw: '{"schema":'})).status, 422)
  assert.deepEqual((await w.call('POST', '/api/v1/agents', {token, headers, raw: JSON.stringify({name: 'x'.repeat(17_000)})})).body, {error: 'payload_too_large'})
  assert.equal((await w.call('POST', '/api/v1/agents', {token, headers: {...headers, 'content-length': '-1'}, raw: '{}'})).status, 413)
})

test('rate limit returns 429 with Retry-After, before and after authentication', async () => {
  const w = world({limit: 3})
  const token = await w.operatorJwt(ALICE)
  const statuses = []
  for (let i = 0; i < 5; i++) statuses.push((await w.call('GET', '/api/v1/me', {token, headers: {'cf-connecting-ip': '198.51.100.7'}})))
  assert.deepEqual(statuses.map(r => r.status), [200, 200, 200, 429, 429])
  assert.deepEqual(statuses[3].body, {error: 'rate_limited'})
  assert.equal(statuses[3].headers.get('retry-after'), '60')
  // Unauthenticated floods are limited by address too, before any signature work.
  const before = w.jwksCalls.n
  for (let i = 0; i < 6; i++) await w.call('GET', '/api/v1/me', {token: 'x.y.z', headers: {'cf-connecting-ip': '203.0.113.9'}})
  assert.ok(w.counts.get('ip:203.0.113.9') === 6)
  assert.equal(w.jwksCalls.n, before)
})

// ---- Storage invariants --------------------------------------------------------------------------------

test('export, then delete, leaves no row of the workspace in any table', async () => {
  const w = world()
  const a = await setup(w, ALICE, 'svc-a.access')
  await setup(w, BOB, 'svc-b.access')
  await newAgent(w, ALICE, full(a.wallet))
  await w.as(ALICE, 'PUT', '/api/v1/workspace/reviewed', {})
  const exported = await w.as(ALICE, 'GET', '/api/v1/export')
  assert.equal(exported.status, 200)
  assert.equal(exported.body.schema, 'tenorlock.export/v1')
  assert.equal(exported.body.obligations[0].outstanding, '125', 'human units, re-importable')
  assert.equal(exported.body.obligations[0].wallet, SHARED_ADDRESS)
  assert.ok(!JSON.stringify(exported.body).includes('token_hash'))
  assert.equal((await w.as(ALICE, 'POST', '/api/v1/workspace/delete', {workspace_id: a.workspace})).status, 200)
  const db = w.env.LEDGER.raw
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").all().map(t => t.name)
  for (const table of tables) {
    const columns = db.prepare(`PRAGMA table_info("${table}")`).all().map(c => c.name)
    const rows = JSON.stringify(db.prepare(`SELECT * FROM "${table}"`).all())
    assert.ok(!rows.includes(a.workspace) && !rows.includes(a.operator), `${table} still holds a row of the deleted workspace`)
    if (columns.includes('workspace_id')) assert.ok(WORKSPACE_TABLES.includes(table), `${table} has workspace_id but is not purged`)
  }
  assert.equal(db.prepare('SELECT count(*) n FROM wallets').get().n, 1, 'Bob keeps his wallet')
  const ledgerRows = w.env.CONTROL.raw.prepare('SELECT kind FROM deletion_ledger ORDER BY id').all().map(r => r.kind)
  assert.deepEqual(ledgerRows, ['workspace', 'operator', 'agent_token', 'service_identity'])
  assert.ok(!JSON.stringify(w.env.CONTROL.raw.prepare('SELECT * FROM deletion_ledger').all()).includes(a.workspace), 'hashes only')
})

test('foreign keys stop a row from pointing at another workspace', async () => {
  const w = world()
  const a = await setup(w, ALICE, 'svc-a.access')
  const b = await setup(w, BOB, 'svc-b.access')
  const db = w.env.LEDGER.raw
  assert.throws(() => db.prepare(`INSERT INTO reserves (workspace_id, id, wallet_id, asset_id, amount, revision, created_at) VALUES (?, 'res_1', ?, ?, '1', 1, 't')`)
    .run(a.workspace, b.wallet, USDG), /FOREIGN KEY/)
  assert.throws(() => db.prepare(`INSERT INTO agent_grants (workspace_id, agent_id, kind, value) VALUES (?, ?, 'tool', 'get_balances')`)
    .run(a.workspace, 'agt_' + '1'.repeat(32)), /FOREIGN KEY/)
  assert.throws(() => db.prepare(`UPDATE obligations SET wallet_id = ? WHERE id = ?`).run(b.wallet, a.obligation), /FOREIGN KEY/)
  assert.throws(() => db.prepare(`INSERT INTO wallets (workspace_id, id, chain_id, address, address_lc, label, created_at) VALUES (?, 'wal_${'3'.repeat(32)}', 46630, ?, ?, 'x', 't')`)
    .run(a.workspace, '0x' + 'AB'.repeat(20), '0x' + 'AB'.repeat(20)), /CHECK/)
})

test('only the auth module can create a WorkspaceScope', () => {
  const files = readdirSync('src', {recursive: true}).filter(f => f.endsWith('.ts')).map(f => join('src', f))
  const users = files.filter(f => /issueScope/.test(readFileSync(f, 'utf8')))
  assert.deepEqual(users.sort(), ['src/app/auth.ts', 'src/app/scope.ts'])
})

test('unknown routes are 404, wrong methods 405, and every response is no-store', async () => {
  const w = world()
  const token = await w.operatorJwt(ALICE)
  const missing = await w.call('GET', '/api/v1/nothing', {token})
  assert.deepEqual([missing.status, missing.body], [404, {error: 'not_found'}])
  const wrong = await w.call('DELETE', '/api/v1/wallets', {token})
  assert.equal(wrong.status, 405)
  for (const r of [missing, wrong, await w.call('GET', '/api/v1/me', {token})]) {
    assert.equal(r.headers.get('cache-control'), 'no-store')
    assert.equal(r.headers.get('x-content-type-options'), 'nosniff')
  }
})

// ---- Each safeguard tested on its own (found by mutation testing) ---------------------------------------

test('a ledger revocation alone (no control record) still refuses the token', async () => {
  const w = world()
  const a = await setup(w, ALICE, 'svc-a.access')
  const {agent, token} = await newAgent(w, ALICE, full(a.wallet))
  w.env.LEDGER.raw.prepare("UPDATE agents SET revoked_at = '2026-12-18T12:00:00Z' WHERE id = ?").run(agent.id)
  assert.equal(w.env.CONTROL.raw.prepare('SELECT count(*) n FROM deletion_ledger').get().n, 0)
  assert.deepEqual((await w.agent('svc-a.access', token, commitmentsPath(a.wallet))).body, {error: 'unauthenticated'})
})

test('the per-workspace limit holds even when requests come from many addresses', async () => {
  const w = world({limit: 3})
  const token = await w.operatorJwt(ALICE)
  const statuses = []
  for (let i = 0; i < 5; i++) statuses.push((await w.call('GET', '/api/v1/me', {token, headers: {'cf-connecting-ip': `192.0.2.${i + 1}`}})).status)
  assert.deepEqual(statuses, [200, 200, 200, 429, 429])
})

test('logLine drops every field outside the allow-list', async () => {
  const {logLine} = await import('../src/app/log.ts')
  const line = logLine({request_id: 'r', route: 'GET /api/v1/me', status: 200, email: 'alice@synthetic.example', path: '/x?wallet=0xabc', token: 'tlk_agt_x'})
  assert.deepEqual(JSON.parse(line), {request_id: 'r', route: 'GET /api/v1/me', status: 200})
})

test('sensitive values in the query string never reach the log', async () => {
  const w = world()
  const a = await setup(w, ALICE, 'svc-a.access')
  const {token} = await newAgent(w, ALICE, full(a.wallet))
  await w.as(ALICE, 'GET', `/api/v1/obligations?wallet_id=${SHARED_ADDRESS}`)
  await w.agent('svc-a.access', token, `/api/v1/agent/commitments?wallet_id=${a.wallet}&asset_id=${SHARED_ADDRESS}&note=${encodeURIComponent(ALICE.email)}`)
  for (const line of w.logs) {
    assert.ok(!line.toLowerCase().includes(SHARED_ADDRESS.toLowerCase().slice(2)), line)
    assert.ok(!line.includes(ALICE.email) && !line.includes(encodeURIComponent(ALICE.email)), line)
    assert.ok(!line.includes(a.wallet), 'wallet IDs are not a log field either')
  }
})

// P7: the Vue dashboard replaced the P4 shell. It is served as static assets with the headers in
// app/public/_headers, and the Worker no longer answers `/`. The checks below need no build and no dependency.
test('dashboard: static assets carry a strict CSP, and the Worker serves no page itself', async () => {
  const w = world()
  await setup(w, ALICE, 'svc-a.access')
  for (const path of ['/', '/app.js']) assert.equal((await handle(new Request(ORIGIN + path), w.env, w.deps, () => {})).status, 404, path)
  const headers = readFileSync(new URL('../app/public/_headers', import.meta.url), 'utf8')
  const csp = /Content-Security-Policy: (.+)/.exec(headers)[1]
  assert.match(csp, /^default-src 'none'; script-src 'self'; style-src 'self';/)
  assert.ok(!/unsafe-inline|unsafe-eval/.test(csp), 'no inline script or style is allowed any more')
  for (const h of ['X-Frame-Options: DENY', 'X-Content-Type-Options: nosniff', 'Referrer-Policy: no-referrer', 'X-Robots-Tag: noindex, nofollow', 'Cache-Control: no-store'])
    assert.ok(headers.includes(h), h)
  const config = readFileSync(new URL('../wrangler.app.jsonc', import.meta.url), 'utf8')
  assert.match(config, /"run_worker_first": \["\/api\/\*", "\/mcp"\]/)
})

test('dashboard source never sets HTML from data and never stores secrets in the browser', () => {
  const files = readdirSync(new URL('../app/src', import.meta.url), {recursive: true}).filter(f => /\.(vue|ts)$/.test(f))
  assert.ok(files.length >= 10)
  for (const f of files) {
    const text = readFileSync(new URL('../app/src/' + f, import.meta.url), 'utf8')
    assert.ok(!/v-html|innerHTML|outerHTML|insertAdjacentHTML|document\.write/.test(text), `${f} sets HTML`)
    assert.ok(!/localStorage|sessionStorage|indexedDB|document\.cookie/.test(text), `${f} stores data in the browser`)
  }
})

// ---- Fixes from an independent security review ----------------------------------------------------------

test('review: the Bearer scheme is case-insensitive, the token is not', async () => {
  const w = world()
  const a = await setup(w, ALICE, 'svc-a.access')
  const {token} = await newAgent(w, ALICE, full(a.wallet))
  const service = await w.serviceJwt('svc-a.access')
  for (const scheme of ['bearer', 'BEARER', 'Bearer'])
    assert.equal((await w.call('GET', commitmentsPath(a.wallet), {token: service, headers: {authorization: `${scheme} ${token}`}})).status, 200, scheme)
  assert.equal((await w.call('GET', commitmentsPath(a.wallet), {token: service, headers: {authorization: `Bearer ${token.toUpperCase()}`}})).status, 401)
})

test('review: only Access application tokens are accepted (type "org" is refused)', async () => {
  const w = world()
  await setup(w, ALICE, 'svc-a.access')
  assert.equal((await w.call('GET', '/api/v1/me', {token: await w.operatorJwt(ALICE, {type: 'org'})})).status, 401)
  assert.equal((await w.call('GET', '/api/v1/me', {token: await w.operatorJwt(ALICE, {type: undefined})})).status, 200)
})

test('review: a malformed key in the key set is skipped; an empty or failing key set backs off', async () => {
  const w = world()
  await setup(w, ALICE, 'svc-a.access')
  const good = await (await w.deps.fetch(JWKS_URL)).json()
  w.deps.fetch = async () => { w.jwksCalls.n++; return new Response(JSON.stringify({keys: [{kty: 'RSA', kid: 'bad', e: 'AQAB'}, ...good.keys]})) }
  clearJwksCache()
  assert.equal((await w.as(ALICE, 'GET', '/api/v1/me')).status, 200, 'the good key still works')
  w.deps.fetch = async () => { w.jwksCalls.n++; return new Response(JSON.stringify({keys: []})) }
  clearJwksCache()
  const before = w.jwksCalls.n
  for (let i = 0; i < 5; i++) assert.equal((await w.as(ALICE, 'GET', '/api/v1/me')).status, 503)
  assert.equal(w.jwksCalls.n - before, 1, 'one fetch, then back-off')
  w.advance(6_000)
  await w.as(ALICE, 'GET', '/api/v1/me')
  assert.equal(w.jwksCalls.n - before, 2, 'retried after the back-off')
})

test('review: an agent cannot use up its operator\'s rate limit', async () => {
  const w = world()
  const a = await setup(w, ALICE, 'svc-a.access')
  const {token} = await newAgent(w, ALICE, full(a.wallet))
  const counts = new Map()   // a fresh limiter of 3 a minute, after setup
  w.env.RATE_LIMIT = {async limit({key}) { const n = (counts.get(key) ?? 0) + 1; counts.set(key, n); return {success: n <= 3} }}
  w.counts = counts
  for (let i = 0; i < 4; i++) await w.call('GET', commitmentsPath(a.wallet), {token: await w.serviceJwt('svc-a.access'), bearer: token, headers: {'cf-connecting-ip': `192.0.2.${i + 10}`}})
  assert.equal((await w.call('GET', commitmentsPath(a.wallet), {token: await w.serviceJwt('svc-a.access'), bearer: token, headers: {'cf-connecting-ip': '192.0.2.50'}})).status, 429)
  assert.equal((await w.call('GET', '/api/v1/me', {token: await w.operatorJwt(ALICE), headers: {'cf-connecting-ip': '192.0.2.99'}})).status, 200)
})
