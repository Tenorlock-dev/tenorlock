// The G2a synthetic import (scripts/g2a-import.mjs) is a valid, full-size document for the app's own validator.
import test from 'node:test'
import assert from 'node:assert/strict'
import { importDocument, ROWS } from '../scripts/g2a-import.mjs'
import { validateImportFile, validateImportRow, MAX_IMPORT_ROWS, MAX_IMPORT_BYTES } from '../src/import.ts'

const ADDRESS = '0xe86477122e38e4f9d6F15faabFB0F2e9fB7962de'

test('GI1. 500 rows, within the byte limit, every row valid, unique source IDs, both funding kinds', () => {
  const doc = importDocument(ADDRESS)
  assert.equal(ROWS, MAX_IMPORT_ROWS)
  assert.ok(Buffer.byteLength(JSON.stringify(doc, null, 1) + '\n') <= MAX_IMPORT_BYTES)
  const file = validateImportFile(doc)
  assert.equal(file.rows.length, 500)
  const checked = file.rows.map(validateImportRow)
  assert.ok(checked.every(c => c.ok), JSON.stringify(checked.find(c => !c.ok)))
  assert.equal(new Set(checked.map(c => c.row.source_id)).size, 500)
  assert.deepEqual([...new Set(checked.map(c => c.row.funding))].sort(), ['escrow_funded', 'unfunded'])
  assert.ok(checked.every(c => c.row.wallet.toLowerCase() === ADDRESS.toLowerCase()))
})

test('GI2. the same input gives the same document; a malformed address is refused', () => {
  assert.deepEqual(importDocument(ADDRESS), importDocument(ADDRESS))
  for (const bad of [undefined, '', '0x123', 'e86477122e38e4f9d6F15faabFB0F2e9fB7962de', ADDRESS + '0']) assert.throws(() => importDocument(bad), /--address/)
})
