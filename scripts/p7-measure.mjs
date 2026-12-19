// P7 measurement: local D1 rows read and written, and fixture RPC requests, per agent tool, on the fresh and the
// expired path, over REST and MCP. Everything is local and synthetic:
//   - D1 is miniflare's local SQLite (getPlatformProxy, remote bindings off), in a scratch folder, never .wrangler/state;
//   - the chain is the in-process fixture from test/chain-fixtures.mjs: no socket is opened for it;
//   - Access is the test world's synthetic keys.
//
//   node scripts/p7-measure.mjs [scratch-folder] [--json out.json] [--budgeted]
//
// --budgeted: the chain setting is the public testnet endpoint, so every attempt goes through the RPC ceiling
// (a window row in the ledger, the spend in both databases), exactly as in staging, while every request is still
// answered by the in-process fake through the injected chainFetch. Without egress: global fetch is wrapped to
// refuse any host that is not loopback, and the script fails if anything tries.
//
// rows_read and rows_written come from each D1 result's meta, as local D1 reports them. first() returns no meta,
// so the counter runs it as all(), which reads the same rows. The Node CPU figure is process.cpuUsage() around one
// request: the app code in this process (routing, JWT and receipt crypto, JSON), without the D1 engine, which runs
// in workerd. Neither is a Cloudflare figure; runtime CPU and startup belong to P8.
// checkpoint_calls counts calls to the recovery checkpoint stub: one read per private request, plus begin and
// commit on a narrowing write.
process.env.WRANGLER_SEND_METRICS = 'false'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const ROOT = new URL('..', import.meta.url).pathname
const args = process.argv.slice(2)
const jsonOut = args.includes('--json') ? args[args.indexOf('--json') + 1] : null
const budgeted = args.includes('--budgeted')
if (budgeted) {
  const realFetch = globalThis.fetch
  globalThis.fetch = (input, init) => {
    const host = new URL(input instanceof Request ? input.url : String(input)).hostname
    if (!['127.0.0.1', 'localhost', '[::1]'].includes(host)) throw new Error('egress refused in --budgeted measurement: ' + host)
    return realFetch(input, init)
  }
}
const dir = args[0] && !args[0].startsWith('--') ? args[0] : mkdtempSync(join(tmpdir(), 'tlk-p7-measure-'))
const env0 = {...process.env, WRANGLER_SEND_METRICS: 'false'}
for (const db of ['tenorlock-ledger', 'tenorlock-control'])
  execFileSync('npx', ['wrangler', 'd1', 'migrations', 'apply', db, '--local', '-c', 'wrangler.app.jsonc', '--persist-to', dir], {cwd: ROOT, env: env0, stdio: 'ignore'})

const { getPlatformProxy } = await import('wrangler')
const { world, ALICE } = await import('../test/app-world.mjs')
const { fakeRpc } = await import('../test/chain-fixtures.mjs')
const { AGENT_TOOLS } = await import('../src/app/agent.ts')
const { handle } = await import('../src/app/app.ts')
const { PUBLIC_TESTNET_RPC } = await import('../src/chain/reader.ts')

// ---- A counting wrapper over a D1 binding ----
const log = []   // {db, sql, read, written}
// Authentication and grants, run on every request: the service-token binding, the agent row, the operator row, the
// control-database sync marker and deletion check, and the grants. Everything else is the tool (or the refresh).
const AUTH = /\b(agents|agent_grants|operator_service_tokens|operators|control_sync)\b/
function counted(name, db) {
  const real = new WeakMap()
  const note = (sql, meta) => log.push({db: name, sql: sql.replace(/\s+/g, ' ').trim(), read: meta?.rows_read ?? null, written: meta?.rows_written ?? null})
  const wrap = (st, sql) => {
    const w = {
      bind: (...v) => wrap(st.bind(...v), sql),
      async all() { const r = await st.all(); note(sql, r.meta); return r },
      async run() { const r = await st.run(); note(sql, r.meta); return r },
      async first(col) { const r = await st.all(); note(sql, r.meta); const row = r.results[0] ?? null; return col === undefined || row === null ? row : row[col] },
      raw() { throw new Error('raw() is not used by the app') }
    }
    real.set(w, {st, sql})
    return w
  }
  return {
    prepare: sql => wrap(db.prepare(sql), sql),
    async batch(list) {
      const items = list.map(w => real.get(w))
      const rs = await db.batch(items.map(i => i.st))
      rs.forEach((r, k) => note(items[k].sql, r.meta))
      return rs
    },
    exec: () => { throw new Error('exec() is not used by the app') }
  }
}

const proxy = await getPlatformProxy({configPath: join(ROOT, 'wrangler.app.jsonc'), persist: {path: join(dir, 'v3')}, remoteBindings: false})
const results = {}
try {
  const w = world()
  w.env.LEDGER = counted('ledger', proxy.env.LEDGER)
  w.env.CONTROL = counted('control', proxy.env.CONTROL)
  class EveryAddress extends Map { get(k) { return super.get(k) ?? {eth: 5n * 10n ** 17n, usdg: 2_500_000_000n} } }
  const rpc = fakeRpc({headTime: Math.floor(w.now / 1000), state: {balances: new EveryAddress()}})
  w.env.CHAIN_RPC_URL = budgeted ? PUBLIC_TESTNET_RPC : 'http://127.0.0.1:8792/'
  Object.assign(w.deps, {chainFetch: rpc.fetch, sleep: async () => {}, random: () => 0})
  const expire = () => { w.advance(61_000); rpc.state.headTime = Math.floor(w.now / 1000) }
  const ok = (r, what) => { if (r.status >= 300) throw new Error(`${what}: ${r.status} ${JSON.stringify(r.body)}`); return r.body }

  // The journey's figures: 2,500 USDG; 700 and 300 unfunded; 200 escrow-funded (excluded); reserve 500.
  const me = ok(await w.as(ALICE, 'GET', '/api/v1/me'), 'sign in')
  const wallet = ok(await w.as(ALICE, 'POST', '/api/v1/wallets', {address: '0xabCDeF0123456789AbcdEf0123456789aBCDEF01', label: 'Synthetic treasury'}), 'wallet').id
  const iso = ms => new Date(ms).toISOString().slice(0, 19) + 'Z'
  if (budgeted) await proxy.env.LEDGER.prepare(`INSERT INTO rpc_budget (id, source_id, cap, used, starts_at, expires_at, subjects, created_at) VALUES ('measure', 'public_rpc', 1000, 0, ?, ?, ?, ?)`)
    .bind(iso(w.now - 60_000), iso(w.now + 30 * 864e5), JSON.stringify(['0xabcdef0123456789abcdef0123456789abcdef01']), iso(w.now)).run()
  for (const [outstanding, funding, extra] of [['700000000', 'unfunded', {}], ['300000000', 'unfunded', {}], ['0', 'escrow_funded', {escrow_funded_amount: '200000000'}]])
    ok(await w.as(ALICE, 'POST', '/api/v1/obligations', {wallet_id: wallet, asset_id: 'USDG', category: 'debt', funding, outstanding, due_at: '2026-12-28', label: 'Synthetic', ...extra}), 'obligation')
  ok(await w.as(ALICE, 'PUT', `/api/v1/reserves/item?wallet=${wallet}&asset=USDG`, {amount: '500000000'}), 'reserve')
  await proxy.env.LEDGER.prepare('INSERT INTO operator_service_tokens (workspace_id, operator_id, access_service_identity, created_at) VALUES (?, ?, ?, ?)')
    .bind(me.workspace.id, me.operator.id, 'svc-a.access', '2026-12-18T12:00:00Z').run()
  const exp = new Date(w.now + 30 * 864e5).toISOString().slice(0, 19) + 'Z'
  const agent = ok(await w.as(ALICE, 'POST', '/api/v1/agents', {name: 'Measurement agent', expires_at: exp}), 'agent')
  ok(await w.as(ALICE, 'PUT', `/api/v1/agents/item/grants?id=${agent.agent.id}`, {grants: [{kind: 'wallet', value: wallet}, ...AGENT_TOOLS.map(t => ({kind: 'tool', value: t.name}))]}), 'grants')
  const argsOf = t => Object.fromEntries(Object.entries({wallet_id: wallet, asset_id: 'USDG', proposal: '1200000000', days: '30'}).filter(([k]) => t.params.some(p => p.name === k)))

  // One measured request: D1 statements, rows, RPC, Node CPU and wall time.
  async function measure(fn) {
    log.length = 0
    const httpBefore = rpc.requests.length, callsBefore = rpc.methods().length, kBefore = w.k.calls.length
    const cpu = process.cpuUsage(), t0 = performance.now()
    const r = await fn()
    const wall = performance.now() - t0, used = process.cpuUsage(cpu)
    const sum = (rows, k) => rows.reduce((n, s) => n + (s[k] ?? 0), 0)
    const isAuth = s => (s.db === 'control' && !/\brpc_spend\b/.test(s.sql)) || AUTH.test(s.sql)   // the RPC spend counts with the refresh
    const auth = log.filter(isAuth), tool = log.filter(s => !isAuth(s))
    return {status: r.status, statements: log.length, rows_read: sum(log, 'read'), rows_written: sum(log, 'written'),
      auth: {statements: auth.length, rows_read: sum(auth, 'read'), rows_written: sum(auth, 'written')},
      tool: {statements: tool.length, rows_read: sum(tool, 'read'), rows_written: sum(tool, 'written')},
      rpc_http: rpc.requests.length - httpBefore, rpc_calls: rpc.methods().length - callsBefore,
      checkpoint_calls: w.k.calls.length - kBefore, node_cpu_us: used.user + used.system, wall_ms: +wall.toFixed(2), sql: log.map(s => `${s.db}: ${s.sql.slice(0, 90)} (r${s.read}/w${s.written})`)}
  }
  const rest = t => () => w.agent('svc-a.access', agent.token, t.path + '?' + new URLSearchParams(argsOf(t)))
  const N = 5
  const median = xs => [...xs].sort((a, b) => a - b)[xs.length >> 1]
  const repeat = async (label, prepare, fn) => {
    const runs = []
    for (let i = 0; i < N; i++) { prepare(); runs.push(await measure(fn)) }
    const first = runs[0]
    const spread = k => { const v = runs.map(r => r[k]); return Math.min(...v) === Math.max(...v) ? v[0] : `${Math.min(...v)}-${Math.max(...v)}` }
    results[label] = {status: first.status, statements: spread('statements'), rows_read: spread('rows_read'), rows_written: spread('rows_written'),
      auth: first.auth, tool: first.tool, checkpoint_calls: spread('checkpoint_calls'), rpc_http: spread('rpc_http'), rpc_calls: spread('rpc_calls'),
      node_cpu_us_median: median(runs.map(r => r.node_cpu_us)), wall_ms_median: median(runs.map(r => r.wall_ms)), sql: first.sql}
  }

  ok(await rest(AGENT_TOOLS.find(t => t.name === 'get_available_funds'))(), 'warm-up')   // observed, last_used_at stamped
  for (const t of AGENT_TOOLS) await repeat(`REST ${t.name} fresh`, () => {}, rest(t))
  for (const t of AGENT_TOOLS.filter(t => ['get_available_funds', 'check_affordability'].includes(t.name))) await repeat(`REST ${t.name} expired`, expire, rest(t))
  await repeat('REST get_commitments new hour (last_used_at)', () => { w.advance(3_600_000); rpc.state.headTime = Math.floor(w.now / 1000) }, rest(AGENT_TOOLS.find(t => t.name === 'get_commitments')))
  const operatorAssess = () => w.as(ALICE, 'GET', `/api/v1/assess?wallet=${wallet}&asset=USDG&proposal=1200000000`)
  ok(await operatorAssess(), 'operator warm-up')   // the new-hour step aged the observation; refresh it first
  await repeat('operator GET /api/v1/assess fresh', () => {}, operatorAssess)

  // At the retention cap: 50 observations per wallet and asset (KEEP_OBSERVATIONS), the most a wallet ever holds.
  const funds = rest(AGENT_TOOLS.find(t => t.name === 'get_available_funds'))
  for (let i = 0; i < 55; i++) { expire(); ok(await funds(), 'fill') }
  results['observations held for the wallet at the cap'] = (await proxy.env.LEDGER.prepare('SELECT count(*) n FROM observations WHERE wallet_id = ?').bind(wallet).first()).n
  for (const t of AGENT_TOOLS) await repeat(`REST ${t.name} fresh, at cap`, () => {}, rest(t))
  for (const t of AGENT_TOOLS.filter(t => ['get_available_funds', 'check_affordability'].includes(t.name))) await repeat(`REST ${t.name} expired, at cap`, expire, rest(t))

  // MCP: the same tools through the SDK client, one HTTP request per JSON-RPC message.
  let sdk = null
  try { sdk = await import('@modelcontextprotocol/client') } catch {}
  if (sdk) {
    const fetch = async (input, init) => {
      const request = new Request(input, init), headers = new Headers(request.headers)
      headers.set('cf-access-jwt-assertion', await w.serviceJwt('svc-a.access'))
      return handle(new Request(request, {headers}), w.env, w.deps, () => {})
    }
    const client = new sdk.Client({name: 'measure', version: '0'})
    log.length = 0
    await client.connect(new sdk.StreamableHTTPClientTransport(new URL('https://app.tenorlock.example/mcp'), {fetch, requestInit: {headers: {authorization: 'Bearer ' + agent.token}}}))
    results['MCP initialize and notifications/initialized (2 requests)'] = {statements: log.length, rows_read: log.reduce((n, s) => n + (s.read ?? 0), 0), rows_written: log.reduce((n, s) => n + (s.written ?? 0), 0)}
    await repeat('MCP tools/list', () => {}, async () => { await client.listTools(); return {status: 200} })
    for (const t of AGENT_TOOLS) await repeat(`MCP ${t.name} fresh`, () => {}, async () => { const r = await client.callTool({name: t.name, arguments: argsOf(t)}); return {status: r.isError ? 400 : 200} })
    for (const t of AGENT_TOOLS.filter(t => ['get_available_funds', 'check_affordability'].includes(t.name)))
      await repeat(`MCP ${t.name} expired`, expire, async () => { const r = await client.callTool({name: t.name, arguments: argsOf(t)}); return {status: r.isError ? 400 : 200} })
    await client.close()
  } else results['MCP'] = 'skipped: SDK not installed'
  if (budgeted) {
    const l = await proxy.env.LEDGER.prepare("SELECT used, cap FROM rpc_budget WHERE id = 'measure'").first()
    const c = await proxy.env.CONTROL.prepare("SELECT used FROM rpc_spend WHERE budget_id = 'measure'").first()
    results['budget window after the run'] = {cap: l.cap, ledger_used: l.used, control_used: c?.used ?? 0, fake_http_requests: rpc.requests.length}
    if (l.used >= l.cap) throw new Error('the measurement window ran out; raise its cap')
  }
} finally {
  await proxy.dispose()
}

const rows = Object.entries(results).filter(([, r]) => typeof r === 'object' && 'rpc_http' in r)
console.log(`P7 part J, local D1 (miniflare) and fixture RPC, ${new Date().toISOString().slice(0, 10)}. Scratch: ${dir}`)
console.log('| Request | Status | D1 statements | Rows read | Rows written | of which auth (stmts/read/written) | RPC HTTP / JSON-RPC calls | Node CPU µs (median) | Wall ms (median) |')
console.log('|---|---|---|---|---|---|---|---|---|')
for (const [k, r] of rows)
  console.log(`| ${k} | ${r.status} | ${r.statements} | ${r.rows_read} | ${r.rows_written} | ${r.auth.statements}/${r.auth.rows_read}/${r.auth.rows_written} | ${r.rpc_http} / ${r.rpc_calls} | ${r.node_cpu_us_median} | ${r.wall_ms_median} |`)
for (const [k, r] of Object.entries(results).filter(([, r]) => typeof r !== 'object' || !('rpc_http' in r))) console.log(`${k}: ${JSON.stringify(r)}`)
if (jsonOut) writeFileSync(jsonOut, JSON.stringify(results, null, 1))
