// Guarded sender for the rehearsal recovery Workflow: creates one instance or sends one event through Cloudflare's
// Workflows REST API, with the owner's signed token in the request body only. The token is read from a private file
// (mode 600, outside the repository) or from standard input, never from a command argument. The sender never reads
// the signing key: it takes a token that recovery-authorize.mjs already printed.
//
//   node scripts/workflow-send.mjs create --workflow tenorlock-recovery-rehearsal --instance status-<label> --op status [--run]
//   node scripts/workflow-send.mjs create --workflow tenorlock-recovery-rehearsal --instance recover-e<N> --op recover
//                                         --epoch <N> --reason restore|incident|rehearsal --ledger-current true|false
//                                         --token-file <path> | --token-stdin [--run]
//   node scripts/workflow-send.mjs create --workflow tenorlock-recovery-rehearsal --instance resolve-<pending id> --op resolve
//                                         --no-restore-since true|false --token-file <path> | --token-stdin [--run]
//   node scripts/workflow-send.mjs event  --workflow tenorlock-recovery-rehearsal --instance recover-e<N> --type restored [--run]
//   node scripts/workflow-send.mjs event  --workflow tenorlock-recovery-rehearsal --instance recover-e<N> --type confirm-reopen
//                                         --release <hash,...> | --release-none --token-file <path> | --token-stdin [--run]
//   node scripts/workflow-send.mjs reconcile --workflow tenorlock-recovery-rehearsal --instance <id> [--key create|event:<type>]
//
// TLK_APPROVED, TLK_REHEARSAL and CLOUDFLARE_ACCOUNT_ID must be set, and the account must be the approved one. Only the
// rehearsal Workflow is accepted; the staging Workflow and any other name are refused. Without --run nothing is sent:
// the request is printed with the token replaced by its claims (which hold no secret).
//
// Exactly one request per run, with no retry. Every send is recorded first in a private journal (mode 600). A send
// whose outcome is not known (timeout, network failure, a 5xx or unreadable answer) stays "unknown", and nothing more
// is sent for that instance until `reconcile` (a read-only GET) has shown what happened. A send that was accepted is
// never sent again.
//
// Authentication: Wrangler's existing login, read with `wrangler auth token --json` through a pipe (so the
// credential is in no command argument and is never printed). The sender creates no credential and asks for no
// permission Wrangler does not already hold.
import { spawnSync } from 'node:child_process'
import { readFileSync, writeFileSync, lstatSync, openSync, closeSync, renameSync, unlinkSync } from 'node:fs'
import { dirname, basename, join, resolve, isAbsolute } from 'node:path'
import { REHEARSAL } from './deploy-lint.mjs'
import { loadApproved, loadRehearsal } from './staging-approved.mjs'
import { account, Refused } from './staging-verify.mjs'

export { Refused }
const refuse = message => { throw new Refused(message) }
const ROOT = resolve(new URL('..', import.meta.url).pathname)
export const API = 'https://api.cloudflare.com/client/v4'
export const WORKFLOW = REHEARSAL.recovery
const STAGING_WORKFLOWS = ['tenorlock-recovery']
export const EVENT_TYPES = ['restored', 'confirm-reopen']
export const TIMEOUT_MS = 30_000
const EPOCH = /^[1-9][0-9]{0,8}$/
const TOKEN = /^[A-Za-z0-9_-]{20,4000}\.[A-Za-z0-9_-]{86}$/
const HASH = /^[0-9a-f]{64}$/
const STATUS_ID = /^status-[a-z0-9-]{1,40}$/
const RECOVER_ID = /^recover-e([1-9][0-9]{0,8})$/
const RESOLVE_ID = /^resolve-[0-9a-f-]{36}$/
const REASONS = ['restore', 'incident', 'rehearsal']

// Replaces every known secret in a text before it is printed. Messages are written without secrets in the first
// place; this is the second line.
export function redactor(secrets) {
  const list = secrets.filter(s => typeof s === 'string' && s.length >= 8)
  return text => list.reduce((t, s) => t.split(s).join('<redacted>'), String(text))
}

function bool(v, name) {
  if (v !== 'true' && v !== 'false') refuse(`${name} must be true or false`)
  return v === 'true'
}

// The signed token: from a private file or standard input, exactly one of them.
export function readToken({tokenFile, tokenStdin}, readStdin) {
  if (tokenFile !== undefined && tokenStdin) refuse('give --token-file or --token-stdin, not both')
  let raw
  if (tokenFile !== undefined) {
    if (typeof tokenFile !== 'string' || !isAbsolute(tokenFile)) refuse('--token-file must be an absolute path')
    const abs = resolve(tokenFile)
    if (abs === ROOT || abs.startsWith(ROOT + '/')) refuse('--token-file must be outside the repository')
    let st
    try { st = lstatSync(abs) } catch { refuse('the token file is missing or unreadable') }
    if (!st.isFile()) refuse('the token file must be a regular file (not a link or folder)')
    if ((st.mode & 0o077) !== 0) refuse('the token file must be readable by its owner only (mode 600)')
    try { raw = readFileSync(abs, 'utf8') } catch { refuse('the token file is missing or unreadable') }
  } else if (tokenStdin) {
    raw = readStdin()
  } else refuse('this request needs the owner\'s token: --token-file <path> or --token-stdin')
  const token = String(raw ?? '').trim()
  if (!TOKEN.test(token)) refuse('the token is not a signed recovery token')
  return token
}

// The claims of a token, decoded without verifying it (the checkpoint verifies). Used to refuse a token that is
// plainly for another place or action, and to show the owner what is about to be sent.
export function claimsOf(token) {
  let claims
  try { claims = JSON.parse(Buffer.from(token.split('.')[0], 'base64url').toString('utf8')) } catch { refuse('the token\'s claims cannot be read') }
  if (!claims || typeof claims !== 'object') refuse('the token\'s claims cannot be read')
  return claims
}
function checkClaims(claims, {actions, epoch, now}) {
  if (claims.env !== 'rehearsal') refuse('the token is not for the rehearsal')
  if (claims.checkpoint !== REHEARSAL.checkpoint) refuse('the token is not for the rehearsal checkpoint')
  if (!actions.includes(claims.action)) refuse(`the token authorizes ${String(claims.action)}, not ${actions.join(' or ')}`)
  if (epoch !== undefined && String(claims.args?.epoch) !== epoch) refuse('the token is for another epoch')
  if (typeof claims.not_after !== 'number' || claims.not_after <= now) refuse('the token has expired')
}
const describe = c => `<token: ${c.action} env=${c.env} checkpoint=${c.checkpoint} args=${JSON.stringify(c.args)} expires=${new Date(c.not_after).toISOString()}>`

// Builds the one request. Every check runs here, before anything is sent or journaled.
const ALLOWED = {
  create: ['workflow', 'instance', 'op', 'epoch', 'reason', 'ledger-current', 'no-restore-since', 'token-file', 'token-stdin', 'run'],
  event: ['workflow', 'instance', 'type', 'release', 'release-none', 'token-file', 'token-stdin', 'run'],
  reconcile: ['workflow', 'instance', 'key']}
export function plan({cmd, opts, approved, rehearsal, env, readStdin, now}) {
  if (typeof cmd !== 'string' || !Object.hasOwn(ALLOWED, cmd)) refuse('usage: workflow-send.mjs create|event|reconcile ...')
  // A token or payload can never arrive as an argument: there is no such option, and any unknown option is refused.
  for (const name of Object.keys(opts)) if (!ALLOWED[cmd].includes(name)) refuse(`--${name} is not an option of ${cmd}`)
  if (!approved) refuse('the approved staging mapping is required (TLK_APPROVED)')
  account(approved, env)
  if (!rehearsal) refuse('the rehearsal mapping is required (TLK_REHEARSAL): the sender serves the rehearsal only')
  if (rehearsal.account_id !== approved.account_id) refuse('the rehearsal mapping is not for the approved account')
  const workflow = opts.workflow
  if (STAGING_WORKFLOWS.includes(workflow)) refuse('the staging recovery Workflow is refused: the sender serves the rehearsal only')
  if (workflow !== WORKFLOW) refuse(`--workflow must be ${WORKFLOW}`)
  const instance = opts.instance
  if (typeof instance !== 'string') refuse('--instance is required')
  const base = `/accounts/${approved.account_id}/workflows/${WORKFLOW}/instances`
  const tokenGiven = opts['token-file'] !== undefined || opts['token-stdin']

  if (cmd === 'create') {
    const op = opts.op
    if (op === 'status') {
      if (!STATUS_ID.test(instance)) refuse('a status instance ID is status-<label>')
      if (tokenGiven) refuse('a status run takes no token')
      return {key: 'create', instance, method: 'POST', path: base, body: {instance_id: instance, params: {op: 'status'}}, shown: {instance_id: instance, params: {op: 'status'}}, secrets: []}
    }
    if (op === 'recover') {
      const m = RECOVER_ID.exec(instance)
      if (!m) refuse('a recovery instance ID is recover-e<epoch>')
      if (!EPOCH.test(opts.epoch ?? '') || opts.epoch !== m[1]) refuse('--epoch must be a positive integer equal to the instance\'s epoch')
      if (!REASONS.includes(opts.reason)) refuse('--reason must be restore, incident or rehearsal')
      const ledger = bool(opts['ledger-current'], '--ledger-current')
      const token = readToken({tokenFile: opts['token-file'], tokenStdin: opts['token-stdin']}, readStdin)
      const c = claimsOf(token)
      checkClaims(c, {actions: ['suspend', 'recreate'], epoch: opts.epoch, now})
      const params = {op: 'recover', epoch: opts.epoch, reason: opts.reason, ledger_current: ledger}
      return {key: 'create', instance, method: 'POST', path: base, body: {instance_id: instance, params: {...params, auth: token}},
        shown: {instance_id: instance, params: {...params, auth: describe(c)}}, secrets: [token]}
    }
    if (op === 'resolve') {
      if (!RESOLVE_ID.test(instance)) refuse('a resolve instance ID is resolve-<pending change id>')
      const nrs = bool(opts['no-restore-since'], '--no-restore-since')
      const token = readToken({tokenFile: opts['token-file'], tokenStdin: opts['token-stdin']}, readStdin)
      const c = claimsOf(token)
      checkClaims(c, {actions: ['resolve'], now})
      const params = {op: 'resolve', no_restore_since: nrs}
      return {key: 'create', instance, method: 'POST', path: base, body: {instance_id: instance, params: {...params, auth: token}},
        shown: {instance_id: instance, params: {...params, auth: describe(c)}}, secrets: [token]}
    }
    refuse('--op must be status, recover or resolve')
  }

  if (cmd === 'event') {
    const m = RECOVER_ID.exec(instance)
    if (!m) refuse('events go to a recovery instance only (recover-e<epoch>)')
    const type = opts.type
    if (!EVENT_TYPES.includes(type)) refuse(`--type must be ${EVENT_TYPES.join(' or ')}`)
    const path = `${base}/${instance}/events/${type}`
    if (type === 'restored') {
      if (tokenGiven) refuse('the restored event takes no token')
      if (opts.release !== undefined || opts['release-none']) refuse('the restored event takes no release list')
      return {key: `event:${type}`, instance, method: 'POST', path, body: {}, shown: {}, secrets: []}
    }
    let release
    if (opts['release-none'] && opts.release !== undefined) refuse('give --release or --release-none, not both')
    if (opts['release-none']) release = []
    else if (typeof opts.release === 'string') {
      release = opts.release.split(',')
      if (!release.every(h => HASH.test(h))) refuse('--release must be hashes (64 hex characters), comma-separated')
      if (new Set(release).size !== release.length) refuse('--release lists a hash twice')
    } else refuse('confirm-reopen needs --release <hash,...> or --release-none')
    const token = readToken({tokenFile: opts['token-file'], tokenStdin: opts['token-stdin']}, readStdin)
    const c = claimsOf(token)
    checkClaims(c, {actions: ['reopen'], epoch: m[1], now})
    return {key: `event:${type}`, instance, method: 'POST', path, body: {auth: token, release}, shown: {auth: describe(c), release}, secrets: [token]}
  }

  if (cmd === 'reconcile') {
    if (!STATUS_ID.test(instance) && !RECOVER_ID.test(instance) && !RESOLVE_ID.test(instance)) refuse('not a recovery Workflow instance ID')
    if (tokenGiven) refuse('reconcile takes no token')
    const key = opts.key ?? 'create'
    if (key !== 'create' && !EVENT_TYPES.map(t => `event:${t}`).includes(key)) refuse('--key must be create or event:<type>')
    return {key, instance, method: 'GET', path: `${base}/${instance}`, secrets: []}
  }
  refuse('usage: workflow-send.mjs create|event|reconcile ...')
}

// The journal: one entry per instance and request kind. States: pending (written just before sending), sent,
// rejected (Cloudflare refused it; nothing was applied), unknown (outcome not known; blocks everything for that
// instance until reconciled), absent (reconcile found no instance).
export function loadJournal(path) {
  let st
  try { st = lstatSync(path) } catch { return {} }
  if (!st.isFile() || (st.mode & 0o077) !== 0) refuse('the send journal must be a regular owner-only file (mode 600)')
  try { return JSON.parse(readFileSync(path, 'utf8')) } catch { refuse('the send journal is unreadable') }
}
export function saveJournal(path, journal) {
  const tmp = join(dirname(path), `.${basename(path)}.${process.pid}.tmp`)
  const fd = openSync(tmp, 'wx', 0o600)
  try { writeFileSync(fd, JSON.stringify(journal, null, 2) + '\n') } finally { closeSync(fd) }
  try { renameSync(tmp, path) } catch (e) { try { unlinkSync(tmp) } catch {} throw e }
}
const entryKey = (instance, key) => `${WORKFLOW}/${instance}/${key}`
function guardJournal(journal, p) {
  for (const [k, v] of Object.entries(journal)) {
    if (!k.startsWith(`${WORKFLOW}/${p.instance}/`)) continue
    if (v.state === 'unknown' || v.state === 'pending') refuse(`an earlier send to ${p.instance} has an unknown outcome: run reconcile first`)
  }
  const mine = journal[entryKey(p.instance, p.key)]
  if (mine?.state === 'sent') refuse(`this request was already accepted for ${p.instance}: it is never sent twice`)
}

// Classifies one answer. Only a well-formed envelope with success true is "sent"; a 4xx with a well-formed
// envelope is "rejected"; everything else is "unknown".
export function classify(status, text) {
  let body = null
  try { body = JSON.parse(text) } catch {}
  const envelope = body && typeof body === 'object' && typeof body.success === 'boolean'
  if (status >= 200 && status < 300 && envelope && body.success === true) return {outcome: 'sent', body}
  const codes = envelope && Array.isArray(body.errors) ? body.errors.map(e => Number(e?.code)).filter(Number.isFinite) : []
  if (codes.includes(10405)) return {outcome: 'unknown', codes, note: 'an instance with this ID already exists'}
  if (status >= 400 && status < 500 && envelope && body.success === false) return {outcome: 'rejected', codes}
  return {outcome: 'unknown', codes}
}

// One HTTP call, one attempt, a hard timeout. A thrown error or an abort is an unknown outcome.
async function call(fetchFn, credential, p, timeoutMs) {
  const init = {method: p.method, headers: {Authorization: `Bearer ${credential}`}, signal: AbortSignal.timeout(timeoutMs)}
  if (p.method !== 'GET') { init.headers['Content-Type'] = 'application/json'; init.body = JSON.stringify(p.body) }
  let res
  try { res = await fetchFn(API + p.path, init) } catch { return {status: 0, text: '', failed: true} }
  let text = ''
  try { text = await res.text() } catch { return {status: res.status, text: '', failed: true} }
  return {status: res.status, text}
}

// What reconcile prints: the instance's status and each step's name, kind and outcome. Never params or outputs.
export function summarize(result) {
  const steps = Array.isArray(result?.steps) ? result.steps.map(s => ({name: s?.name, type: s?.type, event_type: s?.event_type,
    finished: s?.finished ?? null, success: s?.success ?? null})) : []
  return {status: result?.status ?? null, error: result?.error?.name ?? null, steps}
}
function reconcileState(key, status, text) {
  if (status === 404) return {state: 'absent'}
  const c = classify(status, text)
  if (c.outcome !== 'sent') return {state: null}
  const s = summarize(c.body.result)
  if (key === 'create') return {state: 'sent', summary: s}
  const type = key.slice('event:'.length)
  const wait = s.steps.find(x => x.type === 'waitForEvent' && (x.event_type === type || x.name === type))
  return {state: wait?.finished === true ? 'sent' : null, summary: s}
}

// The Wrangler login, read through a pipe. Refuses the global API key form (it needs an email beside it).
export function wranglerCredential(cwd = ROOT) {
  const r = spawnSync('npx', ['wrangler', 'auth', 'token', '--json'], {cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'],
    env: {...process.env, WRANGLER_SEND_METRICS: 'false'}, timeout: 60_000})
  let out
  try { out = JSON.parse(r.stdout) } catch { refuse('could not read the Wrangler login (run `wrangler login` yourself first)') }
  if (!out || (out.type !== 'oauth' && out.type !== 'api_token') || typeof out.token !== 'string' || out.token.length < 20)
    refuse('the Wrangler login is not an OAuth or API token login')
  return out.token
}

export async function run(cmd, opts, deps) {
  const {approved, rehearsal, env, fetchFn, credential, readStdin = () => '', now = Date.now(), journalPath, print, timeoutMs = TIMEOUT_MS} = deps
  const p = plan({cmd, opts, approved, rehearsal, env, readStdin, now})
  if (!journalPath) refuse('the send journal path is required')
  const journal = loadJournal(journalPath)
  const shownPath = p.path.replace(approved.account_id, '<account>')

  if (cmd === 'reconcile') {
    const cred = credential()
    const red = redactor([cred])
    const r = await call(fetchFn, cred, p, timeoutMs)
    if (r.failed) { print(red(`reconcile: no answer for ${p.instance}; nothing changed`)); return 2 }
    const {state, summary} = reconcileState(p.key, r.status, r.text)
    const k = entryKey(p.instance, p.key)
    if (summary) print(red(`reconcile: ${p.instance} ${JSON.stringify(summary)}`))
    if (state === null) { print(`reconcile: the outcome of ${p.key} for ${p.instance} is still not known; send nothing more`); return 2 }
    if (state === 'absent' && p.key !== 'create') { print(`reconcile: ${p.instance} does not exist; its ${p.key} cannot have been delivered`) }
    journal[k] = {state, at: new Date(now).toISOString(), via: 'reconcile'}
    saveJournal(journalPath, journal)
    print(`reconcile: ${p.key} for ${p.instance} is ${state}`)
    return 0
  }

  guardJournal(journal, p)
  if (!opts.run) {
    print(`would send: ${p.method} ${shownPath}`)
    print(`body: ${JSON.stringify(p.shown)}`)
    print('nothing sent (add --run)')
    return 0
  }
  const cred = credential()
  const red = redactor([cred, ...p.secrets])
  const k = entryKey(p.instance, p.key)
  journal[k] = {state: 'pending', at: new Date(now).toISOString()}
  saveJournal(journalPath, journal)
  const r = await call(fetchFn, cred, p, timeoutMs)
  const c = r.failed ? {outcome: 'unknown', codes: []} : classify(r.status, r.text)
  journal[k] = {state: c.outcome, at: new Date(now).toISOString(), http: r.status, codes: c.codes}
  saveJournal(journalPath, journal)
  if (c.outcome === 'sent') { print(red(`sent: ${p.key} for ${p.instance} (HTTP ${r.status})`)); return 0 }
  if (c.outcome === 'rejected') { print(red(`rejected by Cloudflare: ${p.key} for ${p.instance} (HTTP ${r.status}, codes ${c.codes.join(',') || 'none'}); nothing applied`)); return 1 }
  print(red(`unknown outcome: ${p.key} for ${p.instance} (${r.failed ? 'no answer' : `HTTP ${r.status}`}${c.note ? ', ' + c.note : ''}); run reconcile before anything else`))
  return 2
}

function parseArgs(args) {
  const flags = ['run', 'token-stdin', 'release-none']
  const opts = {}
  for (let i = 0; i < args.length; i++) {
    const a = args[i]
    if (!a.startsWith('--')) refuse('unexpected argument (values follow their option; a token is never an argument)')
    const name = a.slice(2)
    if (flags.includes(name)) { opts[name] = true; continue }
    if (name in opts) refuse(`--${name} given twice`)
    if (i + 1 >= args.length) refuse(`--${name} needs a value`)
    opts[name] = args[++i]
  }
  return opts
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const [cmd, ...args] = process.argv.slice(2)
  const print = line => console.log(line)
  try {
    const opts = parseArgs(args)
    if (!process.env.TLK_APPROVED) refuse('TLK_APPROVED is not set')
    const approved = loadApproved(process.env.TLK_APPROVED)
    const rehearsal = process.env.TLK_REHEARSAL ? loadRehearsal(process.env.TLK_REHEARSAL, approved) : undefined
    const journalPath = process.env.TLK_REHEARSAL ? join(dirname(resolve(process.env.TLK_REHEARSAL)), 'workflow-send-journal.json') : undefined
    const readStdin = () => { if (process.stdin.isTTY) refuse('--token-stdin needs the token piped in'); return readFileSync(0, 'utf8') }
    process.exitCode = await run(cmd, opts, {approved, rehearsal, env: process.env, fetchFn: fetch, credential: () => wranglerCredential(), readStdin, journalPath, print})
  } catch (e) {
    // Refusals carry fixed messages written without secrets. Anything else prints its kind only, never its text.
    console.log(e instanceof Refused ? `send: refused: ${e.message}` : `send: failed (${e?.name ?? 'error'}); nothing more was sent`)
    process.exitCode = 1
  }
}
