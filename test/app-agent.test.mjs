// P7: the six agent tools over REST. Scope, argument rules, the read-only inventory and
// the agent's part of the local journey (read a snapshot, check an amount). Synthetic data only; chain reads go to the in-process fixture.
// The MCP side (parity, tools/list, errors) is in app-mcp.test.mjs, which needs the SDK.
import test from 'node:test'
import assert from 'node:assert/strict'
import { ALICE, BOB, setup, newAgent } from './app-world.mjs'
import { A1, A2, ALL_TOOLS, agentWorld, call, grantsFor, usdg } from './agent-world.mjs'
import { AGENT_TOOLS } from '../src/app/agent.ts'
import { TOOLS as GRANTABLE } from '../src/app/store.ts'
import { handle } from '../src/app/app.ts'
import { MCP_ROUTE, without } from './packages.mjs'

const q = (path, params) => path + '?' + new URLSearchParams(params)
const P = Object.fromEntries(AGENT_TOOLS.map(t => [t.name, t.path]))

test('P7-1. six tools, six GET routes, one function each; the grantable tools are exactly these', () => {
  assert.deepEqual(ALL_TOOLS, [...GRANTABLE])
  assert.deepEqual(AGENT_TOOLS.map(t => t.path), ['balances', 'commitments', 'available', 'check', 'schedule', 'coverage'].map(p => '/api/v1/agent/' + p))
})

test('P7-2. the agent journey over REST: the agent reads its snapshot and checks an amount exactly', async () => {
  const {w, a, other, token} = await agentWorld()
  const balances = await call(w, token, P.get_balances)
  assert.equal(balances.status, 200, JSON.stringify(balances.body))
  assert.deepEqual(balances.body.wallets.map(x => [x.wallet_id, x.ownership, x.address]), [[a.wallet, 'unverified', A1]], 'only the granted wallet')
  assert.ok(!JSON.stringify(balances.body).includes(other))
  const commitments = await call(w, token, q(P.get_commitments, {wallet_id: a.wallet, asset_id: 'USDG'}))
  assert.deepEqual(commitments.body.commitments.map(c => [c.outstanding, c.funding]), [['125000000', 'unfunded'], ['0', 'escrow_funded']])
  // 1000 balance, 125 open unfunded, 40 escrow-funded (excluded), 100 reserve: 775 available.
  const available = await call(w, token, q(P.get_available_funds, {wallet_id: a.wallet, asset_id: 'USDG'}))
  assert.equal(available.status, 200, JSON.stringify(available.body))
  assert.deepEqual([available.body.balance, available.body.obligations, available.body.reserve, available.body.available, available.body.proposal,
    available.body.arithmetic_result, available.body.reliability, available.body.freshness, available.body.ownership, available.body.execution_authorized],
  [usdg(1000), '125000000', usdg(100), usdg(775), null, 'fits', 'determinate', 'current', 'unverified', false])
  const fits = await call(w, token, q(P.check_affordability, {wallet_id: a.wallet, asset_id: 'USDG', proposal: usdg(775)}))
  assert.deepEqual([fits.body.arithmetic_result, fits.body.remaining, fits.body.shortfall], ['fits', '0', '0'], 'an exact fit')
  const short = await call(w, token, q(P.check_affordability, {wallet_id: a.wallet, asset_id: 'USDG', proposal: usdg(800)}))
  assert.equal(short.status, 200, 'a shortfall is a result, not an error')
  assert.deepEqual([short.body.arithmetic_result, short.body.shortfall], ['shortfall', usdg(25)])
  assert.equal(short.body.coverage, 'operator_declared')
  // Step 10: the operator replays the agent's receipt and gets the same figures.
  const replayed = await w.as(ALICE, 'POST', '/api/v1/assess/replay', {receipt: short.body.replay_receipt})
  assert.equal(replayed.status, 200, JSON.stringify(replayed.body))
  const {assessment_id, replay_receipt, ...figures} = short.body
  assert.deepEqual(replayed.body.replayed, figures)
  const schedule = await call(w, token, q(P.get_commitment_schedule, {wallet_id: a.wallet, asset_id: 'USDG', days: '7'}))
  assert.equal(schedule.status, 200, JSON.stringify(schedule.body))
  const coverage = await call(w, token, P.get_data_coverage)
  assert.equal(coverage.status, 200)
  assert.deepEqual(coverage.body.excluded_by_reason, {escrow_funded: 1}, "the other wallet's exclusion is not counted")
  assert.deepEqual(coverage.body.freshness.map(f => f.wallet_id), [a.wallet, a.wallet])
  const operator = await w.as(ALICE, 'GET', '/api/v1/coverage')
  assert.deepEqual(operator.body.excluded_by_reason, {escrow_funded: 2}, 'the operator still sees the whole workspace')
})

test('P7-3. scope: an ungranted wallet is 403, another workspace is 404, an ungranted tool is 403, for every tool', async () => {
  const {w, a, other, token} = await agentWorld()
  const b = await setup(w, BOB, 'svc-b.access', {address: A2, label: 'Bob'})
  const walletTools = AGENT_TOOLS.filter(t => t.params.some(p => p.name === 'wallet_id'))
  for (const t of walletTools) {
    const args = {wallet_id: other, asset_id: 'USDG', proposal: '1', days: '7'}
    const keep = Object.fromEntries(Object.entries(args).filter(([k]) => t.params.some(p => p.name === k)))
    assert.deepEqual([(await call(w, token, q(t.path, keep))).body.error, t.name], ['forbidden_scope', t.name])
    assert.deepEqual([(await call(w, token, q(t.path, {...keep, wallet_id: b.wallet}))).status, t.name], [404, t.name])
  }
  const narrow = await newAgent(w, ALICE, grantsFor([a.wallet], ['get_balances']))
  for (const t of AGENT_TOOLS.slice(1)) assert.equal((await call(w, narrow.token, q(t.path, {wallet_id: a.wallet, asset_id: 'USDG'}))).status, 403, t.name)
  assert.equal((await call(w, narrow.token, P.get_balances)).status, 200)
  // An operator session cannot use agent routes, and an agent cannot use operator routes.
  assert.equal((await w.as(ALICE, 'GET', P.get_balances)).status, 403)
  assert.equal((await call(w, token, '/api/v1/coverage')).status, 403)
})

test('P7-4. arguments: unknown, repeated, empty or missing parameters are 400 with the field named', async () => {
  const {w, a, token} = await agentWorld()
  const cases = [
    [q(P.get_balances, {note: 'x'}), 'note'],
    [q(P.get_commitments, {wallet_id: a.wallet}), 'asset_id'],
    [q(P.get_commitments, {wallet_id: a.wallet, asset_id: 'DOGE'}), 'asset_id'],
    [q(P.get_commitments, {wallet_id: a.wallet, asset_id: 'USDG', status: 'any'}), 'status'],
    [q(P.check_affordability, {wallet_id: a.wallet, asset_id: 'USDG'}), 'proposal'],
    [q(P.check_affordability, {wallet_id: a.wallet, asset_id: 'USDG', proposal: '1.5'}), 'proposal'],
    [q(P.check_affordability, {wallet_id: a.wallet, asset_id: 'USDG', proposal: '-1'}), 'proposal'],
    [q(P.get_commitment_schedule, {wallet_id: a.wallet, asset_id: 'USDG', days: '2'}), 'days'],
    [q(P.get_available_funds, {wallet_id: 'wal_x', asset_id: 'USDG'}), 'wallet_id'],
    [`${P.get_balances}?wallet_id=${a.wallet}&wallet_id=${a.wallet}`, 'wallet_id'],
    [`${P.get_balances}?wallet_id=`, 'wallet_id']]
  for (const [path, field] of cases) {
    const r = await call(w, token, path)
    assert.deepEqual([r.status, r.body.error, r.body.field], [400, 'invalid_request', field], path)
  }
})

test('P7-5. read-only inventory: agent routes are GET only, and no agent call writes to the register', async () => {
  const {w, a, token} = await agentWorld()
  const {routeInventory} = await import('../src/app/app.ts')
  const agentRoutes = routeInventory().filter(r => r.kind === 'agent')
  assert.deepEqual(agentRoutes.map(r => [r.method, r.template, r.tool]), AGENT_TOOLS.map(t => ['GET', t.path, t.name]))
  // Any other method on an agent path is 405, so no write route can hide behind an agent path.
  for (const t of AGENT_TOOLS) for (const method of ['POST', 'PUT', 'PATCH', 'DELETE'])
    assert.equal((await w.call(method, t.path, {token: await w.serviceJwt('svc-a.access'), bearer: token})).status, 405)
  // Every statement an agent call prepares is recorded. Writes may only touch the observation cache, the RPC
  // usage counter and the hourly last-used stamp (write_guard is the refresh's own guard row, emptied in the same batch).
  const written = new Set()
  const real = w.env.LEDGER
  w.env.LEDGER = {...real, raw: real.raw, prepare: sql => {
    const m = /^\s*(INSERT\s+INTO|UPDATE|DELETE\s+FROM|REPLACE\s+INTO)\s+([a-z_]+)/i.exec(sql)
    if (m) written.add(m[2] + (m[2] === 'agents' ? ':' + /SET\s+([a-z_]+)/i.exec(sql)[1] : ''))
    return real.prepare(sql)
  }}
  w.advance(3_600_000)   // a new hour, so last_used_at is written, and the observation is old enough to refresh
  const args = {wallet_id: a.wallet, asset_id: 'USDG', proposal: '1', days: '30'}
  for (const t of AGENT_TOOLS) {
    const keep = Object.fromEntries(Object.entries(args).filter(([k]) => t.params.some(p => p.name === k)))
    assert.equal((await call(w, token, q(t.path, keep))).status, 200, t.name)
  }
  assert.deepEqual([...written].sort(), ['agents:last_used_at', 'observations', 'rpc_usage', 'write_guard'])
})

test('P7-6. refresh: the funds tools refresh a balance over 60 s old, the other four never read the chain', async () => {
  const {w, rpc, a, token} = await agentWorld()
  let calls = 0
  const real = w.deps.chainFetch
  w.deps.chainFetch = (...x) => { calls++; return real(...x) }
  for (const t of AGENT_TOOLS.filter(t => !['get_available_funds', 'check_affordability'].includes(t.name)))
    await call(w, token, q(t.path, Object.fromEntries(Object.entries({wallet_id: a.wallet, asset_id: 'USDG', days: '1'}).filter(([k]) => t.params.some(p => p.name === k)))))
  assert.equal(calls, 0)
  await call(w, token, q(P.get_available_funds, {wallet_id: a.wallet, asset_id: 'USDG'}))
  const first = calls
  assert.ok(first > 0)
  await call(w, token, q(P.check_affordability, {wallet_id: a.wallet, asset_id: 'USDG', proposal: '1'}))
  assert.equal(calls, first, 'within 60 s no new read')
  w.advance(61_000); rpc.state.headTime = Math.floor(w.now / 1000)
  await call(w, token, q(P.check_affordability, {wallet_id: a.wallet, asset_id: 'USDG', proposal: '1'}))
  assert.ok(calls > first)
})

test('P7-7. a revoked agent and a removed wallet grant take effect on the next call', async () => {
  const {w, a, token, agentId} = await agentWorld()
  const path = q(P.get_available_funds, {wallet_id: a.wallet, asset_id: 'USDG'})
  assert.equal((await call(w, token, path)).status, 200)
  assert.equal((await w.as(ALICE, 'PUT', `/api/v1/agents/item/grants?id=${agentId}`, {grants: grantsFor([])})).status, 200)
  assert.equal((await call(w, token, path)).status, 403)
  assert.deepEqual((await call(w, token, P.get_balances)).body.wallets, [], 'no wallets left in scope')
  assert.equal((await w.as(ALICE, 'POST', `/api/v1/agents/item/revoke?id=${agentId}`, {})).status, 200)
  assert.equal((await call(w, token, P.get_balances)).status, 401)
})

test('P7-8. the app entry module exports only functions and the default handler, as workerd requires', async () => {
  const entry = await import('../src/app/app.ts')
  for (const [name, value] of Object.entries(entry)) if (name !== 'default') assert.equal(typeof value, 'function', name)
  assert.equal(typeof entry.default.fetch, 'function')
})

// ---- Read-only on every path, no refresh without authorization, and Origin on MCP ------------------------

// The tables an agent call may write, all bookkeeping: the observation cache and its RPC counter (the refresh,
// funds tools only), the refresh's transient guard row, and the hourly last-used stamp on the agent row.
const BOOKKEEPING = new Set(['observations', 'rpc_usage', 'write_guard'])
// Every row of every other table, in both databases, with the agents row minus last_used_at: the business register.
function register(w) {
  const dump = {}
  for (const [name, db] of [['ledger', w.env.LEDGER.raw], ['control', w.env.CONTROL.raw]])
    for (const {name: t} of db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE 'd1_%' ORDER BY name").all()) {
      if (name === 'ledger' && BOOKKEEPING.has(t)) continue
      dump[`${name}.${t}`] = db.prepare(`SELECT * FROM ${t} ORDER BY rowid`).all().map(r => t === 'agents' ? {...r, last_used_at: undefined} : {...r})
    }
  return JSON.stringify(dump)
}
// Records the tables each statement writes (agents:<column> for the agent row) and the chain requests made.
function watch(w) {
  const seen = {writes: new Set(), rpc: 0}
  const real = w.env.LEDGER
  w.env.LEDGER = {...real, raw: real.raw, prepare: sql => {
    const m = /^\s*(INSERT\s+(?:OR\s+\w+\s+)?INTO|UPDATE|DELETE\s+FROM|REPLACE\s+INTO)\s+([a-z_]+)/i.exec(sql)
    if (m) seen.writes.add(m[2] + (m[2] === 'agents' ? ':' + /SET\s+([a-z_]+)/i.exec(sql)[1] : ''))
    return real.prepare(sql)
  }}
  const fetch = w.deps.chainFetch
  w.deps.chainFetch = (...x) => { seen.rpc++; return fetch(...x) }
  return {take() { const out = {writes: [...seen.writes].sort(), rpc: seen.rpc}; seen.writes.clear(); seen.rpc = 0; return out }}
}
const REFRESHING = ['get_available_funds', 'check_affordability']
const argsOf = (t, a) => Object.fromEntries(Object.entries({wallet_id: a.wallet, asset_id: 'USDG', proposal: '1', days: '30'}).filter(([k]) => t.params.some(p => p.name === k)))
const expire = (w, rpc) => { w.advance(61_000); rpc.state.headTime = Math.floor(w.now / 1000) }

test('P7-9. read-only on the fresh, expired and new-hour paths: bookkeeping writes only, and the register never changes', async () => {
  const {w, rpc, a, token} = await agentWorld()
  assert.equal((await call(w, token, q(P.get_available_funds, {wallet_id: a.wallet, asset_id: 'USDG'}))).status, 200)   // warm: observed, stamped
  const before = register(w)
  const watcher = watch(w)
  const seen = {}
  // Fresh: the observation is under 60 s old and last_used_at is this hour. No tool writes anything or reads the chain.
  for (const t of AGENT_TOOLS) {
    assert.equal((await call(w, token, q(t.path, argsOf(t, a)))).status, 200, t.name)
    seen[`fresh ${t.name}`] = watcher.take()
  }
  // Expired: before each tool the observation is made 61 s old. Only the two funds tools refresh.
  for (const t of AGENT_TOOLS) {
    expire(w, rpc)
    assert.equal((await call(w, token, q(t.path, argsOf(t, a)))).status, 200, t.name)
    seen[`expired ${t.name}`] = watcher.take()
  }
  // A new hour on a tool that never refreshes: only the hourly stamp is written.
  w.advance(3_600_000)
  assert.equal((await call(w, token, q(P.get_commitments, {wallet_id: a.wallet, asset_id: 'USDG'}))).status, 200)
  seen['new hour get_commitments'] = watcher.take()
  const none = {writes: [], rpc: 0}
  for (const t of AGENT_TOOLS) {
    assert.deepEqual(seen[`fresh ${t.name}`], none, `fresh ${t.name}`)
    if (REFRESHING.includes(t.name)) {
      assert.deepEqual(seen[`expired ${t.name}`].writes, ['observations', 'rpc_usage', 'write_guard'], `expired ${t.name}`)
      assert.ok(seen[`expired ${t.name}`].rpc > 0, `expired ${t.name} reads the chain`)
    } else assert.deepEqual(seen[`expired ${t.name}`], none, `expired ${t.name} never reads the chain`)
  }
  assert.deepEqual(seen['new hour get_commitments'], {writes: ['agents:last_used_at'], rpc: 0})
  assert.equal(register(w), before, 'obligations, revisions, reserves, wallets, grants, agents, imports, audit and control: unchanged')
  const write_guard = w.env.LEDGER.raw.prepare('SELECT count(*) n FROM write_guard').get().n
  assert.equal(write_guard, 0, 'the guard row is transient')
})

test('P7-10. a refused agent request never refreshes or writes, even when the observation is stale', async () => {
  const {w, rpc, a, token, agentId} = await agentWorld()
  const b = await setup(w, BOB, 'svc-b.access', {address: A2, label: 'Bob treasury'})
  const narrow = await newAgent(w, ALICE, grantsFor([a.wallet], ['get_balances']))
  const check = args => q(P.check_affordability, {wallet_id: a.wallet, asset_id: 'USDG', proposal: '1', ...args})
  const mcp = headers => w.call('POST', '/mcp', {headers: {'content-type': 'application/json', accept: 'application/json, text/event-stream', ...headers},
    raw: JSON.stringify({jsonrpc: '2.0', id: 1, method: 'tools/call', params: {name: 'check_affordability', arguments: {wallet_id: a.wallet, asset_id: 'USDG', proposal: '1'}}})})
  const cases = [
    ['no bearer', 401, async () => w.call('GET', check(), {token: await w.serviceJwt('svc-a.access')})],
    ['no service JWT', 401, async () => w.call('GET', check(), {bearer: token})],
    ['an unknown bearer', 401, async () => call(w, 'tlk_agt_' + '0'.repeat(32) + '_' + 'A'.repeat(43), check())],
    ["another operator's service identity", 401, async () => w.agent('svc-b.access', token, check())],
    ['an operator session', 403, async () => w.call('GET', check(), {token: await w.operatorJwt(ALICE)})],
    ['an ungranted tool', 403, async () => call(w, narrow.token, check())],
    ['an ungranted wallet of the workspace', 403, async () => call(w, token, check({wallet_id: a.other ?? (await w.as(ALICE, 'GET', '/api/v1/wallets')).body.wallets.find(x => x.id !== a.wallet).id}))],
    ["another workspace's wallet", 404, async () => call(w, token, check({wallet_id: b.wallet}))],
    ['an invalid proposal', 400, async () => call(w, token, check({proposal: '-1'}))],
    ['MCP without credentials', 401, async () => mcp({})],
    ['MCP from a browser Origin', 403, async () => mcp({origin: 'https://evil.example', 'cf-access-jwt-assertion': await w.serviceJwt('svc-a.access'), authorization: 'Bearer ' + token})],
    ['rate limited', 429, async () => { w.counts.set('agt:' + agentId, 1e9); const r = await call(w, token, check()); w.counts.delete('agt:' + agentId); return r }]
  ]
  const before = register(w)
  const watcher = watch(w)
  // Refused before authentication completes: no write at all. Authenticated, then refused (scope, arguments,
  // limit): at most the hourly last-used stamp, which records that the token was used. Never a refresh.
  const AUTHENTICATED = new Set(['an ungranted tool', 'an ungranted wallet of the workspace', "another workspace's wallet", 'an invalid proposal', 'rate limited'])
  for (const [name, status, run] of cases) {
    expire(w, rpc)
    const r = await run()
    assert.equal(r.status, status, `${name}: ${JSON.stringify(r.body)}`)
    const {writes, rpc: requests} = watcher.take()
    assert.equal(requests, 0, `${name}: no refresh`)
    assert.ok(writes.every(t => AUTHENTICATED.has(name) && t === 'agents:last_used_at'), `${name}: wrote ${writes}`)
  }
  assert.equal(register(w), before)
  // The same agent, authorized, does refresh: the cases above were refused, not merely fresh.
  expire(w, rpc)
  assert.equal((await call(w, token, check())).status, 200)
  assert.ok(watcher.take().rpc > 0)
  await w.as(ALICE, 'POST', `/api/v1/agents/item/revoke?id=${agentId}`, {})
  watcher.take()
  expire(w, rpc)
  assert.equal((await call(w, token, check())).status, 401, 'revoked')
  assert.deepEqual(watcher.take(), {writes: [], rpc: 0}, 'revoked: no refresh and no write')
})

test('P7-11. MCP refuses any browser Origin before rate limiting, authentication or the SDK; a client without Origin is served', async () => {
  const {w, token} = await agentWorld()
  const init = JSON.stringify({jsonrpc: '2.0', id: 1, method: 'initialize', params: {protocolVersion: '2025-06-18', capabilities: {}, clientInfo: {name: 'x', version: '0'}}})
  const sent = async (headers, creds = true) => ({'content-type': 'application/json', accept: 'application/json, text/event-stream',
    ...(creds ? {'cf-access-jwt-assertion': await w.serviceJwt('svc-a.access'), authorization: 'Bearer ' + token} : {}), ...headers})
  const post = async (headers, creds) => w.call('POST', '/mcp', {raw: init, headers: await sent(headers, creds)})
  const limiter = () => [...w.counts.values()].reduce((x, y) => x + y, 0)
  for (const origin of ['https://evil.example', 'https://app.tenorlock.example', 'null', 'http://127.0.0.1:8788']) {
    for (const creds of [true, false]) {
      const counted = limiter(), jwks = w.jwksCalls.n
      const r = await post({origin}, creds)
      assert.deepEqual([r.status, r.body], [403, {error: 'csrf_rejected'}], `${origin}, credentials ${creds}`)
      assert.equal(r.headers.get('access-control-allow-origin'), null)
      assert.deepEqual([limiter(), w.jwksCalls.n], [counted, jwks], `${origin}: refused before the rate limiter and key fetch`)
    }
  }
  // Without Origin (every non-browser MCP client), the request goes on to authentication and, with valid credentials, to
  // the SDK, which answers it. With nothing installed (test/packages.mjs) the SDK cannot be loaded, which is the app's own
  // internal error. Sent directly, because the SDK answers with an event stream and w.call reads JSON.
  const served = await handle(new Request('https://app.tenorlock.example/mcp', {method: 'POST', headers: await sent({}), body: init}), w.env, w.deps, () => {})
  const answer = await served.text()
  assert.notEqual(served.status, 403)
  if (without(MCP_ROUTE)) assert.deepEqual([served.status, JSON.parse(answer)], [500, {error: 'internal_error'}])
  else {
    assert.equal(served.status, 200, answer)
    assert.match(answer, /"serverInfo":\{"name":"tenorlock"/)
  }
  assert.equal((await post({}, false)).status, 401)
})

test('P7-12. the operator explain refuses a bad proposal or asset before any chain read (found by P7-10)', async () => {
  const {w, rpc, a} = await agentWorld()
  const watcher = watch(w)
  for (const [query, field] of [[{proposal: '-1'}, 'proposal'], [{proposal: '1.5'}, 'proposal'], [{proposal: '1e6'}, 'proposal'], [{asset: 'DOGE'}, 'asset']]) {
    expire(w, rpc)
    const r = await w.as(ALICE, 'GET', '/api/v1/assess?' + new URLSearchParams({wallet: a.wallet, asset: 'USDG', ...query}))
    assert.equal(r.status, 400, JSON.stringify(query))
    assert.equal(r.body.field ?? field, field, JSON.stringify(r.body))
    assert.deepEqual(watcher.take(), {writes: [], rpc: 0}, JSON.stringify(query))
  }
  expire(w, rpc)
  assert.equal((await w.as(ALICE, 'GET', '/api/v1/assess?' + new URLSearchParams({wallet: a.wallet, asset: 'USDG', proposal: '1'}))).status, 200)
  assert.ok(watcher.take().rpc > 0, 'a valid request still refreshes')
})
