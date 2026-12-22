// The lab Worker's own configuration, local only, and the local run script. Static checks; nothing runs.
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { curvesStandIn, without } from './packages.mjs'

// JSONC: drops // and /* */ comments outside strings.
function jsonc(text) {
  let out = '', inString = false
  for (let i = 0; i < text.length; i++) {
    const c = text[i]
    if (inString) { out += c; if (c === '\\') out += text[++i]; else if (c === '"') inString = false; continue }
    if (c === '"') { inString = true; out += c; continue }
    if (c === '/' && text[i + 1] === '/') { while (i < text.length && text[i] !== '\n') i++; out += '\n'; continue }
    if (c === '/' && text[i + 1] === '*') { i = text.indexOf('*/', i + 2) + 1; continue }
    out += c
  }
  return JSON.parse(out)
}
const RAW = readFileSync('wrangler.lab.jsonc', 'utf8')
const CONFIG = jsonc(RAW)

test('LWR1. wrangler.lab.jsonc: the lab Worker, its assets with the Worker first, the pinned pass limits, unlock off and the testnet chain', () => {
  assert.equal(CONFIG.name, 'tenorlock-holder-lab')
  assert.equal(CONFIG.main, 'src/lab/main.ts')
  assert.deepEqual(CONFIG.assets, {directory: './lab/dist', binding: 'ASSETS', run_worker_first: true})
  assert.equal(CONFIG.vars.PASS_TTL_S, '86400')
  assert.equal(CONFIG.vars.FANOUT_PER_DAY, '5')
  assert.equal(CONFIG.vars.HOLDER_UNLOCK, 'off')
  assert.equal(CONFIG.vars.LAB_CHAIN_ID, '46630')
  assert.equal(CONFIG.vars.TURNSTILE_MODE, '')
  for (const k of ['LAB_ORIGIN', 'TOKEN_ADDRESS', 'TOKEN_DECIMALS', 'HOLDER_THRESHOLD']) assert.equal(CONFIG.vars[k], '', `${k} fails closed`)
  assert.deepEqual(CONFIG.d1_databases, [{binding: 'LAB', database_name: 'tenorlock-holder-lab', database_id: '00000000-0000-0000-0000-000000000000', migrations_dir: 'migrations-lab'}])
  assert.equal(CONFIG.ratelimits.length, 1)
  assert.equal(CONFIG.ratelimits[0].name, 'LAB_RATE_LIMIT')
  assert.deepEqual(CONFIG.secrets.required.sort(), ['LAB_ADDRESS_KEY', 'LAB_PASS_KEYS', 'LAB_RPC_URL', 'TURNSTILE_SECRET'])
  for (const s of CONFIG.secrets.required) assert.ok(!(s in CONFIG.vars), `${s} is a secret, not a var`)
})

test('LWR2. no exposure: no routes, custom domain, workers.dev or preview URL, no remote binding, no environments, invocation logs off, no mainnet value', () => {
  for (const k of ['route', 'routes', 'custom_domain', 'env', 'zone_id', 'account_id']) assert.ok(!(k in CONFIG), k)
  assert.equal(CONFIG.workers_dev, false)
  assert.equal(CONFIG.preview_urls, false)
  assert.doesNotMatch(RAW, /"remote"\s*:\s*true|custom_domain|"pattern"/)
  assert.equal(CONFIG.observability.logs.invocation_logs, false)
  assert.equal(CONFIG.observability.traces.enabled, false)
  assert.equal(CONFIG.observability.redact_query_string, true)
  assert.doesNotMatch(RAW, /\b4663n?\b|\b0x1237\b|alchemy|https?:\/\//i)
})

test('LWR3. the local run script keeps wrangler off the network and off any remote; package.json gains exactly the two lab scripts', () => {
  const dev = readFileSync('lab/dev.mjs', 'utf8')
  assert.match(dev, /run\('unshare', \['-rn', process\.execPath/)
  // wrangler runs only in the branch that executes inside the namespace.
  const inner = dev.indexOf('// Inside the namespace: loopback only.')
  assert.ok(inner > 0)
  const calls = [...dev.matchAll(/'wrangler'/g)].map(m => m.index)
  assert.equal(calls.length, 2)
  for (const at of calls) assert.ok(at > inner, 'wrangler started outside the isolated namespace')
  assert.match(dev, /WRANGLER_SEND_METRICS: 'false'/)
  assert.match(dev, /'dev', '-c', 'wrangler\.lab\.jsonc', '--local'/)
  assert.match(dev, /'d1', 'migrations', 'apply', 'LAB', '--local', '-c', 'wrangler\.lab\.jsonc'/)
  assert.doesNotMatch(dev, /--remote|\bdeploy\b|secret put|versions upload|wrangler login/)
  assert.match(dev, /TURNSTILE_MODE=local_stub/)
  // Its own local state, apart from the main app's (both configs use the all-zero placeholder D1 id).
  assert.match(dev, /const PERSIST = '\.wrangler\/state-lab'/)
  assert.equal([...dev.matchAll(/'--persist-to', PERSIST/g)].length, 2)
  // The child environment comes from an allowlist, never a copy of the shell's.
  assert.doesNotMatch(dev, /\.\.\.process\.env\b/)
  assert.match(dev, /const KEEP = \/\^\(PATH\|HOME\|TMPDIR\|LANG\|NODE_\[A-Z0-9_\]\+\)\$\//)
  assert.match(dev, /const env = \{\.\.\.Object\.fromEntries\(Object\.entries\(process\.env\)\.filter\(\(\[k\]\) => KEEP\.test\(k\)\)\), WRANGLER_SEND_METRICS: 'false', CI: '1'\}/)
  for (const m of dev.matchAll(/(?:spawn|spawnSync|run)\('npx'[^\n]*/g)) assert.match(m[0], /env\b|run\(/, 'every wrangler call gets the allowlisted env')
  assert.match(dev, /LAB_CHAIN_ID=46630/)
  const pkg = JSON.parse(readFileSync('package.json', 'utf8'))
  assert.equal(pkg.scripts['build:lab'], 'vue-tsc --noEmit -p lab && node lab/build.mjs')
  assert.equal(pkg.scripts['dev:lab'], 'node lab/dev.mjs')
  assert.equal(pkg.scripts['deploy:dev'], 'SITE_TARGET=dev wrangler deploy --env dev')
  assert.equal(Object.keys(pkg.scripts).filter(k => /lab/.test(k)).length, 2)
})

test('LWR4. the scheduled cleanup: one hourly cron trigger in the local configuration, and the Worker has a scheduled handler', async () => {
  assert.deepEqual(CONFIG.triggers, {crons: ['5 * * * *']})
  const { createLabWorker } = await import('../src/lab/worker.ts')
  assert.equal(typeof createLabWorker({verifier: {recoverPersonalSigner: async () => null}}).scheduled, 'function')
  // The production entry point the cron calls exports the same handler. It loads the curve library, which only a
  // signature check uses; with nothing installed, a stand-in that refuses every use lets it load.
  curvesStandIn()
  const main = (await import('../src/lab/main.ts')).default
  assert.equal(typeof main.scheduled, 'function')
  assert.equal(typeof main.fetch, 'function')
})

// ---- The production and rehearsal template (placeholders only) -----------------------------------------------------
const TEMPLATE_PATH = 'deploy/lab.production.template.jsonc'
const TEMPLATE_RAW = readFileSync(TEMPLATE_PATH, 'utf8')
const TEMPLATE = jsonc(TEMPLATE_RAW)
const PLACEHOLDERS = {
  rehearsal: ['REHEARSAL_LAB_DB_ID', 'REHEARSAL_LAB_HOST', 'REHEARSAL_HOLDER_THRESHOLD', 'REHEARSAL_RATE_LIMIT_NAMESPACE_ID', 'REHEARSAL_RPC_DAILY_CAP',
    'REHEARSAL_TOKEN_ADDRESS', 'REHEARSAL_TOKEN_DECIMALS'],
  production: ['HOLDER_THRESHOLD', 'LAB_DB_ID', 'LAB_HOST', 'RATE_LIMIT_NAMESPACE_ID', 'RPC_DAILY_CAP', 'TOKEN_ADDRESS', 'TOKEN_DECIMALS']
}
const strings = v => typeof v === 'string' ? [v] : Array.isArray(v) ? v.flatMap(strings) : v && typeof v === 'object' ? Object.values(v).flatMap(strings) : []
const fill = (v, values) => typeof v === 'string' ? v.replace(/\{\{([A-Z_]+)\}\}/g, (_, k) => values[k]) : Array.isArray(v) ? v.map(x => fill(x, values))
  : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, fill(x, values)])) : v

// The value checker as it would be after an edit of its one line of planned hosts: its own source with that line changed,
// loaded from memory. The checker itself takes no such option, so nothing but an edit of the file can do this.
async function checkerWithHosts(hosts) {
  const lines = readFileSync('deploy/lab-values.mjs', 'utf8').split('\n')
  const at = lines.flatMap((l, i) => l.startsWith('export const LAB_HOSTS = ') ? [i] : [])
  assert.equal(at.length, 1, 'the planned hosts are one line')
  lines[at[0]] = `export const LAB_HOSTS = Object.freeze(${JSON.stringify(hosts)})`
  return import('data:text/javascript,' + encodeURIComponent(lines.join('\n')))
}

test('LWR5. the lab production template: two overlay blocks, placeholders only, nothing deployable, unlock off', () => {
  assert.deepEqual(Object.keys(TEMPLATE), ['rehearsal', 'production'])
  for (const [kind, block] of Object.entries(TEMPLATE)) {
    assert.deepEqual(Object.keys(block).sort(), [...(kind === 'rehearsal' ? ['name'] : []), 'd1_databases', 'ratelimits', 'routes', 'triggers', 'vars'].sort(), kind)
    // Every setting the base configuration has, and nothing else; the fixed values are the base's own.
    assert.deepEqual(Object.keys(block.vars).sort(), Object.keys(CONFIG.vars).sort(), kind)
    for (const k of ['PASS_TTL_S', 'FANOUT_PER_DAY', 'HOLDER_UNLOCK', 'TURNSTILE_MODE']) assert.equal(block.vars[k], CONFIG.vars[k], `${kind} ${k}`)
    assert.equal(block.vars.HOLDER_UNLOCK, 'off')
    assert.deepEqual(block.triggers, CONFIG.triggers)
    assert.deepEqual(block.ratelimits.map(r => [r.name, r.simple]), CONFIG.ratelimits.map(r => [r.name, r.simple]))
    assert.deepEqual(block.d1_databases.map(d => [d.binding, d.migrations_dir]), [['LAB', 'migrations-lab']])
    assert.equal(block.routes.length, 1)
    assert.equal(block.routes[0].custom_domain, true)
    // The placeholder names, exactly, and every variable value is a placeholder or a fixed safe constant.
    const used = [...new Set(strings(block).flatMap(s => [...s.matchAll(/\{\{([A-Z_]+)\}\}/g)].map(m => m[1])))].sort()
    assert.deepEqual(used, [...PLACEHOLDERS[kind]].sort(), kind)
    for (const s of strings(block)) {
      const bare = s.replace(/\{\{[A-Z_]+\}\}/g, '')
      assert.doesNotMatch(bare, /[0-9a-f]{8}-[0-9a-f]{4}-|0x[0-9a-fA-F]{6,}|[A-Za-z0-9_-]{32,}|alchemy|\.(com|io|org|net|dev|xyz|app)\b/i, `${kind}: ${s}`)
    }
  }
  assert.equal(TEMPLATE.rehearsal.vars.LAB_CHAIN_ID, '46630')
  assert.equal(TEMPLATE.production.vars.LAB_CHAIN_ID, '4663')
  assert.notEqual(TEMPLATE.rehearsal.d1_databases[0].database_name, TEMPLATE.production.d1_databases[0].database_name)
  // The rehearsal is its own Worker: a rendered rehearsal deploy can never replace the production one. Production
  // keeps the base name.
  assert.equal(TEMPLATE.rehearsal.name, 'tenorlock-holder-lab-rehearsal')
  assert.notEqual(TEMPLATE.rehearsal.name, CONFIG.name)
  assert.ok(!('name' in TEMPLATE.production))
  assert.equal({...CONFIG, ...TEMPLATE.production}.name, 'tenorlock-holder-lab')
  for (const k of ['main', 'account_id', 'workers_dev', 'secrets', 'assets']) for (const b of Object.values(TEMPLATE)) assert.ok(!(k in b), k)
  // The comments carry no value either: no ID, key, address, real hostname or provider name.
  const comments = TEMPLATE_RAW.split('\n').filter(l => l.trimStart().startsWith('//')).join('\n').replace(/\{\{[A-Z_]+\}\}/g, '')
  assert.doesNotMatch(comments, /[0-9a-f]{8}-[0-9a-f]{4}-|0x[0-9a-fA-F]{6,}|[A-Za-z0-9_-]{32,}|alchemy|\.(com|io|org|net|dev|xyz|app)\b/i)
  // The four secrets are named, never valued.
  for (const s of CONFIG.secrets.required) assert.match(TEMPLATE_RAW, new RegExp(`^//\\s+${s}\\s`, 'm'), s)
  assert.match(TEMPLATE_RAW, /VITE_TURNSTILE_SITEKEY/)
})

test('LWR6. the template cannot be deployed by accident: no Wrangler file name, no package script, and only the renderer reads it', () => {
  assert.doesNotMatch(TEMPLATE_PATH, /wrangler/)
  const pkg = JSON.parse(readFileSync('package.json', 'utf8'))
  assert.doesNotMatch(JSON.stringify(pkg.scripts), /lab\.production|deploy\//)
  for (const f of ['lab/dev.mjs', 'lab/build.mjs', 'lab/preview.mjs', 'src/lab/worker.ts', 'src/lab/config.ts', 'src/lab/main.ts'])
    assert.doesNotMatch(readFileSync(f, 'utf8'), /lab\.production\.template/, f)
  const readers = ['scripts', 'deploy', 'lab', 'src/lab'].flatMap(dir => readdirSync(dir).filter(f => /\.(mjs|ts)$/.test(f)).map(f => `${dir}/${f}`))
    .filter(f => /readFileSync|read\(/.test(readFileSync(f, 'utf8')) && /lab\.production\.template/.test(readFileSync(f, 'utf8')))
  assert.deepEqual(readers, ['deploy/lab-render.mjs'])
})

test('LWR7. fail closed with the placeholders as they are; complete with synthetic values, for both blocks', async () => {
  const { labConfig, LabConfigError } = await import('../src/lab/config.ts')
  const { createLabWorker } = await import('../src/lab/worker.ts')
  const SYNTH = {LAB_RPC_URL: '', LAB_PASS_KEYS: `k1:${Buffer.from('tenorlock-lab-synthetic-pass-key-1').toString('base64url')}`,
    LAB_ADDRESS_KEY: Buffer.from('tenorlock-lab-synthetic-address-key').toString('base64url'), TURNSTILE_SECRET: 'synthetic-turnstile-secret'}
  for (const [kind, block] of Object.entries(TEMPLATE)) {
    const raw = {...block.vars, ...SYNTH, HOLDER_UNLOCK: 'on', LAB_RPC_URL: kind === 'production' ? 'https://robinhood-mainnet.g.alchemy.com/v2/synthetic000' : 'https://rpc.testnet.chain.robinhood.com/'}
    assert.throws(() => labConfig(raw), LabConfigError, `${kind}: placeholders must not configure`)
    const worker = createLabWorker({verifier: {recoverPersonalSigner: async () => null}, log: () => {}})
    // Even with the switch on, the placeholders alone keep every holder route closed: the configuration is refused.
    const challenge = env => worker.fetch(new Request('https://lab.example.test/api/lab/challenge', {method: 'POST',
      headers: {'content-type': 'application/json'}, body: '{"address":"0x7e57000000000000000000000000000000000003","turnstile":"x"}'}), env)
    const refused = async (env, outcome, what) => { const r = await challenge(env); assert.equal(r.status, 503, what); assert.deepEqual(await r.json(), {outcome}, what) }
    await refused(raw, 'unavailable', `${kind}: all placeholders`)
    const values = Object.fromEntries(PLACEHOLDERS[kind].map(p => [p, /HOST/.test(p) ? 'lab.example.test' : /ADDRESS/.test(p) ? '0x7e57000000000000000000000000000000000001'
      : /DECIMALS/.test(p) ? '18' : /THRESHOLD/.test(p) ? '1000000000000000000000' : /CAP/.test(p) ? '1000' : /NAMESPACE/.test(p) ? '1001'
      : '00000000-0000-4000-8000-000000000001']))
    // Each placeholder on its own: everything else filled, that one left as it is, and the lab still refuses.
    for (const p of PLACEHOLDERS[kind]) {
      const vars = Object.entries(block.vars).filter(([, v]) => v.includes(`{{${p}}}`)).map(([k]) => k)
      if (!vars.length) continue   // a binding ID (database, rate limit), outside the Worker's settings
      const partial = fill(block.vars, {...values, [p]: `{{${p}}}`})
      const env = {...raw, ...partial, HOLDER_UNLOCK: 'on'}
      assert.throws(() => labConfig(env), e => e instanceof LabConfigError && vars.includes(e.field), `${kind}: ${p}`)
      await refused(env, 'unavailable', `${kind}: ${p}`)
    }
    const rendered = fill(block, values)
    assert.deepEqual(strings(rendered).filter(s => s.includes('{{')), [])
    const config = labConfig({...rendered.vars, ...raw, ...rendered.vars, LAB_RPC_URL: raw.LAB_RPC_URL})
    assert.equal(config.chainId, kind === 'production' ? 4663 : 46630)
    assert.equal(config.origin, 'https://lab.example.test')
    // Complete and valid, the block's own switch (off) still keeps every holder route closed, now as unlock_off.
    assert.equal(rendered.vars.HOLDER_UNLOCK, 'off')
    await refused({...raw, ...rendered.vars, LAB_RPC_URL: raw.LAB_RPC_URL}, 'unlock_off', `${kind}: rendered, switch off`)
  }
})

test('LWR8. the values a renderer may fill are checked before any file is written: database and namespace IDs, and a lab host of its own', async () => {
  // The planned hosts set to example names, so that every rule below is tested apart from the two real hosts (LWR12).
  const { checkLabValues, checkLabBlocks, LabValuesError, LAB_VALUE_NAMES } = await checkerWithHosts({production: 'lab.example.test', rehearsal: 'lab-rehearsal.example.test'})
  for (const kind of ['production', 'rehearsal']) assert.deepEqual([...LAB_VALUE_NAMES[kind]].sort(), [...PLACEHOLDERS[kind]].sort(), 'the checker knows exactly the template placeholders')
  assert.deepEqual(Object.keys(LAB_VALUE_NAMES).sort(), Object.keys(PLACEHOLDERS).sort())
  const PUBLIC = ['example.test', 'www.example.test']
  const good = {
    production: {LAB_DB_ID: '00000000-0000-4000-8000-000000000001', RATE_LIMIT_NAMESPACE_ID: '1001', LAB_HOST: 'lab.example.test',
      TOKEN_ADDRESS: '0x7e57000000000000000000000000000000000001', TOKEN_DECIMALS: '18', HOLDER_THRESHOLD: '1000', RPC_DAILY_CAP: '1000'},
    rehearsal: {REHEARSAL_LAB_DB_ID: '00000000-0000-4000-8000-000000000002', REHEARSAL_RATE_LIMIT_NAMESPACE_ID: '1002', REHEARSAL_LAB_HOST: 'lab-rehearsal.example.test',
      REHEARSAL_TOKEN_ADDRESS: '0x7e57000000000000000000000000000000000001', REHEARSAL_TOKEN_DECIMALS: '18', REHEARSAL_HOLDER_THRESHOLD: '1000', REHEARSAL_RPC_DAILY_CAP: '1000'}
  }
  for (const kind of ['production', 'rehearsal']) {
    assert.deepEqual(Object.keys(good[kind]).sort(), [...PLACEHOLDERS[kind]].sort())
    assert.doesNotThrow(() => checkLabValues(kind, good[kind], {taken: PUBLIC}))
  }
  const bad = (kind, change, field) => assert.throws(() => checkLabValues(kind, {...good[kind], ...change}, {taken: PUBLIC}),
    e => e.message === `lab values: ${field}`, `${kind} ${JSON.stringify(change)}`)
  // A bad host is refused, and is still refused by the other rules if the planned host were edited to that very name.
  const badHost = async (kind, host) => {
    const field = kind === 'production' ? 'LAB_HOST' : 'REHEARSAL_LAB_HOST'
    bad(kind, {[field]: host}, field)
    const edited = await checkerWithHosts({production: 'lab.example.test', rehearsal: 'lab-rehearsal.example.test', [kind]: host})
    assert.equal(edited.LAB_HOSTS[kind], host)
    assert.throws(() => edited.checkLabValues(kind, {...good[kind], [field]: host}, {taken: PUBLIC}), e => e.message === `lab values: ${field}`, `${kind} planned as ${host}`)
  }
  // An empty database ID would let Wrangler provision a new database; anything but a lowercase UUID is refused.
  for (const id of ['', ' ', '{{LAB_DB_ID}}', 'synthetic-id', '00000000-0000-4000-8000-00000000000G', '00000000-0000-4000-8000-000000000001 '])
    bad('production', {LAB_DB_ID: id}, 'LAB_DB_ID')
  for (const ns of ['', '0', '-1', '1.5', '1e3', '01', 'abc', '12345678901']) bad('production', {RATE_LIMIT_NAMESPACE_ID: ns}, 'RATE_LIMIT_NAMESPACE_ID')
  // The lab host is never the public site's apex or any of its hosts, never a placeholder, and always a plain lowercase name.
  for (const host of ['example.test', 'www.example.test', 'EXAMPLE.test', '', 'lab', 'https://lab.example.test', 'lab.example.test/', '{{LAB_HOST}}', 'lab..example.test'])
    await badHost('production', host)
  await badHost('rehearsal', 'www.example.test')
  // Every placeholder of the block needs a value, nothing else is accepted, and no value may still hold a placeholder.
  const {RPC_DAILY_CAP: _, ...missing} = good.production
  assert.throws(() => checkLabValues('production', missing, {taken: PUBLIC}), /lab values: RPC_DAILY_CAP/)
  assert.throws(() => checkLabValues('production', {...good.production, EXTRA: 'x'}, {taken: PUBLIC}), /lab values: EXTRA/)
  bad('production', {TOKEN_DECIMALS: '{{TOKEN_DECIMALS}}'}, 'TOKEN_DECIMALS')
  assert.throws(() => checkLabValues('staging', good.production, {taken: PUBLIC}), /lab values: kind/)
  // The public hosts must be given: a check against nothing proves nothing.
  assert.throws(() => checkLabValues('production', good.production, {taken: []}), /lab values: taken/)
  // Every value is plain: no quote, backslash, space or line break can reach a rendered file, whatever the renderer does.
  for (const v of ['1000"}, "workers_dev": true, "x": {"a": "', '10\\00', '1000\n', ' 18', '18 ', '1 000', "1'0"])
    bad('production', {RPC_DAILY_CAP: v}, 'RPC_DAILY_CAP')
  bad('production', {TOKEN_DECIMALS: ' 18'}, 'TOKEN_DECIMALS')
  // A UUID is lowercase and never the all-zero one (the base configuration's own "no database" placeholder).
  for (const id of ['00000000-0000-4000-8000-00000000000A', '00000000-0000-0000-0000-000000000000', JSON.parse(JSON.stringify(CONFIG.d1_databases[0].database_id))])
    bad('production', {LAB_DB_ID: id}, 'LAB_DB_ID')
  // A host is a name, not an address.
  for (const host of ['192.0.2.1', '10.0.0.1', 'lab.example.123']) await badHost('production', host)
  // The taken list itself must be real hostnames, or the comparison would be meaningless.
  for (const taken of [['https://example.test'], ['Example.test'], ['example.test', ''], 'example.test'])
    assert.throws(() => checkLabValues('production', good.production, {taken}), /lab values: taken/, JSON.stringify(taken))
  // Names from the object prototype are not kinds, and the refusal is the checker's own error.
  for (const kind of ['__proto__', 'constructor', 'toString'])
    assert.throws(() => checkLabValues(kind, good.production, {taken: PUBLIC}), e => e instanceof LabValuesError && e.field === 'kind', kind)
  // Both blocks together: the rehearsal never shares the production database, namespace or host.
  assert.doesNotThrow(() => checkLabBlocks(good, {publicHosts: PUBLIC}))
  const pair = (rehearsal, field) => assert.throws(() => checkLabBlocks({...good, rehearsal: {...good.rehearsal, ...rehearsal}}, {publicHosts: PUBLIC}),
    e => e instanceof LabValuesError && e.field === field, JSON.stringify(rehearsal))
  pair({REHEARSAL_LAB_DB_ID: good.production.LAB_DB_ID}, 'REHEARSAL_LAB_DB_ID')
  pair({REHEARSAL_RATE_LIMIT_NAMESPACE_ID: good.production.RATE_LIMIT_NAMESPACE_ID}, 'REHEARSAL_RATE_LIMIT_NAMESPACE_ID')
  pair({REHEARSAL_LAB_HOST: good.production.LAB_HOST}, 'REHEARSAL_LAB_HOST')
  pair({REHEARSAL_LAB_HOST: 'example.test'}, 'REHEARSAL_LAB_HOST')
  // The same two host cases with the planned hosts edited to match: both environments on one host, and the apex.
  for (const host of [good.production.LAB_HOST, 'example.test']) {
    const edited = await checkerWithHosts({production: good.production.LAB_HOST, rehearsal: host})
    const values = {...good.rehearsal, REHEARSAL_LAB_HOST: host}
    assert.throws(() => edited.checkLabBlocks({...good, rehearsal: values}, {publicHosts: PUBLIC}), e => e.field === 'REHEARSAL_LAB_HOST', host)
    assert.throws(() => edited.checkLabRehearsal(values, {publicHosts: PUBLIC}), e => e.field === 'REHEARSAL_LAB_HOST', `${host}, rehearsal alone`)
  }
  assert.throws(() => checkLabBlocks({production: good.production}, {publicHosts: PUBLIC}), /lab values: rehearsal/)
  // The public site's own apex and www host are refused whatever the caller passes, and so is any host that is not a
  // subdomain (two labels) or that is a platform default domain.
  for (const host of ['tenorlock.com', 'www.tenorlock.com', 'labsite.test', 'lab.workers.dev', 'tenorlock-holder-lab.someone.workers.dev', 'lab.pages.dev'])
    await badHost('production', host)
  // IDs another Worker of this repository already uses are refused: its databases and its rate-limit namespace.
  for (const id of ['0147f845-bb9f-4392-9cb4-3120580fad8c', '05a23682-1455-4715-91b5-62d1f8950fe0', '00000000-0000-0000-0000-000000000001'])
    bad('production', {LAB_DB_ID: id}, 'LAB_DB_ID')
  bad('rehearsal', {REHEARSAL_RATE_LIMIT_NAMESPACE_ID: '4601'}, 'REHEARSAL_RATE_LIMIT_NAMESPACE_ID')
  // The checker reads no file and no environment: it is given everything it checks.
  const source = readFileSync('deploy/lab-values.mjs', 'utf8')
  assert.doesNotMatch(source, /node:|process\.|import\s|require\(|fetch\(/)
})

test('LWR9. the value checker knows every ID and public host used by the other Worker configurations of the repository', async () => {
  const { LAB_HOSTS, REPOSITORY_IDS, PUBLIC_APEX, checkLabValues } = await import('../deploy/lab-values.mjs')
  // Every Wrangler configuration in the repository except the lab's own (dependencies and local state excluded).
  const configs = []
  const scan = dir => { for (const e of readdirSync(dir, {withFileTypes: true})) {
    if (['node_modules', '.wrangler', '.git', 'dist'].includes(e.name)) continue
    const p = dir === '.' ? e.name : `${dir}/${e.name}`
    if (e.isDirectory()) scan(p); else if (/^wrangler(\.[a-z0-9-]+)?\.jsonc?$/.test(e.name) && p !== 'wrangler.lab.jsonc') configs.push(p)
  } }
  scan('.')
  assert.ok(configs.includes('wrangler.jsonc') && configs.includes('wrangler.app.jsonc') && configs.includes('coming-soon/wrangler.jsonc'), configs.join())
  const found = {databases: new Set(), namespaces: new Set(), hosts: new Set()}
  for (const f of configs) {
    const text = readFileSync(f, 'utf8')
    for (const m of text.matchAll(/"(?:preview_)?database_id"\s*:\s*"([^"{}]+)"/g)) found.databases.add(m[1])
    for (const m of text.matchAll(/"namespace_id"\s*:\s*"([^"{}]+)"/g)) found.namespaces.add(m[1])
    for (const m of text.matchAll(/"pattern"\s*:\s*"([^"{}/*]+)/g)) found.hosts.add(m[1])
  }
  assert.ok(found.databases.size >= 3 && found.namespaces.has('4601') && found.hosts.has('tenorlock.com'))
  for (const id of found.databases) assert.ok(REPOSITORY_IDS.databases.includes(id), `database ${id} is not known to the checker`)
  for (const id of found.namespaces) assert.ok(REPOSITORY_IDS.namespaces.includes(id), `namespace ${id} is not known to the checker`)
  for (const host of found.hosts) assert.ok(PUBLIC_APEX.includes(host.replace(/^www\./, '')), `host ${host} is not known to the checker`)
  // And each of them is refused in practice, in both blocks.
  const base = {LAB_DB_ID: '00000000-0000-4000-8000-000000000001', RATE_LIMIT_NAMESPACE_ID: '1001', LAB_HOST: LAB_HOSTS.production,
    TOKEN_ADDRESS: '0x7e57000000000000000000000000000000000001', TOKEN_DECIMALS: '18', HOLDER_THRESHOLD: '1000', RPC_DAILY_CAP: '1000'}
  assert.doesNotThrow(() => checkLabValues('production', base, {taken: ['example.test']}))
  for (const id of found.databases) assert.throws(() => checkLabValues('production', {...base, LAB_DB_ID: id}, {taken: ['example.test']}), /LAB_DB_ID/, id)
  for (const id of found.namespaces) assert.throws(() => checkLabValues('production', {...base, RATE_LIMIT_NAMESPACE_ID: id}, {taken: ['example.test']}), /RATE_LIMIT_NAMESPACE_ID/, id)
  for (const host of found.hosts) for (const h of [host, `www.${host}`]) {
    assert.throws(() => checkLabValues('production', {...base, LAB_HOST: h}, {taken: ['example.test']}), /LAB_HOST/, h)
    const edited = await checkerWithHosts({production: h, rehearsal: 'lab-rehearsal.example.test'})
    assert.throws(() => edited.checkLabValues('production', {...base, LAB_HOST: h}, {taken: ['example.test']}), /LAB_HOST/, `planned as ${h}`)
  }
})

const VERIFIED_WRANGLER = '4.176.0', RECHECK = 'the documented order was verified against this Wrangler; re-check it after an upgrade'
test('LWR10. the first-deploy path the lab relies on: the required secrets, and the Wrangler version it was verified against', () => {
  assert.deepEqual([...CONFIG.secrets.required].sort(), ['LAB_ADDRESS_KEY', 'LAB_PASS_KEYS', 'LAB_RPC_URL', 'TURNSTILE_SECRET'])
  assert.equal(JSON.parse(readFileSync('package-lock.json', 'utf8')).packages['node_modules/wrangler'].version, VERIFIED_WRANGLER, RECHECK)
})

test('LWR10 (installed Wrangler). required secrets refuse a first deploy without them, and deploy takes them from a piped JSON secrets file', {skip: without('wrangler')}, () => {
  const version = JSON.parse(readFileSync('node_modules/wrangler/package.json', 'utf8')).version
  assert.equal(version, VERIFIED_WRANGLER, RECHECK)
  const cli = readFileSync('node_modules/wrangler/wrangler-dist/cli.js', 'utf8')
  // A first deploy with secrets.required and the secrets missing is refused; secrets from --secrets-file count as present.
  assert.match(cli, /const inheritedSecrets = config\.secrets\.required\.filter\(\(secretName\) => !\(secretName in bindings\)\);/)
  assert.match(cli, /if \(options\.type === "deploy" && !options\.workerExists\) throw new UserError\$1\(`The following required secrets have not been set/)
  assert.match(cli, /if \(props\.secretsFile\) \{\n\t\tconst secretsResult = await parseBulkInputToObject\(props\.secretsFile, false, parseAndExpandDotEnv\);\n\t\tif \(secretsResult\) for \(const \[secretName, secretValue\] of Object\.entries\(secretsResult\.content\)\) bindings\[secretName\] = \{\n\t\t\ttype: "secret_text",/)
  // The file is read whole and JSON is taken as is (no dotenv expansion); /dev/stdin is the documented way to pipe it.
  assert.match(cli, /const fileContent = readFileSync\$37\(node_path\.default\.resolve\(input\)\);\n\t\ttry \{\n\t\t\tcontent = parseJSON\(fileContent\);/)
  assert.match(cli, /Pipe the secrets in and pass \\`\/dev\/stdin\\` as the path instead/)
  assert.match(cli, /"secrets-file": \{\n\t\t\tdescribe: "Path to a file containing secrets to upload with the version/)
})

test('LWR11. an empty or missing secret in the first deploy fails closed: the configuration is refused on that very secret', async () => {
  const { labConfig, LabConfigError } = await import('../src/lab/config.ts')
  const { settings } = await import('./lab-fixtures.mjs')
  assert.doesNotThrow(() => labConfig(settings()))
  for (const name of ['LAB_RPC_URL', 'TURNSTILE_SECRET', 'LAB_PASS_KEYS', 'LAB_ADDRESS_KEY']) {
    for (const value of ['', undefined])
      assert.throws(() => labConfig(settings({[name]: value})), e => e instanceof LabConfigError && e.field === name, `${name}=${value}`)
  }
})

test('LWR12. each environment accepts exactly its one planned host: a swap, any other name and any option a caller invents are refused', async () => {
  const { LAB_HOSTS, checkLabValues, checkLabBlocks, checkLabRehearsal } = await import('../deploy/lab-values.mjs')
  assert.deepEqual(LAB_HOSTS, {production: 'lab.tenorlock.com', rehearsal: 'lab-rehearsal.tenorlock.com'})
  assert.throws(() => { LAB_HOSTS.production = 'lab.example.test' }, TypeError, 'the planned hosts cannot be changed by a caller')
  const publicHosts = ['tenorlock.com', 'www.tenorlock.com']
  const facts = {TOKEN_ADDRESS: '0x7e57000000000000000000000000000000000001', TOKEN_DECIMALS: '18', HOLDER_THRESHOLD: '1000', RPC_DAILY_CAP: '1000'}
  const good = {
    production: {...facts, LAB_DB_ID: '00000000-0000-4000-8000-000000000001', RATE_LIMIT_NAMESPACE_ID: '1001', LAB_HOST: LAB_HOSTS.production},
    rehearsal: Object.fromEntries(Object.entries({...facts, LAB_DB_ID: '00000000-0000-4000-8000-000000000002', RATE_LIMIT_NAMESPACE_ID: '1002', LAB_HOST: LAB_HOSTS.rehearsal})
      .map(([k, v]) => [`REHEARSAL_${k}`, v]))
  }
  assert.doesNotThrow(() => checkLabBlocks(good, {publicHosts}))
  assert.doesNotThrow(() => checkLabRehearsal(good.rehearsal, {publicHosts}))
  const others = ['lab.example.test', 'app.tenorlock.com', 'lab2.tenorlock.com', 'x.lab.tenorlock.com', 'LAB.tenorlock.com', 'lab.tenorlock.com.', 'lab.tenorlock.com.example.test',
    'lab-tenorlock.com', 'lab.tenorlock.co', 'tenorlock.com', 'www.tenorlock.com', 'lab.workers.dev']
  for (const host of [...others, LAB_HOSTS.rehearsal]) {
    const production = {...good.production, LAB_HOST: host}
    assert.throws(() => checkLabValues('production', production, {taken: publicHosts}), e => e.field === 'LAB_HOST', host)
    assert.throws(() => checkLabBlocks({...good, production}, {publicHosts}), e => e.field === 'LAB_HOST', host)
    // No option opens another host.
    for (const option of [{hosts: {production: host}}, {LAB_HOSTS: {production: host}}, {planned: host}, {test: true}])
      assert.throws(() => checkLabValues('production', production, {taken: publicHosts, ...option}, option), e => e.field === 'LAB_HOST', host)
  }
  for (const host of [...others, LAB_HOSTS.production]) {
    const rehearsal = {...good.rehearsal, REHEARSAL_LAB_HOST: host}
    assert.throws(() => checkLabValues('rehearsal', rehearsal, {taken: publicHosts}), e => e.field === 'REHEARSAL_LAB_HOST', host)
    assert.throws(() => checkLabBlocks({...good, rehearsal}, {publicHosts}), e => e.field === 'REHEARSAL_LAB_HOST', host)
    assert.throws(() => checkLabRehearsal(rehearsal, {publicHosts}), e => e.field === 'REHEARSAL_LAB_HOST', host)
  }
  // Both environments swapped at once.
  assert.throws(() => checkLabBlocks({production: {...good.production, LAB_HOST: LAB_HOSTS.rehearsal}, rehearsal: {...good.rehearsal, REHEARSAL_LAB_HOST: LAB_HOSTS.production}}, {publicHosts}), /LAB_HOST/)
  // The rehearsal alone is checked as fully as with production, and never against nothing.
  for (const [name, value] of [['REHEARSAL_LAB_DB_ID', ''], ['REHEARSAL_RATE_LIMIT_NAMESPACE_ID', '4601'], ['REHEARSAL_TOKEN_DECIMALS', ' 18'], ['LAB_DB_ID', 'x']])
    assert.throws(() => checkLabRehearsal({...good.rehearsal, [name]: value}, {publicHosts}), e => e.field === name, name)
  assert.throws(() => checkLabRehearsal(null, {publicHosts}), /lab values: values/)
})
