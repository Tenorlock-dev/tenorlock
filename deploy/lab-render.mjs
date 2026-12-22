// Renders the Wrangler configuration that deploys the holder lab: one block of deploy/lab.production.template.jsonc
// merged onto wrangler.lab.jsonc and filled from a private values file. Local only: it uses no network, starts no
// process and reads no environment variable. It prints names, paths and field names, never a value.
//
//   node deploy/lab-render.mjs --block rehearsal|production --values <private json file> --out-dir <folder>
//                              [--holder-features on]
//
// The values file is strict JSON with exactly the names in LAB_VALUE_NAMES (deploy/lab-values.mjs), all strings:
//   {"production": {"LAB_HOST": "...", ...} or null, "rehearsal": {"REHEARSAL_LAB_HOST": "...", ...}}
// "production": null says that no production resource exists yet; only the rehearsal can be rendered then. The file
// lives outside the repository and is readable by its owner only (mode 600). The lab's four secrets never go in it.
//
// The output is <folder>/tenorlock-lab.<block>.jsonc, outside the repository, mode 600. A file there that this tool did
// not write is never touched. One it did write is removed as soon as the command names its block and folder, before
// anything else is checked: if the render then fails, nothing is left that could be deployed as if it were
// current. The other environment's file, if this tool wrote one there, is compared with the new configuration and never
// changed: a shared database, namespace or host is refused, even when the two came from different values files.
//
// The finished configuration is compared, setting by setting, with what this file says it must be, not only with the
// template: a changed template or base configuration is refused until the matching rule here is changed as well.
import { closeSync, constants, fstatSync, fsyncSync, linkSync, lstatSync, mkdirSync, openSync, readFileSync, readSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { randomBytes } from 'node:crypto'
import { basename, dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { isDeepStrictEqual } from 'node:util'
import { parseJsonc } from '../scripts/deploy-lint.mjs'
import { labConfig, LabConfigError } from '../src/lab/config.ts'
import { checkLabBlocks, checkLabRehearsal, LAB_VALUE_NAMES, LabValuesError, PUBLIC_APEX } from './lab-values.mjs'

const BLOCKS = ['rehearsal', 'production']
const PUBLIC_HOSTS = PUBLIC_APEX.flatMap(apex => [apex, `www.${apex}`])
const SECRETS = ['LAB_ADDRESS_KEY', 'LAB_PASS_KEYS', 'LAB_RPC_URL', 'TURNSTILE_SECRET']
// What is fixed for each environment. The database carries its Worker's name.
const FIXED = {
  production: {worker: 'tenorlock-holder-lab', chain: '4663'},
  rehearsal: {worker: 'tenorlock-holder-lab-rehearsal', chain: '46630', maxDailyCap: 1000}
}
const MAIN = 'src/lab/main.ts', ASSETS = './lab/dist', MIGRATIONS = 'migrations-lab'

export const MARKER = '// Rendered by deploy/lab-render.mjs'
export const outputName = block => `tenorlock-lab.${block}.jsonc`

// Its message is safe to print: it names a field, a rule or a path, never a value.
export class LabRenderError extends Error {}
const refuse = message => { throw new LabRenderError(message) }

// ---- The values file's text ----------------------------------------------------------------------------------------
const VALUE_NAMES = new Set(Object.values(LAB_VALUE_NAMES).flat())
const PRINTABLE = new Set([...BLOCKS, ...VALUE_NAMES, ...SECRETS])
// A name this tool does not know could itself be a pasted secret, so it is not repeated.
const named = name => PRINTABLE.has(name) ? name : 'a name that is not listed'
const secretName = name => /secret|key|pass(?!_ttl)|private|mnemonic|seed|credential|bearer|auth|rpc_?url|api_?token/i.test(name)
// A URL, a "kid:key" entry, a recovery phrase, or a long run of key characters that is not an address, an ID or a number.
const PLAIN_FACT = /^(?:0x[0-9a-f]{40}|[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}|[0-9]{1,78})$/i
const secretValue = value => !PLAIN_FACT.test(value) && (/:\/\/|^[a-z0-9]{1,16}:[A-Za-z0-9_-]{16,}|[A-Za-z0-9_+/=-]{32,}/.test(value) || value.trim().split(/\s+/).length >= 12)

// JSON.parse keeps the last of two equal names, so the text itself is read for them. Only called on valid JSON.
function refuseDuplicates(text) {
  const open = [], tokens = text.match(/"(?:[^"\\]|\\.)*"|[{}[\]:]/g) ?? []
  tokens.forEach((token, i) => {
    if (token === '{' || token === '[') open.push(new Set())
    else if (token === '}' || token === ']') open.pop()
    else if (token !== ':' && tokens[i + 1] === ':') {
      const name = JSON.parse(token)
      if (open.at(-1).has(name)) refuse(`the values file gives ${named(name)} twice`)
      open.at(-1).add(name)
    }
  })
}

function refuseSecrets(value, field) {
  if (typeof value === 'string' && secretValue(value)) refuse(`the values file: ${field} looks like a secret; secrets never belong in this file`)
  if (!value || typeof value !== 'object') return
  for (const [name, inner] of Object.entries(value)) {
    if (!Array.isArray(value) && !VALUE_NAMES.has(name) && (secretName(name) || secretValue(name)))
      refuse(`the values file has a secret's name or a secret as a name (${named(name)}); secrets never belong in this file`)
    refuseSecrets(inner, Array.isArray(value) ? field : named(name))
  }
}

const isBlock = value => value !== null && typeof value === 'object' && !Array.isArray(value)

export function parseValues(text) {
  let values
  // The parser's own message quotes the text, so it is not passed on.
  try { values = JSON.parse(text) } catch { refuse('the values file is not valid JSON') }
  if (!isBlock(values)) refuse('the values file must be one JSON object')
  refuseDuplicates(text)
  refuseSecrets(values, 'an entry')
  for (const name of Object.keys(values)) if (!BLOCKS.includes(name)) refuse('the values file has a top-level name other than production and rehearsal')
  for (const block of BLOCKS) {
    if (!Object.hasOwn(values, block)) refuse(`the values file has no ${block} entry${block === 'production' ? ' (write "production": null while no production resource exists)' : ''}`)
    if (values[block] === null && block === 'production') continue
    if (!isBlock(values[block])) refuse(`the values file: ${block} must be an object`)
    for (const name of Object.keys(values[block])) if (!LAB_VALUE_NAMES[block].includes(name)) refuse(`the values file: ${block} has ${named(name)}, which does not belong there`)
  }
  return values
}

// ---- The configuration ---------------------------------------------------------------------------------------------
const strings = v => typeof v === 'string' ? [v] : v && typeof v === 'object' ? Object.entries(v).flatMap(([k, x]) => [k, ...strings(x)]) : []
const fill = (v, values) => typeof v === 'string' ? v.replace(/\{\{([A-Z_]+)\}\}/g, (all, name) => Object.hasOwn(values, name) ? values[name] : all)
  : Array.isArray(v) ? v.map(x => fill(x, values)) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, fill(x, values)])) : v

function build(block, values, {base, template, root, holder}) {
  const overlay = isBlock(template) && Object.hasOwn(template, block) ? template[block] : null
  if (!isBlock(base) || !isBlock(overlay)) refuse('the base configuration or the template block is missing')
  const config = {...base, ...fill(overlay, values), vars: {...base.vars, ...fill(overlay.vars, values)}}
  if (holder === 'on') config.vars.HOLDER_UNLOCK = 'on'
  // Wrangler resolves a path from the configuration file's own folder, and that file lives outside the checkout.
  const absolute = path => typeof path === 'string' ? join(root, path) : path
  config.main = absolute(config.main)
  if (config.assets) config.assets = {...config.assets, directory: absolute(config.assets.directory)}
  if (Array.isArray(config.d1_databases)) config.d1_databases = config.d1_databases.map(d => ({...d, migrations_dir: absolute(d.migrations_dir)}))
  return config
}

// Secrets made here, in memory, only so that labConfig can judge the settings. They are not written or used.
const madeUpSecrets = block => ({LAB_PASS_KEYS: `k1:${randomBytes(32).toString('base64url')}`, LAB_ADDRESS_KEY: randomBytes(32).toString('base64url'),
  TURNSTILE_SECRET: randomBytes(16).toString('hex'),
  LAB_RPC_URL: block === 'production' ? `https://robinhood-mainnet.g.alchemy.com/v2/${randomBytes(16).toString('hex')}` : 'https://rpc.testnet.chain.robinhood.com/'})

// Compares a finished configuration with every rule. It takes nothing on trust from the template or the base.
function checkConfig(block, config, values, {root, holder}) {
  const own = role => values[block === 'rehearsal' ? `REHEARSAL_${role}` : role]
  const {worker, chain, maxDailyCap} = FIXED[block]
  const wrong = setting => refuse(`${block}: the finished configuration has a wrong ${setting}; the template or the base configuration was changed`)
  if (strings(config).some(s => /\{\{|\}\}/.test(s))) refuse(`${block}: a placeholder is left in the finished configuration`)
  const {vars, compatibility_date: date, secrets, ...rest} = config
  const expected = {
    name: worker, main: join(root, MAIN), assets: {directory: join(root, ASSETS), binding: 'ASSETS', run_worker_first: true},
    workers_dev: false, preview_urls: false, routes: [{pattern: own('LAB_HOST'), custom_domain: true}], triggers: {crons: ['5 * * * *']},
    d1_databases: [{binding: 'LAB', database_name: worker, database_id: own('LAB_DB_ID'), migrations_dir: join(root, MIGRATIONS)}],
    ratelimits: [{name: 'LAB_RATE_LIMIT', namespace_id: own('RATE_LIMIT_NAMESPACE_ID'), simple: {limit: 20, period: 60}}],
    observability: {logs: {enabled: true, invocation_logs: false, head_sampling_rate: 1}, traces: {enabled: false}, issues: {enabled: false}, redact_query_string: true}
  }
  for (const key of Object.keys(expected)) if (!isDeepStrictEqual(rest[key], expected[key])) wrong(key)
  if (Object.keys(rest).some(key => !Object.hasOwn(expected, key))) wrong('set of top-level settings')
  if (typeof date !== 'string' || !/^20[0-9]{2}-[01][0-9]-[0-3][0-9]$/.test(date)) wrong('compatibility_date')
  if (!isBlock(secrets) || !Array.isArray(secrets.required) || !isDeepStrictEqual({...secrets, required: [...secrets.required].sort()}, {required: SECRETS})) wrong('list of required secrets')

  const expectedVars = {LAB_ORIGIN: `https://${own('LAB_HOST')}`, LAB_CHAIN_ID: chain, TOKEN_ADDRESS: own('TOKEN_ADDRESS'), TOKEN_DECIMALS: own('TOKEN_DECIMALS'),
    HOLDER_THRESHOLD: own('HOLDER_THRESHOLD'), RPC_DAILY_CAP: own('RPC_DAILY_CAP'), FANOUT_PER_DAY: '5', HOLDER_UNLOCK: holder, TURNSTILE_MODE: ''}
  for (const key of Object.keys(expectedVars)) if (vars[key] !== expectedVars[key]) wrong(key)
  if (Object.keys(vars).some(key => key !== 'PASS_TTL_S' && !Object.hasOwn(expectedVars, key))) wrong('set of vars')
  if (typeof vars.PASS_TTL_S !== 'string' || !/^[1-9][0-9]{1,4}$/.test(vars.PASS_TTL_S) || Number(vars.PASS_TTL_S) > 86_400) wrong('PASS_TTL_S')

  // The Worker's own check: the address checksum, the decimals, the threshold, the cap and the origin.
  let accepted
  try { accepted = labConfig({...vars, ...madeUpSecrets(block)}) } catch (e) {
    if (e instanceof LabConfigError) refuse(`${block}: the Worker would refuse ${e.field}`)
    throw e
  }
  if (maxDailyCap !== undefined && accepted.rpcDailyCap > maxDailyCap) refuse(`${block}: RPC_DAILY_CAP is above the ceiling of ${maxDailyCap} calls a day`)
  if (String(accepted.chainId) !== chain || accepted.turnstileStub) wrong('vars')
}

// The two finished configurations share no resource, and neither holds the other's host, database or token address. The
// checks above already lead here one block at a time; this one compares the two results and assumes none of that.
export function checkSeparate(one, two) {
  const identity = c => ({'Worker name': c.name, 'host': c.routes[0].pattern, 'database name': c.d1_databases[0].database_name,
    'database ID': c.d1_databases[0].database_id, 'rate-limit namespace': c.ratelimits[0].namespace_id, 'chain': c.vars.LAB_CHAIN_ID})
  const a = identity(one), b = identity(two)
  for (const what of Object.keys(a)) {
    if (typeof a[what] !== 'string' || typeof b[what] !== 'string') refuse(`one environment's configuration has no ${what}`)
    if (a[what] === b[what]) refuse(`production and rehearsal have the same ${what}`)
  }
  for (const [mine, other] of [[one, two], [two, one]]) {
    const held = new Set(strings(mine).map(s => s.replace(/^https:\/\//, '')))
    for (const [what, value] of [...Object.entries(identity(other)).slice(0, 4), ['token address', other.vars.TOKEN_ADDRESS]])
      if (held.has(value) && !(what === 'token address' && value === mine.vars.TOKEN_ADDRESS)) refuse(`one environment's configuration holds the other's ${what}`)
  }
}

// Pure: everything it needs is given, and it reads no file. values is parseValues' result, base and template are the two
// parsed files, root is the checkout's real path. Holder features are off unless holderFeatures is exactly 'on'.
export function renderLab({block, values, base, template, root, holderFeatures = 'off'}) {
  if (!BLOCKS.includes(block)) refuse('the block must be rehearsal or production')
  if (holderFeatures !== 'on' && holderFeatures !== 'off') refuse('holder features must be on or off')
  if (!isBlock(values) || !Object.hasOwn(values, 'production')) refuse('the values have no production entry')
  const {production, rehearsal} = values
  if (block === 'production' && production === null) refuse('production can only be rendered with both blocks filled')
  try {
    if (production === null) checkLabRehearsal(rehearsal, {publicHosts: PUBLIC_HOSTS})
    else checkLabBlocks({production, rehearsal}, {publicHosts: PUBLIC_HOSTS})
  } catch (e) {
    if (e instanceof LabValuesError) refuse(`the values file: ${named(e.field)} is missing or refused (the rules are in deploy/lab-values.mjs)`)
    throw e
  }
  // Whichever block is asked for, every block given is built and checked in full.
  const built = {}
  for (const kind of BLOCKS) {
    if (values[kind] === null) continue
    const context = {base, template, root, holder: kind === block ? holderFeatures : 'off'}
    built[kind] = build(kind, values[kind], context)
    checkConfig(kind, built[kind], values[kind], context)
  }
  if (built.production) checkSeparate(built.production, built.rehearsal)
  const config = built[block]
  return {config, text: `${MARKER} for ${block}. Private: it holds real IDs and must never enter the repository.\n${JSON.stringify(config, null, 2)}\n`}
}

// ---- Files ---------------------------------------------------------------------------------------------------------
// What is at a path, a link not followed; undefined when nothing is, a path under a file included.
const look = path => { try { return lstatSync(path) } catch (e) { if (e.code === 'ENOENT' || e.code === 'ENOTDIR') return undefined; throw e } }

// Whether a real path lies in a repository: a folder above it holds .git (a folder, or a file in a worktree) or, for a
// copy without it, the lab's base configuration. Looked up on disk, so another spelling of the same folder counts too.
const insideRepository = path => ['.git', 'wrangler.lab.jsonc'].some(name => look(join(path, name))) || (path !== dirname(path) && insideRepository(dirname(path)))
const OUTSIDE = 'must be outside every repository (a folder above it holds .git or wrangler.lab.jsonc)'

// The real path of a folder that may not exist yet: the deepest part that exists is resolved, links included.
function realFolder(path) {
  let dir = resolve(path)
  const missing = []
  while (!look(dir)) { missing.unshift(basename(dir)); dir = dirname(dir) }
  let real
  try { real = realpathSync(dir) } catch { refuse('the output folder goes through a broken link') }
  if (!statSync(real).isDirectory()) refuse('the output folder is a file, or lies under one')
  return join(real, ...missing)
}

function readValues(path) {
  const st = look(resolve(path))
  if (!st) refuse('the values file does not exist')
  if (!st.isFile()) refuse('the values file must be a regular file, not a link or a folder')
  const real = realpathSync(resolve(path))
  if (insideRepository(real)) refuse(`the values file ${OUTSIDE}`)
  const fd = openSync(real, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const open = fstatSync(fd)
    if (!open.isFile()) refuse('the values file must be a regular file, not a link or a folder')
    if ((open.mode & 0o077) !== 0) refuse('the values file must be readable by its owner only (chmod 600)')
    if (open.nlink !== 1) refuse('the values file has a second name (a hard link), which could be inside the repository')
    if (open.size > 65_536) refuse('the values file is too large')
    return readFileSync(fd, 'utf8')
  } finally { closeSync(fd) }
}

function writtenHere(path) {
  if (!look(path)?.isFile()) return false
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try { const head = Buffer.alloc(MARKER.length); readSync(fd, head, 0, MARKER.length, 0); return head.toString('utf8') === MARKER } finally { closeSync(fd) }
}

// The other environment's file may come from another values file, so it is compared here as well. It is only read.
function checkOther(dir, block, config) {
  const name = outputName(BLOCKS.find(b => b !== block)), path = join(dir, name)
  try {
    if (!look(path)) return []
    if (!writtenHere(path)) return [`${name} in the output folder was not written by this tool, so it was not compared`]
    checkSeparate(config, parseJsonc(readFileSync(path, 'utf8')))
    return []
  } catch (e) {
    if (e instanceof LabRenderError) refuse(`${e.message}; compared with ${name}, already in the output folder and left alone: correct the values, or move that file away if it is out of date`)
    return refuse(`${name}, already in the output folder, cannot be read, so the two environments cannot be compared; it was left alone`)
  }
}

// What the configuration points at must be there and must be the checkout's own, not a link to somewhere else.
function checkCheckout(root) {
  const real = (path, folder) => { const p = join(root, path), st = look(p); return st ? realpathSync(p) === p && (folder ? st.isDirectory() : st.isFile()) : null }
  if (!real(MAIN, false)) refuse(`${MAIN} is missing from the checkout, or reached through a link`)
  if (!real(MIGRATIONS, true)) refuse(`${MIGRATIONS} is missing from the checkout, or reached through a link`)
  const assets = real(ASSETS, true)
  if (assets === false) refuse('lab/dist is not a folder of the checkout')
  return assets === true
}

// One level at a time: Node's recursive form never returns where a folder cannot be made at all, as under /proc.
function makeFolder(dir) {
  if (look(dir)) return
  makeFolder(dirname(dir))
  mkdirSync(dir, {mode: 0o700})
}

function write(dir, name, text) {
  makeFolder(dir)
  if (realpathSync(dir) !== dir) refuse('the output folder changed while rendering')
  if ((statSync(dir).mode & 0o002) !== 0) refuse('the output folder can be written by anyone (chmod 700)')
  const out = join(dir, name), tmp = join(dir, `.${name}.${process.pid}.tmp`)
  const fd = openSync(tmp, 'wx', 0o600)
  try {
    try { writeFileSync(fd, text); fsyncSync(fd) } finally { closeSync(fd) }
    // A link, unlike a rename, never replaces what is already there.
    linkSync(tmp, out)
  } catch (e) {
    if (e.code === 'EEXIST') refuse('a file appeared at the output path while rendering; it was left alone')
    throw e
  } finally {
    // A failure here says nothing about the finished file, so it is reported and does not fail the render.
    try { rmSync(tmp, {force: true}) } catch { console.error(`note: remove the temporary file ${tmp} by hand`) }
  }
}

// ---- The command ---------------------------------------------------------------------------------------------------
const USAGE = 'usage: node deploy/lab-render.mjs --block rehearsal|production --values <private json file> --out-dir <folder> [--holder-features on]'
const OPTIONS = ['--block', '--values', '--out-dir', '--holder-features']

// The block and the folder are looked for on their own first, so that a mistake elsewhere in the command still clears the
// earlier file it would have replaced. given is null when the command as a whole is not usable.
function parseArguments(argv) {
  const value = option => {
    const at = argv.indexOf(option), v = argv[at + 1]
    return at >= 0 && argv.lastIndexOf(option) === at && v && !v.startsWith('--') ? v : undefined
  }
  const block = value('--block'), folder = value('--out-dir'), values = value('--values'), features = value('--holder-features')
  const pairs = argv.every((a, i) => i % 2 ? !a.startsWith('--') : OPTIONS.includes(a) && value(a) !== undefined)
  const usable = pairs && argv.length % 2 === 0 && BLOCKS.includes(block) && folder && values && (features ?? 'on') === 'on'
  return {block: BLOCKS.includes(block) ? block : undefined, folder, given: usable ? {values, holderFeatures: features} : null}
}

function run(argv, script) {
  const {block, folder, given} = parseArguments(argv)
  if (!block || !folder) { console.error(`${USAGE}\nnothing was read, written or removed; do not deploy from an earlier file`); return 2 }
  const name = outputName(block)
  let cleared = false
  try {
    const self = realpathSync(script), root = dirname(dirname(self))
    if (resolve(script) !== self) refuse('run this tool from the checkout itself, not through a link to it')
    const dir = realFolder(folder)
    if (insideRepository(dir)) refuse(`the output folder ${OUTSIDE}`)
    const out = join(dir, name)
    if (look(out)) {
      if (!writtenHere(out)) refuse(`${name} exists in the output folder and was not written by this tool; it was left alone`)
      rmSync(out)
    }
    cleared = true
    if (!given) refuse(`the command is not usable\n${USAGE}`)
    const pageBuilt = checkCheckout(root)
    const read = path => parseJsonc(readFileSync(join(root, path), 'utf8'))
    const {config, text} = renderLab({block, values: parseValues(readValues(given.values)), base: read('wrangler.lab.jsonc'),
      template: read('deploy/lab.production.template.jsonc'), root, holderFeatures: given.holderFeatures})
    if (!isDeepStrictEqual(parseJsonc(text), config)) refuse('the finished file does not read back as the checked configuration')
    const notes = checkOther(dir, block, config), {HOLDER_THRESHOLD: threshold, TOKEN_DECIMALS: decimals} = config.vars
    if (BigInt(threshold) < 10n ** BigInt(decimals)) notes.push('HOLDER_THRESHOLD is less than one whole token: it counts the smallest units, so check it against TOKEN_DECIMALS')
    notes.push(`${pageBuilt ? '' : 'lab/dist does not exist yet; '}before the deploy, build the page with the ${block} Turnstile site key (VITE_TURNSTILE_SITEKEY=<key> npm run build:lab)`)
    write(dir, name, text)
    console.log(`rendered: ${out}\nenvironment: ${block}\nworker: ${config.name}\nholder features: ${config.vars.HOLDER_UNLOCK}`)
    if (config.vars.HOLDER_UNLOCK === 'on') console.log('HOLDER FEATURES ARE ON in this file, because --holder-features on was given. Render again without it to switch them off.')
    for (const note of notes) console.log(`note: ${note}`)
    return 0
  } catch (e) {
    // Any other error may quote what it was working on, so only its code is printed (EACCES, ENOSPC and the like).
    console.error(`lab render failed: ${e instanceof LabRenderError ? e.message : `unexpected error (${e?.code ?? e?.name ?? 'unknown'})`}`)
    console.error(cleared ? `nothing was written; any earlier ${block} file of this tool was removed before the checks` : 'nothing was written or removed; do not deploy from an earlier file')
    return given ? 1 : 2
  }
}

// Only as a command, never when imported. Node gives the script's path as typed, so a link to it is still visible.
const invoked = process.argv[1]
let command = false
try { command = invoked !== undefined && realpathSync(invoked) === realpathSync(fileURLToPath(import.meta.url)) } catch {}
if (command) process.exitCode = run(process.argv.slice(2), invoked)
