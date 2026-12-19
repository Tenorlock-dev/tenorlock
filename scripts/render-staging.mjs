// Renders one P8 staging config (D32 item 1) from the tracked base config and deploy/staging.template.jsonc,
// fills the placeholders from TLK_* environment variables, writes it where Git never sees it, and lints it.
// Local only: no network, no account. It prints the output path and the lint result, never a value.
//
//   TLK_APPROVED=<private mapping> TLK_STAGING_HOST=… TLK_TEAM=… TLK_ACCESS_AUD=… TLK_LEDGER_DB_ID=… TLK_CONTROL_DB_ID=… \
//     node scripts/render-staging.mjs --kind n --gate g1 [--out <path>]
//
// The values fill the config; the approved mapping (scripts/staging-approved.mjs) is the independent record the
// lint checks them against. c0-routed, n and n-rpc need it; c0 and checkpoint have no hostname or ID to check.
//
// Inputs by kind: c0 and checkpoint none; c0-routed TLK_STAGING_HOST; n and n-rpc all five, plus TLK_CONTROL_EPOCH (default 1).
// The output defaults to .wrangler/staging/<kind>.jsonc (ignored by Git). A path inside the repository anywhere
// else is refused, so a rendered config with real IDs cannot land in a tracked file.
import { readFileSync, writeFileSync, mkdirSync, rmSync, openSync, closeSync, renameSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { parseJsonc, lint, KINDS, GATES } from './deploy-lint.mjs'
import { loadApproved } from './staging-approved.mjs'
import { PUBLIC_TESTNET_RPC } from '../src/chain/reader.ts'

const ROOT = resolve(new URL('..', import.meta.url).pathname)
const INPUTS = {STAGING_HOST: 'TLK_STAGING_HOST', TEAM: 'TLK_TEAM', ACCESS_AUD: 'TLK_ACCESS_AUD', LEDGER_DB_ID: 'TLK_LEDGER_DB_ID',
  CONTROL_DB_ID: 'TLK_CONTROL_DB_ID', CONTROL_EPOCH: 'TLK_CONTROL_EPOCH'}

export function render(kind, values, outPath) {
  if (!KINDS.includes(kind)) throw new Error(`unknown kind (expected one of ${KINDS.join(', ')})`)
  const template = parseJsonc(readFileSync(join(ROOT, 'deploy/staging.template.jsonc'), 'utf8'))
  const overlayOf = k => { const o = template[k]; const {extends: parent, ...rest} = o; return parent ? merge(overlayOf(parent), rest) : rest }
  const base = parseJsonc(readFileSync(join(ROOT, kind.startsWith('c0') ? 'wrangler.c0.jsonc' : kind === 'checkpoint' ? 'wrangler.checkpoint.jsonc' : 'wrangler.app.jsonc'), 'utf8'))
  let config = merge(base, overlayOf(kind))
  // Fill placeholders from the given values only; an unfilled one stays and the lint refuses it.
  const fill = s => s.replace(/\{\{([A-Z_]+)\}\}/g, (m, name) => name === 'PUBLIC_TESTNET_RPC' ? PUBLIC_TESTNET_RPC : values[name] ?? m)
  config = JSON.parse(JSON.stringify(config), (_k, v) => typeof v === 'string' ? fill(v) : v)
  // Paths in a Wrangler config are relative to the config file, which now lives elsewhere.
  const outDir = dirname(outPath)
  const rel = p => relative(outDir, join(ROOT, p)) || '.'
  config.main = rel(config.main)
  if (config.assets?.directory) config.assets = {...config.assets, directory: rel(config.assets.directory)}
  if (config.d1_databases) config.d1_databases = config.d1_databases.map(b => ({...b, migrations_dir: rel(b.migrations_dir)}))
  return config
}
// Top-level keys replace, except vars, which merge (n-rpc adds CHAIN_RPC_URL to n's).
function merge(base, overlay) {
  const out = {...base}
  for (const [k, v] of Object.entries(overlay)) out[k] = k === 'vars' ? {...(base.vars ?? {}), ...v} : v
  return out
}
export function safeOut(path) {
  const abs = resolve(path)
  const inRepo = abs === ROOT || abs.startsWith(ROOT + '/')
  if (inRepo && !abs.startsWith(join(ROOT, '.wrangler') + '/')) throw new Error('refusing to write a rendered config inside the repository outside .wrangler/')
  return abs
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const args = process.argv.slice(2)
  const opt = k => args.includes('--' + k) ? args[args.indexOf('--' + k) + 1] : undefined
  const kind = opt('kind'), gate = opt('gate')
  if (!KINDS.includes(kind) || !GATES.includes(gate)) { console.error('usage: render-staging.mjs --kind <c0|c0-routed|checkpoint|n|n-rpc> --gate <g1|g2a|g2b|g2c> [--out <path>]'); process.exit(2) }
  const out = safeOut(opt('out') ?? join(ROOT, '.wrangler/staging', `${kind}.jsonc`))
  const values = Object.fromEntries(Object.entries(INPUTS).map(([k, env]) => [k, process.env[env]]).filter(([, v]) => v !== undefined))
  values.CONTROL_EPOCH ??= '1'
  // Lint first; only a config that passes is written. On any failure the output path is removed, so the path the
  // runbook deploys from never holds a failed or stale config.
  const fail = message => { rmSync(out, {force: true}); console.error(message); process.exit(1) }
  const config = render(kind, values, out)
  let approved
  try { approved = process.env.TLK_APPROVED ? loadApproved(process.env.TLK_APPROVED) : undefined } catch (e) { fail(`deploy lint: ${e.message}`) }
  const problems = lint(config, {kind, gate, approved})
  if (problems.length) fail(`deploy lint: ${problems.length} problem(s); nothing written, ${relative(process.cwd(), out)} removed\n` + problems.map(p => '  - ' + p).join('\n'))
  // An exclusive temporary file in the same folder, renamed into place: the result is mode 600 even when an
  // earlier file at the path had another mode.
  mkdirSync(dirname(out), {recursive: true})
  const tmp = `${out}.${process.pid}.tmp`
  const fd = openSync(tmp, 'wx', 0o600)
  try { writeFileSync(fd, '// Rendered by scripts/render-staging.mjs. Untracked; holds real IDs. Do not copy into the repository.\n' + JSON.stringify(config, null, 2) + '\n') } finally { closeSync(fd) }
  renameSync(tmp, out)
  console.log(`rendered ${kind} to ${relative(process.cwd(), out)}`)
  console.log(`deploy lint: pass (${kind}, ${gate})`)
}
