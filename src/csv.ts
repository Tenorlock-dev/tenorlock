// CSV import (MVP-PLAN §12). Pure, like import.ts. CSV is a second spelling of the canonical JSON import:
// csvToImportDoc returns the same document a JSON upload would carry, so both go through one validator
// and one diff, and the same rows normalize identically (JSON and CSV parity).
import { CHAIN_ID, DomainError } from './core.ts'
import { IMPORT_SCHEMA, MAX_IMPORT_ROWS } from './import.ts'

export const CSV_COLUMNS = ['source_id', 'wallet', 'asset', 'category', 'funding', 'status', 'outstanding',
  'escrow_funded_amount', 'due_at', 'label', 'counterparty'] as const
const REQUIRED = ['source_id', 'wallet', 'asset', 'category', 'funding', 'status', 'outstanding', 'due_at', 'label']

// RFC 4180: comma separated, fields optionally quoted with "", a doubled quote inside quotes, CRLF or LF
// line ends. A structural error rejects the whole file with import_invalid and the line at fault.
export function parseCsv(text: string): string[][] {
  const invalid = (line: number) => new DomainError('import_invalid', `line:${line}`)
  const records: string[][] = []
  let row: string[] = [], field = '', quoted = false, line = 1, quoteLine = 1, i = 0, fieldStart = true
  if (text.charCodeAt(0) === 0xfeff) i = 1   // a UTF-8 byte order mark is dropped
  for (; i < text.length; i++) {
    const c = text[i]
    if (quoted) {
      if (c === '"') {
        if (text[i + 1] === '"') { field += '"'; i++ }
        else {
          quoted = false
          const next = text[i + 1]
          if (next !== undefined && next !== ',' && next !== '\n' && next !== '\r') throw invalid(line)
        }
      } else { if (c === '\n') line++; field += c }
      continue
    }
    if (c === '"') { if (!fieldStart) throw invalid(line); quoted = true; quoteLine = line; fieldStart = false; continue }
    if (c === ',') { row.push(field); field = ''; fieldStart = true; continue }
    if (c === '\r') { if (text[i + 1] !== '\n') throw invalid(line); continue }
    if (c === '\n') { row.push(field); records.push(row); row = []; field = ''; fieldStart = true; line++; continue }
    field += c
    fieldStart = false
  }
  if (quoted) throw invalid(quoteLine)   // the line where the unterminated quote opened
  if (field !== '' || row.length) { row.push(field); records.push(row) }
  return records.filter(r => !(r.length === 1 && r[0] === ''))   // blank lines carry no row
}

// Builds the canonical import document from CSV text plus the metadata chosen in the upload form.
// An empty cell means the field is absent, exactly as if the JSON row had left it out.
export function csvToImportDoc(text: string, meta: {namespace: unknown, chain_id: unknown}) {
  const records = parseCsv(text)
  if (!records.length) throw new DomainError('import_invalid', 'header')
  const header = records[0]
  const known = new Set<string>(CSV_COLUMNS)
  if (header.some(h => !known.has(h)) || new Set(header).size !== header.length || REQUIRED.some(r => !header.includes(r)))
    throw new DomainError('import_invalid', 'header')
  if (records.length - 1 > MAX_IMPORT_ROWS) throw new DomainError('payload_too_large', 'obligations')
  const obligations = records.slice(1).map((cells, n) => {
    if (cells.length !== header.length) throw new DomainError('import_invalid', `line:${n + 2}`)
    const row: Record<string, string> = {}
    header.forEach((h, k) => { if (cells[k] !== '') row[h] = cells[k] })
    return row
  })
  return {schema: IMPORT_SCHEMA, source: {namespace: meta.namespace}, chain_id: meta.chain_id ?? CHAIN_ID, obligations}
}
