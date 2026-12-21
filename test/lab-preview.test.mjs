// The local product preview (lab/preview.mjs and lab/preview/): a synthetic wallet with run-time keys, an http
// front for the real Worker, and nothing of it in the lab build. No network: the proxy is tested against a fake
// upstream on a Unix socket in a temporary folder.
import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createServer, request } from 'node:http'
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { KEYS } from './lab-fixtures.mjs'
import { CURVES, LAB_BUILD, curvesStandIn, without } from './packages.mjs'

// Both modules load the curve library. With nothing installed, a stand-in that refuses every use lets them load, so
// the parts that make no signature still run; the tests that sign or recover skip.
const noCurves = without(CURVES)
curvesStandIn()
const { recoverPersonalSignerSync } = await import('../src/lab/signature.ts')
const { makeAccounts, signPersonal, forwardHeaders, injectWallet, previewHandler, MARKER, BROWSER_ORIGIN, LAB_ORIGIN, PORT } = await import('../lab/preview.mjs')

const walk = dir => readdirSync(dir, {withFileTypes: true}).flatMap(e => e.isDirectory() ? walk(`${dir}/${e.name}`) : [`${dir}/${e.name}`])
const read = p => readFileSync(p, 'utf8')
const tmp = mkdtempSync(join(tmpdir(), 'lab-preview-'))
test.after(() => rmSync(tmp, {recursive: true, force: true}))

test('LPV1 (built lab). the synthetic wallet is not in the lab build: no marker and no /__preview/ path', {skip: without(LAB_BUILD)}, () => {
  const out = join(tmp, 'dist')
  const built = spawnSync(process.execPath, ['lab/build.mjs', out], {encoding: 'utf8'})
  assert.equal(built.status, 0, built.stderr)
  for (const f of walk(out)) {
    const text = read(f)
    assert.ok(!text.includes(MARKER), `${f} holds the preview marker`)
    assert.ok(!text.includes('__preview') && !text.includes('Synthetic test wallet'), f)
  }
})

test('LPV1. the synthetic wallet is marked, and no lab source refers to it', () => {
  assert.ok(read('lab/preview/wallet.js').includes(MARKER))
  for (const f of [...walk('lab/src'), 'lab/index.html', 'lab/vite.config.ts', 'lab/build.mjs', 'lab/public/_headers'])
    assert.doesNotMatch(read(f), /__preview|preview\/wallet|tenorlock-preview/, f)
})

test('LPV2. accounts: two, made at random each run (never the fixture keys); signatures recover to the account; only those two can sign', {skip: noCurves}, async () => {
  const a = makeAccounts(), b = makeAccounts()
  assert.deepEqual(a.map(x => x.role), ['holder', 'below'])
  assert.notEqual(a[0].address, a[1].address)
  assert.notEqual(a[0].address, b[0].address)
  const fixtures = KEYS.map(k => k.address.toLowerCase())
  for (const x of [...a, ...b]) assert.ok(!fixtures.includes(x.address.toLowerCase()))
  const text = 'localhost wants you to sign in\nsynthetic'
  const sig = signPersonal(a[0], '0x' + Buffer.from(text).toString('hex'))
  assert.equal(recoverPersonalSignerSync(text, sig)?.toLowerCase(), a[0].address.toLowerCase())
  assert.throws(() => signPersonal(a[0], 'not hex'))
  assert.throws(() => signPersonal(a[0], '0x' + '00'.repeat(2001)))
})

test('LPV2 (refused data). data that is not hex, or too long, is refused before any key is used', () => {
  for (const data of ['not hex', '0x' + '00'.repeat(2001)]) assert.throws(() => signPersonal({secret: 'never read'}, data), /bad data/)
})

test('LPV3. headers and page: only the preview origin is rewritten to its https form; the wallet is linked once, as same-origin files', () => {
  assert.equal(BROWSER_ORIGIN, `http://127.0.0.1:${PORT}`)
  assert.equal(LAB_ORIGIN, `https://127.0.0.1:${PORT}`)
  assert.deepEqual(forwardHeaders({origin: BROWSER_ORIGIN, 'accept-encoding': 'gzip', host: '127.0.0.1:8790'}), {origin: LAB_ORIGIN, host: `localhost:${PORT}`})
  for (const other of ['http://localhost:8790', 'http://127.0.0.1:8791', 'https://evil.example', 'null'])
    assert.equal(forwardHeaders({origin: other}).origin, other)
  const html = injectWallet('<html><head><title>x</title></head><body></body></html>')
  assert.equal(html.match(/__preview\/wallet\.js/g).length, 1)
  assert.match(html, /<script type="module" src="\/__preview\/wallet\.js"><\/script>\n<\/head>/)
  assert.doesNotMatch(html, /<script(?![^>]*\bsrc=)/)
  assert.throws(() => injectWallet(html), /unexpected page/)
})

// The preview server for these accounts, in front of a fake Worker on a Unix socket that records what reaches it.
async function withPreview(accounts, check) {
  const sock = join(tmp, 'up.sock')
  const seen = []
  const upstream = createServer((req, res) => {
    seen.push({url: req.url, origin: req.headers.origin, enc: req.headers['accept-encoding']})
    if (req.url === '/') { res.writeHead(200, {'content-type': 'text/html; charset=utf-8', 'content-length': '40'}); return res.end('<html><head></head><body>lab</body></html>'.slice(0, 40)) }
    res.writeHead(200, {'content-type': 'application/json', 'set-cookie': ['__Host-lab_pass=x; Secure; HttpOnly; Path=/; SameSite=Strict']})
    res.end('{"outcome":"ok"}')
  }).listen(sock)
  const server = createServer(previewHandler({accounts, upstream: {socketPath: sock}})).listen(0, '127.0.0.1')
  await new Promise(r => server.once('listening', r))
  const port = server.address().port
  const go = (path, {method = 'GET', headers = {}, body} = {}) => new Promise((resolve, reject) => {
    const r = request({host: '127.0.0.1', port, path, method, headers}, res => { let t = ''; res.on('data', c => t += c); res.on('end', () => resolve({status: res.statusCode, headers: res.headers, text: t})) })
    r.on('error', reject); r.end(body)
  })
  try { await check(go, seen) } finally { server.close(); upstream.close() }
}
const data = '0x' + Buffer.from('hello').toString('hex')

test('LPV4. the preview server: wallet files, accounts without keys, no signing for another account, and a pass-through to the Worker', async () => {
  // Two accounts of the preview's own shape; the secret is a marker that must never be listed.
  const accounts = [['holder', KEYS[1]], ['below', KEYS[2]]].map(([role, k]) => ({role, label: `Account ${role}`, address: k.address, secret: 'secret marker'}))
  await withPreview(accounts, async (go, seen) => {
    const page = await go('/')
    assert.equal(page.status, 200)
    assert.match(page.text, /\/__preview\/wallet\.js/)
    assert.equal(page.headers['content-length'], undefined)
    const js = await go('/__preview/wallet.js')
    assert.equal(js.status, 200); assert.match(js.headers['content-type'], /javascript/); assert.ok(js.text.includes(MARKER))
    assert.match(js.headers['content-security-policy'], /script-src 'self'/)
    const list = JSON.parse((await go('/__preview/accounts')).text)
    assert.deepEqual(list.map(a => Object.keys(a).sort()), [['address', 'label', 'role'], ['address', 'label', 'role']])
    assert.doesNotMatch(JSON.stringify(list), /secret/)
    assert.equal((await go('/__preview/sign', {method: 'POST', body: JSON.stringify({address: KEYS[0].address, data})})).status, 403)
    assert.equal((await go('/__preview/sign', {method: 'POST', body: '{'})).status, 400)
    assert.equal((await go('/__preview/nothing')).status, 404)
    const api = await go('/api/lab/challenge', {method: 'POST', headers: {origin: BROWSER_ORIGIN, 'accept-encoding': 'gzip'}, body: '{}'})
    assert.equal(api.status, 200)
    assert.deepEqual(api.headers['set-cookie'], ['__Host-lab_pass=x; Secure; HttpOnly; Path=/; SameSite=Strict'])
    await go('/api/lab/challenge', {method: 'POST', headers: {origin: 'https://evil.example'}, body: '{}'})
    assert.deepEqual(seen.slice(1).map(s => [s.url, s.origin, s.enc]), [['/api/lab/challenge', LAB_ORIGIN, undefined], ['/api/lab/challenge', 'https://evil.example', undefined]])
    assert.ok(!seen.some(s => s.url.startsWith('/__preview')), 'preview routes never reach the Worker')
  })
})

test('LPV4 (real signatures). the accounts made for a run are listed without their keys, and only they can sign', {skip: noCurves}, async () => {
  const accounts = makeAccounts()
  await withPreview(accounts, async (go, seen) => {
    const list = JSON.parse((await go('/__preview/accounts')).text)
    assert.deepEqual(list.map(a => Object.keys(a).sort()), [['address', 'label', 'role'], ['address', 'label', 'role']])
    assert.doesNotMatch(JSON.stringify(list), /secret/)
    const ok = await go('/__preview/sign', {method: 'POST', body: JSON.stringify({address: accounts[1].address, data})})
    assert.equal(recoverPersonalSignerSync('hello', JSON.parse(ok.text).signature)?.toLowerCase(), accounts[1].address.toLowerCase())
    assert.equal((await go('/__preview/sign', {method: 'POST', body: JSON.stringify({address: KEYS[0].address, data})})).status, 403)
    assert.deepEqual(seen, [], 'preview routes never reach the Worker')
  })
})

test('LPV5. the runner: real Worker under wrangler --local in the isolated namespace, http on 127.0.0.1 only, its own state, allowlisted env, holder features on, stub only', () => {
  const src = read('lab/preview.mjs')
  assert.match(src, /run\('unshare', \['-rn', process\.execPath/)
  assert.equal([...src.matchAll(/'--persist-to', PERSIST/g)].length, 2)
  assert.match(src, /const PERSIST = '\.wrangler\/state-preview'/)
  assert.match(src, /'dev', '-c', 'wrangler\.lab\.jsonc', '--local', '--local-protocol', 'http', '--ip', '127\.0\.0\.1'/)
  assert.match(src, /\.listen\(PORT, '127\.0\.0\.1'/)
  assert.doesNotMatch(src, /\.\.\.process\.env\b|--remote|\bdeploy\b|secret put|wrangler login|0\.0\.0\.0/)
  assert.match(src, /'HOLDER_UNLOCK=on', 'TURNSTILE_MODE=local_stub'/)
  assert.match(src, /LAB_CHAIN_ID=46630/)
  const inner = src.indexOf('function innerNamespace(')
  for (const m of src.matchAll(/'wrangler'/g)) assert.ok(m.index > inner, 'wrangler starts only inside the namespace')
  // The wallet asks before sharing or signing, supports the four methods, and never asks for a key or a chain switch.
  const wallet = read('lab/preview/wallet.js')
  for (const m of ['eth_requestAccounts', 'eth_accounts', 'personal_sign', 'accountsChanged']) assert.ok(wallet.includes(m), m)
  assert.doesNotMatch(wallet, /secret|privateKey|mnemonic|wallet_switchEthereumChain|eth_sendTransaction|innerHTML/)
  assert.match(wallet, /name: NAME/)
  assert.match(wallet, /const NAME = 'Synthetic test wallet'/)
})
