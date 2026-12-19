// The outbound RPC ceiling (D30; table rpc_budget, migration 0007). Every attempt to the public testnet endpoint
// takes one unit before it is sent. The reservation is one UPDATE ... RETURNING, so concurrent requests cannot
// both take the last unit, and the table's CHECK (used <= cap) refuses any overshoot even if they tried.
// Anything other than a granted unit (no open window, an expired one, a subject not on its list, the cap
// reached, or the database failing) is a refusal, and the caller sends nothing.
import { RpcBudgetError } from '../chain/rpc.ts'
import { isoSeconds } from './util.ts'

export const RESERVE_SQL = `UPDATE rpc_budget SET used = used + 1 WHERE id = (SELECT id FROM rpc_budget
    WHERE source_id = ? AND starts_at <= ? AND expires_at > ? AND used < cap AND EXISTS (SELECT 1 FROM json_each(subjects) WHERE value = ?)
    ORDER BY expires_at, id LIMIT 1)
  AND used < cap RETURNING used, cap`

export async function reserveRpc(db: D1Database, sourceId: string, subject: string, nowMs: number): Promise<void> {
  const at = isoSeconds(nowMs)
  let row: Record<string, unknown> | null
  try {
    row = await db.prepare(RESERVE_SQL).bind(sourceId, at, at, subject.toLowerCase()).first()
  } catch {
    throw new RpcBudgetError('accounting_failed')
  }
  if (!row) throw new RpcBudgetError('no_unit')
}
