// The holder lab Worker routes. Fakes only; globalThis.fetch throws (test/lab-fixtures.mjs).
import test from 'node:test'
import assert from 'node:assert/strict'
import { KEYS, world, THRESHOLD, ORIGIN, FIXTURE_URL, PREMIUM_BODY, cookieOf, settings, fakeAssets, MAINNET_RPC_URL } from './lab-fixtures.mjs'

const premium = (w, cookie) => w.call('/premium/compare.js', {method: 'GET', headers: cookie ? {cookie} : {}})

test('LW1. full flow: challenge, sign, verify, cookie, then the gated file with Cache-Control private, no-store', async () => {
  const w = world()
  w.rpc.hold(KEYS[0].address, THRESHOLD)
  const {response, body} = await w.signIn(KEYS[0])
  assert.deepEqual([response.status, body], [200, {outcome: 'holder'}])
  const r = await premium(w, cookieOf(response))
  assert.equal(r.status, 200)
  assert.equal(await r.text(), PREMIUM_BODY)
  assert.equal(r.headers.get('cache-control'), 'private, no-store')
  assert.equal(w.verifier.calls, 1)
})

test('LW2. /premium/* without a pass, with an expired or a tampered pass: 404 and no asset bytes', async () => {
  const w = world()
  w.rpc.hold(KEYS[0].address, THRESHOLD)
  const cookie = cookieOf((await w.signIn(KEYS[0])).response)
  const tampered = cookie.slice(0, -3) + (cookie.endsWith('AAA') ? 'BBB' : 'AAA')
  for (const c of [null, tampered, '__Host-lab_pass=v1.e30.' + 'A'.repeat(43), 'lab_pass=' + cookie.split('=')[1]]) {
    const r = await premium(w, c)
    assert.equal(r.status, 404)
    assert.ok(!(await r.text()).includes('gated chunk'))
  }
  w.clock.now += 86_400_000
  const late = await premium(w, cookie)
  assert.equal(late.status, 404)
  assert.ok(!(await late.text()).includes('gated chunk'))
})

test('LW3. wrong method 405, non-JSON 415, over 4 KiB 413, foreign Origin 403, missing config 503', async () => {
  const w = world()
  const get = await w.call('/api/lab/verify', {method: 'GET'})
  assert.equal(get.status, 405)
  assert.equal(get.headers.get('allow'), 'POST')
  assert.equal((await w.call('/premium/compare.js', {method: 'POST', body: '{}'})).status, 405)
  assert.equal((await w.call('/api/lab/verify', {body: '{}', headers: {'content-type': 'text/plain'}})).status, 415)
  assert.equal((await w.call('/api/lab/verify', {body: JSON.stringify({message: 'x'.repeat(5000), signature: '0x'})})).status, 413)
  assert.equal((await w.call('/api/lab/verify', {body: '{}', headers: {origin: 'https://evil.example'}})).status, 403)
  assert.equal((await w.call('/api/lab/verify', {body: '[1]'})).status, 400)
  assert.equal((await w.call('/api/lab/other', {body: '{}'})).status, 404)
  for (const missing of ['LAB_ORIGIN', 'TOKEN_ADDRESS', 'HOLDER_THRESHOLD', 'LAB_PASS_KEYS', 'LAB_RPC_URL', 'TURNSTILE_SECRET']) {
    const m = world({settings: {[missing]: undefined}})
    const r = await m.call('/api/lab/challenge', {body: {address: KEYS[0].address, turnstile: 't'}})
    assert.deepEqual([r.status, await r.json()], [503, {outcome: 'unavailable'}], missing)
  }
  for (const [field, value] of [['HOLDER_THRESHOLD', '0'], ['HOLDER_THRESHOLD', '1.5'], ['LAB_CHAIN_ID', '1'], ['PASS_TTL_S', '86401'],
    ['FANOUT_PER_DAY', '6'], ['FANOUT_PER_DAY', '50'], ['RPC_DAILY_CAP', '200001'], ['LAB_RPC_URL', 'https://rpc.chain.robinhood.com/'],
    ['LAB_RPC_URL', MAINNET_RPC_URL], ['LAB_CHAIN_ID', '4663'], ['TOKEN_ADDRESS', KEYS[0].address.toLowerCase()],
    ['LAB_ORIGIN', ORIGIN + '/'], ['LAB_PASS_KEYS', 'k1:short']]) {
    const m = world({settings: {[field]: value}})
    const r = await m.call('/api/lab/challenge', {body: {address: KEYS[0].address, turnstile: 't'}})
    assert.equal(r.status, 503, `${field}=${value}`)
  }
})

test('LW4. address canary: no address, signature, message, nonce, IP, cookie or RPC URL in any log line (the scheduled cleanup included), and none in any refusal body or header, on every refusal path', async () => {
  const w = world({ipLimit: 40})
  w.rpc.hold(KEYS[0].address, THRESHOLD)
  w.rpc.hold(KEYS[1].address, THRESHOLD - 1n)
  const secrets = new Set()
  const refusals = []
  const keep = async (r, info = {}) => {
    const text = await r.clone().text()
    if (r.status !== 200) refusals.push({status: r.status, text, headers: JSON.stringify([...r.headers])})
    for (const v of Object.values(info)) if (v) secrets.add(String(v))
    return r
  }
  const ok = await w.signIn(KEYS[0])
  await keep(ok.response, {message: ok.message, signature: ok.signature, cookie: cookieOf(ok.response).split('=')[1]})
  const cookie = cookieOf(ok.response)
  const low = await w.signIn(KEYS[1]); await keep(low.response, {message: low.message, signature: low.signature})
  const wrong = await w.signIn(KEYS[0], {signer: KEYS[2]}); await keep(wrong.response, {signature: wrong.signature})
  await keep(await w.call('/api/lab/verify', {body: {message: ok.message, signature: ok.signature}}))   // replayed
  await keep(await w.call('/api/lab/challenge', {body: {address: KEYS[2].address, turnstile: ''}}))
  await keep(await w.call('/api/lab/challenge', {body: {address: 'not an address', turnstile: 't'}}))
  await keep(await w.call('/api/lab/verify', {body: {message: ok.message.replace('Chain ID: 46630', 'Chain ID: 1'), signature: ok.signature}}))
  await keep(await w.call('/api/lab/verify', {body: {message: ok.message, signature: '0x1234'}}))
  // 405, 413, 415 and a foreign Origin, each carrying a real message, signature and cookie.
  const loaded = {message: low.message, signature: low.signature}
  await keep(await w.call('/api/lab/verify', {method: 'GET', headers: {cookie}}))
  await keep(await w.call('/premium/compare.js', {body: JSON.stringify(loaded), headers: {cookie}}))
  await keep(await w.call('/api/lab/verify', {body: JSON.stringify({...loaded, pad: 'x'.repeat(5000)}), headers: {cookie}}))
  await keep(await w.call('/api/lab/verify', {body: JSON.stringify(loaded), headers: {'content-type': 'text/plain', cookie}}))
  await keep(await w.call('/api/lab/verify', {body: JSON.stringify(loaded), headers: {origin: 'https://evil.example', cookie}}))
  // expired
  const late = await w.challenge(KEYS[2])
  w.clock.now += 10 * 60_000
  const lateSig = w.verifier.sign(KEYS[2], late.body.message)
  await keep(await w.call('/api/lab/verify', {body: {message: late.body.message, signature: lateSig}}), {message: late.body.message, signature: lateSig})
  w.clock.now -= 10 * 60_000
  // could_not_check
  w.rpc.lab.finality = 'null'
  const nf = await w.signIn(KEYS[2]); await keep(nf.response, {message: nf.message, signature: nf.signature})
  w.rpc.lab.finality = 'ok'
  await keep(await premium(w, '__Host-lab_pass=v1.bad.mac'))
  w.turnstile.reply = {success: false}
  await keep(await w.call('/api/lab/challenge', {body: {address: KEYS[0].address, turnstile: 't'}}))
  w.turnstile.reply = {success: true, hostname: 'lab.tenorlock.test', action: 'lab_challenge'}
  // the database down (503), rate-limited (429) and unlock off (503)
  const fresh = await w.challenge(KEYS[0])
  const freshSig = w.verifier.sign(KEYS[0], fresh.body.message)
  const freshBody = {message: fresh.body.message, signature: freshSig}
  secrets.add(fresh.body.message); secrets.add(freshSig)
  const db = w.env.LAB
  w.env.LAB = {prepare() { throw new Error('D1 down') }, batch: async () => { throw new Error('D1 down') }}
  await keep(await w.call('/api/lab/verify', {body: freshBody, headers: {cookie}}))
  w.env.LAB = db
  const limiter = w.env.LAB_RATE_LIMIT
  w.env.LAB_RATE_LIMIT = {limit: async () => ({success: false})}
  await keep(await w.call('/api/lab/verify', {body: freshBody, headers: {cookie}}))
  await keep(await w.call('/api/lab/challenge', {body: {address: KEYS[0].address, turnstile: 't'}, headers: {cookie}}))
  w.env.LAB_RATE_LIMIT = limiter
  w.env.HOLDER_UNLOCK = 'off'
  await keep(await w.call('/api/lab/verify', {body: freshBody, headers: {cookie}}))
  await keep(await premium(w, cookie))
  w.env.HOLDER_UNLOCK = 'on'

  // The scheduled cleanup's lines are scanned too: a good run, a run with the database down and one whose status
  // cannot be written, each with every key, nonce and address above already stored.
  const cron = () => w.worker.scheduled({cron: '5 * * * *', scheduledTime: w.clock.now}, w.env)
  await cron()
  w.env.LAB = {prepare() { throw new Error('D1 down') }, batch: async () => { throw new Error('D1 down') }}
  await assert.rejects(cron(), /lab cleanup failed/)
  w.env.LAB = db
  w.db.raw.exec('DROP TABLE lab_status')
  await assert.rejects(cron(), /lab cleanup failed/)
  const cleanup = w.logs.map(l => JSON.parse(l)).filter(l => l.lab === 'cleanup')
  assert.deepEqual(cleanup.map(l => [l.outcome, l.reason ?? null, l.health]), [['ok', null, 'ok'], ['failed', 'database', 'unknown'], ['failed', 'status', 'unknown']])

  const statuses = new Set(refusals.map(r => r.status))
  for (const status of [400, 403, 404, 405, 413, 415, 429, 503]) assert.ok(statuses.has(status), `no ${status} refusal exercised`)
  const outcomes = new Set(refusals.map(r => JSON.parse(r.text).outcome))
  for (const o of ['expired', 'replayed', 'rate_limited', 'unlock_off', 'unavailable', 'could_not_check', 'below_threshold', 'forbidden_origin'])
    assert.ok(outcomes.has(o), `no ${o} refusal exercised`)
  const nonces = [ok.message, low.message, nf.message, late.body.message, fresh.body.message].map(m => /Nonce: (\w+)/.exec(m)[1])
  // The 64-hex keyed address references too: they are stored (lab_issue) and in the pass, never logged or refused with.
  const { addressKey } = await import('../src/lab/pass.ts')
  const { labConfig } = await import('../src/lab/config.ts')
  const addressKeys = await Promise.all(KEYS.map(k => addressKey(labConfig(w.env), k.address)))
  const stored = w.db.raw.prepare('SELECT address_key FROM lab_issue').all().map(r => r.address_key)
  assert.ok(stored.length > 0 && stored.every(k => addressKeys.includes(k)), 'the canary keys are the stored ones')
  const forbidden = [...KEYS.map(k => k.address.slice(2).toLowerCase()), ...addressKeys, ...secrets, ...nonces, '203.0.113.7', FIXTURE_URL].map(f => String(f).toLowerCase())
  const logText = w.logs.join('\n').toLowerCase()
  assert.ok(w.logs.length >= 25)
  for (const f of forbidden) assert.ok(!logText.includes(f), `log leaks ${f.slice(0, 12)}`)
  assert.equal(refusals.length, 21)
  for (const r of refusals) {
    const body = r.text.toLowerCase(), headers = r.headers.toLowerCase()
    for (const f of forbidden) assert.ok(!body.includes(f) && !headers.includes(f), `refusal ${r.status} leaks ${f.slice(0, 12)}`)
    assert.ok(!r.text.includes('0x'), `refusal ${r.status} body carries hex`)
    assert.match(r.text, /^\{"outcome":"[a-z_]+"\}$/)
  }
})

test('LW5. a database failure at any step refuses, and nothing becomes a pass', async () => {
  for (const failOn of ['INSERT INTO lab_challenge', 'SELECT expires_at', 'UPDATE lab_challenge', 'INSERT INTO lab_issue', 'INSERT INTO lab_rpc_spend']) {
    const w = world()
    w.rpc.hold(KEYS[0].address, THRESHOLD)
    const real = w.db.prepare.bind(w.db), realBatch = w.db.batch.bind(w.db)
    w.db.prepare = sql => { if (sql.includes(failOn)) { const s = real(sql); return {...s, bind: () => ({first: async () => { throw new Error('D1 down') }, run: async () => { throw new Error('D1 down') }, sql})} } return real(sql) }
    w.db.batch = async list => { if (list.some(s => s.sql?.includes(failOn))) throw new Error('D1 down'); return realBatch(list) }
    const {response} = await w.signIn(KEYS[0]).catch(() => ({response: {status: 0, headers: new Headers()}}))
    assert.notEqual(response.status, 200, failOn)
    assert.equal(response.headers.get('set-cookie'), null, failOn)
  }
})

test('LW6. signout clears the cookie', async () => {
  const w = world()
  const r = await w.call('/api/lab/signout', {body: '{}'})
  assert.equal(r.status, 200)
  assert.match(r.headers.get('set-cookie'), /^__Host-lab_pass=; Max-Age=0; Path=\/; Secure; HttpOnly; SameSite=Strict$/)
  assert.equal((await w.call('/api/lab/signout', {body: '{}', headers: {origin: 'https://evil.example'}})).status, 403)
})

test('LW7. key B signing a message that names key A is refused through the route as invalid_signature', async () => {
  const w = world()
  w.rpc.hold(KEYS[0].address, THRESHOLD)
  w.rpc.hold(KEYS[1].address, THRESHOLD)
  const out = await w.signIn(KEYS[0], {signer: KEYS[1]})
  assert.deepEqual([out.response.status, out.body], [400, {outcome: 'invalid_signature'}])
  assert.equal(w.rpc.requests.length, 0)
  // The nonce was not consumed: A can still use it.
  const sig = w.verifier.sign(KEYS[0], out.message)
  assert.equal((await w.call('/api/lab/verify', {body: {message: out.message, signature: sig}})).status, 200)
})

test('LW8. over HTTP, could_not_check (503) and below_threshold (403) are distinct, and neither sets a cookie', async () => {
  const w = world()
  w.rpc.hold(KEYS[0].address, THRESHOLD - 1n)
  const low = await w.signIn(KEYS[0])
  assert.deepEqual([low.response.status, low.body], [403, {outcome: 'below_threshold'}])
  w.rpc.state.http = [503, 503, 503]
  const down = await w.signIn(KEYS[0])
  assert.deepEqual([down.response.status, down.body], [503, {outcome: 'could_not_check'}])
  for (const r of [low.response, down.response]) assert.equal(r.headers.get('set-cookie'), null)
})

test('LW9. HOLDER_UNLOCK off or invalid: the holder routes are off, /premium/* is 404, nothing is read from chain', async () => {
  const on = world()
  on.rpc.hold(KEYS[0].address, THRESHOLD)
  const cookie = cookieOf((await on.signIn(KEYS[0])).response)
  for (const value of [undefined, 'off', 'ON', 'true', '1']) {
    const w = world({settings: {HOLDER_UNLOCK: value}})
    w.rpc.hold(KEYS[0].address, THRESHOLD)
    for (const path of ['/api/lab/challenge', '/api/lab/verify']) {
      const r = await w.call(path, {body: {address: KEYS[0].address, turnstile: 't'}})
      assert.deepEqual([r.status, await r.json()], [503, {outcome: 'unlock_off'}], `${path} ${value}`)
    }
    assert.equal((await premium(w, cookie)).status, 404)
    assert.equal(w.rpc.requests.length, 0)
    assert.equal(w.turnstile.calls, 0)
    // The free simulator is unaffected.
    const free = await w.call('/', {method: 'GET'})
    assert.equal(await free.text(), 'free simulator')
  }
  assert.deepEqual(settings().HOLDER_UNLOCK, 'on')   // the fixture turns it on; the real default is off (absent)
})

test('LW10. a pass-limit refusal makes zero RPC requests', async () => {
  const w = world({settings: {FANOUT_PER_DAY: '1'}})
  w.rpc.hold(KEYS[0].address, THRESHOLD)
  assert.equal((await w.signIn(KEYS[0])).response.status, 200)
  const before = w.rpc.requests.length
  const refused = await w.signIn(KEYS[0])
  assert.deepEqual([refused.response.status, refused.body], [429, {outcome: 'limit'}])
  assert.equal(w.rpc.requests.length, before)
})

test('LW11. step order: a bad signature keeps the nonce; could_not_check and below_threshold give the slot back; an issued pass keeps it', async () => {
  const w = world({settings: {FANOUT_PER_DAY: '1'}})
  const slot = () => w.db.raw.prepare('SELECT count FROM lab_issue').get()?.count ?? 0
  w.rpc.hold(KEYS[0].address, THRESHOLD - 1n)
  assert.equal((await w.signIn(KEYS[0])).response.status, 403)
  assert.equal(slot(), 0)
  w.rpc.state.http = [503, 503, 503]
  assert.equal((await w.signIn(KEYS[0])).response.status, 503)
  assert.equal(slot(), 0)
  w.rpc.hold(KEYS[0].address, THRESHOLD)
  assert.equal((await w.signIn(KEYS[0])).response.status, 200)
  assert.equal(slot(), 1)
  // A bad signature: no nonce used, no slot, no RPC.
  const v = world()
  const {body} = await v.challenge(KEYS[0])
  const bad = await v.call('/api/lab/verify', {body: {message: body.message, signature: '0x' + '11'.repeat(64) + '1b'}})
  assert.equal(bad.status, 400)
  assert.equal(v.db.raw.prepare('SELECT used_at FROM lab_challenge').get().used_at, null)
  assert.equal(v.db.raw.prepare('SELECT count(*) AS n FROM lab_issue').get().n, 0)
  assert.equal(v.rpc.requests.length, 0)
})

const spyAssets = () => {
  const inner = fakeAssets(), seen = []
  return {seen, async fetch(request) { seen.push(new URL(request.url).pathname); return inner.fetch(request) }}
}
const PROBES = ['/%70remium/compare.js', '/premium%2Fcompare.js', '//premium/compare.js', '/PREMIUM/compare.js', '/premium']

test('LW12. no spelling of /premium reaches the static files without a pass: encoded, encoded-slash, double-slash, upper-case and bare paths are 404', async () => {
  const assets = spyAssets()
  const w = world({env: {ASSETS: assets}})
  w.rpc.hold(KEYS[0].address, THRESHOLD)
  const extra = ['/premium/', '/Premium/compare.js', '/%2570remium/compare.js', '/premium%5ccompare.js', '/premium%2fcompare.js',
    '/%E0%A4%A/x', '/premium/%00', '/x//y', '/premium/%2e%2e%2fcompare.js']
  for (const path of [...PROBES, ...extra]) {
    const r = await w.call(path, {method: 'GET'})
    assert.equal(r.status, 404, path)
    assert.ok(!(await r.text()).includes('gated chunk'), path)
    const head = await w.call(path, {method: 'HEAD'})
    assert.equal(head.status, 404, `HEAD ${path}`)
  }
  assert.deepEqual(assets.seen, [])
  // A raw path the WHATWG parser turns into /premium/... (a backslash) is gated too.
  assert.equal((await w.call('/premium\\compare.js', {method: 'GET'})).status, 404)
  // With a valid pass, the canonical spellings are served by their canonical path; refused spellings stay 404.
  const cookie = cookieOf((await w.signIn(KEYS[0])).response)
  for (const path of ['/%70remium/compare.js', '/PREMIUM/compare.js']) {
    const r = await w.call(path, {method: 'GET', headers: {cookie}})
    assert.equal(r.status, 200, path)
    assert.equal(await r.text(), PREMIUM_BODY)
    assert.equal(r.headers.get('cache-control'), 'private, no-store')
  }
  assert.deepEqual(assets.seen, ['/premium/compare.js', '/premium/compare.js'])
  for (const path of ['/premium%2Fcompare.js', '//premium/compare.js']) assert.equal((await w.call(path, {method: 'GET', headers: {cookie}})).status, 404)
  // Non-canonical spellings of the API routes are not routes.
  for (const path of ['/API/lab/verify', '/api/lab/%76erify', '/api//lab/verify']) assert.equal((await w.call(path, {body: '{}'})).status, 404, path)
  // Ordinary static paths still pass through untouched.
  assert.equal(await (await w.call('/index.html', {method: 'GET'})).text(), 'free simulator')
})

test('LW13. with HOLDER_UNLOCK off, every probe spelling of /premium is 404, even with a pass, and nothing reaches the static files', async () => {
  const on = world()
  on.rpc.hold(KEYS[0].address, THRESHOLD)
  const cookie = cookieOf((await on.signIn(KEYS[0])).response)
  for (const value of [undefined, 'off']) {
    const assets = spyAssets()
    const w = world({settings: {HOLDER_UNLOCK: value}, env: {ASSETS: assets}})
    for (const path of [...PROBES, '/premium/compare.js']) {
      const r = await w.call(path, {method: 'GET', headers: {cookie}})
      assert.equal(r.status, 404, `${value} ${path}`)
    }
    assert.deepEqual(assets.seen, [])
  }
})

test('LW14. verify has its own per-IP rate limit, checked before the nonce lookup, under a separate key prefix', async () => {
  const keys = []
  let allow = true
  const w = world({env: {LAB_RATE_LIMIT: {async limit({key}) { keys.push(key); return {success: allow || !key.startsWith('lab-verify:')} }}}})
  w.rpc.hold(KEYS[0].address, THRESHOLD)
  const {body} = await w.challenge(KEYS[0])
  allow = false
  let looked = 0
  const prepare = w.db.prepare.bind(w.db)
  w.db.prepare = sql => { if (/lab_challenge/.test(sql)) looked++; return prepare(sql) }
  const r = await w.call('/api/lab/verify', {body: {message: body.message, signature: w.verifier.sign(KEYS[0], body.message)}})
  assert.deepEqual([r.status, await r.json()], [429, {outcome: 'rate_limited'}])
  assert.equal(looked, 0, 'no nonce lookup when rate-limited')
  assert.equal(w.db.raw.prepare('SELECT used_at FROM lab_challenge').get().used_at, null)
  assert.equal(w.verifier.calls, 0)
  assert.equal(w.rpc.requests.length, 0)
  assert.deepEqual(keys, ['lab:203.0.113.7', 'lab-verify:203.0.113.7'])
  allow = true
  assert.equal((await w.call('/api/lab/verify', {body: {message: body.message, signature: w.verifier.sign(KEYS[0], body.message)}})).status, 200)
  // A missing binding refuses verify as well.
  const n = world({env: {LAB_RATE_LIMIT: undefined}})
  assert.deepEqual(await (await n.call('/api/lab/verify', {body: {message: 'x', signature: 'y'}})).json(), {outcome: 'unavailable'})
})

test('LW15. a body with no declared length is cut off while streaming once it passes 4 KiB', async () => {
  const w = world()
  let pulled = 0
  const chunk = new TextEncoder().encode('x'.repeat(1024))
  const stream = new ReadableStream({pull(controller) { pulled++; if (pulled > 1000) controller.close(); else controller.enqueue(chunk) }})
  const request = new Request(ORIGIN + '/api/lab/verify', {method: 'POST', body: stream, duplex: 'half',
    headers: {origin: ORIGIN, 'content-type': 'application/json', 'cf-connecting-ip': '203.0.113.7'}})
  assert.equal(request.headers.get('content-length'), null)
  const r = await w.worker.fetch(request, w.env)
  assert.deepEqual([r.status, await r.json()], [413, {outcome: 'too_large'}])
  assert.ok(pulled < 10, `read ${pulled} KiB before stopping`)
  // Under the cap, a streamed body is read normally.
  const small = new ReadableStream({start(c) { c.enqueue(new TextEncoder().encode('{"message":"x","signature":"y"}')); c.close() }})
  const ok = await w.worker.fetch(new Request(ORIGIN + '/api/lab/verify', {method: 'POST', body: small, duplex: 'half',
    headers: {origin: ORIGIN, 'content-type': 'application/json', 'cf-connecting-ip': '203.0.113.7'}}), w.env)
  assert.deepEqual([ok.status, await ok.json()], [400, {outcome: 'invalid_message'}])
})

test('LW16. passes per wallet per day are capped at 5 by config and by the schema; the local fixture node is refused on mainnet', async () => {
  const { labConfig, LabConfigError } = await import('../src/lab/config.ts')
  for (const n of ['1', '5']) assert.equal(labConfig(settings({FANOUT_PER_DAY: n})).fanoutPerDay, Number(n))
  for (const n of ['0', '6', '50', '5.5', '']) assert.throws(() => labConfig(settings({FANOUT_PER_DAY: n})), LabConfigError, n)
  const w = world()
  w.db.raw.prepare("INSERT INTO lab_issue (day, address_key, count) VALUES ('2026-12-21', ?, 5)").run('a'.repeat(64))
  assert.throws(() => w.db.raw.prepare("UPDATE lab_issue SET count = 6").run(), /CHECK constraint/)
  assert.throws(() => labConfig(settings({LAB_CHAIN_ID: '4663'})), LabConfigError)
  assert.equal(labConfig(settings()).rpcUrl, FIXTURE_URL)
  // Five passes for one wallet in a day at the maximum setting, then the limit.
  const f = world({settings: {FANOUT_PER_DAY: '5'}})
  f.rpc.hold(KEYS[0].address, THRESHOLD)
  for (let i = 0; i < 5; i++) assert.equal((await f.signIn(KEYS[0])).response.status, 200)
  assert.equal((await f.signIn(KEYS[0])).response.status, 429)
})

test('LW17. every Worker response carries the lab CSP and security headers; the CSP is strict, and lab/public/_headers states the same policy', async () => {
  const { LAB_CSP, SECURITY_HEADERS } = await import('../src/lab/headers.ts')
  const w = world()
  w.rpc.hold(KEYS[0].address, THRESHOLD)
  const ok = await w.signIn(KEYS[0])
  const responses = [ok.response, await w.call('/api/lab/verify', {method: 'GET'}), await w.call('/api/nothing', {body: '{}'}),
    await premium(w, cookieOf(ok.response)), await premium(w, null), await w.call('/%2fx', {method: 'GET'}), await w.call('/index.html', {method: 'GET'})]
  const unavailable = world({settings: {LAB_ORIGIN: undefined}})
  responses.push(await unavailable.call('/api/lab/challenge', {body: {address: KEYS[0].address, turnstile: 't'}}))
  responses.push(await w.call('/api/lab/status', {method: 'GET'}))
  for (const r of responses) for (const [name, value] of Object.entries(SECURITY_HEADERS)) assert.equal(r.headers.get(name), value, `${r.status} ${name}`)
  for (const r of responses) assert.equal(r.headers.get('x-robots-tag'), 'noindex, nofollow')
  const directives = Object.fromEntries(LAB_CSP.split('; ').map(d => { const [k, ...v] = d.split(' '); return [k, v] }))
  assert.deepEqual(directives['default-src'], ["'none'"])
  assert.deepEqual(directives['script-src'], ["'self'", 'https://challenges.cloudflare.com'])
  assert.deepEqual(directives['frame-src'], ['https://challenges.cloudflare.com'])
  assert.deepEqual(directives['style-src'], ["'self'"])
  assert.deepEqual(directives['connect-src'], ["'self'"])
  assert.deepEqual(directives['frame-ancestors'], ["'none'"])
  assert.doesNotMatch(LAB_CSP, /unsafe-|\*|data:|blob:|http:/)
  // The static page states the same policy and headers.
  const { readFileSync } = await import('node:fs')
  const lines = readFileSync('lab/public/_headers', 'utf8').split('\n')
  const block = lines.slice(1, lines.findIndex((l, i) => i > 0 && !l.startsWith('  ')))
  const statics = Object.fromEntries(block.map(l => l.trim().split(/: (.*)/).slice(0, 2)).map(([k, v]) => [k.toLowerCase(), v]))
  assert.equal(lines[0], '/*')
  assert.equal(statics['content-security-policy'], LAB_CSP)
  // The same set both ways: every Worker header is in _headers with the same value, and _headers has nothing else.
  assert.deepEqual(Object.keys(statics).sort(), Object.keys(SECURITY_HEADERS).sort())
  for (const [name, value] of Object.entries(SECURITY_HEADERS)) assert.equal(statics[name], value, name)
  assert.equal(statics['cache-control'], undefined, 'no cache rule on /* that would merge into the assets rule')
})

test('LW18. the local Turnstile stub works only on a localhost testnet configuration; elsewhere the stub token is just a failed token', async () => {
  const { labConfig, LabConfigError } = await import('../src/lab/config.ts')
  const local = {LAB_ORIGIN: 'https://localhost:8787', TURNSTILE_MODE: 'local_stub'}
  assert.equal(labConfig(settings(local)).turnstileStub, true)
  assert.equal(labConfig(settings({...local, LAB_ORIGIN: 'https://127.0.0.1:8788'})).turnstileStub, true)
  assert.equal(labConfig(settings()).turnstileStub, false)
  assert.equal(labConfig(settings({TURNSTILE_MODE: ''})).turnstileStub, false)
  for (const bad of [{...local, LAB_ORIGIN: ORIGIN}, {...local, LAB_ORIGIN: 'https://localhost.tenorlock.test'}, {...local, LAB_ORIGIN: 'https://lab.localhost'},
    {...local, TURNSTILE_MODE: 'on'}, {...local, TURNSTILE_MODE: 'LOCAL_STUB'},
    {...local, LAB_CHAIN_ID: '4663', LAB_RPC_URL: MAINNET_RPC_URL}])
    assert.throws(() => labConfig(settings(bad)), LabConfigError, JSON.stringify(bad))
  // Stub mode: the stub token passes with no siteverify call; any other token fails.
  const s = world({settings: local})
  const stubCall = (turnstile, base = 'https://localhost:8787') =>
    s.call('/api/lab/challenge', {base, body: {address: KEYS[0].address, turnstile}, headers: {origin: 'https://localhost:8787'}})
  assert.equal((await stubCall('local-stub-token')).status, 200)
  assert.equal((await stubCall('local-stub-token', 'https://127.0.0.1:8787')).status, 200)
  assert.equal((await stubCall('anything')).status, 403)
  // The request itself must be served on localhost: a stub configuration reached on any other host is refused.
  for (const base of [ORIGIN, 'https://lab.localhost:8787', 'https://localhost.tenorlock.test']) {
    const r = await stubCall('local-stub-token', base)
    assert.deepEqual([r.status, await r.json()], [503, {outcome: 'unavailable'}], base)
  }
  assert.equal(s.turnstile.calls, 0)
  // Normal mode: the stub token is sent to siteverify like any token, and refused when it says no.
  const n = world()
  n.turnstile.reply = {success: false}
  assert.equal((await n.call('/api/lab/challenge', {body: {address: KEYS[0].address, turnstile: 'local-stub-token'}})).status, 403)
  assert.equal(n.turnstile.calls, 1)
  // A stub configuration that is not allowed fails closed for every holder route.
  const m = world({settings: {TURNSTILE_MODE: 'local_stub'}})
  assert.equal((await m.call('/api/lab/challenge', {body: {address: KEYS[0].address, turnstile: 'local-stub-token'}})).status, 503)
})

test('LW19. without injected fetchers the Worker calls the runtime fetch as a plain function (a method call is an Illegal invocation on Workers)', async () => {
  const w = world({globalFetch: true})
  w.rpc.hold(KEYS[0].address, THRESHOLD)
  const saved = globalThis.fetch
  globalThis.fetch = function (input, init) {
    if (this !== undefined && this !== globalThis) throw new TypeError('Illegal invocation')
    return String(input).startsWith(FIXTURE_URL) ? w.rpc.fetch(input, init) : w.turnstile.fetch(input, init)
  }
  try {
    const out = await w.signIn(KEYS[0])
    assert.deepEqual([out.response.status, out.body], [200, {outcome: 'holder'}])
    assert.equal(w.turnstile.calls, 1)
  } finally { globalThis.fetch = saved }
})

test('LW20. GET /api/lab/status: available or unlock_off, with no body, cookie or address; fails closed on a bad configuration', async () => {
  const w = world()
  const ask = async (world_, init = {}) => { const r = await world_.call('/api/lab/status', {method: 'GET', ...init}); return [r.status, await r.json(), r] }
  const [status, body, r] = await ask(w)
  assert.deepEqual([status, body], [200, {outcome: 'available'}])
  assert.equal(r.headers.get('set-cookie'), null)
  assert.equal(r.headers.get('cache-control'), 'no-store')
  assert.deepEqual((await ask(world({settings: {HOLDER_UNLOCK: 'off'}}))).slice(0, 2), [200, {outcome: 'unlock_off'}])
  assert.deepEqual((await ask(world({settings: {HOLDER_UNLOCK: undefined}}))).slice(0, 2), [200, {outcome: 'unlock_off'}])
  assert.deepEqual((await ask(world({settings: {LAB_ORIGIN: undefined}}))).slice(0, 2), [503, {outcome: 'unavailable'}])
  // HEAD works too; other methods and spellings do not.
  assert.equal((await w.call('/api/lab/status', {method: 'HEAD'})).status, 200)
  const post = await w.call('/api/lab/status', {body: {address: KEYS[0].address}})
  assert.deepEqual([post.status, post.headers.get('allow')], [405, 'GET, HEAD'])
  assert.equal((await w.call('/api/lab/STATUS', {method: 'GET'})).status, 404)
  // It touches neither the database nor siteverify.
  assert.equal(w.turnstile.calls, 0)
  assert.equal(w.db.raw.prepare('SELECT count(*) AS n FROM lab_challenge').get().n, 0)
})


test('LW21. the two limits are told apart: the per-IP limit is 429 rate_limited on challenge and verify, the daily pass cap is 429 limit', async () => {
  // Per IP, challenge.
  const ipChallenge = world({ipLimit: 0})
  const c = await ipChallenge.challenge(KEYS[0])
  assert.deepEqual([c.response.status, c.body], [429, {outcome: 'rate_limited'}])
  // Per IP, verify (its own key prefix; the challenge itself was allowed).
  let allow = true
  const ipVerify = world({env: {LAB_RATE_LIMIT: {async limit({key}) { return {success: allow || !key.startsWith('lab-verify:')} }}}})
  ipVerify.rpc.hold(KEYS[0].address, THRESHOLD)
  const {body} = await ipVerify.challenge(KEYS[0])
  allow = false
  const v = await ipVerify.call('/api/lab/verify', {body: {message: body.message, signature: ipVerify.verifier.sign(KEYS[0], body.message)}})
  assert.deepEqual([v.status, await v.json()], [429, {outcome: 'rate_limited'}])
  // The daily pass cap per address stays "limit".
  const capped = world({settings: {FANOUT_PER_DAY: '1'}})
  capped.rpc.hold(KEYS[0].address, THRESHOLD)
  assert.equal((await capped.signIn(KEYS[0])).response.status, 200)
  const second = await capped.signIn(KEYS[0])
  assert.deepEqual([second.response.status, second.body], [429, {outcome: 'limit'}])
  // The logs name the outcome only, never the address or IP.
  for (const w of [ipChallenge, ipVerify, capped]) {
    const text = w.logs.join('\n').toLowerCase()
    assert.ok(!text.includes(KEYS[0].address.slice(2).toLowerCase()) && !text.includes('203.0.113.7'))
  }
  assert.match(ipChallenge.logs.join('\n'), /rate_limited/)
})
