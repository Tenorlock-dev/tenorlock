// Demo snapshot service. REST (/api/v1/demo*) and MCP (/mcp) both call these functions, so the two
// surfaces cannot compute different answers. Synthetic data only. No SDK imports here.
import { assess, projectSchedule } from './core.ts'

export type Db = { prepare(sql: string): { all<T>(): Promise<{results:T[]}> } }
type Row = { id: string, label: string, amount: string }
type DatedRow = Row & { due_at: string | null }

// Fixed synthetic snapshot. The clock is fixed so the schedule is reproducible (ROADMAP milestone 1).
export const DEMO = {
  mode: 'demo', asset: 'DEMO', decimals: 6,
  balance: '1000000000', reserve: '150000000', asOf: '2026-12-18T00:00:00Z', defaultProposal: '200000000'
} as const

const openRows = async (db: Db) => (await db.prepare(
  "SELECT id,label,amount FROM demo_obligations WHERE status='open' ORDER BY id"
).all<Row>()).results

// The v0.1 /api/v1/demo body. The proposal must already be validated with units().
export async function checkAffordability(db: Db, proposal: string) {
  const obligations = await openRows(db)
  const summary = assess(DEMO.balance, DEMO.reserve, obligations.map(r => r.amount), proposal)
  return {mode:DEMO.mode, asset:DEMO.asset, decimals:DEMO.decimals, obligations, ...summary}
}

// The same snapshot without any hypothetical proposal.
export async function getCommitments(db: Db) {
  const obligations = await openRows(db)
  const {balance, reserve, committed, available} = assess(DEMO.balance, DEMO.reserve, obligations.map(r => r.amount), '0')
  return {mode:DEMO.mode, asset:DEMO.asset, decimals:DEMO.decimals, balance, reserve, obligations, committed, available}
}

export async function getSchedule(db: Db, days: number) {
  const {results} = await db.prepare(
    "SELECT id,label,amount,due_at FROM demo_obligations WHERE status='open' ORDER BY id"
  ).all<DatedRow>()
  const rows = results.map(r => ({id:r.id, label:r.label, amount:r.amount, dueAt:r.due_at}))
  return {mode:DEMO.mode, asset:DEMO.asset, decimals:DEMO.decimals,
    ...projectSchedule(DEMO.balance, DEMO.reserve, rows, DEMO.asOf, days)}
}
