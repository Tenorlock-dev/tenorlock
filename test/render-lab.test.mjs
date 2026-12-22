// The renderer of the holder lab's deploy configuration, deploy/lab-render.mjs. Synthetic values only. Most rules are
// tested on the pure function; the file rules run the real command, in a small copy of the checkout made for the test.
import test, { after, describe } from 'node:test'
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { chmodSync, cpSync, existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { parseJsonc } from '../scripts/deploy-lint.mjs'
import { labConfig } from '../src/lab/config.ts'
import { readLabValues } from '../coming-soon/scripts/release-check.mjs'
import { LAB_HOSTS, LAB_VALUE_NAMES } from '../deploy/lab-values.mjs'
import { checkSeparate, LabRenderError, MARKER, outputName, parseValues, renderLab } from '../deploy/lab-render.mjs'

const ROOT = realpathSync(fileURLToPath(new URL('..', import.meta.url)))
const BASE = parseJsonc(readFileSync('wrangler.lab.jsonc', 'utf8'))
const TEMPLATE = parseJsonc(readFileSync('deploy/lab.production.template.jsonc', 'utf8'))
const PRODUCTION = {LAB_HOST: LAB_HOSTS.production, LAB_DB_ID: '00000000-0000-4000-8000-0000000000a1', RATE_LIMIT_NAMESPACE_ID: '91001',
  TOKEN_ADDRESS: '0x7e57000000000000000000000000000000000001', TOKEN_DECIMALS: '18', HOLDER_THRESHOLD: '7770000000000000000001', RPC_DAILY_CAP: '20001'}
const REHEARSAL = {REHEARSAL_LAB_HOST: LAB_HOSTS.rehearsal, REHEARSAL_LAB_DB_ID: '00000000-0000-4000-8000-0000000000b2', REHEARSAL_RATE_LIMIT_NAMESPACE_ID: '92002',
  REHEARSAL_TOKEN_ADDRESS: '0x7e57000000000000000000000000000000000002', REHEARSAL_TOKEN_DECIMALS: '6', REHEARSAL_HOLDER_THRESHOLD: '8880000002', REHEARSAL_RPC_DAILY_CAP: '999'}
const BOTH = {production: PRODUCTION, rehearsal: REHEARSAL}
const copy = v => structuredClone(v)
const render = (block, change = {}) => renderLab({block, values: BOTH, base: BASE, template: TEMPLATE, root: '/checkout', ...change})
const refused = (f, pattern, what) => assert.throws(f, e => e instanceof LabRenderError && pattern.test(e.message), what)

test('RL1. both blocks render completely: names, host, resources, chain, limits, absolute paths and nothing else', () => {
  for (const [block, v, worker, chain] of [['production', PRODUCTION, 'tenorlock-holder-lab', '4663'],
    ['rehearsal', Object.fromEntries(Object.entries(REHEARSAL).map(([k, x]) => [k.replace('REHEARSAL_', ''), x])), 'tenorlock-holder-lab-rehearsal', '46630']]) {
    const {config, text} = render(block)
    assert.deepEqual(config, {
      name: worker, main: '/checkout/src/lab/main.ts', compatibility_date: BASE.compatibility_date,
      assets: {directory: '/checkout/lab/dist', binding: 'ASSETS', run_worker_first: true}, triggers: {crons: ['5 * * * *']}, workers_dev: false, preview_urls: false,
      d1_databases: [{binding: 'LAB', database_name: worker, database_id: v.LAB_DB_ID, migrations_dir: '/checkout/migrations-lab'}],
      ratelimits: [{name: 'LAB_RATE_LIMIT', namespace_id: v.RATE_LIMIT_NAMESPACE_ID, simple: {limit: 20, period: 60}}],
      vars: {LAB_ORIGIN: `https://${v.LAB_HOST}`, LAB_CHAIN_ID: chain, TOKEN_ADDRESS: v.TOKEN_ADDRESS, TOKEN_DECIMALS: v.TOKEN_DECIMALS, HOLDER_THRESHOLD: v.HOLDER_THRESHOLD,
        PASS_TTL_S: '86400', FANOUT_PER_DAY: '5', RPC_DAILY_CAP: v.RPC_DAILY_CAP, HOLDER_UNLOCK: 'off', TURNSTILE_MODE: ''},
      secrets: {required: ['LAB_RPC_URL', 'LAB_PASS_KEYS', 'LAB_ADDRESS_KEY', 'TURNSTILE_SECRET']}, observability: BASE.observability,
      routes: [{pattern: v.LAB_HOST, custom_domain: true}]
    }, block)
    assert.equal(config.observability.logs.invocation_logs, false)
    assert.ok(text.split('\n')[0].startsWith(MARKER) && text.split('\n')[0].includes(block))
    assert.deepEqual(parseJsonc(text), config)
    assert.doesNotMatch(text, /\{\{|k1:|\/v2\//, 'no placeholder and none of the made-up secrets')
    // The website's release check reads the same file.
    assert.deepEqual(readLabValues(text), {LAB_CHAIN_ID: chain, TOKEN_ADDRESS: v.TOKEN_ADDRESS, TOKEN_DECIMALS: v.TOKEN_DECIMALS, LAB_ORIGIN: `https://${v.LAB_HOST}`, crons: ['5 * * * *']})
  }
})

test('RL2. the rehearsal renders alone only with an explicit "production": null; production always needs both blocks', () => {
  const alone = {production: null, rehearsal: REHEARSAL}
  assert.deepEqual(render('rehearsal', {values: alone}).config, render('rehearsal').config, 'the same file with and without production')
  assert.deepEqual(parseValues(JSON.stringify(alone)), alone)
  refused(() => render('production', {values: alone}), /both blocks/)
  refused(() => render('rehearsal', {values: {rehearsal: REHEARSAL}}), /no production entry/)
  refused(() => parseValues(JSON.stringify({rehearsal: REHEARSAL})), /no production entry.*null/)
  refused(() => parseValues(JSON.stringify({production: PRODUCTION})), /no rehearsal entry/)
  for (const rehearsal of [null, [], 'x', 1]) refused(() => parseValues(JSON.stringify({production: PRODUCTION, rehearsal})), /rehearsal must be an object/)
  for (const production of [[], '', 0, false]) refused(() => parseValues(JSON.stringify({production, rehearsal: REHEARSAL})), /production must be an object/)
  for (const block of ['production', 'rehearsal']) {
    refused(() => render(block, {values: {production: PRODUCTION, rehearsal: null}}), /missing or refused/)
    refused(() => render(block, {values: {production: PRODUCTION}}), /missing or refused/)
  }
  // The rehearsal alone never meets the production host.
  refused(() => render('rehearsal', {values: {production: null, rehearsal: {...REHEARSAL, REHEARSAL_LAB_HOST: PRODUCTION.LAB_HOST}}}), /REHEARSAL_LAB_HOST/)
  for (const block of ['staging', '', undefined, 'constructor', '__proto__']) refused(() => render(block), /block must be/)
})

test('RL3. the values file is strict: unknown and repeated names, secrets and wrong types are refused, and no message repeats a value', () => {
  assert.deepEqual(parseValues(JSON.stringify(BOTH)), BOTH)
  const secret = 'SYNTHETICsecretSYNTHETICsecretSYNTHETICsecret0'
  const text = (production, more = {}) => JSON.stringify({...BOTH, production: {...PRODUCTION, ...production}, ...more})
  const no = (input, pattern) => assert.throws(() => parseValues(input), e => {
    assert.ok(e instanceof LabRenderError)
    assert.match(e.message, pattern)
    for (const v of [secret, 'synthetic', ...Object.values(PRODUCTION), ...Object.values(REHEARSAL)]) if (v.length > 3) assert.ok(!e.message.includes(v), e.message)
    return true
  }, input.slice(0, 80))
  for (const input of ['', '{', `{"production": ${secret}}`, `// comment\n${text()}`, text().slice(0, -1) + ',}', '\ufeff' + text()]) no(input, /not valid JSON/)
  for (const input of ['null', '[]', '"x"', '3']) no(input, /one JSON object/)
  for (const more of [{staging: {}}, {version: '1'}, {vars: {}}]) no(text({}, more), /top-level name/)
  no(`{"__proto__": {}, ${text().slice(1)}`, /top-level name/)
  // Repeated names, at both levels, in the other block's reach, and spelled with an escape.
  no(`{"production": null, ${text().slice(1)}`, /production twice/)
  no(text().replace('"TOKEN_DECIMALS":"18"', '"TOKEN_DECIMALS":"18","TOKEN_DECIMALS":"6"'), /TOKEN_DECIMALS twice/)
  no(text().replace('"TOKEN_DECIMALS":"18"', '"TOKEN_DECIMALS":"18","TOKEN\\u005fDECIMALS":"6"'), /TOKEN_DECIMALS twice/)
  no(text().replace('"TOKEN_DECIMALS":"18"', `"${secret}":"1","${secret}":"2"`), /not listed twice/)
  // The same text as a name in one block and a value elsewhere is no repetition.
  assert.doesNotThrow(() => parseValues(text({TOKEN_DECIMALS: 'TOKEN_DECIMALS'})))
  // The four secrets by name, whatever the value, and other names of secrets.
  for (const name of BASE.secrets.required) for (const value of ['', 'x', null, 5]) { no(text({[name]: value}), new RegExp(`${name}.*never belong`)); no(text({}, {[name]: value}), /never belong/) }
  for (const name of ['private_key', 'mnemonic', 'API_KEY', 'apiToken', 'PASSWORD', 'rpcUrl', secret]) no(text({[name]: 'x'}), /never belong/)
  // Something that looks like a secret under a permitted name.
  for (const value of [secret, `https://robinhood-mainnet.g.alchemy.com/v2/synthetic000`, `k1:${secret}`, '0x' + '7e'.repeat(32), '0x4AAAAAAAsynthetic0AAAAAAAAAAAAAAAAA', 'synthetic '.repeat(12)])
    for (const name of ['LAB_HOST', 'TOKEN_ADDRESS', 'HOLDER_THRESHOLD', 'LAB_DB_ID']) no(text({[name]: value}), new RegExp(`${name} looks like a secret`))
  no(text({LAB_HOST: [secret]}), /LAB_HOST looks like a secret/)
  // The switch and the fixed limits are not values, and neither block takes the other's names.
  for (const name of ['HOLDER_UNLOCK', 'FANOUT_PER_DAY', 'PASS_TTL_S', 'TURNSTILE_MODE', 'LAB_CHAIN_ID', 'EXTRA', '__proto__']) no(text().replace('"LAB_HOST"', `"${name}":"on","LAB_HOST"`), /does not belong there/)
  no(text({REHEARSAL_LAB_HOST: REHEARSAL.REHEARSAL_LAB_HOST}), /REHEARSAL_LAB_HOST, which does not belong/)
  // Every value is there and is a plain string.
  for (const block of ['production', 'rehearsal']) for (const name of LAB_VALUE_NAMES[block]) {
    for (const value of [undefined, null, 18, true, {}, [], '', ' ', `{{${name}}}`, '1"', '1\n', '18}}']) {
      const values = {...BOTH, [block]: {...BOTH[block], [name]: value}}
      for (const wanted of ['production', 'rehearsal']) refused(() => render(wanted, {values}), new RegExp(`\\b${name} is missing or refused`), `${name} ${value}`)
    }
  }
})

test('RL4. each block takes exactly its own planned host, whichever block is rendered', () => {
  for (const wanted of ['production', 'rehearsal']) {
    for (const host of ['tenorlock.com', 'www.tenorlock.com', 'lab.example.test', 'lab2.tenorlock.com', 'lab.workers.dev', 'LAB.tenorlock.com', LAB_HOSTS.rehearsal])
      refused(() => render(wanted, {values: {...BOTH, production: {...PRODUCTION, LAB_HOST: host}}}), /: LAB_HOST is missing or refused/, host)
    for (const host of ['tenorlock.com', 'lab-rehearsal.example.test', LAB_HOSTS.production])
      refused(() => render(wanted, {values: {...BOTH, rehearsal: {...REHEARSAL, REHEARSAL_LAB_HOST: host}}}), /REHEARSAL_LAB_HOST is missing or refused/, host)
    refused(() => render(wanted, {values: {production: {...PRODUCTION, LAB_HOST: LAB_HOSTS.rehearsal}, rehearsal: {...REHEARSAL, REHEARSAL_LAB_HOST: LAB_HOSTS.production}}}), /LAB_HOST/, 'swapped')
  }
})

test('RL5. a changed template or base configuration is refused on the finished result, whichever block is rendered', () => {
  // Each change is made to one block of the template, or to the base; every render that includes it must refuse.
  const template = (change, pattern, kinds = ['production', 'rehearsal']) => { for (const kind of kinds) {
    const t = copy(TEMPLATE)
    change(t[kind], t)
    for (const wanted of ['production', 'rehearsal']) refused(() => render(wanted, {template: t}), pattern, `${change} in ${kind}, rendering ${wanted}`)
    if (kind === 'rehearsal') refused(() => render('rehearsal', {template: t, values: {production: null, rehearsal: REHEARSAL}}), pattern, `${change}, alone`)
  } }
  const vars = (name, values) => { for (const value of values) template(b => { b.vars[name] = value }, new RegExp(name === 'PASS_TTL_S' ? 'PASS_TTL_S|placeholder' : `${name}|placeholder`)) }
  vars('FANOUT_PER_DAY', ['4', '6', '05', '', 5, null, '{{FANOUT}}'])
  vars('PASS_TTL_S', ['86401', '99999', '604800', '0', '59', '-1', '', 'abc', 86400, '1e3'])
  for (const value of ['86401', '99999']) template(b => { b.vars.PASS_TTL_S = value }, /wrong PASS_TTL_S/)
  vars('TURNSTILE_MODE', ['local_stub', 'off', ' ', null])
  vars('HOLDER_UNLOCK', ['on', 'ON', '', null, 'true'])
  vars('LAB_ORIGIN', [`http://${LAB_HOSTS.production}`, 'https://tenorlock.com', 'https://lab.example.test', ''])
  for (const [kind, chain] of [['production', '46630'], ['rehearsal', '4663'], ['production', '1'], ['rehearsal', '']]) template(b => { b.vars.LAB_CHAIN_ID = chain }, /LAB_CHAIN_ID/, [kind])
  for (const name of Object.keys(TEMPLATE.production.vars)) template(b => { b.vars[name] = '{{NOT_KNOWN}}' }, /placeholder is left/)
  template(b => { b.vars.LAB_RPC_URL = 'x' }, /set of vars/)
  template(b => { b.vars.EXTRA = '1' }, /set of vars/)
  // A shorter pass is allowed; only a longer one is not.
  const shorter = copy(TEMPLATE)
  shorter.production.vars.PASS_TTL_S = '3600'
  assert.equal(render('production', {template: shorter}).config.vars.PASS_TTL_S, '3600')

  const settings = [
    [b => { b.name = 'tenorlock-lab' }, /wrong name/], [b => { b.main = 'src/worker.ts' }, /wrong main/], [b => { b.main = '../src/lab/main.ts' }, /wrong main/],
    [b => { b.workers_dev = true }, /workers_dev/], [b => { b.preview_urls = true }, /preview_urls/],
    [b => { b.assets = {directory: './lab', binding: 'ASSETS', run_worker_first: true} }, /wrong assets/], [b => { b.assets = {directory: './lab/dist', binding: 'ASSETS', run_worker_first: false} }, /wrong assets/],
    [b => { b.secrets = {required: ['LAB_RPC_URL']} }, /required secrets/], [b => { b.secrets = null }, /required secrets/],
    [b => { b.compatibility_date = 'latest' }, /compatibility_date/], [b => { b.triggers = {crons: []} }, /triggers/], [b => { b.triggers = {crons: ['* * * * *']} }, /triggers/],
    [b => { b.observability = {logs: {enabled: true, invocation_logs: true, head_sampling_rate: 1}} }, /observability/],
    ...['account_id', 'env', 'route', 'zone_id', 'build', 'vpc_services', 'kv_namespaces', 'services', 'compatibility_flags', 'tail_consumers', 'logpush'].map(k => [b => { b[k] = 'x' }, /top-level settings/])
  ]
  for (const [change, pattern] of settings) template(change, pattern)
  template(b => { b.routes.push({pattern: 'other.tenorlock.com', custom_domain: true}) }, /wrong routes/)
  template(b => { b.routes[0].custom_domain = false }, /wrong routes/)
  template(b => { b.routes[0].pattern = 'tenorlock.com' }, /wrong routes/)
  template(b => { b.routes = [] }, /wrong routes/)
  template(b => { delete b.routes }, /wrong routes/)
  template(b => { b.d1_databases[0].migrations_dir = 'migrations' }, /wrong d1_databases/)
  template(b => { b.d1_databases[0].remote = true }, /wrong d1_databases/)
  template(b => { b.d1_databases[0].preview_database_id = 'x' }, /wrong d1_databases/)
  template(b => { b.d1_databases.push(copy(b.d1_databases[0])) }, /wrong d1_databases/)
  template(b => { b.d1_databases = 'x' }, /wrong d1_databases/)
  template(b => { b.ratelimits[0].simple.limit = 2000 }, /wrong ratelimits/)
  template(b => { b.ratelimits[0].namespace_id = '4601' }, /wrong ratelimits/)
  template((_, t) => { delete t.production }, /template block is missing/, ['production'])
  template((_, t) => { t.rehearsal = null }, /template block is missing/, ['rehearsal'])

  // The base, for what the template does not set itself.
  const base = (change, pattern) => { const b = copy(BASE); change(b); for (const wanted of ['production', 'rehearsal']) refused(() => render(wanted, {base: b}), pattern, String(change)) }
  for (const [change, pattern] of settings.slice(1).filter(([, p]) => !p.test('wrong triggers'))) base(change, pattern)
  base(b => { b.name = 'tenorlock-lab' }, /wrong name/)
  for (const k of ['main', 'assets', 'workers_dev', 'preview_urls', 'secrets', 'observability', 'compatibility_date']) base(b => { delete b[k] }, /finished configuration has a wrong/)
  base(b => { b.vars.EXTRA = 'x' }, /set of vars/)
  base(b => { b.observability.traces.enabled = true }, /observability/)
  refused(() => render('production', {base: null}), /missing/)
  // Rendering changes none of its inputs.
  const inputs = {values: copy(BOTH), base: copy(BASE), template: copy(TEMPLATE)}
  render('production', inputs)
  assert.deepEqual(inputs, {values: BOTH, base: BASE, template: TEMPLATE})
})

test('RL6. the two environments share nothing: names, databases, namespaces and hosts differ, and neither file holds a value of the other', () => {
  const [p, r] = ['production', 'rehearsal'].map(b => render(b))
  for (const pick of [c => c.name, c => c.d1_databases[0].database_name, c => c.d1_databases[0].database_id, c => c.ratelimits[0].namespace_id, c => c.routes[0].pattern, c => c.vars.LAB_ORIGIN, c => c.vars.LAB_CHAIN_ID])
    assert.notEqual(pick(p.config), pick(r.config))
  const quoted = v => [`"${v}"`, `"https://${v}"`]
  for (const [mine, others] of [[p, REHEARSAL], [r, PRODUCTION]]) for (const v of Object.values(others)) for (const q of quoted(v)) assert.ok(!mine.text.includes(q), q)
  assert.ok(!p.text.includes('"tenorlock-holder-lab-rehearsal"') && !r.text.includes('"tenorlock-holder-lab"'))
  assert.notEqual(outputName('production'), outputName('rehearsal'))
  for (const wanted of ['production', 'rehearsal']) {
    refused(() => render(wanted, {values: {...BOTH, rehearsal: {...REHEARSAL, REHEARSAL_LAB_DB_ID: PRODUCTION.LAB_DB_ID}}}), /REHEARSAL_LAB_DB_ID/)
    refused(() => render(wanted, {values: {...BOTH, rehearsal: {...REHEARSAL, REHEARSAL_RATE_LIMIT_NAMESPACE_ID: PRODUCTION.RATE_LIMIT_NAMESPACE_ID}}}), /REHEARSAL_RATE_LIMIT_NAMESPACE_ID/)
  }
  // A template that gives the rehearsal the production names, or no name of its own.
  for (const change of [t => { t.rehearsal.name = 'tenorlock-holder-lab' }, t => { delete t.rehearsal.name }, t => { t.production.name = 'tenorlock-holder-lab-rehearsal' },
    t => { t.rehearsal.d1_databases[0].database_name = 'tenorlock-holder-lab' }, t => { t.production.d1_databases[0].database_name = 'tenorlock-holder-lab-rehearsal' },
    t => { [t.production, t.rehearsal] = [t.rehearsal, t.production] }, t => { t.rehearsal.vars.LAB_ORIGIN = 'https://{{LAB_HOST}}' }]) {
    const template = copy(TEMPLATE)
    change(template)
    for (const wanted of ['production', 'rehearsal']) refused(() => render(wanted, {template}), /finished configuration/, String(change))
  }
  // The comparison of the two results, on its own: every shared resource, and every value of one inside the other.
  assert.doesNotThrow(() => checkSeparate(p.config, r.config))
  for (const [change, pattern] of [[(a, b) => { a.name = b.name }, /same Worker name/], [(a, b) => { a.routes = b.routes }, /same host/], [(a, b) => { a.vars.LAB_CHAIN_ID = b.vars.LAB_CHAIN_ID }, /same chain/],
    [(a, b) => { a.d1_databases[0].database_name = b.d1_databases[0].database_name }, /same database name/], [(a, b) => { a.d1_databases[0].database_id = b.d1_databases[0].database_id }, /same database ID/],
    [(a, b) => { a.ratelimits = b.ratelimits }, /same rate-limit namespace/], [(a, b) => { a.vars.LAB_ORIGIN = b.vars.LAB_ORIGIN }, /holds the other's host/],
    [(a, b) => { a.vars.EXTRA = b.d1_databases[0].database_id }, /holds the other's database ID/], [(a, b) => { a.vars.EXTRA = b.vars.TOKEN_ADDRESS }, /holds the other's token address/]]) {
    for (const [mine, others] of [[p, r], [r, p]]) {
      const [a, b] = [copy(mine.config), copy(others.config)]
      change(a, b)
      refused(() => checkSeparate(a, b), pattern, String(change))
      refused(() => checkSeparate(b, a), pattern, String(change))
    }
  }
  for (const remove of [c => { c.name = null }, c => { c.routes = [{}] }, c => { c.d1_databases = [{}] }, c => { c.ratelimits = [{}] }, c => { c.vars = {} }]) {
    const part = copy(r.config)
    remove(part)
    for (const pair of [[p.config, part], [part, p.config]]) refused(() => checkSeparate(...pair), /has no (Worker name|host|database|rate-limit|chain)/, String(remove))
  }
  // One token address on both chains is possible, and is not taken for a mix-up.
  assert.doesNotThrow(() => render('production', {values: {...BOTH, rehearsal: {...REHEARSAL, REHEARSAL_TOKEN_ADDRESS: PRODUCTION.TOKEN_ADDRESS}}}))
})

test("RL7. the Worker's own check accepts the result: checksum, decimals, threshold and cap, with the rehearsal cap at most 1,000 a day", () => {
  const cases = [['TOKEN_ADDRESS', ['0x7E57000000000000000000000000000000000001', '0x' + '0'.repeat(40), '0x7e57', '7e57000000000000000000000000000000000001']],
    ['TOKEN_DECIMALS', ['37', '018', '-1', '1.5']], ['HOLDER_THRESHOLD', ['0', '01', '1.0', '-5', (2n ** 256n).toString()]], ['RPC_DAILY_CAP', ['0', '200001', '01', '1e3']]]
  for (const [role, values] of cases) for (const value of values) for (const wanted of ['production', 'rehearsal']) {
    refused(() => render(wanted, {values: {...BOTH, production: {...PRODUCTION, [role]: value}}}), new RegExp(`production: the Worker would refuse ${role}$`), `${role} ${value}`)
    refused(() => render(wanted, {values: {...BOTH, rehearsal: {...REHEARSAL, [`REHEARSAL_${role}`]: value}}}), new RegExp(`rehearsal: the Worker would refuse ${role}$`), `${role} ${value}`)
  }
  const cap = (block, value) => block === 'production' ? {...BOTH, production: {...PRODUCTION, RPC_DAILY_CAP: value}} : {...BOTH, rehearsal: {...REHEARSAL, REHEARSAL_RPC_DAILY_CAP: value}}
  assert.equal(render('rehearsal', {values: cap('rehearsal', '1000')}).config.vars.RPC_DAILY_CAP, '1000')
  assert.equal(render('production', {values: cap('production', '200000')}).config.vars.RPC_DAILY_CAP, '200000')
  for (const value of ['1001', '20000', '200000']) {
    for (const wanted of ['production', 'rehearsal']) refused(() => render(wanted, {values: cap('rehearsal', value)}), /rehearsal: RPC_DAILY_CAP is above the ceiling of 1000/, value)
    refused(() => render('rehearsal', {values: {...cap('rehearsal', value), production: null}}), /ceiling of 1000/, value)
  }
})

test('RL8. holder features stay off unless asked for with exactly "on", and only in the block being rendered', () => {
  for (const block of ['production', 'rehearsal']) {
    for (const off of [{}, {holderFeatures: undefined}, {holderFeatures: 'off'}]) assert.equal(render(block, off).config.vars.HOLDER_UNLOCK, 'off')
    const on = render(block, {holderFeatures: 'on'}).config
    assert.equal(on.vars.HOLDER_UNLOCK, 'on')
    assert.deepEqual({...on, vars: {...on.vars, HOLDER_UNLOCK: 'off'}}, render(block).config, 'nothing else changes')
    for (const other of ['ON', 'true', true, '', null, 1]) refused(() => render(block, {holderFeatures: other}), /must be on or off/)
    // Asking for it does not excuse a template that already carries it in the other block.
    const template = copy(TEMPLATE)
    template[block === 'production' ? 'rehearsal' : 'production'].vars.HOLDER_UNLOCK = 'on'
    refused(() => render(block, {template, holderFeatures: 'on'}), /HOLDER_UNLOCK/)
  }
})

// ---- The real command ----------------------------------------------------------------------------------------------
// A folder of its own for one test, with a private values file in it, removed at the end.
function sandbox(t) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'render-lab-')))
  t.after(() => rmSync(dir, {recursive: true, force: true}))
  const values = join(dir, 'values.json')
  writeFileSync(values, JSON.stringify(BOTH), {mode: 0o600})
  return {dir, values, out: join(dir, 'out')}
}
// The part of the checkout the tool uses, copied, so a test can change it and never writes into the repository.
function checkout(dir) {
  const root = join(dir, 'checkout')
  for (const path of ['deploy', 'src', 'migrations-lab', 'scripts/deploy-lint.mjs', 'wrangler.lab.jsonc', 'package.json']) cpSync(path, join(root, path), {recursive: true})
  return root
}
// The tool needs no environment variable. Most runs get only Node's own compile cache, in a folder made for this file:
// without it every run compiles the same modules again. RL9 and RL15 run with no environment at all.
const CACHE = mkdtempSync(join(tmpdir(), 'render-lab-cache-'))
after(() => rmSync(CACHE, {recursive: true, force: true}))
const command = (args, root = ROOT, {env = {NODE_COMPILE_CACHE: CACHE}, node = [], script = join(root, 'deploy/lab-render.mjs')} = {}) => new Promise((done, failed) =>
  execFile(process.execPath, [...node, script, ...args], {encoding: 'utf8', env, cwd: root}, (error, stdout, stderr) => {
    const said = stdout + stderr
    for (const v of [...Object.values(PRODUCTION), ...Object.values(REHEARSAL)]) if (v.length > 3 && said.includes(v)) return failed(new Error(`a value was printed: ${said}`))
    done({status: error ? error.code : 0, stdout, stderr, said})
  }))
// Several commands that share no state, side by side.
const commands = (list, root = ROOT) => Promise.all(list.map(args => command(args, root)))
const args = (block, s, ...more) => ['--block', block, '--values', s.values, '--out-dir', s.out, ...more]
const mode = path => statSync(path).mode & 0o777
const fails = (run, pattern, status = 1) => { assert.equal(run.status, status, run.said); assert.match(run.stderr, pattern); assert.equal(run.stdout, '') }

// Each test has its own folder, so they run side by side.
describe('the real command', {concurrency: 4}, () => {
test('RL9. end to end: the command renders both blocks from this checkout into a private folder, and says what it did without a value', async t => {
  const s = sandbox(t)
  for (const block of ['rehearsal', 'production']) {
    const run = await command(args(block, s), ROOT, {env: {}})
    assert.equal(run.status, 0, run.said)
    const path = join(s.out, outputName(block)), text = readFileSync(path, 'utf8')
    const worker = block === 'production' ? 'tenorlock-holder-lab' : 'tenorlock-holder-lab-rehearsal'
    const lines = run.stdout.trimEnd().split('\n')
    assert.deepEqual(lines.slice(0, 4), [`rendered: ${path}`, `environment: ${block}`, `worker: ${worker}`, 'holder features: off'])
    assert.equal(lines.length, 5)
    assert.match(lines[4], new RegExp(`^note: ${existsSync('lab/dist') ? '' : 'lab/dist does not exist yet; '}before the deploy, build the page with the ${block} Turnstile site key`))
    assert.equal(run.stderr, '')
    assert.equal(text, render(block, {root: ROOT}).text)
    assert.equal(readLabValues(text).LAB_ORIGIN, `https://${LAB_HOSTS[block]}`)
    const config = parseJsonc(text)
    assert.ok(existsSync(config.main) && existsSync(config.d1_databases[0].migrations_dir))
    assert.equal(mode(path), 0o600)
    const raw = {...config.vars, LAB_PASS_KEYS: `k1:${'s'.repeat(43)}`, LAB_ADDRESS_KEY: 's'.repeat(43), TURNSTILE_SECRET: 'synthetic-secret',
      LAB_RPC_URL: block === 'production' ? 'https://robinhood-mainnet.g.alchemy.com/v2/synthetic000' : 'https://rpc.testnet.chain.robinhood.com/'}
    assert.equal(labConfig(raw).host, LAB_HOSTS[block])
  }
  assert.equal(mode(s.out), 0o700)
  assert.deepEqual(readdirSync(s.out).sort(), ['tenorlock-lab.production.jsonc', 'tenorlock-lab.rehearsal.jsonc'], 'no temporary file is left')
  assert.equal(mode(s.values), 0o600)
  // The switch, by its own flag only, is announced; rendering again without it turns it off.
  const on = await command(args('rehearsal', s, '--holder-features', 'on'))
  assert.equal(on.status, 0, on.said)
  assert.match(on.stdout, /^holder features: on$/m)
  assert.match(on.stdout, /^HOLDER FEATURES ARE ON in this file/m)
  assert.equal(parseJsonc(readFileSync(join(s.out, outputName('rehearsal')), 'utf8')).vars.HOLDER_UNLOCK, 'on')
  assert.doesNotMatch((await command(args('rehearsal', s))).stdout, /ARE ON/)
  assert.equal(parseJsonc(readFileSync(join(s.out, outputName('rehearsal')), 'utf8')).vars.HOLDER_UNLOCK, 'off')
  // Before any production resource exists.
  writeFileSync(s.values, JSON.stringify({production: null, rehearsal: REHEARSAL}))
  assert.equal((await command(args('rehearsal', s))).status, 0)
  fails(await command(args('production', s)), /both blocks filled/)
})

test('RL10. the command line is strict: every option once, with a value, and no other option', async t => {
  const s = sandbox(t)
  const all = args('rehearsal', s)
  const bad = [[], ['--help'], all.slice(0, 4), all.slice(2), [...all.slice(0, 2), ...all.slice(4)], [...all, '--force'], [...all, '--force', 'yes'], [...all, '--holder-features'], [...all, '--holder-features', 'off'],
    [...all, '--holder-features', 'ON'], [...all, '--holder-features=on'], [...all, '--holder-feature', 'on'], [...all, '--holder-features', 'on', '--holder-features', 'on'], [...all, '--block', 'production'],
    [...all, 'extra'], ['extra', ...all], args('staging', s), args('', s), [...all, '--host', 'lab.example.test'], [...all, '--root', '/'], [...all, '--out-dir', s.dir], ['--values', '--block', 'rehearsal', '--out-dir', s.out]]
  for (const run of await commands(bad)) fails(run, /usage: node deploy\/lab-render\.mjs/, 2)
  assert.ok(!existsSync(s.out))
  // An unknown option or value is not repeated: it could be a pasted secret.
  assert.doesNotMatch((await command([...all, '--SYNTHETICsecret', 'SYNTHETICsecret'])).said, /SYNTHETIC/)
})

test('RL11. the values file must be a private regular file outside the repository', async t => {
  const s = sandbox(t), root = checkout(s.dir), good = JSON.stringify(BOTH)
  const no = async (values, pattern) => { fails(await command(args('rehearsal', {...s, values}), root), pattern); assert.ok(!existsSync(s.out)) }
  await no(join(s.dir, 'missing.json'), /does not exist/)
  await no(s.dir, /regular file/)
  const link = join(s.dir, 'link.json')
  symlinkSync(s.values, link)
  await no(link, /regular file, not a link/)
  await no('/dev/null', /regular file/)
  for (const bits of [0o640, 0o604, 0o620]) { chmodSync(s.values, bits); await no(s.values, /owner only/) }
  chmodSync(s.values, 0o600)
  // Inside: a plain folder, .wrangler, through a link to the checkout, by a relative path, and in another copy of it.
  symlinkSync(root, join(s.dir, 'to-checkout'))
  mkdirSync(join(root, '.wrangler'))
  for (const path of ['values.json', '.wrangler/values.json']) {
    writeFileSync(join(root, path), good, {mode: 0o600})
    for (const run of await commands([join(root, path), join(s.dir, 'to-checkout', path), path].map(values => args('rehearsal', {...s, values})), root)) fails(run, /outside every repository/)
    fails(await command(args('rehearsal', {...s, values: join(root, path)})), /outside every repository/)
  }
  // Any repository counts, by a .git folder or a worktree's .git file, here one without the lab's files.
  for (const [name, make] of [['folder', p => mkdirSync(p)], ['file', p => writeFileSync(p, 'gitdir: elsewhere\n')]]) {
    const repo = join(s.dir, `repo-${name}`)
    mkdirSync(join(repo, 'deep/er'), {recursive: true})
    writeFileSync(join(repo, 'deep/er/values.json'), good, {mode: 0o600})
    assert.equal((await command(args('rehearsal', {...s, values: join(repo, 'deep/er/values.json')}), root)).status, 0, 'the same folder without .git')
    rmSync(s.out, {recursive: true})
    make(join(repo, '.git'))
    await no(join(repo, 'deep/er/values.json'), /values file must be outside every repository/)
    // The output folder follows the same rule, for a folder that exists and one that does not.
    for (const out of ['', 'deep', 'deep/new/er']) fails(await command(args('rehearsal', {...s, out: join(repo, out)}), root), /output folder must be outside every repository/)
    assert.deepEqual(readdirSync(repo, {recursive: true}).sort(), ['.git', 'deep', 'deep/er', 'deep/er/values.json'])
  }
  // A second name for the same file could be a tracked one.
  linkSync(s.values, join(root, 'hard.json'))
  await no(s.values, /hard link/)
  rmSync(join(root, 'hard.json'))
  writeFileSync(s.values, good + ' '.repeat(70_000))
  await no(s.values, /too large/)
  // Refusals of the content reach the command, with the field named and nothing quoted.
  for (const [text, pattern] of [['{"production": SYNTHETIC', /not valid JSON/], [JSON.stringify({...BOTH, production: {...PRODUCTION, LAB_RPC_URL: 'SYNTHETIC'}}), /LAB_RPC_URL/],
    [JSON.stringify({...BOTH, production: {...PRODUCTION, LAB_DB_ID: 'SYNTHETIC'}}), /LAB_DB_ID/], [JSON.stringify({...BOTH, production: {...PRODUCTION, SYNTHETIC: '1'}}), /not listed/]]) {
    writeFileSync(s.values, text)
    await no(s.values, pattern)
    assert.doesNotMatch((await command(args('rehearsal', s), root)).said, /SYNTHETIC/)
  }
})

test('RL12. the output goes only outside the repository, by its real path, and never over a file this tool did not write', async t => {
  const s = sandbox(t), root = checkout(s.dir)
  const no = async (out, pattern) => fails(await command(args('rehearsal', {...s, out}), root), pattern)
  const listing = () => readdirSync(root, {recursive: true}).sort().join()
  const before = listing()
  symlinkSync(root, join(s.dir, 'to-checkout'))
  mkdirSync(join(s.dir, 'links'))
  symlinkSync(join(root, 'deploy'), join(s.dir, 'links/deploy'))
  symlinkSync(join(s.dir, 'nowhere'), join(s.dir, 'links/broken'))
  const inside = [root, join(root, 'deploy'), join(root, '.wrangler'), join(root, '.wrangler/lab/new'), join(root, 'not/there/yet'), join(s.dir, 'x/../checkout/y'), join(s.dir, 'to-checkout'),
    join(s.dir, 'to-checkout/not/there/yet'), join(s.dir, 'links/deploy'), join(s.dir, 'links/deploy/new'), '.', '.wrangler', 'new']
  for (const run of await commands(inside.map(out => args('rehearsal', {...s, out})), root)) fails(run, /outside every repository/)
  await no(join(s.dir, 'links/broken'), /broken link/)
  await no(join(s.dir, 'links/broken/new'), /broken link/)
  assert.equal(listing(), before, 'nothing was made in the checkout')
  assert.ok(!existsSync(join(s.dir, 'nowhere')))
  // Another checkout of this repository counts as the repository.
  fails(await command(args('rehearsal', {...s, out: join(root, 'new')})), /outside every repository/)
  fails(await command(args('rehearsal', {...s, out: join(ROOT, '.wrangler/lab')}), root), /outside every repository/)
  // A link that leads outside is fine; the real path is the one reported.
  mkdirSync(join(s.dir, 'private'), {mode: 0o700})
  symlinkSync(join(s.dir, 'private'), join(s.dir, 'links/private'))
  const linked = await command(args('rehearsal', {...s, out: join(s.dir, 'links/private/a/b')}), root)
  assert.equal(linked.status, 0, linked.said)
  assert.ok(linked.stdout.startsWith(`rendered: ${join(s.dir, 'private/a/b', outputName('rehearsal'))}\n`))
  assert.deepEqual([mode(join(s.dir, 'private/a')), mode(join(s.dir, 'private/a/b'))], [0o700, 0o700])
  // A folder anyone can write to is refused, and one that is a file.
  mkdirSync(join(s.dir, 'open'))
  chmodSync(join(s.dir, 'open'), 0o777)
  await no(join(s.dir, 'open'), /written by anyone/)
  assert.deepEqual(readdirSync(join(s.dir, 'open')), [])
  for (const out of [s.values, join(s.values, 'new')]) await no(out, /output folder is a file, or lies under one/)
  assert.equal(readFileSync(s.values, 'utf8'), JSON.stringify(BOTH))
  // Anything at the output path that this tool did not write stays exactly as it is.
  mkdirSync(s.out, {mode: 0o700})
  const target = join(s.out, outputName('rehearsal')), elsewhere = join(s.dir, 'elsewhere.jsonc')
  for (const text of ['', '{}', '// Rendered by hand\n{}', ` ${MARKER}\n`]) {
    writeFileSync(target, text)
    await no(s.out, /not written by this tool; it was left alone/)
    assert.equal(readFileSync(target, 'utf8'), text)
  }
  rmSync(target)
  writeFileSync(elsewhere, `${MARKER} for rehearsal.\n{}\n`)
  symlinkSync(elsewhere, target)
  await no(s.out, /left alone/)
  assert.ok(existsSync(elsewhere) && existsSync(target), 'a link is not followed or replaced')
  rmSync(target)
  mkdirSync(target)
  await no(s.out, /left alone/)
  assert.deepEqual(readdirSync(s.out), [outputName('rehearsal')])
  // The tool itself is run from the checkout, not through a link to it.
  fails(await command(args('production', s), root, {script: join(s.dir, 'to-checkout/deploy/lab-render.mjs')}), /through a link/)
  assert.ok(!existsSync(join(s.out, outputName('production'))))
})

test('RL13. an earlier file of this tool never outlives a failed render of the same environment, and the other environment is left alone', async t => {
  const s = sandbox(t), root = checkout(s.dir)
  const file = block => join(s.out, outputName(block))
  for (const b of ['production', 'rehearsal']) { const r = await command(args(b, s), root); assert.equal(r.status, 0, r.said) }
  const kept = ['production', 'rehearsal'].map(b => [file(b), readFileSync(file(b), 'utf8')])
  const fresh = () => { writeFileSync(s.values, JSON.stringify(BOTH)); for (const [path, text] of kept) writeFileSync(path, text) }
  const cases = {
    'a refused value': () => { writeFileSync(s.values, JSON.stringify({...BOTH, rehearsal: {...REHEARSAL, REHEARSAL_RPC_DAILY_CAP: '1001'}})); return [args('rehearsal', s), /ceiling/, 1] },
    'a broken values file': () => { writeFileSync(s.values, '{'); return [args('rehearsal', s), /not valid JSON/, 1] },
    'no values file': () => [args('rehearsal', {...s, values: join(s.dir, 'missing.json')}), /does not exist/, 1],
    'a mistyped option': () => [args('rehearsal', s, '--holder-feature', 'on'), /usage/, 2],
    'a missing option': () => [['--block', 'rehearsal', '--out-dir', s.out], /usage/, 2]
  }
  for (const [what, prepare] of Object.entries(cases)) {
    fresh()
    const other = readFileSync(file('production'), 'utf8')
    const [argv, pattern, status] = prepare()
    const run = await command(argv, root)
    fails(run, pattern, status)
    assert.match(run.stderr, /any earlier rehearsal file of this tool was removed/, what)
    assert.deepEqual(readdirSync(s.out), [outputName('production')], what)
    assert.equal(readFileSync(file('production'), 'utf8'), other, what)
  }
  // A checkout that no longer passes.
  fresh()
  const template = join(root, 'deploy/lab.production.template.jsonc')
  writeFileSync(template, readFileSync(template, 'utf8').replaceAll('"FANOUT_PER_DAY": "5"', '"FANOUT_PER_DAY": "6"'))
  fails(await command(args('production', s), root), /wrong FANOUT_PER_DAY/)
  assert.deepEqual(readdirSync(s.out), [outputName('rehearsal')])
  // When the block or the folder is not clear, nothing can be cleared, and the message says so.
  const unclear = await command(['--block', 'staging', '--values', s.values, '--out-dir', s.out], root)
  fails(unclear, /do not deploy from an earlier file/, 2)
  assert.ok(existsSync(file('rehearsal')))
})

test('RL14. the paths in the file exist and belong to the checkout; a page that is not built yet only changes the note', async t => {
  const s = sandbox(t), root = checkout(s.dir)
  const good = await command(args('rehearsal', s), root)
  assert.equal(good.status, 0, good.said)
  assert.match(good.stdout, /^note: lab\/dist does not exist yet; before the deploy, build the page with the rehearsal Turnstile site key/m)
  mkdirSync(join(root, 'lab/dist'), {recursive: true})
  assert.match((await command(args('rehearsal', s), root)).stdout, /^note: before the deploy, build the page with the rehearsal Turnstile site key/m)
  const config = parseJsonc(readFileSync(join(s.out, outputName('rehearsal')), 'utf8'))
  assert.deepEqual([config.main, config.assets.directory, config.d1_databases[0].migrations_dir], ['src/lab/main.ts', 'lab/dist', 'migrations-lab'].map(p => resolve(root, p)))
  // Each path gone, then a link to the same content outside the checkout, at the path itself or at a folder above it.
  for (const [path, pattern, optional] of [['src/lab/main.ts', /src\/lab\/main\.ts is missing/], ['migrations-lab', /migrations-lab is missing/], ['lab/dist', /lab\/dist is not a folder of the checkout/, true],
    ['src', /src\/lab\/main\.ts is missing from the checkout, or reached through a link/, true], ['lab', /lab\/dist is not a folder of the checkout/, true]]) {
    const at = join(root, path), moved = join(s.dir, 'moved', path)
    cpSync(at, moved, {recursive: true})
    rmSync(at, {recursive: true})
    if (!optional) fails(await command(args('rehearsal', s), root), pattern)
    symlinkSync(moved, at)
    fails(await command(args('rehearsal', s), root), pattern)
    rmSync(at)
    cpSync(moved, at, {recursive: true})
  }
  assert.equal((await command(args('rehearsal', s), root)).status, 0)
  assert.equal(dirname(config.main), join(root, 'src/lab'))
})

test('RL15. the tool reads no environment variable, uses no network, starts no process, and does nothing when imported', async () => {
  const source = readFileSync('deploy/lab-render.mjs', 'utf8')
  assert.doesNotMatch(source, /process\.env|child_process|\bspawn|\bexec(File|Sync)?\b|\bfetch\s*\(|node:(net|http|https|tls|dns|dgram|worker_threads)|\bimport\s*\(/)
  assert.deepEqual([...source.matchAll(/^import .* from '([^']+)'$/gm)].map(m => m[1]).filter(m => !m.startsWith('node:')), ['../scripts/deploy-lint.mjs', '../src/lab/config.ts', './lab-values.mjs'])
  const script = `data:text/javascript,await import(${JSON.stringify(pathToFileURL(join(ROOT, 'deploy/lab-render.mjs')).href)})`
  const run = await command(['--block', 'rehearsal'], ROOT, {env: {}, node: ['--import', script, '-e', '0', '--'], script: 'x'})
  assert.deepEqual([run.status, run.stdout, run.stderr], [0, '', ''])
})

test('RL16. the other environment in the output folder is compared, whichever values file it came from, and never changed', async t => {
  const s = sandbox(t), root = checkout(s.dir), [production, rehearsal] = ['production', 'rehearsal'].map(b => join(s.out, outputName(b)))
  const alone = change => writeFileSync(s.values, JSON.stringify({production: null, rehearsal: {...REHEARSAL, ...change}}))
  const both = (p, r) => writeFileSync(s.values, JSON.stringify({production: {...PRODUCTION, ...p}, rehearsal: {...REHEARSAL, ...r}}))
  const go = block => command(args(block, s), root)
  const clash = async (block, other, pattern) => {
    const kept = readFileSync(other, 'utf8')
    const run = await go(block)
    fails(run, pattern)
    assert.match(run.stderr, /already in the output folder/)
    assert.equal(readFileSync(other, 'utf8'), kept)
    assert.deepEqual(readdirSync(s.out), [other.slice(s.out.length + 1)], 'nothing new is written')
  }
  // A rehearsal rendered alone, then a production from a file whose own rehearsal has moved on.
  for (const [name, what, own] of [['LAB_DB_ID', 'database ID', '00000000-0000-4000-8000-0000000000c3'], ['RATE_LIMIT_NAMESPACE_ID', 'rate-limit namespace', '93003']]) {
    rmSync(s.out, {recursive: true, force: true})
    alone({[`REHEARSAL_${name}`]: PRODUCTION[name]})
    assert.equal((await go('rehearsal')).status, 0)
    both({}, {[`REHEARSAL_${name}`]: own})
    await clash('production', rehearsal, new RegExp(`same ${what}`))
    // And the other way round: production first, then a rehearsal alone on the same resource.
    rmSync(s.out, {recursive: true})
    assert.equal((await go('production')).status, 0)
    alone({[`REHEARSAL_${name}`]: PRODUCTION[name]})
    await clash('rehearsal', production, new RegExp(`same ${what}`))
  }
  // A production file is there now. A rehearsal that shares nothing with it renders, and leaves it as it is.
  const kept = readFileSync(production, 'utf8')
  alone({})
  const fine = await go('rehearsal')
  assert.equal(fine.status, 0, fine.said)
  assert.doesNotMatch(fine.stdout, /not compared/)
  assert.equal(readFileSync(production, 'utf8'), kept)
  rmSync(rehearsal)
  // One that carries the marker but cannot be read as a configuration, or lacks a resource, stops the render.
  for (const [text, pattern] of [[MARKER, /cannot be read/], [`${MARKER}\n{"name": SYNTHETIC`, /cannot be read/], [`${MARKER}\nnull`, /cannot be read/], [`${MARKER}\n{}`, /cannot be read/],
    [kept.replace('"database_id"', '"other_id"'), /has no database ID/]]) {
    writeFileSync(production, text)
    await clash('rehearsal', production, pattern)
    assert.doesNotMatch((await go('rehearsal')).said, /SYNTHETIC/)
  }
  // A file this tool did not write is not compared, and the output says so.
  writeFileSync(production, '{}')
  const foreign = await go('rehearsal')
  assert.equal(foreign.status, 0, foreign.said)
  assert.match(foreign.stdout, /^note: tenorlock-lab\.production\.jsonc in the output folder was not written by this tool, so it was not compared$/m)
  assert.equal(readFileSync(production, 'utf8'), '{}')
})

test('RL17. a threshold below one whole token is pointed out, without its value, and still renders', async t => {
  const s = sandbox(t), root = checkout(s.dir)
  for (const [threshold, decimals, noted] of [['999999', '6', true], ['1000000', '6', false], ['1', '0', false], ['1', '1', true], ['999999999999999999', '18', true], ['1000000000000000000', '18', false]]) {
    writeFileSync(s.values, JSON.stringify({production: null, rehearsal: {...REHEARSAL, REHEARSAL_HOLDER_THRESHOLD: threshold, REHEARSAL_TOKEN_DECIMALS: decimals}}))
    const run = await command(args('rehearsal', s), root)
    assert.equal(run.status, 0, run.said)
    assert.equal(/^note: HOLDER_THRESHOLD is less than one whole token/m.test(run.stdout), noted, `${threshold} ${decimals}`)
    if (threshold.length > 3) assert.ok(!run.said.includes(threshold))
  }
})

// Failures that need the right moment: a module loaded before the tool changes one file function in that one process.
const during = code => ['--import', 'data:text/javascript,' + encodeURIComponent(`import fs from 'node:fs'; import { syncBuiltinESMExports } from 'node:module'
  const real = {...fs}; ${code}; syncBuiltinESMExports()`)]
test('RL18. trouble while writing: nothing is replaced, no temporary file stays, and an unexpected error shows only its code', async t => {
  const s = sandbox(t), root = checkout(s.dir), out = join(s.out, outputName('rehearsal'))
  const go = code => command(args('rehearsal', s), root, {node: during(code)})
  // The control: the same way of running, with nothing changed.
  assert.equal((await go('')).status, 0)
  // A file that appears at the output path at the last moment, even one with this tool's marker, is not replaced.
  for (const text of ['foreign', `${MARKER} for rehearsal.`]) {
    rmSync(out, {force: true})
    fails(await go(`fs.fsyncSync = fd => { real.fsyncSync(fd); real.writeFileSync(${JSON.stringify(out)}, ${JSON.stringify(text)}) }`), /a file appeared at the output path while rendering; it was left alone/)
    assert.equal(readFileSync(out, 'utf8'), text)
    assert.deepEqual(readdirSync(s.out), [outputName('rehearsal')])
  }
  rmSync(out)
  for (const name of ['writeFileSync', 'fsyncSync', 'linkSync']) {
    const run = await go(`fs.${name} = () => { throw Object.assign(new Error('SYNTHETIC ' + ${JSON.stringify(REHEARSAL.REHEARSAL_LAB_DB_ID)}), {code: 'ENOSPC'}) }`)
    fails(run, /^lab render failed: unexpected error \(ENOSPC\)\nnothing was written/)
    assert.doesNotMatch(run.said, /SYNTHETIC/)
    assert.deepEqual(readdirSync(s.out), [], name)
  }
  // The finished file is good even if the temporary one cannot be removed; the output names what is left.
  const left = await go(`fs.rmSync = (path, o) => { if (String(path).endsWith('.tmp')) throw new Error('SYNTHETIC'); real.rmSync(path, o) }`)
  assert.equal(left.status, 0, left.said)
  assert.match(left.stderr, /^note: remove the temporary file .*\.tmp by hand$/m)
  assert.equal(readFileSync(out, 'utf8'), renderLab({block: 'rehearsal', values: BOTH, base: BASE, template: TEMPLATE, root}).text)
  assert.equal(readdirSync(s.out).length, 2)
  // The new output folder turns into a link to the checkout as soon as it is made.
  rmSync(s.out, {recursive: true})
  const before = readdirSync(join(root, 'deploy'))
  fails(await go(`fs.mkdirSync = (path, o) => { real.mkdirSync(path, o); real.rmdirSync(path); real.symlinkSync(${JSON.stringify(join(root, 'deploy'))}, path) }`), /output folder changed while rendering/)
  assert.deepEqual(readdirSync(join(root, 'deploy')), before)
})

test('RL19. the two results are compared even if a fixed name in the renderer itself is edited by mistake', async t => {
  const s = sandbox(t), root = checkout(s.dir)
  const edit = (path, from, to) => { const file = join(root, path), text = readFileSync(file, 'utf8'); assert.ok(text.includes(from), from); writeFileSync(file, text.replaceAll(from, to)) }
  edit('deploy/lab-render.mjs', "'tenorlock-holder-lab-rehearsal'", "'tenorlock-holder-lab'")
  edit('deploy/lab.production.template.jsonc', '"tenorlock-holder-lab-rehearsal"', '"tenorlock-holder-lab"')
  for (const block of ['production', 'rehearsal']) fails(await command(args(block, s), root), /production and rehearsal have the same Worker name$/m)
  assert.ok(!existsSync(s.out))
})
})

test('RL20. a finished file that does not read back as the checked configuration is refused', async t => {
  // The reader drops a comma before a closing bracket, inside a text as well: a checkout with ",]" in its path would
  // give a file that says something else than what was checked.
  const s = sandbox(t), odd = join(s.dir, 'a,]b')
  mkdirSync(odd)
  const root = checkout(odd)
  for (const block of ['production', 'rehearsal']) fails(await command(args(block, s), root), /the finished file does not read back as the checked configuration$/m)
  assert.ok(!existsSync(s.out))
})
