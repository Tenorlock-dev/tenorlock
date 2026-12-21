// The explanation view's model: the balance, each deduction, the reserve and
// what remains, with every assumption behind them. Built from the assessment exactly as the API returned it:
// nothing is recomputed here, and a missing figure stays "Unknown", never zero.
import { show, signed } from './amounts.ts'
import { formatDue, formatInstant, codeText, durationText, sourceText } from './display.ts'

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

// What the operator can do about each reason, and where. Reasons with no action here are not the operator's to fix.
export type Fix = { reason: string, text: string, href: string | null, action: string | null }
const FIXES: Record<string, Omit<Fix, 'reason'>> = {
  balance_unavailable: {text: 'No balance could be read, so no figure is shown. Wallets shows why.', href: '#wallets', action: 'Check the wallet'},
  balance_stale: {text: 'Read the balance again for a current figure.', href: '#wallets', action: 'Read balances'},
  reserve_not_configured: {text: 'Set a reserve for this wallet and asset. 0 is valid.', href: '#reserves', action: 'Set a reserve'},
  pending_conflicts: {text: 'Apply or discard the import preview that has unresolved conflicts.', href: '#imports', action: 'Open Imports'},
  observation_orphaned: {text: 'Read the balance again.', href: '#wallets', action: 'Read balances'},
  rpc_rate_limited: {text: 'Wait a minute, then explain again.', href: null, action: null},
  observation_in_future: {text: 'Wait a few seconds, then explain again.', href: null, action: null},
  asset_mismatch: {text: 'Nothing to fix here: the asset stays disabled until the service owner checks it.', href: null, action: null},
  chain_mismatch: {text: 'Nothing to fix here: the chain reader needs the service owner.', href: null, action: null}
}
export function fixesFor(reasons: string[]): Fix[] {
  return reasons.map(reason => ({reason, ...(FIXES[reason] ?? {text: REASON_TEXT[reason] ?? reason, href: null, action: null})}))
}

// The headline names the cause when the assessment's own reasons identify it; otherwise it stays general.
const UNAVAILABLE_HEADLINE: Record<string, string> = {
  balance_unavailable: 'No result: the balance could not be read.',
  reserve_not_configured: 'No result: no reserve is set for this wallet and asset.',
  asset_mismatch: 'No result: the asset contract did not match the expected one.',
  chain_mismatch: 'No result: the chain reader answered for another chain.',
  observation_orphaned: 'No result: the observed block was replaced by a reorganization.'
}
const SOURCE_TEXT: Record<string, string> = {public_rpc: 'the public testnet RPC', local_fixture: 'a local test fixture'}
export function unavailableHeadline(reasons: string[]): string {
  if (reasons.includes('rpc_rate_limited')) return 'No result: the RPC provider limited requests, so the balance could not be read.'
  const known = reasons.filter(r => UNAVAILABLE_HEADLINE[r])
  if (known.length === 1) return UNAVAILABLE_HEADLINE[known[0]]
  if (known.length > 1) return `No result: ${known.length} required inputs are missing or invalid.`
  return 'No result: a required input is missing or invalid.'
}

// How the answer looks: colours only, from the reliability first and the arithmetic second. Nothing that produces
// words reads it, so restyling a state never changes what it says. Indeterminate is never drawn as fits or short,
// and never like unavailable.
export type Look = 'fits' | 'short' | 'uncertain' | 'none'
export function lookOf(a: Row): Look {
  return a.reliability === 'unavailable' ? 'none' : a.reliability === 'indeterminate' ? 'uncertain' : a.arithmetic_result === 'fits' ? 'fits' : 'short'
}

// labels: obligation ID to its label, from the obligation list. Presentation only; an unknown ID keeps its source.
export function explain(a: Row, labels: Record<string, string> = {}) {
  const asset = a.asset_id as string
  const amt = (v: string | null) => show(v, asset)
  const unavailable = a.reliability === 'unavailable'
  const headline = unavailable ? unavailableHeadline(a.reasons as string[])
    : a.proposal === null
      ? (a.arithmetic_result === 'fits' ? `${amt(a.available)} available after obligations and the reserve.` : `Obligations and the reserve exceed the balance by ${amt(a.shortfall)}.`)
      : a.arithmetic_result === 'fits' ? `The proposal of ${amt(a.proposal)} fits. ${amt(a.remaining)} would remain.`
        : `The proposal of ${amt(a.proposal)} does not fit. It is short by ${amt(a.shortfall)}.`
  const tone: 'ok' | 'short' | 'unknown' = unavailable ? 'unknown' : a.arithmetic_result === 'fits' ? 'ok' : 'short'
  const look = lookOf(a)
  const lines: Line[] = [
    {label: 'Observed balance', amount: amt(a.balance), sign: ''},
    ...(a.included as Row[]).map(o => ({label: labels[o.id] ?? `Obligation (${sourceText(o.source_ns, o.source_id)})`, amount: amt(o.outstanding), sign: '−' as const,
      note: `${codeText('category', o.category)}, due ${formatDue(o.due_at)}`})),
    {label: 'Reserve', amount: amt(a.reserve), sign: '−'},
    {label: 'Available', amount: signed(a.available, asset), sign: '='}
  ]
  if (a.proposal !== null) {
    lines.push({label: 'Proposal', amount: amt(a.proposal), sign: '−'})
    lines.push(a.arithmetic_result === 'shortfall' ? {label: 'Shortfall', amount: amt(a.shortfall), sign: '='}
      : {label: 'Remaining', amount: signed(a.remaining, asset), sign: '='})
  }
  const excluded = (a.excluded as Row[]).map(e => `${labels[e.id] ?? 'An obligation'}: ${EXCLUDED_TEXT[e.reason] ?? e.reason}`)
  const o = a.observation as Row | null
  const facts: Fact[] = [
    {term: 'Reliability', detail: `${String(a.reliability).charAt(0).toUpperCase()}${String(a.reliability).slice(1)}.` + ((a.reasons as string[]).length ? ' ' + (a.reasons as string[]).map(r => REASON_TEXT[r] ?? r).join(' ') : '')},
    {term: 'Ownership', detail: 'Unverified. TENORLOCK watches this address; it does not prove who controls it.'},
    {term: 'Freshness', detail: a.freshness === null ? 'Unknown: there is no valid observation.'
      : `${FRESHNESS_TEXT[a.freshness] ?? a.freshness} Age ${durationText(a.observation_age_seconds)} at ${formatInstant(a.as_of)}.`},
    {term: 'Finality', detail: o ? FINALITY_TEXT[o.finality] ?? o.finality : 'Unknown: there is no valid observation.'},
    {term: 'Observation', detail: o ? `Block ${o.block_number} at ${formatInstant(o.block_time)}, read ${formatInstant(o.observed_at)} from ${SOURCE_TEXT[o.source] ?? o.source}.` : 'None.'},
    {term: 'Coverage', detail: `Operator-declared: only the obligations recorded here count. ${a.coverage_detail.included_count} included, ` +
      `${excluded.length} excluded, ${a.coverage_detail.pending_conflicts} pending conflict(s). Register last reviewed: ${formatInstant(a.coverage_detail.register_reviewed_at, 'never')}.`},
    ...((a.warnings as string[]).includes('clock_skew') ? [{term: 'Clock', detail: "The block time is slightly ahead of this server's clock, within the 5 s tolerance."}] : []),
    ...(a.last_known ? [{term: 'Last good reading', detail: `${amt(a.last_known.balance)} at block ${a.last_known.block_number}, ${durationText(a.last_known.age_seconds)} old. Context only: it is not used in the figures.`}] : [])
  ]
  return {headline, tone, look, lines, excluded, facts, fixes: fixesFor(a.reasons as string[]), notice: a.notice as string, executionAuthorized: a.execution_authorized === true}
}

// Replay: the replayed figures must equal the original, field by field.
export function compareReplay(original: Row, replayed: Row) {
  const {assessment_id: _a, replay_receipt: _r, ...figures} = original
  const differences = Object.keys(figures).filter(k => JSON.stringify(figures[k]) !== JSON.stringify(replayed[k]))
  return {same: differences.length === 0, differences}
}
