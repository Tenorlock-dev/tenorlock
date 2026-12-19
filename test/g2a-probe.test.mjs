// G2a probe (scripts/g2a-probe.mjs) against a local stand-in for Access and the app on 127.0.0.1. Synthetic
// values only; nothing leaves the machine.
import test from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import { mkdtempSync, readFileSync, appendFileSync, statSync, chmodSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomBytes } from 'node:crypto'
import { run, initJournal, Journal, parseJournal, checkOrigin, transport, classify, liveObservation, redactor, unknownBearer, Stop, CAP, PER_MINUTE } from '../scripts/g2a-probe.mjs'

// PR5 to PR7 reach the bound stage, which runs the MCP SDK flow; without the SDK they skip, like the other SDK
// tests, so the dependency-free path stays green.
let sdk
try { sdk = await import('@modelcontextprotocol/client') } catch { sdk = null }
const skip = sdk ? false : 'MCP SDK not installed (run npm ci)'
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
    TLK_BEARER_A: w.bearer.A, TLK_BEARER_B: w.bearer.B, TLK_BEARER_R: w.bearer.R, TLK_BEARER_G: w.bearer.G, TLK_WALLET_A: w.wallets.A, TLK_WALLET_G: w.wallets.G}
  w.bind = x => w.bindings.set(w.svc[x].id, x === 'A' ? 'wsA' : 'wsB')
  return w
}

// Access in front of the app: no service token and no session is a redirect to the team's login; a token that
// is unknown or disabled is an edge 403 page. Past the edge, the app's own rules (bindings, bearers, grants, CSRF).
const url0 = req => new URL(req.url, 'http://x').pathname
function standIn(w) {
  const appJson = (res, status, body) => { res.writeHead(status, APP_HEADERS); res.end(JSON.stringify(body)) }
  return http.createServer(async (req, res) => {
    let body = ''
    for await (const chunk of req) body += chunk
    if (w.status) { res.writeHead(w.status, {'content-type': 'text/plain'}); return res.end('stand-in failure') }
    const id = req.headers['cf-access-client-id'], secret = req.headers['cf-access-client-secret']
    const token = Object.values(w.svc).find(t => t.id === id && t.secret === secret)
    if (url0(req) === '/redirect-me') { res.writeHead(302, {location: '/followed'}); return res.end() }
    if (url0(req) === '/followed') { w.followed = (w.followed ?? 0) + 1; res.writeHead(200); return res.end() }
    if (!id) { res.writeHead(302, {location: `https://synthetic-team.cloudflareaccess.com/cdn-cgi/access/login?redirect=${encodeURIComponent(req.url)}&echo=${id}`}); return res.end() }
    if (!token || !token.enabled) { res.writeHead(403, {'content-type': 'text/html'}); return res.end('<html>Forbidden</html>') }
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
      if (msg.id === undefined) { res.writeHead(202); return res.end() }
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
    // Echo request headers as keys, to prove the probe never writes what comes back.
    // Echo a request header back as a top-level key, so only redaction keeps it out of the record.
    return appJson(res, 200, {balances: [{observation: null}], [req.headers['x-canary'] ?? 'none']: 1})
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
    const g = transport({origin: s.origin, journal: j, fetchImpl: (u, i) => { s.sent.push(u); return fetch(u, i) }, record: e => records.push(e), group: 'unit'})
    for (const bad of ['https://staging.synthetic.example/api/v1/agent/balances', 'http://127.0.0.1:1/x', `http://user:pw@${s.origin.slice(7)}/`])
      await assert.rejects(g(bad, {}), /outside the run's origin/)
    assert.equal(s.sent.length, 0)
    assert.equal(j.state.reserved, 0, 'a refused request reserves nothing')
    const {entry} = await g(s.origin + '/api/v1/agent/balances', {}, {label: 'no credentials'})
    assert.deepEqual([entry.status, entry.layer, entry.redirect], [302, 'edge', 'access-login'])
    assert.equal(s.sent.length, 1, 'the redirect was not followed')
    const same = (await g(s.origin + '/redirect-me', {}, {label: 'same-origin redirect'})).entry
    assert.deepEqual([same.status, same.redirect, s.w.followed], [302, 'same-origin', undefined], 'not followed even to the same origin')
    for (const status of [429, 500, 503]) {
      s.w.status = status
      await assert.rejects(g(s.origin + '/', {}), new RegExp(String(status)))
    }
    s.w.status = null
    const dead = transport({origin: s.origin, journal: j, fetchImpl: () => Promise.reject(new Error('ECONNRESET with secret-ish detail')), record: () => {}, group: 'unit'})
    await assert.rejects(dead(s.origin + '/', {}, {label: 'dead'}), /no response to dead \(outcome unknown, counted\)/)
    j.close()
    const p = parseJournal(readFileSync(s.state, 'utf8'))
    assert.equal(p.reserved, p.done + p.lost)
    assert.ok(p.lost >= 1)
  } finally { await s.close() }
})

test('PR5. the whole G2a sequence passes against the stand-in, in order, with SDK traffic counted', {skip}, async () => {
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

test('PR7. order: bound needs the same token and bearer as unbound; a stage cannot skip its predecessor', {skip}, async () => {
  const s = await setup()
  try {
    await s.go('unbound', {pair: 'A'})
    s.w.bind('A')
    const other = unknownBearer()
    s.w.agents.set(other, {name: 'A2', ws: 'wsA', revoked: false, wallets: new Set()})
    await assert.rejects(run({mode: 'local', origin: s.origin, statePath: s.state, env: {...s.w.env, TLK_BEARER_A: other}, outPath: join(s.dir, 'x.json'), group: 'bound', opts: {pair: 'A'}, write: () => {}}), /same token and bearer/)
    await s.go('bound', {pair: 'A'})
    await s.go('revoke-agent', {stage: 'before'})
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
  assert.deepEqual(classify(r(302, {location: 'https://team.cloudflareaccess.com/login'}), '', origin), {layer: 'edge', redirect: 'access-login'})
  assert.equal(classify(r(302, {location: 'https://evil.example/'}), '', origin).redirect, 'other')
  assert.equal(classify(r(403, {'content-type': 'text/html'}), '<html>', origin).layer, 'edge')
  assert.equal(classify(r(401, {'content-type': 'application/json'}), '{"error":"unauthenticated"}', origin).layer, 'edge', 'JSON without the app headers is not the app')
  const app = classify(r(401, APP_HEADERS), '{"error":"unauthenticated"}', origin)
  assert.deepEqual([app.layer, app.error], ['app', 'unauthenticated'])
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
