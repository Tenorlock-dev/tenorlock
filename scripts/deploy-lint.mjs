// The P8 deploy lint. It reads one rendered Wrangler config and refuses anything a gate does not
// allow, before any upload. Local only: it reads files, never the network or the account. Messages name config
// keys, never their values, so its output can go into evidence as it is.
//
//   node scripts/deploy-lint.mjs <rendered-config> --kind <kind> --gate g1|g2a|g2b|g2c
//
// Kinds (deploy/staging.template.jsonc): c0 and c0-routed are the restricted fallback; n is the first build
// that can reach data, chain reads off; n-rpc adds the public testnet RPC and is allowed in G2b only; checkpoint is
// the separate tenorlock-checkpoint Worker, whose Durable Object N binds to.
// G2c only: checkpoint-signed is the staging checkpoint with the owner's public key (administrative calls need a
// signed authorization); r-checkpoint, r-app and r-recovery are the isolated rehearsal stack (its own checkpoint,
// app, recovery Workflow, the rehearsal ledger and control databases, hostname and Access application), checked against the approved
// rehearsal mapping (TLK_REHEARSAL). Nothing may cross between staging and the rehearsal. r-app-unbound is r-app
// with no services binding at all, for the rehearsal's missing-checkpoint scenario only; every other r-app check applies.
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
export const G2C_KINDS = ['checkpoint-signed', 'r-checkpoint', 'r-app', 'r-app-unbound', 'r-recovery']
// The one rehearsal scenario that deploys the rehearsal app without its checkpoint binding (missing checkpoint).
export const UNBOUND_SCENARIO = 'missing-checkpoint'
export const ALL_KINDS = [...KINDS, ...G2C_KINDS]
export const GATES = ['g1', 'g2a', 'g2b', 'g2c']
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const PLACEHOLDER_ID = /^0{8}-0{4}-0{4}-0{4}-0{11}[0-9a-f]$/
const HOST = /^(?=.{4,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/
const TEAM_ISSUER = /^https:\/\/([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)\.cloudflareaccess\.com$/
const DATA_BINDINGS = ['d1_databases', 'kv_namespaces', 'r2_buckets', 'durable_objects', 'services', 'queues', 'ratelimits', 'vectorize',
  'hyperdrive', 'analytics_engine_datasets', 'ai', 'browser', 'workflows', 'mtls_certificates', 'send_email', 'dispatch_namespaces',
  'secrets_store_secrets', 'images', 'version_metadata', 'tail_consumers', 'pipelines', 'unsafe']
const FORBIDDEN_VARS = ['INVITED_OPERATORS', 'RECEIPT_KEYS', 'LOG_PSEUDONYM_KEY']   // Worker secrets, never plain variables: a variable is visible in the dashboard and the config
// The app reaches the checkpoint only through its AppGate entrypoint, which has no administrative method; only the checkpoint binds its class.
const APP_GATE_BINDING = {binding: 'CHECKPOINT', service: 'tenorlock-checkpoint', entrypoint: 'AppGate'}
const SELF_BINDING = {name: 'K', class_name: 'Checkpoint'}
// The checkpoint class must never restore itself (point-in-time recovery is reachable only from its own code), and
// the Worker makes no outbound request of any kind.
const CHECKPOINT_FORBIDDEN = /RestoreBookmark|getBookmarkForTime|getCurrentBookmark|\bfetch\s*\(\s*[^)\s]|\bconnect\s*\(|WebSocket|deleteAll|\benv\.(?!(K|RECOVERY_PUBLIC_KEY|RECOVERY_SCOPE|CHECKPOINT_ID)\b)/
// The checkpoint's only variables, all three required together for G2c and later: the owner's public key and the
// scope it serves (./src/checkpoint/authz.ts). Without them every administrative call is refused.
const CHECKPOINT_VARS = ['CHECKPOINT_ID', 'RECOVERY_PUBLIC_KEY', 'RECOVERY_SCOPE']

// The public website's resources and the coming-soon page, read from their tracked configs: a staging config
// may never bind one of their D1 databases or take one of their hostnames. Read from this repository unless a test
// passes another base. Fail closed: each file must exist, parse and hold what it is known to hold (wrangler.jsonc:
// the dev and main environments, each with one real D1 ID; coming-soon/wrangler.jsonc: at least one custom
// domain). Anything less throws, so a missing or emptied source can never make the lint pass.
export const PUBLIC_SOURCES = ['wrangler.jsonc', 'coming-soon/wrangler.jsonc']
export function publicResources(base = ROOT) {
  const read = f => {
    let text
    try { text = readFileSync(join(base, f), 'utf8') } catch { throw new Error(`public website source ${f} is missing or unreadable`) }
    try { return parseJsonc(text) } catch { throw new Error(`public website source ${f} is malformed`) }
  }
  const [site, soon] = PUBLIC_SOURCES.map(read)
  const ids = new Set(), hosts = new Set()
  for (const env of ['dev', 'main']) {
    const real = (site?.env?.[env]?.d1_databases ?? []).map(b => String(b?.database_id ?? '').toLowerCase()).filter(id => UUID.test(id) && !/^[0-]+[0-9a-f]?$/.test(id))
    if (real.length !== 1) throw new Error(`public website source ${PUBLIC_SOURCES[0]} is incomplete (env.${env} must hold exactly one real D1 ID)`)
    ids.add(real[0])
  }
  if (ids.size !== 2) throw new Error(`public website source ${PUBLIC_SOURCES[0]} is incomplete (the dev and main D1 IDs must differ)`)
  for (const r of Array.isArray(soon?.routes) ? soon.routes : []) {
    const h = typeof r?.pattern === 'string' ? r.pattern.toLowerCase() : ''
    if (r?.custom_domain === true && HOST.test(h)) hosts.add(h)
  }
  if (hosts.size === 0) throw new Error(`public website source ${PUBLIC_SOURCES[1]} is incomplete (no custom domain)`)
  return {ids, hosts}
}
// Hostnames a staging route may never take, whatever the approved mapping says: each public hostname and its
// www, app and mcp names (the names planned for production).
export const forbiddenHosts = pub => new Set([...pub.hosts].flatMap(h => [h, `www.${h}`, `app.${h}`, `mcp.${h}`]))

// The approved staging mapping (approved by the owner and kept outside Git; scripts/staging-approved.mjs loads it). It is
// the independent record a rendered config is checked against: the expected hostname and database IDs never come
// from the config being checked. Database IDs are null until each database is created and its ID captured from
// the creation result.
export const APPROVED_D1 = {LEDGER: {name: 'tenorlock-ledger-staging', dir: 'migrations-ledger'}, CONTROL: {name: 'tenorlock-control-staging', dir: 'migrations-control'}}
export function validateApproved(a, pub) {
  const problems = []
  const no = (cond, message) => { if (cond) problems.push('approved mapping: ' + message) }
  if (!a || typeof a !== 'object' || Array.isArray(a)) return ['approved mapping: not an object']
  no(JSON.stringify(Object.keys(a).sort()) !== JSON.stringify(['account_id', 'd1', 'staging_host', 'version']), 'keys must be exactly version, account_id, staging_host, d1')
  no(a.version !== 1, 'version must be 1')
  no(typeof a.account_id !== 'string' || !/^[0-9a-f]{32}$/.test(a.account_id), 'account_id must be 32 lowercase hex characters')
  no(typeof a.staging_host !== 'string' || !HOST.test(a.staging_host), 'staging_host must be a bare lowercase hostname')
  no(typeof a.staging_host === 'string' && forbiddenHosts(pub).has(a.staging_host), 'staging_host is a public website or planned production hostname')
  const d1 = a.d1 && typeof a.d1 === 'object' ? a.d1 : {}
  no(JSON.stringify(Object.keys(d1).sort()) !== JSON.stringify(['CONTROL', 'LEDGER']), 'd1 must hold exactly LEDGER and CONTROL')
  const ids = []
  for (const [binding, expected] of Object.entries(APPROVED_D1)) {
    const e = d1[binding] ?? {}
    no(JSON.stringify(Object.keys(e).sort()) !== JSON.stringify(['id', 'name']), `d1.${binding} keys must be exactly name and id`)
    no(e.name !== expected.name, `d1.${binding}.name must be ${expected.name}`)
    if (e.id === null) continue
    no(typeof e.id !== 'string' || !UUID.test(e.id), `d1.${binding}.id must be null or a lowercase UUID`)
    no(typeof e.id === 'string' && PLACEHOLDER_ID.test(e.id), `d1.${binding}.id is a placeholder`)
    no(typeof e.id === 'string' && pub.ids.has(e.id.toLowerCase()), `d1.${binding}.id belongs to the public website`)
    ids.push(e.id)
  }
  no(ids.length === 2 && ids[0] === ids[1], 'LEDGER and CONTROL must have different IDs')
  return problems
}

export function lint(config, {kind, gate, root = ROOT, approved, rehearsal, publicBase = ROOT}) {
  const problems = []
  const no = (cond, message) => { if (cond) problems.push(message) }
  if (!ALL_KINDS.includes(kind)) return [`unknown kind (expected one of ${ALL_KINDS.join(', ')})`]
  if (!GATES.includes(gate)) return [`unknown gate (expected one of ${GATES.join(', ')})`]
  if (G2C_KINDS.includes(kind)) return lintG2c(config, {kind, gate, root, approved, rehearsal, publicBase})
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
  no(/\{\{[A-Z0-9_]+\}\}/.test(text), 'an unfilled {{PLACEHOLDER}} remains')
  const obs = config.observability ?? {}
  no(obs.logs?.invocation_logs !== false, 'observability.logs.invocation_logs must be false')
  no(obs.redact_query_string !== true, 'observability.redact_query_string must be true')
  no(obs.traces?.enabled !== false, 'observability.traces.enabled must be false')
  no(obs.issues?.enabled !== false, 'observability.issues.enabled must be false')
  no(obs.logs?.destinations?.length > 0 || obs.traces?.destinations?.length > 0, 'observability destinations: no log export')
  // Routes: unambiguous custom domains only, and for a routed kind exactly the approved staging hostname.
  let pub = null
  try { pub = publicResources(publicBase) } catch (e) { problems.push(`public website sources: ${e.message}`) }
  no(config.route !== undefined, 'route: use routes (a single route key is ambiguous)')
  no(config.routes !== undefined && !Array.isArray(config.routes), 'routes must be a list')
  const routes = Array.isArray(config.routes) ? config.routes : []
  for (const r of routes) {
    const ok = r && typeof r === 'object' && JSON.stringify(Object.keys(r).sort()) === JSON.stringify(['custom_domain', 'pattern'])
    no(!ok, 'routes: each route must be exactly {pattern, custom_domain} (no zone, path or wildcard)')
    no(!ok || r.custom_domain !== true, 'routes: only custom domains (no zone route patterns)')
    no(!ok || typeof r.pattern !== 'string' || !HOST.test(r.pattern), 'routes: a custom domain must be a bare lowercase hostname')
    if (ok && pub) no(forbiddenHosts(pub).has(String(r.pattern).toLowerCase()), 'routes: a public website or planned production hostname, never a staging host')
  }
  no(routes.length > 1, 'routes: one hostname only (no alternate hosts)')
  const routed = kind === 'c0-routed' || kind === 'n' || kind === 'n-rpc'
  const needsApproved = routed
  let approvedOk = false
  if (needsApproved) {
    if (approved === undefined) problems.push(`${kind}: no approved mapping (set TLK_APPROVED); the expected hostname and IDs come only from it`)
    else if (pub) {
      const ap = validateApproved(approved, pub)
      problems.push(...ap)
      approvedOk = ap.length === 0
    }
  }
  if (routed && approvedOk && routes.length === 1) no(routes[0].pattern !== approved.staging_host, `${kind}: the hostname is not the approved staging hostname`)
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
    const code = (src('src/checkpoint/worker.ts') + src('src/checkpoint/core.ts') + src('src/checkpoint/authz.ts')).replace(/\/\/.*$/gm, '')
    no(!code.includes('class Checkpoint extends DurableObject'), 'checkpoint: this tree has no Checkpoint class')
    // The app's entrypoint must have no administrative method: recovery steps belong to RecoveryAdmin only.
    const gateBody = code.slice(code.indexOf('export class AppGate '), code.indexOf('\n}', code.indexOf('export class AppGate ')))
    no(!code.includes('export class AppGate extends WorkerEntrypoint') || !code.includes('export class RecoveryAdmin extends WorkerEntrypoint'),
      'checkpoint: this tree has no AppGate and RecoveryAdmin entrypoints (built before the entrypoint split)')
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
    no(!!pub && pub.ids.has(String(b.database_id).toLowerCase()), `${kind}: d1 ${b.binding} database_id belongs to the public website, never staging`)
    const expected = approvedOk ? approved.d1[b.binding] : null
    if (approvedOk && expected) {
      no(expected.id === null, `${kind}: the approved mapping has no ${b.binding} ID yet (capture it from the creation result first)`)
      no(expected.id !== null && String(b.database_id).toLowerCase() !== expected.id, `${kind}: d1 ${b.binding} database_id is not the approved ${b.binding} ID`)
      no(b.database_name !== expected.name, `${kind}: d1 ${b.binding} database_name is not the approved name`)
      no(!String(b.migrations_dir ?? '').replace(/\\/g, '/').endsWith(APPROVED_D1[b.binding].dir), `${kind}: d1 ${b.binding} migrations_dir must be ${APPROVED_D1[b.binding].dir}`)
    }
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
  no(!/reserveRpc\(/.test(src('src/app/app.ts')) || !/t\.reserve\(\)/.test(src('src/chain/rpc.ts')), `${kind}: this tree does not reserve RPC attempts before dispatch (built before the RPC ceiling)`)
  no(!/batch_not_supported/.test(src('src/app/app.ts')), `${kind}: this tree accepts JSON-RPC arrays on /mcp (built before the single-message rule)`)
  no(!existsSync(join(root, 'migrations-control/0005_narrowing_chain.sql')) || !/await gate\(/.test(src('src/app/auth.ts')) || !/narrow\(/.test(src('src/app/store.ts')),
    `${kind}: this tree does not check the recovery checkpoint (built before the checkpoint)`)
  no(!/pseudonymLine\(/.test(src('src/app/app.ts')), `${kind}: this tree logs raw workspace and agent IDs (built before log pseudonyms)`)
  // Workers Logs attaches each request's URL path to the app's own log line and redacts only query values, so a
  // route with an ID in its path (as in 4946ee5) logs that ID, and so would a line for a path that is not a route.
  no(/route\(\s*'[A-Z]+',\s*[`']\/[^`']*(?<!\$)\{[a-z_]+\}/.test(src('src/app/app.ts')) || !/if \(known\) log\(/.test(src('src/app/app.ts')),
    `${kind}: this tree puts IDs in logged URL paths (built before fixed paths)`)
  return problems
}

// ---- G2c: the signed staging checkpoint and the isolated rehearsal stack ----

// The approved rehearsal mapping (scripts/staging-approved.mjs, loadRehearsal): the owner's record of the rehearsal
// hostname, its own Access application's audience tag and the two rehearsal databases, kept outside Git like the
// staging mapping. It must share nothing with staging except the account.
export const REHEARSAL_D1 = {LEDGER: {key: 'LEDGER', name: 'tenorlock-ledger-rehearsal', dir: 'migrations-ledger'},
  CONTROL: {key: 'CONTROL', name: 'tenorlock-control-rehearsal', dir: 'migrations-control'}}
export const REHEARSAL = {app: 'tenorlock-app-rehearsal', checkpoint: 'tenorlock-checkpoint-rehearsal', recovery: 'tenorlock-recovery-rehearsal'}
export function validateRehearsal(r, staging, pub) {
  const problems = []
  const no = (cond, message) => { if (cond) problems.push('rehearsal mapping: ' + message) }
  if (!r || typeof r !== 'object' || Array.isArray(r)) return ['rehearsal mapping: not an object']
  no(JSON.stringify(Object.keys(r).sort()) !== JSON.stringify(['access_aud', 'account_id', 'd1', 'rehearsal_host', 'version']), 'keys must be exactly version, account_id, rehearsal_host, access_aud, d1')
  no(r.version !== 1, 'version must be 1')
  no(!staging || r.account_id !== staging.account_id, 'account_id must be the approved staging account')
  no(typeof r.rehearsal_host !== 'string' || !HOST.test(r.rehearsal_host), 'rehearsal_host must be a bare lowercase hostname')
  no(!!staging && r.rehearsal_host === staging.staging_host, 'rehearsal_host must differ from the staging hostname')
  no(typeof r.rehearsal_host === 'string' && forbiddenHosts(pub).has(r.rehearsal_host), 'rehearsal_host is a public website or planned production hostname')
  no(typeof r.access_aud !== 'string' || !/^[0-9a-f]{64}$/.test(r.access_aud), 'access_aud must be the rehearsal Access application\'s audience tag')
  const d1 = r.d1 && typeof r.d1 === 'object' ? r.d1 : {}
  no(JSON.stringify(Object.keys(d1).sort()) !== JSON.stringify(['CONTROL', 'LEDGER']), 'd1 must hold exactly LEDGER and CONTROL')
  const stagingIds = new Set(Object.values(staging?.d1 ?? {}).map(e => e?.id).filter(Boolean))
  const ids = []
  for (const spec of Object.values(REHEARSAL_D1)) {
    const e = d1[spec.key] ?? {}
    no(JSON.stringify(Object.keys(e).sort()) !== JSON.stringify(['id', 'name']), `d1.${spec.key} keys must be exactly name and id`)
    no(e.name !== spec.name, `d1.${spec.key}.name must be ${spec.name}`)
    if (e.id === null) continue
    no(typeof e.id !== 'string' || !UUID.test(e.id) || PLACEHOLDER_ID.test(e.id), `d1.${spec.key}.id must be null or a real lowercase UUID`)
    no(typeof e.id === 'string' && pub.ids.has(e.id), `d1.${spec.key}.id belongs to the public website`)
    no(typeof e.id === 'string' && stagingIds.has(e.id), `d1.${spec.key}.id is a staging database`)
    ids.push(e.id)
  }
  no(ids.length === 2 && ids[0] === ids[1], 'the rehearsal LEDGER and CONTROL must have different IDs')
  return problems
}

function checkpointRules(config, {name, scope, src}, no) {
  no(config.name !== name, `checkpoint: name must be ${name}`)
  no(!String(config.main).endsWith('src/checkpoint/worker.ts'), 'checkpoint: main must be src/checkpoint/worker.ts')
  for (const key of DATA_BINDINGS.filter(k => k !== 'durable_objects')) no(config[key] !== undefined && !(Array.isArray(config[key]) && config[key].length === 0), `checkpoint: no ${key}`)
  no(JSON.stringify(config.durable_objects) !== JSON.stringify({bindings: [SELF_BINDING]}), 'checkpoint: durable_objects must be exactly K, bound to its own Checkpoint class (no script_name)')
  const vars = config.vars ?? {}
  no(JSON.stringify(Object.keys(vars).sort()) !== JSON.stringify(CHECKPOINT_VARS), `checkpoint: vars must be exactly ${CHECKPOINT_VARS.join(', ')}`)
  no(!/^[A-Za-z0-9_-]{43}$/.test(vars.RECOVERY_PUBLIC_KEY ?? ''), 'checkpoint: RECOVERY_PUBLIC_KEY must be the owner\'s Ed25519 public key (43 base64url characters)')
  no(vars.RECOVERY_SCOPE !== scope, `checkpoint: RECOVERY_SCOPE must be ${scope}`)
  no(vars.CHECKPOINT_ID !== name, 'checkpoint: CHECKPOINT_ID must be the Worker\'s own name')
  no(config.secrets?.required?.length > 0, 'checkpoint: no secrets')
  no(config.assets !== undefined, 'checkpoint: no assets')
  no(config.compatibility_flags?.length > 0, 'checkpoint: no compatibility flags')
  no((config.routes ?? []).length > 0, 'checkpoint: no hostname or route (no public endpoint)')
  no(JSON.stringify(config.migrations) !== JSON.stringify([{tag: 'v1', new_sqlite_classes: ['Checkpoint']}]),
    'checkpoint: migrations must be exactly v1 creating the SQLite class Checkpoint (never a delete, rename or transfer)')
  const code = (src('src/checkpoint/worker.ts') + src('src/checkpoint/core.ts') + src('src/checkpoint/authz.ts')).replace(/\/\/.*$/gm, '')
  no(CHECKPOINT_FORBIDDEN.test(code), 'checkpoint: the class may not restore itself, read env or make outbound requests')
  const cls = code.slice(code.indexOf('export class Checkpoint '), code.indexOf('\n}', code.indexOf('export class Checkpoint ')))
  for (const m of ['recreate', 'resolve', 'suspend', 'reopen'])
    no(!new RegExp(`async ${m}\\([^)]*token: string\\)[\\s\\S]{0,200}?admit\\(token`).test(cls), `checkpoint: this tree does not verify an owner-signed authorization for ${m} (built before signed recovery)`)
}

function lintG2c(config, {kind, gate, root, approved, rehearsal, publicBase}) {
  const problems = []
  const no = (cond, message) => { if (cond) problems.push(message) }
  const src = f => existsSync(join(root, f)) ? readFileSync(join(root, f), 'utf8') : ''
  no(gate !== 'g2c', `${kind}: allowed in G2c only`)
  no(config.workers_dev !== false, 'workers_dev must be false')
  no(config.preview_urls !== false, 'preview_urls must be false')
  no(config.env !== undefined, 'env: a rendered config is flat (no named environments)')
  no(config.triggers?.crons?.length > 0, 'triggers.crons: no schedules')
  no(/\{\{[A-Z_0-9]+\}\}/.test(JSON.stringify(config)), 'an unfilled {{PLACEHOLDER}} remains')
  const obs = config.observability ?? {}
  no(obs.logs?.invocation_logs !== false, 'observability.logs.invocation_logs must be false')
  no(obs.redact_query_string !== true, 'observability.redact_query_string must be true')
  no(obs.traces?.enabled !== false, 'observability.traces.enabled must be false')
  no(obs.issues?.enabled !== false, 'observability.issues.enabled must be false')
  no(config.route !== undefined, 'route: use routes (a single route key is ambiguous)')
  let pub = null
  try { pub = publicResources(publicBase) } catch (e) { problems.push(`public website sources: ${e.message}`) }
  if (kind === 'checkpoint-signed') { checkpointRules(config, {name: 'tenorlock-checkpoint', scope: 'staging', src}, no); return problems }
  if (kind === 'r-checkpoint') { checkpointRules(config, {name: REHEARSAL.checkpoint, scope: 'rehearsal', src}, no); return problems }

  // r-app and r-recovery bind the rehearsal databases: both mappings are needed, and must be valid.
  let ok = false
  if (approved === undefined || rehearsal === undefined) problems.push(`${kind}: the approved staging and rehearsal mappings are both required (TLK_APPROVED, TLK_REHEARSAL)`)
  else if (pub) {
    const p = [...validateApproved(approved, pub), ...validateRehearsal(rehearsal, approved, pub)]
    problems.push(...p)
    ok = p.length === 0
    for (const spec of Object.values(REHEARSAL_D1)) no(ok && rehearsal.d1[spec.key].id === null, `${kind}: the rehearsal mapping has no ${spec.key} ID yet (capture it from the creation result first)`)
  }
  const stagingIds = new Set(Object.values(approved?.d1 ?? {}).map(e => e?.id).filter(Boolean))
  const d1 = config.d1_databases ?? []
  no(d1.length !== 2 || d1.map(b => b.binding).sort().join() !== 'CONTROL,LEDGER', `${kind}: d1_databases must be exactly LEDGER and CONTROL`)
  for (const b of d1) {
    const spec = REHEARSAL_D1[b.binding]
    no(!spec || b.database_name !== spec.name, `${kind}: d1 ${b.binding} must be the rehearsal database ${spec?.name ?? ''}`.trim())
    no(stagingIds.has(String(b.database_id).toLowerCase()), `${kind}: d1 ${b.binding} is a staging database, never the rehearsal's`)
    no(!!pub && pub.ids.has(String(b.database_id).toLowerCase()), `${kind}: d1 ${b.binding} database_id belongs to the public website`)
    if (ok && spec) no(String(b.database_id).toLowerCase() !== rehearsal.d1[spec.key].id, `${kind}: d1 ${b.binding} database_id is not the approved rehearsal ${spec.key} ID`)
  }
  no(config.migrations?.length > 0, `${kind}: no Durable Object migrations`)

  if (kind === 'r-recovery') {
    no(config.name !== REHEARSAL.recovery, `r-recovery: name must be ${REHEARSAL.recovery}`)
    no(!String(config.main).endsWith('src/recovery/workflow.ts'), 'r-recovery: main must be src/recovery/workflow.ts')
    no((config.routes ?? []).length > 0, 'r-recovery: no hostname or route (it is started with wrangler workflows trigger)')
    for (const key of DATA_BINDINGS.filter(k => !['d1_databases', 'services', 'workflows'].includes(k)))
      no(config[key] !== undefined && !(Array.isArray(config[key]) && config[key].length === 0), `r-recovery: no ${key}`)
    no(JSON.stringify(config.workflows) !== JSON.stringify([{name: REHEARSAL.recovery, binding: 'RECOVERY', class_name: 'RecoveryWorkflow'}]),
      `r-recovery: workflows must be exactly ${REHEARSAL.recovery} (class RecoveryWorkflow)`)
    no(JSON.stringify(config.services) !== JSON.stringify([{binding: 'ADMIN', service: REHEARSAL.checkpoint, entrypoint: 'RecoveryAdmin'}]),
      `r-recovery: services must be exactly ADMIN, bound to ${REHEARSAL.checkpoint}'s RecoveryAdmin entrypoint (never the staging checkpoint)`)
    no(config.vars && Object.keys(config.vars).length > 0, 'r-recovery: no vars')
    no(config.secrets?.required?.length > 0, 'r-recovery: no secrets')
    no(config.assets !== undefined, 'r-recovery: no assets')
    const code = (src('src/recovery/workflow.ts') + src('src/recovery/run.ts')).replace(/\/\/.*$/gm, '')
    no(!/retries: \{limit: 0, delay: 0\}/.test(code) || !/recover-e\$\{p\.epoch\}/.test(code), 'r-recovery: this tree does not pin step retries to 0 and the instance ID to the epoch')
    no(/\bfetch\s*\(\s*[^)\s]|\bconnect\s*\(|WebSocket|\benv\.(?!(LEDGER|CONTROL|ADMIN)\b)/.test(code), 'r-recovery: the Workflow reads only LEDGER, CONTROL and ADMIN, and makes no outbound request')
    return problems
  }

  // r-app: every check N passes, with the rehearsal names in place of the staging ones, plus the rehearsal's own.
  // r-app-unbound: the same, except that it binds no service at all (no checkpoint, staging's or the rehearsal's).
  no(config.name !== REHEARSAL.app, `r-app: name must be ${REHEARSAL.app}`)
  if (kind === 'r-app-unbound') no(config.services !== undefined && !(Array.isArray(config.services) && config.services.length === 0),
    'r-app-unbound: services must be empty (the missing-checkpoint scenario binds no checkpoint at all)')
  else no(JSON.stringify(config.services) !== JSON.stringify([{binding: 'CHECKPOINT', service: REHEARSAL.checkpoint, entrypoint: 'AppGate'}]),
    `r-app: services must be exactly CHECKPOINT, bound to ${REHEARSAL.checkpoint}'s AppGate entrypoint (never the staging checkpoint)`)
  const routes = Array.isArray(config.routes) ? config.routes : []
  no(routes.length !== 1 || JSON.stringify(routes[0]) !== JSON.stringify({pattern: rehearsal?.rehearsal_host, custom_domain: true}), 'r-app: exactly one custom domain, the approved rehearsal hostname')
  no(ok && config.vars?.ACCESS_AUD !== rehearsal.access_aud, 'r-app: vars.ACCESS_AUD must be the rehearsal Access application\'s own audience tag')
  no('CHAIN_RPC_URL' in (config.vars ?? {}), 'r-app: CHAIN_RPC_URL must be unset (chain reads off)')
  if (ok) {
    const asN = {...config, name: 'tenorlock-app', services: [APP_GATE_BINDING],
      d1_databases: d1.map(b => ({...b, database_name: APPROVED_D1[b.binding]?.name}))}
    const mapping = {version: 1, account_id: approved.account_id, staging_host: rehearsal.rehearsal_host,
      d1: {LEDGER: {name: APPROVED_D1.LEDGER.name, id: rehearsal.d1.LEDGER.id}, CONTROL: {name: APPROVED_D1.CONTROL.name, id: rehearsal.d1.CONTROL.id}}}
    for (const p of lint(asN, {kind: 'n', gate: 'g2c', root, approved: mapping, publicBase})) problems.push(p.replace(/^n:/, 'r-app:'))
  }
  return problems
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const [path, ...rest] = process.argv.slice(2)
  const opt = k => rest[rest.indexOf('--' + k) + 1]
  if (!path || !rest.includes('--kind') || !rest.includes('--gate')) { console.error('usage: deploy-lint.mjs <config> --kind <kind> --gate <gate>'); process.exit(2) }
  const {loadApproved, loadRehearsal} = await import('./staging-approved.mjs')
  let approved, rehearsal
  try {
    approved = process.env.TLK_APPROVED ? loadApproved(process.env.TLK_APPROVED) : undefined
    rehearsal = process.env.TLK_REHEARSAL ? loadRehearsal(process.env.TLK_REHEARSAL, approved) : undefined
  } catch (e) { console.error(`deploy lint: ${e.message}`); process.exit(1) }
  const problems = lint(parseJsonc(readFileSync(path, 'utf8')), {kind: opt('kind'), gate: opt('gate'), approved, rehearsal})
  if (problems.length) { console.error(`deploy lint: ${problems.length} problem(s)\n` + problems.map(p => '  - ' + p).join('\n')); process.exit(1) }
  console.log(`deploy lint: pass (${opt('kind')}, ${opt('gate')})`)
}
