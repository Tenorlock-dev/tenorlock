// P7 dashboard logic: the API client, exact amounts, the explanation model, receipt
// comparison and import resolutions. Plain TypeScript with no Vue import, so no dependency is needed.
// The explanation runs on real assessment bodies from the app, not hand-written ones.
import test from 'node:test'
import assert from 'node:assert/strict'
import { ALICE } from './app-world.mjs'
import { agentWorld, usdg } from './agent-world.mjs'
import { ApiError, createApi, messageFor } from '../app/src/lib/api.ts'
import { show, toBaseUnits } from '../app/src/lib/amounts.ts'
import { explain, compareReplay } from '../app/src/lib/explain.ts'
import { resolutions, importBody, allowedDecisions } from '../app/src/lib/imports.ts'

test('D1. the API client sends writes as JSON with the CSRF header, and maps errors to plain language', async () => {
  const seen = []
  const api = createApi(async (path, init) => {
    seen.push({path, init})
    if (path === '/conflict') return new Response(JSON.stringify({error: 'conflict', reason: 'stale_revision', field: 'expected_revision'}), {status: 409})
    if (path === '/access') return new Response('<html>Access login</html>', {status: 302})
    if (path === '/down') throw new TypeError('offline')
    return new Response(JSON.stringify({ok: true}))
  })
  assert.deepEqual(await api.post('/x', {a: 1}), {ok: true})
  assert.deepEqual([seen[0].init.method, seen[0].init.headers['x-tenorlock-request'], seen[0].init.headers['content-type'], seen[0].init.body, seen[0].init.credentials],
    ['POST', '1', 'application/json', '{"a":1}', 'same-origin'])
  await api.get('/y')
  assert.equal(seen[1].init.headers['x-tenorlock-request'], undefined, 'reads carry no write header')
  const failure = await api.put('/conflict', {}).catch(e => e)
  assert.ok(failure instanceof ApiError)
  assert.deepEqual([failure.status, failure.reason], [409, 'stale_revision'])
  assert.match(messageFor(failure), /changed this record since you loaded it/)
  const edge = await api.get('/access').catch(e => e)
  assert.deepEqual([edge.status, edge.code], [401, 'unauthenticated'], 'an edge redirect is a refused sign-in, never shown as data')
  assert.match(messageFor(await api.get('/down').catch(e => e)), /could not be reached. Nothing was changed/)
  assert.equal(messageFor(new ApiError(400, 'invalid_request', null, 'label')), 'Check the label (up to 120 characters).')
  assert.equal(messageFor(new ApiError(400, 'invalid_request', null, 'something_new')), 'Check the field "something_new".')
})

test('D2. amounts are exact both ways, and bad input is explained, never rounded', () => {
  assert.deepEqual(toBaseUnits('1250.5', 'USDG'), {ok: true, value: '1250500000'})
  assert.deepEqual(toBaseUnits(' 0.000001 ', 'USDG'), {ok: true, value: '1'})
  assert.deepEqual(toBaseUnits('0.000000000000000001', 'ETH'), {ok: true, value: '1'})
  assert.match(toBaseUnits('1.0000001', 'USDG').message, /6 decimal places at most/)
  assert.match(toBaseUnits('1,250', 'USDG').message, /without thousands separators/)
  assert.match(toBaseUnits('-5', 'USDG').message, /without a sign/)
  assert.match(toBaseUnits('1e6', 'USDG').message, /without an exponent/)
  assert.equal(show('1234567890123', 'USDG'), '1,234,567.890123 USDG')
  assert.equal(show('46586686170000001', 'ETH'), '0.046586686170000001 ETH')
  assert.equal(show(null, 'USDG'), 'Unknown', 'missing is never zero')
})

test('D3. the explanation shows every deduction, the reserve, the result and every assumption', async () => {
  const {w, a} = await agentWorld()
  const r = await w.as(ALICE, 'GET', `/api/v1/assess?wallet=${a.wallet}&asset=USDG&proposal=${usdg(800)}`)
  assert.equal(r.status, 200)
  const m = explain(r.body)
  assert.equal(m.headline, 'The proposal of 800 USDG does not fit. It is short by 25 USDG.')
  assert.equal(m.tone, 'short')
  assert.deepEqual(m.lines.map(l => [l.sign, l.label.split(' ')[0], l.amount]), [
    ['', 'Observed', '1,000 USDG'], ['−', 'Obligation', '125 USDG'], ['−', 'Reserve', '100 USDG'], ['=', 'Available', '775 USDG'],
    ['−', 'Proposal', '800 USDG'], ['=', 'Shortfall', '25 USDG']])
  assert.equal(m.excluded.length, 1)
  assert.match(m.excluded[0], /already funded in escrow/)
  const facts = Object.fromEntries(m.facts.map(f => [f.term, f.detail]))
  assert.match(facts.Ownership, /^Unverified/)
  assert.match(facts.Freshness, /^Current/)
  assert.match(facts.Finality, /^(Soft|Posted|Final)/)
  assert.match(facts.Observation, /^Block \d+ at /)
  assert.match(facts.Coverage, /^Operator-declared/)
  assert.equal(m.executionAuthorized, false)
  // Without a proposal, the result is what is available.
  const plain = explain((await w.as(ALICE, 'GET', `/api/v1/assess?wallet=${a.wallet}&asset=USDG`)).body)
  assert.equal(plain.headline, '775 USDG available after obligations and the reserve.')
  assert.equal(plain.lines.length, 4)
})

test('D4. an unavailable result says why and shows Unknown, never a computed figure', async () => {
  const {w, other} = await agentWorld()
  const r = await w.as(ALICE, 'GET', `/api/v1/assess?wallet=${other}&asset=USDG`)   // no reserve set for this wallet
  const m = explain(r.body)
  assert.equal(m.tone, 'unknown')
  assert.match(m.headline, /^No result/)
  assert.deepEqual(m.lines.filter(l => l.label === 'Available').map(l => l.amount), ['Unknown'])
  assert.match(m.facts.find(f => f.term === 'Reliability').detail, /No reserve is set/)
})

test('D5. replay comparison: the operator\'s replay of a receipt matches field by field', async () => {
  const {w, a} = await agentWorld()
  const original = (await w.as(ALICE, 'GET', `/api/v1/assess?wallet=${a.wallet}&asset=USDG&proposal=${usdg(1)}`)).body
  const replay = await w.as(ALICE, 'POST', '/api/v1/assess/replay', {receipt: original.replay_receipt})
  assert.deepEqual(compareReplay(original, replay.body.replayed), {same: true, differences: []})
  assert.deepEqual(compareReplay(original, {...replay.body.replayed, available: '1'}).differences, ['available'])
})

test('D6. import resolutions: every conflict needs an allowed decision, and reopening needs a reason', () => {
  const rows = [{row_no: 1, action: 'create'}, {row_no: 2, action: 'conflict', reason: 'edited_since_import'},
    {row_no: 3, action: 'conflict', reason: 'identity_changed'}, {row_no: 4, action: 'conflict', reason: 'reason_required'}]
  assert.deepEqual(resolutions(rows, {}), {ok: false, missing: [2, 3, 4]})
  const choices = {2: {decision: 'take_import', reason: ''}, 3: {decision: 'take_import', reason: ''}, 4: {decision: 'take_import', reason: ' '}}
  assert.deepEqual(resolutions(rows, choices), {ok: false, missing: [3, 4]}, 'identity changes keep the register; a reopen needs a reason')
  assert.deepEqual(allowedDecisions(rows[2]), ['keep_register'])
  const fixed = {...choices, 3: {decision: 'keep_register', reason: ''}, 4: {decision: 'take_import', reason: 'Invoice disputed'}}
  assert.deepEqual(resolutions(rows, fixed), {ok: true, value: [{row_no: 2, decision: 'take_import'}, {row_no: 3, decision: 'keep_register'},
    {row_no: 4, decision: 'take_import', reason: 'Invoice disputed'}]})
  assert.deepEqual(JSON.parse(importBody('a,b\n', 'csv', ' acme-ap ')), {format: 'csv', namespace: 'acme-ap', chain_id: 46630, content: 'a,b\n'})
  assert.equal(importBody('{"x":1}', 'json', 'ignored'), '{"x":1}', 'a JSON file is sent exactly as chosen')
})

// Found in the P7 browser check: at 375 px the obligations table ran off the screen with no way to scroll to it,
// and the skip link set the hash to #main, which the hash router read as "no view" and switched to Explain.
test('D7 dashboard: every table scrolls in a named region, and the skip link keeps the current view', async () => {
  const { readFileSync, readdirSync } = await import('node:fs')
  const dir = new URL('../app/src/views/', import.meta.url)
  const names = []
  for (const file of readdirSync(dir).filter(f => f.endsWith('.vue'))) {
    const src = readFileSync(new URL(file, dir), 'utf8')
    for (const m of src.matchAll(/<table\b/g)) {
      const line = src.slice(src.lastIndexOf('\n', m.index) + 1, m.index)
      // A fixed name, or one per item (a table repeated in a list) built from a fixed "… table for " and the item's name.
      assert.match(line, /class="scroll[^"]*" tabindex="0" role="region" (aria-label="[^"]+ table"|:aria-label="'[^"']+ table for ' \+ [^"]+")>$/, `${file}: table outside a scroll region`)
      names.push(/aria-label="([^"]+)"/.exec(line)[1])
    }
  }
  assert.ok(names.length >= 6)
  assert.equal(new Set(names).size, names.length, 'region names are unique')
  const app = readFileSync(new URL('../app/src/App.vue', import.meta.url), 'utf8')
  assert.match(app, /<a href="#main" @click\.prevent="skipToMain"/)
  assert.match(app, /<main id="main" tabindex="-1"/)
})
