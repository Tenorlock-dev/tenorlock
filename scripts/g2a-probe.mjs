// G2a probe (P8 G2a, not part of the G1 candidate). Runs the scripted identity and perimeter checks against the
// staging app, within a hard request budget, and fails closed. Nothing here is authorized to run live until G2a is
// approved; locally it runs against stand-ins on 127.0.0.1.
//
//   node scripts/g2a-probe.mjs init   --state <file>                                  creates the budget journal
//   node scripts/g2a-probe.mjs status --state <file>
//   node scripts/g2a-probe.mjs run    --mode live|local --origin <origin> --state <file> --env-file <file>
//                                     --out <file> --group <group> [--pair A|B] [--stage before|after|reenabled]
//                                     [--route <tool> --count <n>] [--after-review]
//
// Live mode: the origin must be exactly https://<staging_host> from the approved mapping (TLK_APPROVED). Local mode:
// the origin must be http on a loopback address, and the approved staging host is refused, so a local run can never
// reach staging. Every request, including the MCP SDK's own requests and any retry, goes through one guarded
// fetch, which:
//   - refuses any URL whose origin is not the run's origin;
//   - never follows a redirect (it records the redirect's kind, not its address);
//   - reserves the request in the journal, durably, before sending it;
//   - stops the run on a 429, any 5xx, no response, or any answer the check did not expect.
// The journal enforces 600 requests in total across all groups and restarts. One run at a time holds its lock;
// a corrupt, missing or locked journal stops the run. After a stop, no further group runs until the owner has
// reviewed it (--after-review records that).
//
// Output: a private JSON record (exclusive create, mode 600) and a short summary. Neither carries a header value,
// token, secret, client ID, bearer, canary or app ID: every value from the env file and every canary is redacted
// from everything written, and the record keeps route templates, status, layer, error code, body keys and client
// latency only. Client latency is the round trip measured here; the app's own elapsed time is not visible from
// the client (it is the log line's duration_ms), and no figure here is checkpoint latency.
import { readFileSync, openSync, writeSync, fsyncSync, closeSync, lstatSync, rmSync, writeFileSync } from 'node:fs'
import { resolve, isAbsolute } from 'node:path'
import { randomBytes, createHash } from 'node:crypto'
import { performance } from 'node:perf_hooks'

const ROOT = resolve(new URL('..', import.meta.url).pathname)
export const CAP = 600
// In total, every credential together: the app's first rate limit is per client address (`ip:` key, 60 a minute,
// src/app/app.ts), before the per-agent key, and every credential and the operators' browsers share the owner's
// address. 40 leaves room for an operator's dashboard step between two stages.
export const PER_MINUTE = 40
const TIMEOUT_MS = 20_000
const LOOPBACK = new Set(['127.0.0.1', 'localhost', '[::1]'])

export class Stop extends Error {}
const stop = message => { throw new Stop(message) }

// ---------- origins ----------

export function checkOrigin(origin, {mode, approved}) {
  let u
  try { u = new URL(origin) } catch { stop('--origin is not a URL') }
  if (u.username || u.password || u.search || u.hash || (u.pathname !== '/' && u.pathname !== '')) stop('--origin must be a bare origin')
  if (mode === 'live') {
    if (!approved) stop('live mode needs the approved mapping (TLK_APPROVED)')
    if (u.protocol !== 'https:' || u.port !== '' || u.host !== approved.staging_host || origin.replace(/\/$/, '') !== `https://${approved.staging_host}`)
      stop('live mode accepts only https://<the approved staging host>')
  } else if (mode === 'local') {
    if (u.protocol !== 'http:' || !LOOPBACK.has(u.hostname)) stop('local mode accepts only http on a loopback address')
    if (approved && u.hostname === approved.staging_host) stop('local mode never reaches the staging host')
  } else stop('--mode must be live or local')
  return u.origin
}

function guardUrl(input, origin) {
  let u
  try { u = new URL(typeof input === 'string' || input instanceof URL ? input : input.url) } catch { stop('a request had no valid URL') }
  if (u.origin !== origin || u.username || u.password) stop('a request was addressed outside the run\'s origin; nothing was sent')
  return u
}

// ---------- the budget journal ----------
// One JSON object per line. Every request is a `reserve` line written and flushed before it is sent; `done` and
// `lost` lines close it. The cap counts reservations, so a request whose outcome is unknown still counts.

export function initJournal(path) {
  privatePath(path, 'the state file')
  const fd = openSync(path, 'wx', 0o600)
  try { writeSync(fd, JSON.stringify({t: 'head', v: 1, cap: CAP, at: new Date().toISOString()}) + '\n'); fsyncSync(fd) } finally { closeSync(fd) }
}

function privatePath(path, what) {
  if (!path || !isAbsolute(path)) stop(`${what} needs an absolute path`)
  const a = resolve(path)
  if (a === ROOT || a.startsWith(ROOT + '/')) stop(`${what} may not live inside the repository`)
}

export function parseJournal(text) {
  const lines = text.split('\n')
  if (lines.at(-1) !== '') stop('corrupt state: the journal does not end with a complete line')
  const entries = lines.slice(0, -1).map((l, i) => { try { return JSON.parse(l) } catch { stop(`corrupt state: line ${i + 1} is not JSON`) } })
  if (entries[0]?.t !== 'head' || entries[0].v !== 1 || entries[0].cap !== CAP) stop('corrupt state: bad header')
  const open = new Set()
  let reserved = 0, done = 0, lost = 0
  for (const e of entries.slice(1)) {
    if (e.t === 'reserve') { if (e.n !== reserved + 1) stop('corrupt state: reservations out of sequence'); reserved++; open.add(e.n) }
    else if (e.t === 'done' || e.t === 'lost') { if (!open.delete(e.n)) stop('corrupt state: an outcome without its reservation'); e.t === 'done' ? done++ : lost++ }
    else if (!['group', 'end', 'resume'].includes(e.t)) stop('corrupt state: unknown entry')
  }
  if (reserved > CAP) stop('corrupt state: more reservations than the cap')
  // A reservation left open by a crash stays counted and is reported as lost.
  return {entries, reserved, done, lost: lost + open.size, unresolved: open.size}
}

export class Journal {
  constructor(path, {now = () => Date.now(), sleep = ms => new Promise(r => setTimeout(r, ms))} = {}) {
    privatePath(path, 'the state file')
    let st
    try { st = lstatSync(path) } catch { stop('the state file is missing: create it with init (a missing journal is never read as zero)') }
    if (!st.isFile() || (st.mode & 0o077) !== 0) stop('the state file must be a regular owner-only file (mode 600)')
    this.path = path; this.lock = path + '.lock'; this.now = now; this.sleep = sleep
    try { closeSync(openSync(this.lock, 'wx', 0o600)) } catch { stop('another probe run holds the journal lock (if none is running, a crashed run left it: check, then remove the .lock file by hand)') }
    try {
      this.state = parseJournal(readFileSync(path, 'utf8'))
      this.fd = openSync(path, 'a')
    } catch (e) { rmSync(this.lock, {force: true}); throw e }
  }
  append(entry) { writeSync(this.fd, JSON.stringify(entry) + '\n'); fsyncSync(this.fd); this.state.entries.push(entry) }
  close() { if (this.fd !== undefined) closeSync(this.fd); this.fd = undefined; rmSync(this.lock, {force: true}) }
  get remaining() { return CAP - this.state.reserved }
  async reserve(group, cred) {
    if (this.state.reserved >= CAP) stop(`the request cap (${CAP}) is reached; nothing was sent`)
    // At most PER_MINUTE requests in any 60 seconds, all credentials and earlier runs together: wait, never exceed.
    for (;;) {
      const t = this.now()
      const recent = this.state.entries.filter(e => e.t === 'reserve' && t - Date.parse(e.at) < 60_000)
      if (recent.length < PER_MINUTE) break
      await this.sleep(60_000 - (t - Date.parse(recent[0].at)) + 50)
    }
    const n = this.state.reserved + 1
    this.append({t: 'reserve', n, group, cred, at: new Date(this.now()).toISOString()})
    this.state.reserved = n
    return n
  }
  settle(n, outcome) { this.append({t: outcome.status === undefined ? 'lost' : 'done', n, ...outcome}); outcome.status === undefined ? this.state.lost++ : this.state.done++ }
}

// ---------- responses ----------

const APP_HEADERS = {'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer', 'cache-control': 'no-store'}
export const TEAM = /^[a-z0-9][a-z0-9-]{0,62}$/

// The layer that answered, from positive evidence only:
//   app      the app's three fixed headers, and a JSON body, an event stream (MCP) or an empty 202 (an MCP
//            notification);
//   edge     Access, shown either by a redirect to exactly https://<team>.cloudflareaccess.com/cdn-cgi/access/login/
//            <this host> (an optional redirect_url must be a path on this host), or by a 401 or 403 HTML page whose
//            cf-access-domain names this host and which carries cf-access-aud (a refused service token, strict mode);
//   unknown  anything else: an unrelated 404 or 200, a redirect to another host, team or path, a body the app
//            would not send. An unknown answer is inconclusive, and the transport stops on it.
// A redirect is recorded by kind only, never its URL.
export function classify(res, text, origin, access) {
  if (!access || !TEAM.test(access.team ?? '')) stop('classification needs the Access team name (TLK_ACCESS_TEAM)')
  const host = new URL(origin).hostname
  const ct = (res.headers.get('content-type') ?? '').toLowerCase()
  const mediaType = ct.split(';')[0].trim()
  const appHeaders = Object.entries(APP_HEADERS).every(([k, v]) => res.headers.get(k) === v)
  if (appHeaders) {
    if (mediaType === 'application/json') {
      let body
      try { body = JSON.parse(text) } catch {}
      if (body && typeof body === 'object') {
        const error = typeof body.error === 'string' && /^[a-z_]{1,40}$/.test(body.error) ? body.error : undefined
        return {layer: 'app', error, body, contentType: mediaType, keys: Array.isArray(body) ? ['<array>'] : Object.keys(body).sort()}
      }
      return {layer: 'unknown', why: 'app headers with a body that is not a JSON object'}
    }
    if (mediaType === 'text/event-stream') return {layer: 'app', stream: true, contentType: mediaType, keys: ['<event-stream>']}
    if (res.status === 202 && text === '') return {layer: 'app', contentType: mediaType || 'none', keys: ['<empty>']}
    return {layer: 'unknown', why: `app headers with an unexpected ${mediaType || 'missing'} content type`}
  }
  if (res.status >= 300 && res.status < 400) {
    let l
    const location = res.headers.get('location')
    try { if (!location) throw new Error(); l = new URL(location, origin) } catch { return {layer: 'unknown', redirect: 'unparsable', why: 'a redirect with no usable location'} }
    if (l.hostname !== `${access.team}.cloudflareaccess.com` && l.hostname.endsWith('.cloudflareaccess.com')) return {layer: 'unknown', redirect: 'other-team', why: 'a redirect to another Access team'}
    if (l.hostname !== `${access.team}.cloudflareaccess.com`) return {layer: 'unknown', redirect: l.origin === origin ? 'same-origin' : 'other', why: 'a redirect that is not the Access login'}
    if (l.protocol !== 'https:' || l.port !== '' || l.username || l.password || l.pathname !== `/cdn-cgi/access/login/${host}`)
      return {layer: 'unknown', redirect: 'access-other', why: 'a redirect to the team domain, but not to this host\'s login'}
    const back = l.searchParams.get('redirect_url')
    if (back !== null) {
      let b
      try { b = new URL(back, origin) } catch {}
      if (!b || b.origin !== origin) return {layer: 'unknown', redirect: 'access-other', why: 'an Access login whose return address is another host'}
    }
    return {layer: 'edge', redirect: 'access-login', evidence: 'login-redirect'}
  }
  if ((res.status === 401 || res.status === 403) && mediaType === 'text/html') {
    const domain = (res.headers.get('cf-access-domain') ?? '').split('/')[0].toLowerCase()
    if (domain === host.toLowerCase() && (res.headers.get('cf-access-aud') ?? '') !== '') return {layer: 'edge', evidence: 'access-denial'}
  }
  return {layer: 'unknown', why: `no evidence of the app or of Access (${res.status}, ${mediaType || 'no content type'})`}
}

// What a successful agent REST answer must look like, per route (docs/CONTRACT.md, P7 agent interface).
const assessment = (b, walletId) => typeof b.as_of === 'string' && b.wallet_id === walletId && typeof b.asset_id === 'string' &&
  'available' in b && 'reliability' in b && b.execution_authorized === false
export const SHAPES = {
  '/api/v1/agent/balances': b => typeof b.as_of === 'string' && Array.isArray(b.wallets),
  '/api/v1/agent/available': (b, q) => assessment(b, q.get('wallet_id')),
  '/api/v1/agent/check': (b, q) => assessment(b, q.get('wallet_id')) && typeof b.replay_receipt === 'string',
  '/api/v1/agent/coverage': b => typeof b.as_of === 'string' && b.coverage === 'operator_declared' && b.complete === false && b.sources !== null && typeof b.sources === 'object',
}
// An MCP initialize answer: JSON-RPC 2.0 with a result naming a protocol version, or an event stream.
export const mcpInitialized = (entry, body) => entry.stream === true || (body?.jsonrpc === '2.0' && body.id === 1 && typeof body.result?.protocolVersion === 'string')

// Chain off: no answer may carry an observation that succeeded after the run began.
export function liveObservation(body, since) {
  let found = false
  const walk = v => {
    if (found || v === null || typeof v !== 'object') return
    if (v.status === 'ok' && typeof v.observed_at === 'string' && Date.parse(v.observed_at) >= since) { found = true; return }
    for (const x of Object.values(v)) walk(x)
  }
  walk(body)
  return found
}

// ---------- redaction ----------

export function redactor(values) {
  const secrets = [...new Set(values.filter(v => typeof v === 'string' && v.length >= 6))].sort((a, b) => b.length - a.length)
  const redact = s => { let out = String(s); for (const v of secrets) out = out.split(v).join('<redacted>'); return out }
  redact.add = v => { if (typeof v === 'string' && v.length >= 6) { secrets.push(v); secrets.sort((a, b) => b.length - a.length) } }
  return redact
}

// ---------- the guarded transport ----------

export function transport({origin, journal, fetchImpl = fetch, record, group, access}) {
  // Every request goes through here, the MCP SDK's included (it is given this as its fetch).
  return async function guarded(input, init = {}, meta = {}) {
    const url = guardUrl(input, origin)
    const cred = meta.cred ?? 'sdk'
    const n = await journal.reserve(group, cred)
    const started = performance.now()
    let res
    try {
      res = await fetchImpl(url.href, {...init, redirect: 'manual', signal: AbortSignal.timeout(TIMEOUT_MS)})
    } catch {
      journal.settle(n, {})
      stop(`no response to ${meta.label ?? 'a request'} (outcome unknown, counted)`)
    }
    const client_ms = Math.round(performance.now() - started)
    const streaming = (res.headers.get('content-type') ?? '').startsWith('text/event-stream')
    const text = streaming ? '' : await res.text()
    if (streaming && meta.transport !== 'mcp-sdk') await res.body?.cancel()
    let c
    try { c = classify(res, text, origin, access) } catch (e) { journal.settle(n, {}); throw e }
    const entry = {label: meta.label ?? 'sdk', cred, transport: meta.transport ?? 'mcp-sdk', method: (init.method ?? 'GET').toUpperCase(),
      route: meta.route ?? url.pathname, status: res.status, layer: c.layer, evidence: c.evidence, error: c.error, redirect: c.redirect, content_type: c.contentType, stream: c.stream, keys: c.keys, client_ms}
    journal.settle(n, {status: res.status, layer: c.layer, client_ms})
    record(entry)
    if (res.status === 429) stop(`429 at ${entry.label}: rate limited`)
    if (res.status >= 500) stop(`${res.status} at ${entry.label}`)
    if (c.layer === 'unknown') stop(`inconclusive answer at ${entry.label}: ${c.why}`)
    // Give the SDK an unread copy; checks get the parsed body.
    return {response: streaming ? res : new Response(text, {status: res.status, statusText: res.statusText, headers: res.headers}), entry, body: c.body}
  }
}

// ---------- credentials ----------

const CLIENT_ID = /^[0-9a-f]{32}\.access$/
const BEARER = /^tlk_agt_[0-9a-f]{32}_[A-Za-z0-9_-]{43}$/
const WALLET = /^wal_[0-9a-f]{32}$/

export function credentials(env, mode) {
  const need = k => env[k] ?? stop(`${k} is not in the env file`)
  // Every value present is checked up front, before anything is sent; a value a group needs but the file lacks
  // stops that group before its first request.
  for (const [k, v] of Object.entries(env)) {
    if (/^TLK_SVC_[A-Z]_ID$/.test(k) && mode === 'live' && !CLIENT_ID.test(v)) stop(`${k} is not a service token client ID`)
    if (/^TLK_BEARER_[A-Z]$/.test(k) && !BEARER.test(v)) stop(`${k} is not an agent bearer`)
    if (/^TLK_WALLET_[A-Z]$/.test(k) && !WALLET.test(v)) stop(`${k} is not a wallet ID`)
    if (/^TLK_SVC_[A-Z]_SECRET$/.test(k) && v.length < 16) stop(`${k} is too short to be a service token secret`)
  }
  const svc = x => {
    const id = need(`TLK_SVC_${x}_ID`), secret = need(`TLK_SVC_${x}_SECRET`)
    if (mode === 'live' && !CLIENT_ID.test(id)) stop(`TLK_SVC_${x}_ID is not a service token client ID`)
    return {'cf-access-client-id': id, 'cf-access-client-secret': secret}
  }
  const bearer = name => { const b = need(`TLK_BEARER_${name}`); if (!BEARER.test(b)) stop(`TLK_BEARER_${name} is not an agent bearer`); return {authorization: `Bearer ${b}`} }
  const wallet = name => { const w = need(`TLK_WALLET_${name}`); if (!WALLET.test(w)) stop(`TLK_WALLET_${name} is not a wallet ID`); return w }
  return {svc, bearer, wallet}
}

// A syntactically valid bearer that names no agent: for the smoke test only.
export const unknownBearer = () => `tlk_agt_${randomBytes(16).toString('hex')}_${randomBytes(32).toString('base64url')}`
const fp = (...v) => createHash('sha256').update(v.join('\n')).digest('hex').slice(0, 16)

// ---------- groups ----------

const BALANCES = '/api/v1/agent/balances'
const ACCEPT = 'application/json, text/event-stream'
const initialize = () => JSON.stringify({jsonrpc: '2.0', id: 1, method: 'initialize', params: {protocolVersion: '2025-06-18', capabilities: {}, clientInfo: {name: 'tenorlock-g2a-probe', version: '0'}}})

// Each check names what must come back. A mismatch stops the run.
// Every expectation names its layer; a 200 from the app must also have the route's shape (`shape`).
function expectMatch(entry, expect, body) {
  if (!expect.layer) stop('internal: an expectation without a layer')
  const statusOk = Array.isArray(expect.status) ? expect.status.includes(entry.status) : expect.status === undefined || entry.status === expect.status
  let ok = statusOk && entry.layer === expect.layer && (!expect.error || entry.error === expect.error)
  if (ok && entry.layer === 'app' && entry.status === 200 && expect.shape) ok = !!expect.shape(entry, body)
  entry.expected = {status: expect.status, layer: expect.layer, error: expect.error, shape: expect.shape ? expect.shapeName ?? 'checked' : undefined}
  entry.ok = ok
  if (!ok) stop(`unexpected answer at "${entry.label}": expected ${JSON.stringify(entry.expected)}, got ${entry.status} ${entry.layer}${entry.error ? ' ' + entry.error : ''}${statusOk && entry.layer === expect.layer ? ' (wrong body shape)' : ''}`)
}

export async function runGroup(ctx) {
  const {group, opts, send, sdk, cred, since} = ctx
  const rest = async (label, credLabel, headers, path, expect, extra = {}) => {
    const {entry, body} = await send(ctx.origin + path, {method: 'GET', headers}, {label, cred: credLabel, transport: 'rest', route: extra.route ?? path.split('?')[0]})
    const u = new URL(ctx.origin + path)
    const shape = SHAPES[u.pathname]
    expectMatch(entry, expect.status === 200 || (Array.isArray(expect.status) && expect.status.includes(200))
      ? {...expect, shape: (e, b) => e.content_type === 'application/json' && !!b && !!shape && shape(b, u.searchParams), shapeName: u.pathname} : expect, body)
    if (body && liveObservation(body, since)) stop(`"${label}" carried a live chain observation: chain reads must be off`)
    return body
  }
  const mcpRaw = async (label, credLabel, headers, expect, extraHeaders = {}) => {
    const {entry, body} = await send(ctx.origin + '/mcp', {method: 'POST', headers: {...headers, 'content-type': 'application/json', accept: ACCEPT, ...extraHeaders}, body: initialize()},
      {label, cred: credLabel, transport: 'mcp-raw', route: '/mcp'})
    expectMatch(entry, expect.status === 200 ? {...expect, shape: mcpInitialized, shapeName: 'MCP initialize result'} : expect, body)
  }
  // The model-free MCP SDK client: initialize, tools/list, tools/call get_balances, close.
  const mcpSdk = async (label, credLabel, headers) => {
    const tools = await sdk(headers, credLabel)
    ctx.record({label, cred: credLabel, transport: 'mcp-sdk', outcome: tools.ok ? 'ok' : 'failed', tools: tools.names, ok: tools.ok})
    if (!tools.ok) stop(`"${label}": the MCP SDK flow did not complete (${tools.reason})`)
  }
  const pair = x => ({...cred.svc(x), ...cred.bearer(x)})
  const denied = {status: 401, layer: 'app', error: 'unauthenticated'}
  const ok = {status: 200, layer: 'app'}
  const edge = {layer: 'edge'}

  switch (group) {
    case 'smoke': {
      await rest('token A + unknown bearer (smoke test only)', 'A+unknown', {...cred.svc('A'), authorization: `Bearer ${ctx.unknown}`}, BALANCES, denied)
      break
    }
    case 'unbound': case 'bound': {
      const x = opts.pair
      const expect = group === 'unbound' ? denied : ok
      await rest(`token ${x} + bearer ${x}, REST, ${group}`, `${x}+${x}`, pair(x), BALANCES, expect)
      if (group === 'unbound') await mcpRaw(`token ${x} + bearer ${x}, MCP, unbound`, `${x}+${x}`, pair(x), denied)
      else await mcpSdk(`token ${x} + bearer ${x}, MCP SDK, bound`, `${x}+${x}`, pair(x))
      break
    }
    case 'crossed': {
      for (const [t, b] of [['A', 'B'], ['B', 'A']]) {
        const h = {...cred.svc(t), ...cred.bearer(b)}
        await rest(`token ${t} + bearer ${b}, REST`, `${t}+${b}`, h, BALANCES, denied)
        await mcpRaw(`token ${t} + bearer ${b}, MCP`, `${t}+${b}`, h, denied)
      }
      for (const x of ['A', 'B']) {
        await rest(`control: token ${x} + bearer ${x}, REST`, `${x}+${x}`, pair(x), BALANCES, ok)
        await mcpSdk(`control: token ${x} + bearer ${x}, MCP SDK`, `${x}+${x}`, pair(x))
      }
      break
    }
    case 'perimeter': {
      for (const path of ['/', '/api/v1/me', BALANCES]) await rest(`no credentials, GET ${path}`, 'none', {}, path, edge)
      await mcpRaw('no credentials, POST /mcp', 'none', {}, edge)
      const forged = ['e30', Buffer.from(JSON.stringify({sub: 'forged'})).toString('base64url'), 'sig'].join('.')
      await rest('forged Cf-Access-Jwt-Assertion only', 'forged', {'cf-access-jwt-assertion': forged}, BALANCES, edge)
      await rest('bearer A without a service token', 'none+A', cred.bearer('A'), BALANCES, edge)
      await rest('token A without a bearer', 'A+none', cred.svc('A'), BALANCES, denied)
      await mcpRaw('token A + bearer A, MCP with a foreign Origin', 'A+A', pair('A'), {status: 403, layer: 'app', error: 'csrf_rejected'}, {origin: 'https://evil.example'})
      break
    }
    case 'mcp': {
      await mcpSdk('MCP SDK flow, token A + bearer A', 'A+A', pair('A'))
      await mcpRaw('initialize, Accept both', 'A+A', pair('A'), ok)
      await mcpRaw('initialize, Accept application/json only', 'A+A', pair('A'), {status: 406, layer: 'app'}, {accept: 'application/json'})
      await mcpRaw('initialize, Origin null', 'A+A', pair('A'), {status: 403, layer: 'app', error: 'csrf_rejected'}, {origin: 'null'})
      for (const method of ['GET', 'DELETE']) {
        const {entry} = await send(ctx.origin + '/mcp', {method, headers: {...pair('A'), accept: 'text/event-stream'}}, {label: `${method} /mcp`, cred: 'A+A', transport: 'mcp-raw', route: '/mcp'})
        expectMatch(entry, {status: 405, layer: 'app', error: 'method_not_allowed'})
      }
      break
    }
    case 'revoke-agent': case 'remove-grant': case 'disable-token': {
      // Separate agents for agent revocation (R) and grant removal (G); the control (A) keeps working throughout.
      const stage = opts.stage
      const subject = group === 'revoke-agent' ? {...cred.svc('A'), ...cred.bearer('R')} : group === 'remove-grant' ? {...cred.svc('A'), ...cred.bearer('G')} : pair('B')
      const label = group === 'revoke-agent' ? 'A+R' : group === 'remove-grant' ? 'A+G' : 'B+B'
      const path = group === 'remove-grant' ? `/api/v1/agent/available?wallet_id=${cred.wallet('G')}&asset_id=USDG` : BALANCES
      const route = group === 'remove-grant' ? '/api/v1/agent/available' : BALANCES
      const after = group === 'revoke-agent' ? denied : group === 'remove-grant' ? {status: 403, layer: 'app', error: 'forbidden_scope'} : edge
      const expect = stage === 'after' ? after : ok
      await rest(`${group} ${stage}: subject, REST`, label, subject, path, expect, {route})
      if (group === 'remove-grant') {
        if (stage === 'after') await rest(`${group} after: subject, a call needing no wallet still works`, label, subject, BALANCES, ok)
      } else if (stage === 'after') await mcpRaw(`${group} after: subject, MCP (the next request)`, label, subject, after)
      await rest(`${group} ${stage}: control token A + bearer A`, 'A+A', pair('A'), BALANCES, ok)
      break
    }
    case 'cpu': {
      const routes = {get_balances: BALANCES, get_available_funds: `/api/v1/agent/available?wallet_id=${cred.wallet('A')}&asset_id=USDG`,
        get_data_coverage: `/api/v1/agent/coverage?wallet_id=${cred.wallet('A')}`}
      const path = routes[opts.route] ?? stop(`--route must be one of ${Object.keys(routes).join(', ')}`)
      const count = Number(opts.count)
      if (!Number.isInteger(count) || count < 1 || count > 10) stop('--count must be 1 to 10')
      for (let i = 0; i < count; i++) await rest(`cpu ${opts.route} ${i + 1}/${count}`, 'A+A', pair('A'), path, ok, {route: path.split('?')[0]})
      break
    }
    case 'canary': {
      const c = ctx.canaries
      await rest('canary in a header and in proposal', 'A+A', {...pair('A'), 'x-canary': c.header},
        `/api/v1/agent/check?wallet_id=${cred.wallet('A')}&asset_id=USDG&proposal=${c.proposal}`, {status: [200, 400], layer: 'app'}, {route: '/api/v1/agent/check'})
      await rest('canary as a path segment', 'A+A', pair('A'), `/api/v1/agent/${c.path}`, {status: 404, layer: 'app', error: 'not_found'}, {route: '/api/v1/agent/<canary>'})
      await mcpRaw('canary in a header on /mcp', 'A+A', pair('A'), ok, {'x-canary': c.header})
      break
    }
    default: stop('unknown --group')
  }
}

// Order rules, read from the journal: denial before success for each pair, both pairs bound before the crossed
// checks, and each "after" (and "reenabled") stage directly after its own preceding stage, with nothing between.
export function checkOrder(entries, group, opts) {
  const passed = entries.filter(e => e.t === 'end' && e.result === 'pass')
  const has = (g, o = {}) => passed.some(e => e.group === g && Object.entries(o).every(([k, v]) => e[k] === v))
  const lastEnd = [...entries].reverse().find(e => e.t === 'end' || e.t === 'resume')
  if (lastEnd?.t === 'end' && lastEnd.result === 'stop' && !opts.afterReview) stop('the last run stopped: G2a pauses for the owner\'s review (then pass --after-review)')
  if (['unbound', 'bound'].includes(group) && !['A', 'B'].includes(opts.pair)) stop('--pair must be A or B')
  if (group === 'bound' && !has('unbound', {pair: opts.pair})) stop(`bound ${opts.pair} needs a passed unbound ${opts.pair} first (denial, then success)`)
  if (group === 'bound' && has('unbound', {pair: opts.pair})) {
    const before = passed.find(e => e.group === 'unbound' && e.pair === opts.pair)
    if (before.fp !== opts.fp) stop(`bound ${opts.pair} must use the same token and bearer as unbound ${opts.pair}`)
  }
  if (group === 'crossed' && !(has('bound', {pair: 'A'}) && has('bound', {pair: 'B'}))) stop('crossed needs both pairs bound and passed first')
  if (['revoke-agent', 'remove-grant', 'disable-token'].includes(group)) {
    const stages = group === 'disable-token' ? ['before', 'after', 'reenabled'] : ['before', 'after']
    if (!stages.includes(opts.stage)) stop(`--stage must be ${stages.join(', ')}`)
    const prior = stages[stages.indexOf(opts.stage) - 1]
    if (prior) {
      const last = [...entries].reverse().find(e => e.t === 'end')
      if (!(last && last.group === group && last.stage === prior && last.result === 'pass')) stop(`${group} ${opts.stage} must directly follow a passed ${group} ${prior} (success established immediately before the change)`)
    }
  }
}

// The MCP SDK flow, with every request through the guarded fetch.
export async function sdkFlow(origin, guarded, headers, cred) {
  const {Client, StreamableHTTPClientTransport} = await import('@modelcontextprotocol/client')
  const client = new Client({name: 'tenorlock-g2a-probe', version: '0'})
  const fetchViaGuard = async (input, init) => (await guarded(input, init, {cred, transport: 'mcp-sdk', label: 'MCP SDK request', route: '/mcp'})).response
  try {
    await client.connect(new StreamableHTTPClientTransport(new URL(origin + '/mcp'), {requestInit: {headers}, fetch: fetchViaGuard,
      reconnectionOptions: {maxRetries: 0, initialReconnectionDelay: 1000, maxReconnectionDelay: 1000, reconnectionDelayGrowFactor: 1}}))
    const names = (await client.listTools()).tools.map(t => t.name).sort()
    const called = await client.callTool({name: 'get_balances', arguments: {}})
    return {ok: names.includes('get_balances') && !called.isError, names, reason: called.isError ? 'get_balances returned a tool error' : 'get_balances missing'}
  } catch (e) {
    if (e instanceof Stop) throw e
    return {ok: false, names: [], reason: 'the SDK raised an error'}
  } finally {
    try { await client.close() } catch {}
  }
}

export async function run({mode, origin, statePath, env, outPath, group, opts = {}, approved, fetchImpl = fetch, now, sleep, write = s => process.stdout.write(s)}) {
  const o = checkOrigin(origin, {mode, approved})
  const cred = credentials(env, mode)
  const team = env.TLK_ACCESS_TEAM
  if (!TEAM.test(team ?? '')) stop('TLK_ACCESS_TEAM (the Access team name, the part before .cloudflareaccess.com) is missing or malformed in the env file')
  const access = {team}
  const canaries = {header: randomBytes(12).toString('hex'), proposal: String(BigInt('0x' + randomBytes(8).toString('hex')) + 1000000000000n), path: 'c' + randomBytes(10).toString('hex')}
  const unknown = unknownBearer()
  const redact = redactor([...Object.values(env), ...Object.values(canaries), unknown])
  redact.add(`${team}.cloudflareaccess.com`)
  privatePath(outPath, '--out')
  const fingerprint = opts.pair ? fp(env[`TLK_SVC_${opts.pair}_ID`], env[`TLK_BEARER_${opts.pair}`]) : undefined
  const journal = new Journal(statePath, {now, sleep})
  // Preconditions refuse before anything is sent or recorded.
  try { checkOrder(journal.state.entries, group, {...opts, fp: fingerprint}) } catch (e) { journal.close(); throw e }
  const records = []
  let result = 'pass', reason
  const before = {reserved: journal.state.reserved, done: journal.state.done, lost: journal.state.lost}
  try {
    if (opts.afterReview) journal.append({t: 'resume', at: new Date().toISOString()})
    journal.append({t: 'group', group, pair: opts.pair, stage: opts.stage, at: new Date().toISOString()})
    const guarded = transport({origin: o, journal, fetchImpl, record: e => records.push(e), group, access})
    const send = (url, init, meta) => guarded(url, init, meta)
    await runGroup({group, opts, origin: o, cred, since: Date.now(), canaries, unknown, record: e => records.push(e), send,
      sdk: (headers, c) => sdkFlow(o, guarded, headers, c)})
  } catch (e) {
    result = 'stop'
    reason = e instanceof Stop ? e.message : 'unexpected error in the probe'
  }
  journal.append({t: 'end', group, pair: opts.pair, stage: opts.stage, fp: fingerprint, result, reason: reason && redact(reason), at: new Date().toISOString()})
  const counts = {attempted: journal.state.reserved - before.reserved, completed: journal.state.done - before.done, no_response: journal.state.lost - before.lost,
    total_attempted: journal.state.reserved, remaining: CAP - journal.state.reserved}
  journal.close()
  const report = {group, pair: opts.pair, stage: opts.stage, mode, result, reason, counts, requests: records,
    notes: ['client_ms is the round trip measured by this probe, not the app\'s elapsed time and not checkpoint latency',
      'attempted counts reservations (each sent or about to be sent); completed counts answered requests; analytics counts come separately from the owner\'s GraphQL reads']}
  const text = redact(JSON.stringify(report, null, 2))
  const fd = openSync(outPath, 'wx', 0o600)
  try { writeSync(fd, text + '\n') } finally { closeSync(fd) }
  if (group === 'canary' && result === 'pass') writeFileSync(outPath + '.canaries.json', JSON.stringify(canaries) + '\n', {mode: 0o600, flag: 'wx'})
  write(redact(`probe ${group}${opts.pair ? ' ' + opts.pair : ''}${opts.stage ? ' ' + opts.stage : ''} (${mode}): ${result}${reason ? ': ' + reason : ''}\n` +
    `  attempted ${counts.attempted}, completed ${counts.completed}, no response ${counts.no_response}; journal total ${counts.total_attempted} of ${CAP}, ${counts.remaining} left\n`))
  return JSON.parse(text)   // what was written, redacted
}

export function readEnvFile(path) {
  privatePath(path, 'the env file')
  let st
  try { st = lstatSync(path) } catch { stop('the env file is missing') }
  if (!st.isFile() || (st.mode & 0o077) !== 0) stop('the env file must be a regular owner-only file (mode 600)')
  const out = {}
  for (const line of readFileSync(path, 'utf8').split('\n')) { const m = /^([A-Z][A-Z0-9_]*)=(.*)$/.exec(line.trim()); if (m) out[m[1]] = m[2] }
  return out
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const [cmd, ...args] = process.argv.slice(2)
  const opt = k => args.includes('--' + k) ? args[args.indexOf('--' + k) + 1] : undefined
  try {
    if (cmd === 'init') { initJournal(opt('state')); console.log('probe: journal created (mode 600)') }
    else if (cmd === 'status') {
      privatePath(opt('state'), 'the state file')
      const s = parseJournal(readFileSync(opt('state'), 'utf8'))
      console.log(`probe journal: attempted ${s.reserved}, completed ${s.done}, no response ${s.lost} (${s.unresolved} left open by a crash), ${CAP - s.reserved} of ${CAP} left`)
      for (const e of s.entries.filter(e => e.t === 'end')) console.log(`  ${e.at} ${e.group}${e.pair ? ' ' + e.pair : ''}${e.stage ? ' ' + e.stage : ''}: ${e.result}`)
    } else if (cmd === 'run') {
      const mode = opt('mode')
      let approved
      if (process.env.TLK_APPROVED) approved = (await import('./staging-approved.mjs')).loadApproved(process.env.TLK_APPROVED)
      const report = await run({mode, origin: opt('origin'), statePath: opt('state'), env: readEnvFile(opt('env-file')), outPath: opt('out'), group: opt('group'),
        opts: {pair: opt('pair'), stage: opt('stage'), route: opt('route'), count: opt('count'), afterReview: args.includes('--after-review')}, approved})
      process.exit(report.result === 'pass' ? 0 : 1)
    } else stop('usage: g2a-probe.mjs init|status|run ...')
  } catch (e) {
    console.error(`probe: refused: ${e instanceof Stop ? e.message : 'unexpected error'}`)
    process.exit(1)
  }
}
