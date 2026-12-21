// The lab Worker's own configuration, local only, and the local run script. Static checks; nothing runs.
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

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
  // The production entry point the cron calls exports the same handler.
  const main = (await import('../src/lab/main.ts')).default
  assert.equal(typeof main.scheduled, 'function')
  assert.equal(typeof main.fetch, 'function')
})
