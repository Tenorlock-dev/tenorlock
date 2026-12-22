// The guide's curl examples, run for real against a local Access stand-in, with synthetic sentinel credentials.
// Checks that no credential value is ever a process argument (a recording wrapper sits in front of curl), that the
// headers still reach the server, that the REST and MCP examples still work, and that no output carries a credential.
// Offline: 127.0.0.1 only, the fixture chain, no real credential. Skipped when curl or bash is not installed.
import test from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import { spawn, spawnSync } from 'node:child_process'
import { mkdtempSync, writeFileSync, readFileSync, existsSync, chmodSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { agentWorld } from './agent-world.mjs'
import { MCP_ROUTE, without } from './packages.mjs'
import { handle } from '../src/app/app.ts'
import { ENV, PLACEHOLDER, restExamples, mcpCallExample, mcpConfigExample, SAMPLE_INSTRUCTION } from '../app/src/lib/agentGuide.ts'

const which = name => { const r = spawnSync('sh', ['-c', `command -v ${name}`], {encoding: 'utf8'}); return r.status === 0 ? r.stdout.trim() : null }
const CURL = which('curl')
const BASH = which('bash')
const skip = CURL && BASH ? false : 'curl or bash is not installed'
// The raw MCP example also reaches the SDK, so with nothing installed it skips as well (test/packages.mjs).
const mcpSkip = skip || without(MCP_ROUTE)

// Synthetic sentinels: unique strings that must never show up where they should not.
const SERVICE = {id: 'sentinel-access-id-3c9e1f.access', secret: 'sentinel-access-secret-5a7d2b'}

// A stand-in for the Access edge on a real local port: it requires the two service-token headers, removes them,
// adds a signed service JWT as Access does, and passes the request to the app. It records what curl sent.
async function standIn(w) {
  const seen = []
  const server = http.createServer(async (req, res) => {
    const chunks = []
    for await (const c of req) chunks.push(c)
    const h = new Headers()
    for (const [k, v] of Object.entries(req.headers)) if (!['host', 'connection', 'content-length'].includes(k)) h.set(k, Array.isArray(v) ? v.join(', ') : v)
    seen.push({method: req.method, path: req.url, id: h.get('cf-access-client-id'), secret: h.get('cf-access-client-secret'),
      auth: h.get('authorization'), accept: h.get('accept'), type: h.get('content-type'), origin: h.get('origin')})
    if (h.get('cf-access-client-id') !== SERVICE.id || h.get('cf-access-client-secret') !== SERVICE.secret) {
      res.writeHead(403, {'content-type': 'text/html'})
      return res.end('<html><body>Forbidden by the Access stand-in</body></html>')
    }
    h.delete('cf-access-client-id')
    h.delete('cf-access-client-secret')
    h.set('cf-access-jwt-assertion', await w.serviceJwt('svc-a.access'))
    const body = ['GET', 'HEAD'].includes(req.method) ? undefined : Buffer.concat(chunks)
    const response = await handle(new Request('https://app.tenorlock.example' + req.url, {method: req.method, headers: h, body}), w.env, w.deps, line => w.logs.push(line))
    res.writeHead(response.status, Object.fromEntries(response.headers))
    res.end(Buffer.from(await response.arrayBuffer()))
  })
  await new Promise(r => server.listen(0, '127.0.0.1', r))
  return {seen, url: `http://127.0.0.1:${server.address().port}`, close: () => new Promise(r => { server.close(r); server.closeAllConnections() })}
}

// A curl in front of the real one that records every argument it is given, then runs the real curl unchanged.
function recorder() {
  const dir = mkdtempSync(join(tmpdir(), 'tl-curl-'))
  const log = join(dir, 'argv')
  writeFileSync(join(dir, 'curl'), `#!/bin/sh\nfor a in "$@"; do printf '%s\\n' "$a" >> '${log}'; done\nexec '${CURL}' "$@"\n`)
  chmodSync(join(dir, 'curl'), 0o755)
  return {dir, argv: () => existsSync(log) ? readFileSync(log, 'utf8') : '', clear: () => rmSync(log, {force: true}), remove: () => rmSync(dir, {recursive: true, force: true})}
}

// Asynchronous on purpose: the stand-in server runs in this process, so a blocking spawn would never be answered.
function run(script, rec, env) {
  return new Promise((resolve, reject) => {
    const child = spawn(BASH, ['-c', script], {env: {PATH: `${rec.dir}:${process.env.PATH}`, ...env}, stdio: ['ignore', 'pipe', 'pipe']})
    let stdout = '', stderr = ''
    child.stdout.on('data', c => { stdout += c })
    child.stderr.on('data', c => { stderr += c })
    child.on('error', reject)
    child.on('close', status => resolve({status, stdout, stderr}))
  })
}
const contains = (text, secrets) => secrets.some(s => text.includes(s))
// The two numbered REST examples, each a standalone script (the comments in between are kept).
const restScripts = wallet => restExamples().replaceAll(PLACEHOLDER.wallet, wallet).split(/\n(?=# [12]\. )/).slice(1)

test('C1. the copyable templates hold no credential value, only variable names', () => {
  for (const t of [restExamples(), mcpCallExample(), mcpConfigExample(), SAMPLE_INSTRUCTION]) {
    assert.ok(!contains(t, [SERVICE.id, SERVICE.secret]), 'a sentinel in a template')
    assert.doesNotMatch(t, /tlk_agt_[A-Za-z0-9]/)
  }
  for (const t of [restExamples(), mcpCallExample()]) {
    assert.match(t, /-H @- <<EOF\nCF-Access-Client-Id: \$TENORLOCK_ACCESS_CLIENT_ID\nCF-Access-Client-Secret: \$TENORLOCK_ACCESS_CLIENT_SECRET\nAuthorization: Bearer \$TENORLOCK_AGENT_TOKEN\nEOF/)
    assert.doesNotMatch(t, /-H "(CF-Access|Authorization)[^"]*\$/, 'a secret header built on the command line')
  }
})

test('C2. REST examples: they work, the headers arrive, and no credential is ever a process argument', {skip}, async () => {
  const {w, a, token} = await agentWorld()
  const edge = await standIn(w)
  const rec = recorder()
  const secrets = [SERVICE.id, SERVICE.secret, token]
  const env = {[ENV.host]: edge.url, [ENV.clientId]: SERVICE.id, [ENV.clientSecret]: SERVICE.secret, [ENV.token]: token}
  try {
    const [balancesScript, checkScript] = restScripts(a.wallet)
    const balances = await run(balancesScript, rec, env)
    assert.equal(balances.status, 0, balances.stderr.replaceAll(token, '<token>'))
    assert.deepEqual(JSON.parse(balances.stdout).wallets.map(x => x.wallet_id), [a.wallet])
    const check = JSON.parse((await run(checkScript, rec, env)).stdout)
    assert.deepEqual([check.reliability, check.arithmetic_result, check.proposal, check.execution_authorized], ['determinate', 'fits', '300000000', false])
    // The headers reached the stand-in with the right values.
    assert.equal(edge.seen.length, 2)
    for (const s of edge.seen) assert.ok(s.id === SERVICE.id && s.secret === SERVICE.secret && s.auth === 'Bearer ' + token, 'a header did not arrive intact')
    // curl was given the headers on standard input, and no credential as an argument.
    const argv = rec.argv()
    assert.ok(argv.includes('-H\n@-\n'), 'curl did not read headers from standard input')
    assert.ok(!contains(argv, secrets), 'a credential value was a process argument')
    assert.ok(!contains(balances.stdout + balances.stderr, secrets), 'a credential in the output')
    assert.ok(!contains(w.logs.join('\n'), secrets), 'a credential in the app log')
    // Negative control: the old form, with the header built on the command line, is caught by the same check.
    rec.clear()
    await run(`curl -sS "$${ENV.host}/api/v1/agent/balances" -H "CF-Access-Client-Id: $${ENV.clientId}" -H "CF-Access-Client-Secret: $${ENV.clientSecret}" -H "Authorization: Bearer $${ENV.token}"`, rec, env)
    assert.ok(contains(rec.argv(), secrets), 'the detector failed to see a credential in the arguments')
  } finally { await edge.close(); rec.remove() }
})

test('C3. the raw MCP example works through the stand-in, with the required Accept, no Origin and no credential argument', {skip: mcpSkip}, async () => {
  const {w, a, token} = await agentWorld()
  const edge = await standIn(w)
  const rec = recorder()
  const secrets = [SERVICE.id, SERVICE.secret, token]
  try {
    const r = await run(mcpCallExample().replaceAll(PLACEHOLDER.wallet, a.wallet), rec,
      {[ENV.host]: edge.url, [ENV.clientId]: SERVICE.id, [ENV.clientSecret]: SERVICE.secret, [ENV.token]: token})
    assert.equal(r.status, 0)
    const message = JSON.parse(r.stdout.split('\n').find(l => l.startsWith('data: ')).slice(6))
    assert.equal(message.result.isError ?? false, false)
    assert.equal(message.result.structuredContent.arithmetic_result, 'fits')
    assert.match(message.result.content[0].text, /^Balance .* USDG, minus obligations .* The proposal of 300 USDG fits/)
    const [s] = edge.seen
    assert.ok(s.id === SERVICE.id && s.secret === SERVICE.secret && s.auth === 'Bearer ' + token, 'a header did not arrive intact')
    assert.deepEqual([s.method, s.accept, s.type, s.origin], ['POST', 'application/json, text/event-stream', 'application/json', null])
    assert.ok(!contains(rec.argv(), secrets), 'a credential value was a process argument')
    assert.ok(!contains(r.stdout + r.stderr + w.logs.join('\n'), secrets), 'a credential in the output or log')
  } finally { await edge.close(); rec.remove() }
})

test('C4. failures print no credential: wrong service secret, bad agent token, unreachable host', {skip}, async () => {
  const {w, a, token} = await agentWorld()
  const edge = await standIn(w)
  const rec = recorder()
  const wrongSecret = 'sentinel-wrong-secret-8e4f0a'
  const badToken = 'tlk_agt_sentinelbadtoken000000000000000000000000'
  const secrets = [SERVICE.id, SERVICE.secret, token, wrongSecret, badToken]
  const base = {[ENV.host]: edge.url, [ENV.clientId]: SERVICE.id, [ENV.clientSecret]: SERVICE.secret, [ENV.token]: token}
  const [balancesScript] = restScripts(a.wallet)
  try {
    const edgeRefusal = await run(balancesScript, rec, {...base, [ENV.clientSecret]: wrongSecret})
    assert.match(edgeRefusal.stdout, /Forbidden by the Access stand-in/)
    const appRefusal = await run(balancesScript, rec, {...base, [ENV.token]: badToken})
    assert.equal(JSON.parse(appRefusal.stdout).error, 'unauthenticated')
    const unreachable = await run(balancesScript, rec, {...base, [ENV.host]: 'http://127.0.0.1:9'})
    assert.notEqual(unreachable.status, 0)
    assert.match(unreachable.stderr, /curl: \(7\)/)
    for (const r of [edgeRefusal, appRefusal, unreachable]) assert.ok(!contains(r.stdout + r.stderr, secrets), 'a credential in error output')
    assert.ok(!contains(rec.argv(), secrets), 'a credential value was a process argument')
    assert.ok(!contains(w.logs.join('\n'), secrets), 'a credential in the app log')
  } finally { await edge.close(); rec.remove() }
})
