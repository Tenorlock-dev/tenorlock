// P3 import validation and diff (MVP-PLAN §12). Pure functions, synthetic rows, no npm packages.
import test from 'node:test'
import assert from 'node:assert/strict'
import { DomainError } from '../src/core.ts'
import { IMPORT_SCHEMA, MAX_IMPORT_ROWS, MAX_IMPORT_BYTES, validateImportFile, validateImportRow, diffImport, MAX_LABEL } from '../src/import.ts'

const USDG = 'eip155:46630/erc20:0x7E955252E15c84f5768B83c41a71F9eba181802F'
const ETH = 'eip155:46630/slip44:60'
const W1 = '0x1111111111111111111111111111111111111111'
const W2 = '0x2222222222222222222222222222222222222222'
const wallets = {[W1]: 'wal_1', [W2.toUpperCase().replace('0X', '0x')]: 'wal_2'}
const row = (extra = {}) => ({source_id: 'inv-1042', wallet: W1, asset: 'USDG', category: 'debt', funding: 'unfunded',
  status: 'open', outstanding: '120.00', due_at: '2026-12-25', label: 'GPU invoice', counterparty: 'Example Compute', ...extra})
const file = (rows, extra = {}) => ({schema: IMPORT_SCHEMA, source: {namespace: 'acme-ap', generated_at: '2026-12-18T09:00:00Z'},
  chain_id: 46630, obligations: rows, ...extra})
const registered = (extra = {}) => ({id: 'obl_1', sourceNs: 'acme-ap', sourceId: 'inv-1042', walletId: 'wal_1', assetId: USDG,
  category: 'debt', funding: 'unfunded', status: 'open', outstanding: '120000000', escrowFundedAmount: null,
  dueAt: '2026-12-25T23:59:59Z', label: 'GPU invoice', counterparty: 'Example Compute', editedSinceImport: false, ...extra})
const diff = (rows, register = []) => diffImport({namespace: 'acme-ap', rows, register, wallets})
const fileError = (doc, field) => assert.throws(() => validateImportFile(doc), e => e instanceof DomainError &&
  e.code === (field === 'obligations#' ? 'payload_too_large' : 'import_invalid') && e.field === field.replace('#', ''), field)

test('the plan example row normalizes to atomic units and UTC', () => {
  assert.deepEqual(validateImportRow(row()), {ok: true, row: {source_id: 'inv-1042', wallet: W1, asset_id: USDG,
    category: 'debt', funding: 'unfunded', status: 'open', outstanding: '120000000', escrow_funded_amount: null,
    due_at: '2026-12-25T23:59:59Z', label: 'GPU invoice', counterparty: 'Example Compute'}})
  const eth = validateImportRow(row({asset: 'ETH', outstanding: '0.000000000000000001', due_at: '2026-12-25T10:00:00+01:00', counterparty: undefined}))
  assert.deepEqual([eth.row.asset_id, eth.row.outstanding, eth.row.due_at, eth.row.counterparty], [ETH, '1', '2026-12-25T09:00:00Z', null])
  const mixed = '0x52908400098527886E0F7030069857D2E4169EE7'
  assert.equal(validateImportRow(row({wallet: mixed})).row.wallet, mixed)
})

test('file checks: schema, namespace, chain, unknown fields and the row cap', () => {
  const ok = validateImportFile(file([row()]))
  assert.deepEqual([ok.namespace, ok.chainId, ok.generatedAt, ok.rows.length], ['acme-ap', 46630, '2026-12-18T09:00:00Z', 1])
  assert.equal(validateImportFile(file([], {source: {namespace: 'x'}})).generatedAt, null)
  fileError(null, 'file')
  fileError([], 'file')
  fileError(file([], {schema: 'tenorlock.obligations/v2'}), 'schema')
  fileError(file([], {extra: 1}), 'extra')
  fileError(file([], {source: 'acme'}), 'source')
  fileError(file([], {source: {namespace: 'acme-ap', owner: 'x'}}), 'source.owner')
  for (const ns of ['manual', 'Acme', '-acme', '', 'a'.repeat(64), 'acme ap', 3]) fileError(file([], {source: {namespace: ns}}), 'source.namespace')
  fileError(file([], {source: {namespace: 'acme', generated_at: '2026-12-18T09:00:00'}}), 'source.generated_at')
  for (const chain of [4663, '46630', 1, undefined]) fileError(file([], {chain_id: chain}), 'chain_id')
  fileError(file({}), 'obligations')
  assert.equal(validateImportFile(file(Array(MAX_IMPORT_ROWS).fill(row()))).rows.length, 500)
  fileError(file(Array(MAX_IMPORT_ROWS + 1).fill(row())), 'obligations#')
  assert.equal(MAX_IMPORT_BYTES, 256 * 1024)
})

test('row rejects: each reason code', () => {
  const cases = [
    ['invalid_row', null, 'not a row'],
    ['unknown_field', 'amount', row({amount: '1'})],
    ['missing_source_id', 'source_id', row({source_id: ''})],
    ['invalid_source_id', 'source_id', row({source_id: 'a\nb'})],
    ['bad_address', 'wallet', row({wallet: '0x123'})],
    ['bad_address', 'wallet', row({wallet: W1 + '0'})],
    ['unknown_asset', 'asset', row({asset: 'USDC'})],
    ['invalid_category', 'category', row({category: 'hold'})],
    ['invalid_funding', 'funding', row({funding: 'paid'})],
    ['invalid_status', 'status', row({status: 'closed'})],
    ['excess_precision', 'outstanding', row({outstanding: '120.0000001'})],
    ['exponent_not_allowed', 'outstanding', row({outstanding: '1.2e2'})],
    ['ambiguous_separator', 'outstanding', row({outstanding: '1,200'})],
    ['signed_amount', 'outstanding', row({outstanding: '-120'})],
    ['invalid_amount', 'outstanding', row({outstanding: 120})],
    ['amount_out_of_range', 'outstanding', row({outstanding: '1' + '0'.repeat(31)})],
    ['missing_due_date', 'due_at', row({due_at: undefined})],
    ['ambiguous_time', 'due_at', row({due_at: '2026-12-25T10:00:00'})],
    ['invalid_time', 'due_at', row({due_at: '2026-02-30'})],
    ['missing_label', 'label', row({label: ''})],
    ['invalid_label', 'label', row({label: ' padded'})],
    ['invalid_label', 'label', row({label: 'x'.repeat(121)})],
    ['invalid_counterparty', 'counterparty', row({counterparty: 'x'.repeat(121)})],
    ['invalid_source_id', 'source_id', row({source_id: 'x'.repeat(201)})],
    ['invalid_counterparty', 'counterparty', row({counterparty: 'tab\there'})],
    ['zero_amount', 'outstanding', row({outstanding: '0.00'})],
    ['funding_mismatch', 'outstanding', row({funding: 'escrow_funded'})],
    ['funding_mismatch', 'escrow_funded_amount', row({funding: 'partially_funded'})],
    ['funding_mismatch', 'escrow_funded_amount', row({escrow_funded_amount: '5'})]
  ]
  for (const [reason, field, raw] of cases) assert.deepEqual(validateImportRow(raw), {ok: false, reason, field}, reason)
  assert.equal(validateImportRow(row({funding: 'escrow_funded', outstanding: '0'})).ok, true)
  assert.equal(validateImportRow(row({status: 'settled', outstanding: '0'})).ok, true)
  assert.equal(validateImportRow(row({funding: 'partially_funded', outstanding: '150', escrow_funded_amount: '100'})).row.escrow_funded_amount, '100000000')
})

test('diff: create, unchanged and update', () => {
  const d = diff([row(), row({source_id: 'inv-2', outstanding: '5'}), row({source_id: 'inv-3', label: 'Renamed'})],
    [registered(), registered({id: 'obl_3', sourceId: 'inv-3'})])
  assert.deepEqual(d.rows.map(r => [r.source_id, r.action, r.obligation_id, r.changed]),
    [['inv-1042', 'unchanged', 'obl_1', []], ['inv-2', 'create', null, []], ['inv-3', 'update', 'obl_3', ['label']]])
  assert.deepEqual(d.summary, {create: 1, update: 1, unchanged: 1, conflict: 0, reject: 0, missing: 0})
  assert.equal(d.rows[1].normalized.outstanding, '5000000')
  assert.equal(d.rows[1].wallet_id, 'wal_1')
  const settle = diff([row({status: 'settled'})], [registered()])
  assert.deepEqual([settle.rows[0].action, settle.rows[0].changed], ['update', ['status']])
})

test('diff: each conflict type', () => {
  const edited = diff([row({outstanding: '100'})], [registered({editedSinceImport: true})])
  assert.deepEqual([edited.rows[0].action, edited.rows[0].reason, edited.rows[0].changed], ['conflict', 'edited_since_import', ['outstanding']])
  assert.equal(diff([row()], [registered({editedSinceImport: true})]).rows[0].action, 'unchanged')
  const moved = diff([row({wallet: W2})], [registered()])
  assert.deepEqual([moved.rows[0].action, moved.rows[0].reason, moved.rows[0].changed], ['conflict', 'identity_changed', ['wallet']])
  const asset = diff([row({asset: 'ETH'})], [registered()])
  assert.deepEqual([asset.rows[0].reason, asset.rows[0].changed[0]], ['identity_changed', 'asset'])
  for (const [from, to, reason] of [['settled', 'open', 'reason_required'], ['cancelled', 'open', 'reason_required'],
    ['settled', 'cancelled', 'invalid_transition'], ['cancelled', 'settled', 'invalid_transition']]) {
    const t = diff([row({status: to})], [registered({status: from})])
    assert.deepEqual([t.rows[0].action, t.rows[0].reason], ['conflict', reason], `${from}->${to}`)
  }
  const closedEdit = diff([row({status: 'settled', label: 'New'})], [registered({status: 'settled'})])
  assert.deepEqual([closedEdit.rows[0].action, closedEdit.rows[0].reason], ['conflict', 'invalid_transition'])
  const dup = diff([row(), row({outstanding: '1'})], [])
  assert.deepEqual(dup.rows.map(r => [r.action, r.reason]), [['conflict', 'duplicate_source_id'], ['conflict', 'duplicate_source_id']])
})

test('diff: rejects keep their reason, unknown wallets are rejected, undated rows are counted', () => {
  const d = diff([row({due_at: null}), row({source_id: 'x', wallet: '0x3333333333333333333333333333333333333333'}), 'junk', row({source_id: 'y', due_at: ''})])
  assert.deepEqual(d.rows.map(r => [r.row_no, r.source_id, r.action, r.reason]), [
    [1, 'inv-1042', 'reject', 'missing_due_date'], [2, 'x', 'reject', 'unknown_wallet'], [3, null, 'reject', 'invalid_row'], [4, 'y', 'reject', 'missing_due_date']])
  assert.equal(d.undated_rejections, 2)
  assert.equal(diff([row({wallet: W2})], []).rows[0].wallet_id, 'wal_2')
})

test('diff: rows missing from a reimport are reported, never cancelled', () => {
  const before = [registered(), registered({id: 'obl_2', sourceId: 'inv-2'}), registered({id: 'obl_3', sourceId: 'inv-3', status: 'settled'}),
    registered({id: 'obl_9', sourceNs: 'other-ns', sourceId: 'inv-9'})]
  const snapshot = JSON.stringify(before)
  const d = diff([row()], before)
  assert.deepEqual(d.missing, [{obligation_id: 'obl_2', source_id: 'inv-2', status: 'open'}, {obligation_id: 'obl_3', source_id: 'inv-3', status: 'settled'}])
  assert.equal(d.summary.missing, 2)
  assert.equal(JSON.stringify(before), snapshot)
  assert.ok(d.rows.every(r => r.normalized === null || r.normalized.status !== 'cancelled'))
})

test('diff is deterministic and handles the 500-row cap', () => {
  const rows = Array.from({length: MAX_IMPORT_ROWS}, (_, i) => row({source_id: 'inv-' + i, outstanding: String(i + 1)}))
  const a = diff(rows, [registered({sourceId: 'inv-0', outstanding: '1000000'})])
  assert.equal(a.summary.create, 499)
  assert.equal(a.summary.unchanged, 1)
  assert.equal(JSON.stringify(a), JSON.stringify(diff(rows, [registered({sourceId: 'inv-0', outstanding: '1000000'})])))
})

// --- Review fixes and owner amendments (D15) ---------------------------------------------------------
test('a duplicate source_id is a conflict even when its other copy is invalid', () => {
  const unknown = '0x3333333333333333333333333333333333333333'
  for (const other of [row({outstanding: '1,0'}), row({wallet: unknown}), row({due_at: null})]) {
    const d = diff([row(), other])
    assert.deepEqual([d.rows[0].action, d.rows[0].reason], ['conflict', 'duplicate_source_id'])
    assert.equal(d.rows[1].action, 'reject')
  }
})

test('addresses keep their written form and match in any case', () => {
  const upper = '0x' + W1.slice(2).toUpperCase()
  const d = diff([row({wallet: upper})], [registered()])
  assert.deepEqual([d.rows[0].action, d.rows[0].wallet_id, d.rows[0].normalized.wallet], ['unchanged', 'wal_1', upper])
  const w2 = diff([row({wallet: W2})], [])
  assert.equal(w2.rows[0].wallet_id, 'wal_2')
})

test('asset identity is compared in canonical form', () => {
  const d = diff([row()], [registered({assetId: USDG.toLowerCase()})])
  assert.equal(d.rows[0].action, 'unchanged')
})

test('every undated row is counted, whatever its first failure', () => {
  const d = diff([row({due_at: undefined, outstanding: '1,0'}), row({source_id: 'b', due_at: ''}), row({source_id: 'c'})])
  assert.equal(d.undated_rejections, 2)
  assert.equal(d.rows[0].reason, 'ambiguous_separator')
})

test('labels and counterparties are limited to 120 characters, the same as the ledger (D18)', () => {
  assert.equal(validateImportRow(row({label: 'x'.repeat(120), counterparty: 'y'.repeat(120), source_id: 'z'.repeat(200)})).ok, true)
  assert.equal(MAX_LABEL, 120)
})
