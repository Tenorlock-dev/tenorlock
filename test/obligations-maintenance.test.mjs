// Obligation maintenance from the dashboard: past-due marks from the schedule route, open rows first, recovery
// after an edit or status change refused because the record changed meanwhile, and the reopen reason. After such a
// refusal the editor keeps the operator's own edits, takes the current value for every field they did not touch (so
// saving again never quietly undoes the other change) and says what changed; a status dialog offers only closing.
// Run on real API bodies from the app.
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { ALICE, world } from './app-world.mjs'
import { ApiError } from '../app/src/lib/api.ts'
import { classify } from '../app/src/lib/pending.ts'
import { obligationChanges } from '../app/src/lib/edits.ts'
import { toBaseUnits, ASSET_CHOICES } from '../app/src/lib/amounts.ts'
import { loadAttention } from '../app/src/lib/attention.ts'
import { changedSince, editFormFor, pastDue, rebaseEdit, reopenReason, schedulePairs, schedulePath, splitRows, staleEditText,
  STALE_DIALOG_TEXT, STALE_UNREAD_TEXT } from '../app/src/lib/obligationList.ts'

const A1 = '0x1111111111111111111111111111111111111111'
const A2 = '0x2222222222222222222222222222222222222222'
const src = path => readFileSync(new URL(`../app/src/${path}`, import.meta.url), 'utf8')
const parse = row => text => toBaseUnits(text, row.asset_id)
const asError = r => new ApiError(r.status, r.body.error, r.body.reason ?? null, r.body.field ?? null)

async function setup() {
  const w = world()
  await w.as(ALICE, 'GET', '/api/v1/me')
  const wallet = (await w.as(ALICE, 'POST', '/api/v1/wallets', {address: A1, label: 'Synthetic treasury'})).body.id
  const other = (await w.as(ALICE, 'POST', '/api/v1/wallets', {address: A2, label: 'Synthetic payroll'})).body.id
  const make = async (o, on = wallet) => {
    const r = await w.as(ALICE, 'POST', '/api/v1/obligations', {wallet_id: on, asset_id: 'USDG', category: 'debt', funding: 'unfunded', ...o})
    assert.equal(r.status, 201, JSON.stringify(r.body))
    return r.body
  }
  const list = async () => (await w.as(ALICE, 'GET', '/api/v1/obligations')).body.obligations
  const item = async id => (await w.as(ALICE, 'GET', `/api/v1/obligations/item?id=${id}`)).body
  return {w, wallet, other, make, list, item}
}

test('M1 past-due marks come from the schedule route, on the same paths the attention summary reads', async () => {
  const s = await setup()   // the world's clock is 18 Dec 2026, 12:00 UTC
  const late = await s.make({outstanding: '400000000', due_at: '2026-12-15', label: 'Synthetic hosting invoice'})
  const soon = await s.make({outstanding: '250000000', due_at: '2026-12-22', label: 'Synthetic contractor payment'})
  const today = await s.make({outstanding: '10000000', due_at: '2026-12-18', label: 'Synthetic due today'})
  const escrowed = await s.make({funding: 'escrow_funded', outstanding: '0', escrow_funded_amount: '5000000', due_at: '2026-12-10', label: 'Synthetic escrowed'})
  const closed = await s.make({outstanding: '80000000', due_at: '2026-12-01', label: 'Synthetic settled'})
  assert.equal((await s.w.as(ALICE, 'POST', `/api/v1/obligations/item/settle?id=${closed.id}`, {expected_revision: 1})).status, 200)
  await s.make({outstanding: '1000000', due_at: '2026-12-02', label: 'Synthetic payroll late'}, s.other)
  const rows = await s.list()
  const pairs = schedulePairs(rows)
  assert.equal(pairs.length, 2, 'one read per wallet and asset with an open obligation')
  // The summary asks for exactly these paths, so a read in flight is shared rather than sent twice.
  const asked = []
  await loadAttention(async path => { asked.push(path); return (await s.w.as(ALICE, 'GET', path)).body }, [{id: s.wallet, label: 'T'}, {id: s.other, label: 'P'}],
    ASSET_CHOICES.map(a => a.id))
  assert.deepEqual(pairs.map(p => schedulePath(p.walletId, p.assetId)).sort(), asked.filter(p => p.startsWith('/api/v1/schedule')).sort())
  const results = await Promise.all(pairs.map(async p => ({...p, result: (await s.w.as(ALICE, 'GET', schedulePath(p.walletId, p.assetId))).body})))
  const marks = pastDue(results)
  assert.ok(marks.overdue.has(late.id))
  assert.ok(!marks.overdue.has(soon.id) && !marks.overdue.has(today.id), 'due later today is not past due: the server decides')
  assert.ok(!marks.overdue.has(escrowed.id), 'the schedule does not count a fully escrow-funded row, so it gets no mark')
  assert.ok(!marks.overdue.has(closed.id), 'a settled row is not past due')
  assert.equal(marks.overdue.size, 2)
  assert.deepEqual(marks.unchecked, [])
  // A failed read leaves its pair unchecked; nothing is guessed.
  const failed = pastDue([{...pairs[0], result: null}, results[1]])
  assert.deepEqual(failed.unchecked, [pairs[0]])
  // Open first, closed after, each in the list's own order.
  const split = splitRows(rows)
  assert.ok(split.open.every(r => r.status === 'open') && split.closed.map(r => r.id).includes(closed.id))
  assert.equal(split.open.length + split.closed.length, rows.length)
})

test('M2 an edit refused as stale keeps the operator edits, takes current values elsewhere, and never undoes the other change', async () => {
  const s = await setup()
  const made = await s.make({outstanding: '250000000', due_at: '2026-12-22', label: 'Synthetic contractor payment'})
  const loaded = await s.item(made.id)                      // the copy the editor opened
  // Meanwhile, elsewhere: a counterparty is added.
  assert.equal((await s.w.as(ALICE, 'PATCH', `/api/v1/obligations/item?id=${made.id}`, {expected_revision: 1, counterparty: 'Example Contractor Ltd'})).status, 200)
  // The operator changes the amount and saves with the copy they opened.
  const form = {...editFormFor(loaded), outstanding: '275'}
  const first = obligationChanges(loaded, form, parse(loaded))
  const refused = await s.w.as(ALICE, 'PATCH', `/api/v1/obligations/item?id=${made.id}`, {expected_revision: loaded.revision, ...first.changes})
  assert.deepEqual([refused.status, refused.body.reason], [409, 'stale_revision'])
  const outcome = classify(asError(refused))
  assert.deepEqual([outcome.kind, outcome.stale], ['failed', true])
  // The current version is read; the form moves onto it.
  const current = await s.item(made.id)
  const {form: rebased, both} = rebaseEdit(form, loaded, current)
  assert.deepEqual([rebased.outstanding, rebased.counterparty, both], ['275', 'Example Contractor Ltd', []])
  // Negative control: without moving the form, saving again would send the old (empty) counterparty and undo the other change.
  assert.equal(obligationChanges(current, form, parse(current)).changes.counterparty, null)
  const again = obligationChanges(current, rebased, parse(current))
  assert.deepEqual(again.changes, {outstanding: '275000000'})
  assert.equal((await s.w.as(ALICE, 'PATCH', `/api/v1/obligations/item?id=${made.id}`, {expected_revision: current.revision, ...again.changes})).status, 200)
  const final = await s.item(made.id)
  assert.deepEqual([final.outstanding, final.counterparty, final.revision], ['275000000', 'Example Contractor Ltd', 3])
  // The message says what changed and what saving does.
  assert.deepEqual(changedSince(loaded, current), ['counterparty is now Example Contractor Ltd (was none)'])
  const text = staleEditText(loaded, current, both)
  assert.match(text, /^Someone changed this obligation after you opened it, so nothing was saved\. The list has been updated\. Since you opened it, counterparty is now Example Contractor Ltd \(was none\)\. Fields you did not touch now show the current values; your edits are kept\. Check them, then save again, or cancel\.$/)
  assert.doesNotMatch(text, /Reload and try again/)
})

test('M3 when both sides changed the same field, or the record is no longer open, the message says so', async () => {
  const s = await setup()
  const made = await s.make({outstanding: '250000000', due_at: '2026-12-22', label: 'Synthetic contractor payment'})
  const loaded = await s.item(made.id)
  await s.w.as(ALICE, 'PATCH', `/api/v1/obligations/item?id=${made.id}`, {expected_revision: 1, outstanding: '300000000', due_at: '2026-12-29'})
  const current = await s.item(made.id)
  const {form, both} = rebaseEdit({...editFormFor(loaded), outstanding: '275'}, loaded, current)
  assert.deepEqual([form.outstanding, form.due, both], ['275', '2026-12-29', ['outstanding']])
  const text = staleEditText(loaded, current, both)
  assert.match(text, /Since you opened it, due date is now 29 Dec 2026 \(end of day, UTC\) \(was 22 Dec 2026 \(end of day, UTC\)\); and outstanding is now 300 USDG \(was 250 USDG\)\./)
  assert.match(text, /You also edited outstanding: saving keeps your value there and replaces the other one\./)
  // Settled meanwhile: no save is offered.
  await s.w.as(ALICE, 'POST', `/api/v1/obligations/item/settle?id=${made.id}`, {expected_revision: current.revision})
  const settled = await s.item(made.id)
  assert.match(staleEditText(loaded, settled, []), /It is now settled, so it can no longer be edited here\. Close this and check it in the list\.$/)
  assert.match(STALE_UNREAD_TEXT, /nothing was saved\. Its current version could not be read: close this and check the list/)
})

test('M4 a status change from an old copy is refused as stale and is never offered again from that copy', async () => {
  const s = await setup()
  const made = await s.make({outstanding: '250000000', due_at: '2026-12-22', label: 'Synthetic contractor payment'})
  await s.w.as(ALICE, 'PATCH', `/api/v1/obligations/item?id=${made.id}`, {expected_revision: 1, label: 'Synthetic contractor payment (edited)'})
  for (const to of ['settle', 'cancel']) {
    const r = await s.w.as(ALICE, 'POST', `/api/v1/obligations/item/${to}?id=${made.id}`, {expected_revision: 1})
    assert.deepEqual([r.status, r.body.reason], [409, 'stale_revision'], to)
    assert.equal(classify(asError(r)).stale, true)
  }
  assert.equal((await s.item(made.id)).status, 'open', 'nothing was changed')
  assert.match(STALE_DIALOG_TEXT, /so nothing was changed\. The page has been read again: close this, check the record/)
  // Other refusals keep their plain shape (no stale flag), so the dialog still lets them be corrected.
  assert.deepEqual(Object.keys(classify(new ApiError(400, 'invalid_request', null, 'reason'))).sort(), ['kind', 'message'])
  assert.equal(classify(new ApiError(409, 'conflict', 'invalid_transition')).stale, undefined)
})

test('M5 an empty reopen reason gets its own message, and a reason is required by the API too', async () => {
  assert.match(reopenReason(''), /^Enter why it is being reopened, for example "Payment bounced"\. The reason is kept in its history\.$/)
  assert.equal(reopenReason('   '), reopenReason(''))
  assert.equal(reopenReason('Payment bounced'), null)
  const s = await setup()
  const made = await s.make({outstanding: '80000000', due_at: '2026-12-15', label: 'Synthetic domain renewal'})
  await s.w.as(ALICE, 'POST', `/api/v1/obligations/item/settle?id=${made.id}`, {expected_revision: 1})
  assert.equal((await s.w.as(ALICE, 'POST', `/api/v1/obligations/item/reopen?id=${made.id}`, {expected_revision: 2})).status, 400)
})

test('M6 the Obligations page is wired to these rules', () => {
  const view = src('views/ObligationsView.vue'), editor = src('components/ObligationEditor.vue'), dialog = src('components/AppDialog.vue')
  for (const name of ['splitRows(', 'schedulePairs(', 'schedulePath(', 'pastDue(', 'reopenReason'])
    assert.ok(view.includes(name), name)
  assert.match(view, /shared<[^>]*>\(schedulePath\(/, 'schedule reads go through the shared reader')
  assert.match(view, /<ObligationForm v-if="!listFirst"/)
  assert.match(view, /<ObligationForm v-if="listFirst"/)
  assert.match(view, /class="[^"]*sm:hidden/, 'a card layout below the small breakpoint')
  assert.match(view, /Past due/)
  assert.match(view, /validate: reopenReason/)
  for (const name of ['rebaseEdit(', 'staleEditText(', 'STALE_UNREAD_TEXT', '/api/v1/obligations/item?id='])
    assert.ok(editor.includes(name), 'editor: ' + name)
  assert.match(editor, /o\.kind === 'failed' && o\.stale/)
  assert.match(dialog, /o\.kind === 'failed' && o\.stale/)
  assert.match(dialog, /STALE_DIALOG_TEXT/)
  // No retry from a stale copy: the submit button is hidden in that phase, in both dialogs.
  for (const text of [editor, dialog]) assert.match(text, /v-if="phase !== 'uncertain' && phase !== 'blocked'" type="submit"/)
  for (const text of [view, editor, dialog, src('lib/obligationList.ts'), src('components/ObligationForm.vue')]) {
    assert.doesNotMatch(text, /\u2014/)
    assert.doesNotMatch(text, /localStorage|sessionStorage|indexedDB|document\.cookie|v-html|innerHTML|setInterval/)
  }
})
