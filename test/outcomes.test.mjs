// What the dashboard says after a balance refresh and after a change whose answer was lost. A finished refresh
// request is not a read balance: success is claimed per asset, only from that asset's own observation. A change that
// got no definite answer is reported as possibly applied, never as "nothing was changed", and is never sent again;
// a workspace deletion is confirmed only by its own answer, never by a later refused sign-in.
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { ALICE, ORIGIN, T0, world } from './app-world.mjs'
import { fakeRpc } from './chain-fixtures.mjs'
import { ApiError, createApi, messageFor } from '../app/src/lib/api.ts'
import { refreshOutcome } from '../app/src/lib/onboarding.ts'
import { classify, uncertainWriteText } from '../app/src/lib/pending.ts'
import { ASSET_CHOICES } from '../app/src/lib/amounts.ts'
import { DELETION_UNCONFIRMED_TEXT, ENDED_TEXT, endLife, fromWrite, guardApi, newLife } from '../app/src/lib/session.ts'

const ETH = 'eip155:46630/slip44:60'
const USDG_ID = ASSET_CHOICES.find(a => a.symbol === 'USDG').id
const A1 = '0x1111111111111111111111111111111111111111'
const symbolOf = id => ASSET_CHOICES.find(a => a.id === id)?.symbol ?? id
const src = path => readFileSync(new URL(`../app/src/${path}`, import.meta.url), 'utf8')
const NOTHING = /nothing (was|has been)? ?changed/i

function chainWorld(state = {}) {
  const w = world()
  const rpc = fakeRpc({headTime: Math.floor(T0 / 1000), state})
  rpc.state.balances.set(A1, {eth: 3n * 10n ** 18n, usdg: 1_000_000_000n})
  w.env.CHAIN_RPC_URL = 'http://127.0.0.1:8792/'
  Object.assign(w.deps, {chainFetch: rpc.fetch, sleep: async () => {}, random: () => 0, cache: null})
  const tick = ms => { w.advance(ms); rpc.state.headTime = Math.floor(w.now / 1000); rpc.state.head += BigInt(Math.round(ms / 250)) }
  return {w, rpc, tick}
}
async function wallet(w) {
  await w.as(ALICE, 'GET', '/api/v1/me')
  return (await w.as(ALICE, 'POST', '/api/v1/wallets', {address: A1, label: 'Synthetic treasury'})).body.id
}
const observe = async (w, id) => (await w.as(ALICE, 'POST', `/api/v1/wallets/item/observe?id=${id}`, {})).body
const per = o => Object.fromEntries(o.assets.map(a => [a.symbol, a.outcome]))

test('R1 a complete read claims success for each asset read', async () => {
  const {w} = chainWorld()
  const o = refreshOutcome(await observe(w, await wallet(w)), symbolOf)
  assert.deepEqual([o.kind, o.tone, per(o)], ['complete', 'success', {ETH: 'read', USDG: 'read'}])
  assert.equal(o.text, 'Balances read from the chain: USDG and ETH.')   // in the API's order
})

test('R2 a partial read names what was read and what was not, and is not a success', async () => {
  const {w} = chainWorld({code: false})            // the USDG contract has no code: USDG is refused, ETH reads
  const r = await observe(w, await wallet(w))
  assert.equal(r.refreshed, true, 'the request finished and stored a read')
  const o = refreshOutcome(r, symbolOf)
  assert.deepEqual([o.kind, o.tone, per(o)], ['partial', 'warning', {ETH: 'read', USDG: 'not_read'}])
  assert.equal(o.text, 'Only part of the balances was read. USDG: refused: the asset contract did not match. ETH: read. No balance is assumed for the rest.')
})

test('R3 a read that returned no balance at all is a failure, even though `refreshed` is true', async () => {
  for (const [label, setup, pattern] of [
    ['chain unreachable', ({w}) => { w.deps.chainFetch = async () => { throw new TypeError('fixture chain down') } }, /not read: the chain could not be reached/],
    ['another chain', ({rpc}) => { rpc.state.chainId = '0x1217' }, /refused: the RPC answered for another chain/]]) {
    const c = chainWorld()
    const id = await wallet(c.w)
    setup(c)
    const r = await observe(c.w, id)
    assert.equal(r.refreshed, true, label)
    const o = refreshOutcome(r, symbolOf)
    assert.deepEqual([o.kind, o.tone, per(o)], ['failed', 'warning', {ETH: 'not_read', USDG: 'not_read'}], label)
    assert.match(o.text, /^No balance was read\./, label)
    assert.match(o.text, pattern, label)
    assert.doesNotMatch(o.text, /read from the chain/, label)
    for (const ob of r.observations) assert.equal(ob.amount, null, `${label}: an unread balance is null, never zero`)
  }
})

test('R4 an asset left out of the read is not reported as read, and skipped reads say no new read was made', async () => {
  const {w, tick} = chainWorld()
  const id = await wallet(w)
  await observe(w, id)
  w.env.LEDGER.raw.prepare('UPDATE assets SET verification_status = \'mismatch\' WHERE asset_id = ?').run(USDG_ID)
  tick(61_000)
  const o = refreshOutcome(await observe(w, id), symbolOf)
  assert.deepEqual([o.kind, per(o)], ['partial', {ETH: 'read', USDG: 'not_attempted'}])
  assert.match(o.text, /USDG: not part of this read/)
  // Asked again at once: the minimum age applies and nothing new is read.
  const again = refreshOutcome(await observe(w, id), symbolOf)
  assert.deepEqual([again.kind, again.tone], ['skipped', 'info'])
  assert.match(again.text, /^No new read: the last read was under 60 s ago/)
  assert.deepEqual(again.assets.map(a => a.outcome), ['not_attempted', 'not_attempted'])
  // Every asset disabled, and chain reads off: warnings, no figure assumed.
  w.env.LEDGER.raw.prepare('UPDATE assets SET verification_status = \'mismatch\'').run()
  tick(61_000)
  const none = refreshOutcome(await observe(w, id), symbolOf)
  assert.deepEqual([none.kind, none.tone], ['skipped', 'warning'])
  assert.match(none.text, /every asset is disabled.*None is assumed/)
  const off = world()
  const offId = await wallet(off)
  const disabled = refreshOutcome(await observe(off, offId), symbolOf)
  assert.deepEqual([disabled.kind, disabled.tone, disabled.assets], ['skipped', 'warning', []])
  assert.match(disabled.text, /chain reads are off.*None is assumed/)
})

test('R5 an answer of any other shape claims nothing', () => {
  for (const bad of [null, {}, {refreshed: 'yes', observations: []}, {refreshed: true}, {refreshed: true, observations: [{asset_id: ETH}]},
    {refreshed: true, observations: []}, {refreshed: false, observations: 'none'}]) {
    const o = refreshOutcome(bad, symbolOf)
    assert.deepEqual([o.kind, o.tone], ['unknown', 'warning'], JSON.stringify(bad))
    assert.match(o.text, /did not show whether any balance was read\. No balance is assumed/)
  }
  const unknownReason = refreshOutcome({refreshed: false, skipped_reason: 'something_new', observations: []}, symbolOf)
  assert.equal(unknownReason.text, 'No new read was made. None is assumed.')
  for (const reason of ['min_age', 'reads_disabled', 'assets_disabled', 'concurrent', 'rpc_budget'])
    assert.doesNotMatch(refreshOutcome({refreshed: false, skipped_reason: reason, observations: []}, symbolOf).text, /_|\u2014/, reason)
})

test('K1 which failures leave a change in doubt: never "nothing was changed" unless the API refused before changing anything', () => {
  const uncertain = [new ApiError(0, 'network'), new ApiError(500, 'internal_error'), new ApiError(503, 'storage_unavailable'),
    new ApiError(503, 'chain_unavailable'), new ApiError(200, 'unexpected_response'), new ApiError(502, 'unexpected_response'), new TypeError('x')]
  for (const e of uncertain) {
    const text = uncertainWriteText(e)
    assert.ok(text, `${e.code ?? e.message} is uncertain`)
    assert.match(text, /may or may not have been applied\. It has not been sent again\. Check the records before trying again/)
    assert.doesNotMatch(text, NOTHING)
  }
  assert.match(uncertainWriteText(new ApiError(0, 'network')), /^The connection was lost/)
  // Refusals: the change was not made, so the plain message stands (and for these it is true).
  for (const e of [new ApiError(503, 'auth_unavailable'), new ApiError(409, 'conflict', 'stale_revision'), new ApiError(400, 'invalid_request'),
    new ApiError(403, 'forbidden_scope'), new ApiError(429, 'rate_limited'), new ApiError(401, 'unauthenticated')])
    assert.equal(uncertainWriteText(e), null, e.code)
  assert.deepEqual(classify(new ApiError(503, 'auth_unavailable')), {kind: 'failed', message: messageFor(new ApiError(503, 'auth_unavailable'))})
  assert.equal(classify(new ApiError(503, 'storage_unavailable')).kind, 'uncertain')
})

// The browser's fetch, answered by the real API; `lose` makes the server apply a request and the browser then lose
// its answer, as when the connection drops after the request arrived.
function lossy(w) {
  const lose = {match: () => false}
  const fetchFn = async (path, init) => {
    const headers = {...init.headers, 'cf-access-jwt-assertion': await w.operatorJwt(ALICE)}
    if (init.method !== 'GET') headers.origin = ORIGIN
    const r = await w.call(init.method, path, {headers, raw: init.body})
    if (lose.match(init.method, path)) throw new TypeError('connection reset after the server answered ' + r.status)
    return new Response(JSON.stringify(r.body), {status: r.status, headers: {'content-type': 'application/json'}})
  }
  const life = newLife()
  return {lose, life, api: guardApi(createApi(fetchFn), life, (reason, others) => endLife(life, reason, others))}
}

test('K2 every form change applied by the server with its answer lost is reported as possibly applied', async () => {
  const w = world()
  const c = lossy(w)
  await c.api.get('/api/v1/me')
  const id = (await c.api.post('/api/v1/wallets', {address: A1, label: 'Synthetic treasury'})).id
  const agent = (await c.api.post('/api/v1/agents', {name: 'Kept', expires_at: '2027-01-30T00:00:00Z'})).agent.id
  const steps = [
    ['add wallet', () => c.api.post('/api/v1/wallets', {address: '0x2222222222222222222222222222222222222222', label: 'Second'}),
      async () => (await c.api.get('/api/v1/wallets')).wallets.length === 2],
    ['save reserve', () => c.api.put(`/api/v1/reserves/item?wallet=${id}&asset=USDG`, {amount: '0'}),
      async () => (await c.api.get('/api/v1/reserves')).reserves.some(r => r.wallet_id === id && r.status === 'set')],
    ['record obligation', () => c.api.post('/api/v1/obligations', {wallet_id: id, asset_id: 'USDG', category: 'debt', funding: 'unfunded',
      outstanding: '5000000', due_at: '2026-12-24', label: 'Synthetic invoice'}),
      async () => (await c.api.get('/api/v1/obligations')).obligations.length === 1],
    ['create agent', () => c.api.post('/api/v1/agents', {name: 'Lost token', expires_at: '2027-01-30T00:00:00Z'}),
      async () => (await c.api.get('/api/v1/agents')).agents.length === 2],
    ['save grants', () => c.api.put(`/api/v1/agents/item/grants?id=${agent}`, {grants: [{kind: 'tool', value: 'get_balances'}]}),
      async () => (await c.api.get('/api/v1/agents')).agents.find(a => a.id === agent).grants.length === 1],
    ['mark reviewed', () => c.api.put('/api/v1/workspace/reviewed', {}),
      async () => (await c.api.get('/api/v1/me')).workspace.register_reviewed_at !== null],
    ['preview import', () => c.api.postText('/api/v1/imports', JSON.stringify({schema: 'tenorlock.obligations/v1', source: {namespace: 'ap'}, chain_id: 46630,
      obligations: [{source_id: 'inv-1', wallet: A1, asset: 'USDG', category: 'debt', funding: 'unfunded', status: 'open', outstanding: '1000000', due_at: '2026-12-25', label: 'Synthetic'}]})),
      async () => (await c.api.get('/api/v1/imports')).imports.length === 1],
    ['archive wallet', () => c.api.patch(`/api/v1/wallets/item?id=${id}`, {archived: true}),
      async () => (await c.api.get('/api/v1/wallets')).wallets.find(x => x.id === id).archived_at !== null]]
  for (const [label, send, applied] of steps) {
    c.lose.match = method => method !== 'GET'
    const error = await send().then(() => null, e => e)
    c.lose.match = () => false
    assert.ok(error instanceof ApiError && error.code === 'network', label)
    assert.equal(fromWrite(error), true, `${label}: known to come from a change`)
    assert.equal(await applied(), true, `${label}: the server did apply it`)
    const text = uncertainWriteText(error)
    assert.ok(text && !NOTHING.test(text), `${label}: never "nothing was changed"`)
  }
  assert.equal(c.life.ended, '', 'a lost answer does not end the session')
  // Reads and the read-only replay are not changes: their failures are not described as possibly applied.
  c.lose.match = () => true
  assert.equal(fromWrite(await c.api.get('/api/v1/wallets').catch(e => e)), false)
  assert.equal(fromWrite(await c.api.post('/api/v1/assess/replay', {receipt: 'x'}).catch(e => e)), false)
})

test('K3 a deletion whose answer was lost is not taken as done, and a later refused sign-in does not prove it', async () => {
  const w = world()
  const c = lossy(w)
  const me = await c.api.get('/api/v1/me')
  c.lose.match = method => method === 'POST'
  const error = await c.api.post('/api/v1/workspace/delete', {workspace_id: me.workspace.id}).catch(e => e)
  c.lose.match = () => false
  assert.ok(uncertainWriteText(error), 'the deletion is in doubt')
  const after = await c.api.get('/api/v1/me').catch(e => e)
  assert.equal(after.status, 401, 'the workspace was in fact deleted, and the sign-in is now refused')
  assert.equal(c.life.ended, 'signed_out', 'the session ends as signed out, not as deleted')
  assert.match(DELETION_UNCONFIRMED_TEXT, /never confirmed.*not known whether the workspace was deleted/)
  assert.doesNotMatch(DELETION_UNCONFIRMED_TEXT, /\u2014/)
  assert.equal(ENDED_TEXT.signed_out.title, 'You are signed out')
  // And the opposite case: the deletion did not reach the server; reading the workspace settles it.
  const w2 = world()
  const c2 = lossy(w2)
  const me2 = await c2.api.get('/api/v1/me')
  const failing = guardApi(createApi(async () => { throw new TypeError('offline') }), c2.life, () => {})
  assert.ok(uncertainWriteText(await failing.post('/api/v1/workspace/delete', {workspace_id: me2.workspace.id}).catch(e => e)))
  assert.equal((await c2.api.get('/api/v1/me')).workspace.id, me2.workspace.id, 'still there: not deleted')
})

test('K4 the dashboard is wired: uncertain changes in forms, the deletion check, no retry, no retention promise', () => {
  const store = src('store.ts'), app = src('App.vue'), ws = src('views/WorkspaceView.vue'), wallets = src('views/WalletsView.vue')
  assert.match(store, /const uncertain = fromWrite\(error\) \? uncertainWriteText\(error\) : null/)
  assert.equal(store.match(/endSession\('deleted'/g)?.length, 1, 'only a confirmed deletion answer ends the session as deleted')
  assert.match(store, /else \{ state\.deletionUncertain = true; state\.error = DELETION_UNCERTAIN \}/)
  assert.doesNotMatch(store, /setTimeout|setInterval/, 'nothing is retried or polled')
  assert.match(app, /<div v-if="state\.uncertain && screen === 'dashboard'"[^>]*>\s*<p>\{\{ state\.uncertainText \}\}<\/p>\s*<button class="btn mt-2" :disabled="state\.busy" @click="recheckRecords">Check the records<\/button>\s*<\/div>/)
  assert.match(app, /state\.deletionUncertain && screen !== 'deleted'/)
  assert.match(ws, /:disabled="state\.busy \|\| state\.deletionUncertain">Delete workspace/, 'no second deletion until it is checked')
  assert.match(ws, /@click="checkDeletion">Check whether it was deleted/)
  for (const file of ['views/WorkspaceView.vue', 'lib/session.ts', 'App.vue'])
    assert.doesNotMatch(src(file), /7-day|seven-day|database history/i, `${file}: no fixed retention promise`)
  assert.doesNotMatch(wallets, /refreshText|Balances read from the chain/, 'the Wallets view claims success only through refreshOutcome')
  assert.match(wallets, /const o = refreshOutcome\(r, symbolOf\)/)
})
