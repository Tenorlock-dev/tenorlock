// Guarded rehearsal operations (G2c, the remote recovery rehearsal): D1 Time Travel restore, the missing-checkpoint deploy and the stale-version
// rollback. Each one runs only on the isolated rehearsal stack. Every check runs first, and the one remote write
// is made only after all of them pass: a refusal throws before the write is ever handed to the runner. Without
// --run, nothing is executed and the approved command is printed instead. Messages name roles and resource names,
// never IDs or other values.
//
//   node scripts/rehearsal-ops.mjs restore  --binding LEDGER|CONTROL --database <rehearsal db name> --bookmark <bookmark>
//                                          --config .wrangler/staging/r-app.jsonc [--run]
//   node scripts/rehearsal-ops.mjs deploy-unbound --scenario missing-checkpoint --config .wrangler/staging/r-app-unbound.jsonc [--run]
//   node scripts/rehearsal-ops.mjs rollback --worker tenorlock-app-rehearsal --version <version id> --expect-current <version id> [--run]
//
// TLK_APPROVED, TLK_REHEARSAL and CLOUDFLARE_ACCOUNT_ID must be set; the account must be the approved one.
// rollback first reads the rehearsal Worker's versions and deployments (two read-only Wrangler calls), then checks
// that the target is an earlier version of that Worker and that the live version is the one the operator expects.
import { spawnSync } from 'node:child_process'
import { REHEARSAL, REHEARSAL_D1, UNBOUND_SCENARIO } from './deploy-lint.mjs'
import { loadApproved, loadRehearsal } from './staging-approved.mjs'
import { account, renderedConfig, lintOrRefuse, checkDeploy, Refused } from './staging-verify.mjs'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
// A D1 Time Travel bookmark: three 8-hex fields and a 32-hex field.
export const BOOKMARK = /^[0-9a-f]{8}-[0-9a-f]{8}-[0-9a-f]{8}-[0-9a-f]{32}$/
const BINDINGS = ['LEDGER', 'CONTROL']
// The only Worker names on this account that the tooling knows; anything else is unknown and refused.
const STAGING_WORKERS = ['tenorlock-app', 'tenorlock-checkpoint']
const refuse = message => { throw new Refused(message) }
// The Wrangler commands this module may run. Anything else handed to the runner is a bug, and refused.
export const READS = [['versions', 'list'], ['deployments', 'list']]
export const WRITES = [['d1', 'time-travel', 'restore'], ['deploy'], ['rollback']]
const starts = (argv, prefix) => prefix.every((p, i) => argv[i + 1] === p)
export const isWrite = argv => WRITES.some(w => starts(argv, w))

function base({approved, rehearsal, env}) {
  if (!approved) refuse('the approved staging mapping is required (TLK_APPROVED)')
  account(approved, env)
  if (!rehearsal) refuse('the rehearsal mapping is required (TLK_REHEARSAL): these operations run on the rehearsal stack only')
  if (rehearsal.account_id !== approved.account_id) refuse('the rehearsal mapping is not for the approved account')
}

// 1. D1 Time Travel restore of one rehearsal database. The role (--binding) and the database (--database) are both
// stated, and must agree with each other, with the rehearsal mapping and with the rendered r-app config, whose
// database_id is what Wrangler restores (it resolves the name through the config). Staging is never a target.
export function checkRestore({approved, rehearsal, env, binding, database, bookmark, configPath, gate = 'g2c', publicBase}) {
  base({approved, rehearsal, env})
  if (!BINDINGS.includes(binding)) refuse('--binding must be LEDGER or CONTROL')
  if (typeof database !== 'string' || database === '') refuse('--database is required: name the rehearsal database explicitly')
  const stagingD1 = Object.values(approved.d1 ?? {})
  if (stagingD1.some(e => e && (e.name === database || e.id === database))) refuse('--database names a staging database: staging is never restored by this tool')
  const spec = REHEARSAL_D1[binding]
  if (database !== spec.name) {
    const other = Object.values(REHEARSAL_D1).find(s => s.name === database)
    refuse(other ? `--database is the rehearsal ${other.key} database, not the ${binding} role's` : '--database is not a known rehearsal database')
  }
  const mine = rehearsal.d1?.[spec.key], other = rehearsal.d1?.[REHEARSAL_D1[BINDINGS.find(b => b !== binding)].key]
  if (!mine || !other || typeof mine.id !== 'string' || typeof other.id !== 'string') refuse('both rehearsal database IDs must be recorded before any restore')
  if (!UUID.test(mine.id) || !UUID.test(other.id)) refuse('a recorded rehearsal database ID is malformed')
  if (mine.id === other.id) refuse('the rehearsal LEDGER and CONTROL IDs must differ (an ambiguous mapping)')
  const stagingIds = new Set(stagingD1.map(e => e?.id).filter(Boolean))
  if (stagingIds.has(mine.id) || stagingIds.has(other.id)) refuse('a recorded rehearsal ID is a staging database')
  if (mine.name !== spec.name) refuse(`the rehearsal mapping's ${spec.key} entry does not name ${spec.name}`)
  if (typeof bookmark !== 'string' || !BOOKMARK.test(bookmark)) refuse('--bookmark must be a D1 Time Travel bookmark captured before this row')
  // The database Wrangler will restore is the config's: check it directly, then lint the whole config as r-app.
  const {config} = renderedConfig(configPath)
  const all = Array.isArray(config.d1_databases) ? config.d1_databases : []
  const byRole = all.filter(x => x.binding === binding), byName = all.filter(x => x.database_name === database)
  if (byRole.length !== 1 || byName.length !== 1 || byRole[0] !== byName[0]) refuse(`the config must hold exactly one ${binding} database, and it must be ${spec.name}`)
  if (byRole[0].database_id !== mine.id) refuse(`the config's ${binding} database_id is not the approved rehearsal ${spec.key} ID`)
  lintOrRefuse(config, 'r-app', gate, approved, publicBase, rehearsal)
  return {argv: ['wrangler', 'd1', 'time-travel', 'restore', database, '--bookmark', bookmark, '-c', configPath]}
}

// 2. The missing-checkpoint scenario: the rehearsal app without any service binding. The kind exists for this
// scenario only (checkDeploy refuses it without the scenario name, and refuses the scenario on every other kind).
export function checkUnbound({approved, rehearsal, env, scenario, configPath, gate = 'g2c', publicBase}) {
  base({approved, rehearsal, env})
  if (scenario !== UNBOUND_SCENARIO) refuse(`--scenario must be ${UNBOUND_SCENARIO}`)
  checkDeploy({approved, kind: 'r-app-unbound', configPath, env, gate, publicBase, rehearsal, scenario})
  return {argv: ['wrangler', 'deploy', '-c', configPath]}
}

// 3. Rollback of the rehearsal app to an earlier version. Before the reads: the account, the Worker and both
// version IDs. After the reads: the target is an earlier version of this Worker, the live deployment is exactly one
// version at 100 % and it is the one the operator expects. Anything missing or malformed refuses.
export function checkRollbackTarget({approved, rehearsal, env, worker, version, expectCurrent}) {
  base({approved, rehearsal, env})
  if (STAGING_WORKERS.includes(worker)) refuse('--worker is a staging Worker: staging is never rolled back by this tool')
  if (worker !== REHEARSAL.app) refuse(`--worker must be ${REHEARSAL.app} (an unknown or other Worker is refused)`)
  if (typeof version !== 'string' || !UUID.test(version)) refuse('--version must be a Worker version ID')
  if (typeof expectCurrent !== 'string' || !UUID.test(expectCurrent)) refuse('--expect-current must be the live version ID, stated before the rollback')
  if (version === expectCurrent) refuse('--version is the live version: nothing to roll back to')
}
export function checkRollback({versions, deployments, ...opts}) {
  checkRollbackTarget(opts)
  const {worker, version, expectCurrent} = opts
  if (!Array.isArray(versions) || versions.length === 0) refuse('the version list is missing or empty: verification is incomplete')
  if (!Array.isArray(deployments) || deployments.length === 0) refuse('the deployment list is missing or empty: verification is incomplete')
  for (const v of versions) {
    if (!v || typeof v.id !== 'string' || !UUID.test(v.id) || !Number.isInteger(v.number) || Number.isNaN(Date.parse(v.metadata?.created_on)))
      refuse('the version list is malformed: verification is incomplete')
  }
  if (new Set(versions.map(v => v.id)).size !== versions.length) refuse('the version list repeats a version: verification is incomplete')
  const dated = deployments.map(d => ({d, at: Date.parse(d?.created_on)}))
  if (dated.some(x => Number.isNaN(x.at) || !Array.isArray(x.d.versions))) refuse('the deployment list is malformed: verification is incomplete')
  const latest = dated.reduce((a, b) => (b.at > a.at ? b : a)).d
  if (latest.versions.length !== 1 || latest.versions[0]?.percentage !== 100) refuse('the live deployment is not exactly one version at 100 %: roll back only from a settled state')
  const live = latest.versions[0].version_id
  if (live !== expectCurrent) refuse('the live version is not the one stated in --expect-current')
  const target = versions.find(v => v.id === version), current = versions.find(v => v.id === live)
  if (!current) refuse('the live version is not in the version list: verification is incomplete')
  if (!target) refuse(`--version is not a version of ${worker}`)
  if (!(target.number < current.number)) refuse('--version is not earlier than the live version')
  return {argv: ['wrangler', 'rollback', version, '--name', worker, '--message', 'rehearsal stale-version row']}
}

// The runners: all checks first, then at most one write through `exec`. `exec(argv, {write})` returns stdout.
// A refusal throws before `exec` sees a write. Without `run`, the approved command is returned and nothing runs.
const guard = (argv, write, exec) => {
  const ok = write ? isWrite(argv) : READS.some(r => starts(argv, r))
  if (argv[0] !== 'wrangler' || !ok) refuse('internal: an unexpected command was about to run')
  return exec(argv, {write})
}
export function restore(opts, exec, run = false) {
  const {argv} = checkRestore(opts)
  return {argv, output: run ? guard(argv, true, exec) : null}
}
export function deployUnbound(opts, exec, run = false) {
  const {argv} = checkUnbound(opts)
  return {argv, output: run ? guard(argv, true, exec) : null}
}
export function rollback(opts, exec, run = false) {
  checkRollbackTarget(opts)
  const read = what => {
    let parsed
    try { parsed = JSON.parse(guard(['wrangler', what, 'list', '--name', opts.worker, '--json'], false, exec)) } catch (e) {
      if (e instanceof Refused) throw e
      refuse(`the ${what} list could not be read: verification is incomplete`)
    }
    return parsed
  }
  const {argv} = checkRollback({...opts, versions: read('versions'), deployments: read('deployments')})
  return {argv, output: run ? guard(argv, true, exec) : null}
}

// Real execution: Wrangler through npx, never a shell. Reads are captured; a write shows Wrangler's own prompt.
export function wranglerExec(argv, {write}) {
  const r = spawnSync('npx', argv, {stdio: write ? 'inherit' : ['ignore', 'pipe', 'ignore'], env: process.env})
  if (r.status !== 0) throw new Error(`wrangler exited with ${r.status}`)
  return write ? '' : r.stdout.toString()
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const [cmd, ...args] = process.argv.slice(2)
  const opt = k => args.includes('--' + k) ? args[args.indexOf('--' + k) + 1] : undefined
  const run = args.includes('--run')
  try {
    if (!process.env.TLK_APPROVED) refuse('TLK_APPROVED is not set')
    if (!process.env.TLK_REHEARSAL) refuse('TLK_REHEARSAL is not set')
    const approved = loadApproved(process.env.TLK_APPROVED)
    const rehearsal = loadRehearsal(process.env.TLK_REHEARSAL, approved)
    const common = {approved, rehearsal, env: process.env}
    const result = cmd === 'restore' ? restore({...common, binding: opt('binding'), database: opt('database'), bookmark: opt('bookmark'), configPath: opt('config')}, wranglerExec, run)
      : cmd === 'deploy-unbound' ? deployUnbound({...common, scenario: opt('scenario'), configPath: opt('config')}, wranglerExec, run)
      : cmd === 'rollback' ? rollback({...common, worker: opt('worker'), version: opt('version'), expectCurrent: opt('expect-current')}, wranglerExec, run)
      : refuse('usage: rehearsal-ops.mjs restore|deploy-unbound|rollback ...')
    console.log(run ? `rehearsal-ops: ${cmd} done` : `rehearsal-ops: pass (${cmd}), nothing run\n  approved command: ${result.argv.join(' ').replace(/[0-9a-f]{8}-[0-9a-f-]{27,}/g, '<id>')}`)
  } catch (e) {
    console.error(`rehearsal-ops: refused: ${e.message}`)
    process.exit(1)
  }
}
