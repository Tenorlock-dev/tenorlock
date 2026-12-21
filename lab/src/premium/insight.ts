// Holder logic, without any DOM: the exact break-even fall, when the plan stops fitting and when the balance
// runs out, the timeline on a stated basis, the headline sentences and the lab's own exports in human units. It is
// bundled only into the gated modules (premium/compare.js and premium/timeline.js) and into the build-time sample.
//
// Exact throughout: amounts are base-unit strings and BigInt, basis points are integers, and every printed figure
// comes from an exact decimal string. A missing balance or reserve surfaces as the engine's error, never as zero.
import { simulate, dueTimeline, ScenarioError, type Baseline, type Change } from '../../../app/src/lib/scenarios.ts'
import { formatUnits } from '../../../src/core.ts'

export const GATED_INSIGHT = 'tenorlock-lab-gated:insight'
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
export function breakEvenFall(input: LabInput): BreakEven {
  if (!fitsAtBps(input, 0)) return {kind: 'none'}
  if (fitsAtBps(input, MAX_BPS)) return {kind: 'all'}
  let fits = 0, fails = MAX_BPS
  while (fails - fits > 1) {
    const mid = fits + Math.floor((fails - fits) / 2)
    if (fitsAtBps(input, mid)) fits = mid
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
export const effectiveDate = (t: Timeline, date: string): string => date < t.asOf.slice(0, 10) ? t.asOf.slice(0, 10) : date

// When the plan first cuts into the reserve (left after reserve below zero) and when the balance itself would go
// below zero (left after reserve below minus the reserve). "already": the start itself is below the reserve, so
// the date is the as-of date. Several payments on one day are taken in the engine's order, and the day is the
// first on which the line crosses.
export function factsOf(t: Timeline): Facts {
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

// ---- Words ------------------------------------------------------------------------------------------------

export const human = (base: string, decimals: number): string => formatUnits(base, decimals)
// The page's figure: the exact decimal with thousands grouping and a true minus sign.
export function shown(base: string, decimals: number): string {
  const plain = formatUnits(base, decimals)
  const negative = plain.startsWith('-')
  const [whole, fraction] = (negative ? plain.slice(1) : plain).split('.')
  return (negative ? '−' : '') + whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',') + (fraction ? '.' + fraction : '')
}

export const MARGIN_BASIS = 'The break-even fall includes the planned payment, if you entered one, and ignores your own what-if fall.'
export const MARGIN_BASIS_SAMPLE = 'The break-even fall includes the planned payment and ignores the what-if fall.'
export type Headline = {stops: string, margin: string, runOut: string | null}
// "visitor" speaks to the visitor about their plan; "sample" describes the sample plan in the third person (the
// sample sits right under "Not your numbers"). The first sentence always names its basis, and the margin sentence
// names the planned payment when there is one, so "stays within" and "does not fit" can never meet unqualified.
export type HeadlineOptions = {basis: Basis, planned: boolean, voice?: 'visitor' | 'sample'}
export function headlineOf(facts: Facts, breakEven: BreakEven, options: HeadlineOptions): Headline {
  const sample = options.voice === 'sample'
  const prefix = options.basis === 'with_whatif' ? (sample ? 'With the what-if' : 'With your what-if') : (sample ? 'Without the what-if' : 'Without your what-if')
  const plan = sample ? 'the sample plan' : 'your plan', reserve = sample ? 'the reserve' : 'your reserve'
  const stops = facts.stops.kind === 'never' ? `${prefix}, ${plan} stays within ${reserve} through every payment${sample ? '' : ' you entered'}.`
    : facts.stops.kind === 'date' ? `${prefix}, ${plan} stays within ${reserve} until ${facts.stops.date}.`
    : `${prefix}, ${plan} already cuts into ${reserve} today (${facts.stops.date}).`
  const subject = options.planned ? 'With the planned payment, it' : 'It'
  const margin = breakEven.kind === 'all' ? `${subject} fits even if the balance falls to zero.`
    : breakEven.kind === 'none' ? `${subject} does not fit even with no balance fall.`
    : `${subject} survives a balance fall of up to ${bpsPercent(breakEven.bps)}.`
  const runOut = facts.runOut ? `${prefix}, ${sample ? 'the balance' : 'your balance'} would run out on ${facts.runOut}.` : null
  return {stops, margin, runOut}
}

// The start sentence with its arithmetic, on the chosen basis.
export function startSentence(t: Timeline, decimals: number): string {
  const f = (b: string) => shown(b, decimals)
  // The fall is written as the comparison writes it: whole percents without ".00".
  const from = t.fallBps > 0 ? `${f(t.balance)} (your ${f(t.balanceEntered)} balance less a ${bpsPercent(t.fallBps).replace('.00%', '%')} fall)` : f(t.balance)
  const parts = [`Starting from ${from} minus the ${f(t.reserve)} reserve = ${f(t.start)}.`,
    t.fallBps > 0 ? 'Your balance fall is applied.' : 'No balance fall applied.',
    t.plannedIncluded ? 'The planned payment is included as a payment due today.' : 'The planned payment is not included.',
    'No income assumed.']
  return parts.join(' ')
}

// ---- Exports in human units ---------------------------------------------------------------------------------

export const EXPORT_UNIT_NOTE = 'Amounts are in units with up to 6 decimal places, not in base units.'
const NUMBER = /^-?[0-9]+(\.[0-9]+)?$/
const csvCell = (v: string | number | null): string => {
  const s = v === null ? '' : String(v)
  const safe = /^[=+\-@\t\r]/.test(s) && !NUMBER.test(s) ? "'" + s : s   // no spreadsheet formulas
  return /[",\n\r]/.test(safe) ? '"' + safe.replace(/"/g, '""') + '"' : safe
}

export function exportFacts(input: LabInput, basis: Basis) {
  const decimals = input.baseline.decimals
  const t = timelineFor(input, basis), facts = factsOf(t), be = breakEvenFall(input)
  const bps = be.kind === 'bps' ? be.bps : be.kind === 'all' ? MAX_BPS : null
  return {t, facts, be, decimals,
    head: {basis, stops_fitting: facts.stops.kind === 'never' ? null : facts.stops.date, stops_fitting_kind: facts.stops.kind,
      run_out: facts.runOut, break_even: be.kind, break_even_bps: bps, break_even_percent: bps === null ? null : bpsPercent(bps)}}
}

export function labCsv(input: LabInput, basis: Basis, notice: string): string {
  const {t, head, decimals} = exportFacts(input, basis)
  const h = (b: string) => human(b, decimals)
  const lines: (string | number | null)[][] = [[notice], ['unit', 'units'], ['decimals', decimals], ['amounts', EXPORT_UNIT_NOTE],
    ['as_of', t.asOf], ['basis', basis], ['stops_fitting', head.stops_fitting_kind, head.stops_fitting], ['run_out', head.run_out],
    ['break_even', head.break_even, head.break_even_bps, head.break_even_percent],
    ['balance', h(t.balance)], ['reserve', h(t.reserve)], ['start_after_reserve', h(t.start)], [],
    ['due_date', 'item', 'amount', 'left_after_reserve', 'balance_after'],
    ...t.points.map(p => [p.date, p.label, h(p.amount), h(p.left_after), h(p.balance_after)])]
  return lines.map(l => l.map(csvCell).join(',')).join('\n') + '\n'
}

export function labJson(input: LabInput, basis: Basis, notice: string): string {
  const {t, head, decimals} = exportFacts(input, basis)
  const h = (b: string) => human(b, decimals)
  return JSON.stringify({hypothetical: true, notice, unit: 'units', decimals, amounts: EXPORT_UNIT_NOTE, as_of: t.asOf, ...head,
    balance: h(t.balance), reserve: h(t.reserve), start_after_reserve: h(t.start),
    timeline: t.points.map(p => ({due_date: p.date, item: p.label, amount: h(p.amount), left_after_reserve: h(p.left_after), balance_after: h(p.balance_after)}))}, null, 2)
}
