// G2a local stack (P8 G2a, not part of the G1 candidate): both Workers in workerd, chain reads off, behind an Access
// stand-in that behaves like the G2a Access application. Everything is synthetic and stays on 127.0.0.1. Nothing
// here talks to Cloudflare, the chain or any other host.
//
//   node scripts/g2a-local.mjs [state folder]          prints the origin, then waits (Ctrl-C stops it)
//
// What runs:
//   - tenorlock-app and tenorlock-checkpoint in one `wrangler dev --local` session, with their own local D1 state;
//     no CHAIN_RPC_URL, as in N on staging;
//   - a synthetic JWKS standing in for the Access team keys;
//   - the Access stand-in (edgeDecision below), modelling one Allow policy for two operators and one Service Auth
//     policy for two service tokens, A and B, each of which can be disabled.
// The Worker itself has no bypass: it checks every JWT against the synthetic keys, exactly as against Access.
//
// What the stand-in models, and what it cannot prove: it signs the claims the Access documentation describes
// (a person: sub and email; a service token: common_name = the client ID and an empty sub; type "app"). Real
// Access behaviour (status codes for refused tokens, claim stability, key rotation) is only shown by G2a itself.
import { spawn, execFileSync } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { randomBytes } from 'node:crypto'
import http from 'node:http'

const ROOT = new URL('..', import.meta.url).pathname
export const ISSUER = 'https://synthetic-team.cloudflareaccess.example'
export const AUD = 'aud-synthetic-g2a'
// The Access team. A refused browser request is sent to the team's login for this host, as real Access does:
// https://<team>.cloudflareaccess.com/cdn-cgi/access/login/<host>. The probe accepts nothing else as a redirect.
export const TEAM = 'synthetic-team'
export const LOGIN_HOST = `${TEAM}.cloudflareaccess.com`
export const OPERATORS = {A: {sub: 'sub-opa-0001', email: 'opa@synthetic.example'}, B: {sub: 'sub-opb-0001', email: 'opb@synthetic.example'}}
const SESSION_COOKIE = 'CF_Authorization'

// Two synthetic service tokens in the real client ID shape (32 hex + ".access"), so g2a-bind accepts them.
export function makeTokens() {
  const t = () => ({id: `${randomBytes(16).toString('hex')}.access`, secret: randomBytes(32).toString('base64url'), enabled: true})
  return {A: t(), B: t()}
}

// The edge decision, as a pure function of the request and the stand-in's state:
//   - service-token headers present: forwarded as that service identity only if they match an enabled token of the
//     Service Auth policy; otherwise refused at the edge with 401 (no redirect);
//   - otherwise a valid session cookie: forwarded as that operator;
//   - otherwise: 302 to the team's login page.
// A client's own Cf-Access-Jwt-Assertion is never forwarded; the edge sets its own.
export function edgeDecision({url, headers}, {tokens, sessions}) {
  const host = String(headers.host ?? '127.0.0.1').split(':')[0]
  const id = headers['cf-access-client-id'], secret = headers['cf-access-client-secret']
  if (id !== undefined || secret !== undefined) {
    const match = Object.values(tokens).find(t => t.id === id && t.secret === secret)
    return match && match.enabled ? {action: 'forward', claims: {sub: '', common_name: match.id, type: 'app'}} : {action: 'deny', status: 401, headers: denyHeaders(host)}
  }
  const cookie = String(headers.cookie ?? '').split(';').map(s => s.trim()).find(s => s.startsWith(SESSION_COOKIE + '='))
  const op = cookie && sessions.get(cookie.slice(SESSION_COOKIE.length + 1))
  if (op) return {action: 'forward', claims: {sub: op.sub, email: op.email, type: 'app'}}
  return {action: 'redirect', location: `https://${LOGIN_HOST}/cdn-cgi/access/login/${host}?kid=${AUD}&redirect_url=${encodeURIComponent(url)}`}
}

// A refused service token (strict mode): an HTML page naming the application's host and audience, as G1 saw.
export const denyHeaders = host => ({'content-type': 'text/html', 'cf-access-domain': host, 'cf-access-aud': AUD})

export async function startStack({persist, portBase = 8820, quiet = true} = {}) {
  const PORTS = {edge: portBase, app: portBase + 2, jwks: portBase + 3}
  const origin = `http://127.0.0.1:${PORTS.edge}`
  const env = {...process.env, WRANGLER_SEND_METRICS: 'false'}
  const keys = await crypto.subtle.generateKey({name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256'}, true, ['sign', 'verify'])
  const jwk = {...await crypto.subtle.exportKey('jwk', keys.publicKey), kid: 'kid-g2a-local', alg: 'RS256', use: 'sig'}
  const b64 = o => Buffer.from(JSON.stringify(o)).toString('base64url')
  const jwt = async claims => {
    const now = Math.floor(Date.now() / 1000)
    const head = b64({alg: 'RS256', kid: 'kid-g2a-local', typ: 'JWT'}) + '.' + b64({iss: ISSUER, aud: [AUD], iat: now, nbf: now, exp: now + 600, ...claims})
    return head + '.' + Buffer.from(await crypto.subtle.sign('RSASSA-PKCS1-v1_5', keys.privateKey, new TextEncoder().encode(head))).toString('base64url')
  }
  const servers = []
  const listen = (port, handler) => new Promise(r => { const s = http.createServer(handler).listen(port, '127.0.0.1', r); servers.push(s) })
  const readBody = async req => { let b = ''; for await (const c of req) b += c; return b }
  await listen(PORTS.jwks, (_req, res) => { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify({keys: [jwk]})) })

  const run = args => execFileSync('npx', ['wrangler', ...args, '-c', 'wrangler.app.jsonc', '--persist-to', persist], {cwd: ROOT, env, stdio: 'pipe'}).toString()
  for (const db of ['tenorlock-ledger', 'tenorlock-control']) run(['d1', 'migrations', 'apply', db, '--local'])
  execFileSync('npm', ['run', 'build:app'], {cwd: ROOT, env, stdio: 'ignore'})

  // Chain off: no CHAIN_RPC_URL, as in the deployed N.
  const vars = {ACCESS_ISSUER: ISSUER, ACCESS_AUD: AUD, ACCESS_JWKS_URL: `http://127.0.0.1:${PORTS.jwks}/cdn-cgi/access/certs`, APP_ORIGIN: origin, CONTROL_EPOCH: '1'}
  mkdirSync(persist, {recursive: true})
  const secrets = `${persist}/synthetic-secrets.env`
  writeFileSync(secrets, `INVITED_OPERATORS=${OPERATORS.A.email},${OPERATORS.B.email}\nRECEIPT_KEYS=k1:${randomBytes(32).toString('base64url')}\nLOG_PSEUDONYM_KEY=${randomBytes(32).toString('base64url')}\n`, {mode: 0o600})
  const dev = spawn('npx', ['wrangler', 'dev', '-c', 'wrangler.app.jsonc', '-c', 'wrangler.checkpoint.jsonc', '--local', '--persist-to', persist, '--port', String(PORTS.app),
    '--ip', '127.0.0.1', '--show-interactive-dev-session=false', '--env-file', secrets, ...Object.entries(vars).flatMap(([k, v]) => ['--var', `${k}:${v}`])], {cwd: ROOT, env, detached: true})
  let log = ''
  dev.stdout.on('data', d => { log += d }); dev.stderr.on('data', d => { log += d })
  for (let i = 0; i < 120 && !/Ready on/.test(log); i++) await new Promise(r => setTimeout(r, 500))
  if (!/Ready on/.test(log)) { try { process.kill(-dev.pid, 'SIGTERM') } catch {} ; for (const s of servers) s.close(); throw new Error('wrangler dev did not start:\n' + log) }

  const tokens = makeTokens()
  const sessions = new Map()
  const counts = {forward: 0, deny: 0, redirect: 0}
  await listen(PORTS.edge, async (req, res) => {
    const d = edgeDecision({url: req.url, headers: req.headers}, {tokens, sessions})
    counts[d.action]++
    if (d.action === 'redirect') { res.writeHead(302, {location: d.location, 'content-type': 'text/html'}); res.end('<html>Sign in</html>'); return }
    if (d.action === 'deny') { res.writeHead(d.status, d.headers); res.end('<html>Forbidden (Access stand-in)</html>'); return }
    const headers = {...req.headers}
    delete headers['cf-access-jwt-assertion']
    headers['cf-access-jwt-assertion'] = await jwt(d.claims)
    headers.host = `127.0.0.1:${PORTS.app}`
    const body = ['GET', 'HEAD'].includes(req.method) ? undefined : await readBody(req)
    try {
      const r = await fetch(`http://127.0.0.1:${PORTS.app}${req.url}`, {method: req.method, headers, body, redirect: 'manual'})
      const h = Object.fromEntries(r.headers); delete h['content-encoding']; delete h['content-length']
      res.writeHead(r.status, h)
      if (r.body) for await (const chunk of r.body) res.write(chunk)
      res.end()
    } catch { if (!res.headersSent) res.writeHead(502); res.end() }
  })

  return {
    origin, tokens, counts, persist, log: () => log,
    // A browser sign-in: a session cookie for operator A or B (real Access: the one-time PIN flow).
    signIn(x) { const v = randomBytes(24).toString('base64url'); sessions.set(v, OPERATORS[x]); return `${SESSION_COOKIE}=${v}` },
    setTokenEnabled(x, enabled) { tokens[x].enabled = enabled },
    // Local D1 access for the binding tool's snapshots and its --file step, as `wrangler d1 execute --local`.
    d1Args: ['d1', 'execute', 'tenorlock-ledger', '--local', '-c', 'wrangler.app.jsonc', '--persist-to', persist],
    async stop() { for (const s of servers) s.close(); try { process.kill(-dev.pid, 'SIGTERM') } catch {} }
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const stack = await startStack({persist: process.argv[2] ?? `${ROOT}.wrangler/g2a-local-${Date.now()}`})
  console.log(`TENORLOCK G2a local stack (synthetic, chain off): ${stack.origin}\nState: ${stack.persist}\nPress Ctrl-C to stop.`)
  const stop = async () => { await stack.stop(); process.exit(0) }
  process.on('SIGINT', stop); process.on('SIGTERM', stop)
}
