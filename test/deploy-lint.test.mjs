// The staging template, renderer, deploy lint and the restricted fallback C0. Synthetic values only;
// nothing here reads the network or the account.
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, mkdtempSync, existsSync, mkdirSync, writeFileSync, cpSync, rmSync, chmodSync, statSync, readdirSync, symlinkSync, lstatSync, openSync, renameSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'
import { lint, parseJsonc, publicResources, validateApproved, forbiddenHosts, KINDS } from '../scripts/deploy-lint.mjs'
import { render, safeOut, MARKER, writeRendered } from '../scripts/render-staging.mjs'
import * as c0module from '../src/app/c0.ts'
const c0 = c0module.default
// The public website's D1 IDs and hostnames, as the lint reads them.
const PUBLIC = (({ids, hosts}) => ({ids: [...ids], hosts: [...hosts]}))(publicResources())
const C0_BODY = '{"error":"unavailable"}'

const ROOT = new URL('..', import.meta.url).pathname
const VALUES = {STAGING_HOST: 'staging.synthetic.example', TEAM: 'synthetic-team', ACCESS_AUD: 'a'.repeat(64),
  LEDGER_DB_ID: '11111111-2222-4333-8444-555555555555', CONTROL_DB_ID: '66666666-7777-4888-9999-aaaaaaaaaaaa', CONTROL_EPOCH: '1'}
const OUT = join(ROOT, '.wrangler/staging/test.jsonc')
// The approved mapping these synthetic values were checked against: independent of VALUES by construction (a test
// that changes a VALUE must not change what it is compared with).
const APPROVED = Object.freeze({version: 1, account_id: '0123456789abcdef0123456789abcdef', staging_host: 'staging.synthetic.example',
  d1: {LEDGER: {name: 'tenorlock-ledger-staging', id: '11111111-2222-4333-8444-555555555555'},
    CONTROL: {name: 'tenorlock-control-staging', id: '66666666-7777-4888-9999-aaaaaaaaaaaa'}}})
const L = (config, options) => lint(config, {approved: APPROVED, ...options})
const rendered = kind => render(kind, VALUES, OUT)
const clone = o => JSON.parse(JSON.stringify(o))

test('DL1. every kind renders from the tracked configs and passes in the gates that allow it, and only those', () => {
  for (const kind of KINDS) for (const gate of ['g1', 'g2a', 'g2b', 'g2c']) {
    const problems = L(rendered(kind), {kind, gate})
    if (kind === 'n-rpc' && gate !== 'g2b') assert.deepEqual(problems, ['n-rpc: chain reads are allowed in G2b only'], `${kind} ${gate}`)
    else assert.deepEqual(problems, [], `${kind} ${gate}`)
  }
  const n = rendered('n')
  // Paths are rewritten relative to the rendered file, and point back at the same files in the repository.
  const at = p => join(ROOT, '.wrangler/staging', p)
  assert.deepEqual([n.main, n.assets.directory, ...n.d1_databases.map(b => b.migrations_dir)].map(at),
    ['src/app/app.ts', 'app/dist', 'migrations-ledger', 'migrations-control'].map(p => join(ROOT, p)))
  assert.ok(existsSync(at(n.main)))
  assert.equal('CHAIN_RPC_URL' in n.vars, false)
  assert.equal(rendered('n-rpc').vars.CHAIN_RPC_URL, 'https://rpc.testnet.chain.robinhood.com')
  assert.deepEqual(rendered('c0').routes, undefined, 'the first artifact has no hostname')
})

test('DL2. the tracked configs: C0 lints clean as it is; the app config is not deployable as it is', () => {
  const c0Config = parseJsonc(readFileSync(join(ROOT, 'wrangler.c0.jsonc'), 'utf8'))
  assert.deepEqual(L(c0Config, {kind: 'c0', gate: 'g1'}), [])
  const app = parseJsonc(readFileSync(join(ROOT, 'wrangler.app.jsonc'), 'utf8'))
  const problems = L(app, {kind: 'n', gate: 'g1'})
  for (const expected of ['exactly one custom domain', 'database_id must be a real ID', 'must name a staging database', 'ACCESS_ISSUER', 'ACCESS_AUD'])
    assert.ok(problems.some(p => p.includes(expected)), expected)
  assert.ok(!('INVITED_OPERATORS' in app.vars), 'the invite list is a secret, not a variable')
  assert.deepEqual(app.secrets.required, ['INVITED_OPERATORS', 'RECEIPT_KEYS', 'LOG_PSEUDONYM_KEY'])
  assert.deepEqual(app.services, [{binding: 'CHECKPOINT', service: 'tenorlock-checkpoint', entrypoint: 'AppGate'}])
  assert.equal(app.durable_objects, undefined, 'the app holds no Durable Object binding')
  assert.equal(app.migrations, undefined, 'tenorlock-app carries no Durable Object migration')
  assert.deepEqual(L(parseJsonc(readFileSync(join(ROOT, 'wrangler.checkpoint.jsonc'), 'utf8')), {kind: 'checkpoint', gate: 'g1'}), [])
  assert.deepEqual(app.observability, {logs: {enabled: true, invocation_logs: false, head_sampling_rate: 1}, traces: {enabled: false}, issues: {enabled: false}, redact_query_string: true})
})

test('DL3. each unsafe change is refused, by key name', () => {
  const cases = [
    ['c0', c => { c.workers_dev = true }, 'workers_dev must be false'],
    ['n', c => { delete c.preview_urls }, 'preview_urls must be false'],
    ['n', c => { c.triggers = {crons: ['*/5 * * * *']} }, 'no schedules'],
    ['n', c => { c.observability.logs.invocation_logs = true }, 'invocation_logs must be false'],
    ['c0', c => { delete c.observability.logs.invocation_logs }, 'invocation_logs must be false'],
    ['n', c => { c.observability.redact_query_string = false }, 'redact_query_string must be true'],
    ['n', c => { c.observability.traces.enabled = true }, 'traces.enabled must be false'],
    ['n', c => { c.observability.logs.destinations = ['x'] }, 'no log export'],
    ['n', c => { c.routes.push({pattern: 'other.synthetic.example', custom_domain: true}) }, 'one hostname only'],
    ['n', c => { c.routes = [{pattern: 'staging.synthetic.example/*', zone_name: 'synthetic.example'}] }, 'only custom domains'],
    ['c0', c => { c.routes = [{pattern: VALUES.STAGING_HOST, custom_domain: true}] }, 'c0: no hostname'],
    ['c0-routed', c => { c.d1_databases = [{binding: 'LEDGER', database_id: VALUES.LEDGER_DB_ID}] }, 'c0: no d1_databases'],
    ['c0', c => { c.vars = {CHAIN_RPC_URL: 'https://rpc.testnet.chain.robinhood.com'} }, 'c0: no vars'],
    ['c0', c => { c.secrets = {required: ['RECEIPT_KEYS']} }, 'c0: no secrets'],
    ['c0', c => { c.assets = {directory: 'app/dist'} }, 'c0: no assets'],
    ['c0', c => { c.main = 'src/app/app.ts' }, 'c0: main must be src/app/c0.ts'],
    ['c0', c => { c.durable_objects = {bindings: [{name: 'K', class_name: 'K'}]} }, 'c0: no durable_objects'],
    ['n', c => { c.kv_namespaces = [{binding: 'KV', id: 'x'}] }, 'n: no kv_namespaces'],
    ['n', c => { c.vars.INVITED_OPERATORS = 'x@synthetic.example' }, 'INVITED_OPERATORS is a Worker secret'],
    ['n', c => { c.vars.RECEIPT_KEYS = 'k1:x' }, 'RECEIPT_KEYS is a Worker secret'],
    ['n', c => { c.secrets.required = ['RECEIPT_KEYS'] }, 'secrets.required must list INVITED_OPERATORS'],
    ['n', c => { c.vars.CHAIN_RPC_URL = 'https://rpc.testnet.chain.robinhood.com' }, 'n: CHAIN_RPC_URL must be unset'],
    ['n-rpc', c => { c.vars.CHAIN_RPC_URL = 'http://127.0.0.1:8792/' }, 'approved public testnet endpoint'],
    ['n', c => { c.vars.ACCESS_ISSUER = 'https://synthetic-team.example.com' }, 'ACCESS_ISSUER must be'],
    ['n', c => { c.vars.ACCESS_JWKS_URL = 'https://other.cloudflareaccess.com/cdn-cgi/access/certs' }, 'ACCESS_JWKS_URL'],
    ['n', c => { c.vars.ACCESS_AUD = '' }, 'ACCESS_AUD'],
    ['n', c => { c.vars.APP_ORIGIN = 'https://other.synthetic.example' }, 'APP_ORIGIN'],
    ['n', c => { c.vars.CONTROL_EPOCH = '0' }, 'CONTROL_EPOCH'],
    ['n', c => { c.vars.DEBUG = '1' }, 'an unexpected variable'],
    ['n', c => { c.d1_databases[0].database_id = '00000000-0000-0000-0000-000000000001' }, 'not a placeholder'],
    ['n', c => { c.d1_databases[1].database_id = c.d1_databases[0].database_id }, 'different databases'],
    // The public website's own resources, read from wrangler.jsonc and coming-soon/wrangler.jsonc.
    ['n', c => { c.d1_databases[0].database_id = PUBLIC.ids[0] }, 'belongs to the public website'],
    ['n', c => { c.d1_databases[1].database_id = PUBLIC.ids.at(-1).toUpperCase() }, 'belongs to the public website'],
    ['n', c => { c.routes[0].pattern = PUBLIC.hosts[0]; c.vars.APP_ORIGIN = `https://${PUBLIC.hosts[0]}` }, 'planned production hostname'],
    ['c0-routed', c => { c.routes[0].pattern = `www.${PUBLIC.hosts[0]}` }, 'planned production hostname'],
    ['n', c => { c.d1_databases[0].database_name = 'tenorlock-ledger' }, 'must name a staging database'],
    ['n', c => { delete c.ratelimits }, 'RATE_LIMIT binding is required'],
    ['n', c => { c.assets.run_worker_first = ['/api/*'] }, 'run_worker_first'],
    ['n', c => { c.vars.ACCESS_AUD = '{{ACCESS_AUD}}' }, 'unfilled {{PLACEHOLDER}}'],
    ['n', c => { c.env = {staging: {}} }, 'no named environments'],
    ['n', c => { c.name = 'tenorlock-app-n' }, 'name must be tenorlock-app'],
    // The checkpoint Worker and the binding to it.
    ['n', c => { delete c.services }, 'services must be exactly CHECKPOINT'],
    ['n', c => { c.services[0].entrypoint = 'RecoveryAdmin' }, 'services must be exactly CHECKPOINT'],
    ['n', c => { delete c.services[0].entrypoint }, 'services must be exactly CHECKPOINT'],
    ['n', c => { c.services.push({binding: 'X', service: 'tenorlock-app'}) }, 'services must be exactly CHECKPOINT'],
    ['n', c => { c.durable_objects = {bindings: [{name: 'CHECKPOINT', class_name: 'Checkpoint', script_name: 'tenorlock-checkpoint'}]} }, 'n: no durable_objects'],
    ['checkpoint', c => { delete c.durable_objects }, 'durable_objects must be exactly K'],
    ['checkpoint', c => { c.durable_objects.bindings[0].script_name = 'tenorlock-checkpoint' }, 'durable_objects must be exactly K'],
    ['checkpoint', c => { c.durable_objects.bindings.push({name: 'X', class_name: 'X', script_name: 'tenorlock-app'}) }, 'durable_objects must be exactly K'],
    ['n', c => { c.migrations = [{tag: 'v1', new_sqlite_classes: ['Checkpoint']}] }, 'no Durable Object migrations in tenorlock-app'],
    ['n', c => { c.vars.LOG_PSEUDONYM_KEY = 'x' }, 'LOG_PSEUDONYM_KEY is a Worker secret'],
    ['n', c => { c.secrets.required = ['INVITED_OPERATORS', 'RECEIPT_KEYS'] }, 'secrets.required must list LOG_PSEUDONYM_KEY'],
    ['checkpoint', c => { c.name = 'tenorlock-app' }, 'name must be tenorlock-checkpoint'],
    ['checkpoint', c => { c.routes = [{pattern: VALUES.STAGING_HOST, custom_domain: true}] }, 'checkpoint: no hostname'],
    ['checkpoint', c => { c.workers_dev = true }, 'workers_dev must be false'],
    ['checkpoint', c => { c.preview_urls = true }, 'preview_urls must be false'],
    ['checkpoint', c => { c.d1_databases = [{binding: 'LEDGER', database_id: VALUES.LEDGER_DB_ID}] }, 'checkpoint: no d1_databases'],
    ['checkpoint', c => { c.services = [{binding: 'APP', service: 'tenorlock-app'}] }, 'checkpoint: no services'],
    ['checkpoint', c => { c.vars = {CHAIN_RPC_URL: 'https://rpc.testnet.chain.robinhood.com'} }, 'checkpoint: no vars'],
    ['checkpoint', c => { c.secrets = {required: ['X']} }, 'checkpoint: no secrets'],
    ['checkpoint', c => { c.assets = {directory: 'app/dist'} }, 'checkpoint: no assets'],
    ['checkpoint', c => { c.triggers = {crons: ['* * * * *']} }, 'no schedules'],
    ['checkpoint', c => { c.migrations.push({tag: 'v2', deleted_classes: ['Checkpoint']}) }, 'migrations must be exactly v1'],
    ['checkpoint', c => { c.migrations = [{tag: 'v1', new_classes: ['Checkpoint']}] }, 'migrations must be exactly v1'],
    ['checkpoint', c => { c.observability.logs.invocation_logs = true }, 'invocation_logs must be false'],
    ['checkpoint', c => { c.main = 'src/app/app.ts' }, 'main must be src/checkpoint/worker.ts']
  ]
  for (const [kind, mutate, expected] of cases) {
    const c = clone(rendered(kind))
    mutate(c)
    const problems = L(c, {kind, gate: kind === 'n-rpc' ? 'g2b' : 'g1'})
    assert.ok(problems.some(p => p.includes(expected)), `${expected}: got ${JSON.stringify(problems)}`)
  }
})

test('DL4. a tree without the RPC ceiling or the array refusal (such as 12435b7) is refused for n', () => {
  const empty = mkdtempSync(join(tmpdir(), 'tlk-lint-'))
  const problems = L(rendered('n'), {kind: 'n', gate: 'g1', root: empty})
  assert.ok(problems.some(p => p.includes('migration 0007')))
  assert.ok(problems.some(p => p.includes('built before the RPC ceiling')))
  assert.ok(problems.some(p => p.includes('built before the single-message rule')))
  assert.ok(problems.some(p => p.includes('built before the checkpoint')))
  assert.ok(problems.some(p => p.includes('built before fixed paths')))
  // The tree at 26abd1c has no checkpoint: refused for n as well.
  const d32 = mkdtempSync(join(tmpdir(), 'tlk-lint-d32-'))
  for (const f of ['migrations-ledger/0007_rpc_budget.sql', 'src/app/app.ts', 'src/chain/rpc.ts', 'src/app/auth.ts', 'src/app/store.ts']) {
    mkdirSync(join(d32, f, '..'), {recursive: true})
    cpSync(join(ROOT, f), join(d32, f))
  }
  const before = L(rendered('n'), {kind: 'n', gate: 'g1', root: d32})
  assert.deepEqual(before, ['n: this tree does not check the recovery checkpoint (built before the checkpoint)'], 'only the missing control migration 0005')
})

test('DL18. a tree whose routes carry an ID in the URL path (such as 4946ee5) is refused for n', () => {
  const tree = mkdtempSync(join(tmpdir(), 'tlk-lint-path-'))
  for (const f of ['migrations-ledger/0007_rpc_budget.sql', 'migrations-control/0005_narrowing_chain.sql', 'src/app/app.ts', 'src/chain/rpc.ts', 'src/app/auth.ts', 'src/app/store.ts']) {
    mkdirSync(join(tree, f, '..'), {recursive: true})
    cpSync(join(ROOT, f), join(tree, f))
  }
  assert.deepEqual(L(rendered('n'), {kind: 'n', gate: 'g1', root: tree}), [], 'the current tree passes')
  const app = readFileSync(join(ROOT, 'src/app/app.ts'), 'utf8')
  const message = 'n: this tree puts IDs in logged URL paths (built before fixed paths)'
  writeFileSync(join(tree, 'src/app/app.ts'), app.replace("'/api/v1/wallets/item'", "'/api/v1/wallets/{id}'"))
  assert.deepEqual(L(rendered('n'), {kind: 'n', gate: 'g1', root: tree}), [message], 'a path parameter')
  writeFileSync(join(tree, 'src/app/app.ts'), app.replace('if (known) log(', 'log('))
  assert.deepEqual(L(rendered('n'), {kind: 'n', gate: 'g1', root: tree}), [message], 'a line for an unknown path')
})

test('DL7. the checkpoint class may not restore itself, read bindings or reach the network', () => {
  const config = rendered('checkpoint')
  assert.deepEqual(L(config, {kind: 'checkpoint', gate: 'g1'}), [])
  const worker = readFileSync(join(ROOT, 'src/checkpoint/worker.ts'), 'utf8')
  for (const bad of ['ctx.storage.onNextSessionRestoreBookmark(b)', 'await ctx.storage.getBookmarkForTime(0)', "await fetch('https://example.com')",
      'this.env.SECRET', "connect('host:1')", 'ctx.storage.deleteAll()']) {
    const root = mkdtempSync(join(tmpdir(), 'tlk-ck-'))
    mkdirSync(join(root, 'src/checkpoint'), {recursive: true})
    writeFileSync(join(root, 'src/checkpoint/worker.ts'), worker.replace('read() { return this.core.read() }', `read() { ${bad}; return this.core.read() }`))
    cpSync(join(ROOT, 'src/checkpoint/core.ts'), join(root, 'src/checkpoint/core.ts'))
    assert.ok(L(config, {kind: 'checkpoint', gate: 'g1', root}).some(p => p.includes('may not restore itself')), bad)
  }
  // The app's entrypoint may not gain an administrative method.
  const root = mkdtempSync(join(tmpdir(), 'tlk-ck-gate-'))
  mkdirSync(join(root, 'src/checkpoint'), {recursive: true})
  writeFileSync(join(root, 'src/checkpoint/worker.ts'), worker.replace('  abort(id: string) { return k(this.env).abort(id) }', '  abort(id: string) { return k(this.env).abort(id) }\n  reopen(epoch: number, seq: number, head: string, reason: ReopenReason) { return k(this.env).reopen(epoch, seq, head, reason) }'))
  cpSync(join(ROOT, 'src/checkpoint/core.ts'), join(root, 'src/checkpoint/core.ts'))
  assert.ok(L(config, {kind: 'checkpoint', gate: 'g1', root}).some(p => p.includes('AppGate entrypoint exposes an administrative method')))
  // Its only HTTP answer is 404, from the Worker and from the object.
  assert.ok(worker.includes('export default {\n  fetch: () => new Response(null, {status: 404})\n}'), 'the Worker answers 404')
  assert.ok(worker.includes('fetch() { return new Response(null, {status: 404}) }'), 'the object answers 404')
})

test('DL5. the renderer writes only under .wrangler/ or outside the repository, and prints no value', () => {
  assert.throws(() => safeOut(join(ROOT, 'deploy/staging.jsonc')), /refusing/)
  assert.throws(() => safeOut(join(ROOT, 'wrangler.staging.jsonc')), /refusing/)
  assert.ok(safeOut(join(ROOT, '.wrangler/staging/n.jsonc')))
  const out = join(mkdtempSync(join(tmpdir(), 'tlk-render-')), 'n.jsonc')
  const approvedFile = join(mkdtempSync(join(tmpdir(), 'tlk-approved-')), 'approved.json')
  writeFileSync(approvedFile, JSON.stringify(APPROVED), {mode: 0o600})
  const env = {...process.env, TLK_APPROVED: approvedFile, TLK_STAGING_HOST: VALUES.STAGING_HOST, TLK_TEAM: VALUES.TEAM, TLK_ACCESS_AUD: VALUES.ACCESS_AUD,
    TLK_LEDGER_DB_ID: VALUES.LEDGER_DB_ID, TLK_CONTROL_DB_ID: VALUES.CONTROL_DB_ID}
  const printed = execFileSync(process.execPath, [join(ROOT, 'scripts/render-staging.mjs'), '--kind', 'n', '--gate', 'g1', '--out', out], {env, encoding: 'utf8'})
  assert.match(printed, /deploy lint: pass \(n, g1\)/)
  for (const v of Object.values(VALUES).filter(v => v.length > 3)) assert.ok(!printed.includes(v), 'printed a value')
  assert.equal(parseJsonc(readFileSync(out, 'utf8')).vars.ACCESS_AUD, VALUES.ACCESS_AUD)
  let failed = ''
  try { execFileSync(process.execPath, [join(ROOT, 'scripts/render-staging.mjs'), '--kind', 'n', '--gate', 'g1', '--out', out], {env: {...env, TLK_ACCESS_AUD: 'not-an-aud-value'}, encoding: 'utf8', stdio: 'pipe'}) }
  catch (e) { failed = e.stdout + e.stderr }
  assert.match(failed, /ACCESS_AUD must be/)
  assert.ok(!failed.includes('not-an-aud-value'), 'a lint failure does not echo the value')
})

test('DL6. C0 answers every path and method with the same 503, and imports nothing', async () => {
  for (const [method, path] of [['GET', '/'], ['GET', '/api/v1/me'], ['POST', '/mcp'], ['GET', '/assets/index.js'], ['DELETE', '/api/v1/wallets/x'], ['PUT', '/anything'], ['HEAD', '/']]) {
    const r = c0.fetch(new Request('https://staging.synthetic.example' + path, {method}))
    assert.equal(r.status, 503, `${method} ${path}`)
    assert.equal(await r.text(), method === 'HEAD' ? '' : C0_BODY)
    assert.equal(r.headers.get('cache-control'), 'no-store')
    assert.equal(r.headers.get('content-security-policy'), "default-src 'none'; frame-ancestors 'none'")
  }
  const source = readFileSync(join(ROOT, 'src/app/c0.ts'), 'utf8')
  assert.doesNotMatch(source, /^\s*import\b/m, 'C0 imports nothing')
  // workerd treats every named export of a Worker module as a handler, so C0 exports its default handler only.
  assert.deepEqual(Object.keys(c0module), ['default'])
  const code = source.replace(/\/\/.*$/gm, '')
  assert.match(code, /fetch\(request: Request\): Response/, 'the handler takes the request only: no env, no ctx')
  assert.doesNotMatch(code, /\benv\b|\bawait\b|\bglobalThis\b|\bfetch\(\s*['"`]/, 'C0 reads no binding and makes no request')
})

test('DL10. the public website\'s databases and hostnames are known to the lint, and the approved staging host passes', () => {
  // The tracked public configs name two real D1 databases (dev and main) and the coming-soon hostname.
  assert.equal(PUBLIC.ids.length, 2, 'the dev and main D1 IDs were read')
  assert.ok(PUBLIC.ids.every(id => /^[0-9a-f-]{36}$/.test(id) && !/^0{8}-/.test(id)), 'placeholder IDs are left out')
  assert.ok(PUBLIC.hosts.length >= 1, 'the public hostname was read')
  // An approved staging host under the same zone passes when the route is exactly that host.
  const host = `staging.${PUBLIC.hosts[0]}`
  const config = render('c0-routed', {...VALUES, STAGING_HOST: host}, join(ROOT, '.wrangler/staging/dl10.jsonc'))
  assert.deepEqual(lint(config, {kind: 'c0-routed', gate: 'g1', approved: {...APPROVED, staging_host: host}}), [])
})

test('DL11. a routed build takes exactly the approved hostname; unrouted builds take none; ambiguity is refused', () => {
  const zone = PUBLIC.hosts[0]
  const routedAs = (kind, host, approvedHost = APPROVED.staging_host) => {
    const c = clone(rendered(kind)); c.routes = [{pattern: host, custom_domain: true}]
    if (c.vars?.APP_ORIGIN) c.vars.APP_ORIGIN = `https://${host}`
    return lint(c, {kind, gate: 'g1', approved: {...APPROVED, staging_host: approvedHost}})
  }
  for (const kind of ['c0-routed', 'n']) {
    // The approved host passes; every other host fails, including siblings that look plausible.
    assert.deepEqual(routedAs(kind, `staging.${zone}`, `staging.${zone}`), [], kind)
    for (const other of [zone, `www.${zone}`, `app.${zone}`, `mcp.${zone}`, `staging2.${zone}`, `stage.${zone}`, `api.${zone}`, 'staging.other.example'])
      assert.ok(routedAs(kind, other, `staging.${zone}`).some(p => /approved staging hostname|planned production hostname/.test(p)), `${kind} ${other}`)
    // The expected host never comes from the config: with no mapping, a routed build is refused outright.
    assert.ok(lint(rendered(kind), {kind, gate: 'g1'}).some(p => p.includes('no approved mapping')), `${kind} without a mapping`)
  }
  // Malformed and ambiguous routes.
  const bad = [
    [c => { c.routes = [{pattern: 'Staging.Synthetic.Example', custom_domain: true}] }, 'bare lowercase hostname'],
    [c => { c.routes = [{pattern: 'staging.synthetic.example.', custom_domain: true}] }, 'bare lowercase hostname'],
    [c => { c.routes = [{pattern: 'staging.synthetic.example:443', custom_domain: true}] }, 'bare lowercase hostname'],
    [c => { c.routes = [{pattern: '*.synthetic.example', custom_domain: true}] }, 'bare lowercase hostname'],
    [c => { c.routes = [{pattern: 'staging.synthetic.example', custom_domain: true, zone_name: 'synthetic.example'}] }, 'exactly {pattern, custom_domain}'],
    [c => { c.routes = [{pattern: 'staging.synthetic.example'}] }, 'exactly {pattern, custom_domain}'],
    [c => { c.routes = ['staging.synthetic.example'] }, 'exactly {pattern, custom_domain}'],
    [c => { c.routes = {pattern: 'staging.synthetic.example', custom_domain: true} }, 'routes must be a list'],
    [c => { c.route = {pattern: 'staging.synthetic.example', custom_domain: true} }, 'single route key is ambiguous'],
    [c => { c.routes.push({pattern: 'staging.synthetic.example', custom_domain: true}) }, 'one hostname only']
  ]
  for (const [mutate, expected] of bad) {
    const c = clone(rendered('c0-routed')); mutate(c)
    assert.ok(L(c, {kind: 'c0-routed', gate: 'g1'}).some(p => p.includes(expected)), `${expected}: ${JSON.stringify(c.routes ?? c.route)}`)
  }
  // Unrouted builds stay route-free, with or without a mapping.
  for (const kind of ['c0', 'checkpoint']) {
    assert.deepEqual(lint(rendered(kind), {kind, gate: 'g1'}), [], kind)
    const c = clone(rendered(kind)); c.route = {pattern: APPROVED.staging_host, custom_domain: true}
    assert.ok(L(c, {kind, gate: 'g1'}).length > 0, `${kind} with a route key`)
  }
})

// A copy of the two public sources in a scratch folder, so each can be broken on its own.
function publicCopy() {
  const base = mkdtempSync(join(tmpdir(), 'tlk-public-'))
  mkdirSync(join(base, 'coming-soon'))
  for (const f of ['wrangler.jsonc', 'coming-soon/wrangler.jsonc']) cpSync(join(ROOT, f), join(base, f))
  return base
}

test('DL12. the public sources fail closed, each on its own, even when the other would satisfy DL10', () => {
  const ok = publicCopy()
  assert.deepEqual(L(rendered('n'), {kind: 'n', gate: 'g1', publicBase: ok}), [], 'an intact copy passes')
  const site = JSON.stringify(parseJsonc(readFileSync(join(ROOT, 'wrangler.jsonc'), 'utf8')))
  const soon = JSON.stringify(parseJsonc(readFileSync(join(ROOT, 'coming-soon/wrangler.jsonc'), 'utf8')))
  const breaks = [
    ['coming-soon missing (wrangler.jsonc alone still has both IDs)', b => rmSync(join(b, 'coming-soon/wrangler.jsonc')), /coming-soon\/wrangler.jsonc is missing or unreadable/],
    ['wrangler.jsonc missing (coming-soon alone still has the host)', b => rmSync(join(b, 'wrangler.jsonc')), /wrangler.jsonc is missing or unreadable/],
    ['coming-soon unreadable', b => chmodSync(join(b, 'coming-soon/wrangler.jsonc'), 0), /coming-soon\/wrangler.jsonc is missing or unreadable/],
    ['wrangler.jsonc a folder', b => { rmSync(join(b, 'wrangler.jsonc')); mkdirSync(join(b, 'wrangler.jsonc')) }, /wrangler.jsonc is missing or unreadable/],
    ['wrangler.jsonc malformed', b => writeFileSync(join(b, 'wrangler.jsonc'), '{"env": '), /wrangler.jsonc is malformed/],
    ['coming-soon malformed', b => writeFileSync(join(b, 'coming-soon/wrangler.jsonc'), 'routes ='), /coming-soon\/wrangler.jsonc is malformed/],
    ['main D1 removed', b => { const c = JSON.parse(site); delete c.env.main.d1_databases; writeFileSync(join(b, 'wrangler.jsonc'), JSON.stringify(c)) }, /env.main must hold exactly one real D1 ID/],
    ['dev D1 set to a placeholder', b => { const c = JSON.parse(site); c.env.dev.d1_databases[0].database_id = '00000000-0000-0000-0000-000000000000'; writeFileSync(join(b, 'wrangler.jsonc'), JSON.stringify(c)) }, /env.dev must hold exactly one real D1 ID/],
    ['dev and main the same ID', b => { const c = JSON.parse(site); c.env.dev.d1_databases[0].database_id = c.env.main.d1_databases[0].database_id; writeFileSync(join(b, 'wrangler.jsonc'), JSON.stringify(c)) }, /must differ/],
    ['coming-soon routes removed', b => { const c = JSON.parse(soon); delete c.routes; writeFileSync(join(b, 'coming-soon/wrangler.jsonc'), JSON.stringify(c)) }, /no custom domain/],
    ['coming-soon route not a custom domain', b => { const c = JSON.parse(soon); c.routes = c.routes.map(r => ({...r, custom_domain: false})); writeFileSync(join(b, 'coming-soon/wrangler.jsonc'), JSON.stringify(c)) }, /no custom domain/]
  ]
  for (const [label, brk, expected] of breaks) {
    const b = publicCopy(); brk(b)
    assert.throws(() => publicResources(b), expected, label)
    for (const kind of KINDS) {
      const problems = L(rendered(kind), {kind, gate: kind === 'n-rpc' ? 'g2b' : 'g1', publicBase: b})
      assert.ok(problems.some(p => p.startsWith('public website sources:')), `${label}: ${kind}`)
    }
  }
})

test('DL13. the approved mapping is validated, and staging IDs must be exactly the approved ones', () => {
  const pub = publicResources()
  assert.deepEqual(validateApproved(APPROVED, pub), [])
  const m = f => { const a = clone(APPROVED); f(a); return validateApproved(a, pub) }
  for (const [f, expected] of [
    [a => { a.extra = 1 }, 'keys must be exactly'],
    [a => { a.version = 2 }, 'version must be 1'],
    [a => { a.account_id = 'ABC' }, 'account_id'],
    [a => { a.staging_host = PUBLIC.hosts[0] }, 'planned production hostname'],
    [a => { a.staging_host = `mcp.${PUBLIC.hosts[0]}` }, 'planned production hostname'],
    [a => { a.staging_host = 'https://staging.synthetic.example' }, 'bare lowercase hostname'],
    [a => { delete a.d1.CONTROL }, 'exactly LEDGER and CONTROL'],
    [a => { a.d1.LEDGER.name = 'tenorlock-lab-main' }, 'd1.LEDGER.name must be'],
    [a => { a.d1.LEDGER.id = PUBLIC.ids[0] }, 'belongs to the public website'],
    [a => { a.d1.CONTROL.id = PUBLIC.ids[1].toUpperCase() }, 'lowercase UUID'],
    [a => { a.d1.LEDGER.id = '00000000-0000-0000-0000-000000000001' }, 'placeholder'],
    [a => { a.d1.CONTROL.id = a.d1.LEDGER.id }, 'different IDs']
  ]) assert.ok(m(f).some(p => p.includes(expected)), `${expected}: ${JSON.stringify(m(f))}`)
  assert.ok(forbiddenHosts(pub).has(`app.${PUBLIC.hosts[0]}`))

  // Against a rendered n: duplicate, swapped, placeholder, public, unrelated (valid, non-public, not approved), not yet captured.
  const unrelated = '99999999-8888-4777-8666-555555555555'
  for (const [values, approved, expected] of [
    [{...VALUES, CONTROL_DB_ID: VALUES.LEDGER_DB_ID}, APPROVED, 'different databases'],
    [{...VALUES, LEDGER_DB_ID: VALUES.CONTROL_DB_ID, CONTROL_DB_ID: VALUES.LEDGER_DB_ID}, APPROVED, 'is not the approved LEDGER ID'],
    [{...VALUES, LEDGER_DB_ID: '00000000-0000-0000-0000-000000000003'}, APPROVED, 'not a placeholder'],
    [{...VALUES, LEDGER_DB_ID: PUBLIC.ids[0].toUpperCase()}, APPROVED, 'belongs to the public website'],
    [{...VALUES, CONTROL_DB_ID: unrelated}, APPROVED, 'is not the approved CONTROL ID'],
    [VALUES, {...APPROVED, d1: {...APPROVED.d1, LEDGER: {...APPROVED.d1.LEDGER, id: null}}}, 'no LEDGER ID yet']
  ]) {
    const c = render('n', values, join(ROOT, '.wrangler/staging/dl13.jsonc'))
    const problems = lint(c, {kind: 'n', gate: 'g1', approved})
    assert.ok(problems.some(p => p.includes(expected)), `${expected}: ${JSON.stringify(problems)}`)
  }
  // The unrelated ID passes every check that does not consult the mapping: only the mapping catches it.
  const c = render('n', {...VALUES, CONTROL_DB_ID: unrelated}, join(ROOT, '.wrangler/staging/dl13.jsonc'))
  assert.deepEqual(lint(c, {kind: 'n', gate: 'g1', approved: {...APPROVED, d1: {...APPROVED.d1, CONTROL: {...APPROVED.d1.CONTROL, id: unrelated}}}}), [])
})

test('DL14. the renderer writes only a config that passes, at mode 600, and a failure leaves no config at the path', () => {
  const dir = mkdtempSync(join(tmpdir(), 'tlk-render-')), out = join(dir, 'c0-routed.jsonc')
  const approvedFile = join(dir, 'approved.json')
  writeFileSync(approvedFile, JSON.stringify(APPROVED), {mode: 0o600})
  const run = (env, file = out) => renderCli(ROOT, ['--kind', 'c0-routed', '--gate', 'g1', '--out', file], {TLK_APPROVED: approvedFile, ...env})
  // An earlier rendered config at another mode is replaced by a passing render at mode 600.
  writeFileSync(out, MARKER + ' earlier\n{}', {mode: 0o644})
  assert.equal(run({TLK_STAGING_HOST: APPROVED.staging_host}).code, 0)
  assert.equal(statSync(out).mode & 0o777, 0o600)
  assert.equal(parseJsonc(readFileSync(out, 'utf8')).routes[0].pattern, APPROVED.staging_host)
  // A failing render (unapproved host) leaves nothing at the path, not even the earlier passing config.
  const failed = run({TLK_STAGING_HOST: 'staging2.synthetic.example'})
  assert.equal(failed.code, 1)
  assert.match(failed.text, /nothing written/)
  assert.equal(existsSync(out), false)
  // So does a mapping that cannot be loaded.
  assert.equal(run({TLK_STAGING_HOST: APPROVED.staging_host}).code, 0)
  chmodSync(approvedFile, 0o644)
  assert.equal(run({TLK_STAGING_HOST: APPROVED.staging_host}).code, 1)
  assert.equal(existsSync(out), false)
  chmodSync(approvedFile, 0o600)
  // And a usage error naming the same output path.
  assert.equal(run({TLK_STAGING_HOST: APPROVED.staging_host}).code, 0)
  assert.equal(renderCli(ROOT, ['--kind', 'c0-routed', '--gate', 'g9', '--out', out], {TLK_APPROVED: approvedFile}).code, 2)
  assert.equal(existsSync(out), false)
  assert.deepEqual(readdirSync(dir).sort(), ['approved.json'], 'no temporary file is left')
})

function renderCli(root, args, env) {
  try { return {code: 0, text: execFileSync(process.execPath, [join(root, 'scripts/render-staging.mjs'), ...args], {env: {...process.env, ...env}, encoding: 'utf8', stdio: 'pipe'})} }
  catch (e) { return {code: e.status, text: e.stdout + e.stderr} }
}
// A scratch copy of everything the renderer and the lint read, so its template and base configs can be broken.
function renderTree() {
  const root = mkdtempSync(join(tmpdir(), 'tlk-render-tree-'))
  for (const f of ['scripts', 'src', 'deploy', 'migrations-ledger', 'migrations-control', 'wrangler.app.jsonc', 'wrangler.c0.jsonc',
    'wrangler.checkpoint.jsonc', 'wrangler.jsonc', 'coming-soon/wrangler.jsonc']) cpSync(join(ROOT, f), join(root, f), {recursive: true})
  return root
}

test('DL15. missing or malformed templates and base configs: exit 1, a clean message, and no config left at the path', () => {
  const work = mkdtempSync(join(tmpdir(), 'tlk-render-out-')), out = join(work, 'c0-routed.jsonc')
  const approvedFile = join(work, 'approved.json')
  writeFileSync(approvedFile, JSON.stringify(APPROVED), {mode: 0o600})
  const env = {TLK_APPROVED: approvedFile, TLK_STAGING_HOST: APPROVED.staging_host}
  const args = ['--kind', 'c0-routed', '--gate', 'g1', '--out', out]
  const breaks = [
    ['template missing', r => rmSync(join(r, 'deploy/staging.template.jsonc'))],
    ['template malformed', r => writeFileSync(join(r, 'deploy/staging.template.jsonc'), '{ "c0": {')],
    ['template without this kind', r => writeFileSync(join(r, 'deploy/staging.template.jsonc'), '{"c0": {}}')],
    ['template not an object', r => writeFileSync(join(r, 'deploy/staging.template.jsonc'), 'null')],
    ['base config missing', r => rmSync(join(r, 'wrangler.c0.jsonc'))],
    ['base config malformed', r => writeFileSync(join(r, 'wrangler.c0.jsonc'), '{"name": ')]
  ]
  for (const [label, brk] of breaks) {
    const root = renderTree()
    assert.equal(renderCli(root, args, env).code, 0, `${label}: the intact copy renders`)
    assert.ok(existsSync(out))
    brk(root)
    const r = renderCli(root, args, env)
    assert.equal(r.code, 1, label)
    assert.match(r.text, /^render: failed, nothing written: /m, label)
    assert.doesNotMatch(r.text, /\n\s+at /, `${label}: no stack trace`)
    assert.equal(existsSync(out), false, `${label}: the earlier config is gone`)
    assert.deepEqual(readdirSync(work).sort(), ['approved.json'], `${label}: no temporary file`)
  }
})

test('DL16. the renderer never replaces or removes a file it did not render, and keeps the output-path safety check', () => {
  const work = mkdtempSync(join(tmpdir(), 'tlk-render-own-'))
  const approvedFile = join(work, 'approved.json')
  writeFileSync(approvedFile, JSON.stringify(APPROVED), {mode: 0o600})
  const env = {TLK_APPROVED: approvedFile, TLK_STAGING_HOST: APPROVED.staging_host}
  const run = (out, extra = {}, gate = 'g1') => renderCli(ROOT, ['--kind', 'c0-routed', '--gate', gate, '--out', out], {...env, ...extra})
  // A foreign file: refused, content and mode unchanged, on success paths and on failure paths alike.
  const foreign = join(work, 'notes.txt')
  writeFileSync(foreign, 'my notes', {mode: 0o644})
  for (const r of [run(foreign), run(foreign, {TLK_STAGING_HOST: 'staging2.synthetic.example'}), run(foreign, {}, 'g9')]) assert.notEqual(r.code, 0)
  assert.match(run(foreign).text, /not a config rendered by this script; nothing changed/)
  assert.equal(readFileSync(foreign, 'utf8'), 'my notes')
  assert.equal(statSync(foreign).mode & 0o777, 0o644)
  // A link to a rendered config is not a rendered config: neither the link nor its target is touched.
  const target = join(work, 'target.jsonc'), link = join(work, 'link.jsonc')
  writeFileSync(target, MARKER + ' x\n{}', {mode: 0o600})
  symlinkSync(target, link)
  assert.equal(run(link).code, 1)
  assert.ok(lstatSync(link).isSymbolicLink())
  assert.equal(readFileSync(target, 'utf8'), MARKER + ' x\n{}')
  // A folder at the path is left alone.
  const folder = join(work, 'folder.jsonc'); mkdirSync(folder)
  assert.equal(run(folder).code, 1)
  assert.ok(statSync(folder).isDirectory())
  // Paths inside the repository outside .wrangler/ are refused before anything else, even holding a rendered config.
  const inside = renderTree(), tracked = join(inside, 'deploy/rendered.jsonc')
  writeFileSync(tracked, MARKER + ' x\n{}')
  const r = renderCli(inside, ['--kind', 'c0-routed', '--gate', 'g1', '--out', tracked], env)
  assert.equal(r.code, 1)
  assert.match(r.text, /refusing to write a rendered config inside the repository/)
  assert.equal(readFileSync(tracked, 'utf8'), MARKER + ' x\n{}')
  // A folder the renderer cannot write to: the earlier config cannot be removed, and the render says so plainly.
  const locked = join(work, 'locked'); mkdirSync(locked)
  const lockedOut = join(locked, 'c0-routed.jsonc')
  assert.equal(run(lockedOut).code, 0)
  chmodSync(locked, 0o500)
  try {
    const blocked = run(lockedOut)
    assert.equal(blocked.code, 1)
    assert.match(blocked.text, /could not remove the previous config .* do not deploy from it/)
  } finally { chmodSync(locked, 0o700) }
  // With no earlier config, a folder it cannot write to fails cleanly with nothing written.
  rmSync(lockedOut); chmodSync(locked, 0o500)
  try {
    const blocked = run(lockedOut)
    assert.equal(blocked.code, 1)
    assert.match(blocked.text, /render: failed, nothing written/)
    assert.deepEqual(readdirSync(locked), [])
  } finally { chmodSync(locked, 0o700) }
})

test('DL17. a write or rename failure removes the temporary file and leaves nothing at the path', () => {
  const dir = mkdtempSync(join(tmpdir(), 'tlk-render-io-')), out = join(dir, 'n.jsonc')
  const failing = which => ({openSync, writeFileSync: which === 'write' ? () => { throw new Error('disk full') } : writeFileSync,
    renameSync: which === 'rename' ? () => { throw new Error('rename failed') } : renameSync})
  for (const which of ['write', 'rename']) {
    assert.throws(() => writeRendered(out, MARKER + ' x\n{}', failing(which)), which === 'write' ? /disk full/ : /rename failed/)
    assert.deepEqual(readdirSync(dir), [], `${which}: no temporary file and no config`)
  }
  // A temporary file this call did not create is never removed: the exclusive open fails first.
  const squatter = `${out}.${process.pid}.tmp`
  writeFileSync(squatter, 'someone else')
  assert.throws(() => writeRendered(out, MARKER + ' x\n{}'), /EEXIST/)
  assert.equal(readFileSync(squatter, 'utf8'), 'someone else')
  rmSync(squatter)
  writeRendered(out, MARKER + ' x\n{}')
  assert.equal(statSync(out).mode & 0o777, 0o600)
  assert.deepEqual(readdirSync(dir), ['n.jsonc'])
})
