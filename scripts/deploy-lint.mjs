// The P8 deploy lint (D32 item 1). It reads one rendered Wrangler config and refuses anything a gate does not
// allow, before any upload. Local only: it reads files, never the network or the account. Messages name config
// keys, never their values, so its output can go into evidence as it is.
//
//   node scripts/deploy-lint.mjs <rendered-config> --kind c0|c0-routed|checkpoint|n|n-rpc --gate g1|g2a|g2b|g2c
//
// Kinds (deploy/staging.template.jsonc): c0 and c0-routed are the restricted fallback; n is the first build
// that can reach data, chain reads off; n-rpc adds the public testnet RPC and is allowed in G2b only; checkpoint is
// the separate tenorlock-checkpoint Worker (D33), whose Durable Object N binds to.
import { readFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { PUBLIC_TESTNET_RPC } from '../src/chain/reader.ts'

const ROOT = new URL('..', import.meta.url).pathname

// JSONC: line and block comments outside strings, and trailing commas.
export function parseJsonc(text) {
  let out = '', i = 0, inString = false
  while (i < text.length) {
    const c = text[i], d = text[i + 1]
    if (inString) { out += c; if (c === '\\') { out += d; i += 2; continue } if (c === '"') inString = false; i++; continue }
    if (c === '"') { inString = true; out += c; i++; continue }
    if (c === '/' && d === '/') { while (i < text.length && text[i] !== '\n') i++; continue }
    if (c === '/' && d === '*') { i = text.indexOf('*/', i + 2); if (i < 0) throw new Error('unterminated comment'); i += 2; continue }
    out += c; i++
  }
  return JSON.parse(out.replace(/,(\s*[}\]])/g, '$1'))
}

export const KINDS = ['c0', 'c0-routed', 'checkpoint', 'n', 'n-rpc']
export const GATES = ['g1', 'g2a', 'g2b', 'g2c']
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const PLACEHOLDER_ID = /^0{8}-0{4}-0{4}-0{4}-0{11}[0-9a-f]$/
const HOST = /^(?=.{4,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/
const TEAM_ISSUER = /^https:\/\/([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)\.cloudflareaccess\.com$/
const DATA_BINDINGS = ['d1_databases', 'kv_namespaces', 'r2_buckets', 'durable_objects', 'services', 'queues', 'ratelimits', 'vectorize',
  'hyperdrive', 'analytics_engine_datasets', 'ai', 'browser', 'workflows', 'mtls_certificates', 'send_email', 'dispatch_namespaces',
  'secrets_store_secrets', 'images', 'version_metadata', 'tail_consumers', 'pipelines', 'unsafe']
const FORBIDDEN_VARS = ['INVITED_OPERATORS', 'RECEIPT_KEYS', 'LOG_PSEUDONYM_KEY']   // Worker secrets (D32 item 4, D33), never plain variables
// The app reaches the checkpoint only through its AppGate entrypoint (D35); only the checkpoint binds its class.
const APP_GATE_BINDING = {binding: 'CHECKPOINT', service: 'tenorlock-checkpoint', entrypoint: 'AppGate'}
const SELF_BINDING = {name: 'K', class_name: 'Checkpoint'}
// The checkpoint class must never restore itself (point-in-time recovery is reachable only from its own code), and
// the Worker makes no outbound request of any kind.
const CHECKPOINT_FORBIDDEN = /RestoreBookmark|getBookmarkForTime|getCurrentBookmark|\bfetch\s*\(\s*[^)\s]|\bconnect\s*\(|WebSocket|deleteAll|\benv\.(?!K\b)/

export function lint(config, {kind, gate, root = ROOT}) {
  const problems = []
  const no = (cond, message) => { if (cond) problems.push(message) }
  if (!KINDS.includes(kind)) return [`unknown kind (expected one of ${KINDS.join(', ')})`]
  if (!GATES.includes(gate)) return [`unknown gate (expected one of ${GATES.join(', ')})`]
  const c0 = kind.startsWith('c0')
  const text = JSON.stringify(config)
  const src = f => existsSync(join(root, f)) ? readFileSync(join(root, f), 'utf8') : ''

  // Everywhere.
  if (kind === 'checkpoint') no(config.name !== 'tenorlock-checkpoint', 'checkpoint: name must be tenorlock-checkpoint (its own Worker and lifecycle)')
  else no(config.name !== 'tenorlock-app', 'name must be tenorlock-app (one Worker, so C0 is a rollback target of N)')
  no(config.workers_dev !== false, 'workers_dev must be false')
  no(config.preview_urls !== false, 'preview_urls must be false')
  no(config.env !== undefined, 'env: a rendered config is flat (no named environments)')
  no(config.triggers?.crons?.length > 0, 'triggers.crons: no schedules in P8')
  no(/\{\{[A-Z_]+\}\}/.test(text), 'an unfilled {{PLACEHOLDER}} remains')
  const obs = config.observability ?? {}
  no(obs.logs?.invocation_logs !== false, 'observability.logs.invocation_logs must be false (D32 item 5)')
  no(obs.redact_query_string !== true, 'observability.redact_query_string must be true')
  no(obs.traces?.enabled !== false, 'observability.traces.enabled must be false')
  no(obs.issues?.enabled !== false, 'observability.issues.enabled must be false')
  no(obs.logs?.destinations?.length > 0 || obs.traces?.destinations?.length > 0, 'observability destinations: no log export')
  const routes = config.routes ?? (config.route ? [config.route] : [])
  for (const r of routes) {
    const pattern = typeof r === 'string' ? r : r.pattern
    no(typeof r === 'string' || r.custom_domain !== true, 'routes: only custom domains (no zone route patterns)')
    no(typeof pattern !== 'string' || !HOST.test(pattern), 'routes: a custom domain must be a bare hostname')
  }
  no(routes.length > 1, 'routes: one hostname only (no alternate hosts)')
  no(kind === 'c0' && routes.length > 0, 'c0: no hostname (use c0-routed to attach one)')
  no(kind === 'checkpoint' && routes.length > 0, 'checkpoint: no hostname or route (no public endpoint)')
  no(kind !== 'c0' && kind !== 'checkpoint' && routes.length !== 1, `${kind}: exactly one custom domain`)
  no(kind !== 'checkpoint' && config.migrations?.length > 0, `${kind}: no Durable Object migrations in tenorlock-app (a rollback cannot cross one, and C0 must stay a target)`)

  if (kind === 'checkpoint') {
    no(!String(config.main).endsWith('src/checkpoint/worker.ts'), 'checkpoint: main must be src/checkpoint/worker.ts')
    for (const key of DATA_BINDINGS.filter(k => k !== 'durable_objects')) no(config[key] !== undefined && !(Array.isArray(config[key]) && config[key].length === 0), `checkpoint: no ${key}`)
    no(JSON.stringify(config.durable_objects) !== JSON.stringify({bindings: [SELF_BINDING]}),
      'checkpoint: durable_objects must be exactly K, bound to its own Checkpoint class (no script_name)')
    no(config.vars && Object.keys(config.vars).length > 0, 'checkpoint: no vars')
    no(config.secrets?.required?.length > 0, 'checkpoint: no secrets')
    no(config.assets !== undefined, 'checkpoint: no assets')
    no(config.compatibility_flags?.length > 0, 'checkpoint: no compatibility flags')
    no(JSON.stringify(config.migrations) !== JSON.stringify([{tag: 'v1', new_sqlite_classes: ['Checkpoint']}]),
      'checkpoint: migrations must be exactly v1 creating the SQLite class Checkpoint (never a delete, rename or transfer)')
    no(config.exports !== undefined, 'checkpoint: declare the class by its v1 migration only')
    const code = (src('src/checkpoint/worker.ts') + src('src/checkpoint/core.ts')).replace(/\/\/.*$/gm, '')
    no(!code.includes('class Checkpoint extends DurableObject'), 'checkpoint: this tree has no Checkpoint class')
    // The app's entrypoint must have no administrative method (D35 item 5).
    const gateBody = code.slice(code.indexOf('export class AppGate '), code.indexOf('\n}', code.indexOf('export class AppGate ')))
    no(!code.includes('export class AppGate extends WorkerEntrypoint') || !code.includes('export class RecoveryAdmin extends WorkerEntrypoint'),
      'checkpoint: this tree has no AppGate and RecoveryAdmin entrypoints (pre-D35 build)')
    no(/^\s+(transitions|recreate|resolve|suspend|reopen)\(/m.test(gateBody), 'checkpoint: the AppGate entrypoint exposes an administrative method')
    no(CHECKPOINT_FORBIDDEN.test(code), 'checkpoint: the class may not restore itself, read env or make outbound requests')
    return problems
  }

  if (c0) {
    no(config.main !== join(root, 'src/app/c0.ts') && !String(config.main).endsWith('src/app/c0.ts'), 'c0: main must be src/app/c0.ts')
    for (const key of DATA_BINDINGS) no(config[key] !== undefined && !(Array.isArray(config[key]) && config[key].length === 0), `c0: no ${key}`)
    no(config.vars && Object.keys(config.vars).length > 0, 'c0: no vars')
    no(config.secrets?.required?.length > 0, 'c0: no secrets')
    no(config.assets !== undefined, 'c0: no assets')
    no(config.compatibility_flags?.length > 0, 'c0: no compatibility flags')
    return problems
  }

  // n and n-rpc: the first data-capable build and its G2b variant.
  no(!String(config.main).endsWith('src/app/app.ts'), `${kind}: main must be src/app/app.ts`)
  for (const key of DATA_BINDINGS.filter(k => !['d1_databases', 'ratelimits', 'services'].includes(k)))
    no(config[key] !== undefined && !(Array.isArray(config[key]) && config[key].length === 0), `${kind}: no ${key}`)
  no(JSON.stringify(config.services) !== JSON.stringify([APP_GATE_BINDING]),
    `${kind}: services must be exactly CHECKPOINT, bound to tenorlock-checkpoint's AppGate entrypoint (never RecoveryAdmin or the class itself)`)
  const d1 = config.d1_databases ?? []
  no(d1.length !== 2 || d1.map(b => b.binding).sort().join() !== 'CONTROL,LEDGER', `${kind}: d1_databases must be exactly LEDGER and CONTROL`)
  for (const b of d1) {
    no(!UUID.test(b.database_id ?? '') || PLACEHOLDER_ID.test(b.database_id), `${kind}: d1 ${b.binding} database_id must be a real ID, not a placeholder`)
    no(!/-staging$/.test(b.database_name ?? ''), `${kind}: d1 ${b.binding} must name a staging database`)
  }
  no(d1.length === 2 && d1[0].database_id === d1[1].database_id, `${kind}: LEDGER and CONTROL must be different databases`)
  no(!(config.ratelimits?.length === 1 && config.ratelimits[0].name === 'RATE_LIMIT'), `${kind}: the RATE_LIMIT binding is required`)
  const vars = config.vars ?? {}
  const issuer = TEAM_ISSUER.exec(vars.ACCESS_ISSUER ?? '')
  no(!issuer, `${kind}: vars.ACCESS_ISSUER must be https://<team>.cloudflareaccess.com`)
  no(!issuer || vars.ACCESS_JWKS_URL !== `${vars.ACCESS_ISSUER}/cdn-cgi/access/certs`, `${kind}: vars.ACCESS_JWKS_URL must be the issuer's /cdn-cgi/access/certs`)
  no(!/^[0-9a-f]{64}$/.test(vars.ACCESS_AUD ?? ''), `${kind}: vars.ACCESS_AUD must be the Access application's AUD tag`)
  const host = routes[0]?.pattern
  no(vars.APP_ORIGIN !== `https://${host}`, `${kind}: vars.APP_ORIGIN must be https:// plus the custom domain`)
  no(!/^[1-9][0-9]{0,8}$/.test(vars.CONTROL_EPOCH ?? ''), `${kind}: vars.CONTROL_EPOCH must be a positive integer`)
  for (const name of FORBIDDEN_VARS) no(name in vars, `${kind}: ${name} is a Worker secret, never a variable`)
  const required = config.secrets?.required ?? []
  for (const name of FORBIDDEN_VARS) no(!required.includes(name), `${kind}: secrets.required must list ${name}`)
  no(Object.keys(vars).some(k => !['ACCESS_ISSUER', 'ACCESS_AUD', 'ACCESS_JWKS_URL', 'APP_ORIGIN', 'CONTROL_EPOCH', 'CHAIN_RPC_URL'].includes(k)), `${kind}: an unexpected variable`)
  const a = config.assets ?? {}
  no(JSON.stringify(a.run_worker_first) !== JSON.stringify(['/api/*', '/mcp']), `${kind}: assets.run_worker_first must be ["/api/*", "/mcp"]`)
  no(a.binding !== undefined, `${kind}: no assets binding (the Worker never reads static files)`)
  // Chain reads: off everywhere except n-rpc, and n-rpc only in G2b.
  if (kind === 'n') no('CHAIN_RPC_URL' in vars, 'n: CHAIN_RPC_URL must be unset (chain reads off)')
  if (kind === 'n-rpc') {
    no(gate !== 'g2b', 'n-rpc: chain reads are allowed in G2b only')
    no(vars.CHAIN_RPC_URL !== PUBLIC_TESTNET_RPC, 'n-rpc: CHAIN_RPC_URL must be the approved public testnet endpoint')
  }
  // Never the pre-ceiling build (12435b7) or anything without the RPC ceiling: the source must reserve before dispatch.
  no(!existsSync(join(root, 'migrations-ledger/0007_rpc_budget.sql')), `${kind}: migration 0007 (RPC ceiling) is missing from this tree`)
  no(!/reserveRpc\(/.test(src('src/app/app.ts')) || !/t\.reserve\(\)/.test(src('src/chain/rpc.ts')), `${kind}: this tree does not reserve RPC attempts before dispatch (pre-D30 build)`)
  no(!/batch_not_supported/.test(src('src/app/app.ts')), `${kind}: this tree accepts JSON-RPC arrays on /mcp (pre-D32 build)`)
  no(!existsSync(join(root, 'migrations-control/0005_narrowing_chain.sql')) || !/await gate\(/.test(src('src/app/auth.ts')) || !/narrow\(/.test(src('src/app/store.ts')),
    `${kind}: this tree does not check the recovery checkpoint (pre-D33 build)`)
  no(!/pseudonymLine\(/.test(src('src/app/app.ts')), `${kind}: this tree logs raw workspace and agent IDs (pre-D33 build)`)
  return problems
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const [path, ...rest] = process.argv.slice(2)
  const opt = k => rest[rest.indexOf('--' + k) + 1]
  if (!path || !rest.includes('--kind') || !rest.includes('--gate')) { console.error('usage: deploy-lint.mjs <config> --kind <kind> --gate <gate>'); process.exit(2) }
  const problems = lint(parseJsonc(readFileSync(path, 'utf8')), {kind: opt('kind'), gate: opt('gate')})
  if (problems.length) { console.error(`deploy lint: ${problems.length} problem(s)\n` + problems.map(p => '  - ' + p).join('\n')); process.exit(1) }
  console.log(`deploy lint: pass (${opt('kind')}, ${opt('gate')})`)
}
