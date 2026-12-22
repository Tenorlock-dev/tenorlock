// A change of unknown outcome stays unresolved until the records have been read again. A failed re-check, or any
// failed read meanwhile, says "The records could not be checked. Your earlier change may or may not have been
// applied." and never "Nothing was changed". Nothing is resent. Leaving the page keeps the warning; an ended session
// keeps a general notice that names nothing from the workspace. Runs the real dashboard store against the real API.
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { ALICE, ORIGIN, world } from './app-world.mjs'
import { VUE, without } from './packages.mjs'
import { ENDED_TEXT, INTERRUPTED_TEXT } from '../app/src/lib/session.ts'

// The tests that load the dashboard store need Vue. With nothing installed they skip (test/packages.mjs).
const vueSkip = without(VUE)

const APPROVED = 'The records could not be checked. Your earlier change may or may not have been applied.'
const src = path => readFileSync(new URL(`../app/src/${path}`, import.meta.url), 'utf8')

// The browser in front of the real API. `net` decides each request's fate: 'ok', 'down' (never sent: nothing applied),
// 'lost' (sent and applied, the answer lost), or 'signed-out' (no assertion, so the app answers 401).
async function setup(tag) {
  const w = world()
  const b = {net: () => 'ok', sent: []}
  globalThis.fetch = async (path, init) => {
    const fate = b.net(init.method, path)
    b.sent.push(`${init.method} ${path.split('?')[0]}`)
    if (fate === 'down') throw new TypeError('Failed to fetch')
    const headers = {...init.headers}
    if (fate !== 'signed-out') headers['cf-access-jwt-assertion'] = await w.operatorJwt(ALICE)
    if (init.method !== 'GET') headers.origin = ORIGIN
    const r = await w.call(init.method, path, {headers, raw: init.body})
    if (fate === 'lost') throw new TypeError('Failed to fetch')
    return new Response(JSON.stringify(r.body), {status: r.status, headers: {'content-type': 'application/json'}})
  }
  const store = await import(`../app/src/store.ts?u=${tag}-${Date.now()}`)
  await store.loadMe()
  await store.loadWallets()
  const review = () => store.run(() => store.api.put('/api/v1/workspace/reviewed', {}), 'Marked as reviewed.')
  const reviewedAt = async () => (await w.call('GET', '/api/v1/me', {headers: {'cf-access-jwt-assertion': await w.operatorJwt(ALICE)}})).body.workspace.register_reviewed_at
  return {w, b, store, s: store.state, review, reviewedAt}
}
const noClaim = s => assert.doesNotMatch(`${s.error} ${s.uncertainText} ${s.status}`, /Nothing was changed/, 'never claims that nothing was changed')

test('U1. applied but answer lost: a failed re-check keeps it unresolved with the approved words, then a successful one resolves it', {skip: vueSkip}, async () => {
  const t = await setup('applied')
  t.b.net = m => m === 'PUT' ? 'lost' : 'ok'
  await t.review()
  assert.ok(await t.reviewedAt(), 'the server applied it')
  assert.equal(t.s.uncertain, true)
  assert.match(t.s.uncertainText, /may or may not have been applied/)
  t.b.net = () => 'down'
  await t.store.recheck()
  assert.deepEqual([t.s.uncertain, t.s.uncertainText, t.s.error], [true, APPROVED, ''])
  noClaim(t.s)
  t.b.net = () => 'ok'
  await t.store.recheck()
  assert.deepEqual([t.s.uncertain, t.s.uncertainText], [false, ''])
  assert.match(t.s.status, /Records read again/)
  assert.equal(t.b.sent.filter(r => r.startsWith('PUT')).length, 1, 'the change was sent once and never again')
})

test('U2. not applied (never sent): the same honest path; the server shows no change after recovery', {skip: vueSkip}, async () => {
  const t = await setup('unapplied')
  t.b.net = m => m === 'PUT' ? 'down' : 'ok'
  await t.review()
  assert.equal(await t.reviewedAt(), null, 'the server did not apply it')
  assert.equal(t.s.uncertain, true, 'the page cannot know that, so it says may or may not')
  t.b.net = () => 'ok'
  await t.store.recheck()
  assert.equal(t.s.uncertain, false)
})

test('U3. repeated failed re-checks stay unresolved, and nothing is resent', {skip: vueSkip}, async () => {
  const t = await setup('repeat')
  t.b.net = m => m === 'PUT' ? 'lost' : 'ok'
  await t.review()
  t.b.net = () => 'down'
  for (let i = 0; i < 3; i++) {
    await t.store.recheck()
    assert.deepEqual([t.s.uncertain, t.s.uncertainText], [true, APPROVED], `attempt ${i + 1}`)
    noClaim(t.s)
  }
  assert.equal(t.b.sent.filter(r => r.startsWith('PUT')).length, 1)
})

test('U4. while unresolved, any failed read says the records could not be checked, and a page change keeps the warning', {skip: vueSkip}, async () => {
  const t = await setup('reads')
  t.b.net = m => m === 'PUT' ? 'lost' : 'ok'
  await t.review()
  t.store.leavePage()
  assert.equal(t.s.uncertain, true, 'leaving the page settles nothing')
  t.b.net = () => 'down'
  await t.store.run(() => t.store.api.get('/api/v1/coverage'))
  assert.deepEqual([t.s.uncertainText, t.s.error], [APPROVED, ''])
  noClaim(t.s)
})

test('U5. a refused action while unresolved shows its own message and keeps the warning', {skip: vueSkip}, async () => {
  const t = await setup('refused')
  t.b.net = m => m === 'PUT' ? 'lost' : 'ok'
  await t.review()
  t.b.net = () => 'ok'
  await t.store.run(() => t.store.api.post('/api/v1/wallets', {address: 'not-an-address', label: 'x'}), 'Added.')
  assert.match(t.s.error, /Check the address/)
  assert.equal(t.s.uncertain, true)
})

test('U6. after a successful re-check, the page\'s own records failing to load makes the change unresolved again', {skip: vueSkip}, async () => {
  const t = await setup('verify')
  t.b.net = m => m === 'PUT' ? 'lost' : 'ok'
  await t.review()
  t.b.net = () => 'ok'
  await t.store.recheck()
  assert.equal(t.s.uncertain, false)
  t.b.net = () => 'down'
  await t.store.run(() => t.store.api.get('/api/v1/reserves'))
  assert.deepEqual([t.s.uncertain, t.s.uncertainText, t.s.status], [true, APPROVED, ''])
  noClaim(t.s)
})

test('U7. when the session ends while a change is unresolved, the ended page keeps a general notice and nothing private', {skip: vueSkip}, async () => {
  const t = await setup('ended')
  t.b.net = m => m === 'PUT' ? 'lost' : 'ok'
  await t.review()
  t.b.net = () => 'signed-out'
  await t.store.recheck()
  assert.equal(t.s.ended, 'signed_out')
  assert.equal(t.s.interruptedWrite, true, 'the ended page shows its "may or may not have been applied" notice')
  assert.deepEqual([t.s.me, t.s.wallets, t.s.uncertainText, t.s.error], [null, [], '', ''])
})

test('U7 (texts). the ended page\'s general notice says the change may or may not have been applied, and names nothing from the workspace', () => {
  assert.match(INTERRUPTED_TEXT, /may or may not have been applied/)
  for (const text of [INTERRUPTED_TEXT, ...ENDED_TEXT.signed_out.body]) assert.doesNotMatch(text, /wsp_|0x[0-9a-f]{6}|@/)
})

test('U8. the dashboard shows the unresolved warning and its check on every page, and only the re-check clears it', () => {
  const app = src('App.vue'), store = src('store.ts')
  assert.match(app, /<div v-if="state\.uncertain && screen === 'dashboard'"[^>]*>\s*<p>\{\{ state\.uncertainText \}\}<\/p>\s*<button class="btn mt-2" :disabled="state\.busy" @click="recheckRecords">Check the records<\/button>\s*<\/div>/, 'the warning and its check, together')
  assert.equal(store.match(/uncertain: false/g)?.length, 3, 'cleared only at start, by a successful re-check and when the session ends')
  assert.doesNotMatch(store, /setTimeout|setInterval/, 'nothing is retried')
})
