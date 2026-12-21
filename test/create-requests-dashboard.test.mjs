// The dashboard's side of repeat-safe creates: each form submission carries a request key, kept until the create
// is confirmed, so a copy the browser sends again, or a second submission after an uncertain outcome, is recorded once.
// The key and the submitted form outlive the form component: "Check the records" and a change of page mount it afresh.
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { pathToFileURL, fileURLToPath } from 'node:url'
import { ALICE, ORIGIN, world } from './app-world.mjs'
import { ApiError, createApi, messageFor } from '../app/src/lib/api.ts'
import { createForm, forgetCreateForms, keyedCreate, setKeyMaker, takeRefill } from '../app/src/lib/requestKey.ts'

// The tests that load the dashboard store or its components need Vue. Without `npm ci` they skip, like the MCP tests.
let vueSkip = false
try { await import('vue') } catch { vueSkip = 'Vue not installed (run npm ci)' }
const counter = () => { let n = 0; return () => `key-${String(++n).padStart(16, '0')}` }
const WALLET = '0x1111111111111111111111111111111111111111'

test('KD1. the client sends the key header only on a keyed create', async () => {
  const seen = []
  const api = createApi(async (path, init) => { seen.push([init.method, init.headers['idempotency-key'] ?? null]); return new Response('{}', {status: 200}) })
  await api.post('/api/v1/obligations', {}, 'key-0000000000000001')
  await api.post('/api/v1/obligations', {})
  await api.put('/api/v1/workspace/reviewed', {})
  await api.get('/api/v1/me')
  assert.deepEqual(seen, [['POST', 'key-0000000000000001'], ['POST', null], ['PUT', null], ['GET', null]])
})

test('KD2. one key per form until the outcome is known; an unknown outcome leaves one refill; a later refusal keeps what was sent', async () => {
  setKeyMaker(counter())
  const form = createForm('obligation')
  assert.equal(createForm('obligation'), form, 'a form mounted again gets the same key')
  const sent = []
  let fate = 'lost'
  const send = async (body, k) => {
    sent.push(k)
    if (fate === 'lost') throw new ApiError(0, 'network')
    if (fate === 'invalid') throw new ApiError(400, 'invalid_request', null, 'due_at')
    if (fate === 'reused') throw new ApiError(409, 'conflict', 'request_key_reused')
    if (fate === 'duplicate') throw new ApiError(409, 'conflict', 'duplicate_request')
    return {id: 'obl_1'}
  }
  const spent = []
  const submit = (draft = {label: 'Invoice'}) => keyedCreate(form, draft, d => d, send, e => spent.push(e.reason))().catch(e => e)
  await submit()                       // the connection dropped: the outcome is unknown
  assert.deepEqual(form.unresolved?.draft, {label: 'Invoice'})
  assert.deepEqual([takeRefill(form), takeRefill(form)], [{label: 'Invoice'}, null], 'the next mount is filled in once, later mounts are not')
  fate = 'invalid'; await submit({label: 'Edited'})   // refused: this request recorded nothing
  assert.deepEqual(form.unresolved?.draft, {label: 'Invoice'}, 'the earlier unresolved submission is kept')
  fate = 'ok'; assert.deepEqual(await submit(), {id: 'obl_1'})
  assert.deepEqual(sent, Array(3).fill('key-0000000000000001'), 'one key until confirmed')
  assert.deepEqual([form.key.current, form.unresolved, form.refill], ['key-0000000000000002', null, null], 'a confirmed create starts afresh')
  fate = 'reused'; await submit()
  assert.equal(form.key.current, 'key-0000000000000003')
  fate = 'duplicate'; await submit()
  assert.equal(form.key.current, 'key-0000000000000004')
  assert.deepEqual(spent, ['request_key_reused', 'duplicate_request'])
  assert.match(messageFor(new ApiError(409, 'conflict', 'request_key_reused')), /Check the list/)
  assert.match(messageFor(new ApiError(409, 'conflict', 'duplicate_request')), /Revoke that agent/)
  // While a create is in flight nothing else is sent under the form.
  let release
  fate = 'ok'
  const held = keyedCreate(form, {label: 'A'}, d => d, (b, k) => new Promise(r => { release = r; sent.push(k) }))()
  assert.equal(form.inFlight, true)
  assert.equal((await submit({label: 'A'})).code, 'create_in_flight')
  release({id: 'obl_2'}); await held
  assert.equal(form.inFlight, false)
  fate = 'lost'; await submit()
  forgetCreateForms()
  assert.notEqual(createForm('obligation'), form, 'nothing outlives the session')
})

test('KD3. a clock-dependent body: unknown outcome, then a refusal, then the same draft again sends the first bytes', async () => {
  setKeyMaker(counter())
  const form = createForm('agent')
  let now = Date.parse('2026-12-21T10:00:00Z')
  const build = d => ({name: d.name, expires_at: new Date(now + Number(d.days) * 86_400_000).toISOString().replace(/\.\d{3}Z$/, 'Z')})
  const bodies = []
  const fates = ['lost', 'limited', 'ok', 'ok', 'lost', 'lost']
  const send = async (body, k) => {
    bodies.push([k, JSON.stringify(body)])
    const fate = fates[bodies.length - 1]
    if (fate === 'lost') throw new ApiError(0, 'network')
    if (fate === 'limited') throw new ApiError(429, 'rate_limited')
    return {}
  }
  const go = draft => keyedCreate(form, draft, build, send)().catch(() => {})
  const bot = {name: 'Payroll bot', days: '30'}
  await go(bot)
  now += 90_000; await go(bot)
  now += 90_000; await go(bot)
  assert.deepEqual([bodies[1], bodies[2]], [bodies[0], bodies[0]], 'the same key and the same bytes, through the refusal')
  now += 90_000; await go(bot)
  assert.notEqual(bodies[3][0], bodies[0][0], 'after a confirmed create, a new key')
  assert.notEqual(bodies[3][1], bodies[0][1], 'and a new body')
  await go(bot); await go({...bot, days: '7'})
  assert.equal(bodies[5][0], bodies[4][0], 'a changed draft keeps the key while the outcome is unknown')
  assert.notEqual(bodies[5][1], bodies[4][1], 'and is built afresh')
})

// Compiles a single-file component and loads it, with its imports pointing at the module instances the test uses
// (`store` names the dashboard store module to use). `ssr` gives a server-render component; otherwise the test calls
// the component's real setup inside an effect scope, which is how a mount runs it, and stops the scope to unmount it.
async function loadComponent(path, dir, {ssr = false, store = null} = {}, seen = new Map()) {
  const file = fileURLToPath(new URL(`../app/src/${path}`, import.meta.url))
  if (seen.has(file)) return seen.get(file)
  const { parse, compileScript } = await import('vue/compiler-sfc')
  const { descriptor } = parse(readFileSync(file, 'utf8'), {filename: file})
  let code = compileScript(descriptor, ssr ? {id: path, inlineTemplate: true, templateOptions: {ssr: true}, genDefaultAs: '__component'}
    : {id: path, inlineTemplate: false, genDefaultAs: '__component'}).content
  for (const child of [...code.matchAll(/from '(\.\.?\/[^']+\.vue)'/g)].map(m => m[1])) {
    const url = await loadComponent(join(dirname(path), child).replaceAll('\\', '/'), dir, {ssr, store}, seen)
    code = code.replace(`'${child}'`, `'${url}'`)
  }
  code = code.replace(/from ['"](vue(?:\/server-renderer)?)['"]/g, (_, p) => `from '${import.meta.resolve(p)}'`)
    .replace(/from '(\.\.?\/[^']+\.ts)'/g, (_, p) => {
      const url = pathToFileURL(join(dirname(file), p)).href
      return `from '${store && url.endsWith('/app/src/store.ts') ? store : url}'`
    }) + '\nexport default __component\n'
  const out = join(dir, `${seen.size}-${path.replaceAll('/', '_')}.ts`)
  writeFileSync(out, code)
  const url = pathToFileURL(out).href
  seen.set(file, url)
  return url
}
async function render(path) {
  const dir = mkdtempSync(join(tmpdir(), 'tenorlock-sfc-'))
  try {
    const { createSSRApp } = await import('vue')
    const { renderToString } = await import('vue/server-renderer')
    return await renderToString(createSSRApp((await import(await loadComponent(path, dir, {ssr: true}))).default))
  } finally { rmSync(dir, {recursive: true, force: true}) }
}

// The browser in front of the real API, with the dashboard store loaded fresh, and the two create components.
// `fate(method, path)` decides each request: 'ok', 'lost' (applied, the answer lost), 'limited' (429 before the app),
// or a promise to wait for before answering.
async function dashboard(tag) {
  const w = world()
  const t = {w, sent: [], fate: () => 'ok', events: []}
  globalThis.fetch = async (path, init) => {
    const fate = t.fate(init.method, path)
    // Recorded as soon as the page sends it, before anything here awaits.
    if (init.method !== 'GET') t.sent.push({path: path.split('?')[0], key: init.headers['idempotency-key'] ?? null, body: init.body})
    const headers = {...init.headers, 'cf-access-jwt-assertion': await w.operatorJwt(ALICE)}
    if (init.method !== 'GET') headers.origin = ORIGIN
    if (fate === 'limited') return new Response(JSON.stringify({error: 'rate_limited'}), {status: 429, headers: {'content-type': 'application/json'}})
    if (fate && typeof fate.then === 'function') await fate
    const r = await w.call(init.method, path, {headers, raw: init.body})
    if (fate === 'lost') throw new TypeError('Failed to fetch')
    return new Response(JSON.stringify(r.body), {status: r.status, headers: {'content-type': 'application/json'}})
  }
  const storeUrl = new URL(`../app/src/store.ts?dash=${tag}-${Date.now()}`, import.meta.url).href
  t.store = await import(storeUrl)
  await t.store.loadMe()
  await t.store.run(() => t.store.api.post('/api/v1/wallets', {address: WALLET, label: 'Treasury'}))
  await t.store.loadWallets()
  t.sent.length = 0
  t.dir = mkdtempSync(join(tmpdir(), 'tenorlock-sfc-'))
  const { effectScope } = await import('vue')
  const components = {}
  let mounts = 0
  t.mount = async (path, props = {}) => {
    const id = ++mounts
    components[path] ??= (await import(await loadComponent(path, t.dir, {store: storeUrl}))).default
    const scope = effectScope()
    const warn = console.warn
    console.warn = () => {}   // lifecycle hooks such as onMounted warn outside a rendered instance; they are not under test
    try {
      let live = true
      // Each mount emits under its own id, and an unmounted one emits nothing, as with a real component.
      const b = scope.run(() => components[path].setup(props, {emit: (e, ...a) => { if (live) t.events.push([id, e, ...a]) }, expose() {}, attrs: {}, slots: {}}))
      return {b, id, unmount: () => { live = false; scope.stop() }}
    } finally { console.warn = warn }
  }
  t.done = () => rmSync(t.dir, {recursive: true, force: true})
  t.rows = table => w.env.LEDGER.raw.prepare(`SELECT count(*) n FROM ${table}`).get().n
  return t
}
// Waits until the page has sent `n` writes.
const sentCount = async (t, n) => { for (let i = 0; i < 500 && t.sent.length < n; i++) await new Promise(r => setTimeout(r, 2)); assert.equal(t.sent.length, n) }
// One visit to the Obligations page: the page takes any refill, loads its list, and the form is placed where the list
// puts it (after the rows once there are any), with the page's refill.
async function visit(t) {
  const view = await t.mount('views/ObligationsView.vue')
  await view.b.load()
  const form = await t.mount('components/ObligationForm.vue', {refill: view.b.refill.value})
  return {view, form, b: form.b, unmount: () => { form.unmount(); view.unmount() }}
}
const fill = (b, label) => Object.assign(b.form, {outstanding: '10', due_at: '2026-12-31', label})

test('KD4. server-rendered: the Obligations page fills its form in once after an unknown outcome; Agents too; a form in flight is disabled and says why', {skip: vueSkip}, async () => {
  setKeyMaker(counter())
  const obligation = createForm('obligation')
  obligation.refill = {wallet_id: 'wal_1', asset: 'USDG', category: 'promise', funding: 'unfunded', outstanding: '12.5', escrow: '',
    due_at: '2026-12-31', label: 'Unconfirmed invoice', counterparty: 'Acme'}
  const first = await render('views/ObligationsView.vue')
  for (const value of ['Unconfirmed invoice', '12.5', '2026-12-31', 'Acme']) assert.match(first, new RegExp(`value="${value}"`), value)
  assert.doesNotMatch(await render('views/ObligationsView.vue'), /Unconfirmed invoice/, 'the next visit starts empty')
  createForm('agent').refill = {name: 'Unconfirmed bot', days: '7'}
  const html = await render('views/AgentsView.vue')
  assert.match(html, /id="ag-name"[^>]*value="Unconfirmed bot"/)
  assert.match(html, /<option value="7" selected>/)
  obligation.inFlight = true
  createForm('agent').inFlight = true
  const flying = await render('components/ObligationForm.vue')
  assert.match(flying, /<button class="btn btn-primary" disabled>Record<\/button>/)
  assert.match(flying, /has not been answered yet\./)
  const agents = await render('views/AgentsView.vue')
  assert.match(agents, /<button class="(?:btn btn-primary|btn-primary btn)" disabled>Create agent<\/button>/)
  assert.match(agents, /has not been answered yet\./)
  forgetCreateForms()
})

test('KD5. leaving the Obligations page during a create: the remounted form is empty and disabled, then the answer reaches it; one obligation', {skip: vueSkip}, async () => {
  setKeyMaker(() => crypto.randomUUID())
  const t = await dashboard('flight')
  try {
    let answer
    const held = new Promise(r => { answer = r })
    t.fate = (m, p) => m === 'POST' && p === '/api/v1/obligations' ? held : 'ok'
    const one = await t.mount('components/ObligationForm.vue')
    fill(one.b, 'Invoice A')
    const sending = one.b.create()
    await sentCount(t, 1)
    one.unmount()                                        // the operator changes page while the request is out
    const two = await t.mount('components/ObligationForm.vue')
    assert.equal(two.b.form.label, '', 'nothing is filled in while the outcome is not known yet')
    assert.equal(two.b.inFlight.value, true, 'Record is disabled')
    fill(two.b, 'Invoice A')
    await two.b.create()                                 // a click anyway sends nothing
    assert.equal(t.sent.length, 1)
    answer(); await sending
    assert.equal(two.b.inFlight.value, false)
    assert.equal(two.b.form.label, '', 'the confirmed answer cleared the form showing what was sent')
    assert.deepEqual(t.events.filter(e => e[1] === 'recorded').map(e => e[0]), [two.id], 'and the mounted form, not the old one, reloaded the list')
    assert.equal(t.rows('obligations'), 1)
    assert.equal(t.store.state.status, 'Obligation recorded.')
  } finally { t.done() }
})

test('KD6. Obligations: applied but the answer lost, "Check the records", the form sent again: same key and bytes, one obligation; later mounts keep the operator\'s edits', {skip: vueSkip}, async () => {
  setKeyMaker(() => crypto.randomUUID())
  const t = await dashboard('recheck')
  try {
    t.fate = m => m === 'POST' ? 'lost' : 'ok'
    const one = await t.mount('components/ObligationForm.vue')
    fill(one.b, 'Invoice A')
    await one.b.create()
    assert.equal(t.store.state.uncertain, true)
    t.fate = () => 'ok'
    await t.store.recheck()
    one.unmount()                                        // the page is mounted again for the re-read records
    const two = await visit(t)
    assert.equal(two.view.b.listFirst.value, true, 'row A is listed, so the form sits after the list')
    assert.equal(two.b.form.label, 'Invoice A', 'filled in as it was sent')
    await two.b.create()
    assert.equal(t.store.state.status, 'Obligation recorded.')
    assert.deepEqual([t.sent[1].key, t.sent[1].body], [t.sent[0].key, t.sent[0].body], 'the same key and body')
    assert.equal(t.rows('obligations'), 1)
    two.unmount()
    const three = await visit(t)
    assert.equal(three.b.form.label, '', 'a settled submission is not filled in again')
    fill(three.b, 'Invoice B')
    await three.b.create()
    assert.notEqual(t.sent[2].key, t.sent[0].key, 'a new create, a new key')
    assert.equal(t.rows('obligations'), 2)
    // An unknown outcome fills in the next mount only: edits after that are not overwritten.
    t.fate = m => m === 'POST' ? 'lost' : 'ok'
    fill(three.b, 'Invoice C')
    await three.b.create()
    three.unmount()
    const four = await visit(t)
    assert.equal(four.b.form.label, 'Invoice C')
    four.b.form.label = 'Edited'
    four.unmount()
    assert.equal((await visit(t)).b.form.label, '')
    t.store.endSession('signed_out')
    assert.deepEqual([createForm('obligation').unresolved, createForm('obligation').refill], [null, null], 'an ended session forgets it')
  } finally { t.done() }
})

test('KD7. Agents: unknown outcome, a refusal, a remount, the same agent sent again: the first bytes and key, answered duplicate_request', {skip: vueSkip}, async () => {
  setKeyMaker(() => crypto.randomUUID())
  const t = await dashboard('agents')
  try {
    const fates = ['lost', 'limited']
    t.fate = (m, p) => m === 'POST' && p === '/api/v1/agents' ? fates.shift() ?? 'ok' : 'ok'
    const one = await t.mount('views/AgentsView.vue')
    one.b.name.value = 'Payroll bot'
    one.b.days.value = '30'
    await one.b.create()
    assert.equal(t.store.state.uncertain, true)
    await new Promise(r => setTimeout(r, 1100))          // the clock moves: a rebuilt body would differ
    await one.b.create()                                 // 429: refused before the app, nothing recorded
    one.unmount()
    const two = await t.mount('views/AgentsView.vue')
    assert.deepEqual([two.b.name.value, two.b.days.value], ['Payroll bot', '30'], 'filled in as it was sent')
    await two.b.create()
    const posts = t.sent.filter(s => s.path === '/api/v1/agents')
    assert.equal(posts.length, 3)
    assert.deepEqual(posts.map(p => p.key), Array(3).fill(posts[0].key))
    assert.deepEqual(posts.map(p => p.body), Array(3).fill(posts[0].body), 'byte-identical bodies, expiry included')
    assert.match(t.store.state.error, /Revoke that agent/, 'the repeat is named for what it is')
    assert.equal(t.rows('agents'), 1)
    const made = t.w.env.LEDGER.raw.prepare('SELECT id FROM agents').get().id
    assert.ok(two.b.agents.value.some(a => a.id === made), 'the agent the first copy made is listed, ready to revoke')
    // A confirmed create shows the token in the view that is mounted when the answer arrives.
    let answer
    const held = new Promise(r => { answer = r })
    t.fate = () => held
    two.b.name.value = 'Second bot'
    const sending = two.b.create()
    await sentCount(t, 4)
    two.unmount()
    const three = await t.mount('views/AgentsView.vue')
    assert.equal(three.b.inFlight.value, true)
    answer(); await sending
    assert.equal(three.b.secret.value?.name, 'Second bot')
    assert.match(three.b.secret.value.token, /./)
  } finally { t.done() }
})

test('KD8. an agent confirmed while another page is open: the next Agents view shows its token; an ended session drops it', {skip: vueSkip}, async () => {
  setKeyMaker(() => crypto.randomUUID())
  const t = await dashboard('unclaimed')
  try {
    let answer
    const held = new Promise(r => { answer = r })
    t.fate = (m, p) => m === 'POST' && p === '/api/v1/agents' ? held : 'ok'
    const one = await t.mount('views/AgentsView.vue')
    one.b.name.value = 'Payroll bot'
    const sending = one.b.create()
    await sentCount(t, 1)
    one.unmount()                                        // another page is open when the answer arrives
    answer(); await sending
    assert.equal(t.store.state.status, 'Agent created. Open Agents to copy its token: it is shown only once.')
    assert.ok(createForm('agent').unclaimed, 'held in memory for the next view')
    const two = await t.mount('views/AgentsView.vue')
    assert.equal(two.b.secret.value?.name, 'Payroll bot')
    assert.match(two.b.secret.value.token, /./, 'the token reaches the operator')
    assert.equal(createForm('agent').unclaimed, null, 'taken once')
    two.unmount()
    const later = await t.mount('views/AgentsView.vue')
    assert.equal(later.b.secret.value?.name, 'Payroll bot', 'and stays shown until the operator says it is stored')
    later.unmount()
    // Confirmed again with no view mounted, then the session ends: the token is dropped with everything else.
    let again
    const held2 = new Promise(r => { again = r })
    t.fate = (m, p) => m === 'POST' && p === '/api/v1/agents' ? held2 : 'ok'
    const three = await t.mount('views/AgentsView.vue')
    three.b.name.value = 'Other bot'
    const sending2 = three.b.create()
    await sentCount(t, 2)
    three.unmount()
    again(); await sending2
    assert.ok(createForm('agent').unclaimed)
    t.store.endSession('signed_out')
    assert.equal(createForm('agent').unclaimed, null)
  } finally { t.done() }
})

test('KD9. a token on screen survives "Check the records" and a change of page until the operator says it is stored', {skip: vueSkip}, async () => {
  setKeyMaker(() => crypto.randomUUID())
  const t = await dashboard('shown')
  try {
    const { nextTick } = await import('vue')
    const one = await t.mount('views/AgentsView.vue')
    one.b.name.value = 'Payroll bot'
    await one.b.create()
    assert.equal(t.store.state.status, 'Agent created. Copy its token now: it is shown only once.')
    const token = one.b.secret.value.token
    assert.match(token, /./)
    one.unmount()                                        // "Check the records" or a change of page
    const two = await t.mount('views/AgentsView.vue')
    assert.equal(two.b.secret.value?.token, token, 'still shown')
    two.b.secret.value = null                            // "I have stored it"
    await nextTick()
    two.unmount()
    assert.equal((await t.mount('views/AgentsView.vue')).b.secret.value, null, 'gone once dismissed')
    const three = await t.mount('views/AgentsView.vue')
    three.b.name.value = 'Other bot'
    await three.b.create()
    assert.ok(createForm('agent').shown)
    t.store.endSession('signed_out')
    assert.equal(createForm('agent').shown, null, 'an ended session drops it')
  } finally { t.done() }
})
