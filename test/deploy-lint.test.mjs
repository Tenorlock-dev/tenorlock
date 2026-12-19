// D32 item 1: the staging template, renderer, deploy lint and the restricted fallback C0. Synthetic values only;
// nothing here reads the network or the account.
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, mkdtempSync, existsSync, mkdirSync, writeFileSync, cpSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'
import { lint, parseJsonc, KINDS } from '../scripts/deploy-lint.mjs'
import { render, safeOut } from '../scripts/render-staging.mjs'
import * as c0module from '../src/app/c0.ts'
const c0 = c0module.default
const C0_BODY = '{"error":"unavailable"}'

const ROOT = new URL('..', import.meta.url).pathname
const VALUES = {STAGING_HOST: 'staging.synthetic.example', TEAM: 'synthetic-team', ACCESS_AUD: 'a'.repeat(64),
  LEDGER_DB_ID: '11111111-2222-4333-8444-555555555555', CONTROL_DB_ID: '66666666-7777-4888-9999-aaaaaaaaaaaa', CONTROL_EPOCH: '1'}
const OUT = join(ROOT, '.wrangler/staging/test.jsonc')
const rendered = kind => render(kind, VALUES, OUT)
const clone = o => JSON.parse(JSON.stringify(o))

test('DL1. every kind renders from the tracked configs and passes in the gates that allow it, and only those', () => {
  for (const kind of KINDS) for (const gate of ['g1', 'g2a', 'g2b', 'g2c']) {
    const problems = lint(rendered(kind), {kind, gate})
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
  assert.deepEqual(lint(c0Config, {kind: 'c0', gate: 'g1'}), [])
  const app = parseJsonc(readFileSync(join(ROOT, 'wrangler.app.jsonc'), 'utf8'))
  const problems = lint(app, {kind: 'n', gate: 'g1'})
  for (const expected of ['exactly one custom domain', 'database_id must be a real ID', 'must name a staging database', 'ACCESS_ISSUER', 'ACCESS_AUD'])
    assert.ok(problems.some(p => p.includes(expected)), expected)
  assert.ok(!('INVITED_OPERATORS' in app.vars), 'the invite list is a secret, not a variable')
  assert.deepEqual(app.secrets.required, ['INVITED_OPERATORS', 'RECEIPT_KEYS', 'LOG_PSEUDONYM_KEY'])
  assert.deepEqual(app.services, [{binding: 'CHECKPOINT', service: 'tenorlock-checkpoint', entrypoint: 'AppGate'}])
  assert.equal(app.durable_objects, undefined, 'the app holds no Durable Object binding (D35)')
  assert.equal(app.migrations, undefined, 'tenorlock-app carries no Durable Object migration (D33)')
  assert.deepEqual(lint(parseJsonc(readFileSync(join(ROOT, 'wrangler.checkpoint.jsonc'), 'utf8')), {kind: 'checkpoint', gate: 'g1'}), [])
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
    ['n', c => { c.d1_databases[0].database_name = 'tenorlock-ledger' }, 'must name a staging database'],
    ['n', c => { delete c.ratelimits }, 'RATE_LIMIT binding is required'],
    ['n', c => { c.assets.run_worker_first = ['/api/*'] }, 'run_worker_first'],
    ['n', c => { c.vars.ACCESS_AUD = '{{ACCESS_AUD}}' }, 'unfilled {{PLACEHOLDER}}'],
    ['n', c => { c.env = {staging: {}} }, 'no named environments'],
    ['n', c => { c.name = 'tenorlock-app-n' }, 'name must be tenorlock-app'],
    // D33: the checkpoint Worker and the binding to it.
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
    const problems = lint(c, {kind, gate: kind === 'n-rpc' ? 'g2b' : 'g1'})
    assert.ok(problems.some(p => p.includes(expected)), `${expected}: got ${JSON.stringify(problems)}`)
  }
})

test('DL4. a tree without the RPC ceiling or the array refusal (such as 12435b7) is refused for n', () => {
  const empty = mkdtempSync(join(tmpdir(), 'tlk-lint-'))
  const problems = lint(rendered('n'), {kind: 'n', gate: 'g1', root: empty})
  assert.ok(problems.some(p => p.includes('migration 0007')))
  assert.ok(problems.some(p => p.includes('pre-D30 build')))
  assert.ok(problems.some(p => p.includes('pre-D32 build')))
  assert.ok(problems.some(p => p.includes('pre-D33 build')))
  // The D32 tree (26abd1c) has no checkpoint: refused for n as well.
  const d32 = mkdtempSync(join(tmpdir(), 'tlk-lint-d32-'))
  for (const f of ['migrations-ledger/0007_rpc_budget.sql', 'src/app/app.ts', 'src/chain/rpc.ts', 'src/app/auth.ts', 'src/app/store.ts']) {
    mkdirSync(join(d32, f, '..'), {recursive: true})
    cpSync(join(ROOT, f), join(d32, f))
  }
  const before = lint(rendered('n'), {kind: 'n', gate: 'g1', root: d32})
  assert.deepEqual(before, ['n: this tree does not check the recovery checkpoint (pre-D33 build)'], 'only the missing control migration 0005')
})

test('DL7. the checkpoint class may not restore itself, read bindings or reach the network', () => {
  const config = rendered('checkpoint')
  assert.deepEqual(lint(config, {kind: 'checkpoint', gate: 'g1'}), [])
  const worker = readFileSync(join(ROOT, 'src/checkpoint/worker.ts'), 'utf8')
  for (const bad of ['ctx.storage.onNextSessionRestoreBookmark(b)', 'await ctx.storage.getBookmarkForTime(0)', "await fetch('https://example.com')",
      'this.env.SECRET', "connect('host:1')", 'ctx.storage.deleteAll()']) {
    const root = mkdtempSync(join(tmpdir(), 'tlk-ck-'))
    mkdirSync(join(root, 'src/checkpoint'), {recursive: true})
    writeFileSync(join(root, 'src/checkpoint/worker.ts'), worker.replace('read() { return this.core.read() }', `read() { ${bad}; return this.core.read() }`))
    cpSync(join(ROOT, 'src/checkpoint/core.ts'), join(root, 'src/checkpoint/core.ts'))
    assert.ok(lint(config, {kind: 'checkpoint', gate: 'g1', root}).some(p => p.includes('may not restore itself')), bad)
  }
  // The app's entrypoint may not gain an administrative method (D35 item 5).
  const root = mkdtempSync(join(tmpdir(), 'tlk-ck-gate-'))
  mkdirSync(join(root, 'src/checkpoint'), {recursive: true})
  writeFileSync(join(root, 'src/checkpoint/worker.ts'), worker.replace('  abort(id: string) { return k(this.env).abort(id) }', '  abort(id: string) { return k(this.env).abort(id) }\n  reopen(epoch: number, seq: number, head: string, reason: ReopenReason) { return k(this.env).reopen(epoch, seq, head, reason) }'))
  cpSync(join(ROOT, 'src/checkpoint/core.ts'), join(root, 'src/checkpoint/core.ts'))
  assert.ok(lint(config, {kind: 'checkpoint', gate: 'g1', root}).some(p => p.includes('AppGate entrypoint exposes an administrative method')))
  // Its only HTTP answer is 404, from the Worker and from the object.
  assert.ok(worker.includes('export default {\n  fetch: () => new Response(null, {status: 404})\n}'), 'the Worker answers 404')
  assert.ok(worker.includes('fetch() { return new Response(null, {status: 404}) }'), 'the object answers 404')
})

test('DL5. the renderer writes only under .wrangler/ or outside the repository, and prints no value', () => {
  assert.throws(() => safeOut(join(ROOT, 'deploy/staging.jsonc')), /refusing/)
  assert.throws(() => safeOut(join(ROOT, 'wrangler.staging.jsonc')), /refusing/)
  assert.ok(safeOut(join(ROOT, '.wrangler/staging/n.jsonc')))
  const out = join(mkdtempSync(join(tmpdir(), 'tlk-render-')), 'n.jsonc')
  const env = {...process.env, TLK_STAGING_HOST: VALUES.STAGING_HOST, TLK_TEAM: VALUES.TEAM, TLK_ACCESS_AUD: VALUES.ACCESS_AUD,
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
