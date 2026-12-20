// Renders one P8 staging config from the tracked base config and deploy/staging.template.jsonc,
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
// G2c: checkpoint-signed and r-checkpoint TLK_RECOVERY_PUBLIC_KEY; r-app TLK_REHEARSAL_HOST, TLK_TEAM, TLK_ACCESS_AUD (the
// rehearsal Access application's), TLK_REHEARSAL_LEDGER_DB_ID, TLK_REHEARSAL_CONTROL_DB_ID; r-app-unbound the same as r-app; r-recovery the two IDs. Rehearsal kinds also need
// TLK_REHEARSAL, the approved rehearsal mapping, next to TLK_APPROVED.
// The output defaults to .wrangler/staging/<kind>.jsonc (ignored by Git). A path inside the repository anywhere
// else is refused, so a rendered config with real IDs cannot land in a tracked file.
import { readFileSync, writeFileSync, mkdirSync, rmSync, openSync, closeSync, renameSync, lstatSync, readSync, existsSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { parseJsonc, lint, ALL_KINDS as KINDS, GATES } from './deploy-lint.mjs'
import { loadApproved, loadRehearsal } from './staging-approved.mjs'
import { PUBLIC_TESTNET_RPC } from '../src/chain/reader.ts'

const ROOT = resolve(new URL('..', import.meta.url).pathname)
const INPUTS = {STAGING_HOST: 'TLK_STAGING_HOST', TEAM: 'TLK_TEAM', ACCESS_AUD: 'TLK_ACCESS_AUD', LEDGER_DB_ID: 'TLK_LEDGER_DB_ID',
  CONTROL_DB_ID: 'TLK_CONTROL_DB_ID', CONTROL_EPOCH: 'TLK_CONTROL_EPOCH', REHEARSAL_HOST: 'TLK_REHEARSAL_HOST', REHEARSAL_LEDGER_DB_ID: 'TLK_REHEARSAL_LEDGER_DB_ID',
  REHEARSAL_CONTROL_DB_ID: 'TLK_REHEARSAL_CONTROL_DB_ID', RECOVERY_PUBLIC_KEY: 'TLK_RECOVERY_PUBLIC_KEY'}
const BASE = kind => kind.startsWith('c0') ? 'wrangler.c0.jsonc' : ['checkpoint', 'checkpoint-signed', 'r-checkpoint'].includes(kind) ? 'wrangler.checkpoint.jsonc'
  : kind === 'r-recovery' ? 'wrangler.recovery.jsonc' : 'wrangler.app.jsonc'

export function render(kind, values, outPath) {
  if (!KINDS.includes(kind)) throw new Error(`unknown kind (expected one of ${KINDS.join(', ')})`)
  const template = parseJsonc(readFileSync(join(ROOT, 'deploy/staging.template.jsonc'), 'utf8'))
  const overlayOf = k => { const o = template[k]; const {extends: parent, ...rest} = o; return parent ? merge(overlayOf(parent), rest) : rest }
  const base = parseJsonc(readFileSync(join(ROOT, BASE(kind)), 'utf8'))
  let config = merge(base, overlayOf(kind))
  // Fill placeholders from the given values only; an unfilled one stays and the lint refuses it.
  const fill = s => s.replace(/\{\{([A-Z0-9_]+)\}\}/g, (m, name) => name === 'PUBLIC_TESTNET_RPC' ? PUBLIC_TESTNET_RPC : values[name] ?? m)
  config = JSON.parse(JSON.stringify(config), (_k, v) => typeof v === 'string' ? fill(v) : v)
  // Paths in a Wrangler config are relative to the config file, which now lives elsewhere.
  const outDir = dirname(outPath)
  const rel = p => relative(outDir, join(ROOT, p)) || '.'
  config.main = rel(config.main)
  if (config.assets?.directory) config.assets = {...config.assets, directory: rel(config.assets.directory)}
  if (config.d1_databases) config.d1_databases = config.d1_databases.map(b => b.migrations_dir === undefined ? b : {...b, migrations_dir: rel(b.migrations_dir)})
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

// The first line of every rendered config. Only a file that starts with it, and is a regular file, is ever
// replaced or removed; anything else at the output path is left untouched and the render is refused.
export const MARKER = '// Rendered by scripts/render-staging.mjs.'
export function renderedByUs(path) {
  let st
  try { st = lstatSync(path) } catch (e) { if (e.code === 'ENOENT') return false; throw e }
  if (!st.isFile()) return false
  const fd = openSync(path, 'r')
  try { const head = Buffer.alloc(MARKER.length); readSync(fd, head, 0, MARKER.length, 0); return head.toString('utf8') === MARKER } finally { closeSync(fd) }
}

// Writes a passing config: an exclusive temporary file in the same folder, at mode 600, renamed into place. On any
// failure the temporary file (and only it: it is removed only once this call has created it) is cleaned up and
// the error is passed on. `io` is for tests.
export function writeRendered(out, text, io = {openSync, writeFileSync, renameSync}) {
  mkdirSync(dirname(out), {recursive: true})
  const tmp = `${out}.${process.pid}.tmp`
  const fd = io.openSync(tmp, 'wx', 0o600)
  try {
    try { io.writeFileSync(fd, text) } finally { closeSync(fd) }
    io.renameSync(tmp, out)
  } catch (e) {
    rmSync(tmp, {force: true})
    throw e
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const args = process.argv.slice(2)
  const opt = k => args.includes('--' + k) ? args[args.indexOf('--' + k) + 1] : undefined
  const kind = opt('kind'), gate = opt('gate')
  // out is set only once safeOut has accepted the path, so cleanup can never touch a path the safety check
  // refused, and it removes only a config rendered here.
  let out
  const fail = (message, code = 1) => {
    try { if (out && renderedByUs(out)) rmSync(out) } catch {}
    console.error(message)
    process.exit(code)
  }
  try {
    const target = opt('out') ?? (KINDS.includes(kind) ? join(ROOT, '.wrangler/staging', `${kind}.jsonc`) : undefined)
    if (target !== undefined) out = safeOut(target)
    if (!KINDS.includes(kind) || !GATES.includes(gate)) fail(`usage: render-staging.mjs --kind <${KINDS.join('|')}> --gate <g1|g2a|g2b|g2c> [--out <path>]`, 2)
    // A previous config at the path is removed before anything else, so no later failure can leave it behind.
    // Anything that is not a config rendered here is never replaced or removed.
    if (existsSync(out)) {
      if (!renderedByUs(out)) { const foreign = out; out = undefined; fail(`render: refusing: ${relative(process.cwd(), foreign)} exists and is not a config rendered by this script; nothing changed`) }
      try { rmSync(out) } catch { fail(`render: could not remove the previous config at ${relative(process.cwd(), out)}; do not deploy from it`) }
    }
    const values = Object.fromEntries(Object.entries(INPUTS).map(([k, env]) => [k, process.env[env]]).filter(([, v]) => v !== undefined))
    values.CONTROL_EPOCH ??= '1'
    const config = render(kind, values, out)
    const approved = process.env.TLK_APPROVED ? loadApproved(process.env.TLK_APPROVED) : undefined
    const rehearsal = process.env.TLK_REHEARSAL ? loadRehearsal(process.env.TLK_REHEARSAL, approved) : undefined
    const problems = lint(config, {kind, gate, approved, rehearsal})
    if (problems.length) fail(`deploy lint: ${problems.length} problem(s); nothing written at ${relative(process.cwd(), out)}\n` + problems.map(p => '  - ' + p).join('\n'))
    // Only a config that passes is written.
    writeRendered(out, MARKER + ' Untracked; holds real IDs. Do not copy into the repository.\n' + JSON.stringify(config, null, 2) + '\n')
    console.log(`rendered ${kind} to ${relative(process.cwd(), out)}`)
    console.log(`deploy lint: pass (${kind}, ${gate})`)
  } catch (e) {
    fail(`render: failed, nothing written: ${e.message}`)
  }
}
