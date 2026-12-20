// Dashboard data entry and maintenance: import templates and schema help, plain-language import results and
// errors, readable dates and codes, the obligation edit body, specific "no result" headlines and the absence of
// browser prompt dialogs. Presentation only: these tests check that the wording follows what the API and the
// parser actually return, that templates import cleanly, and that an edit sends only what changed.
// Plain TypeScript with no Vue import, run on real API bodies from the app where it matters.
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { ALICE, world } from './app-world.mjs'
import { agentWorld, A1, usdg } from './agent-world.mjs'
import { CSV_COLUMNS } from '../src/csv.ts'
import { diffImport } from '../src/import.ts'
import { REASONS } from '../src/core.ts'
import { IMPORT_COLUMNS, exampleCsv, exampleJson, rowExplanation, fileErrorText, importBody, PLACEHOLDER_WALLET } from '../app/src/lib/imports.ts'
import { formatInstant, formatDue, dueDay, codeText, sourceText } from '../app/src/lib/display.ts'
import { obligationChanges, closingEffect } from '../app/src/lib/edits.ts'
import { classify, send } from '../app/src/lib/pending.ts'
import { explain, unavailableHeadline } from '../app/src/lib/explain.ts'
import { ApiError, messageFor } from '../app/src/lib/api.ts'
import { toBaseUnits } from '../app/src/lib/amounts.ts'

const ROW = {source_id: 'a-1', wallet: A1, asset: 'USDG', category: 'debt', funding: 'unfunded', status: 'open', outstanding: '120.00',
  due_at: '2026-12-25', label: 'Synthetic invoice'}

test('E1. the documented columns are exactly the columns the parser reads, in the same order', () => {
  assert.deepEqual(IMPORT_COLUMNS.map(c => c.name), [...CSV_COLUMNS])
  assert.deepEqual(IMPORT_COLUMNS.filter(c => !c.required).map(c => c.name), ['escrow_funded_amount', 'counterparty'])
})

test('E2. the downloadable templates are the generated examples, with a placeholder wallet', () => {
  const dir = new URL('../app/public/templates/', import.meta.url)
  assert.equal(readFileSync(new URL('tenorlock-obligations-example.csv', dir), 'utf8'), exampleCsv())
  assert.equal(readFileSync(new URL('tenorlock-obligations-example.json', dir), 'utf8'), exampleJson())
  assert.ok(exampleCsv().includes(PLACEHOLDER_WALLET))
})

test('E3. with a watched wallet filled in, both examples preview as new rows with nothing rejected', async () => {
  const w = world()
  assert.equal((await w.as(ALICE, 'POST', '/api/v1/wallets', {address: A1, label: 'Synthetic treasury'})).status, 200)
  const fromJson = await w.as(ALICE, 'POST', '/api/v1/imports', JSON.parse(exampleJson(A1)))
  assert.equal(fromJson.status, 201, JSON.stringify(fromJson.body))
  assert.deepEqual(fromJson.body.rows.map(r => r.action), ['create', 'create'])
  const fromCsv = await w.as(ALICE, 'POST', '/api/v1/imports', JSON.parse(importBody(exampleCsv(A1), 'csv', 'my-csv')))
  assert.equal(fromCsv.status, 201, JSON.stringify(fromCsv.body))
  assert.deepEqual(fromCsv.body.rows.map(r => r.action), ['create', 'create'])
  // The placeholder wallet is not watched, so the unedited template explains exactly that.
  const placeholder = await w.as(ALICE, 'POST', '/api/v1/imports', JSON.parse(exampleJson()))
  assert.deepEqual(placeholder.body.rows.map(r => r.reason), ['unknown_wallet', 'unknown_wallet'])
  assert.match(rowExplanation(placeholder.body.rows[0]), /not watched here. Add it under Wallets/)
})

test('E4. every rejection the parser can give is explained in words, never as a bare code', () => {
  const rows = [
    'not a row', {...ROW, extra: 'x'}, {...ROW, source_id: ''}, {...ROW, wallet: '0x12'},
    {...ROW, wallet: '0xAbCdEf0123456789abcdef0123456789ABCDEF01'}, {...ROW, asset: 'DOGE'}, {...ROW, category: 'loan'},
    {...ROW, funding: 'some'}, {...ROW, status: 'paid'}, {...ROW, outstanding: '1.1234567'}, {...ROW, outstanding: '1e3'},
    {...ROW, outstanding: '1,200'}, {...ROW, outstanding: '-5'}, {...ROW, outstanding: 'abc'}, {...ROW, outstanding: '0'},
    {...ROW, funding: 'escrow_funded', outstanding: '5'}, {...ROW, funding: 'partially_funded'}, {...ROW, escrow_funded_amount: '3'},
    {...ROW, due_at: ''}, {...ROW, due_at: '2026-12-25T10:00:00'}, {...ROW, due_at: '2026-13-45'}, {...ROW, label: ''},
    {...ROW, label: 'x'.repeat(121)}, {...ROW, counterparty: ' padded '}
  ].map((r, i) => typeof r === 'object' ? {...r, source_id: r.source_id === '' ? '' : `r-${i}`} : r)
  const diff = diffImport({namespace: 'acme', rows, register: [], wallets: {[A1]: 'wal_1'}})
  const rejected = diff.rows.filter(r => r.action === 'reject')
  assert.equal(rejected.length, rows.length, JSON.stringify(diff.rows.filter(r => r.action !== 'reject')))
  for (const r of rejected) {
    const text = rowExplanation(r)
    assert.ok(text.length > 15, `${r.reason}: ${text}`)
    assert.ok(!text.includes(r.reason) || !r.reason.includes('_'), `${r.reason} is shown as a bare code: ${text}`)
  }
})

test('E5. every conflict and every other row result has its own explanation', () => {
  for (const reason of ['duplicate_source_id', 'identity_changed', 'invalid_transition', 'reason_required', 'edited_since_import']) {
    const text = rowExplanation({action: 'conflict', reason})
    assert.ok(!text.includes(reason) && text.length > 30, `${reason}: ${text}`)
  }
  assert.match(rowExplanation({action: 'create', possible_duplicate_of: 'row:3'}), /duplicate row 3 of this file/)
  assert.match(rowExplanation({action: 'create', possible_duplicate_of: 'obl_x'}), /duplicate an open obligation/)
  assert.match(rowExplanation({action: 'update', changed: ['outstanding', 'due_at']}), /Changes outstanding, due_at/)
  assert.match(rowExplanation({action: 'missing'}), /Nothing is cancelled/)
  assert.equal(rowExplanation({action: 'reject', reason: 'brand_new_code', field: null}), 'brand new code', 'an unknown code is shown, not hidden')
})

test('E6. whole-file refusals from the real API say what is wrong', async () => {
  const w = world()
  const bad = async body => (await w.as(ALICE, 'POST', '/api/v1/imports', body)).body
  const header = await bad({format: 'csv', namespace: 'x', chain_id: 46630, content: 'source_id,wallet,colour\n'})
  assert.match(messageFor(new ApiError(422, header.error, null, header.field)), /CSV header is not valid/)
  const schema = await bad({schema: 'other', source: {namespace: 'x'}, chain_id: 46630, obligations: []})
  assert.match(messageFor(new ApiError(422, schema.error, null, schema.field)), /tenorlock.obligations\/v1/)
  const chain = await bad({schema: 'tenorlock.obligations/v1', source: {namespace: 'x'}, chain_id: 1, obligations: []})
  assert.match(messageFor(new ApiError(422, chain.error, null, chain.field)), /46630/)
  assert.match(fileErrorText('line:7'), /line 7/)
  assert.equal(fileErrorText(null), 'The import file is not valid.')
})

test('E7. dates are written in UTC words, and a missing value is never given a default', () => {
  assert.equal(formatInstant('2026-12-20T10:08:59Z'), '20 Dec 2026, 10:08 UTC')
  assert.equal(formatInstant('2027-01-05'), '5 Jan 2027')
  assert.equal(formatInstant(null), 'Never')
  assert.equal(formatInstant(null, 'never'), 'never')
  assert.equal(formatInstant('yesterday'), 'yesterday', 'an unexpected value is shown as it came')
  assert.equal(formatDue('2026-12-31T23:59:59Z'), '31 Dec 2026 (end of day, UTC)')
  assert.equal(formatDue('2026-12-31T12:00:00Z'), '31 Dec 2026, 12:00 UTC')
  assert.equal(formatDue(null), 'No due date')
  assert.equal(dueDay('2026-12-31T23:59:59Z'), '2026-12-31')
  assert.equal(codeText('funding', 'partially_funded'), 'Partly funded in escrow')
  assert.equal(codeText('status', 'brand_new'), 'brand new')
  assert.equal(codeText('status', null), 'Unknown')
  assert.equal(sourceText('manual', 'obl_1'), 'Entered here')
  assert.equal(sourceText('acme', 'inv-1'), 'Import acme, ID inv-1')
})

test('E8. an edit sends only what changed, never rewrites a stored time, and clears a counterparty with null', () => {
  const row = {label: 'Invoice', due_at: '2026-12-31T12:00:00Z', counterparty: 'Example Ltd', category: 'debt', funding: 'unfunded',
    outstanding: '125000000', escrow_funded_amount: null, asset_id: 'USDG'}
  const parse = text => toBaseUnits(text, 'USDG')
  const same = {label: 'Invoice', due: '2026-12-31', counterparty: 'Example Ltd', category: 'debt', funding: 'unfunded', outstanding: '125', escrow: ''}
  assert.deepEqual(obligationChanges(row, same, parse), {ok: true, changes: {}})
  assert.deepEqual(obligationChanges(row, {...same, counterparty: ' '}, parse).changes, {counterparty: null})
  assert.deepEqual(obligationChanges(row, {...same, due: '2027-01-02', outstanding: '100.5'}, parse).changes, {due_at: '2027-01-02', outstanding: '100500000'})
  assert.deepEqual(obligationChanges(row, {...same, funding: 'escrow_funded', escrow: '125'}, parse).changes,
    {funding: 'escrow_funded', outstanding: '0', escrow_funded_amount: '125000000'})
  assert.match(obligationChanges(row, {...same, outstanding: '1,000'}, parse).message, /^Outstanding: .*separators/)
  assert.equal(obligationChanges(row, {...same, label: ' '}, parse).ok, false)
})

test('E9. the edit body is accepted by the existing amend route, and the assessment follows the register', async () => {
  const {w, a} = await agentWorld()
  const list = (await w.as(ALICE, 'GET', '/api/v1/obligations')).body.obligations
  const row = list.find(o => o.label === 'Synthetic payroll run')
  const form = {label: 'Payroll, renamed', due: '2027-01-15', counterparty: 'Example Payroll', category: 'promise', funding: 'unfunded', outstanding: '150', escrow: ''}
  const r = obligationChanges(row, form, text => toBaseUnits(text, row.asset_id))
  assert.deepEqual(Object.keys(r.changes).sort(), ['category', 'counterparty', 'due_at', 'label', 'outstanding'])
  const saved = await w.as(ALICE, 'PATCH', `/api/v1/obligations/item?id=${row.id}`, {expected_revision: row.revision, ...r.changes})
  assert.equal(saved.status, 200, JSON.stringify(saved.body))
  const after = (await w.as(ALICE, 'GET', `/api/v1/obligations/item?id=${row.id}`)).body
  assert.deepEqual([after.label, after.due_at, after.counterparty, after.category, after.outstanding, after.revision],
    ['Payroll, renamed', '2027-01-15T23:59:59Z', 'Example Payroll', 'promise', usdg(150), row.revision + 1])
  const stale = await w.as(ALICE, 'PATCH', `/api/v1/obligations/item?id=${row.id}`, {expected_revision: row.revision, label: 'Lost update'})
  assert.equal(stale.status, 409, 'an edit from an old copy is refused, not applied')
  const m = explain((await w.as(ALICE, 'GET', `/api/v1/assess?wallet=${a.wallet}&asset=USDG`)).body, {[row.id]: after.label})
  assert.deepEqual(m.lines.map(l => [l.label, l.amount]).slice(0, 4),
    [['Observed balance', '1,000 USDG'], ['Payroll, renamed', '150 USDG'], ['Reserve', '100 USDG'], ['Available', '750 USDG']])
})

test('E10. "no result" headlines name the cause the assessment carries, and stay general otherwise', async () => {
  const {w, other, a} = await agentWorld()
  const noReserve = explain((await w.as(ALICE, 'GET', `/api/v1/assess?wallet=${other}&asset=USDG`)).body)
  assert.match(noReserve.headline, /^No result: /)
  assert.notEqual(noReserve.headline, unavailableHeadline([]))
  const off = world()   // chain reads off
  const wallet = (await off.as(ALICE, 'POST', '/api/v1/wallets', {address: A1, label: 'T'})).body.id
  assert.equal(explain((await off.as(ALICE, 'GET', `/api/v1/assess?wallet=${wallet}&asset=USDG`)).body).headline,
    'No result: 2 required inputs are missing or invalid.', 'no balance and no reserve')
  await off.as(ALICE, 'PUT', `/api/v1/reserves/item?wallet=${wallet}&asset=USDG`, {amount: '0'})
  assert.equal(explain((await off.as(ALICE, 'GET', `/api/v1/assess?wallet=${wallet}&asset=USDG`)).body).headline,
    'No result: the balance could not be read.')
  assert.match(unavailableHeadline(['balance_unavailable', 'rpc_rate_limited']), /limited requests/)
  for (const reason of REASONS) assert.match(unavailableHeadline([reason]), /^No result: /, reason)
  const fine = explain((await w.as(ALICE, 'GET', `/api/v1/assess?wallet=${a.wallet}&asset=USDG`)).body)
  assert.doesNotMatch(fine.headline, /^No result/)
  assert.ok(!fine.lines.some(l => /obl_/.test(l.label)), 'no raw obligation ID in the lines')
})

test('E11. field errors name the field in words; a bad checksum says so', () => {
  assert.equal(messageFor(new ApiError(400, 'invalid_request', null, 'due_at')), 'Check the due date.')
  assert.match(messageFor(new ApiError(400, 'invalid_request', 'bad_checksum', 'address')), /not a valid checksum/)
  assert.equal(messageFor(new ApiError(400, 'invalid_request', null, 'body')), 'The request is not valid.')
})

test('E12. the dashboard uses no browser prompt or confirm dialogs', () => {
  const files = readdirSync(new URL('../app/src', import.meta.url), {recursive: true}).filter(f => /\.(vue|ts)$/.test(f))
  for (const f of files) {
    const text = readFileSync(new URL('../app/src/' + f, import.meta.url), 'utf8')
    assert.ok(!/window\.(prompt|confirm|alert)\s*\(/.test(text), `${f} uses a browser dialog`)
  }
})

test('E13. settling or cancelling an obligation always asks first, through the dialog', () => {
  const view = readFileSync(new URL('../app/src/views/ObligationsView.vue', import.meta.url), 'utf8')
  const template = view.slice(view.indexOf('<template>'))
  assert.ok(!/@click="move\(/.test(template), 'a status change is wired straight to a button')
  assert.match(template, /@click="confirmMove\(r, 'settle'\)"/)
  assert.match(template, /@click="confirmMove\(r, 'cancel'\)"/)
  assert.match(template, /@click="reopen\(r\)"/)
  assert.match(view, /title: `Cancel \$\{r\.label\}\?`[^}]*danger: true/)
})

test('E14. the Settle and Cancel explanation follows the recorded funding, and never claims a gain for escrow-funded rows', () => {
  assert.match(closingEffect('unfunded', '150 USDG'), /^Its outstanding amount \(150 USDG\) stops reducing available funds\./)
  assert.match(closingEffect('partially_funded', '40 USDG'), /^The remaining outstanding amount \(40 USDG, the part not in escrow\) stops reducing/)
  const escrow = closingEffect('escrow_funded', '0 USDG')
  assert.match(escrow, /already excluded from deductions: this does not increase available funds/)
  assert.doesNotMatch(escrow, /stops reducing/)
  for (const f of ['unfunded', 'partially_funded', 'escrow_funded', 'something_new']) assert.match(closingEffect(f, 'x'), /Only reopening it, with a reason, brings it back\.$/)
  assert.match(closingEffect('something_new', 'x'), /could not be determined/, 'an unknown funding is not guessed')
})

test('E15. a dialog request is classified honestly: a refusal changed nothing, anything else is unknown', () => {
  assert.equal(classify(new ApiError(409, 'conflict', 'stale_revision')).kind, 'failed')
  assert.equal(classify(new ApiError(400, 'invalid_request', null, 'label')).kind, 'failed')
  assert.equal(classify(new ApiError(401, 'unauthenticated')).kind, 'signed_out')
  for (const e of [new ApiError(0, 'network'), new ApiError(500, 'internal_error'), new ApiError(503, 'unexpected_response'), new TypeError('x')]) {
    const o = classify(e)
    assert.equal(o.kind, 'uncertain', String(e))
    assert.match(o.message, /may or may not have been applied/)
    assert.doesNotMatch(o.message, /Nothing was changed/, 'an unknown result never claims nothing changed')
  }
})

test('E16. a slow request is reported as slow, then unknown, and its late answer is still delivered; it is sent once', async () => {
  let calls = 0
  let release
  const request = () => { calls++; return new Promise(r => { release = r }) }
  const events = []
  const outcome = await send(request, {slowMs: 10, giveUpMs: 40, onSlow: () => events.push('slow'), onLate: o => events.push('late:' + o.kind)})
  assert.equal(outcome.kind, 'uncertain')
  assert.match(outcome.message, /^No answer after [0-9]+ seconds, so the change may or may not have been applied/)
  assert.deepEqual(events, ['slow'])
  release({ok: true})
  await new Promise(r => setTimeout(r, 5))
  assert.deepEqual(events, ['slow', 'late:done'])
  assert.equal(calls, 1)
  // A quick answer never reports slow and never calls onLate.
  const quick = []
  const ok = await send(async () => 'v', {slowMs: 50, giveUpMs: 100, onSlow: () => quick.push('slow'), onLate: () => quick.push('late')})
  assert.deepEqual([ok.kind, ok.value, quick], ['done', 'v', []])
  await new Promise(r => setTimeout(r, 120))
  assert.deepEqual(quick, [], 'timers are cleared once answered')
  const refused = await send(async () => { throw new ApiError(409, 'conflict', 'stale_revision') }, {slowMs: 50, giveUpMs: 100, onSlow() {}, onLate() {}})
  assert.equal(refused.kind, 'failed')
})

test('E17. a repeated status change from the same copy is refused by the API, never applied twice', async () => {
  const {w} = await agentWorld()
  const row = (await w.as(ALICE, 'GET', '/api/v1/obligations')).body.obligations[0]
  const first = await w.as(ALICE, 'POST', `/api/v1/obligations/item/settle?id=${row.id}`, {expected_revision: row.revision})
  const again = await w.as(ALICE, 'POST', `/api/v1/obligations/item/settle?id=${row.id}`, {expected_revision: row.revision})
  assert.equal(first.status, 200)
  assert.equal(again.status, 409)
  assert.equal(classify(new ApiError(again.status, again.body.error, again.body.reason, again.body.field)).kind, 'failed')
  assert.equal((await w.as(ALICE, 'GET', `/api/v1/obligations/item?id=${row.id}`)).body.revision, row.revision + 1, 'one change only')
})

test('E18. both dialogs send once, cannot be dismissed while a request runs, and offer no retry after an unknown result', () => {
  for (const name of ['AppDialog.vue', 'ObligationEditor.vue']) {
    const src = readFileSync(new URL('../app/src/components/' + name, import.meta.url), 'utf8')
    // 'blocked': refused because the record changed meanwhile; retrying that copy cannot succeed, so no retry either.
    assert.match(src, /if \((?:!a \|\| )?busy\.value \|\| phase\.value === 'uncertain' \|\| phase\.value === 'blocked'\) return/, `${name}: submit is not guarded`)
    assert.match(src, /function dismiss\(\) \{\n  if \(busy\.value\) return/, `${name}: dismiss is not guarded`)
    assert.match(src, /if \(event\.key === 'Escape' && busy\.value\) event\.preventDefault\(\)/, `${name}: Escape is not stopped`)
    assert.match(src, /function onClose\(\) \{\n  if \(busy\.value\) \{ el\.value\?\.showModal\(\); return \}/, `${name}: a forced close is not undone`)
    assert.match(src, /v-if="phase !== 'uncertain' && phase !== 'blocked'" type="submit"/, `${name}: retry offered after an unknown result or a stale refusal`)
    assert.match(src, /role="status"/, `${name}: no announced processing state`)
    assert.match(src, /aria-busy=/, `${name}: no aria-busy`)
    assert.match(src, /send\(\(\) =>/, `${name}: not sent through the single-send helper`)
  }
})
