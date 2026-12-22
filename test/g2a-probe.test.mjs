// G2a probe (scripts/g2a-probe.mjs) against a local stand-in for Access and the app on 127.0.0.1. Synthetic
// values only; nothing leaves the machine.
import test from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import { mkdtempSync, readFileSync, appendFileSync, statSync, chmodSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomBytes } from 'node:crypto'
import { run, initJournal, Journal, parseJournal, checkOrigin, transport, classify, liveObservation, redactor, unknownBearer, Stop, CAP, PER_MINUTE, SHAPES, mcpInitialized } from '../scripts/g2a-probe.mjs'
import { MCP_CLIENT, without } from './packages.mjs'

// PR5 and PR6 reach the bound stage, which runs the MCP SDK flow. With nothing installed they skip
// (test/packages.mjs); the order rules, checked before anything is sent, still run in PR7.
const skip = without(MCP_CLIENT)
const ROOT = new URL('..', import.meta.url).pathname.replace(/\/$/, '')
const APPROVED = {version: 1, account_id: '0'.repeat(31) + '1', staging_host: 'staging.synthetic.example', d1: {}}
const hex = n => randomBytes(n).toString('hex')
const APP_HEADERS = {'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer'}

// The synthetic world: two service tokens, agents A, B, R (revocation) and G (grant removal), wallets.
function world() {
  const svc = x => ({id: `${hex(16)}.access`, secret: `cfast_${hex(20)}`, enabled: true, name: x})
  const w = {svc: {A: svc('A'), B: svc('B')}, bindings: new Map(), agents: new Map(), wallets: {A: `wal_${hex(16)}`, G: `wal_${hex(16)}`}, crossAccept: false, status: null}
  const agent = (name, ws, wallets) => { const b = unknownBearer(); w.agents.set(b, {name, ws, revoked: false, wallets: new Set(wallets)}); return b }
  w.bearer = {A: agent('A', 'wsA', [w.wallets.A]), B: agent('B', 'wsB', []), R: agent('R', 'wsA', []), G: agent('G', 'wsA', [w.wallets.G])}
  w.env = {TLK_SVC_A_ID: w.svc.A.id, TLK_SVC_A_SECRET: w.svc.A.secret, TLK_SVC_B_ID: w.svc.B.id, TLK_SVC_B_SECRET: w.svc.B.secret,
    TLK_BEARER_A: w.bearer.A, TLK_BEARER_B: w.bearer.B, TLK_BEARER_R: w.bearer.R, TLK_BEARER_G: w.bearer.G, TLK_WALLET_A: w.wallets.A, TLK_WALLET_G: w.wallets.G,
    TLK_ACCESS_TEAM: TEAM}
  // A per-request override, to reproduce answers that only look like the edge or the app (finding tests).
  w.override = null
  w.bind = x => w.bindings.set(w.svc[x].id, x === 'A' ? 'wsA' : 'wsB')
  return w
}

// Access in front of the app: no service token and no session is a redirect to the team's login for this host;
// a token that is unknown or disabled is a 403 HTML page carrying cf-access-domain and cf-access-aud (strict mode).
// Past the edge, the app's own rules (bindings, bearers, grants, CSRF), with route-shaped bodies.
const TEAM = 'synthetic-team'
const url0 = req => new URL(req.url, 'http://x').pathname
const loginFor = (host, path) => `https://${TEAM}.cloudflareaccess.com/cdn-cgi/access/login/${host}?kid=aud-synthetic&redirect_url=${encodeURIComponent(path)}`
const denyHeaders = host => ({'content-type': 'text/html', 'cf-access-domain': host, 'cf-access-aud': 'aud-synthetic'})
function standIn(w) {
  const appJson = (res, status, body) => { res.writeHead(status, APP_HEADERS); res.end(JSON.stringify(body)) }
  return http.createServer(async (req, res) => {
    let body = ''
    for await (const chunk of req) body += chunk
    if (w.status) { res.writeHead(w.status, {'content-type': 'text/plain'}); return res.end('stand-in failure') }
    const id = req.headers['cf-access-client-id'], secret = req.headers['cf-access-client-secret']
    const host = req.headers.host.split(':')[0]
    if (w.override) { const o = w.override(req, {id}); if (o) { res.writeHead(o.status, o.headers ?? {}); return res.end(o.body ?? '') } }
    const token = Object.values(w.svc).find(t => t.id === id && t.secret === secret)
    if (url0(req) === '/redirect-me') { res.writeHead(302, {location: '/followed'}); return res.end() }
    if (url0(req) === '/followed') { w.followed = (w.followed ?? 0) + 1; res.writeHead(200); return res.end() }
    if (!id) { res.writeHead(302, {location: loginFor(host, req.url)}); return res.end() }
    if (!token || !token.enabled) { res.writeHead(403, denyHeaders(host)); return res.end('<html>Forbidden</html>') }
    const url = new URL(req.url, 'http://x')
    if (url.pathname === '/') { res.writeHead(200, {'content-type': 'text/html'}); return res.end('<html></html>') }
    const bearer = (req.headers.authorization ?? '').replace(/^Bearer /, '')
    const ws = w.bindings.get(token.id)
    const agent = w.agents.get(bearer)
    if (url.pathname === '/mcp') {
      if (req.method !== 'POST') return appJson(res, 405, {error: 'method_not_allowed'})
      if (req.headers.origin !== undefined) return appJson(res, 403, {error: 'csrf_rejected'})
      if (!ws || !agent || agent.revoked || (agent.ws !== ws && !w.crossAccept)) return appJson(res, 401, {error: 'unauthenticated'})
      if (!(req.headers.accept ?? '').includes('text/event-stream') || !(req.headers.accept ?? '').includes('application/json')) return appJson(res, 406, {error: 'not_acceptable'})
      const msg = JSON.parse(body)
      if (msg.id === undefined) { const {['content-type']: _, ...h} = APP_HEADERS; res.writeHead(202, h); return res.end() }
      const result = msg.method === 'initialize' ? {protocolVersion: msg.params.protocolVersion, capabilities: {tools: {}}, serverInfo: {name: 'stand-in', version: '0'}}
        : msg.method === 'tools/list' ? {tools: [{name: 'get_balances', inputSchema: {type: 'object'}}]}
        : msg.method === 'tools/call' ? {content: [{type: 'text', text: '{}'}]} : {}
      return appJson(res, 200, {jsonrpc: '2.0', id: msg.id, result})
    }
    if (!url.pathname.startsWith('/api/v1/agent/')) return appJson(res, 403, {error: 'forbidden_scope'})
    if (!['/api/v1/agent/balances', '/api/v1/agent/available', '/api/v1/agent/coverage', '/api/v1/agent/check'].includes(url.pathname)) return appJson(res, 404, {error: 'not_found'})
    if (!ws || !agent || agent.revoked || (agent.ws !== ws && !w.crossAccept)) return appJson(res, 401, {error: 'unauthenticated'})
    const wallet = url.searchParams.get('wallet_id')
    if (wallet && !agent.wallets.has(wallet)) return appJson(res, 403, {error: 'forbidden_scope', detail: 'wallet_id'})
    // Route-shaped bodies, as the app sends them. A request header is echoed back as a top-level key, so only
    // redaction keeps it out of the record.
    const echo = {[req.headers['x-canary'] ?? 'none']: 1}
    const asOf = '2026-12-19T10:00:00Z'
    const assessed = {as_of: asOf, wallet_id: wallet, asset_id: 'USDG', available: null, reliability: 'unknown', execution_authorized: false, ...echo}
    if (url.pathname === '/api/v1/agent/balances') return appJson(res, 200, {as_of: asOf, wallets: [{balances: [{observation: null}]}], ...echo})
    if (url.pathname === '/api/v1/agent/available') return appJson(res, 200, assessed)
    if (url.pathname === '/api/v1/agent/check') return appJson(res, 200, {...assessed, replay_receipt: 'r'})
    return appJson(res, 200, {as_of: asOf, coverage: 'operator_declared', complete: false, sources: {}, ...echo})
  })
}

async function setup() {
  const w = world(), server = standIn(w)
  await new Promise(r => server.listen(0, '127.0.0.1', r))
  const origin = `http://127.0.0.1:${server.address().port}`
  const dir = mkdtempSync(join(tmpdir(), 'tlk-probe-'))
  const state = join(dir, 'state.jsonl')
  initJournal(state)
  const sent = []
  const fetchImpl = (url, init) => { sent.push(new URL(url).origin); return fetch(url, init) }
  let n = 0
  // A virtual clock for the pace: a wait moves the clock on instead of sleeping, and each wait is recorded.
  const clock = {offset: 0, waits: []}
  const now = () => Date.now() + clock.offset
  const sleep = async ms => { clock.waits.push(ms); clock.offset += ms }
  const go = (group, opts = {}, extra = {}) => run({mode: 'local', origin, statePath: state, env: w.env, outPath: join(dir, `out-${n++}-${group}.json`), group, opts, fetchImpl, now, sleep, write: () => {}, ...extra})
  return {w, server, origin, dir, state, sent, go, clock, close: () => new Promise(r => server.close(r))}
}

test('PR1. origins: live is exactly https://<approved host>; local is loopback http and never the staging host', () => {
  assert.equal(checkOrigin('https://staging.synthetic.example', {mode: 'live', approved: APPROVED}), 'https://staging.synthetic.example')
  for (const bad of ['http://staging.synthetic.example', 'https://staging.synthetic.example:8443', 'https://other.synthetic.example', 'https://u:p@staging.synthetic.example',
    'https://staging.synthetic.example/api', 'https://STAGING.synthetic.example.evil.example', 'https://127.0.0.1'])
    assert.throws(() => checkOrigin(bad, {mode: 'live', approved: APPROVED}), Stop, bad)
  assert.throws(() => checkOrigin('https://staging.synthetic.example', {mode: 'live'}), /approved mapping/)
  assert.equal(checkOrigin('http://127.0.0.1:8788', {mode: 'local', approved: APPROVED}), 'http://127.0.0.1:8788')
  for (const bad of ['https://staging.synthetic.example', 'http://staging.synthetic.example', 'https://127.0.0.1:8788', 'http://10.0.0.1:8788'])
    assert.throws(() => checkOrigin(bad, {mode: 'local', approved: APPROVED}), Stop, bad)
  assert.throws(() => checkOrigin('http://127.0.0.1', {mode: 'staging'}), /--mode/)
})

test('PR2. the journal: exclusive init, owner-only, a missing or corrupt journal stops, one run at a time', () => {
  const dir = mkdtempSync(join(tmpdir(), 'tlk-probe-j-')), state = join(dir, 's.jsonl')
  assert.throws(() => new Journal(state), /missing: create it with init/)
  initJournal(state)
  assert.equal(statSync(state).mode & 0o777, 0o600)
  assert.throws(() => initJournal(state), /EEXIST/)
  assert.throws(() => initJournal(join(ROOT, 'state.jsonl')), /inside the repository/)
  const j = new Journal(state)
  assert.throws(() => new Journal(state), /holds the journal lock/)
  j.close()
  new Journal(state).close()
  const head = readFileSync(state, 'utf8')
  for (const [text, expected] of [
    [head + '{"t":"reserve","n":1', /complete line/], [head + 'nope\n', /not JSON/], [head + '{"t":"reserve","n":2}\n', /out of sequence/],
    [head + '{"t":"done","n":1}\n', /without its reservation/], [head + '{"t":"other"}\n', /unknown entry/], ['{"t":"head","v":1,"cap":601}\n', /bad header/]
  ]) assert.throws(() => parseJournal(text), expected)
  chmodSync(state, 0o644)
  assert.throws(() => new Journal(state), /mode 600/)
})

test('PR3. the cap holds across restarts; a reservation with no outcome still counts', async () => {
  const s = await setup()
  try {
    const lines = Array.from({length: CAP - 2}, (_, i) => JSON.stringify({t: 'reserve', n: i + 1, group: 'earlier', cred: 'x', at: '2026-01-01T00:00:00Z'}) + '\n').join('')
    appendFileSync(s.state, lines)
    s.w.bind('A')
    assert.equal(parseJournal(readFileSync(s.state, 'utf8')).unresolved, CAP - 2)
    // cpu needs 5; only 2 remain: the third is never sent.
    const r = await s.go('cpu', {route: 'get_balances', count: '5'})
    assert.equal(r.result, 'stop')
    assert.match(r.reason, /cap \(600\) is reached/)
    assert.equal(r.counts.attempted, 2)
    assert.equal(s.sent.length, 2)
    const after = parseJournal(readFileSync(s.state, 'utf8'))
    assert.equal(after.reserved, CAP)
    // A fresh run (after review) sends nothing at all.
    const again = await s.go('cpu', {route: 'get_balances', count: '1', afterReview: true})
    assert.equal(again.counts.attempted, 0)
    assert.equal(s.sent.length, 2)
  } finally { await s.close() }
})

test('PR4. the transport: other origins never sent, redirects never followed, 429, 5xx and no response stop', async () => {
  const s = await setup()
  try {
    const j = new Journal(s.state), records = []
    const g = transport({origin: s.origin, journal: j, fetchImpl: (u, i) => { s.sent.push(u); return fetch(u, i) }, record: e => records.push(e), group: 'unit', access: {team: TEAM}})
    for (const bad of ['https://staging.synthetic.example/api/v1/agent/balances', 'http://127.0.0.1:1/x', `http://user:pw@${s.origin.slice(7)}/`])
      await assert.rejects(g(bad, {}), /outside the run's origin/)
    assert.equal(s.sent.length, 0)
    assert.equal(j.state.reserved, 0, 'a refused request reserves nothing')
    const {entry} = await g(s.origin + '/api/v1/agent/balances', {}, {label: 'no credentials'})
    assert.deepEqual([entry.status, entry.layer, entry.redirect, entry.evidence], [302, 'edge', 'access-login', 'login-redirect'])
    assert.equal(s.sent.length, 1, 'the redirect was not followed')
    // A same-origin redirect is neither the app nor Access: inconclusive, a stop; and it is still not followed.
    await assert.rejects(g(s.origin + '/redirect-me', {}, {label: 'same-origin redirect'}), /inconclusive answer at same-origin redirect/)
    assert.equal(records.at(-1).redirect, 'same-origin')
    assert.equal(s.w.followed, undefined, 'not followed even to the same origin')
    for (const status of [429, 500, 503]) {
      s.w.status = status
      await assert.rejects(g(s.origin + '/', {}), new RegExp(String(status)))
    }
    s.w.status = null
    const dead = transport({origin: s.origin, journal: j, fetchImpl: () => Promise.reject(new Error('ECONNRESET with secret-ish detail')), record: () => {}, group: 'unit', access: {team: TEAM}})
    await assert.rejects(dead(s.origin + '/', {}, {label: 'dead'}), /no response to dead \(outcome unknown, counted\)/)
    j.close()
    const p = parseJournal(readFileSync(s.state, 'utf8'))
    assert.equal(p.reserved, p.done + p.lost)
    assert.ok(p.lost >= 1)
  } finally { await s.close() }
})

test('PR5. the whole G2a sequence passes against the stand-in, in order, with SDK traffic counted', {skip}, async () => {
  // Loaded before the flow: a slow first load in the middle of it can outlast the stand-in's idle connection.
  await import('@modelcontextprotocol/client')
  const s = await setup()
  const {w, go} = s
  try {
    const pass = async (group, opts) => { const r = await go(group, opts); assert.equal(r.result, 'pass', `${group} ${JSON.stringify(opts)}: ${r.reason}`); return r }
    await pass('smoke')
    await assert.rejects(go('bound', {pair: 'A'}), /needs a passed unbound A first/)
    await pass('unbound', {pair: 'A'})
    w.bind('A')
    const boundA = await pass('bound', {pair: 'A'})
    assert.ok(boundA.counts.attempted > 2, 'the SDK requests are reserved and counted')
    assert.ok(boundA.requests.some(r => r.transport === 'mcp-sdk' && r.outcome === 'ok'))
    await assert.rejects(go('crossed'), /both pairs bound/)
    await pass('unbound', {pair: 'B'})
    w.bind('B')
    await pass('bound', {pair: 'B'})
    await pass('crossed')
    const perimeter = await pass('perimeter')
    assert.ok(perimeter.requests.filter(r => r.label.startsWith('no credentials')).every(r => r.layer === 'edge' && r.redirect === 'access-login'))
    await pass('mcp')
    // Revocation: success right before the change, then the change, then denial; the control works throughout.
    await assert.rejects(go('revoke-agent', {stage: 'after'}), /directly follow a passed revoke-agent before/)
    await pass('revoke-agent', {stage: 'before'})
    w.agents.get(w.bearer.R).revoked = true
    await pass('revoke-agent', {stage: 'after'})
    await pass('remove-grant', {stage: 'before'})
    w.agents.get(w.bearer.G).wallets.clear()
    await pass('remove-grant', {stage: 'after'})
    await pass('disable-token', {stage: 'before'})
    w.svc.B.enabled = false
    const disabled = await pass('disable-token', {stage: 'after'})
    assert.ok(disabled.requests.some(r => r.label.includes('subject') && r.layer === 'edge' && r.status === 403))
    w.svc.B.enabled = true
    await pass('disable-token', {stage: 'reenabled'})
    await pass('cpu', {route: 'get_balances', count: '3'})
    const canary = await pass('canary')
    const canaries = JSON.parse(readFileSync(join(s.dir, readdirOut(s.dir, 'canary') + '.canaries.json'), 'utf8'))
    assert.ok(canaries.header && canaries.proposal && canaries.path)
    assert.ok(canary.requests.every(r => !JSON.stringify(r).includes(canaries.header)))
    const total = parseJournal(readFileSync(s.state, 'utf8'))
    assert.ok(total.reserved < CAP && total.reserved === total.done, `${total.reserved} attempted, ${total.done} completed`)
    // The whole sequence is more than one minute's pace, so the probe waited, and no 60 s window ever held more.
    assert.ok(total.reserved > PER_MINUTE && s.clock.waits.length > 0)
    const at = readFileSync(s.state, 'utf8').trim().split('\n').map(l => JSON.parse(l)).filter(e => e.t === 'reserve').map(e => Date.parse(e.at))
    assert.ok(at.every(t => at.filter(u => u <= t && t - u < 60_000).length <= PER_MINUTE))
    assert.ok(s.sent.every(o => o === s.origin), 'nothing was sent anywhere else')
  } finally { await s.close() }
})
const readdirOut = (dir, group) => readdirSync(dir).find(f => f.endsWith(`-${group}.json`))

test('PR6. fail closed: an accepted crossed pair stops the run, and nothing more runs until the owner has reviewed it', {skip}, async () => {
  await import('@modelcontextprotocol/client')
  const s = await setup()
  try {
    for (const x of ['A', 'B']) { await s.go('unbound', {pair: x}); s.w.bind(x); await s.go('bound', {pair: x}) }
    s.w.crossAccept = true
    const r = await s.go('crossed')
    assert.equal(r.result, 'stop')
    assert.match(r.reason, /unexpected answer at "token A \+ bearer B, REST"/)
    assert.equal(r.requests.length, 1, 'the run stopped at the first mismatch')
    await assert.rejects(s.go('perimeter'), /pauses for the owner's review/)
    s.w.crossAccept = false
    assert.equal((await s.go('crossed', {afterReview: true})).result, 'pass')
  } finally { await s.close() }
})

test('PR7. order: bound needs the same token and bearer as unbound; a stage cannot skip its predecessor', async () => {
  const s = await setup()
  try {
    await assert.rejects(s.go('bound', {pair: 'A'}), /needs a passed unbound A first/)
    await s.go('unbound', {pair: 'A'})
    s.w.bind('A')
    const other = unknownBearer()
    s.w.agents.set(other, {name: 'A2', ws: 'wsA', revoked: false, wallets: new Set()})
    await assert.rejects(run({mode: 'local', origin: s.origin, statePath: s.state, env: {...s.w.env, TLK_BEARER_A: other}, outPath: join(s.dir, 'x.json'), group: 'bound', opts: {pair: 'A'}, write: () => {}}), /same token and bearer/)
    await assert.rejects(s.go('crossed'), /both pairs bound/)
    assert.equal((await s.go('revoke-agent', {stage: 'before'})).result, 'pass')
    await s.go('smoke')
    await assert.rejects(s.go('revoke-agent', {stage: 'after'}), /directly follow/)
    await assert.rejects(s.go('disable-token', {stage: 'reenabled'}), /directly follow a passed disable-token after/)
    await assert.rejects(s.go('unbound', {pair: 'C'}), /--pair must be A or B/)
  } finally { await s.close() }
})

test('PR8. redaction: no secret, client ID, bearer, wallet, canary or unknown bearer in any output', async () => {
  const s = await setup()
  try {
    let printed = ''
    const runs = []
    for (const [group, opts] of [['smoke', {}], ['unbound', {pair: 'A'}], ['perimeter', {}], ['canary', {}]]) {
      if (group === 'perimeter') s.w.bind('A')
      if (group === 'canary') { s.w.bind('A') }
      runs.push(await run({mode: 'local', origin: s.origin, statePath: s.state, env: s.w.env, outPath: join(s.dir, `r-${group}.json`), group, opts, write: t => { printed += t }}))
    }
    const canaries = JSON.parse(readFileSync(join(s.dir, 'r-canary.json.canaries.json'), 'utf8'))
    const written = ['r-smoke.json', 'r-unbound.json', 'r-perimeter.json', 'r-canary.json'].map(f => readFileSync(join(s.dir, f), 'utf8')).join('\n')
    for (const v of [...Object.values(s.w.env), ...Object.values(canaries)]) {
      assert.ok(!written.includes(v), 'a value reached a record')
      assert.ok(!printed.includes(v), 'a value was printed')
    }
    assert.ok(!readFileSync(s.state, 'utf8').includes(s.w.svc.A.secret), 'the journal holds no secret')
    for (const f of ['r-smoke.json', 'r-canary.json', 'r-canary.json.canaries.json']) assert.equal(statSync(join(s.dir, f)).mode & 0o777, 0o600, f)
    await assert.rejects(s.go('smoke', {}, {outPath: join(s.dir, 'r-smoke.json')}), /EEXIST/)
    const r = redactor(['abcdef123', 'abcdef'])
    assert.equal(r('x abcdef123 y abcdef'), 'x <redacted> y <redacted>')
  } finally { await s.close() }
})

test('PR9. local mode cannot reach staging, and live mode cannot reach anything but the approved origin', async () => {
  const s = await setup()
  try {
    const spy = []
    for (const [mode, origin] of [['local', 'https://staging.synthetic.example'], ['local', 'http://staging.synthetic.example'], ['live', s.origin], ['live', 'https://staging2.synthetic.example']])
      await assert.rejects(run({mode, origin, statePath: s.state, env: s.w.env, outPath: join(s.dir, `l-${spy.length}.json`), group: 'smoke', approved: APPROVED, fetchImpl: u => { spy.push(u); return fetch(u) }, write: () => {}}), Stop)
    assert.equal(spy.length, 0)
    assert.equal(parseJournal(readFileSync(s.state, 'utf8')).reserved, 0)
    // Live mode also checks credential shapes before anything is sent.
    await assert.rejects(run({mode: 'live', origin: 'https://staging.synthetic.example', statePath: s.state, env: {...s.w.env, TLK_SVC_A_ID: 'not-a-client-id'}, outPath: join(s.dir, 'l-x.json'), group: 'smoke', approved: APPROVED, write: () => {}}), /not a service token client ID/)
  } finally { await s.close() }
})

test('PR10. classification, chain-off detection and the total rate', async () => {
  const origin = 'https://staging.synthetic.example'
  const r = (status, headers, body = '') => new Response(status === 302 || status === 204 ? null : body, {status, headers})
  const access = {team: 'team-a'}
  const c = (res, text = '') => classify(res, text, origin, access)
  const login = 'https://team-a.cloudflareaccess.com/cdn-cgi/access/login/staging.synthetic.example'
  assert.deepEqual(c(r(302, {location: login + '?kid=k&redirect_url=%2Fapi%2Fv1%2Fme'})), {layer: 'edge', redirect: 'access-login', evidence: 'login-redirect'})
  assert.deepEqual(c(r(302, {location: login})), {layer: 'edge', redirect: 'access-login', evidence: 'login-redirect'})
  // Redirects that are not this team's login for this host are inconclusive.
  for (const [location, kind] of [['https://evil.example/', 'other'], ['https://team-b.cloudflareaccess.com/cdn-cgi/access/login/staging.synthetic.example', 'other-team'],
      ['https://team-a.cloudflareaccess.com/cdn-cgi/access/login/other.example', 'access-other'], ['https://team-a.cloudflareaccess.com/', 'access-other'],
      ['http://team-a.cloudflareaccess.com/cdn-cgi/access/login/staging.synthetic.example', 'access-other'],
      [login + '?redirect_url=https%3A%2F%2Fevil.example%2F', 'access-other'], [origin + '/elsewhere', 'same-origin'], ['/relative', 'same-origin'], ['', 'unparsable']])
    assert.deepEqual([c(r(302, {location})).layer, c(r(302, {location})).redirect], ['unknown', kind], location)
  // An Access denial needs its headers naming this host; anything else without the app headers is inconclusive.
  const deny = {'content-type': 'text/html; charset=utf-8', 'cf-access-domain': 'staging.synthetic.example', 'cf-access-aud': 'aud'}
  for (const status of [401, 403]) assert.deepEqual(c(r(status, deny), '<html>'), {layer: 'edge', evidence: 'access-denial'})
  for (const [status, headers] of [[403, {'content-type': 'text/html'}], [404, {'content-type': 'text/html'}], [401, {...deny, 'cf-access-domain': 'other.example'}],
      [401, {...deny, 'cf-access-aud': ''}], [404, deny], [401, {...deny, 'content-type': 'application/json'}], [200, {'content-type': 'text/html'}],
      [200, {'content-type': 'application/json'}], [204, {}]])
    assert.equal(c(r(status, headers), status === 204 ? '' : '{"error":"unauthenticated"}').layer, 'unknown', `${status} ${JSON.stringify(headers)}`)
  // The app: its headers and JSON; an MCP event stream; an empty 202 (an MCP notification). Not a non-JSON body.
  const app = c(r(401, APP_HEADERS), '{"error":"unauthenticated"}')
  assert.deepEqual([app.layer, app.error, app.contentType], ['app', 'unauthenticated', 'application/json'])
  assert.deepEqual(c(r(200, {...APP_HEADERS, 'content-type': 'text/event-stream'}), '').stream, true)
  assert.equal(c(r(202, {...APP_HEADERS, 'content-type': ''}), '').layer, 'app')
  assert.equal(c(r(200, {...APP_HEADERS, 'content-type': 'text/html'}), '<html>').layer, 'unknown')
  assert.equal(c(r(200, APP_HEADERS), 'not json').layer, 'unknown')
  assert.throws(() => classify(r(200, APP_HEADERS), '{}', origin, {}), /TLK_ACCESS_TEAM/)
  // Shapes of successful answers.
  const q = new URLSearchParams('wallet_id=wal_1&asset_id=USDG')
  assert.ok(SHAPES['/api/v1/agent/balances']({as_of: 't', wallets: []}))
  assert.ok(!SHAPES['/api/v1/agent/balances']({ok: true}))
  const a = {as_of: 't', wallet_id: 'wal_1', asset_id: 'x', available: null, reliability: 'r', execution_authorized: false}
  assert.ok(SHAPES['/api/v1/agent/available'](a, q))
  assert.ok(!SHAPES['/api/v1/agent/available']({...a, wallet_id: 'wal_2'}, q), 'another wallet\'s assessment')
  assert.ok(!SHAPES['/api/v1/agent/available']({...a, execution_authorized: true}, q))
  assert.ok(SHAPES['/api/v1/agent/check']({...a, replay_receipt: 'r'}, q) && !SHAPES['/api/v1/agent/check'](a, q))
  assert.ok(SHAPES['/api/v1/agent/coverage']({as_of: 't', coverage: 'operator_declared', complete: false, sources: {}}))
  assert.ok(!SHAPES['/api/v1/agent/coverage']({as_of: 't', sources: {}}))
  assert.ok(mcpInitialized({stream: true}) && mcpInitialized({}, {jsonrpc: '2.0', id: 1, result: {protocolVersion: '2025-06-18'}}))
  assert.ok(!mcpInitialized({}, {jsonrpc: '2.0', id: 1, error: {}}) && !mcpInitialized({}, {}))
  const since = Date.parse('2026-12-19T10:00:00Z')
  assert.equal(liveObservation({balances: [{observation: {status: 'ok', observed_at: '2026-12-19T10:00:01Z'}}]}, since), true)
  assert.equal(liveObservation({balances: [{observation: {status: 'ok', observed_at: '2026-12-19T09:59:59Z'}}, {observation: null}]}, since), false)
  assert.equal(liveObservation({balances: [{observation: {status: 'error', observed_at: '2026-12-19T10:00:01Z'}}]}, since), false)
  // Rate: the pace is a total over all credentials (the app's first limit is per client address). Mixed
  // credentials fill one minute; the next reservation, of a credential not yet used, waits for the oldest to age out.
  assert.ok(PER_MINUTE <= 50)
  const dir = mkdtempSync(join(tmpdir(), 'tlk-probe-r-')), state = join(dir, 's.jsonl')
  initJournal(state)
  let t = Date.parse('2026-12-19T10:00:00Z')
  const slept = []
  const j = new Journal(state, {now: () => t, sleep: async ms => { slept.push(ms); t += ms }})
  for (let i = 0; i < PER_MINUTE; i++) { await j.reserve('cpu', i % 2 ? 'A+A' : 'A+R'); t += 100 }
  assert.equal(slept.length, 0)
  await j.reserve('cpu', 'B+B')
  assert.equal(slept.length, 1)
  assert.ok(slept[0] > 55_000 && slept[0] <= 60_050)
  j.close()
  // The window spans runs: a new Journal on the same file sees the earlier run's reservations and waits too.
  t += 30_000
  const j2 = new Journal(state, {now: () => t, sleep: async ms => { slept.push(ms); t += ms }})
  for (let i = 0; i < PER_MINUTE; i++) await j2.reserve('cpu', 'B+B')
  assert.ok(slept.length >= 2, 'the new run waited for the earlier run\'s reservations to age out')
  j2.close()
})

// The three findings of the independent review of 51af70a, reproduced against the stand-in: in disable-token, an
// unrelated 404 or a redirect to an unrelated domain was counted as an edge denial, and an unrelated 200 as a
// success. Each must now stop the run as inconclusive (or as a wrong body), and nothing after it runs.
test('PR11. disable-token: unrelated 404s, unrelated redirects and unrelated 200s stop the run', async () => {
  const BAL = '/api/v1/agent/balances'
  const subjectB = (w, answer) => (req, {id}) => id === w.svc.B.id && url0(req) === BAL ? answer : null
  const html = {'content-type': 'text/html'}
  const cases = [
    // finding 1: unrelated 404s and pages without the Access headers, while B is disabled
    {stage: 'after', answer: {status: 404, headers: html, body: '<html>Not found</html>'}, why: /inconclusive.*404/},
    {stage: 'after', answer: {status: 404, headers: {...html, 'cf-access-domain': '127.0.0.1', 'cf-access-aud': 'a'}}, why: /inconclusive.*404/},
    {stage: 'after', answer: {status: 403, headers: {...html, 'cf-access-domain': 'other.example', 'cf-access-aud': 'a'}}, why: /inconclusive.*403/},
    // finding 2: redirects to unrelated domains, other teams, or the right team but another host's login
    {stage: 'after', answer: {status: 302, headers: {location: 'https://evil.example/login'}}, why: /inconclusive.*not the Access login/},
    {stage: 'after', answer: {status: 302, headers: {location: 'https://other-team.cloudflareaccess.com/cdn-cgi/access/login/127.0.0.1'}}, why: /inconclusive.*another Access team/},
    {stage: 'after', answer: {status: 302, headers: {location: `https://${TEAM}.cloudflareaccess.com/cdn-cgi/access/login/other.example`}}, why: /inconclusive.*not to this host/},
    // finding 3: unrelated 200s in the success checks, before and after re-enabling
    {stage: 'before', answer: {status: 200, headers: html, body: '<html>ok</html>'}, why: /inconclusive.*200/},
    {stage: 'before', answer: {status: 200, headers: {'content-type': 'application/json'}, body: '{"as_of":"t","wallets":[]}'}, why: /inconclusive.*200/},
    {stage: 'before', answer: {status: 200, headers: APP_HEADERS, body: '{"ok":true}'}, why: /wrong body shape/},
    {stage: 'reenabled', answer: {status: 200, headers: APP_HEADERS, body: '{"as_of":"t"}'}, why: /wrong body shape/},
  ]
  for (const k of cases) {
    const s = await setup()
    s.w.bind('A'); s.w.bind('B')
    try {
      if (k.stage !== 'before') {
        assert.equal((await s.go('disable-token', {stage: 'before'})).result, 'pass')
        s.w.svc.B.enabled = false
        if (k.stage === 'reenabled') { assert.equal((await s.go('disable-token', {stage: 'after'})).result, 'pass'); s.w.svc.B.enabled = true }
      }
      s.w.override = subjectB(s.w, k.answer)
      const r = await s.go('disable-token', {stage: k.stage})
      assert.equal(r.result, 'stop', `${k.stage} ${JSON.stringify(k.answer)} was accepted`)
      assert.match(r.reason, k.why)
      assert.ok(!r.requests.some(q => q.label.includes('control')), 'nothing ran after the inconclusive answer')
      await assert.rejects(s.go('disable-token', {stage: 'before'}), /owner's review/)
    } finally { await s.close() }
  }
  // The genuine answers still pass: a strict-mode Access 403 while disabled, success before and after.
  const s = await setup()
  s.w.bind('A'); s.w.bind('B')
  try {
    for (const stage of ['before', 'after', 'reenabled']) {
      if (stage === 'after') s.w.svc.B.enabled = false
      if (stage === 'reenabled') s.w.svc.B.enabled = true
      const r = await s.go('disable-token', {stage})
      assert.equal(r.result, 'pass', `${stage}: ${r.reason}`)
      if (stage === 'after') assert.ok(r.requests.filter(q => q.label.includes('subject')).every(q => q.layer === 'edge' && q.evidence === 'access-denial'))
    }
  } finally { await s.close() }
})
