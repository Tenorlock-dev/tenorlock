// The outbound RPC ceiling (D30, D32; ledger table rpc_budget, migration 0007, and control table rpc_spend,
// control migration 0004). Every attempt to the public testnet endpoint takes one unit before it is sent:
//   1. find the open window for this subject in the ledger (fixed start and expiry, the subject listed, not used up);
//   2. take a unit in the control copy (insert or raise, only while below the cap), in one atomic statement;
//   3. take the same unit in the ledger (only while below the cap and not expired), in one atomic statement.
// Both counts only rise, each under its own CHECK. Step 2 before step 3 means a failure between them over-counts,
// never under-counts. A restore of either database alone cannot reopen a consumed window, because the other still
// holds the higher count; an expired window cannot reopen at all. Anything other than a unit granted by both
// (no window, expired, subject not listed, cap reached, a database missing or failing) refuses, and the caller sends
// nothing.
import { RpcBudgetError } from '../chain/rpc.ts'
import { isoSeconds } from './util.ts'

export const WINDOW_SQL = `SELECT id, cap FROM rpc_budget
  WHERE source_id = ? AND starts_at <= ? AND expires_at > ? AND used < cap AND EXISTS (SELECT 1 FROM json_each(subjects) WHERE value = ?)
  ORDER BY expires_at, id LIMIT 1`
export const SPEND_SQL = `INSERT INTO rpc_spend (budget_id, used) VALUES (?, 1)
  ON CONFLICT (budget_id) DO UPDATE SET used = used + 1 WHERE rpc_spend.used < ? RETURNING used`
export const RESERVE_SQL = `UPDATE rpc_budget SET used = used + 1 WHERE id = ? AND used < cap AND expires_at > ? RETURNING used, cap`

export type BudgetStores = { ledger: D1Database | undefined, control: D1Database | undefined }

export async function reserveRpc(stores: BudgetStores, sourceId: string, subject: string, nowMs: number): Promise<void> {
  const at = isoSeconds(nowMs)
  let granted: boolean
  try {
    if (!stores.ledger || !stores.control) throw new Error('a budget store is missing')
    const window = await stores.ledger.prepare(WINDOW_SQL).bind(sourceId, at, at, subject.toLowerCase()).first<{id: string, cap: number}>()
    if (!window) throw new RpcBudgetError('no_unit')
    const spent = await stores.control.prepare(SPEND_SQL).bind(window.id, window.cap).first()
    if (!spent) throw new RpcBudgetError('no_unit')
    granted = !!await stores.ledger.prepare(RESERVE_SQL).bind(window.id, at).first()
  } catch (error) {
    if (error instanceof RpcBudgetError) throw error
    throw new RpcBudgetError('accounting_failed')
  }
  if (!granted) throw new RpcBudgetError('no_unit')
}
