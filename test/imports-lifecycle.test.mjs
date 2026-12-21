// Import previews from the dashboard: an open preview can be found and opened again, its state and expiry are shown,
// and every update or conflict shows the register's value beside the file's before a decision is asked for. The
// register values count only when the workspace is still at the preview's base ledger version; otherwise the decision
// and Apply are withheld, matching the server, which refuses that apply. Earlier previews are never discarded for
// the operator. Run on real API bodies from the app.
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { ALICE, world } from './app-world.mjs'
import { applyBlock, batchText, comparisonBasis, differences, formErrors, otherOpenPreviews, reviewRow, waitingLine,
  waitingPreviews } from '../app/src/lib/importReview.ts'

const A1 = '0x1111111111111111111111111111111111111111'
const A2 = '0x2222222222222222222222222222222222222222'
const DAY = 24 * 60 * 60 * 1000
const src = path => readFileSync(new URL(`../app/src/${path}`, import.meta.url), 'utf8')
const row = (id, extra = {}) => ({source_id: id, wallet: A1, asset: 'USDG', category: 'debt', funding: 'unfunded', status: 'open',
  outstanding: '100', due_at: '2026-12-25', label: 'Synthetic invoice', ...extra})
const file = (rows, namespace = 'ap') => ({schema: 'tenorlock.obligations/v1', source: {namespace}, chain_id: 46630, obligations: rows})

async function setup() {
  const w = world()
  await w.as(ALICE, 'GET', '/api/v1/me')
  await w.as(ALICE, 'POST', '/api/v1/wallets', {address: A1, label: 'Synthetic treasury'})
  await w.as(ALICE, 'POST', '/api/v1/wallets', {address: A2, label: 'Synthetic payroll'})
  const get = async path => (await w.as(ALICE, 'GET', path)).body
  const preview = async doc => (await w.as(ALICE, 'POST', '/api/v1/imports', doc)).body
  const apply = (p, resolutions = []) => w.as(ALICE, 'POST', `/api/v1/imports/item/apply?id=${p.id}`,
    {content_sha256: p.content_sha256, base_ledger_version: p.base_ledger_version, resolutions})
  // What the Imports page reads before showing a preview: the obligations list first, the account second.
  const context = async p => {
    const obligations = (await get('/api/v1/obligations')).obligations
    const me = await get('/api/v1/me')
    const wallets = (await get('/api/v1/wallets')).wallets.map(x => ({id: x.id, label: x.label}))
    const basis = comparisonBasis({obligations, me, workspaceId: me.workspace.id, base: p.base_ledger_version})
    return {basis, obligations, sourceNs: p.source_ns, wallets}
  }
  return {w, get, preview, apply, context}
}
// The register as the walkthrough left it: inv-1 recorded at 100 then edited by hand to 110, inv-2 recorded at 900.
async function edited() {
  const s = await setup()
  assert.equal((await s.apply(await s.preview(file([row('inv-1'), row('inv-2', {outstanding: '900'})])))).status, 200)
  const ids = Object.fromEntries((await s.get('/api/v1/obligations')).obligations.map(o => [o.source_id, o.id]))
  assert.equal((await s.w.as(ALICE, 'PATCH', `/api/v1/obligations/item?id=${ids['inv-1']}`, {expected_revision: 1, outstanding: '110000000'})).status, 200)
  return {...s, ids}
}

test('C1 a conflict and an update show the register value beside the file value', async () => {
  const s = await edited()
  const p = await s.preview(file([row('inv-1', {outstanding: '125'}), row('inv-2', {outstanding: '950', due_at: '2026-12-31'})]))
  assert.deepEqual(p.rows.map(r => [r.action, r.reason]), [['conflict', 'edited_since_import'], ['update', null]])
  const ctx = await s.context(p)
  assert.equal(ctx.basis, 'current')
  const [conflict, update] = p.rows.map(r => reviewRow(r, ctx))
  assert.deepEqual(conflict, {lines: ['outstanding: 110 USDG in the register, 125 USDG in this file'], note: null, blocked: false})
  assert.deepEqual(update.lines, ['outstanding: 900 USDG in the register, 950 USDG in this file',
    'due_at: 25 Dec 2026 (end of day, UTC) in the register, 31 Dec 2026 (end of day, UTC) in this file'])
  assert.equal(applyBlock(p, ctx.basis), null)
  // Rows with nothing to compare show nothing extra.
  const created = await s.preview(file([row('inv-9')], 'other'))
  assert.deepEqual(reviewRow(created.rows[0], await s.context(created)), {lines: [], note: null, blocked: false})
})

test('C2 identity, status and duplicate conflicts show both sides', async () => {
  const s = await edited()
  await s.w.as(ALICE, 'POST', `/api/v1/obligations/item/settle?id=${s.ids['inv-2']}`, {expected_revision: 1})
  const p = await s.preview(file([row('inv-1', {wallet: A2}), row('inv-2', {outstanding: '900'}), row('inv-3'), row('inv-3', {outstanding: '7'})]))
  assert.deepEqual(p.rows.map(r => r.reason), ['identity_changed', 'reason_required', 'duplicate_source_id', 'duplicate_source_id'])
  const ctx = await s.context(p)
  const lines = p.rows.map(r => reviewRow(r, ctx))
  assert.deepEqual(lines[0].lines, ['wallet: Synthetic treasury in the register, Synthetic payroll in this file',
    'outstanding: 110 USDG in the register, 100 USDG in this file'])
  assert.deepEqual(lines[1].lines, ['status: Settled in the register, Open in this file'])
  // A duplicated source_id not yet in the register has nothing to compare, and only "keep" is offered anyway.
  assert.deepEqual(lines[2], {lines: [], note: 'No obligation from this source has this source_id yet.', blocked: false})
  // A duplicated source_id that is in the register is compared field by field.
  const dup = await s.preview(file([row('inv-1', {outstanding: '110'}), row('inv-1', {outstanding: '5'})]))
  const d = await s.context(dup)
  assert.deepEqual(reviewRow(dup.rows[1], d).lines, ['outstanding: 110 USDG in the register, 5 USDG in this file'])
  assert.deepEqual(reviewRow(dup.rows[0], d), {lines: [], note: 'The file and the register hold the same values.', blocked: false})
})

test('C3 after any register change the preview is out of date: decisions and Apply are withheld, as the server refuses it', async () => {
  const s = await edited()
  const p = await s.preview(file([row('inv-1', {outstanding: '125'})]))
  const made = await s.w.as(ALICE, 'POST', '/api/v1/obligations', {wallet_id: (await s.get('/api/v1/wallets')).wallets[0].id, asset_id: 'USDG',
    category: 'debt', funding: 'unfunded', outstanding: '5000000', due_at: '2026-12-30', label: 'Synthetic manual'})
  assert.equal(made.status, 201, JSON.stringify(made.body))
  const ctx = await s.context(p)
  assert.equal(ctx.basis, 'changed')
  const r = reviewRow(p.rows[0], ctx)
  assert.equal(r.blocked, true)
  assert.match(r.note, /changed since this preview/)
  assert.match(applyBlock(p, ctx.basis), /changed since this preview was made, so applying it would be refused/)
  const refused = await s.apply(p, [{row_no: 1, decision: 'take_import'}])
  assert.deepEqual([refused.status, refused.body.reason], [409, 'ledger_changed'])
  // A register still at the base version is current, and apply goes through.
  const again = await s.preview(file([row('inv-1', {outstanding: '125'})]))
  assert.equal((await s.context(again)).basis, 'current')
  assert.equal((await s.apply(again, [{row_no: 1, decision: 'keep_register'}])).status, 200)
})

test('C4 when the register or the account cannot be read, nothing is compared and no decision is offered', async () => {
  const me = {workspace: {id: 'wsp_a', ledger_version: 4}}
  assert.equal(comparisonBasis({obligations: null, me, workspaceId: 'wsp_a', base: 4}), 'unknown')
  assert.equal(comparisonBasis({obligations: [], me: null, workspaceId: 'wsp_a', base: 4}), 'unknown')
  assert.equal(comparisonBasis({obligations: [], me, workspaceId: 'wsp_b', base: 4}), 'unknown', 'another workspace answered')
  assert.equal(comparisonBasis({obligations: [], me: {workspace: {id: 'wsp_a', ledger_version: '4'}}, workspaceId: 'wsp_a', base: 4}), 'unknown')
  assert.equal(comparisonBasis({obligations: [], me, workspaceId: 'wsp_a', base: 5}), 'unknown', 'a version below the base is not explained')
  assert.equal(comparisonBasis({obligations: [], me, workspaceId: 'wsp_a', base: 4}), 'current')
  assert.equal(comparisonBasis({obligations: [], me, workspaceId: 'wsp_a', base: 3}), 'changed')
  const conflict = {row_no: 1, action: 'conflict', reason: 'edited_since_import', obligation_id: 'obl_x', changed: ['outstanding'], normalized: {}}
  assert.deepEqual(reviewRow(conflict, {basis: 'unknown', obligations: null, sourceNs: 'ap', wallets: []}),
    {lines: [], note: 'The register could not be read, so its values are not shown.', blocked: true})
  assert.deepEqual(reviewRow(conflict, {basis: 'current', obligations: [], sourceNs: 'ap', wallets: []}),
    {lines: [], note: 'This obligation was not found in the register.', blocked: true})
  assert.match(applyBlock({status: 'previewed', rows: [conflict]}, 'unknown'), /could not be read/)
  assert.equal(applyBlock({status: 'previewed', rows: [{action: 'create'}]}, 'unknown'), null, 'new rows only: nothing to compare')
  assert.equal(applyBlock({status: 'applied', rows: [conflict]}, 'changed'), null, 'a closed batch offers no apply anyway')
})

test('C5 an open preview stays findable with its expiry, a second one is pointed out, and none is discarded for the operator', async () => {
  const s = await edited()
  const doc = file([row('inv-1', {outstanding: '125'})])
  const first = await s.preview(doc)
  const second = await s.preview(doc)
  let history = (await s.get('/api/v1/imports')).imports
  assert.deepEqual(waitingPreviews(history).map(b => b.id).sort(), [first.id, second.id].sort())
  assert.match(waitingLine(waitingPreviews(history).find(b => b.id === first.id)), /^Made .* · source ap · 1 row · 1 conflict to decide · expires 19 Dec 2026, 12:00 UTC$/)
  assert.match(batchText(history.find(b => b.id === first.id)), /^Not applied yet · expires 19 Dec 2026, 12:00 UTC$/)
  // Opening it again is one GET with every row; the other open preview of the source is named, not closed.
  const reopened = await s.get(`/api/v1/imports/item?id=${first.id}`)
  assert.deepEqual([reopened.status, reopened.rows.map(r => r.action)], ['previewed', ['conflict', 'missing']])
  assert.deepEqual(otherOpenPreviews(history, reopened).map(b => b.id), [second.id])
  assert.equal((await s.get('/api/v1/coverage')).pending_previews, 2)
  // Discarding is the operator's own action; afterwards the count drops and the other preview stays open.
  assert.equal((await s.w.as(ALICE, 'POST', `/api/v1/imports/item/discard?id=${first.id}`, {})).status, 200)
  history = (await s.get('/api/v1/imports')).imports
  assert.deepEqual(waitingPreviews(history).map(b => b.id), [second.id])
  assert.equal(batchText(history.find(b => b.id === first.id)), 'Discarded')
  const cov = await s.get('/api/v1/coverage')
  assert.deepEqual([cov.pending_previews, cov.pending_conflicts], [1, 1])
  // After 24 hours the preview expires: no longer waiting, and said so.
  s.w.advance(DAY)
  history = (await s.get('/api/v1/imports')).imports
  assert.deepEqual(waitingPreviews(history), [])
  assert.equal(batchText(history.find(b => b.id === second.id)), 'Preview expired: never applied, and no longer counted as waiting')
  assert.equal((await s.get('/api/v1/coverage')).pending_previews, 0)
  // An applied batch says when.
  const applied = (await s.get('/api/v1/imports')).imports.find(b => b.status === 'applied')
  assert.match(batchText(applied), /^Applied \d+ Dec 2026, \d\d:\d\d UTC$/)
})

test('C6 a missing or invalid namespace and an empty file are reported beside the field before anything is sent', () => {
  assert.deepEqual(formErrors('csv', '', 'a,b'), {namespace: 'Enter a source namespace, such as acme-ap: lower-case letters, digits and hyphens.'})
  assert.match(formErrors('csv', 'Acme AP', 'a').namespace, /lower-case letters, digits and hyphens \(up to 63\)/)
  assert.match(formErrors('csv', 'manual', 'a').namespace, /not "manual"/)
  assert.match(formErrors('csv', 'x'.repeat(64), 'a').namespace, /up to 63/)
  assert.deepEqual(formErrors('csv', ' acme-ap ', 'a'), {}, 'surrounding spaces are trimmed, as the request does')
  assert.deepEqual(formErrors('json', '', '{}'), {}, 'JSON carries its namespace inside')
  assert.deepEqual(formErrors('json', '', '  '), {text: 'Choose a file or paste its contents.'})
})

test('C7 the Imports page is wired to these rules', () => {
  const view = src('views/ImportsView.vue')
  for (const name of ['comparisonBasis', 'reviewRow', 'applyBlock', 'waitingPreviews', 'otherOpenPreviews', 'formErrors', 'batchText'])
    assert.ok(view.includes(name + '('), name)
  assert.match(view, /<form[^>]*novalidate/, 'no native bubble: messages are shown beside the field')
  assert.match(view, /aria-invalid/)
  // The obligations list is read before the account, so an unchanged version proves the list is current.
  const order = view.indexOf("'/api/v1/obligations'"), me = view.indexOf("'/api/v1/me'")
  assert.ok(order > 0 && me > order, 'obligations before /me')
  // Discard only ever follows a click: never on load, after a preview or after opening one.
  const discards = [...view.matchAll(/imports\/item\/discard/g)].length
  assert.ok(discards >= 1)
  for (const fn of ['loadHistory', 'makePreview', 'openPreview', 'loadComparison']) {
    const body = view.slice(view.indexOf(`async function ${fn}`), view.indexOf('\n}', view.indexOf(`async function ${fn}`)))
    assert.ok(body.length > 20 && !body.includes('discard'), fn)
  }
  // Decisions and Apply wait for the comparison.
  assert.match(view, /:disabled="[^"]*review\(r\)\.blocked/)
  assert.match(view, /const applyOffered = computed\(\(\) => preview\.value\?\.status === 'previewed' && !block\.value\)/)
  assert.match(view, /v-if="applyOffered"/)
  for (const text of [view, src('lib/importReview.ts')]) assert.doesNotMatch(text, /\u2014/)
})
