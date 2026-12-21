// Two daily counters in the lab database, both taken in one atomic conditional statement and both bounded again
// by the schema (migrations-lab/0001_lab.sql):
// - lab_issue: passes issued per address key per UTC day. A slot is reserved before any chain read, so a refusal
//   costs no RPC; it is released if no pass results. Concurrent verifies cannot exceed the limit. A failed
//   release over-counts, which fails safe.
// - lab_rpc_spend: RPC attempts per UTC day across the lab, taken before each attempt (retries included).
// Any database error refuses.
import { RpcBudgetError } from '../chain/rpc.ts'

export const utcDay = (ms: number) => new Date(ms).toISOString().slice(0, 10)

export async function reserveIssue(db: D1Database, addressKey: string, day: string, perDay: number): Promise<boolean> {
  const row = await db.prepare(`INSERT INTO lab_issue (day, address_key, count) VALUES (?, ?, 1)
    ON CONFLICT (day, address_key) DO UPDATE SET count = count + 1 WHERE lab_issue.count < ? RETURNING count`)
    .bind(day, addressKey, perDay).first<{count: number}>()
  return row !== null && row.count <= perDay
}

export async function releaseIssue(db: D1Database, addressKey: string, day: string): Promise<void> {
  await db.prepare('UPDATE lab_issue SET count = count - 1 WHERE day = ? AND address_key = ? AND count > 0').bind(day, addressKey).run()
}

// A Transport.reserve hook (src/chain/rpc.ts): throws RpcBudgetError to refuse, and then nothing is sent.
export function rpcReservation(db: D1Database, day: string, cap: number): () => Promise<void> {
  return async () => {
    let row: {used: number} | null
    try {
      row = await db.prepare(`INSERT INTO lab_rpc_spend (day, used) VALUES (?, 1)
        ON CONFLICT (day) DO UPDATE SET used = used + 1 WHERE lab_rpc_spend.used < ? RETURNING used`).bind(day, cap).first<{used: number}>()
    } catch { throw new RpcBudgetError('accounting_failed') }
    if (row === null || row.used > cap) throw new RpcBudgetError('cap_reached')
  }
}
