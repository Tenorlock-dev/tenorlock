// Workspace binding, dashboard side: a tab bound to one workspace never acts on, or shows, another. Against the real API with
// two synthetic accounts: the browser's sign-in switches from ALICE to BOB under a tab that loaded ALICE's workspace.
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { ALICE, BOB, ORIGIN, SHARED_ADDRESS, world } from './app-world.mjs'
import { ApiError, WORKSPACE_HEADER, createApi, messageFor } from '../app/src/lib/api.ts'
import { ENDED_TEXT, INTERRUPTED_CHANGED_TEXT, endLife, guardApi, isWorkspaceMismatch, newLife } from '../app/src/lib/session.ts'

const src = path => readFileSync(new URL(`../app/src/${path}`, import.meta.url), 'utf8')

// The browser's fetch, answered by the real API, keeping the response headers. `as.who` is the account the browser
// is signed in to when a request leaves; `strip` drops the request's workspace header (a stand-in for anything that
// loses it on the way), so the answer's own workspace is all that protects the tab.
function browser(w) {
  const as = {who: ALICE, strip: false}
  const sent = []
  const held = []
  const hold = {match: () => false}
  async function fetchFn(path, init) {
    const headers = {...init.headers}
    sent.push({method: init.method, path: path.split('?')[0], workspace: headers[WORKSPACE_HEADER] ?? null})
    if (hold.match(init.method, path)) await new Promise(r => held.push(r))
    if (as.strip) delete headers[WORKSPACE_HEADER]
    if (init.method !== 'GET') headers.origin = ORIGIN
    headers['cf-access-jwt-assertion'] = await w.operatorJwt(as.who)
    const r = await w.call(init.method, path, {headers, raw: init.body, bind: false})   // only what the dashboard itself sends
    return new Response(JSON.stringify(r.body), {status: r.status, headers: r.headers})
  }
  return {as, sent, hold, release: () => held.splice(0).forEach(r => r()), fetchFn}
}
// A tab: the guarded client, bound to the workspace its first /me names, as the store wires it.
async function tab(w) {
  const b = browser(w)
  const life = newLife()
  const ends = []
  let bound = null
  const api = guardApi(createApi(b.fetchFn, () => bound), life, (reason, others) => { ends.push(reason); endLife(life, reason, others) })
  const me = await api.get('/api/v1/me')
  bound = me.workspace.id
  return {b, life, ends, api, workspace: bound}
}
async function setupTwo() {
  const w = world()
  const bob = (await w.as(BOB, 'GET', '/api/v1/me')).body.workspace.id
  await w.as(BOB, 'POST', '/api/v1/wallets', {address: '0x1111111111111111111111111111111111111111', label: 'Bob ops'})
  await w.as(ALICE, 'POST', '/api/v1/wallets', {address: SHARED_ADDRESS, label: 'Alice treasury'})
  const bobState = async () => {
    const me = (await w.as(BOB, 'GET', '/api/v1/me')).body.workspace
    return {reviewed: me.register_reviewed_at, version: me.ledger_version,
      wallets: (await w.as(BOB, 'GET', '/api/v1/wallets')).body.wallets.map(x => x.label),
      agents: (await w.as(BOB, 'GET', '/api/v1/agents')).body.agents.length}
  }
  return {w, bob, bobState}
}
const rejectsMismatch = (promise, what) => assert.rejects(promise, e => isWorkspaceMismatch(e) && e.status === 409, what)

test('B1. the first /me goes out unbound; every later request states the workspace it fixed', async () => {
  const {w} = await setupTwo()
  const t = await tab(w)
  await t.api.get('/api/v1/wallets')
  await t.api.put('/api/v1/workspace/reviewed', {})
  assert.deepEqual(t.b.sent.map(s => s.workspace), [null, t.workspace, t.workspace])
})

test('B2. after the browser signs in as another account, writes from the stale tab are refused and the session ends as changed', async () => {
  const {w, bobState} = await setupTwo()
  const before = await bobState()
  for (const [method, path, body] of [['put', '/api/v1/workspace/reviewed', {}], ['post', '/api/v1/wallets', {address: '0x2222222222222222222222222222222222222222', label: 'typed in tab A'}],
    ['post', '/api/v1/agents', {name: 'agent from tab A'}], ['post', '/api/v1/obligations', {}]]) {
    const t = await tab(w)
    t.b.as.who = BOB
    await rejectsMismatch(t.api[method](path, body), `${method} ${path}`)
    assert.deepEqual(t.ends, ['changed'], `${method} ${path}`)
    assert.equal(t.life.ended, 'changed')
  }
  assert.deepEqual(await bobState(), before, "nothing reached Bob's workspace")
})

test('B3. a read sent for one workspace and answered after the switch is never delivered', async () => {
  const {w} = await setupTwo()
  const t = await tab(w)
  t.b.hold.match = (method, path) => path.startsWith('/api/v1/wallets')
  const pending = t.api.get('/api/v1/wallets')
  await new Promise(r => setImmediate(r))
  t.b.as.who = BOB
  t.b.release()
  await rejectsMismatch(pending, 'the read is refused, not answered with the other workspace')
  assert.equal(t.life.ended, 'changed')
  await assert.rejects(t.api.get('/api/v1/wallets'), e => e instanceof ApiError && e.code === 'session_ended', 'nothing is sent once ended')
})

test('B4. an answer for another workspace is dropped even if the request lost its header', async () => {
  const {w} = await setupTwo()
  const t = await tab(w)
  t.b.as.who = BOB
  t.b.as.strip = true   // the header is lost on the way: the server refuses it (428), and its answer names Bob's workspace
  let delivered = null
  await rejectsMismatch(t.api.get('/api/v1/wallets').then(v => { delivered = v }), 'the answer is not delivered')
  assert.equal(delivered, null)
  assert.equal(t.life.ended, 'changed')
})

test('B5. a write in flight when the session changes is reported with the changed wording', async () => {
  const {w} = await setupTwo()
  const t = await tab(w)
  t.b.hold.match = method => method === 'PUT'
  const write = t.api.put('/api/v1/workspace/reviewed', {}).catch(e => e)
  await new Promise(r => setImmediate(r))
  t.b.as.who = BOB
  await rejectsMismatch(t.api.get('/api/v1/wallets'))
  assert.equal(t.life.interruptedWrite, true)
  t.b.release()
  const outcome = await write
  assert.equal(outcome.code, 'session_ended', 'its answer is never shown')
  assert.match(INTERRUPTED_CHANGED_TEXT, /never applied to the one this browser is signed in to now/)
  assert.match(src('App.vue'), /screen === 'changed' \? INTERRUPTED_CHANGED_TEXT : INTERRUPTED_TEXT/)
})

test('B6. the deletion goes out bound: from a stale tab it is refused, nothing is deleted, and the store ends the session as changed', async () => {
  const {w, bob} = await setupTwo()
  const t = await tab(w)
  const unguarded = createApi(t.b.fetchFn, () => t.workspace)
  t.b.as.who = BOB
  await rejectsMismatch(unguarded.post('/api/v1/workspace/delete', {workspace_id: bob}), 'even naming the signed-in workspace in the body')
  assert.equal((await w.as(BOB, 'GET', '/api/v1/me')).status, 200, "Bob's workspace still exists")
  const store = src('store.ts')
  assert.match(store, /else if \(isWorkspaceMismatch\(error\)\) endSession\('changed', 0\)/, 'a refused deletion ends the session as changed, not as uncertain')
  const order = store.indexOf("isWorkspaceMismatch(error)) endSession('changed'"), uncertain = store.indexOf('state.deletionUncertain = true')
  assert.ok(order > 0 && order < uncertain, 'the mismatch is handled before the uncertain-deletion branch')
})

test('B7. the same tab keeps working while the browser stays on its own account; the message for a stray mismatch is plain', async () => {
  const {w} = await setupTwo()
  const t = await tab(w)
  assert.equal((await t.api.get('/api/v1/wallets')).wallets[0].label, 'Alice treasury')
  await t.api.put('/api/v1/workspace/reviewed', {})
  assert.equal(t.life.ended, '')
  assert.match(messageFor(new ApiError(409, 'workspace_mismatch')), /Nothing was changed/)
  assert.ok(ENDED_TEXT.changed.title)
})
