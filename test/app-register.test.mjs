// P5 register, imports, assessment and replay. Synthetic workspaces and synthetic
// financial data only. Observations are inserted directly, because the chain reader is P6.
import test from 'node:test'
import assert from 'node:assert/strict'
import { ALICE, BOB, USDG, T0, RECEIPT_KEYS_ROTATED, world, jittered, newAgent } from './app-world.mjs'
import { WORKSPACE_TABLES } from '../src/app/store.ts'
import { signReceipt } from '../src/app/receipt.ts'

const ETH = 'eip155:46630/slip44:60'
const A1 = '0x1111111111111111111111111111111111111111'
const A2 = '0x2222222222222222222222222222222222222222'
const usdg = (human) => String(BigInt(Math.round(human * 100)) * 10_000n)   // 6 decimals, synthetic amounts

async function signIn(w, who = ALICE, addresses = [A1]) {
  const me = await w.as(who, 'GET', '/api/v1/me')
  assert.equal(me.status, 200)
  const wallets = []
  for (const address of addresses) {
    const r = await w.as(who, 'POST', '/api/v1/wallets', {address, label: 'Synthetic ' + address.slice(2, 6)})
    assert.equal(r.status, 200, JSON.stringify(r.body))
    wallets.push(r.body.id)
  }
  return {workspace: me.body.workspace.id, wallets, wallet: wallets[0]}
}
const create = async (w, wallet, extra = {}, who = ALICE) => {
  const r = await w.as(who, 'POST', '/api/v1/obligations', {wallet_id: wallet, asset_id: 'USDG', category: 'debt', funding: 'unfunded',
    outstanding: usdg(100), due_at: '2026-12-20', label: 'Synthetic invoice', ...extra})
  assert.equal(r.status, 201, JSON.stringify(r.body))
  return r.body
}
const observe = (w, s, wallet, {amount = usdg(1000), status = 'ok', blockTime = '2026-12-18T11:59:58Z', asset = USDG} = {}) => {
  const id = 'obs_' + crypto.randomUUID().replaceAll('-', '')
  w.env.LEDGER.raw.prepare(`INSERT INTO observations (workspace_id, id, wallet_id, asset_id, status, amount, block_number, block_hash, block_time, observed_at, finality, source_id)
    VALUES (?, ?, ?, ?, ?, ?, '123', '0xabc', ?, ?, 'soft', 'synthetic_fixture')`).run(s.workspace, id, wallet, asset, status, status === 'ok' ? amount : null,
    status === 'ok' ? blockTime : null, new Date(w.now).toISOString().slice(0, 19) + 'Z')
  return id
}
const row = (source_id, extra = {}) => ({source_id, wallet: A1, asset: 'USDG', category: 'debt', funding: 'unfunded', status: 'open',
  outstanding: '120.00', due_at: '2026-12-25', label: 'Synthetic GPU invoice ' + source_id, counterparty: 'Example Compute', ...extra})
const file = (rows, namespace = 'acme-ap') => ({schema: 'tenorlock.obligations/v1', source: {namespace}, chain_id: 46630, obligations: rows})
const preview = async (w, doc, who = ALICE) => w.as(who, 'POST', '/api/v1/imports', doc)
const apply = async (w, batch, resolutions = [], who = ALICE, extra = {}) => w.as(who, 'POST', `/api/v1/imports/item/apply?id=${batch.id}`,
  {content_sha256: batch.content_sha256, base_ledger_version: batch.base_ledger_version, resolutions, ...extra})
const toCsv = (rows) => {
  const cols = ['source_id', 'wallet', 'asset', 'category', 'funding', 'status', 'outstanding', 'escrow_funded_amount', 'due_at', 'label', 'counterparty']
  const cell = v => v === undefined || v === null ? '' : /[",\n]/.test(v) ? `"${String(v).replaceAll('"', '""')}"` : String(v)
  return [cols.join(','), ...rows.map(r => cols.map(c => cell(r[c])).join(','))].join('\r\n') + '\r\n'
}
const csv = (rows, namespace = 'acme-ap') => ({format: 'csv', namespace, chain_id: 46630, content: toCsv(rows)})
const count = (w, sql, ...args) => w.env.LEDGER.raw.prepare(sql).get(...args).n

// ---- Obligations and transitions ------------------------------------------------------------------

test('R1. manual create, read with revisions, list; amounts are atomic and the state is kept in each revision', async () => {
  const w = world()
  const s = await signIn(w)
  const o = await create(w, s.wallet, {counterparty: 'Example Compute'})
  assert.deepEqual([o.status, o.revision, o.source_kind, o.source_ns, o.source_id, o.outstanding, o.due_at], ['open', 1, 'manual', 'manual', o.id, '100000000', '2026-12-20T23:59:59Z'])
  assert.deepEqual(o.revisions.map(r => [r.revision, r.kind, r.fields.outstanding]), [[1, 'create', '100000000']])
  assert.equal((await w.as(ALICE, 'GET', '/api/v1/obligations')).body.obligations.length, 1)
  for (const [field, value] of [['outstanding', '100.5'], ['outstanding', '0'], ['due_at', undefined], ['due_at', '2026-12-20T10:00:00'], ['asset_id', 'DOGE'],
    ['funding', 'escrow_funded'], ['label', 'x'.repeat(121)], ['status', 'open']]) {
    const r = await w.as(ALICE, 'POST', '/api/v1/obligations', {wallet_id: s.wallet, asset_id: 'USDG', category: 'debt', funding: 'unfunded',
      outstanding: usdg(1), due_at: '2026-12-20', label: 'x', [field]: value})
    assert.equal(r.status, 400, `${field}=${value}: ${JSON.stringify(r.body)}`)
  }
})

test('R2. amendments: partial payment, category change keeps the identity, amend; each marks the row edited', async () => {
  const w = world()
  const s = await signIn(w)
  const o = await create(w, s.wallet, {category: 'promise'})
  const v0 = (await w.as(ALICE, 'GET', '/api/v1/me')).body.workspace.ledger_version
  let r = await w.as(ALICE, 'PATCH', `/api/v1/obligations/item?id=${o.id}`, {expected_revision: 1, outstanding: usdg(60)})
  assert.equal(r.status, 200, JSON.stringify(r.body))
  r = await w.as(ALICE, 'PATCH', `/api/v1/obligations/item?id=${o.id}`, {expected_revision: 2, category: 'debt'})
  r = await w.as(ALICE, 'PATCH', `/api/v1/obligations/item?id=${o.id}`, {expected_revision: 3, due_at: '2026-12-31', label: 'Renamed'})
  assert.deepEqual(r.body.revisions.map(x => x.kind), ['create', 'partial_payment', 'category_change', 'amend'])
  assert.deepEqual([r.body.id, r.body.category, r.body.outstanding, r.body.edited_since_import], [o.id, 'debt', usdg(60), true])
  assert.equal((await w.as(ALICE, 'GET', '/api/v1/me')).body.workspace.ledger_version, v0 + 3)
  for (const body of [{expected_revision: 4, wallet_id: s.wallet}, {expected_revision: 4, asset_id: 'ETH'}, {expected_revision: 4}, {outstanding: '1'}])
    assert.equal((await w.as(ALICE, 'PATCH', `/api/v1/obligations/item?id=${o.id}`, body)).status, 400, JSON.stringify(body))
  // Partly into escrow: 100 of 160 would be deducted once, never twice.
  r = await w.as(ALICE, 'PATCH', `/api/v1/obligations/item?id=${o.id}`, {expected_revision: 4, funding: 'partially_funded', escrow_funded_amount: usdg(20), outstanding: usdg(40)})
  assert.equal(r.status, 200, JSON.stringify(r.body))
  r = await w.as(ALICE, 'PATCH', `/api/v1/obligations/item?id=${o.id}`, {expected_revision: 5, funding: 'escrow_funded', escrow_funded_amount: usdg(60), outstanding: '0'})
  assert.deepEqual([r.status, r.body.funding, r.body.outstanding], [200, 'escrow_funded', '0'])
})

test('R3. a stale expected_revision is 409 stale_revision for amendments and transitions', async () => {
  const w = world()
  const s = await signIn(w)
  const o = await create(w, s.wallet)
  await w.as(ALICE, 'PATCH', `/api/v1/obligations/item?id=${o.id}`, {expected_revision: 1, label: 'Changed'})
  for (const [method, path, body] of [['PATCH', '', {expected_revision: 1, label: 'Again'}], ['POST', '/settle', {expected_revision: 1}], ['POST', '/cancel', {expected_revision: 1}]]) {
    const r = await w.as(ALICE, method, `/api/v1/obligations/item${path}?id=${o.id}`, body)
    assert.deepEqual([r.status, r.body.error, r.body.reason], [409, 'conflict', 'stale_revision'], path)
  }
})

test('R4. every invalid transition is rejected with 409 invalid_transition; reopen needs a reason', async () => {
  const w = world()
  const s = await signIn(w)
  const settled = await create(w, s.wallet), cancelled = await create(w, s.wallet), open = await create(w, s.wallet)
  assert.equal((await w.as(ALICE, 'POST', `/api/v1/obligations/item/settle?id=${settled.id}`, {expected_revision: 1})).body.status, 'settled')
  assert.equal((await w.as(ALICE, 'POST', `/api/v1/obligations/item/cancel?id=${cancelled.id}`, {expected_revision: 1})).body.status, 'cancelled')
  const invalid = [
    [settled.id, 'POST', '/settle', {expected_revision: 2}], [settled.id, 'POST', '/cancel', {expected_revision: 2}],
    [cancelled.id, 'POST', '/settle', {expected_revision: 2}], [cancelled.id, 'POST', '/cancel', {expected_revision: 2}],
    [open.id, 'POST', '/reopen', {expected_revision: 1, reason: 'not closed'}],
    [settled.id, 'PATCH', '', {expected_revision: 2, label: 'Edit after settle'}], [cancelled.id, 'PATCH', '', {expected_revision: 2, label: 'Edit after cancel'}]]
  for (const [id, method, path, body] of invalid) {
    const r = await w.as(ALICE, method, `/api/v1/obligations/item${path}?id=${id}`, body)
    assert.deepEqual([r.status, r.body.reason], [409, 'invalid_transition'], `${method} ${path} on ${id === open.id ? 'open' : id === settled.id ? 'settled' : 'cancelled'}`)
  }
  for (const reason of [undefined, '', '   '])
    assert.equal((await w.as(ALICE, 'POST', `/api/v1/obligations/item/reopen?id=${settled.id}`, {expected_revision: 2, reason})).status, 400)
  const reopened = await w.as(ALICE, 'POST', `/api/v1/obligations/item/reopen?id=${settled.id}`, {expected_revision: 2, reason: 'Payment bounced'})
  assert.deepEqual([reopened.body.status, reopened.body.revisions.at(-1).kind, reopened.body.revisions.at(-1).reason], ['open', 'reopen', 'Payment bounced'])
  assert.equal((await w.as(ALICE, 'POST', `/api/v1/obligations/item/reopen?id=${cancelled.id}`, {expected_revision: 2, reason: 'Cancelled by mistake'})).status, 200)
})

test('R5. another workspace\'s obligation, wallet or reserve is 404', async () => {
  const w = world()
  const a = await signIn(w, ALICE, [A1])
  const b = await signIn(w, BOB, [A2])
  const o = await create(w, a.wallet)
  assert.equal((await w.as(BOB, 'GET', `/api/v1/obligations/item?id=${o.id}`)).status, 404)
  assert.equal((await w.as(BOB, 'PATCH', `/api/v1/obligations/item?id=${o.id}`, {expected_revision: 1, label: 'Mine now'})).status, 404)
  assert.equal((await w.as(BOB, 'POST', `/api/v1/obligations/item/settle?id=${o.id}`, {expected_revision: 1})).status, 404)
  assert.equal((await w.as(BOB, 'POST', '/api/v1/obligations', {wallet_id: a.wallet, asset_id: 'USDG', category: 'debt', funding: 'unfunded', outstanding: '1', due_at: '2026-12-20', label: 'x'})).status, 404)
  assert.equal((await w.as(BOB, 'PUT', `/api/v1/reserves/item?wallet=${a.wallet}&asset=USDG`, {amount: '0'})).status, 404)
  assert.equal((await w.as(BOB, 'GET', `/api/v1/assess?wallet=${a.wallet}&asset=USDG`)).status, 404)
  assert.equal((await w.as(BOB, 'GET', '/api/v1/obligations')).body.obligations.length, 0)
  assert.ok(b.wallet)
})

// ---- Reserves ---------------------------------------------------------------------------------------

test('R6. reserves: unset is not_configured (never zero), 0 is valid, each change is a new revision', async () => {
  const w = world()
  const s = await signIn(w)
  let list = (await w.as(ALICE, 'GET', '/api/v1/reserves')).body.reserves
  assert.deepEqual(list.map(r => [r.asset_id, r.status, r.amount]), [[ETH, 'not_configured', null], [USDG, 'not_configured', null]])
  let r = await w.as(ALICE, 'PUT', `/api/v1/reserves/item?wallet=${s.wallet}&asset=USDG`, {amount: '0'})
  assert.deepEqual([r.status, r.body.amount, r.body.revision, r.body.asset_id], [200, '0', 1, USDG])
  r = await w.as(ALICE, 'PUT', `/api/v1/reserves/item?wallet=${s.wallet}&asset=${encodeURIComponent(USDG)}`, {amount: usdg(150), expected_revision: 1})
  assert.deepEqual([r.status, r.body.revision], [200, 2])
  r = await w.as(ALICE, 'PUT', `/api/v1/reserves/item?wallet=${s.wallet}&asset=USDG`, {amount: usdg(1), expected_revision: 1})
  assert.deepEqual([r.status, r.body.reason], [409, 'stale_revision'])
  for (const amount of ['-1', '1.5', '', '01', 1]) assert.equal((await w.as(ALICE, 'PUT', `/api/v1/reserves/item?wallet=${s.wallet}&asset=USDG`, {amount})).status, 400, String(amount))
  assert.equal((await w.as(ALICE, 'PUT', `/api/v1/reserves/item?wallet=${s.wallet}&asset=DOGE`, {amount: '1'})).status, 400)
  list = (await w.as(ALICE, 'GET', '/api/v1/reserves')).body.reserves
  assert.deepEqual(list.find(x => x.asset_id === USDG), {wallet_id: s.wallet, asset_id: USDG, status: 'set', amount: usdg(150), revision: 2, set_at: '2026-12-18T12:00:00Z'})
  assert.equal(count(w, 'SELECT count(*) n FROM reserves WHERE superseded_at IS NOT NULL'), 1)
})

// ---- Imports ----------------------------------------------------------------------------------------

test('I1. JSON and CSV parity: the same rows normalize identically and reach the same register', async () => {
  const rows = [row('inv-1'), row('inv-2', {label: 'Quoted, "comma" label', counterparty: undefined, outstanding: '0.000001', category: 'promise'}),
    row('inv-3', {funding: 'partially_funded', escrow_funded_amount: '20', outstanding: '100'}), row('inv-4', {due_at: '2026-12-31T09:30:00+02:00'}),
    row('bad-1', {outstanding: '1e6'}), row('bad-2', {due_at: undefined}), row('bad-3', {outstanding: '1,000'})]
  const results = []
  for (const doc of [file(rows), csv(rows)]) {
    const w = world()
    await signIn(w)
    const p = await preview(w, doc)
    assert.equal(p.status, 201, JSON.stringify(p.body))
    const a = await apply(w, p.body)
    assert.equal(a.status, 200, JSON.stringify(a.body))
    const register = (await w.as(ALICE, 'GET', '/api/v1/obligations')).body.obligations.map(({id, wallet_id, ...o}) => o).sort((a, b) => a.source_id < b.source_id ? -1 : 1)
    results.push({format: p.body.format, rows: p.body.rows.map(({normalized, action, reason, field, row_no, source_id}) => ({normalized, action, reason, field, row_no, source_id})),
      summary: p.body.summary, register})
  }
  assert.deepEqual([results[0].format, results[1].format], ['json', 'csv'])
  assert.deepEqual(results[0].rows, results[1].rows)
  assert.deepEqual(results[0].summary, results[1].summary)
  assert.deepEqual(results[0].register, results[1].register)
  assert.deepEqual(results[0].rows.map(r => r.reason ?? r.action), ['create', 'create', 'create', 'create', 'exponent_not_allowed', 'missing_due_date', 'ambiguous_separator'])
  assert.equal(results[0].summary.undated_rejections, 1)
  assert.deepEqual(results[0].register.map(o => [o.source_id, o.outstanding, o.due_at]),
    [['inv-1', '120000000', '2026-12-25T23:59:59Z'], ['inv-2', '1', '2026-12-25T23:59:59Z'], ['inv-3', '100000000', '2026-12-25T23:59:59Z'], ['inv-4', '120000000', '2026-12-31T07:30:00Z']])
})

test('I2. CSV structure: BOM, quotes, CRLF; a bad header, a stray quote or a short line rejects the file', async () => {
  const w = world()
  await signIn(w)
  const header = 'source_id,wallet,asset,category,funding,status,outstanding,due_at,label'
  const good = '﻿' + header + '\r\n' + `a-1,${A1},USDG,debt,unfunded,open,5,2026-12-25,"Line ""one"", synthetic"\r\n\r\n`
  const ok = await preview(w, {format: 'csv', namespace: 'csv-ns', chain_id: 46630, content: good})
  assert.deepEqual([ok.status, ok.body.rows[0].normalized.label, ok.body.rows[0].action], [201, 'Line "one", synthetic', 'create'])
  for (const [content, field] of [[header.replace('label', 'labels') + '\n', 'header'], [header + '\n' + `a-1,${A1},USDG,debt,unfunded,open,5,2026-12-25,"unterminated\n`, 'line:2'],
    [header + '\n' + `a-1,${A1},USDG\n`, 'line:2'], [header + '\n' + `a-1,${A1},USDG,debt,unfunded,open,5,2026-12-25,ab"c"\n`, 'line:2'], ['', 'header']]) {
    const r = await preview(w, {format: 'csv', namespace: 'csv-ns', chain_id: 46630, content})
    assert.deepEqual([r.status, r.body.field], [422, field], JSON.stringify(content.slice(-30)))
  }
  assert.equal((await preview(w, {format: 'csv', namespace: 'manual', chain_id: 46630, content: good})).status, 422)
  assert.equal((await preview(w, {format: 'csv', namespace: 'csv-ns', chain_id: 4663, content: good})).status, 422)
  assert.equal((await preview(w, {format: 'xml', namespace: 'csv-ns', chain_id: 46630, content: good})).status, 422)
})

test('I3. idempotent replay: the same content again is 409 already_applied and writes nothing', async () => {
  const w = world()
  await signIn(w)
  const doc = file([row('inv-1'), row('inv-2')])
  const p = await preview(w, doc)
  assert.equal((await apply(w, p.body)).status, 200)
  const before = [count(w, 'SELECT count(*) n FROM import_batches'), count(w, 'SELECT count(*) n FROM obligation_revisions'), count(w, 'SELECT count(*) n FROM audit_events')]
  const again = await preview(w, doc)
  assert.deepEqual([again.status, again.body.reason], [409, 'already_applied'])
  const twice = await apply(w, p.body)
  assert.deepEqual([twice.status, twice.body.reason], [409, 'already_applied'])
  assert.deepEqual([count(w, 'SELECT count(*) n FROM import_batches'), count(w, 'SELECT count(*) n FROM obligation_revisions'), count(w, 'SELECT count(*) n FROM audit_events')], before)
  // Two previews of one file: only the first apply lands.
  const doc2 = file([row('inv-9')], 'other-ns')
  const [p1, p2] = [await preview(w, doc2), await preview(w, doc2)]
  assert.equal((await apply(w, p1.body)).status, 200)
  assert.deepEqual([(await apply(w, p2.body, [], ALICE, {base_ledger_version: p2.body.base_ledger_version})).body.reason], ['already_applied'])
})

test('I4. each conflict type with each resolution', async () => {
  const w = world()
  const s = await signIn(w, ALICE, [A1, A2])
  const base = await preview(w, file([row('edited'), row('identity'), row('closed'), row('closed-2')]))
  assert.equal((await apply(w, base.body)).status, 200)
  const ids = Object.fromEntries((await w.as(ALICE, 'GET', '/api/v1/obligations')).body.obligations.map(o => [o.source_id, o.id]))
  await w.as(ALICE, 'PATCH', `/api/v1/obligations/item?id=${ids.edited}`, {expected_revision: 1, label: 'Edited by hand'})
  await w.as(ALICE, 'POST', `/api/v1/obligations/item/settle?id=${ids.closed}`, {expected_revision: 1})
  await w.as(ALICE, 'POST', `/api/v1/obligations/item/settle?id=${ids['closed-2']}`, {expected_revision: 1})
  const next = [row('edited', {outstanding: '130'}), row('identity', {wallet: A2}), row('closed'), row('closed-2', {status: 'cancelled'}), row('dup'), row('dup', {outstanding: '1'})]
  let p = await preview(w, file(next))
  const reasons = Object.fromEntries(p.body.rows.map(r => [r.row_no, [r.action, r.reason]]))
  // A file reopen (settled -> open) is reason_required: valid only with a reason, which a file cannot carry.
  assert.deepEqual(reasons, {1: ['conflict', 'edited_since_import'], 2: ['conflict', 'identity_changed'], 3: ['conflict', 'reason_required'],
    4: ['conflict', 'invalid_transition'], 5: ['conflict', 'duplicate_source_id'], 6: ['conflict', 'duplicate_source_id']})
  const keepAll = [1, 2, 3, 4, 5, 6].map(n => ({row_no: n, decision: 'keep_register'}))
  // Refused resolutions, each before anything is written.
  const refused = [
    [{row_no: 2, decision: 'take_import'}, 400, 'resolutions[1].decision'],       // identity fields never change
    [{row_no: 5, decision: 'take_import'}, 400, 'resolutions[4].decision'],       // a duplicate has no single import value
    [{row_no: 3, decision: 'take_import'}, 400, 'resolutions[2].reason'],         // reopen needs a reason
    [{row_no: 4, decision: 'take_import', reason: 'x'}, 409, 'resolutions[3].decision']]   // settled -> cancelled is never valid
  for (const [res, status, field] of refused) {
    const list = keepAll.map(k => k.row_no === res.row_no ? res : k)
    const r = await apply(w, p.body, list)
    assert.deepEqual([r.status, r.body.field], [status, field], JSON.stringify(res))
  }
  assert.equal((await apply(w, p.body, keepAll.slice(1))).status, 400, 'an unresolved conflict')
  assert.equal((await apply(w, p.body, [...keepAll, {row_no: 1, decision: 'keep_register'}])).status, 400, 'a row resolved twice')
  // keep_register everywhere: nothing changes, the edited flag stays.
  const kept = await apply(w, p.body, keepAll)
  assert.deepEqual([kept.status, kept.body.summary.applied.resolved_keep_register], [200, 6])
  const after = (await w.as(ALICE, 'GET', `/api/v1/obligations/item?id=${ids.edited}`)).body
  assert.deepEqual([after.label, after.edited_since_import, after.revision], ['Edited by hand', true, 2])
  assert.equal(count(w, "SELECT count(*) n FROM obligations WHERE source_id = 'dup'"), 0)
  // take_import where allowed: the edited row takes the file value and clears the flag; the settled row reopens with a reason.
  p = await preview(w, file(next.map(r => ({...r, counterparty: 'Example Compute 2'}))))
  const take = await apply(w, p.body, [{row_no: 1, decision: 'take_import', reason: 'Accounting is the source of truth'}, {row_no: 2, decision: 'keep_register'},
    {row_no: 3, decision: 'take_import', reason: 'Payment bounced'}, {row_no: 4, decision: 'keep_register'}, {row_no: 5, decision: 'keep_register'}, {row_no: 6, decision: 'keep_register'}])
  assert.equal(take.status, 200, JSON.stringify(take.body))
  const edited = (await w.as(ALICE, 'GET', `/api/v1/obligations/item?id=${ids.edited}`)).body
  assert.deepEqual([edited.outstanding, edited.edited_since_import, edited.revisions.at(-1).kind, edited.revisions.at(-1).reason],
    ['130000000', false, 'conflict_resolution', 'Accounting is the source of truth'])
  const closed = (await w.as(ALICE, 'GET', `/api/v1/obligations/item?id=${ids.closed}`)).body
  assert.deepEqual([closed.status, closed.revisions.at(-1).kind], ['open', 'conflict_resolution'])
  assert.equal((await w.as(ALICE, 'GET', `/api/v1/obligations/item?id=${ids.identity}`)).body.wallet_id, s.wallets[0])
  assert.deepEqual((await w.as(ALICE, 'GET', `/api/v1/imports/item?id=${p.body.id}`)).body.rows.map(r => r.resolution),
    ['take_import', 'keep_register', 'take_import', 'keep_register', 'keep_register', 'keep_register'])
  // An update of a row that was not edited by hand is a plain import_update.
  p = await preview(w, file([row('identity', {wallet: A1, label: 'Relabelled'})]))
  assert.deepEqual(p.body.rows.map(r => r.action), ['update', 'missing', 'missing', 'missing'])
})

test('I5. rows missing from a reimport are reported, never cancelled', async () => {
  const w = world()
  await signIn(w)
  assert.equal((await apply(w, (await preview(w, file([row('a'), row('b'), row('c')]))).body)).status, 200)
  const p = await preview(w, file([row('a')]))
  assert.deepEqual(p.body.rows.filter(r => r.action === 'missing').map(r => r.source_id), ['b', 'c'])
  assert.equal(p.body.summary.missing, 2)
  assert.equal((await apply(w, p.body)).status, 200)
  assert.deepEqual((await w.as(ALICE, 'GET', '/api/v1/obligations')).body.obligations.map(o => o.status), ['open', 'open', 'open'])
})

test('I6. the apply is atomic: an injected failure on the last statement leaves no partial state', async () => {
  const w = world()
  await signIn(w)
  await apply(w, (await preview(w, file([row('a')]))).body)
  await w.as(ALICE, 'PATCH', `/api/v1/obligations/item?id=${(await w.as(ALICE, 'GET', '/api/v1/obligations')).body.obligations[0].id}`, {expected_revision: 1, label: 'Hand edit'})
  const p = await preview(w, file([row('a', {outstanding: '7'}), row('b'), row('c')]))
  const tables = ['obligations', 'obligation_revisions', 'import_rows', 'import_batches', 'audit_events', 'write_guard']
  const snap = () => [...tables.map(t => count(w, `SELECT count(*) n FROM ${t}`)), w.env.LEDGER.raw.prepare('SELECT ledger_version v FROM workspaces').get().v,
    JSON.stringify(w.env.LEDGER.raw.prepare('SELECT * FROM obligations ORDER BY id').all()), w.env.LEDGER.raw.prepare('SELECT status FROM import_batches WHERE id = ?').get(p.body.id).status]
  const before = snap()
  const real = w.env.LEDGER
  w.env.LEDGER = Object.assign(Object.create(real), {async batch(list) {
    if (list.length >= 8) list = [...list.slice(0, -1), real.prepare('INSERT INTO audit_events (workspace_id, id) VALUES (NULL, NULL)')]   // the last statement fails
    return real.batch(list)
  }})
  const r = await apply(w, p.body, [{row_no: 1, decision: 'take_import', reason: 'x'}])
  assert.equal(r.status, 500)
  w.env.LEDGER = real
  assert.deepEqual(snap(), before)
  assert.equal((await apply(w, p.body, [{row_no: 1, decision: 'take_import', reason: 'x'}])).status, 200, 'the same apply then succeeds')
})

test('I7. 409 ledger_changed when the register moved after the preview, or the body names another version', async () => {
  const w = world()
  const s = await signIn(w)
  const p = await preview(w, file([row('a')]))
  assert.deepEqual((await apply(w, p.body, [], ALICE, {base_ledger_version: p.body.base_ledger_version + 1})).body.reason, 'ledger_changed')
  await create(w, s.wallet)
  const r = await apply(w, p.body)
  assert.deepEqual([r.status, r.body.reason], [409, 'ledger_changed'])
  assert.equal(count(w, "SELECT count(*) n FROM obligations WHERE source_ns = 'acme-ap'"), 0)
  assert.equal((await apply(w, p.body, [], ALICE, {content_sha256: '0'.repeat(64)})).status, 400)
  const fresh = await preview(w, file([row('a')]))
  assert.equal((await apply(w, fresh.body)).status, 200)
})

test('I8. previews expire after 24 hours; a discarded preview cannot be applied', async () => {
  const w = world()
  await signIn(w)
  const p = await preview(w, file([row('a')]))
  assert.equal(p.body.expires_at, '2026-12-19T12:00:00Z')
  const d = await preview(w, file([row('b')]))
  assert.equal((await w.as(ALICE, 'POST', `/api/v1/imports/item/discard?id=${d.body.id}`, {})).body.status, 'discarded')
  assert.deepEqual((await apply(w, d.body)).body.reason, 'preview_closed')
  assert.deepEqual((await w.as(ALICE, 'POST', `/api/v1/imports/item/discard?id=${d.body.id}`, {})).body.reason, 'preview_closed')
  w.advance(24 * 3600 * 1000)
  const r = await apply(w, p.body)
  assert.deepEqual([r.status, r.body.reason], [409, 'preview_expired'])
  const statuses = Object.fromEntries((await w.as(ALICE, 'GET', '/api/v1/imports')).body.imports.map(b => [b.id, b.status]))
  assert.deepEqual([statuses[p.body.id], statuses[d.body.id]], ['expired', 'discarded'])
  assert.equal((await w.as(BOB, 'GET', `/api/v1/imports/item?id=${p.body.id}`)).status, 404)
})

test('I9. a 500-row apply is one batch with a fixed number of statements', async () => {
  const w = world()
  await signIn(w)
  const rows = Array.from({length: 500}, (_, i) => row(`bulk-${String(i).padStart(3, '0')}`, {label: `Synthetic bulk ${i} `.padEnd(118, 'x').trim()}))
  const p = await preview(w, file(rows))
  assert.equal(p.status, 201, JSON.stringify(p.body).slice(0, 200))
  assert.equal(p.body.summary.create, 500)
  const real = w.env.LEDGER, calls = []
  w.env.LEDGER = Object.assign(Object.create(real), {
    async batch(list) { calls.push(['batch', list.length]); return real.batch(list) },
    prepare(sql) { const st = real.prepare(sql); const wrap = s => Object.assign(Object.create(s), {bind: (...v) => wrap(s.bind(...v)),
      first: (...a) => { calls.push(['first']); return s.first(...a) }, all: () => { calls.push(['all']); return s.all() }, run: () => { calls.push(['run']); return s.run() }}); return wrap(st) }})
  const started = performance.now()
  const r = await apply(w, p.body)
  const ms = performance.now() - started
  w.env.LEDGER = real
  assert.equal(r.status, 200)
  const writes = calls.filter(c => c[0] === 'batch' && c[1] >= 8)
  assert.deepEqual(writes, [['batch', 8]], JSON.stringify(calls))
  assert.equal(count(w, 'SELECT count(*) n FROM obligations'), 500)
  assert.equal(count(w, 'SELECT count(*) n FROM obligation_revisions'), 500)
  console.log(`# I9: 500-row apply, ${calls.length} D1 calls (${JSON.stringify(calls)}), ${ms.toFixed(1)} ms Node wall time (not Workers CPU)`)
})

test('I10. an import file over 500 rows or 256 KiB is refused before anything is stored', async () => {
  const w = world()
  await signIn(w)
  const r = await preview(w, file(Array.from({length: 501}, (_, i) => row(`r${i}`))))
  assert.equal(r.status, 413)
  const big = await preview(w, {format: 'csv', namespace: 'big', chain_id: 46630, content: 'x'.repeat(300_000)})
  assert.equal(big.status, 413)
  assert.equal(count(w, 'SELECT count(*) n FROM import_batches'), 0)
})

// ---- Assessment, schedule, coverage ----------------------------------------------------------------

test('A1. assessment: balance - obligations - reserve, with provenance, exclusions and a receipt', async () => {
  const w = world()
  const s = await signIn(w)
  const a = await create(w, s.wallet, {outstanding: usdg(300)})
  const b = await create(w, s.wallet, {outstanding: usdg(400)})
  const c = await create(w, s.wallet, {outstanding: usdg(50)})
  await w.as(ALICE, 'POST', `/api/v1/obligations/item/settle?id=${c.id}`, {expected_revision: 1})
  await create(w, s.wallet, {funding: 'escrow_funded', outstanding: '0', escrow_funded_amount: usdg(10)})
  await create(w, s.wallet, {asset_id: 'ETH', outstanding: '1000000000000000000'})   // another asset never mixes in
  await w.as(ALICE, 'PUT', `/api/v1/reserves/item?wallet=${s.wallet}&asset=USDG`, {amount: usdg(150)})
  const obs = observe(w, s, s.wallet)
  const r = await w.as(ALICE, 'GET', `/api/v1/assess?wallet=${s.wallet}&asset=USDG&proposal=${usdg(100)}`)
  assert.equal(r.status, 200, JSON.stringify(r.body))
  const x = r.body
  assert.deepEqual([x.balance, x.obligations, x.reserve, x.available, x.proposal, x.remaining, x.shortfall, x.arithmetic_result, x.reliability],
    [usdg(1000), usdg(700), usdg(150), usdg(150), usdg(100), usdg(50), '0', 'fits', 'determinate'])
  assert.deepEqual([x.address, x.ownership, x.observation.id, x.observation.source, x.freshness, x.execution_authorized], [A1, 'unverified', obs, 'synthetic_fixture', 'current', false])
  assert.deepEqual(x.included.map(i => i.id).sort(), [a.id, b.id].sort())
  assert.deepEqual(x.excluded.map(e => e.reason).sort(), ['escrow_funded', 'settled'])
  assert.match(x.replay_receipt, /^v1\.k1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{43}$/)
  assert.match(x.assessment_id, /^asm_[0-9a-f]{32}$/)
  const short = await w.as(ALICE, 'GET', `/api/v1/assess?wallet=${s.wallet}&asset=USDG&proposal=${usdg(200)}`)
  assert.deepEqual([short.status, short.body.arithmetic_result, short.body.shortfall], [200, 'shortfall', usdg(50)])   // a shortfall is not an error
  for (const q of ['wallet=x&asset=USDG', `wallet=${s.wallet}&asset=DOGE`, `wallet=${s.wallet}&asset=USDG&proposal=1.5`, `wallet=${s.wallet}`])
    assert.equal((await w.as(ALICE, 'GET', `/api/v1/assess?${q}`)).status, q.startsWith('wallet=x') ? 404 : 400, q)
})

test('A2. unknown stays unknown: no reserve, no observation, an unavailable read or pending conflicts', async () => {
  const w = world()
  const s = await signIn(w)
  await create(w, s.wallet)
  let x = (await w.as(ALICE, 'GET', `/api/v1/assess?wallet=${s.wallet}&asset=USDG`)).body
  assert.deepEqual([x.reliability, x.reasons, x.balance, x.reserve, x.available, x.arithmetic_result, x.freshness],
    ['unavailable', ['balance_unavailable', 'reserve_not_configured'], null, null, null, null, null])
  await w.as(ALICE, 'PUT', `/api/v1/reserves/item?wallet=${s.wallet}&asset=USDG`, {amount: '0'})
  observe(w, s, s.wallet, {status: 'unavailable'})
  w.advance(1000)
  x = (await w.as(ALICE, 'GET', `/api/v1/assess?wallet=${s.wallet}&asset=USDG`)).body
  assert.deepEqual([x.reliability, x.reasons, x.reserve], ['unavailable', ['balance_unavailable'], '0'])
  observe(w, s, s.wallet, {blockTime: '2026-12-18T11:40:00Z'})
  w.advance(1000)
  x = (await w.as(ALICE, 'GET', `/api/v1/assess?wallet=${s.wallet}&asset=USDG`)).body
  assert.deepEqual([x.reliability, x.reasons, x.freshness], ['indeterminate', ['balance_stale'], 'stale'])
  observe(w, s, s.wallet)
  await apply(w, (await preview(w, file([row('a')]))).body)
  await w.as(ALICE, 'PATCH', `/api/v1/obligations/item?id=${(await w.as(ALICE, 'GET', '/api/v1/obligations')).body.obligations.find(o => o.source_id === 'a').id}`, {expected_revision: 1, label: 'Hand'})
  await preview(w, file([row('a', {outstanding: '9'})]))
  x = (await w.as(ALICE, 'GET', `/api/v1/assess?wallet=${s.wallet}&asset=USDG`)).body
  assert.deepEqual([x.reliability, x.reasons, x.coverage_detail.pending_conflicts], ['indeterminate', ['pending_conflicts'], 1])
})

test('S1. schedule groups for 1, 7 and 30 days; any other window is 400', async () => {
  const w = world()
  const s = await signIn(w)
  await create(w, s.wallet, {outstanding: usdg(10), due_at: '2026-12-17'})            // overdue
  await create(w, s.wallet, {outstanding: usdg(20), due_at: '2026-12-19T12:00:00Z'})  // within 1 day (boundary included)
  await create(w, s.wallet, {outstanding: usdg(30), due_at: '2026-12-24'})            // within 7 days
  const escrow = await create(w, s.wallet, {funding: 'escrow_funded', outstanding: '0', escrow_funded_amount: usdg(5)})
  const g = d => w.as(ALICE, 'GET', `/api/v1/schedule?wallet=${s.wallet}&asset=USDG&days=${d}`)
  const one = (await g(1)).body, seven = (await g(7)).body
  assert.deepEqual([one.overdue, one.due_within_window, one.due_later, one.near_term, one.obligations], [usdg(10), usdg(20), usdg(30), usdg(30), usdg(60)])
  assert.deepEqual([seven.due_within_window, seven.due_later], [usdg(50), '0'])
  assert.deepEqual(one.rows.map(r => [r.outstanding, r.group]), [[usdg(10), 'overdue'], [usdg(20), 'due_within_window'], [usdg(30), 'due_later']])
  assert.equal(one.rows.some(r => r.id === escrow.id), false, 'escrow-funded rows are left out')
  assert.equal((await g(2)).status, 400)
})

test('C1. coverage: sources, pending previews and conflicts, exclusions, unknown freshness, never complete', async () => {
  const w = world()
  const s = await signIn(w)
  const m = await create(w, s.wallet)
  await w.as(ALICE, 'POST', `/api/v1/obligations/item/cancel?id=${m.id}`, {expected_revision: 1})
  await apply(w, (await preview(w, file([row('a')]))).body)
  await w.as(ALICE, 'PATCH', `/api/v1/obligations/item?id=${(await w.as(ALICE, 'GET', '/api/v1/obligations')).body.obligations.find(o => o.source_id === 'a').id}`, {expected_revision: 1, label: 'Hand'})
  await preview(w, file([row('a', {outstanding: '9'})]))
  observe(w, s, s.wallet)
  const c = (await w.as(ALICE, 'GET', '/api/v1/coverage')).body
  assert.deepEqual([c.complete, c.coverage, c.sources.manual.count, c.sources.imports.map(i => i.namespace), c.pending_previews, c.pending_conflicts, c.excluded_by_reason],
    [false, 'operator_declared', 1, ['acme-ap'], 1, 1, {cancelled: 1}])
  assert.deepEqual(c.freshness.map(f => [f.asset_id, f.status, f.freshness]), [[ETH, 'unknown', 'unknown'], [USDG, 'ok', 'current']])
  assert.match(c.not_read, /not read/)
})

// ---- Replay -----------------------------------------------------------------------------------------

test('P1. replay after a register edit, a reserve change and a conflict resolution reproduces the original and lists each change', async () => {
  const w = world()
  const s = await signIn(w)
  await apply(w, (await preview(w, file([row('imp-1', {outstanding: '200'})]))).body)
  const manual = await create(w, s.wallet, {outstanding: usdg(300)})
  await w.as(ALICE, 'PUT', `/api/v1/reserves/item?wallet=${s.wallet}&asset=USDG`, {amount: usdg(100)})
  observe(w, s, s.wallet)
  const original = (await w.as(ALICE, 'GET', `/api/v1/assess?wallet=${s.wallet}&asset=USDG&proposal=${usdg(50)}`)).body
  assert.equal(original.reliability, 'determinate')
  // Later: a hand edit, a new reserve, an import conflict resolved by taking the import, a new obligation, a new observation.
  w.advance(60_000)
  await w.as(ALICE, 'PATCH', `/api/v1/obligations/item?id=${manual.id}`, {expected_revision: 1, outstanding: usdg(250)})
  await w.as(ALICE, 'PUT', `/api/v1/reserves/item?wallet=${s.wallet}&asset=USDG`, {amount: usdg(10)})
  const imp = (await w.as(ALICE, 'GET', '/api/v1/obligations')).body.obligations.find(o => o.source_id === 'imp-1')
  await w.as(ALICE, 'PATCH', `/api/v1/obligations/item?id=${imp.id}`, {expected_revision: 1, label: 'Hand'})
  const p = await preview(w, file([row('imp-1', {outstanding: '500'})]))
  assert.equal((await apply(w, p.body, [{row_no: 1, decision: 'take_import'}])).status, 200)
  await create(w, s.wallet, {outstanding: usdg(1)})
  observe(w, s, s.wallet, {amount: usdg(5)})
  const r = await w.as(ALICE, 'POST', '/api/v1/assess/replay', {receipt: original.replay_receipt})
  assert.equal(r.status, 200, JSON.stringify(r.body))
  const strip = ({assessment_id, replay_receipt, ...rest}) => rest
  assert.deepEqual(r.body.replayed, strip(original))
  const c = r.body.changes_since
  assert.deepEqual(c.obligations_revised.map(o => [o.id, o.from_revision, o.to_revision]).sort(), [[imp.id, 1, 3], [manual.id, 1, 2]].sort())
  assert.equal(c.obligations_added.length, 1)
  assert.deepEqual(c.reserve, {from_revision: 1, to_revision: 2})
  assert.equal(c.observation.replaced, true)
  assert.equal(c.pending_conflicts, null)
})

test('P2. a tampered receipt, an unknown key, another workspace\'s receipt and a deleted operator are each rejected; a rotated key still verifies', async () => {
  const w = world()
  const s = await signIn(w)
  const b = await signIn(w, BOB, [A2])
  await w.as(ALICE, 'PUT', `/api/v1/reserves/item?wallet=${s.wallet}&asset=USDG`, {amount: '0'})
  observe(w, s, s.wallet)
  const receipt = (await w.as(ALICE, 'GET', `/api/v1/assess?wallet=${s.wallet}&asset=USDG`)).body.replay_receipt
  const [v, kid, payload, mac] = receipt.split('.')
  const body = JSON.parse(Buffer.from(payload, 'base64url'))
  const forged = [v, kid, Buffer.from(JSON.stringify({...body, proposal: '1'})).toString('base64url'), mac].join('.')
  for (const bad of [forged, [v, 'k9', payload, mac].join('.'), receipt.slice(0, -2) + (receipt.endsWith('AA') ? 'BB' : 'AA'), 'v1.k1.x', 42, receipt + '.x'])
    assert.deepEqual(await (async () => { const r = await w.as(ALICE, 'POST', '/api/v1/assess/replay', {receipt: bad}); return [r.status, r.body.error] })(), [400, 'invalid_receipt'], String(bad).slice(0, 20))
  assert.equal((await w.as(BOB, 'POST', '/api/v1/assess/replay', {receipt})).status, 404)
  w.env.RECEIPT_KEYS = RECEIPT_KEYS_ROTATED()
  assert.equal((await w.as(ALICE, 'POST', '/api/v1/assess/replay', {receipt})).status, 200, 'k1 still verifies after rotation')
  assert.match((await w.as(ALICE, 'GET', `/api/v1/assess?wallet=${s.wallet}&asset=USDG`)).body.replay_receipt, /^v1\.k2\./)
  delete w.env.RECEIPT_KEYS
  assert.deepEqual([(await w.as(ALICE, 'POST', '/api/v1/assess/replay', {receipt})).status], [503], 'no key configured: fail closed')
  w.env.RECEIPT_KEYS = RECEIPT_KEYS_ROTATED()
  await w.as(ALICE, 'POST', '/api/v1/workspace/delete', {workspace_id: s.workspace})
  assert.equal((await w.as(ALICE, 'POST', '/api/v1/assess/replay', {receipt})).status, 401, 'a deleted operator\'s credential')
  assert.ok(b.wallet)
})

test('P5. a receipt for 500 obligations replays; one over the size limit is invalid_receipt', async () => {
  const w = world()
  const s = await signIn(w)
  await apply(w, (await preview(w, file(Array.from({length: 500}, (_, i) => row(`r-${i}`))))).body)
  await w.as(ALICE, 'PUT', `/api/v1/reserves/item?wallet=${s.wallet}&asset=USDG`, {amount: '0'})
  observe(w, s, s.wallet, {amount: usdg(100000)})
  const original = (await w.as(ALICE, 'GET', `/api/v1/assess?wallet=${s.wallet}&asset=USDG`)).body
  assert.ok(original.replay_receipt.length > 16_384, String(original.replay_receipt.length))
  const r = await w.as(ALICE, 'POST', '/api/v1/assess/replay', {receipt: original.replay_receipt})
  assert.deepEqual([r.status, r.body.replayed?.obligations], [200, original.obligations])
  assert.equal((await w.as(ALICE, 'POST', '/api/v1/assess/replay', {receipt: 'v1.k1.' + 'A'.repeat(120_001) + '.' + 'A'.repeat(43)})).body.error, 'invalid_receipt')
})

test('P6. an agent credential, live or revoked, cannot replay in P5 (the agent replay tool arrives in P7)', async () => {
  const w = world()
  const s = await signIn(w)
  w.env.LEDGER.raw.prepare('INSERT INTO operator_service_tokens (workspace_id, operator_id, access_service_identity, created_at) VALUES (?, (SELECT operator_id FROM workspaces WHERE id = ?), ?, ?)')
    .run(s.workspace, s.workspace, 'svc-a.access', '2026-12-18T12:00:00Z')
  await w.as(ALICE, 'PUT', `/api/v1/reserves/item?wallet=${s.wallet}&asset=USDG`, {amount: '0'})
  observe(w, s, s.wallet)
  const receipt = (await w.as(ALICE, 'GET', `/api/v1/assess?wallet=${s.wallet}&asset=USDG`)).body.replay_receipt
  const {agent, token} = await newAgent(w, ALICE, [{kind: 'wallet', value: s.wallet}, {kind: 'tool', value: 'get_commitments'}])
  const asAgent = async () => w.call('POST', '/api/v1/assess/replay', {token: await w.serviceJwt('svc-a.access'), bearer: token, body: {receipt}})
  const live = await asAgent()
  assert.ok([401, 403].includes(live.status), JSON.stringify(live))
  assert.equal((await w.as(ALICE, 'POST', `/api/v1/agents/item/revoke?id=${agent.id}`, {})).status, 200)
  const revoked = await asAgent()
  assert.ok([401, 403].includes(revoked.status), JSON.stringify(revoked))
  assert.equal(revoked.body.replayed, undefined)
})

test('P3. replay never substitutes current values for pruned history: 410 replay_expired', async () => {
  const w = world()
  const s = await signIn(w)
  await create(w, s.wallet)
  await w.as(ALICE, 'PUT', `/api/v1/reserves/item?wallet=${s.wallet}&asset=USDG`, {amount: '0'})
  const obs = observe(w, s, s.wallet)
  const receipt = (await w.as(ALICE, 'GET', `/api/v1/assess?wallet=${s.wallet}&asset=USDG`)).body.replay_receipt
  observe(w, s, s.wallet)
  w.env.LEDGER.raw.prepare('DELETE FROM observations WHERE id = ?').run(obs)   // pruned (P6 keeps the latest 50)
  const r = await w.as(ALICE, 'POST', '/api/v1/assess/replay', {receipt})
  assert.deepEqual([r.status, r.body.error], [410, 'replay_expired'])
})

test('P4. a reorg after the assessment is reported in changes_since; the replayed reasons stay the original ones', async () => {
  const w = world()
  const s = await signIn(w)
  await w.as(ALICE, 'PUT', `/api/v1/reserves/item?wallet=${s.wallet}&asset=USDG`, {amount: '0'})
  const obs = observe(w, s, s.wallet)
  const original = (await w.as(ALICE, 'GET', `/api/v1/assess?wallet=${s.wallet}&asset=USDG`)).body
  w.env.LEDGER.raw.prepare("UPDATE observations SET status = 'superseded' WHERE id = ?").run(obs)
  const r = (await w.as(ALICE, 'POST', '/api/v1/assess/replay', {receipt: original.replay_receipt})).body
  assert.deepEqual([r.replayed.reliability, r.replayed.reasons, r.changes_since.observation.reorged], ['determinate', [], true])
  assert.equal((await w.as(ALICE, 'GET', `/api/v1/assess?wallet=${s.wallet}&asset=USDG`)).body.reasons.includes('observation_orphaned'), true)
})

// ---- Concurrency and deletion -----------------------------------------------------------------------

for (const [name, act] of [
  ['K7. obligation creation racing workspace deletion never leaves a row', async (w, s) => w.as(ALICE, 'POST', '/api/v1/obligations', {wallet_id: s.wallet, asset_id: 'USDG',
    category: 'debt', funding: 'unfunded', outstanding: '5', due_at: '2026-12-20', label: 'Race'})],
  ['K8. import apply racing workspace deletion never leaves a row', async (w, s, batch) => apply(w, batch)]
]) {
  test(name, async () => {
    for (const seed of [1, 2, 3, 4, 5, 6, 7, 8]) {
      const w = world()
      const s = await signIn(w)
      const batch = (await preview(w, file([row('a'), row('b')]))).body
      w.env.LEDGER = jittered(w.env.LEDGER, seed)
      const [write, del] = await Promise.all([act(w, s, batch), w.as(ALICE, 'POST', '/api/v1/workspace/delete', {workspace_id: s.workspace})])
      assert.equal(del.status, 200, `seed ${seed}`)
      // 401: the deletion blocked the credential (control database first) before the write authenticated. Which
      // side wins depends on real crypto timing, so every outcome is allowed; no outcome may leave a row.
      assert.ok([200, 201, 401, 404, 409].includes(write.status), `seed ${seed}: ${write.status} ${JSON.stringify(write.body)}`)
      if (write.status === 401) assert.deepEqual(write.body, {error: 'unauthenticated'}, `seed ${seed}`)
      for (const t of WORKSPACE_TABLES) assert.equal(count(w, `SELECT count(*) n FROM ${t} WHERE workspace_id = ?`, s.workspace), 0, `seed ${seed}: ${t}`)
      assert.equal(count(w, 'SELECT count(*) n FROM write_guard'), 0)
    }
  })
}

// The 401 outcome above, made deterministic: it showed once in about 20 full runs of K7 (2026-12-19).
test('K7b. a write that starts after the deletion finished is 401 and leaves nothing', async () => {
  for (const [label, act] of [['obligation', async (w, s) => w.as(ALICE, 'POST', '/api/v1/obligations', {wallet_id: s.wallet, asset_id: 'USDG',
    category: 'debt', funding: 'unfunded', outstanding: '5', due_at: '2026-12-20', label: 'Late'})], ['apply', async (w, s, batch) => apply(w, batch)]]) {
    const w = world()
    const s = await signIn(w)
    const batch = (await preview(w, file([row('a')]))).body
    assert.equal((await w.as(ALICE, 'POST', '/api/v1/workspace/delete', {workspace_id: s.workspace})).status, 200)
    const late = await act(w, s, batch)
    assert.deepEqual([late.status, late.body], [401, {error: 'unauthenticated'}], label)
    for (const t of WORKSPACE_TABLES) assert.equal(count(w, `SELECT count(*) n FROM ${t} WHERE workspace_id = ?`, s.workspace), 0, `${label}: ${t}`)
  }
})

test('E1. export carries the register, reserves and import history; deletion removes all of it', async () => {
  const w = world()
  const s = await signIn(w)
  await create(w, s.wallet)
  await w.as(ALICE, 'PUT', `/api/v1/reserves/item?wallet=${s.wallet}&asset=USDG`, {amount: '7'})
  await apply(w, (await preview(w, file([row('a')]))).body)
  const e = (await w.as(ALICE, 'GET', '/api/v1/export')).body
  assert.deepEqual([e.obligations.length, e.reserves.length, e.imports.length, e.imports[0].rows.length], [2, 1, 1, 1])
  assert.equal((await w.as(ALICE, 'POST', '/api/v1/workspace/delete', {workspace_id: s.workspace})).status, 200)
  for (const t of WORKSPACE_TABLES) assert.equal(count(w, `SELECT count(*) n FROM ${t} WHERE workspace_id = ?`, s.workspace), 0, t)
  assert.equal(T0 > 0, true)
})

// ---- Follow-ups: import concurrency, semantic duplicates, negative available, receipt integrity -----

const revisionsContiguous = w => w.env.LEDGER.raw.prepare(`SELECT o.id, o.revision, count(r.revision) n, max(r.revision) m FROM obligations o
  LEFT JOIN obligation_revisions r ON r.workspace_id = o.workspace_id AND r.obligation_id = o.id GROUP BY o.id`).all()
  .every(x => x.n === x.revision && x.m === x.revision)

test('K9. two concurrent applies of one preview: exactly one lands', async () => {
  for (const seed of [1, 2, 3, 4, 5, 6, 7, 8]) {
    const w = world()
    await signIn(w)
    const p = (await preview(w, file([row('a'), row('b'), row('c')]))).body
    w.env.LEDGER = jittered(w.env.LEDGER, seed)
    const results = await Promise.all([apply(w, p), apply(w, p)])
    const codes = results.map(r => r.status).sort()
    assert.deepEqual(codes, [200, 409], `seed ${seed}: ${JSON.stringify(results.map(r => r.body))}`)
    assert.ok(['already_applied', 'ledger_changed'].includes(results.find(r => r.status === 409).body.reason))
    assert.deepEqual([count(w, 'SELECT count(*) n FROM obligations'), count(w, 'SELECT count(*) n FROM obligation_revisions'),
      count(w, "SELECT count(*) n FROM import_batches WHERE status = 'applied'"), count(w, 'SELECT count(*) n FROM write_guard')], [3, 3, 1, 0], `seed ${seed}`)
  }
})

test('K10. two previews from the same base applied concurrently: one lands, the other is ledger_changed', async () => {
  for (const seed of [1, 2, 3, 4, 5, 6, 7, 8]) {
    const w = world()
    await signIn(w)
    const p1 = (await preview(w, file([row('a')], 'ns-one'))).body
    const p2 = (await preview(w, file([row('b')], 'ns-two'))).body
    w.env.LEDGER = jittered(w.env.LEDGER, seed)
    const results = await Promise.all([apply(w, p1), apply(w, p2)])
    assert.deepEqual(results.map(r => r.status).sort(), [200, 409], `seed ${seed}`)
    assert.equal(results.find(r => r.status === 409).body.reason, 'ledger_changed')
    assert.equal(count(w, 'SELECT count(*) n FROM obligations'), 1, `seed ${seed}`)
    assert.equal(count(w, 'SELECT count(DISTINCT source_ns) n FROM obligations'), 1)
  }
})

test('K11. an import update racing a manual edit of the same row: never both, no lost update', async () => {
  for (const seed of [1, 2, 3, 4, 5, 6, 7, 8]) {
    const w = world()
    await signIn(w)
    await apply(w, (await preview(w, file([row('a')]))).body)
    const id = (await w.as(ALICE, 'GET', '/api/v1/obligations')).body.obligations[0].id
    const p = (await preview(w, file([row('a', {outstanding: '7'})]))).body
    assert.equal(p.rows[0].action, 'update')
    w.env.LEDGER = jittered(w.env.LEDGER, seed)
    const [imp, edit] = await Promise.all([apply(w, p), w.as(ALICE, 'PATCH', `/api/v1/obligations/item?id=${id}`, {expected_revision: 1, label: 'Hand edit'})])
    const pair = [imp.status, edit.status]
    assert.ok(JSON.stringify(pair) === '[200,409]' || JSON.stringify(pair) === '[409,200]', `seed ${seed}: ${JSON.stringify([imp.body, edit.body])}`)
    const o = w.env.LEDGER.raw.prepare('SELECT outstanding, label, revision FROM obligations').get()
    assert.deepEqual([o.outstanding, o.label, o.revision], imp.status === 200 ? ['7000000', 'Synthetic GPU invoice a', 2] : ['120000000', 'Hand edit', 2], `seed ${seed}`)
    assert.ok(revisionsContiguous(w))
    assert.equal(count(w, 'SELECT count(*) n FROM write_guard'), 0)
  }
})

test('D1. semantic duplicates: a reformatted or CSV copy of an applied file is all unchanged and writes no revision', async () => {
  const w = world()
  await signIn(w)
  const rows = [row('inv-1'), row('inv-2', {outstanding: '30.50', counterparty: undefined})]
  await apply(w, (await preview(w, file(rows))).body)
  const revisions = count(w, 'SELECT count(*) n FROM obligation_revisions')
  const reformatted = {chain_id: 46630, obligations: [
    {label: 'Synthetic GPU invoice inv-1', counterparty: 'Example Compute', due_at: '2026-12-25T23:59:59Z', outstanding: '120', status: 'open',
      funding: 'unfunded', category: 'debt', asset: USDG, wallet: A1.toUpperCase().replace('0X', '0x'), source_id: 'inv-1'},
    {...rows[1], outstanding: '30.500000'}], source: {namespace: 'acme-ap'}, schema: 'tenorlock.obligations/v1'}
  for (const doc of [reformatted, csv(rows)]) {
    const p = await preview(w, doc)
    assert.equal(p.status, 201, JSON.stringify(p.body))
    assert.deepEqual(p.body.rows.map(r => r.action), ['unchanged', 'unchanged'])
    assert.equal((await apply(w, p.body)).status, 200)
  }
  assert.equal(count(w, 'SELECT count(*) n FROM obligation_revisions'), revisions)
  assert.equal(count(w, 'SELECT count(*) n FROM obligations'), 2)
})

test('D2. possible duplicates are flagged, never blocking: same terms as an open obligation or an earlier new row', async () => {
  const w = world()
  const s = await signIn(w)
  const manual = await create(w, s.wallet, {outstanding: usdg(120), due_at: '2026-12-25', counterparty: 'Example Compute'})
  const p = await preview(w, file([row('new-1'), row('new-2'), row('new-3', {counterparty: 'Other Vendor'}), row('new-4', {outstanding: '121'})]))
  assert.deepEqual(p.body.rows.map(r => [r.action, r.possible_duplicate_of]), [['create', manual.id], ['create', manual.id], ['create', null], ['create', null]])
  assert.equal(p.body.summary.possible_duplicates, 2)
  const q = await preview(w, file([row('x-1', {outstanding: '5'}), row('x-2', {outstanding: '5'})], 'other'))
  assert.deepEqual(q.body.rows.map(r => r.possible_duplicate_of), [null, 'row:1'])
  // A settled obligation with the same terms is not flagged.
  await w.as(ALICE, 'POST', `/api/v1/obligations/item/settle?id=${manual.id}`, {expected_revision: 1})
  const r = await preview(w, file([row('new-1')], 'third'))
  assert.equal(r.body.rows[0].possible_duplicate_of, null)
  assert.equal((await apply(w, p.body)).status, 409, 'the register moved (settle), so the older preview is ledger_changed')
  const fresh = await preview(w, file([row('new-1'), row('new-2')]))
  assert.equal((await apply(w, fresh.body)).status, 200, 'non-blocking: applies with no resolution')
})

test('A3. negative available is reported exactly, never clamped to zero', async () => {
  const w = world()
  const s = await signIn(w)
  await create(w, s.wallet, {outstanding: usdg(300)})
  await w.as(ALICE, 'PUT', `/api/v1/reserves/item?wallet=${s.wallet}&asset=USDG`, {amount: usdg(50)})
  observe(w, s, s.wallet, {amount: usdg(100)})
  let x = (await w.as(ALICE, 'GET', `/api/v1/assess?wallet=${s.wallet}&asset=USDG`)).body
  assert.deepEqual([x.balance, x.obligations, x.reserve, x.available, x.remaining, x.shortfall, x.arithmetic_result, x.reliability],
    [usdg(100), usdg(300), usdg(50), '-' + usdg(250), '-' + usdg(250), usdg(250), 'shortfall', 'determinate'])
  x = (await w.as(ALICE, 'GET', `/api/v1/assess?wallet=${s.wallet}&asset=USDG&proposal=${usdg(10)}`)).body
  assert.deepEqual([x.available, x.remaining, x.shortfall], ['-' + usdg(250), '-' + usdg(260), usdg(260)])
  // An observed balance of exactly zero is a real reading, not a missing one.
  w.advance(1000)
  observe(w, s, s.wallet, {amount: '0'})
  x = (await w.as(ALICE, 'GET', `/api/v1/assess?wallet=${s.wallet}&asset=USDG`)).body
  assert.deepEqual([x.balance, x.available, x.reliability, x.reasons], ['0', '-' + usdg(350), 'determinate', []])
  const r = await w.as(ALICE, 'POST', '/api/v1/assess/replay', {receipt: x.replay_receipt})
  assert.equal(r.body.replayed.available, '-' + usdg(350))
})

test('P7. receipt integrity: spliced parts, a retired key, padding, a re-labelled key and an unknown payload key are all invalid_receipt', async () => {
  const w = world()
  const s = await signIn(w)
  await w.as(ALICE, 'PUT', `/api/v1/reserves/item?wallet=${s.wallet}&asset=USDG`, {amount: '0'})
  observe(w, s, s.wallet)
  const a = (await w.as(ALICE, 'GET', `/api/v1/assess?wallet=${s.wallet}&asset=USDG`)).body.replay_receipt
  const b = (await w.as(ALICE, 'GET', `/api/v1/assess?wallet=${s.wallet}&asset=USDG&proposal=5`)).body.replay_receipt
  const [, , pa, ma] = a.split('.'), [, , pb, mb] = b.split('.')
  const replay = async receipt => { const r = await w.as(ALICE, 'POST', '/api/v1/assess/replay', {receipt}); return [r.status, r.body.error] }
  assert.deepEqual(await replay(`v1.k1.${pa}.${mb}`), [400, 'invalid_receipt'], 'payload of A with the MAC of B')
  assert.deepEqual(await replay(`v1.k1.${pb}.${ma}`), [400, 'invalid_receipt'], 'payload of B with the MAC of A')
  assert.deepEqual(await replay(`v1.k1.${pa}=.${ma}`), [400, 'invalid_receipt'], 'base64 padding')
  assert.deepEqual(await replay(`v2.k1.${pa}.${ma}`), [400, 'invalid_receipt'], 'another version')
  const payload = JSON.parse(Buffer.from(pa, 'base64url'))
  assert.deepEqual(await replay(await signReceipt(w.env.RECEIPT_KEYS, {...payload, note: 'x'})), [400, 'invalid_receipt'], 'an unknown key')
  const {reviewed, ...missingKey} = payload
  assert.deepEqual(await replay(await signReceipt(w.env.RECEIPT_KEYS, missingKey)), [400, 'invalid_receipt'], 'a missing key')
  assert.deepEqual(await replay(await signReceipt(w.env.RECEIPT_KEYS, {...payload, rules: 'p0'})), [410, 'replay_expired'], 'an old rules version')
  assert.deepEqual(await replay(await signReceipt('k1:' + Buffer.alloc(32, 99).toString('base64url'), payload)), [400, 'invalid_receipt'], 'right key ID, wrong secret')
  w.env.RECEIPT_KEYS = RECEIPT_KEYS_ROTATED()
  assert.deepEqual(await replay(`v1.k2.${pa}.${ma}`), [400, 'invalid_receipt'], 'k1 MAC re-labelled as k2')
  w.env.RECEIPT_KEYS = RECEIPT_KEYS_ROTATED().split(',')[0]   // k1 retired
  assert.deepEqual(await replay(a), [400, 'invalid_receipt'], 'a receipt under a retired key')
})
