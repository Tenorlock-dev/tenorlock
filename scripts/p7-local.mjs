// P7: run the private app locally with the dashboard, for looking at it in a browser. Everything is synthetic
// and stays on 127.0.0.1. Nothing here talks to Cloudflare, the chain or any other host.
//
//   node scripts/p7-local.mjs            then open http://127.0.0.1:8788
//
// What runs:
//   - the app Worker in workerd (wrangler dev --local), with the dashboard build and its own local D1 state, and
//     the tenorlock-checkpoint Worker in the same session, whose Durable Object holds the recovery checkpoint;
//   - a synthetic JWKS on 127.0.0.1:8791, standing in for the Access team keys;
//   - a fixture chain on 127.0.0.1:8792 (test/chain-fixtures.mjs): chain 0xb626, every address holds 2,500 USDG
//     and 0.5 ETH;
//   - an Access stand-in on 127.0.0.1:8788. A browser request gets a signed JWT for the synthetic operator
//     alice@synthetic.example. A request with the synthetic service-token headers (printed below) gets a service
//     JWT instead, which is how an MCP client reaches /mcp through Access.
// The Worker itself has no bypass: it checks every JWT against the synthetic keys, exactly as against Access.
import { spawn, execFileSync } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import http from 'node:http'
import { fakeRpc } from '../test/chain-fixtures.mjs'

const ROOT = new URL('..', import.meta.url).pathname
const PERSIST = process.argv[2] ?? `${ROOT}.wrangler/p7-local`
// P7_PORT_BASE moves all four ports together (default 8788: edge 8788, app 8790, JWKS 8791, chain 8792).
const BASE = Number(process.env.P7_PORT_BASE ?? 8788)
const PORTS = {edge: BASE, app: BASE + 2, jwks: BASE + 3, rpc: BASE + 4}
const ISSUER = 'https://synthetic-team.cloudflareaccess.example', AUD = 'aud-synthetic-0001'
const ORIGIN = `http://127.0.0.1:${PORTS.edge}`
const OPERATOR = {sub: 'sub-alice-0001', email: 'alice@synthetic.example'}
export const SERVICE = {id: 'synthetic-client-id.access', secret: 'synthetic-client-secret', identity: 'svc-alice.access'}
const env = {...process.env, WRANGLER_SEND_METRICS: 'false'}

const keys = await crypto.subtle.generateKey({name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256'}, true, ['sign', 'verify'])
const jwk = {...await crypto.subtle.exportKey('jwk', keys.publicKey), kid: 'kid-local', alg: 'RS256', use: 'sig'}
const b64 = o => Buffer.from(JSON.stringify(o)).toString('base64url')
async function jwt(claims) {
  const now = Math.floor(Date.now() / 1000)
  const head = b64({alg: 'RS256', kid: 'kid-local', typ: 'JWT'}) + '.' + b64({iss: ISSUER, aud: [AUD], iat: now, nbf: now, exp: now + 600, ...claims})
  return head + '.' + Buffer.from(await crypto.subtle.sign('RSASSA-PKCS1-v1_5', keys.privateKey, new TextEncoder().encode(head))).toString('base64url')
}

const servers = []
const listen = (port, handler) => new Promise(r => { const s = http.createServer(handler).listen(port, '127.0.0.1', r); servers.push(s) })
await listen(PORTS.jwks, (_req, res) => { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify({keys: [jwk]})) })

class EveryAddress extends Map { get(k) { return super.get(k) ?? {eth: 5n * 10n ** 17n, usdg: 2_500_000_000n} } }
const rpc = fakeRpc({headTime: Math.floor(Date.now() / 1000) - 2, state: {balances: new EveryAddress()}})
const readBody = async req => { let b = ''; for await (const c of req) b += c; return b }
await listen(PORTS.rpc, async (req, res) => {
  rpc.state.headTime = Math.floor(Date.now() / 1000) - 2
  rpc.state.head = 1_000_000n + BigInt(Math.floor(Date.now() / 250) % 1_000_000)
  const r = await rpc.fetch('http://127.0.0.1/', {method: req.method, headers: req.headers, body: await readBody(req), redirect: 'manual'})
  res.writeHead(r.status, Object.fromEntries(r.headers)); res.end(Buffer.from(await r.arrayBuffer()))
})

for (const db of ['tenorlock-ledger', 'tenorlock-control'])
  execFileSync('npx', ['wrangler', 'd1', 'migrations', 'apply', db, '--local', '-c', 'wrangler.app.jsonc', '--persist-to', PERSIST], {cwd: ROOT, env, stdio: 'ignore'})
execFileSync('npm', ['run', 'build:app'], {cwd: ROOT, env, stdio: 'ignore'})
const sql = command => execFileSync('npx', ['wrangler', 'd1', 'execute', 'tenorlock-ledger', '--local', '-c', 'wrangler.app.jsonc', '--persist-to', PERSIST, '--command', command], {cwd: ROOT, env, stdio: 'ignore'})

const vars = {ACCESS_ISSUER: ISSUER, ACCESS_AUD: AUD, ACCESS_JWKS_URL: `http://127.0.0.1:${PORTS.jwks}/cdn-cgi/access/certs`, APP_ORIGIN: ORIGIN,
  CONTROL_EPOCH: '1', CHAIN_RPC_URL: `http://127.0.0.1:${PORTS.rpc}/`}
// The three required secrets (D32, D33), synthetic, in an untracked file inside the scratch folder: never a command argument.
mkdirSync(PERSIST, {recursive: true})
const secrets = `${PERSIST}/synthetic-secrets.env`
writeFileSync(secrets, `INVITED_OPERATORS=${OPERATOR.email}\nRECEIPT_KEYS=k1:${Buffer.alloc(32, 7).toString('base64url')}\nLOG_PSEUDONYM_KEY=${Buffer.alloc(32, 9).toString('base64url')}\n`, {mode: 0o600})
// Both Workers in one session (D33): the app, and tenorlock-checkpoint whose Durable Object it binds to.
// P7_NO_CHECKPOINT=1 leaves the checkpoint Worker out, for the emulated check that the app then refuses (503).
const workers = process.env.P7_NO_CHECKPOINT === '1' ? ['-c', 'wrangler.app.jsonc'] : ['-c', 'wrangler.app.jsonc', '-c', 'wrangler.checkpoint.jsonc']
const dev = spawn('npx', ['wrangler', 'dev', ...workers, '--local', '--persist-to', PERSIST, '--port', String(PORTS.app), '--ip', '127.0.0.1',
  '--show-interactive-dev-session=false', '--env-file', secrets, ...Object.entries(vars).flatMap(([k, v]) => ['--var', `${k}:${v}`])], {cwd: ROOT, env, detached: true})
let out = ''
dev.stdout.on('data', d => { out += d }); dev.stderr.on('data', d => { out += d })
for (let i = 0; i < 120 && !/Ready on/.test(out); i++) await new Promise(r => setTimeout(r, 500))
if (!/Ready on/.test(out)) { console.error(out); process.exit(1) }

// The Access stand-in. It never forwards a client's own assertion header.
await listen(PORTS.edge, async (req, res) => {
  const headers = {...req.headers}
  delete headers['cf-access-jwt-assertion']
  if (req.url.startsWith('/cdn-cgi/access/logout')) { res.writeHead(200, {'content-type': 'text/plain'}); res.end('Signed out of the local stand-in. Reload to sign in again.'); return }
  const service = headers['cf-access-client-id'] === SERVICE.id && headers['cf-access-client-secret'] === SERVICE.secret
  delete headers['cf-access-client-id']; delete headers['cf-access-client-secret']
  headers['cf-access-jwt-assertion'] = service ? await jwt({sub: '', common_name: SERVICE.identity, type: 'app'}) : await jwt({sub: OPERATOR.sub, email: OPERATOR.email, type: 'app'})
  headers.host = `127.0.0.1:${PORTS.app}`
  const body = ['GET', 'HEAD'].includes(req.method) ? undefined : await readBody(req)
  try {
    const r = await fetch(`http://127.0.0.1:${PORTS.app}${req.url}`, {method: req.method, headers, body, redirect: 'manual'})
    const h = Object.fromEntries(r.headers); delete h['content-encoding']; delete h['content-length']
    res.writeHead(r.status, h); res.end(Buffer.from(await r.arrayBuffer()))
  } catch { res.writeHead(502); res.end('The local Worker is not answering.') }
})

// Without the checkpoint Worker: probe the private routes as the signed-in operator and the service token, print
// the statuses and bodies, and stop. Operator routes must be 503 auth_unavailable. The agent probes get 401 first,
// because the synthetic service identity is not bound yet and that check comes before the checkpoint.
if (process.env.P7_NO_CHECKPOINT === '1') {
  const svc = {'cf-access-client-id': SERVICE.id, 'cf-access-client-secret': SERVICE.secret, authorization: 'Bearer tlk_agt_x', 'content-type': 'application/json'}
  for (const [method, path, headers, body] of [['GET', '/api/v1/me'], ['GET', '/api/v1/wallets'], ['POST', '/api/v1/agents', {origin: ORIGIN, 'x-tenorlock-request': '1', 'content-type': 'application/json'}, '{"name":"x"}'],
      ['GET', '/api/v1/agent/balances', svc], ['POST', '/mcp', svc, '{"jsonrpc":"2.0","id":1,"method":"tools/list"}']]) {
    const r = await fetch(ORIGIN + path, {method, headers, body})
    console.log(`${method} ${path} -> ${r.status} ${await r.text()}`)
  }
  for (const srv of servers) srv.close()
  try { process.kill(-dev.pid, 'SIGTERM') } catch {}
  process.exit(0)
}

// Sign the operator in once, so the workspace exists, and bind the synthetic service token to it.
const me = await (await fetch(`${ORIGIN}/api/v1/me`)).json()
sql(`INSERT OR IGNORE INTO operator_service_tokens (workspace_id, operator_id, access_service_identity, created_at)
  VALUES ('${me.workspace.id}', '${me.operator.id}', '${SERVICE.identity}', '${new Date().toISOString().slice(0, 19)}Z')`)

console.log(`TENORLOCK local app (synthetic data only)
  Dashboard: ${ORIGIN}  (signed in as ${OPERATOR.email})
  MCP:       ${ORIGIN}/mcp  with headers CF-Access-Client-Id: ${SERVICE.id}, CF-Access-Client-Secret: ${SERVICE.secret},
             and Authorization: Bearer <an agent token created in the dashboard>
  Chain:     fixture on 127.0.0.1:${PORTS.rpc}; every address holds 2,500 USDG and 0.5 ETH
  State:     ${PERSIST}
Press Ctrl-C to stop.`)
const stop = () => { for (const s of servers) s.close(); try { process.kill(-dev.pid, 'SIGTERM') } catch {} ; process.exit(0) }
process.on('SIGINT', stop); process.on('SIGTERM', stop)
