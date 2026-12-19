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
