// The G2a Access stand-in's edge decision (scripts/g2a-local.mjs), without starting any Worker.
import test from 'node:test'
import assert from 'node:assert/strict'
import { edgeDecision, makeTokens, OPERATORS, LOGIN_HOST, TEAM, AUD } from '../scripts/g2a-local.mjs'
import { classify } from '../scripts/g2a-probe.mjs'

const state = () => ({tokens: makeTokens(), sessions: new Map([['s-a', OPERATORS.A]])})
const svc = t => ({'cf-access-client-id': t.id, 'cf-access-client-secret': t.secret})

test('GL1. no session and no token: 302 to the team login, whatever else the request carries', () => {
  const s = state()
  for (const headers of [{}, {'cf-access-jwt-assertion': 'e30.e30.x'}, {authorization: 'Bearer tlk_agt_x'}, {cookie: 'CF_Authorization=unknown'}]) {
    const d = edgeDecision({url: '/api/v1/me', headers: {host: '127.0.0.1:8820', ...headers}}, s)
    assert.equal(d.action, 'redirect')
    assert.equal(new URL(d.location).hostname, LOGIN_HOST)
    assert.equal(new URL(d.location).pathname, '/cdn-cgi/access/login/127.0.0.1')
    // The probe accepts it as positive evidence of Access.
    assert.deepEqual(classify(new Response(null, {status: 302, headers: {location: d.location}}), '', 'http://127.0.0.1:8820', {team: TEAM}).evidence, 'login-redirect')
  }
})

test('GL2. a valid enabled token is forwarded as a service identity: common_name is the client ID, sub empty, no email', () => {
  const s = state()
  for (const x of ['A', 'B']) {
    const d = edgeDecision({url: '/mcp', headers: svc(s.tokens[x])}, s)
    assert.deepEqual(d, {action: 'forward', claims: {sub: '', common_name: s.tokens[x].id, type: 'app'}})
  }
  assert.notEqual(s.tokens.A.id, s.tokens.B.id)
  assert.match(s.tokens.A.id, /^[0-9a-f]{32}\.access$/)
})

test('GL3. a wrong secret, a crossed id and secret, half a token, or a disabled token is refused at the edge (401)', () => {
  const s = state()
  const {A, B} = s.tokens
  const deny = {'content-type': 'text/html', 'cf-access-domain': '127.0.0.1', 'cf-access-aud': AUD}
  for (const headers of [{'cf-access-client-id': A.id, 'cf-access-client-secret': 'wrong'}, {'cf-access-client-id': A.id, 'cf-access-client-secret': B.secret},
      {'cf-access-client-id': A.id}, {'cf-access-client-secret': A.secret}])
    assert.deepEqual(edgeDecision({url: '/', headers}, s), {action: 'deny', status: 401, headers: deny})
  s.tokens.B.enabled = false
  const d = edgeDecision({url: '/', headers: svc(B)}, s)
  assert.deepEqual(d, {action: 'deny', status: 401, headers: deny})
  assert.equal(classify(new Response('<html>', {status: d.status, headers: d.headers}), '<html>', 'http://127.0.0.1:8820', {team: TEAM}).evidence, 'access-denial')
  assert.equal(edgeDecision({url: '/', headers: svc(A)}, s).action, 'forward')
  s.tokens.B.enabled = true
  assert.equal(edgeDecision({url: '/', headers: svc(B)}, s).action, 'forward')
})

test('GL4. a session cookie is forwarded as that operator; token headers take precedence over a session', () => {
  const s = state()
  assert.deepEqual(edgeDecision({url: '/', headers: {cookie: 'x=1; CF_Authorization=s-a'}}, s), {action: 'forward', claims: {sub: OPERATORS.A.sub, email: OPERATORS.A.email, type: 'app'}})
  assert.equal(edgeDecision({url: '/', headers: {cookie: 'CF_Authorization=s-a', 'cf-access-client-id': 'x', 'cf-access-client-secret': 'y'}}, s).action, 'deny')
})
