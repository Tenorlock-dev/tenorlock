// P8 G1 operation guard. Run immediately before each staging write: it checks the intended account, the explicit
// config, the target name, its ID and its migrations folder against the approved mapping (scripts/staging-approved.mjs),
// and prints the one command it approved. Local only: it reads files and the environment, never the network.
// Messages name keys and resource names, never IDs or other values.
//
//   node scripts/staging-verify.mjs create  --binding LEDGER|CONTROL                      before `wrangler d1 create`
//   node scripts/staging-verify.mjs capture --binding LEDGER|CONTROL < creation-output    records the new ID
//   node scripts/staging-verify.mjs d1      --binding LEDGER|CONTROL --config <rendered n> --op migrate|execute
//   node scripts/staging-verify.mjs deploy  --kind c0|c0-routed|checkpoint|n|n-rpc --config <rendered> [--gate g1|g2a|g2b|g2c]
//
// G2c: --set rehearsal on create, capture and d1 targets the rehearsal ledger and control databases in the
// approved rehearsal mapping (TLK_REHEARSAL), and d1 then checks a rendered r-app config. deploy also takes
// --kind checkpoint-signed|r-checkpoint|r-app|r-app-unbound|r-recovery, for --gate g2c only. r-app-unbound also needs
// --scenario missing-checkpoint, and nothing else accepts --scenario.
//
// The mapping's path comes from TLK_APPROVED. CLOUDFLARE_ACCOUNT_ID must be set and equal the approved account
// for every check except capture, so Wrangler cannot fall back to another account.
import { readFileSync, lstatSync } from 'node:fs'
import { dirname, resolve, join } from 'node:path'
import { parseJsonc, lint, APPROVED_D1, REHEARSAL_D1, REHEARSAL, G2C_KINDS, UNBOUND_SCENARIO } from './deploy-lint.mjs'
import { loadApproved, saveApproved, loadRehearsal, saveRehearsal } from './staging-approved.mjs'

const ROOT = resolve(new URL('..', import.meta.url).pathname)
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const WORKER = {c0: 'tenorlock-app', 'c0-routed': 'tenorlock-app', n: 'tenorlock-app', 'n-rpc': 'tenorlock-app', checkpoint: 'tenorlock-checkpoint',
  'checkpoint-signed': 'tenorlock-checkpoint', 'r-checkpoint': REHEARSAL.checkpoint, 'r-app': REHEARSAL.app, 'r-app-unbound': REHEARSAL.app, 'r-recovery': REHEARSAL.recovery}
const BINDINGS = Object.keys(APPROVED_D1)

export class Refused extends Error {}
const refuse = message => { throw new Refused(message) }

export function account(approved, env) {
  if (!env.CLOUDFLARE_ACCOUNT_ID) refuse('CLOUDFLARE_ACCOUNT_ID is not set (Wrangler would choose the account itself)')
  if (env.CLOUDFLARE_ACCOUNT_ID !== approved.account_id) refuse('CLOUDFLARE_ACCOUNT_ID is not the approved account')
}
// The rendered config named explicitly on the command: a regular, owner-only file under .wrangler/staging/.
export function renderedConfig(path) {
  if (!path) refuse('--config is required (never rely on Wrangler finding a config)')
  const abs = resolve(path)
  if (!abs.startsWith(join(ROOT, '.wrangler/staging') + '/')) refuse('--config must be a rendered config under .wrangler/staging/')
  let st
  try { st = lstatSync(abs) } catch { refuse('the rendered config is missing') }
  if (!st.isFile()) refuse('the rendered config must be a regular file')
  if ((st.mode & 0o077) !== 0) refuse('the rendered config must be owner-only (mode 600), as render-staging.mjs writes it')
  let config
  try { config = parseJsonc(readFileSync(abs, 'utf8')) } catch { refuse('the rendered config is malformed') }
  return {abs, config}
}
export const lintOrRefuse = (config, kind, gate, approved, publicBase, rehearsal) => {
  const problems = lint(config, {kind, gate, approved, publicBase, rehearsal})
  if (problems.length) refuse(`the config does not lint as ${kind} for ${gate}: ${problems.join('; ')}`)
}
const bindingOf = b => { if (!BINDINGS.includes(b)) refuse('--binding must be LEDGER or CONTROL'); return b }
// The database a binding names: staging's, or with a rehearsal mapping, the rehearsal's own database for the same binding.
const entryOf = (approved, rehearsal, binding) => rehearsal ? rehearsal.d1[REHEARSAL_D1[bindingOf(binding)].key] : approved.d1[bindingOf(binding)]

// Before `wrangler d1 create`: the database is approved and not yet recorded (creating it twice is refused).
export function checkCreate({approved, binding, env, rehearsal}) {
  account(approved, env)
  const entry = entryOf(approved, rehearsal, binding)
  if (entry.id !== null) refuse(`${binding} already has a recorded ID: it was created before, never create it again`)
  return {command: `wrangler d1 create ${entry.name} --update-config=false`, note: 'run it from an empty folder, never from the repository (Wrangler would offer to edit the config it finds there)'}
}

// Reads the creation output and returns the mapping with the new ID recorded. Exactly one name and one ID must
// appear, the name must be the approved one, and the ID must be new: not a placeholder, not public, not the other
// database's, and the binding must not already have one.
export function capture({approved, binding, output, pub, rehearsal}) {
  const entry = entryOf(approved, rehearsal, binding)
  if (entry.id !== null) refuse(`${binding} already has a recorded ID; an ID is never overwritten`)
  const created = [...output.matchAll(/Successfully created DB '([^']+)'/g)].map(m => m[1])
  const names = [...output.matchAll(/"database_name"\s*:\s*"([^"]*)"/g)].map(m => m[1])
  const ids = [...output.matchAll(/"database_id"\s*:\s*"([^"]*)"/g)].map(m => m[1])
  if (created.length !== 1 || names.length !== 1 || ids.length !== 1) refuse('the creation output must name exactly one created database and one database_id')
  if (created[0] !== entry.name || names[0] !== entry.name) refuse(`the creation output is not for ${entry.name}`)
  const id = ids[0]
  if (!UUID.test(id)) refuse('the captured database_id is not a lowercase UUID')
  if (pub.ids.has(id)) refuse('the captured database_id belongs to the public website')
  const other = entryOf(approved, rehearsal, BINDINGS.find(b => b !== binding)).id
  if (other !== null && other === id) refuse('the captured database_id is already recorded for the other database')
  if (rehearsal) {
    if (Object.values(approved.d1).some(e => e.id === id)) refuse('the captured database_id is a staging database')
    const key = REHEARSAL_D1[binding].key
    return {...rehearsal, d1: {...rehearsal.d1, [key]: {...entry, id}}}
  }
  return {...approved, d1: {...approved.d1, [binding]: {...entry, id}}}
}

// Before `wrangler d1 migrations apply` or `wrangler d1 execute`: the explicit config is the rendered n, it lints
// against the approved mapping, and its entry for this binding has the approved name, ID and migrations folder.
export function checkD1({approved, binding, configPath, op, env, gate = 'g1', publicBase, rehearsal}) {
  account(approved, env)
  if (op !== 'migrate' && op !== 'execute') refuse('--op must be migrate or execute')
  const entry = entryOf(approved, rehearsal, binding)
  if (entry.id === null) refuse(`${binding} has no recorded ID yet: capture it from the creation output first`)
  const {abs, config} = renderedConfig(configPath)
  lintOrRefuse(config, rehearsal ? 'r-app' : 'n', gate, approved, publicBase, rehearsal)
  const b = (config.d1_databases ?? []).filter(x => x.binding === binding)
  if (b.length !== 1) refuse(`the config must hold exactly one ${binding} database`)
  if (b[0].database_name !== entry.name || b[0].database_id !== entry.id) refuse(`the config's ${binding} database is not the approved one`)
  if (resolve(dirname(abs), b[0].migrations_dir ?? '') !== join(ROOT, APPROVED_D1[binding].dir)) refuse(`the config's ${binding} migrations_dir is not ${APPROVED_D1[binding].dir} in this repository`)
  const verb = op === 'migrate' ? 'd1 migrations apply' : 'd1 execute'
  return {command: `wrangler ${verb} ${entry.name} --remote -c ${configPath}`}
}

// Before `wrangler deploy`: the explicit config lints as the stated kind against the approved mapping, and names
// the Worker that kind deploys to. n-rpc, the chain-read variant of n, is accepted only for the G2b window, and it
// takes no secrets file: it replaces an n version whose secrets are already set, and secrets carry over.
// r-app-unbound replaces an r-app version whose secrets are set, so it too takes no secrets file.
export function checkDeploy({approved, kind, configPath, env, gate = 'g1', publicBase, rehearsal, scenario}) {
  account(approved, env)
  if (!(kind in WORKER)) refuse(`--kind must be one of ${Object.keys(WORKER).join(', ')}`)
  if (kind === 'r-app-unbound' && scenario !== UNBOUND_SCENARIO) refuse(`--kind r-app-unbound needs --scenario ${UNBOUND_SCENARIO} (the rehearsal's missing-checkpoint scenario, and nothing else)`)
  if (kind !== 'r-app-unbound' && scenario !== undefined) refuse('--scenario is accepted for --kind r-app-unbound only')
  if (kind === 'r-app-unbound' && !rehearsal) refuse('--kind r-app-unbound needs the rehearsal mapping')
  if (kind === 'n-rpc' && gate !== 'g2b') refuse('--kind n-rpc is allowed for --gate g2b only')
  if (G2C_KINDS.includes(kind) && gate !== 'g2c') refuse(`--kind ${kind} is allowed for --gate g2c only`)
  const {config} = renderedConfig(configPath)
  lintOrRefuse(config, kind, gate, approved, publicBase, rehearsal)
  if (config.name !== WORKER[kind]) refuse(`a ${kind} config must deploy ${WORKER[kind]}`)
  return {command: `wrangler deploy -c ${configPath}` + (kind === 'n' || kind === 'r-app' ? ' --secrets-file "$SECRETS"' : '')}
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const [cmd, ...args] = process.argv.slice(2)
  const opt = k => args.includes('--' + k) ? args[args.indexOf('--' + k) + 1] : undefined
  try {
    if (!process.env.TLK_APPROVED) refuse('TLK_APPROVED is not set')
    const approved = loadApproved(process.env.TLK_APPROVED)
    const env = process.env
    const set = opt('set')
    if (set !== undefined && set !== 'rehearsal') refuse('--set must be rehearsal (or left out for staging)')
    const needsRehearsal = set === 'rehearsal' || ['r-app', 'r-app-unbound', 'r-recovery'].includes(opt('kind'))
    if (needsRehearsal && !process.env.TLK_REHEARSAL) refuse('TLK_REHEARSAL is not set')
    const rehearsal = needsRehearsal ? loadRehearsal(process.env.TLK_REHEARSAL, approved) : undefined
    const target = set === 'rehearsal' ? rehearsal : undefined
    if (cmd === 'capture') {
      const {publicResources} = await import('./deploy-lint.mjs')
      const next = capture({approved, binding: opt('binding'), output: readFileSync(0, 'utf8'), pub: publicResources(), rehearsal: target})
      if (target) saveRehearsal(process.env.TLK_REHEARSAL, next, approved); else saveApproved(process.env.TLK_APPROVED, next)
      console.log(`verify: captured the ${opt('binding')} ID into the ${target ? 'rehearsal' : 'approved'} mapping`)
    } else {
      const result = cmd === 'create' ? checkCreate({approved, binding: opt('binding'), env, rehearsal: target})
        : cmd === 'd1' ? checkD1({approved, binding: opt('binding'), configPath: opt('config'), op: opt('op'), env, gate: opt('gate') ?? 'g1', rehearsal: target})
        : cmd === 'deploy' ? checkDeploy({approved, kind: opt('kind'), configPath: opt('config'), env, gate: opt('gate') ?? 'g1', rehearsal, scenario: opt('scenario')})
        : refuse('usage: staging-verify.mjs create|capture|d1|deploy ...')
      console.log(`verify: pass (${cmd})\n  approved command: ${result.command}` + (result.note ? `\n  ${result.note}` : ''))
    }
  } catch (e) {
    console.error(`verify: refused: ${e.message}`)
    process.exit(1)
  }
}
