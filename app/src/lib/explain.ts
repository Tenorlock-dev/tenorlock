// The explanation view's model (MVP-PLAN F11, journey step 6): the balance, each deduction, the reserve and
// what remains, with every assumption behind them. Built from the assessment exactly as the API returned it:
// nothing is recomputed here, and a missing figure stays "Unknown", never zero.
import { show } from './amounts.ts'

type Row = Record<string, any>
export type Line = { label: string, amount: string, sign: '' | '−' | '=' , note?: string }
export type Fact = { term: string, detail: string }

const REASON_TEXT: Record<string, string> = {
  balance_unavailable: 'The balance could not be read.',
  balance_stale: 'The balance is over 15 minutes old.',
  reserve_not_configured: 'No reserve is set for this wallet and asset. Set one, even 0.',
  pending_conflicts: 'An import preview has unresolved conflicts for this wallet.',
  asset_mismatch: 'The asset contract did not match the expected one.',
  chain_mismatch: 'The RPC answered for another chain.',
  observation_orphaned: 'The observed block was replaced by a reorganization.',
  rpc_rate_limited: 'The RPC provider limited requests.',
  observation_in_future: "The balance's block time is ahead of this server's clock by more than 5 s."
}
const EXCLUDED_TEXT: Record<string, string> = {
  escrow_funded: 'already funded in escrow, so not deducted from the wallet',
  settled: 'settled',
  cancelled: 'cancelled'
}
const FRESHNESS_TEXT: Record<string, string> = {
  current: 'Current: observed within the last 60 s.',
  aging: 'Aging: observed more than 60 s ago.',
  stale: 'Stale: observed more than 15 minutes ago.',
  future: "Unknown age: the block time is ahead of this server's clock."
}
const FINALITY_TEXT: Record<string, string> = {
  final: 'Final: the block is at or below the finalized block.',
  posted: 'Posted: the block is at or below the safe block, not yet finalized.',
  soft: 'Soft: the block is newer than the safe block and could still change.',
  unknown: 'Unknown: the RPC gave no safe or finalized block.'
}

export function explain(a: Row) {
  const asset = a.asset_id as string
  const amt = (v: string | null) => show(v, asset)
  const unavailable = a.reliability === 'unavailable'
  const headline = unavailable ? 'No result: a required input is missing or invalid.'
    : a.proposal === null
      ? (a.arithmetic_result === 'fits' ? `${amt(a.available)} available after obligations and the reserve.` : `Obligations and the reserve exceed the balance by ${amt(a.shortfall)}.`)
      : a.arithmetic_result === 'fits' ? `The proposal of ${amt(a.proposal)} fits. ${amt(a.remaining)} would remain.`
        : `The proposal of ${amt(a.proposal)} does not fit. It is short by ${amt(a.shortfall)}.`
  const tone: 'ok' | 'short' | 'unknown' = unavailable ? 'unknown' : a.arithmetic_result === 'fits' ? 'ok' : 'short'
  const lines: Line[] = [
    {label: 'Observed balance', amount: amt(a.balance), sign: ''},
    ...(a.included as Row[]).map(o => ({label: `Obligation ${o.source_ns}/${o.source_id}`, amount: amt(o.outstanding), sign: '−' as const,
      note: `${o.category}, due ${o.due_at}, revision ${o.revision}`})),
    {label: 'Reserve', amount: amt(a.reserve), sign: '−'},
    {label: 'Available', amount: amt(a.available), sign: '='}
  ]
  if (a.proposal !== null) {
    lines.push({label: 'Proposal', amount: amt(a.proposal), sign: '−'})
    lines.push(a.arithmetic_result === 'shortfall' ? {label: 'Shortfall', amount: amt(a.shortfall), sign: '='}
      : {label: 'Remaining', amount: amt(a.remaining), sign: '='})
  }
  const excluded = (a.excluded as Row[]).map(e => `${e.id}: ${EXCLUDED_TEXT[e.reason] ?? e.reason}`)
  const o = a.observation as Row | null
  const facts: Fact[] = [
    {term: 'Reliability', detail: `${String(a.reliability).charAt(0).toUpperCase()}${String(a.reliability).slice(1)}.` + ((a.reasons as string[]).length ? ' ' + (a.reasons as string[]).map(r => REASON_TEXT[r] ?? r).join(' ') : '')},
    {term: 'Ownership', detail: 'Unverified. TENORLOCK watches this address; it does not prove who controls it.'},
    {term: 'Freshness', detail: a.freshness === null ? 'Unknown: there is no valid observation.'
      : `${FRESHNESS_TEXT[a.freshness] ?? a.freshness} Age ${a.observation_age_seconds} s at ${a.as_of}.`},
    {term: 'Finality', detail: o ? FINALITY_TEXT[o.finality] ?? o.finality : 'Unknown: there is no valid observation.'},
    {term: 'Observation', detail: o ? `Block ${o.block_number} at ${o.block_time}, read ${o.observed_at} from ${o.source}.` : 'None.'},
    {term: 'Coverage', detail: `Operator-declared: only the obligations recorded here count. ${a.coverage_detail.included_count} included, ` +
      `${excluded.length} excluded, ${a.coverage_detail.pending_conflicts} pending conflict(s). Register last reviewed: ${a.coverage_detail.register_reviewed_at ?? 'never'}.`},
    ...((a.warnings as string[]).includes('clock_skew') ? [{term: 'Clock', detail: "The block time is slightly ahead of this server's clock, within the 5 s tolerance."}] : []),
    ...(a.last_known ? [{term: 'Last good reading', detail: `${amt(a.last_known.balance)} at block ${a.last_known.block_number}, ${a.last_known.age_seconds} s old. Context only: it is not used in the figures.`}] : [])
  ]
  return {headline, tone, lines, excluded, facts, notice: a.notice as string, executionAuthorized: a.execution_authorized === true}
}

// Replay (journey step 10): the replayed figures must equal the original, field by field.
export function compareReplay(original: Row, replayed: Row) {
  const {assessment_id: _a, replay_receipt: _r, ...figures} = original
  const differences = Object.keys(figures).filter(k => JSON.stringify(figures[k]) !== JSON.stringify(replayed[k]))
  return {same: differences.length === 0, differences}
}
