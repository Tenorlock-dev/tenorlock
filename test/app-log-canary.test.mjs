// Log canaries, local half: synthetic canaries in the URL path, the query string, request headers, the body and an
// internal error message never reach the app's own log line, which is the only thing the app writes (Cloudflare's
// invocation logs are off by configuration, checked by scripts/deploy-lint.mjs; the remote half is a G2 check).
// Workers Logs attaches each request's URL path to the app's line and redacts only query values, so no route
// carries an ID in its path, and a path that is not a route writes no line at all.
import test from 'node:test'
import assert from 'node:assert/strict'
import { ALICE, world, setup, newAgent, full } from './app-world.mjs'
import { LOG_FIELDS } from '../src/app/log.ts'
import { routeInventory } from '../src/app/app.ts'

const canary = n => `cnry${n}${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`

test('LC1. canaries in path, query, headers, body and internal errors never reach a log line', async () => {
  const w = world()
  const a = await setup(w, ALICE, 'svc-a.access')
  const {token} = await newAgent(w, ALICE, full(a.wallet))
  const c = Array.from({length: 8}, (_, i) => canary(i))
  const headers = {'x-canary': c[0], 'cf-access-client-id': c[1] + '.access', 'cf-access-authenticated-user-email': `${c[2]}@synthetic.example`, 'user-agent': c[3]}
  w.logs.length = 0
  await w.call('GET', `/api/v1/wallets/item?id=wal_${c[4].padEnd(32, '0').slice(0, 32)}`, {token: await w.operatorJwt(ALICE), headers})   // a canary-shaped ID
  await w.call('GET', `/api/v1/assess?wallet=${a.wallet}&asset=USDG&proposal=${c[5]}`, {token: await w.operatorJwt(ALICE), headers})
  await w.as(ALICE, 'POST', '/api/v1/wallets', {address: '0x' + 'ab'.repeat(20), label: c[6]})
  await w.agent('svc-a.access', token, `/api/v1/agent/commitments?wallet_id=${a.wallet}&asset_id=${c[7]}`)
  // An internal failure whose message carries a canary: the app answers 503 and logs only the error code.
  const failing = canary('e')
  w.env.LEDGER = {prepare() { throw new Error('D1_ERROR: ' + failing) }, batch() { throw new Error('D1_ERROR: ' + failing) }}
  const r = await w.as(ALICE, 'GET', '/api/v1/me')
  assert.ok(r.status >= 500)
  assert.ok(!JSON.stringify(r.body).includes(failing), 'the response does not carry the internal message')
  assert.ok(w.logs.length >= 5)
  for (const line of w.logs) {
    for (const v of [...c, failing, 'synthetic.example']) assert.ok(!line.includes(v), `log line carries a canary: ${line}`)
    const entry = JSON.parse(line)
    assert.ok(Object.keys(entry).every(k => LOG_FIELDS.includes(k)), line)
    assert.ok(!('url' in entry) && !('path' in entry) && !('headers' in entry), line)
  }
})

test('LC2. no route has a parameter in its path, and a path that is not a route writes no log line', async () => {
  for (const r of routeInventory()) assert.match(r.template, /^\/api\/v1(\/[a-z_]+)+$/, `${r.method} ${r.template}`)
  const w = world()
  const a = await setup(w, ALICE, 'svc-a.access')
  const c = canary('p')
  const token = await w.operatorJwt(ALICE)
  w.logs.length = 0
  // The old ID-in-path forms, a canary path, a trailing slash and a path outside the API: 404, and no line.
  for (const [method, path] of [['GET', `/api/v1/wallets/${a.wallet}`], ['POST', `/api/v1/wallets/${a.wallet}/observe`],
    ['PUT', `/api/v1/reserves/${a.wallet}/USDG`], ['GET', `/api/v1/${c}`], ['GET', `/${c}`], ['GET', '/api/v1/me/'], ['POST', `/mcp/${c}`]]) {
    const r = await w.call(method, path, {token, headers: {'x-canary': c}, ...(method === 'GET' ? {} : {body: {}})})
    assert.deepEqual([r.status, r.body.error], [404, 'not_found'], `${method} ${path}`)
  }
  assert.deepEqual(w.logs, [], 'an unknown path writes no log line')
  // A known path still logs, without its query, including when the request fails.
  assert.equal((await w.call('GET', `/api/v1/wallets/item?id=${c}`, {token})).status, 404)
  assert.equal((await w.call('POST', '/mcp', {token: await w.serviceJwt('svc-a.access'), raw: '[]', headers: {'content-type': 'application/json'}})).status >= 400, true)
  assert.equal(w.logs.length, 2)
  assert.ok(w.logs.every(l => !l.includes(c) && !l.includes(a.wallet)))
  assert.equal(JSON.parse(w.logs[0]).route, 'GET /api/v1/wallets/item')
})

test('LC3. an ID in the query string: missing or repeated is 400, malformed or of another kind is 404', async () => {
  const w = world()
  const a = await setup(w, ALICE, 'svc-a.access')
  const other = 'obl_' + '0'.repeat(32)
  for (const [method, path, status, field] of [
    ['GET', '/api/v1/wallets/item', 400, 'id'], ['GET', `/api/v1/wallets/item?id=${a.wallet}&id=${a.wallet}`, 400, 'id'],
    ['GET', '/api/v1/wallets/item?id=', 400, 'id'], ['GET', '/api/v1/wallets/item?id=wal_XYZ', 404, undefined],
    ['GET', `/api/v1/wallets/item?id=${other}`, 404, undefined], ['GET', `/api/v1/wallets/item?wallet=${a.wallet}`, 400, 'id'],
    ['PUT', `/api/v1/reserves/item?wallet=${a.wallet}`, 400, 'asset'], ['PUT', '/api/v1/reserves/item?asset=USDG', 400, 'wallet'],
    ['PUT', `/api/v1/reserves/item?wallet=${a.wallet}&asset=DOGE`, 400, 'asset'],
    ['POST', `/api/v1/agents/item/revoke?id=${a.wallet}`, 404, undefined], ['POST', '/api/v1/imports/item/discard', 400, 'id']]) {
    const r = await w.as(ALICE, method, path, method === 'GET' ? undefined : {amount: '1'})
    assert.deepEqual([r.status, r.body.field], [status, field], `${method} ${path}: ${JSON.stringify(r.body)}`)
  }
  const ok = await w.as(ALICE, 'GET', `/api/v1/wallets/item?id=${a.wallet}`)
  assert.deepEqual([ok.status, ok.body.id], [200, a.wallet])
})
