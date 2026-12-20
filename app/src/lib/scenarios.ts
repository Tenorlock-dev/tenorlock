// Hypothetical scenarios. Runs only in the operator's browser, on an in-memory copy.
// Plain TypeScript with no Vue import and no API import, so it cannot send anything anywhere.
//
// Rules this module keeps:
// - it reuses the engine (assessWallet, scheduleWallet from src/core.ts) and never changes it;
// - it works on a deep copy; the assessment it starts from is never modified;
// - every result carries hypothetical: true and the notice below, and no receipt or assessment ID;
// - nothing here is sent to the server or shown to agents: there is no network code in this file.
// A baseline is accepted only if the engine reproduces the authoritative figures from it exactly.
import { assessWallet, scheduleWallet, SCHEDULE_WINDOWS, type AssessmentInput, type Obligation, type Category } from '../../../src/core.ts'

export const HYPOTHETICAL_NOTICE = 'Hypothetical. Computed in this browser from a copy of your records. ' +
  'It is not a record, not an assessment and not a receipt, and it is never sent to TENORLOCK or to agents.'

type Row = Record<string, any>
export type Baseline = { input: AssessmentInput, asset: string, decimals: number }
export type Change =
  | {kind: 'add_obligation', amount: string, dueAt: string, category: Category}
  | {kind: 'settle', id: string}
  | {kind: 'partial_payment', id: string, amount: string}
  | {kind: 'move_due_date', id: string, dueAt: string}
  | {kind: 'set_reserve', amount: string}
  | {kind: 'balance_change', delta: string}
  | {kind: 'balance_shock_bps', bps: number}
  | {kind: 'proposal', amount: string}

export class ScenarioError extends Error {
  code: string
  constructor(code: string) { super(code); this.code = code }
}

// A deep copy that also works on Vue's reactive proxies (structuredClone refuses them). Every value here is a
// string, a number, a boolean or null, so a JSON round trip is exact.
const copy = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T
const ATOMIC = /^(0|[1-9][0-9]{0,35})$/
const SIGNED = /^-?(0|[1-9][0-9]{0,35})$/
const atomic = (v: unknown, code: string) => { if (typeof v !== 'string' || !ATOMIC.test(v)) throw new ScenarioError(code); return BigInt(v) }
const FIGURES = ['balance', 'obligations', 'reserve', 'available', 'reliability'] as const

// Rebuilds the engine input from an assessment exactly as the API returned it. Refused when a figure is
// unknown (a missing balance or reserve is never read as zero) or when the engine does not reproduce it.
export function baselineFromAssessment(a: Row): Baseline {
  if (!a || a.reliability === 'unavailable' || a.balance === null || a.reserve === null || !a.observation)
    throw new ScenarioError('baseline_unavailable')
  const walletId = a.wallet_id as string, assetId = a.asset_id as string
  const obligations: Obligation[] = (a.included as Row[]).map(o => ({id: o.id, walletId, assetId, category: o.category,
    funding: o.funding, status: 'open', outstanding: o.outstanding, escrowFundedAmount: o.escrow_funded_amount ?? null,
    dueAt: o.due_at, revision: o.revision ?? null}))
  const input: AssessmentInput = {asOf: a.as_of, walletId, assetId, assetStatus: 'docs_listed',
    observation: {walletId, assetId, status: 'ok', amount: a.balance, blockTime: a.observation.block_time},
    reserve: a.reserve, obligations, proposal: null, pendingConflicts: a.coverage_detail?.pending_conflicts ?? -1}
  let again
  try { again = assessWallet(copy(input)) } catch { throw new ScenarioError('baseline_mismatch') }
  if (FIGURES.some(k => again[k] !== a[k]) || JSON.stringify(again.reasons) !== JSON.stringify(a.reasons))
    throw new ScenarioError('baseline_mismatch')
  return {input, asset: a.asset, decimals: a.decimals}
}

function apply(input: AssessmentInput, change: Change, n: number): void {
  const find = (id: string) => {
    const o = input.obligations.find(x => x.id === id)
    if (!o) throw new ScenarioError('unknown_obligation')
    return o
  }
  switch (change.kind) {
    case 'add_obligation': {
      if (atomic(change.amount, 'invalid_amount') === 0n) throw new ScenarioError('invalid_amount')
      input.obligations.push({id: `hyp_${n}`, walletId: input.walletId, assetId: input.assetId, category: change.category,
        funding: 'unfunded', status: 'open', outstanding: change.amount, escrowFundedAmount: null, dueAt: change.dueAt})
      return
    }
    case 'settle': find(change.id).status = 'settled'; return
    case 'partial_payment': {
      const o = find(change.id), paid = atomic(change.amount, 'invalid_amount'), left = BigInt(o.outstanding)
      if (paid === 0n || paid > left) throw new ScenarioError('invalid_amount')
      if (paid === left) o.status = 'settled'
      else o.outstanding = String(left - paid)
      return
    }
    case 'move_due_date': find(change.id).dueAt = change.dueAt; return
    case 'set_reserve': atomic(change.amount, 'invalid_amount'); input.reserve = change.amount; return
    case 'balance_change': {
      if (typeof change.delta !== 'string' || !SIGNED.test(change.delta)) throw new ScenarioError('invalid_amount')
      const next = BigInt(input.observation!.amount!) + BigInt(change.delta)
      if (next < 0n) throw new ScenarioError('negative_balance')
      input.observation!.amount = String(next)
      return
    }
    case 'balance_shock_bps': {
      // A fall of bps / 10,000 of the balance. The fall is rounded up to a whole base unit (the cautious side).
      if (!Number.isSafeInteger(change.bps) || change.bps < 0 || change.bps > 10_000) throw new ScenarioError('invalid_bps')
      const b = BigInt(input.observation!.amount!), fall = (b * BigInt(change.bps) + 9_999n) / 10_000n
      input.observation!.amount = String(b - fall)
      return
    }
    case 'proposal': atomic(change.amount, 'invalid_amount'); input.proposal = change.amount; return
    default: throw new ScenarioError('unknown_change')
  }
}

const AMOUNTS = ['balance', 'obligations', 'reserve', 'available', 'remaining'] as const
const diff = (a: string | null, b: string | null) => a === null || b === null ? null : String(BigInt(b) - BigInt(a))

// Runs one scenario. Returns the baseline and the hypothetical side by side, plus the 1, 7 and 30 day
// schedules of the hypothetical register. Errors from the engine (a bad date, say) surface as they are.
export function simulate(baseline: Baseline, changes: readonly Change[]) {
  const before = assessWallet(copy(baseline.input))
  const input = copy(baseline.input)
  changes.forEach((c, i) => apply(input, c, i + 1))
  const after = assessWallet(input)
  const schedules = SCHEDULE_WINDOWS.map(days => scheduleWallet({asOf: input.asOf, days, walletId: input.walletId,
    assetId: input.assetId, obligations: input.obligations}))
  return {
    hypothetical: true as const, notice: HYPOTHETICAL_NOTICE, as_of: input.asOf, asset: baseline.asset, decimals: baseline.decimals,
    changes: copy(changes) as Change[],
    baseline: before, scenario: after,
    delta: Object.fromEntries(AMOUNTS.map(k => [k, diff(before[k], after[k])])) as Record<typeof AMOUNTS[number], string | null>,
    schedules
  }
}
export type ScenarioResult = ReturnType<typeof simulate>

// ---- Advanced presentation (candidate membership benefits, soft-gated in the dashboard) ------------------

// Several named scenarios against one baseline, as rows for a comparison table.
export function compareScenarios(baseline: Baseline, scenarios: readonly {name: string, changes: readonly Change[]}[]) {
  return {hypothetical: true as const, notice: HYPOTHETICAL_NOTICE, rows: scenarios.map(s => {
    const r = simulate(baseline, s.changes)
    return {name: s.name, available: r.scenario.available, remaining: r.scenario.remaining, arithmetic_result: r.scenario.arithmetic_result,
      reliability: r.scenario.reliability, delta_available: r.delta.available}
  })}
}

// What would be left after each due date, in due order, assuming the balance and reserve stay as they are
// and no income arrives. Overdue items come first at as_of. Exact base units.
export function dueTimeline(result: ScenarioResult) {
  const s = result.scenario
  if (s.balance === null || s.reserve === null) throw new ScenarioError('baseline_unavailable')
  const rows = [...s.included as Row[]].sort((a, b) => a.due_at < b.due_at ? -1 : a.due_at > b.due_at ? 1 : a.id < b.id ? -1 : 1)
  let left = BigInt(s.balance) - BigInt(s.reserve)
  return {hypothetical: true as const, notice: HYPOTHETICAL_NOTICE, start: String(left), points: rows.map(r => {
    left -= BigInt(r.outstanding)
    return {id: r.id as string, due_at: r.due_at as string, overdue: r.due_at < result.as_of, outstanding: r.outstanding as string, left_after: String(left)}
  })}
}

const csvCell = (v: unknown) => {
  const s = v === null || v === undefined ? '' : String(v)
  const safe = /^[=+\-@\t\r]/.test(s) && !/^-?[0-9]+$/.test(s) ? "'" + s : s   // no spreadsheet formulas
  return /[",\n\r]/.test(safe) ? '"' + safe.replace(/"/g, '""') + '"' : safe
}
// CSV and JSON exports, built in the browser. Amounts stay in exact base units; the notice is the first line.
export function exportCsv(result: ScenarioResult): string {
  const lines = [[HYPOTHETICAL_NOTICE], ['as_of', result.as_of], ['asset', result.asset, 'decimals', result.decimals],
    ['figure', 'baseline', 'hypothetical', 'difference'],
    ...AMOUNTS.map(k => [k, result.baseline[k], result.scenario[k], result.delta[k]]),
    ['reliability', result.baseline.reliability, result.scenario.reliability, ''],
    [], ['change', 'detail'], ...result.changes.map(c => [c.kind, JSON.stringify(c)])]
  return lines.map(l => l.map(csvCell).join(',')).join('\n') + '\n'
}
export function exportJson(result: ScenarioResult): string {
  return JSON.stringify({hypothetical: true, notice: HYPOTHETICAL_NOTICE, as_of: result.as_of, asset: result.asset,
    decimals: result.decimals, changes: result.changes, baseline: pick(result.baseline), scenario: pick(result.scenario), delta: result.delta}, null, 2)
}
const pick = (a: Row) => Object.fromEntries([...AMOUNTS, 'reliability', 'reasons', 'arithmetic_result'].map(k => [k, a[k]]))
