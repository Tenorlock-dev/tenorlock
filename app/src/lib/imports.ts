// Import preview helpers (P7): the request body for a file, and the resolutions for apply. Every conflict row
// needs exactly one decision before apply is offered (the P5 import contract); nothing is decided by default.
export const CHAIN_ID = 46630
type Row = Record<string, any>

export function importBody(text: string, format: 'json' | 'csv', namespace: string): string {
  return format === 'json' ? text : JSON.stringify({format: 'csv', namespace: namespace.trim(), chain_id: CHAIN_ID, content: text})
}

export type Choice = { decision: '' | 'keep_register' | 'take_import', reason: string }
// Which decisions a conflict accepts: identity changes and duplicate source IDs keep the register only.
export const allowedDecisions = (row: Row) =>
  ['identity_changed', 'duplicate_source_id'].includes(row.reason) ? ['keep_register'] as const : ['keep_register', 'take_import'] as const
export const needsReason = (row: Row, choice: Choice) =>
  choice.decision === 'take_import' && ['reason_required', 'invalid_transition'].includes(row.reason)

export function resolutions(rows: Row[], choices: Record<number, Choice>):
  {ok: true, value: {row_no: number, decision: string, reason?: string}[]} | {ok: false, missing: number[]} {
  const conflicts = rows.filter(r => r.action === 'conflict')
  const missing = conflicts.filter(r => {
    const c = choices[r.row_no]
    return !c || !c.decision || !(allowedDecisions(r) as readonly string[]).includes(c.decision) || (needsReason(r, c) && !c.reason.trim())
  }).map(r => r.row_no)
  if (missing.length) return {ok: false, missing}
  return {ok: true, value: conflicts.map(r => {
    const c = choices[r.row_no]
    return {row_no: r.row_no, decision: c.decision, ...(c.reason.trim() ? {reason: c.reason.trim()} : {})}
  })}
}

export function countByAction(rows: Row[]) {
  const counts: Record<string, number> = {}
  for (const r of rows) counts[r.action] = (counts[r.action] ?? 0) + 1
  return counts
}

// ---- Plain-language help for the import file and every row outcome -------------------------------------------
// The columns, as the parser accepts them (src/import.ts, src/csv.ts). Kept in step by a test.
export const IMPORT_COLUMNS: {name: string, required: boolean, values: string, example: string}[] = [
  {name: 'source_id', required: true, values: 'Your own ID for this obligation, unique in the file. Up to 200 characters.', example: 'inv-2027-001'},
  {name: 'wallet', required: true, values: 'The address of a wallet you watch here (0x and 40 hex digits).', example: '0x1111…1111'},
  {name: 'asset', required: true, values: 'USDG or ETH.', example: 'USDG'},
  {name: 'category', required: true, values: 'debt (already owed) or promise (committed for later).', example: 'debt'},
  {name: 'funding', required: true, values: 'unfunded, partially_funded or escrow_funded.', example: 'unfunded'},
  {name: 'status', required: true, values: 'open, settled or cancelled.', example: 'open'},
  {name: 'outstanding', required: true, values: 'What the wallet still has to pay, in whole units such as 125.50. No separators, signs or exponents. 0 only when fully funded in escrow.', example: '125.50'},
  {name: 'escrow_funded_amount', required: false, values: 'The part already in escrow. Required when partially funded, empty when unfunded.', example: ''},
  {name: 'due_at', required: true, values: 'A date (2027-01-31, meaning the end of that day UTC) or a time with Z or an offset.', example: '2027-01-31'},
  {name: 'label', required: true, values: 'A short name you will recognise. Up to 120 characters.', example: 'API invoice January'},
  {name: 'counterparty', required: false, values: 'Who is owed. Up to 120 characters.', example: 'Example API Ltd'}
]

// Synthetic example rows. The wallet is filled in with one of the operator's own wallets when one exists.
const EXAMPLE_ROWS = [
  {source_id: 'inv-2027-001', asset: 'USDG', category: 'debt', funding: 'unfunded', status: 'open', outstanding: '125.50',
    escrow_funded_amount: '', due_at: '2027-01-31', label: 'API invoice January', counterparty: 'Example API Ltd'},
  {source_id: 'promise-2027-002', asset: 'USDG', category: 'promise', funding: 'partially_funded', status: 'open', outstanding: '40',
    escrow_funded_amount: '60', due_at: '2027-02-15', label: 'Contractor milestone', counterparty: ''}
]
export const PLACEHOLDER_WALLET = '0x0000000000000000000000000000000000000000'
export function exampleCsv(wallet = PLACEHOLDER_WALLET): string {
  const head = IMPORT_COLUMNS.map(c => c.name)
  const lines = EXAMPLE_ROWS.map(r => head.map(h => h === 'wallet' ? wallet : (r as Record<string, string>)[h]).join(','))
  return [head.join(','), ...lines].join('\n') + '\n'
}
export function exampleJson(wallet = PLACEHOLDER_WALLET, namespace = 'my-tracker'): string {
  const obligations = EXAMPLE_ROWS.map(r => Object.fromEntries(Object.entries({...r, wallet}).filter(([, v]) => v !== '')))
  return JSON.stringify({schema: 'tenorlock.obligations/v1', source: {namespace}, chain_id: CHAIN_ID, obligations}, null, 2) + '\n'
}

const FIELD_NAMES: Record<string, string> = {
  source_id: 'source_id', wallet: 'wallet', asset: 'asset', category: 'category', funding: 'funding', status: 'status',
  outstanding: 'outstanding', escrow_funded_amount: 'escrow_funded_amount', due_at: 'due_at', label: 'label', counterparty: 'counterparty'
}
const REJECT_TEXT: Record<string, (field: string) => string> = {
  invalid_row: () => 'This row is not a set of named fields.',
  unknown_field: f => `"${f}" is not a column TENORLOCK reads. Remove it.`,
  bad_address: () => 'The wallet is not an address (0x and 40 hex digits).',
  bad_checksum: () => 'The wallet address mixes upper and lower case but is not a valid checksum. Write it all in lower case.',
  unknown_asset: () => 'The asset must be USDG or ETH.',
  unknown_wallet: () => 'This wallet is not watched here. Add it under Wallets first.',
  excess_precision: f => `${f} has more decimal places than the asset allows (USDG 6, ETH 18).`,
  exponent_not_allowed: f => `${f} uses an exponent. Write the amount in full.`,
  ambiguous_separator: f => `${f} has a separator. Use digits and one dot only, such as 1250.50.`,
  signed_amount: f => `${f} has a sign. Write it without + or -.`,
  invalid_amount: f => `${f} is not an amount such as 125.50.`,
  amount_out_of_range: f => `${f} is too large.`,
  zero_amount: () => 'An open obligation needs an outstanding amount above 0, unless it is fully funded in escrow.',
  funding_mismatch: f => f === 'outstanding' ? 'Fully funded in escrow means outstanding is 0.'
    : 'escrow_funded_amount does not match the funding: required when partially funded, empty when unfunded.',
  missing_due_date: () => 'The due date is missing. TENORLOCK never invents one.',
  ambiguous_time: () => 'The due time has no time zone. Add Z or an offset, or give a date only.',
  invalid_time: () => 'The due date is not a valid date or time.'
}
const CONFLICT_TEXT: Record<string, string> = {
  duplicate_source_id: 'The same source_id appears more than once in this file. Only "Keep the register" is possible; fix the file and import again.',
  identity_changed: 'The file moves this obligation to another wallet or asset. That is never applied from a file: keep the register, or record a new obligation.',
  invalid_transition: 'The file changes the status in a way that is not allowed directly, such as settled back to open.',
  reason_required: 'The file reopens a settled or cancelled obligation. Taking the import needs your reason.',
  edited_since_import: 'You changed this obligation here after the last import. Choose which version to keep.'
}

// One sentence on why a preview row got its action. Codes the dashboard does not know are shown as they came.
export function rowExplanation(row: Row): string {
  const field = row.field ? (FIELD_NAMES[row.field] ?? row.field) : 'A field'
  if (row.action === 'reject') {
    const reason = String(row.reason ?? '')
    if (REJECT_TEXT[reason]) return REJECT_TEXT[reason](field)
    if (reason.startsWith('missing_')) return `${field} is required but empty.`
    if (reason.startsWith('invalid_')) return `${field} has a value TENORLOCK does not accept.`
    return reason.replaceAll('_', ' ') || 'Rejected.'
  }
  if (row.action === 'conflict') return CONFLICT_TEXT[row.reason] ?? String(row.reason ?? 'Needs a decision.').replaceAll('_', ' ')
  if (row.action === 'create') return row.possible_duplicate_of
    ? `New. It may duplicate ${String(row.possible_duplicate_of).startsWith('row:') ? 'row ' + String(row.possible_duplicate_of).slice(4) + ' of this file' : 'an open obligation'}: same wallet, asset, amount, due date and counterparty. Check before applying.`
    : 'New obligation.'
  if (row.action === 'update') return row.changed?.length ? `Changes ${row.changed.join(', ')}.` : 'Update.'
  if (row.action === 'unchanged') return 'Already recorded exactly like this.'
  if (row.action === 'missing') return 'Recorded from this source before, but not in this file. Nothing is cancelled.'
  return ''
}

// A whole-file refusal (422 import_invalid), by the field the API names.
export function fileErrorText(field: string | null): string {
  if (!field) return 'The import file is not valid.'
  if (field === 'header') return 'The CSV header is not valid: every column must be one TENORLOCK reads, each once, and the required ones present.'
  if (/^line:[0-9]+$/.test(field)) return `The CSV is not valid at line ${field.slice(5)}: a wrong number of cells or an open quote.`
  const known: Record<string, string> = {
    file: 'The file is not a JSON import document.',
    schema: 'The JSON "schema" must be "tenorlock.obligations/v1".',
    source: 'The JSON needs a "source" object with a "namespace".',
    'source.namespace': 'The source namespace must be lower-case letters, digits and hyphens (up to 63), and not "manual".',
    'source.generated_at': 'source.generated_at must be a time with Z or an offset.',
    chain_id: 'chain_id must be 46630 (Robinhood Chain Testnet).',
    obligations: 'The JSON needs an "obligations" list.',
    format: 'Choose JSON or CSV.',
    namespace: 'The source namespace must be lower-case letters, digits and hyphens (up to 63), and not "manual".'
  }
  return known[field] ?? `The import file is not valid: ${field.replaceAll('_', ' ')}.`
}
