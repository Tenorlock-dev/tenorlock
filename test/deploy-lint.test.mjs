// D32 item 1: the staging template, renderer, deploy lint and the restricted fallback C0. Synthetic values only;
// nothing here reads the network or the account.
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, mkdtempSync, existsSync } from 'node:fs'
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
  assert.deepEqual(app.secrets.required, ['INVITED_OPERATORS', 'RECEIPT_KEYS'])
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
    ['n', c => { c.name = 'tenorlock-app-n' }, 'name must be tenorlock-app']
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
