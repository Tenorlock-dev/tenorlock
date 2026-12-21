// An ended sign-in at the edge. Access answers a request without a valid sign-in with a redirect to its login page,
// so it never reaches the app and never becomes the app's 401. The dashboard does not follow redirects: an
// unfollowed redirect ends the session as signed out, and a success answer that is not the app's JSON (an HTML page
// served in its place) ends it as "unverified", which shows nothing private and claims no sign-out. A lost
// connection, a scope refusal and server errors still leave the session open, as before.
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { ALICE, ORIGIN, world } from './app-world.mjs'
import { ApiError, EDGE_SIGNIN, SIGNIN_UNVERIFIED, createApi, messageFor } from '../app/src/lib/api.ts'
import { ENDED_TEXT, endLife, guardApi, isSessionEnded, newLife, screenFor } from '../app/src/lib/session.ts'
import { classify } from '../app/src/lib/pending.ts'

// The tests below load the dashboard store, which needs Vue. Without `npm ci` they skip, like the MCP tests.
let vueSkip = false
try { await import('vue') } catch { vueSkip = 'Vue not installed (run npm ci)' }

const JSON_HEADERS = {'content-type': 'application/json'}
// What a browser hands back for an unfollowed redirect: an opaque answer with status 0 and no readable body.
const opaqueRedirect = () => ({type: 'opaqueredirect', status: 0, ok: false, headers: new Headers(), json: async () => { throw new TypeError('opaque') }})
const LOGIN_PAGE = '<!doctype html><html><body>Sign in</body></html>'

// The edge in front of the real API: `mode` decides what it answers instead of passing the request on.
function edge(w) {
  const e = {mode: 'pass', sent: [], inits: []}
  e.fetchFn = async (path, init) => {
    e.sent.push(`${init.method} ${path.split('?')[0]}`)
    e.inits.push(init)
    switch (e.mode) {
      case 'redirect': return opaqueRedirect()
      case 'redirect-3xx': return new Response(LOGIN_PAGE, {status: 302, headers: {location: 'https://team.example/cdn-cgi/access/login'}})
      case 'html200': return new Response(LOGIN_PAGE, {status: 200, headers: {'content-type': 'text/html'}})
      case 'network': throw new TypeError('Failed to fetch')
      case 'e403': return new Response(JSON.stringify({error: 'forbidden_scope'}), {status: 403, headers: JSON_HEADERS})
      case 'e502html': return new Response('<html>502 Bad gateway</html>', {status: 502, headers: {'content-type': 'text/html'}})
      case 'e503': return new Response(JSON.stringify({error: 'storage_unavailable'}), {status: 503, headers: JSON_HEADERS})
    }
    const headers = {...init.headers, 'cf-access-jwt-assertion': await w.operatorJwt(ALICE)}
    if (init.method !== 'GET') headers.origin = ORIGIN
    const r = await w.call(init.method, path, {headers, raw: init.body})
    return new Response(JSON.stringify(r.body), {status: r.status, headers: JSON_HEADERS})
  }
  return e
}
function session(w = world()) {
  const e = edge(w)
  const life = newLife()
  const ends = []
  const api = guardApi(createApi(e.fetchFn), life, (reason, others) => { ends.push(reason); endLife(life, reason, others) })
  return {e, life, ends, api}
}

test('R1. every request is sent without following redirects', async () => {
  const s = session()
  await s.api.get('/api/v1/me')
  await s.api.put('/api/v1/workspace/reviewed', {})
  assert.deepEqual(s.e.inits.map(i => i.redirect), ['manual', 'manual'])
})

test('R2. an edge redirect (browser opaque answer, or a passed-through 3xx) ends the session as signed out', async () => {
  for (const mode of ['redirect', 'redirect-3xx']) {
    const s = session()
    await s.api.get('/api/v1/me')
    s.e.mode = mode
    const error = await s.api.get('/api/v1/wallets').catch(e => e)
    assert.ok(error instanceof ApiError, mode)
    assert.deepEqual([error.status, error.code, error.reason], [401, 'unauthenticated', EDGE_SIGNIN], mode)
    assert.deepEqual([s.life.ended, s.ends], ['signed_out', ['signed_out']], mode)
    assert.equal(screenFor({loaded: true, ended: s.life.ended, me: null}), 'signed_out')
    assert.ok(isSessionEnded(await s.api.get('/api/v1/coverage').catch(e => e)), `${mode}: nothing is sent after the end`)
    assert.equal(s.e.sent.filter(r => r.startsWith('GET /api/v1/coverage')).length, 0)
  }
})

test('R3. a write redirected at the edge was refused, not lost: the dialog says so and no interrupted write is reported', async () => {
  const s = session()
  await s.api.get('/api/v1/me')
  s.e.mode = 'redirect'
  const error = await s.api.put('/api/v1/workspace/reviewed', {}).catch(e => e)
  assert.equal(classify(error).kind, 'signed_out')
  assert.equal(s.life.ended, 'signed_out')
  assert.equal(s.life.interruptedWrite, false)
})

test('R4. a success answer that is not the app\'s JSON ends the session as unverified, without claiming a sign-out', async () => {
  const s = session()
  await s.api.get('/api/v1/me')
  s.e.mode = 'html200'
  const error = await s.api.get('/api/v1/wallets').catch(e => e)
  assert.equal(error.code, SIGNIN_UNVERIFIED)
  assert.equal(s.life.ended, 'unverified')
  assert.equal(screenFor({loaded: true, ended: s.life.ended, me: null}), 'unverified')
  const text = [ENDED_TEXT.unverified.title, ...ENDED_TEXT.unverified.body].join(' ')
  assert.match(text, /could not be confirmed/)
  assert.match(text, /Nothing from the workspace is shown/)
  assert.doesNotMatch(text, /signed out|has ended\./i, 'it does not claim a confirmed sign-out')
  assert.match(messageFor(error), /could not be confirmed/)
})

test('R5. a write answered with such a page may or may not have been applied, so it is reported as interrupted', async () => {
  const s = session()
  await s.api.get('/api/v1/me')
  s.e.mode = 'html200'
  const error = await s.api.put('/api/v1/workspace/reviewed', {}).catch(e => e)
  assert.equal(classify(error).kind, 'uncertain')
  assert.deepEqual([s.life.ended, s.life.interruptedWrite], ['unverified', true])
})

test('R6. negative controls: a lost connection, a scope refusal and server errors leave the session open', async () => {
  const expected = {network: [0, 'network'], e403: [403, 'forbidden_scope'], e502html: [502, 'unexpected_response'], e503: [503, 'storage_unavailable']}
  for (const [mode, [status, code]] of Object.entries(expected)) {
    const s = session()
    await s.api.get('/api/v1/me')
    s.e.mode = mode
    const error = await s.api.get('/api/v1/wallets').catch(e => e)
    assert.deepEqual([error.status, error.code], [status, code], mode)
    assert.deepEqual([s.life.ended, s.ends], ['', []], `${mode} does not end the session`)
    s.e.mode = 'pass'
    assert.ok((await s.api.get('/api/v1/wallets')).wallets, `${mode}: the session works again afterwards`)
  }
})

test('R7. an answer that arrives after an edge redirect ended the session is never delivered', async () => {
  const s = session()
  await s.api.get('/api/v1/me')
  let release
  const gate = new Promise(r => { release = r })
  const base = s.e.fetchFn
  s.e.fetchFn = async (path, init) => { if (path.startsWith('/api/v1/obligations')) await gate; return base(path, init) }
  const late = s.api.get('/api/v1/obligations').catch(e => e)
  await new Promise(r => setImmediate(r))
  s.e.mode = 'redirect'
  await s.api.get('/api/v1/me').catch(() => null)
  s.e.mode = 'pass'
  release()
  assert.ok(isSessionEnded(await late), 'the held answer is dropped')
})

test('R8. the app itself never redirects an API path, so an unfollowed redirect can only come from the edge', async () => {
  const w = world()
  const headers = {'cf-access-jwt-assertion': await w.operatorJwt(ALICE)}
  for (const [method, path] of [['GET', '/api/v1/me'], ['GET', '/api/v1/wallets'], ['GET', '/api/v1/unknown'], ['GET', '/api/v1'], ['POST', '/api/v1/wallets'], ['GET', '/mcp']]) {
    const r = await w.call(method, path, {headers: method === 'GET' ? headers : {...headers, origin: ORIGIN}, raw: method === 'GET' ? undefined : '{}'})
    assert.ok(r.status < 300 || r.status >= 400, `${method} ${path} answered ${r.status}`)
  }
  const sources = readdirSync(new URL('../src/app/', import.meta.url)).filter(f => f.endsWith('.ts'))
    .map(f => readFileSync(new URL(`../src/app/${f}`, import.meta.url), 'utf8')).join('\n')
  assert.doesNotMatch(sources, /Response\.redirect\(|status: 30[1278]|, 30[1278]\)/, 'no redirect is written in the app code')
})

test('R9. a deletion answered by an edge page is unconfirmed, and the page shows nothing private', {skip: vueSkip}, async () => {
  globalThis.fetch = async (path) => path === '/api/v1/me'
    ? new Response(JSON.stringify({operator: {id: 'op_1', email: 'alice@synthetic.example'}, workspace: {id: 'wsp_1'}}), {headers: JSON_HEADERS})
    : new Response(LOGIN_PAGE, {status: 200, headers: {'content-type': 'text/html'}})
  const store = await import(`../app/src/store.ts?r9=${Date.now()}`)
  await store.loadMe()
  assert.ok(await store.deleteWorkspace('wsp_1') === false)
  assert.deepEqual([store.state.ended, store.state.deletionUncertain, store.state.me], ['unverified', true, null])
})

test('R10. a first load that meets an edge redirect shows the signed-out panel, not "could not be loaded"', {skip: vueSkip}, async () => {
  globalThis.fetch = async () => opaqueRedirect()
  const store = await import(`../app/src/store.ts?r10=${Date.now()}`)
  await store.loadMe()
  assert.equal(screenFor({loaded: true, ended: store.state.ended, me: store.state.me}), 'signed_out')
})
