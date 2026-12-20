// Operator requests are bound to the workspace the dashboard believes it acts on. A tab loaded for
// one workspace may send a request after another tab signed the browser in to a different one; that request must be
// refused before any side effect. Synthetic two-account world only.
import test from 'node:test'
import assert from 'node:assert/strict'
import { world, ALICE, BOB, SHARED_ADDRESS } from './app-world.mjs'
import { agentWorld, call, A1 } from './agent-world.mjs'
import { routeInventory } from '../src/app/app.ts'

const H = 'x-tenorlock-workspace'
const OTHER_ADDRESS = '0x3333333333333333333333333333333333333333'

async function twoAccounts() {
  const w = world()
  const alice = (await w.as(ALICE, 'GET', '/api/v1/me')).body.workspace.id
  const bob = (await w.as(BOB, 'GET', '/api/v1/me')).body.workspace.id
  assert.notEqual(alice, bob)
  await w.as(ALICE, 'POST', '/api/v1/wallets', {address: SHARED_ADDRESS, label: 'Alice treasury'})
  await w.as(BOB, 'POST', '/api/v1/wallets', {address: OTHER_ADDRESS, label: 'Bob ops'})
  return {w, alice, bob}
}
// A request from a tab that still believes it is in workspace `stated`, sent with `who`'s sign-in.
async function stale(w, who, method, path, stated) {
  const body = method === 'GET' ? undefined : {}
  return w.call(method, path, {token: await w.operatorJwt(who), body, headers: stated === undefined ? {} : {[H]: stated}, bind: false})
}
// Everything a request could change, in both databases, apart from rate-limit counters (kept in memory).
function everything(w) {
  const dump = {}
  for (const [name, db] of [['ledger', w.env.LEDGER], ['control', w.env.CONTROL]]) {
    const tables = db.raw.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' ORDER BY name").all()
    for (const {name: t} of tables) dump[`${name}.${t}`] = db.raw.prepare(`SELECT * FROM "${t}"`).all()
  }
  return JSON.stringify(dump)
}
const operatorRoutes = () => routeInventory().filter(r => r.kind === 'operator')

test('WB1. every operator route refuses a stale tab (another workspace stated) before any side effect', async () => {
  const {w, alice, bob} = await twoAccounts()
  const before = everything(w)
  const checkpointCalls = w.k.calls.length
  const routes = operatorRoutes()
  assert.ok(routes.length >= 30, 'the inventory lists the operator routes')
  for (const r of routes) {
    const res = await stale(w, BOB, r.method, r.template, alice)
    assert.equal(res.status, 409, `${r.method} ${r.template}: ${JSON.stringify(res.body)}`)
    assert.deepEqual(res.body, {error: 'workspace_mismatch'}, `${r.method} ${r.template}`)
    assert.equal(res.headers.get(H), bob, 'the answer names the workspace it was answered for')
  }
  assert.equal(everything(w), before, 'nothing was written in either database')
  assert.deepEqual([...new Set(w.k.calls.slice(checkpointCalls))], ['read'], 'the checkpoint was only read, for the sign-in check')
  // The demonstrated cases, by name: none of them reached workspace B.
  const me = await w.as(BOB, 'GET', '/api/v1/me')
  assert.equal(me.body.workspace.register_reviewed_at, null)
  assert.deepEqual((await w.as(BOB, 'GET', '/api/v1/wallets')).body.wallets.map(x => x.label), ['Bob ops'])
  assert.deepEqual((await w.as(BOB, 'GET', '/api/v1/agents')).body.agents, [])
})

test('WB2. the same writes with the signed-in workspace stated go through, and answers carry it', async () => {
  const {w, bob} = await twoAccounts()
  const reviewed = await stale(w, BOB, 'PUT', '/api/v1/workspace/reviewed', bob)
  assert.equal(reviewed.status, 200, JSON.stringify(reviewed.body))
  assert.equal(reviewed.headers.get(H), bob)
  const made = await w.call('POST', '/api/v1/wallets', {token: await w.operatorJwt(BOB), body: {address: A1, label: 'Bob second'}, headers: {[H]: bob}})
  assert.equal(made.status, 200, JSON.stringify(made.body))
  const list = await stale(w, BOB, 'GET', '/api/v1/wallets', bob)
  assert.deepEqual(list.body.wallets.map(x => x.label).sort(), ['Bob ops', 'Bob second'])
  assert.equal(list.headers.get(H), bob)
})

test('WB3. a missing header is refused (428) on every operator route but /me, before any side effect; /me needs none', async () => {
  const {w, bob} = await twoAccounts()
  const me = await stale(w, BOB, 'GET', '/api/v1/me', undefined)
  assert.equal(me.status, 200)
  assert.equal(me.headers.get(H), bob, 'the answer names the workspace, so the dashboard can bind to it')
  const before = everything(w)
  for (const r of operatorRoutes().filter(r => !(r.method === 'GET' && r.template === '/api/v1/me'))) {
    const res = await stale(w, BOB, r.method, r.template, undefined)
    assert.equal(res.status, 428, `${r.method} ${r.template}: ${JSON.stringify(res.body)}`)
    assert.deepEqual(res.body, {error: 'workspace_required'})
    assert.equal(res.headers.get(H), bob)
  }
  assert.equal(everything(w), before, 'nothing was written in either database')
  const anon = await w.call('GET', '/api/v1/wallets', {bind: false})
  assert.equal(anon.status, 401, 'without a sign-in the answer is still 401, not 428')
})

test('WB4. a malformed or foreign-looking header is a mismatch, never a lookup', async () => {
  const {w, bob} = await twoAccounts()
  const before = everything(w)
  for (const stated of ['', 'wsp_', bob.toUpperCase(), 'wal_' + bob.slice(4), 'wsp_' + '0'.repeat(32), `${bob},${bob}`]) {
    const r = await stale(w, BOB, 'PUT', '/api/v1/workspace/reviewed', stated)
    assert.equal(r.status, 409, JSON.stringify(stated))
    assert.equal(r.body.error, 'workspace_mismatch')
  }
  assert.equal(everything(w), before)
})

test('WB5. without a valid sign-in the answer is 401, and a suspended system is 503: the binding is never checked first', async () => {
  const {w, alice} = await twoAccounts()
  const anon = await w.call('GET', '/api/v1/wallets', {headers: {[H]: alice}, bind: false})
  assert.equal(anon.status, 401)
  assert.equal(anon.headers.get(H), null, 'nothing is echoed before sign-in')
  const garbage = await w.call('GET', '/api/v1/wallets', {token: 'not.a.token', headers: {[H]: alice}, bind: false})
  assert.equal(garbage.status, 401)
  w.k.faults.down = true
  const suspended = await stale(w, BOB, 'GET', '/api/v1/wallets', alice)
  assert.equal(suspended.status, 503)
  assert.equal(suspended.body.error, 'auth_unavailable')
  assert.equal(suspended.headers.get(H), null)
  w.k.faults.down = false
})

test('WB6. deletion keeps its own body check as well as the binding', async () => {
  const {w, alice, bob} = await twoAccounts()
  const wrongBody = await w.call('POST', '/api/v1/workspace/delete', {token: await w.operatorJwt(BOB), body: {workspace_id: alice}, headers: {[H]: bob}})
  assert.equal(wrongBody.status, 400)
  const wrongHeader = await w.call('POST', '/api/v1/workspace/delete', {token: await w.operatorJwt(BOB), body: {workspace_id: bob}, headers: {[H]: alice}})
  assert.equal(wrongHeader.status, 409)
  assert.equal((await w.as(BOB, 'GET', '/api/v1/me')).status, 200, 'workspace B still exists')
})

test('WB7. agent REST ignores the header and is unchanged; agent answers carry no workspace echo', async () => {
  const {w, token} = await agentWorld()
  const plain = await call(w, token, '/api/v1/agent/coverage')
  assert.equal(plain.status, 200, JSON.stringify(plain.body))
  const withHeader = await w.call('GET', '/api/v1/agent/coverage', {token: await w.serviceJwt('svc-a.access'), bearer: token, headers: {[H]: 'wsp_' + '0'.repeat(32)}})
  assert.equal(withHeader.status, 200)
  assert.deepEqual(withHeader.body, plain.body)
  assert.equal(withHeader.headers.get(H), null)
})
