// Log canaries, local half: synthetic canaries in the URL path, the query string, request headers, the body and an
// internal error message never reach the app's own log line, which is the only thing the app writes (Cloudflare's
// invocation logs are off by configuration, checked by scripts/deploy-lint.mjs; the remote half is a G2 check).
import test from 'node:test'
import assert from 'node:assert/strict'
import { ALICE, world, setup, newAgent, full } from './app-world.mjs'
import { LOG_FIELDS } from '../src/app/log.ts'

const canary = n => `cnry${n}${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`

test('LC1. canaries in path, query, headers, body and internal errors never reach a log line', async () => {
  const w = world()
  const a = await setup(w, ALICE, 'svc-a.access')
  const {token} = await newAgent(w, ALICE, full(a.wallet))
  const c = Array.from({length: 8}, (_, i) => canary(i))
  const headers = {'x-canary': c[0], 'cf-access-client-id': c[1] + '.access', 'cf-access-authenticated-user-email': `${c[2]}@synthetic.example`, 'user-agent': c[3]}
  w.logs.length = 0
  await w.call('GET', `/api/v1/wallets/wal_${c[4].padEnd(32, '0').slice(0, 32)}`, {token: await w.operatorJwt(ALICE), headers})   // a canary-shaped ID in the path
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
