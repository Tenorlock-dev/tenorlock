// What-if figures, for every program that offers them. Pure: works on copies, stores and sends nothing, has no clock.
//
// Three parts:
//   1. From an assessment of a watched wallet: the same behaviour as app/src/lib/scenarios.ts, which stays beside this file
//      until the holder page no longer depends on it. A test compares the two.
//   2. Reading a timeline: the largest fall that still fits, when the reserve is touched, when the balance runs out.
//   3. From a person's own records: any unit, commitments without a date, a balance of any age, holds, and payments that
//      the balance does not contain yet. Which rows count is decided in claims.ts, never here.
//
// This is the one place besides core.ts that calculates with amounts, and only with what-if copies. The verdict always
// comes from the engine. Every result says that it is hypothetical, and a missing balance or reserve never becomes zero.
import { assessWallet, scheduleWallet, SCHEDULE_WINDOWS, type AssessmentInput, type Obligation, type Category } from './core.ts'
import { currentBalance, currentReserve, decide, position, recordPayment, schedule, type Book, type CommitmentRow, type Verdict } from './claims.ts'

export const HYPOTHETICAL_NOTICE = 'Hypothetical. Computed in this browser from a copy of your records. ' +
  'It is not a record, not an assessment and not a receipt, and it is never sent to TENORLOCK or to agents.'

// ---- 1. From an assessment of a watched wallet ------------------------------------------------------------------------
type Row = Record<string, any>
export type Baseline = { input: AssessmentInput, asset: string, decimals: number }
export type Change =
  | {kind: 'add_obligation', amount: string, dueAt: string, category: Category}
  | {kind: 'settle', id: string}
  | {kind: 'partial_payment', id: string, amount: string}
  | {kind: 'pay', id: string, amount: string}           // lowers the commitment and the balance together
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
// A fall of bps / 10,000 of the balance, rounded up to a whole base unit (the cautious side).
const checkBps = (bps: number): void => { if (!Number.isSafeInteger(bps) || bps < 0 || bps > 10_000) throw new ScenarioError('invalid_bps') }
const fallOfBalance = (balance: bigint, bps: number): bigint => (balance * BigInt(bps) + 9_999n) / 10_000n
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
    case 'pay': {
      apply(input, {kind: 'partial_payment', id: change.id, amount: change.amount}, n)
      apply(input, {kind: 'balance_change', delta: '-' + change.amount}, n)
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
      checkBps(change.bps)
      const b = BigInt(input.observation!.amount!)
      input.observation!.amount = String(b - fallOfBalance(b, change.bps))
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
export function simulate(baseline: Baseline, changes: readonly Change[], notice = HYPOTHETICAL_NOTICE) {
  const before = assessWallet(copy(baseline.input))
  const input = copy(baseline.input)
  changes.forEach((c, i) => apply(input, c, i + 1))
  const after = assessWallet(input)
  const schedules = SCHEDULE_WINDOWS.map(days => scheduleWallet({asOf: input.asOf, days, walletId: input.walletId,
    assetId: input.assetId, obligations: input.obligations}))
  return {
    hypothetical: true as const, notice, as_of: input.asOf, asset: baseline.asset, decimals: baseline.decimals,
    changes: copy(changes) as Change[],
    baseline: before, scenario: after,
    delta: Object.fromEntries(AMOUNTS.map(k => [k, diff(before[k], after[k])])) as Record<typeof AMOUNTS[number], string | null>,
    schedules
  }
}
export type ScenarioResult = ReturnType<typeof simulate>

// Several named scenarios against one baseline, as rows for a comparison table.
export function compareScenarios(baseline: Baseline, scenarios: readonly {name: string, changes: readonly Change[]}[], notice = HYPOTHETICAL_NOTICE) {
  return {hypothetical: true as const, notice, rows: scenarios.map(s => {
    const r = simulate(baseline, s.changes, notice)
    return {name: s.name, available: r.scenario.available, remaining: r.scenario.remaining, arithmetic_result: r.scenario.arithmetic_result,
      reliability: r.scenario.reliability, delta_available: r.delta.available}
  })}
}

// What would be left after each due date, in due order, assuming the balance and reserve stay as they are
// and no income arrives. Overdue items come first at as_of. Exact base units.
// withProposal: the proposed payment is one more point, due at as_of and after everything overdue. Without it the
// timeline shows the recorded commitments only.
export const PROPOSAL_ID = 'proposal'
export function dueTimeline(result: ScenarioResult, {withProposal = false}: {withProposal?: boolean} = {}) {
  const s = result.scenario
  if (s.balance === null || s.reserve === null) throw new ScenarioError('baseline_unavailable')
  const rows = (s.included as Row[]).map(r => ({id: r.id as string, due_at: r.due_at as string, outstanding: r.outstanding as string}))
  const proposal = withProposal && s.proposal !== null && s.proposal !== '0' ? [{id: PROPOSAL_ID, due_at: result.as_of, outstanding: s.proposal}] : []
  const line = pointsOf(String(BigInt(s.balance) - BigInt(s.reserve)), [...rows, ...proposal], result.as_of)
  return {hypothetical: true as const, notice: result.notice, ...line}
}
type DuePoint = {id: string, due_at: string, overdue: boolean, outstanding: string, left_after: string}
function pointsOf(start: string, rows: {id: string, due_at: string, outstanding: string}[], asOf: string): {start: string, points: DuePoint[]} {
  let left = BigInt(start)
  const points = [...rows].sort((a, b) => a.due_at < b.due_at ? -1 : a.due_at > b.due_at ? 1 : a.id < b.id ? -1 : 1).map(r => {
    left -= BigInt(r.outstanding)
    return {id: r.id, due_at: r.due_at, overdue: r.due_at < asOf, outstanding: r.outstanding, left_after: String(left)}
  })
  return {start, points}
}

const csvCell = (v: unknown) => {
  const s = v === null || v === undefined ? '' : String(v)
  const safe = /^[=+\-@\t\r]/.test(s) && !/^-?[0-9]+$/.test(s) ? "'" + s : s   // no spreadsheet formulas
  return /[",\n\r]/.test(safe) ? '"' + safe.replace(/"/g, '""') + '"' : safe
}
// CSV and JSON exports, built in the browser. Amounts stay in exact base units; the notice is the first line.
export function exportCsv(result: ScenarioResult): string {
  const lines = [[result.notice], ['as_of', result.as_of], ['asset', result.asset, 'decimals', result.decimals],
    ['figure', 'baseline', 'hypothetical', 'difference'],
    ...AMOUNTS.map(k => [k, result.baseline[k], result.scenario[k], result.delta[k]]),
    ['reliability', result.baseline.reliability, result.scenario.reliability, ''],
    [], ['change', 'detail'], ...result.changes.map(c => [c.kind, JSON.stringify(c)])]
  return lines.map(l => l.map(csvCell).join(',')).join('\n') + '\n'
}
export function exportJson(result: ScenarioResult): string {
  return JSON.stringify({hypothetical: true, notice: result.notice, as_of: result.as_of, asset: result.asset,
    decimals: result.decimals, changes: result.changes, baseline: pick(result.baseline), scenario: pick(result.scenario), delta: result.delta}, null, 2)
}
const pick = (a: Row) => Object.fromEntries([...AMOUNTS, 'reliability', 'reasons', 'arithmetic_result'].map(k => [k, a[k]]))

// ---- 2. Reading a timeline ---------------------------------------------------------------------------------------------

export type LabInput = {baseline: Baseline, changes: Change[]}
export type Basis = 'as_entered' | 'with_whatif'
export const MAX_BPS = 10_000

type Proposal = {kind: 'proposal', amount: string}
export const plannedOf = (changes: readonly Change[]): Proposal | null =>
  (changes.find(c => c.kind === 'proposal') as Proposal | undefined) ?? null
export const fallOf = (changes: readonly Change[]): number => {
  const shock = changes.find(c => c.kind === 'balance_shock_bps') as {bps: number} | undefined
  return shock ? shock.bps : 0
}

// ---- Break-even fall ----------------------------------------------------------------------------------------

// Whether the plan (the planned payment included, if any) fits after a fall of `bps`, through the engine itself.
export function fitsAtBps(input: LabInput, bps: number): boolean {
  if (!Number.isSafeInteger(bps) || bps < 0 || bps > MAX_BPS) throw new ScenarioError('invalid_bps')
  const planned = plannedOf(input.changes)
  const result = simulate(input.baseline, [...(planned ? [planned] : []), {kind: 'balance_shock_bps', bps}])
  if (result.scenario.arithmetic_result === null) throw new ScenarioError('baseline_unavailable')
  return result.scenario.arithmetic_result === 'fits'
}

export type BreakEven = {kind: 'none'} | {kind: 'all'} | {kind: 'bps', bps: number}

// The largest whole number of basis points (0 to 10,000) at which the plan still fits. A larger fall leaves a
// smaller (or equal) balance, so "fits" is monotonic and a binary search finds the boundary exactly.
export const breakEvenFall = (input: LabInput): BreakEven => largestFall(bps => fitsAtBps(input, bps))
function largestFall(fitsAt: (bps: number) => boolean): BreakEven {
  if (!fitsAt(0)) return {kind: 'none'}
  if (fitsAt(MAX_BPS)) return {kind: 'all'}
  let fits = 0, fails = MAX_BPS
  while (fails - fits > 1) {
    const mid = fits + Math.floor((fails - fits) / 2)
    if (fitsAt(mid)) fits = mid
    else fails = mid
  }
  return {kind: 'bps', bps: fits}
}

// "2162" -> "21.62%": digits only, from the integer, never through a float.
export function bpsPercent(bps: number): string {
  if (!Number.isSafeInteger(bps) || bps < 0 || bps > MAX_BPS) throw new ScenarioError('invalid_bps')
  const digits = String(bps).padStart(3, '0')
  return `${digits.slice(0, -2)}.${digits.slice(-2)}%`
}

// ---- Timeline on a stated basis -----------------------------------------------------------------------------

export const PLANNED_LABEL = 'Planned payment (today)'
export type TimelinePoint = {id: string, label: string, date: string, overdue: boolean, amount: string, left_after: string, balance_after: string}
export type Timeline = {basis: Basis, asOf: string, balanceEntered: string, balance: string, reserve: string, start: string,
  fallBps: number, plannedIncluded: boolean, points: TimelinePoint[]}

// "As entered": the balance, reserve and payments as typed, no fall, no planned payment. "With your what-if":
// the visitor's fall applied and the planned payment added as a payment due today.
export function timelineFor(input: LabInput, basis: Basis): Timeline {
  const changes: Change[] = []
  const fallBps = basis === 'with_whatif' ? fallOf(input.changes) : 0
  const planned = basis === 'with_whatif' ? plannedOf(input.changes) : null
  const plannedIncluded = planned !== null && planned.amount !== '0'
  if (fallBps > 0) changes.push({kind: 'balance_shock_bps', bps: fallBps})
  if (plannedIncluded) changes.push({kind: 'add_obligation', amount: planned!.amount, dueAt: input.baseline.input.asOf, category: 'promise'})
  const result = simulate(input.baseline, changes)
  const before = result.baseline.balance, balance = result.scenario.balance, reserve = result.scenario.reserve
  if (before === null || balance === null || reserve === null) throw new ScenarioError('baseline_unavailable')
  const timeline = dueTimeline(result)
  const points = timeline.points.map(p => ({id: p.id, date: p.due_at.slice(0, 10), overdue: p.overdue, amount: p.outstanding,
    label: p.id.startsWith('hyp_') ? PLANNED_LABEL : `Payment ${p.id.replace(/^row_/, '')}`,
    left_after: p.left_after, balance_after: String(BigInt(p.left_after) + BigInt(reserve))}))
  return {basis, asOf: input.baseline.input.asOf, balanceEntered: before, balance, reserve, start: timeline.start, fallBps, plannedIncluded, points}
}

export type Facts = {stops: {kind: 'never'} | {kind: 'date' | 'already', date: string}, runOut: string | null}

// A point's date for the headline and the chart: an overdue payment counts as due today (the as-of date), so no
// date in the past is ever given as when the plan stops fitting. The table keeps the typed date and "(overdue)".
export const effectiveDate = (t: Pick<Timeline, 'asOf'>, date: string): string => date < t.asOf.slice(0, 10) ? t.asOf.slice(0, 10) : date

// When the plan first cuts into the reserve (left after reserve below zero) and when the balance itself would go
// below zero (left after reserve below minus the reserve). "already": the start itself is below the reserve, so
// the date is the as-of date. Several payments on one day are taken in the engine's order, and the day is the
// first on which the line crosses.
export function factsOf(t: Pick<Timeline, 'asOf' | 'reserve' | 'start'> & {points: readonly Pick<TimelinePoint, 'date' | 'left_after'>[]}): Facts {
  const reserve = BigInt(t.reserve), today = t.asOf.slice(0, 10)
  const cut = t.points.find(p => BigInt(p.left_after) < 0n)
  const stops = BigInt(t.start) < 0n ? {kind: 'already' as const, date: today}
    : cut ? {kind: 'date' as const, date: effectiveDate(t, cut.date)} : {kind: 'never' as const}
  const out = BigInt(t.start) + reserve < 0n ? today : (() => { const p = t.points.find(q => BigInt(q.left_after) + reserve < 0n); return p ? effectiveDate(t, p.date) : null })()
  return {stops, runOut: out}
}

// Whether the visitor entered a what-if: a planned payment above zero or a balance fall.
export const hasWhatIf = (input: LabInput): boolean => fallOf(input.changes) > 0 || (plannedOf(input.changes)?.amount ?? '0') !== '0'
// The basis the holder view opens on: the what-if when there is one, so the headline and the break-even fall (which
// always includes the planned payment) describe the same plan.
export const defaultBasis = (input: LabInput): Basis => hasWhatIf(input) ? 'with_whatif' : 'as_entered'

// ---- 3. From a person's own records ------------------------------------------------------------------------------------

export type LocalPlan = {book: Book, account_id: string, now: string, notice: string}   // notice: the program's own words, shown with every result
export type LocalChange =
  | {kind: 'add_commitment', amount: string, due_at: string | null, category: Category}
  | {kind: 'cancel', id: string}                          // the commitment falls away
  | {kind: 'pay', id: string, amount: string}             // it is paid: off the commitment, and off the money there is; refused if it needs money on hold
  | {kind: 'move_due_date', id: string, due_at: string | null}
  | {kind: 'set_reserve', amount: string}
  | {kind: 'balance_change', delta: string}
  | {kind: 'balance_shock_bps', bps: number}
  | {kind: 'proposal', amount: string}                    // one more payment: does it fit?

type LocalState = {book: Book, proposal: string | null}
function applyLocal(state: LocalState, change: LocalChange, n: number, plan: LocalPlan): void {
  const {book} = state
  const open = (id: string): CommitmentRow => {
    const row = book.commitments.find(c => c.id === id && c.account_id === plan.account_id && c.status === 'open')
    if (!row) throw new ScenarioError('unknown_obligation')
    return row
  }
  const edit = (id: string, patch: Partial<CommitmentRow>) => {
    open(id)
    state.book = {...book, commitments: book.commitments.map(c => c.id === id ? {...c, ...patch} : c)}
  }
  // The newest balance keeps its number, because that number says which payments were started before it.
  const balance = (next: (amount: bigint) => bigint) => {
    const row = currentBalance(book, plan.account_id)
    if (!row) throw new ScenarioError('baseline_unavailable')
    const amount = next(BigInt(row.amount!))
    if (amount < 0n) throw new ScenarioError('negative_balance')
    state.book = {...book, balances: book.balances.map(b => b === row ? {...b, amount: atomicText(amount)} : b)}
  }
  switch (change.kind) {
    case 'add_commitment':
      if (atomic(change.amount, 'invalid_amount') === 0n) throw new ScenarioError('invalid_amount')
      state.book = {...book, commitments: [...book.commitments, {id: `hyp_${n}`, account_id: plan.account_id, status: 'open', outstanding: change.amount,
        due_at: change.due_at, budget_id: null, budget_period: null, from_hold: null}]}
      return
    case 'cancel': edit(change.id, {status: 'cancelled'}); return
    case 'pay': {
      const row = open(change.id), amount = atomic(change.amount, 'invalid_amount')
      if (amount === 0n || amount > BigInt(row.outstanding)) throw new ScenarioError('invalid_amount')
      const seen = currentBalance(book, plan.account_id)
      if (!seen) throw new ScenarioError('baseline_unavailable')
      const r = recordPayment(book, {account_id: plan.account_id, amount: change.amount, now: plan.now, seen: seen.seq, in_balance: 'no', paid_at: null, commitment_id: row.id})
      if (r.already !== null || !r.commitment) throw new ScenarioError('invalid_amount')
      // Money is on hold for this commitment, and the payment needs part of it. Beside the hold it would be taken off twice, and
      // whether it is the payment the hold was made for is not known here.
      if (r.conflicts.length) throw new ScenarioError('commitment_held')
      const {conflict, ...payment} = r.payment, {kind, ...after} = r.commitment
      state.book = {...book, commitments: book.commitments.map(c => c === row ? {...c, ...after} : c),
        payments: [...book.payments, {id: `hyp_${n}`, account_id: plan.account_id, ...payment, status: 'recorded', created_at: plan.now}]}
      return
    }
    case 'move_due_date': edit(change.id, {due_at: change.due_at}); return
    case 'set_reserve': {
      atomic(change.amount, 'invalid_amount')
      const seq = Math.max(0, ...book.reserves.map(r => r.seq)) + 1
      state.book = {...book, reserves: [...book.reserves, {seq, account_id: plan.account_id, amount: change.amount}]}
      return
    }
    case 'balance_change':
      if (typeof change.delta !== 'string' || !SIGNED.test(change.delta)) throw new ScenarioError('invalid_amount')
      balance(b => b + BigInt(change.delta)); return
    case 'balance_shock_bps': checkBps(change.bps); balance(b => b - fallOfBalance(b, change.bps)); return
    case 'proposal': atomic(change.amount, 'invalid_amount'); state.proposal = change.amount; return
    default: throw new ScenarioError('unknown_change')
  }
}
const atomicText = (n: bigint) => { const text = String(n); atomic(text, 'invalid_amount'); return text }

export type LocalProposal = {amount: string, verdict: Verdict, after: string | null, after_at_most: string | null, shortfall: string | null}
const LOCAL_AMOUNTS = ['committed', 'held', 'paid_not_in_balance', 'reserve', 'available'] as const

// The records as they are and as they would be, side by side. "available" counts everything that is in doubt, and
// "available_at_most" leaves it out. Errors of the rules, such as a wrong date, surface as they are.
export function simulateLocal(plan: LocalPlan, changes: readonly LocalChange[]) {
  const before = position(plan.book, plan.account_id, plan.now), state: LocalState = {book: plan.book, proposal: null}
  changes.forEach((c, i) => applyLocal(state, c, i + 1, plan))
  const after = position(state.book, plan.account_id, plan.now)
  let proposal: LocalProposal | null = null
  if (state.proposal !== null && state.proposal !== '0') {
    const d = decide(state.book, {account_id: plan.account_id, amount: state.proposal, now: plan.now})
    proposal = {amount: d.amount, verdict: d.verdict, after: d.account?.after ?? null, after_at_most: d.account?.after_at_most ?? null, shortfall: d.account?.shortfall ?? null}
  }
  return {
    hypothetical: true as const, notice: plan.notice, as_of: plan.now, unit: after.unit, changes: copy(changes) as LocalChange[],
    baseline: before, scenario: after, proposal,
    delta: {balance: diff(before.balance?.amount ?? null, after.balance?.amount ?? null),
      ...Object.fromEntries(LOCAL_AMOUNTS.map(k => [k, diff(before[k], after[k])]))} as Record<'balance' | typeof LOCAL_AMOUNTS[number], string | null>,
    schedules: SCHEDULE_WINDOWS.map(days => schedule(state.book, plan.account_id, plan.now, days)),
    book: state.book
  }
}
export type LocalResult = ReturnType<typeof simulateLocal>

// What would be left after each due date. What has no date cannot be placed, so it is taken off before the first point:
// commitments without a date, holds, and payments the balance does not contain. So no point shows too much, and the last
// one is what is available, less the proposed payment if it is included.
export function dueTimelineLocal(plan: LocalPlan, result: LocalResult, {withProposal = false}: {withProposal?: boolean} = {}) {
  const s = result.scenario, reserve = currentReserve(result.book, plan.account_id)
  if (s.balance === null || reserve === null || s.available === null) throw new ScenarioError('baseline_unavailable')
  const open = result.book.commitments.filter(c => c.account_id === plan.account_id && c.status === 'open')
  const dated = open.filter(c => c.due_at !== null).map(c => ({id: c.id, due_at: c.due_at!, outstanding: c.outstanding}))
  const start = dated.reduce((sum, c) => sum + BigInt(c.outstanding), BigInt(s.available))
  const proposal = withProposal && result.proposal ? [{id: PROPOSAL_ID, due_at: result.as_of, outstanding: result.proposal.amount}] : []
  return {hypothetical: true as const, notice: result.notice, reserve, ...pointsOf(String(start), [...dated, ...proposal], result.as_of),
    before_start: {undated: open.filter(c => c.due_at === null).map(c => c.id), held: s.held, paid_not_in_balance: s.paid_not_in_balance}}
}

// The largest fall of the balance at which everything still fits, the proposed payment included if there is one.
export function breakEvenFallLocal(plan: LocalPlan, proposal: string | null = null): BreakEven {
  return largestFall(bps => {
    const r = simulateLocal(plan, [{kind: 'balance_shock_bps', bps}, ...(proposal === null ? [] : [{kind: 'proposal' as const, amount: proposal}])])
    if (r.scenario.available === null) throw new ScenarioError('baseline_unavailable')
    return !(r.proposal?.after ?? r.scenario.available).startsWith('-')
  })
}
