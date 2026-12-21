// The dashboard session's lifecycle, against the real API. A rejected sign-in (401) on any request ends the session;
// a scope refusal (403), a sign-in check that cannot run (503) or a lost connection does not. Once a session ends,
// no answer from it is delivered, whether it was in flight or sent later; a confirmed deletion replaces any other
// end; a change of signed-in account is recognised from /me. The page then shows one dedicated state, without the
// workspace's details, navigation, sign-out link, checklist, summary or workspace actions.
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { ALICE, BOB, ORIGIN, world } from './app-world.mjs'
import { clearJwksCache } from '../src/app/access.ts'
import { ApiError, createApi } from '../app/src/lib/api.ts'
import { ENDED_TEXT, INTERRUPTED_TEXT, RECHECK_MS, SESSION_ENDED, UNAVAILABLE_TEXT, endLife, guardApi, identityOf, isSessionEnded,
  newLife, sameIdentity, screenFor, shouldRecheck } from '../app/src/lib/session.ts'

const src = path => readFileSync(new URL(`../app/src/${path}`, import.meta.url), 'utf8')

// The browser's fetch, answered by the real API. `as.who` is the account the stand-in signs in (null: no
// assertion at all, as when the sign-in has ended); `hold` delays chosen requests until released.
function browser(w) {
  const as = {who: ALICE, service: null}
  const sent = []
  const held = []
  const hold = {match: () => false}
  async function fetchFn(path, init) {
    sent.push(`${init.method} ${path.split('?')[0]}`)
    if (hold.match(init.method, path)) await new Promise(r => held.push(r))
    const headers = {...init.headers}
    if (init.method !== 'GET') headers.origin = ORIGIN
    if (as.service) headers['cf-access-jwt-assertion'] = await w.serviceJwt(as.service)
    else if (as.who) headers['cf-access-jwt-assertion'] = await w.operatorJwt(as.who)
    const r = await w.call(init.method, path, {headers, raw: init.body})
    return new Response(JSON.stringify(r.body), {status: r.status, headers: {'content-type': 'application/json'}})
  }
  return {as, sent, hold, release: () => held.splice(0).forEach(r => r()), fetchFn}
}
function session(w) {
  const b = browser(w)
  const life = newLife()
  const ends = []
  const api = guardApi(createApi(b.fetchFn), life, (reason, others) => { ends.push(reason); endLife(life, reason, others) })
  return {...b, life, ends, api}
}
const tick = () => new Promise(r => setImmediate(r))

test('L1 a 401 from any request ends the session, and the 401 itself is passed on', async () => {
  for (const [method, path, body] of [['get', '/api/v1/coverage'], ['get', '/api/v1/schedule'], ['put', '/api/v1/workspace/reviewed', {}],
    ['post', '/api/v1/wallets', {address: '0x00000000000000000000000000000000000000aa'}]]) {
    const s = session(world())
    assert.equal((await s.api.get('/api/v1/me')).operator.email, ALICE.email)
    s.as.who = null
    const error = await s.api[method](path, body).catch(e => e)
    assert.ok(error instanceof ApiError && error.status === 401 && error.code === 'unauthenticated', `${method} ${path}`)
    assert.equal(s.life.ended, 'signed_out')
    assert.equal(s.life.interruptedWrite, false, 'the refused write itself was not applied, so nothing is in doubt')
  }
})

test('L2 a scope refusal, an unavailable sign-in check and a lost connection leave the session open', async () => {
  const w = world()
  const s = session(w)
  await s.api.get('/api/v1/me')
  s.as.service = 'svc-unbound.access'                       // a service identity on an operator route: 403
  const scope = await s.api.get('/api/v1/me').catch(e => e)
  assert.equal(scope.status, 403)
  assert.equal(scope.code, 'forbidden_scope')
  s.as.service = null
  w.jwksCalls.fail = true                                   // the sign-in keys cannot be fetched: 503
  clearJwksCache()
  const outage = await s.api.get('/api/v1/me').catch(e => e)
  assert.equal(outage.status, 503)
  assert.equal(outage.code, 'auth_unavailable')
  w.jwksCalls.fail = false
  const lost = guardApi(createApi(async () => { throw new TypeError('offline') }), s.life, () => assert.fail('a lost connection is not a sign-out'))
  assert.equal((await lost.get('/api/v1/me').catch(e => e)).code, 'network')
  assert.equal(s.life.ended, '')
  w.advance(10 * 60_000)                                    // past the failure backoff for the sign-in keys
  assert.equal((await s.api.get('/api/v1/me')).operator.email, ALICE.email, 'the session still works')
})

test('L3 an answer that arrives after the session ended is never delivered, and nothing is sent after the end', async () => {
  const s = session(world())
  await s.api.get('/api/v1/me')
  s.hold.match = (method, path) => path === '/api/v1/obligations'
  const slow = s.api.get('/api/v1/obligations').catch(e => e)
  await tick()
  s.as.who = null
  await s.api.get('/api/v1/coverage').catch(() => null)     // refused: the session ends
  s.as.who = ALICE                                          // the held read is answered with data, too late
  s.release()
  const late = await slow
  assert.ok(isSessionEnded(late), 'the late answer is dropped, not stored')
  const before = s.sent.length
  assert.ok(isSessionEnded(await s.api.get('/api/v1/wallets').catch(e => e)))
  assert.ok(isSessionEnded(await s.api.post('/api/v1/wallets', {address: '0x00000000000000000000000000000000000000ab'}).catch(e => e)))
  assert.equal(s.sent.length, before, 'no request leaves an ended session')
  assert.equal(SESSION_ENDED, 'session_ended')
})

test('L4 a write still waiting when the session ends is reported as possibly applied', async () => {
  const s = session(world())
  await s.api.get('/api/v1/me')
  s.hold.match = method => method === 'PUT'
  const write = s.api.put('/api/v1/workspace/reviewed', {}).catch(e => e)
  await tick()
  s.as.who = null
  await s.api.get('/api/v1/coverage').catch(() => null)
  assert.equal(s.life.ended, 'signed_out')
  assert.equal(s.life.interruptedWrite, true)
  s.as.who = ALICE
  s.release()
  assert.ok(isSessionEnded(await write), 'its answer is not shown either')
  assert.equal(s.life.writesInFlight, 0)
})

test('L5 a confirmed deletion ends the session as deleted, replacing a sign-out that raced it, and the workspace stays gone', async () => {
  const w = world()
  const s = session(w)
  const me = await s.api.get('/api/v1/me')
  assert.equal(endLife(s.life, 'signed_out', 0), true)
  assert.equal(endLife(s.life, 'deleted', 0), true, 'deletion wins over a sign-out')
  assert.equal(endLife(s.life, 'signed_out', 0), false, 'and nothing replaces it')
  assert.equal(endLife(s.life, 'changed', 0), false)
  assert.equal(s.life.ended, 'deleted')
  // The real deletion, then a fresh session for the same account: refused, so nothing of the old workspace returns.
  assert.equal((await w.as(ALICE, 'POST', '/api/v1/workspace/delete', {workspace_id: me.workspace.id})).status, 200)
  const again = session(w)
  const refused = await again.api.get('/api/v1/me').catch(e => e)
  assert.equal(refused.status, 401)
  assert.equal(again.life.ended, 'signed_out')
})

test('L6 a change of signed-in account is recognised from /me, and a repeat sign-in starts clean', async () => {
  const w = world()
  const s = session(w)
  const first = identityOf(await s.api.get('/api/v1/me'))
  assert.equal(sameIdentity(first, identityOf(await s.api.get('/api/v1/me'))), true)
  s.as.who = BOB
  const bob = identityOf(await s.api.get('/api/v1/me'))
  assert.equal(sameIdentity(first, bob), false)
  assert.notEqual(first.workspace, bob.workspace)
  assert.equal(endLife(s.life, 'changed', 0), true)
  assert.ok(isSessionEnded(await s.api.get('/api/v1/me').catch(e => e)))
  // Signing in again is a new page and a new session: nothing carries over from the ended one.
  const fresh = session(w)
  fresh.as.who = ALICE
  assert.equal(fresh.life.ended, '')
  assert.equal(sameIdentity(first, identityOf(await fresh.api.get('/api/v1/me'))), true)
})

test('L7 the screen: an ended session always wins, and a failed first load is not called a sign-out', () => {
  assert.equal(screenFor({loaded: false, ended: '', me: null}), 'checking')
  assert.equal(screenFor({loaded: true, ended: '', me: null}), 'unavailable')
  assert.equal(screenFor({loaded: true, ended: '', me: {}}), 'dashboard')
  for (const e of ['signed_out', 'deleted', 'changed']) {
    assert.equal(screenFor({loaded: true, ended: e, me: {}}), e)
    assert.equal(screenFor({loaded: false, ended: e, me: null}), e)
  }
  assert.equal(shouldRecheck(RECHECK_MS, 0), true)
  assert.equal(shouldRecheck(RECHECK_MS - 1, 0), false)
  const copy = JSON.stringify([ENDED_TEXT, INTERRUPTED_TEXT, UNAVAILABLE_TEXT])
  assert.doesNotMatch(copy, /\u2014/)
  assert.doesNotMatch(ENDED_TEXT.deleted.body.join(' '), /sign in again/i, 'a deleted workspace offers no way back in')
  assert.equal(ENDED_TEXT.deleted.action, null)
})

test('L8 the dashboard is wired to the lifecycle', () => {
  const store = src('store.ts'), app = src('App.vue'), ws = src('views/WorkspaceView.vue'), setup = src('setup.ts')
  assert.match(store, /const client = createApi\(\(input, init\) => fetch\(input, init\), \(\) => identity\?\.workspace \?\? null\)\nexport const api = guardApi\(client, state, endSession\)/, 'every dashboard request goes through the guard, bound to the session workspace')
  assert.equal(store.match(/client\./g)?.length, 1, 'only the deletion bypasses the guard')
  assert.match(store, /sameIdentity\(/, '/me is compared with the session it started')
  assert.doesNotMatch(store, /status === 401\) state\.signedOut = true/, 'no second, partial 401 check in run()')
  assert.match(app, /screen === 'dashboard'/)
  assert.match(app, /<header[\s\S]*v-if="screen === 'dashboard'"[\s\S]*Sign out[\s\S]*<\/header>/, 'email and sign-out only while the dashboard is shown')
  assert.match(app, /<nav v-if="screen === 'dashboard'"/)
  assert.doesNotMatch(app, /You are not signed in, or this account is not invited/, 'one signed-out message, from the panel')
  assert.match(app, /visibilitychange/)
  assert.match(app, /v-if="\(state\.error \|\| state\.uncertain && screen === 'dashboard'\) && screen !== 'signed_out'"/, 'no error line repeats the signed-out panel')
  assert.match(ws, /deleteWorkspace\(/)
  assert.match(setup, /watch\(\(\) => state\.ended, ended => \{ if \(ended\) clearSetup\(\) \}\)/)
})
