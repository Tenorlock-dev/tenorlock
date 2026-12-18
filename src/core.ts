// Synthetic asset. 1 DEMO = 1,000,000 atomic units. Never use floating point.
export function units(value: unknown): bigint {
  if (typeof value !== 'string' || !/^(0|[1-9][0-9]{0,35})$/.test(value))
    throw new Error('Invalid atomic amount')
  return BigInt(value)
}
export function assess(balance: string, reserve: string, outstanding: string[], proposal: string) {
  const committed = outstanding.reduce((sum, item) => sum + units(item), 0n)
  const available = units(balance) - units(reserve) - committed
  const after = available - units(proposal)
  return {
    balance, reserve, proposal, committed: String(committed),
    available: String(available), after: String(after),
    shortfall: String(after < 0n ? -after : 0n), fits: after >= 0n
  }
}

// Exact atomic-to-human formatting: formatUnits('-50000000', 6) === '-50'. No rounding, no separators.
export function formatUnits(value: string, decimals: number): string {
  if (!/^-?(0|[1-9][0-9]*)$/.test(value) || value === '-0' || !Number.isInteger(decimals) || decimals < 0 || decimals > 77)
    throw new Error('Invalid amount or scale')
  const negative = value.startsWith('-')
  const digits = (negative ? value.slice(1) : value).padStart(decimals + 1, '0')
  const whole = digits.slice(0, digits.length - decimals)
  const fraction = digits.slice(digits.length - decimals).replace(/0+$/, '')
  return (negative ? '-' : '') + whole + (fraction ? '.' + fraction : '')
}

// Schedule projection (ROADMAP milestone 1). Pure: the caller supplies the clock.
const DAY_MS = 86_400_000
export const SCHEDULE_WINDOWS: readonly number[] = [1, 7, 30]

// Parses exactly YYYY-MM-DDTHH:MM:SSZ and rejects impossible dates such as 2026-02-30.
export function utcInstant(value: unknown): number {
  if (typeof value !== 'string' || !/^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}Z$/.test(value))
    throw new Error('Invalid UTC timestamp')
  const ms = Date.parse(value)
  if (!Number.isFinite(ms) || new Date(ms).toISOString() !== value.slice(0, 19) + '.000Z')
    throw new Error('Invalid UTC timestamp')
  return ms
}
const utcString = (ms: number) => new Date(ms).toISOString().slice(0, 19) + 'Z'

// An open obligation without a due date makes the whole schedule unanswerable. Never guess a date.
export class IncompleteScheduleError extends Error {
  ids: string[]
  constructor(ids: string[]) {
    super('Open obligations without a due date: ' + ids.join(', '))
    this.ids = ids
  }
}

export type ScheduleGroup = 'overdue' | 'dueWithinWindow' | 'dueLater'
export type DatedObligation = { id: string, amount: string, dueAt: string | null }

// Past due is strictly before asOf. The window [asOf, asOf + days] includes both ends.
// A due date never removes an obligation: overdue amounts keep counting in full. No income is assumed.
export function projectSchedule<T extends DatedObligation>(
  balance: string, reserve: string, rows: T[], asOf: string, days: number
) {
  if (!SCHEDULE_WINDOWS.includes(days)) throw new Error('Invalid schedule window')
  const start = utcInstant(asOf)
  const end = start + days * DAY_MS
  const missing = rows.filter(row => row.dueAt === null || row.dueAt === undefined).map(row => row.id)
  if (missing.length) throw new IncompleteScheduleError(missing)
  const totals: Record<ScheduleGroup, bigint> = { overdue: 0n, dueWithinWindow: 0n, dueLater: 0n }
  let committed = 0n
  const grouped = rows.map(row => {
    const due = utcInstant(row.dueAt)
    const group: ScheduleGroup = due < start ? 'overdue' : due <= end ? 'dueWithinWindow' : 'dueLater'
    const amount = units(row.amount)
    totals[group] += amount
    committed += amount
    return { ...row, group }
  })
  if (totals.overdue + totals.dueWithinWindow + totals.dueLater !== committed)
    throw new Error('Schedule does not reconcile')
  return {
    asOf, cutoff: utcString(end), days, balance, reserve, committed: String(committed),
    overdue: String(totals.overdue), dueWithinWindow: String(totals.dueWithinWindow),
    dueLater: String(totals.dueLater), nearTerm: String(totals.overdue + totals.dueWithinWindow),
    unallocatedAfterAll: String(units(balance) - units(reserve) - committed),
    obligations: grouped
  }
}

// ---------------------------------------------------------------------------------------------
// P3 domain engine (MVP-PLAN §6, §10, §11, §12). Pure: no I/O, no clock, no Cloudflare APIs.
// Amounts are canonical atomic decimal strings in and out. Different assets are never added together.
// ---------------------------------------------------------------------------------------------

// A typed failure. `code` is one of the fixed reason codes in the plan; `field` names the input at fault.
export class DomainError extends Error {
  code: string
  field: string | null
  constructor(code: string, field: string | null = null) {
    super(field ? `${code} (${field})` : code)
    this.code = code
    this.field = field
  }
}

// Asset registry: the two MVP assets only (D Q4). Arbitrary tokens cannot be added.
export const CHAIN_ID = 46630
export type Asset = {
  readonly assetId: string, readonly chainId: number, readonly kind: 'native' | 'erc20',
  readonly contract: string | null, readonly symbol: string, readonly decimals: number
}
const USDG_TESTNET = '0x7E955252E15c84f5768B83c41a71F9eba181802F'
export const ASSETS: readonly Asset[] = Object.freeze([
  Object.freeze({assetId: 'eip155:46630/slip44:60', chainId: CHAIN_ID, kind: 'native', contract: null, symbol: 'ETH', decimals: 18} as const),
  Object.freeze({assetId: `eip155:46630/erc20:${USDG_TESTNET}`, chainId: CHAIN_ID, kind: 'erc20', contract: USDG_TESTNET, symbol: 'USDG', decimals: 6} as const)
])
// Looks an asset up by its CAIP-19 id (address case ignored) or its exact symbol.
export function findAsset(ref: unknown): Asset {
  if (typeof ref === 'string') {
    const found = ASSETS.find(a => a.symbol === ref || a.assetId.toLowerCase() === ref.toLowerCase())
    if (found) return found
  }
  throw new DomainError('unknown_asset', 'asset')
}

// Atomic amounts. Inputs (obligations, reserves, proposals) keep the contract's 36-digit rule.
// Observed balances may be any uint256: 0 through 2^256 - 1. Nothing is ever truncated.
export const MAX_UINT256 = (1n << 256n) - 1n
export function parseAtomic(value: unknown, kind: 'amount' | 'balance' = 'amount', field: string | null = null): bigint {
  if (typeof value !== 'string' || !/^(0|[1-9][0-9]*)$/.test(value)) throw new DomainError('invalid_amount', field)
  if (kind === 'amount' ? value.length > 36 : value.length > 78 || BigInt(value) > MAX_UINT256)
    throw new DomainError('amount_out_of_range', field)
  return BigInt(value)
}

// Human-unit decimal string to atomic string, exactly. The only accepted form is digits, optionally
// followed by a dot and more digits. Each other form is rejected with its own reason code.
export function parseHumanAmount(value: unknown, decimals: number, field: string | null = null): string {
  if (!Number.isInteger(decimals) || decimals < 0 || decimals > 77) throw new Error('Invalid scale')
  if (typeof value !== 'string') throw new DomainError('invalid_amount', field)
  const match = /^([0-9]+)(?:\.([0-9]+))?$/.exec(value)
  if (!match) {
    if (/^[+\-−]/.test(value)) throw new DomainError('signed_amount', field)
    if (/^[0-9]*\.?[0-9]+[eE][+-]?[0-9]+$/.test(value)) throw new DomainError('exponent_not_allowed', field)
    if (/^[0-9][0-9.,_ '  ]*[0-9]$/.test(value) && /[,_ '  ]/.test(value))
      throw new DomainError('ambiguous_separator', field)
    throw new DomainError('invalid_amount', field)
  }
  const fraction = match[2] ?? ''
  if (fraction.length > decimals) throw new DomainError('excess_precision', field)
  const atomic = (match[1] + fraction.padEnd(decimals, '0')).replace(/^0+(?=[0-9])/, '')
  parseAtomic(atomic, 'amount', field)
  return atomic
}

// Timestamps. A value must carry Z or an explicit offset and is converted to UTC.
// A date-only YYYY-MM-DD means the end of that UTC day. A missing date is never invented.
export function parseInstant(value: unknown, field: string | null = null): string {
  if (typeof value !== 'string') throw new DomainError('invalid_time', field)
  // Fractional seconds are accepted only when they are zero (as in toISOString()), so nothing is rounded.
  const m = /^([0-9]{4})-([0-9]{2})-([0-9]{2})T([0-9]{2}):([0-9]{2}):([0-9]{2})(?:\.0+)?(Z|[+-][0-9]{2}:[0-9]{2})?$/.exec(value)
  if (!m) throw new DomainError('invalid_time', field)
  if (!m[7]) throw new DomainError('ambiguous_time', field)
  const [y, mo, d, h, mi, s] = m.slice(1, 7).map(Number)
  const local = Date.UTC(y, mo - 1, d, h, mi, s)
  const check = new Date(local)
  if (y < 1000 || check.getUTCFullYear() !== y || check.getUTCMonth() !== mo - 1 || check.getUTCDate() !== d ||
      h > 23 || mi > 59 || s > 59) throw new DomainError('invalid_time', field)
  let offset = 0
  if (m[7] !== 'Z') {
    const oh = Number(m[7].slice(1, 3)), om = Number(m[7].slice(4, 6))
    if (om > 59 || oh * 60 + om > (m[7][0] === '-' ? 12 : 14) * 60) throw new DomainError('invalid_time', field)
    offset = (m[7][0] === '-' ? -1 : 1) * (oh * 60 + om) * 60_000
  }
  const result = utcString(local - offset)
  if (!/^[0-9]{4}-/.test(result)) throw new DomainError('invalid_time', field)
  return result
}
export function parseDueDate(value: unknown, field: string | null = 'due_at'): string {
  if (value === undefined || value === null || value === '') throw new DomainError('missing_due_date', field)
  if (typeof value === 'string' && /^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(value))
    return parseInstant(value + 'T23:59:59Z', field)
  return parseInstant(value, field)
}

// Obligations (§6). Promise and debt are categories of one obligation.
export const CATEGORIES = ['promise', 'debt'] as const
export const FUNDING = ['unfunded', 'partially_funded', 'escrow_funded'] as const
export const STATUSES = ['open', 'settled', 'cancelled'] as const
export type Category = typeof CATEGORIES[number]
export type Funding = typeof FUNDING[number]
export type Status = typeof STATUSES[number]
export type Obligation = {
  id: string, walletId: string, assetId: string,
  category: Category, funding: Funding, status: Status,
  outstanding: string, escrowFundedAmount?: string | null, dueAt: string | null,
  revision?: number, sourceNs?: string, sourceId?: string, label?: string
}

const oneOf = <T extends string>(list: readonly T[], value: unknown, field: string): T => {
  if (typeof value === 'string' && (list as readonly string[]).includes(value)) return value as T
  throw new DomainError('invalid_' + field, field)
}

// Checks one register row. An open unfunded or partially funded row must have outstanding > 0.
// An escrow-funded row has outstanding 0. A partially funded row records its escrowed part for display.
export function checkObligation(o: Obligation): void {
  oneOf(CATEGORIES, o.category, 'category')
  const funding = oneOf(FUNDING, o.funding, 'funding')
  const status = oneOf(STATUSES, o.status, 'status')
  const outstanding = parseAtomic(o.outstanding, 'amount', 'outstanding')
  const escrow = o.escrowFundedAmount === null || o.escrowFundedAmount === undefined
    ? null : parseAtomic(o.escrowFundedAmount, 'amount', 'escrow_funded_amount')
  if (funding === 'escrow_funded' && outstanding !== 0n) throw new DomainError('funding_mismatch', 'outstanding')
  if (funding === 'partially_funded' && !escrow) throw new DomainError('funding_mismatch', 'escrow_funded_amount')
  if (funding === 'unfunded' && escrow) throw new DomainError('funding_mismatch', 'escrow_funded_amount')
  if (status === 'open' && funding !== 'escrow_funded' && outstanding === 0n) throw new DomainError('zero_amount', 'outstanding')
  if (o.dueAt === null || o.dueAt === undefined) throw new DomainError('missing_due_date', 'due_at')
  try { utcInstant(o.dueAt) } catch { throw new DomainError('invalid_time', 'due_at') }
}

// Explicit status transitions. Reopening needs a stated reason. Anything else is invalid_transition.
export type TransitionKind = 'amend' | 'settle' | 'cancel' | 'reopen'
export function transition(from: Status, to: Status, reason?: string | null): TransitionKind {
  if (from === 'open' && to === 'open') return 'amend'
  if (from === 'open' && to === 'settled') return 'settle'
  if (from === 'open' && to === 'cancelled') return 'cancel'
  if ((from === 'settled' || from === 'cancelled') && to === 'open') {
    if (typeof reason !== 'string' || !reason.trim()) throw new DomainError('reason_required', 'reason')
    return 'reopen'
  }
  throw new DomainError('invalid_transition', 'status')
}

// Moving part of an obligation into escrow. Only the unpaid remainder still in the wallet is deducted:
// with 100 of 250 in escrow, outstanding becomes 150. At zero the row becomes escrow_funded.
export function fundEscrow(o: Pick<Obligation, 'outstanding' | 'escrowFundedAmount'>, amount: string) {
  const part = parseAtomic(amount, 'amount', 'amount')
  const outstanding = parseAtomic(o.outstanding, 'amount', 'outstanding')
  if (part === 0n) throw new DomainError('zero_amount', 'amount')
  if (part > outstanding) throw new DomainError('escrow_exceeds_outstanding', 'amount')
  const escrowed = (o.escrowFundedAmount ? parseAtomic(o.escrowFundedAmount, 'amount', 'escrow_funded_amount') : 0n) + part
  const remainder = outstanding - part
  const escrowFundedAmount = String(escrowed)
  parseAtomic(escrowFundedAmount, 'amount', 'escrow_funded_amount')
  return remainder === 0n
    ? {funding: 'escrow_funded' as const, outstanding: '0', escrowFundedAmount}
    : {funding: 'partially_funded' as const, outstanding: String(remainder), escrowFundedAmount}
}

// Freshness (§10): age is as_of minus the observed block's time. current <= 60 s < aging <= 900 s < stale.
// Clock skew (owner amendment, D15): a block time up to 5 s after as_of is accepted with a clock_skew
// warning. Further ahead it is 'future': never fresh, and the assessment is indeterminate.
export const MAX_CLOCK_SKEW_SECONDS = 5
export type Freshness = 'current' | 'aging' | 'stale' | 'future'
export function freshnessOf(asOf: string, blockTime: string): {freshness: Freshness, ageSeconds: number, clockSkew: boolean} {
  const ageSeconds = (utcInstant(parseInstant(asOf, 'as_of')) - utcInstant(parseInstant(blockTime, 'block_time'))) / 1000
  if (ageSeconds < -MAX_CLOCK_SKEW_SECONDS) return {freshness: 'future', ageSeconds, clockSkew: false}
  return {freshness: ageSeconds <= 60 ? 'current' : ageSeconds <= 900 ? 'aging' : 'stale', ageSeconds, clockSkew: ageSeconds < 0}
}

// Assessment (§6, §11).
export const REASONS = ['balance_unavailable', 'balance_stale', 'reserve_not_configured', 'pending_conflicts',
  'asset_mismatch', 'chain_mismatch', 'observation_orphaned', 'rpc_rate_limited', 'observation_in_future'] as const
export type Reason = typeof REASONS[number]
const INDETERMINATE: readonly Reason[] = ['balance_stale', 'pending_conflicts', 'observation_in_future']
export type Reliability = 'determinate' | 'indeterminate' | 'unavailable'
export const ASSESSMENT_NOTICE = 'Arithmetic on declared records and one observed balance. Not a statement of solvency. Nothing is reserved, paid or authorized.'

export type Observation = {
  id?: string, walletId: string, assetId: string,
  status: 'ok' | 'unavailable' | 'chain_mismatch' | 'asset_mismatch' | 'superseded',
  amount: string | null, blockTime: string | null, errorCode?: 'rpc_unavailable' | 'rpc_rate_limited' | null
}
export type AssessmentInput = {
  asOf: string, walletId: string, assetId: string,
  assetStatus: 'docs_listed' | 'chain_verified' | 'mismatch',  // required: a missing status is never read as accepted
  observation: Observation | null,
  reserve: string | null,          // null means not configured, never zero
  obligations: Obligation[],
  proposal?: string | null,        // absent: the question is only what is available
  pendingConflicts: number,        // required: a missing count is never read as zero
  registerReviewedAt?: string | null, lastImportAt?: string | null
}

export function assessWallet(input: AssessmentInput) {
  const asOf = parseInstant(input.asOf, 'as_of')
  const asset = findAsset(input.assetId)
  const pendingConflicts = input.pendingConflicts
  if (!['docs_listed', 'chain_verified', 'mismatch'].includes(input.assetStatus)) throw new DomainError('invalid_request', 'asset_status')
  if (!Number.isSafeInteger(pendingConflicts) || pendingConflicts < 0) throw new DomainError('invalid_request', 'pending_conflicts')
  const sameAsset = (id: string) => { try { return findAsset(id) === asset } catch { return false } }
  const obs = input.observation
  if (obs && obs.walletId !== input.walletId) throw new DomainError('mixed_wallets', 'observation')
  if (obs && !sameAsset(obs.assetId)) throw new DomainError('mixed_assets', 'observation')
  const ids = new Set<string>()
  for (const o of input.obligations) {
    if (ids.has(o.id)) throw new DomainError('duplicate_obligation', 'obligations')
    ids.add(o.id)
    if (o.walletId !== input.walletId) throw new DomainError('mixed_wallets', 'obligations')
    if (!sameAsset(o.assetId)) throw new DomainError('mixed_assets', 'obligations')
  }

  const reasons = new Set<Reason>()
  let balance: bigint | null = null
  let freshness: Freshness | null = null
  let ageSeconds: number | null = null
  const warnings: 'clock_skew'[] = []
  if (input.assetStatus === 'mismatch') reasons.add('asset_mismatch')
  if (!obs || obs.status === 'unavailable') {
    reasons.add('balance_unavailable')
    if (obs?.errorCode === 'rpc_rate_limited') reasons.add('rpc_rate_limited')
  } else if (obs.status === 'chain_mismatch') reasons.add('chain_mismatch')
  else if (obs.status === 'asset_mismatch') reasons.add('asset_mismatch')
  else if (obs.status === 'superseded') reasons.add('observation_orphaned')
  else if (obs.status === 'ok') {
    const amount = parseAtomic(obs.amount, 'balance', 'balance')
    if (obs.blockTime === null) throw new DomainError('invalid_time', 'block_time')
    const fresh = freshnessOf(asOf, obs.blockTime)
    if (input.assetStatus !== 'mismatch') {
      balance = amount
      freshness = fresh.freshness
      ageSeconds = fresh.ageSeconds
      if (fresh.freshness === 'stale') reasons.add('balance_stale')
      if (fresh.freshness === 'future') reasons.add('observation_in_future')
      if (fresh.clockSkew) warnings.push('clock_skew')
    }
  } else throw new DomainError('invalid_request', 'observation')

  const reserve = input.reserve === null ? null : parseAtomic(input.reserve, 'amount', 'reserve')
  if (reserve === null) reasons.add('reserve_not_configured')
  if (pendingConflicts > 0) reasons.add('pending_conflicts')
  const proposal = input.proposal === null || input.proposal === undefined ? null : parseAtomic(input.proposal, 'amount', 'proposal')

  const included: Record<string, unknown>[] = []
  const excluded: {id: string, reason: 'settled' | 'cancelled' | 'escrow_funded'}[] = []
  let obligations = 0n
  for (const o of input.obligations) {
    checkObligation(o)
    if (o.status !== 'open') excluded.push({id: o.id, reason: o.status as 'settled' | 'cancelled'})
    else if (o.funding === 'escrow_funded') excluded.push({id: o.id, reason: 'escrow_funded'})
    else {
      obligations += BigInt(o.outstanding)
      included.push({id: o.id, source_ns: o.sourceNs ?? null, source_id: o.sourceId ?? null, category: o.category,
        funding: o.funding, outstanding: o.outstanding, escrow_funded_amount: o.escrowFundedAmount ?? null,
        due_at: o.dueAt, revision: o.revision ?? null})
    }
  }

  const ordered = REASONS.filter(r => reasons.has(r))
  const reliability: Reliability = ordered.some(r => !INDETERMINATE.includes(r)) ? 'unavailable'
    : ordered.length ? 'indeterminate' : 'determinate'
  const available = balance !== null && reserve !== null ? balance - obligations - reserve : null
  const remaining = available !== null ? available - (proposal ?? 0n) : null
  if (reliability === 'unavailable' && available !== null) throw new Error('Unavailable assessment with a computed amount')
  if (available !== null && balance! - obligations - reserve! - (proposal ?? 0n) !== remaining) throw new Error('Assessment does not reconcile')
  const str = (v: bigint | null) => v === null ? null : String(v)
  return {
    as_of: asOf, chain_id: asset.chainId, wallet_id: input.walletId,
    asset: asset.symbol, asset_id: asset.assetId, decimals: asset.decimals,
    balance: str(balance), obligations: String(obligations), reserve: str(reserve),
    available: str(available), proposal: str(proposal), remaining: str(remaining),
    shortfall: remaining === null ? null : String(remaining < 0n ? -remaining : 0n),
    arithmetic_result: remaining === null ? null : remaining >= 0n ? 'fits' as const : 'shortfall' as const,
    reliability, reasons: ordered, warnings, freshness, observation_age_seconds: ageSeconds,
    observation: obs && obs.status === 'ok' && balance !== null ? {id: obs.id ?? null, block_time: obs.blockTime} : null,
    coverage: 'operator_declared' as const,
    coverage_detail: {register_reviewed_at: input.registerReviewedAt ?? null, last_import_at: input.lastImportAt ?? null,
      pending_conflicts: pendingConflicts, included_count: included.length, excluded_count: excluded.length},
    included, excluded, execution_authorized: false as const, notice: ASSESSMENT_NOTICE
  }
}
export type Assessment = ReturnType<typeof assessWallet>

// Presentation shared by every agent-facing surface (D9 finding): computed figures in human units plus a
// one-line summary, so a client quotes them instead of redoing the arithmetic. Exact, no rounding.
export function formatAmount(atomic: string, unit: {symbol: string, decimals: number}): string {
  return formatUnits(atomic, unit.decimals) + ' ' + unit.symbol
}
export function displayAmounts(data: Record<string, unknown>, keys: readonly string[], unit: {symbol: string, decimals: number}) {
  return Object.fromEntries([['unit', unit.symbol],
    ...keys.filter(key => typeof data[key] === 'string').map(key => [key, formatUnits(data[key] as string, unit.decimals)])])
}
const ASSESSMENT_AMOUNTS = ['balance', 'obligations', 'reserve', 'available', 'proposal', 'remaining', 'shortfall'] as const
export function presentAssessment(a: Assessment) {
  const unit = {symbol: a.asset, decimals: a.decimals}
  const h = (v: string | null) => v === null ? 'unknown' : formatAmount(v, unit)
  const display = Object.fromEntries([['unit', a.asset], ...ASSESSMENT_AMOUNTS.map(k => [k, a[k] === null ? null : formatUnits(a[k] as string, a.decimals)])])
  const counted = `${a.coverage_detail.included_count} open obligations` +
    (a.excluded.length ? `, ${a.excluded.length} excluded` : '')
  let summary: string
  if (a.reliability === 'unavailable') {
    summary = `No result: ${a.reasons.join(', ')}. Nothing was computed from missing or invalid inputs. ` +
      `Declared obligations: ${h(a.obligations)} (${counted}). Balance ${h(a.balance)}. Reserve ${h(a.reserve)}.`
  } else {
    const verdict = a.proposal === null
      ? (a.arithmetic_result === 'fits' ? `Available: ${h(a.available)}.` : `Obligations and reserve exceed the balance by ${h(a.shortfall)}.`)
      : a.arithmetic_result === 'fits'
        ? `Proposal ${h(a.proposal)} fits: ${h(a.remaining)} would remain.`
        : `Proposal ${h(a.proposal)} does not fit: short by ${h(a.shortfall)}.`
    summary = (a.reliability === 'indeterminate' ? `Indeterminate (${a.reasons.join(', ')}). ` : '') + verdict +
      ` Available = balance ${h(a.balance)} - obligations ${h(a.obligations)} (${counted}) - reserve ${h(a.reserve)} = ${h(a.available)}.` +
      (a.freshness === 'aging' || a.freshness === 'stale' ? ` Balance observed ${a.observation_age_seconds} s before ${a.as_of}.` : '') +
      (a.freshness === 'future' ? ` The balance's block time is ${-a.observation_age_seconds!} s after ${a.as_of}, so its age is unknown.` : '') +
      (a.warnings.includes('clock_skew') ? ` Clock skew: the block time is ${-a.observation_age_seconds!} s after ${a.as_of}, within the 5 s tolerance.` : '')
  }
  return {display, summary}
}

// Coverage report (§12). Unknown stays unknown, and the report never claims completeness.
export const NOT_READ = 'On-chain allowances and other exposures are not read in the MVP.'
export type CoverageInput = {
  asOf: string,
  manualCount: number,
  imports: {namespace: string, lastBatchId: string | null, lastAppliedAt: string | null}[],
  pendingPreviews: number, pendingConflicts: number,
  excluded: {reason: string}[],
  registerReviewedAt: string | null,
  observations: {walletId: string, assetId: string, status: Observation['status'] | null, blockTime: string | null}[]
}
export function coverageReport(input: CoverageInput) {
  const count = (n: number, field: string) => {
    if (!Number.isSafeInteger(n) || n < 0) throw new DomainError('invalid_request', field)
    return n
  }
  const excluded: Record<string, number> = {}
  for (const {reason} of input.excluded) excluded[reason] = (excluded[reason] ?? 0) + 1
  return {
    as_of: parseInstant(input.asOf, 'as_of'), coverage: 'operator_declared' as const, complete: false as const,
    sources: {
      manual: {count: count(input.manualCount, 'manual_count')},
      imports: [...input.imports].sort((a, b) => a.namespace < b.namespace ? -1 : a.namespace > b.namespace ? 1 : 0)
        .map(i => ({namespace: i.namespace, last_batch_id: i.lastBatchId, last_applied_at: i.lastAppliedAt}))
    },
    freshness: input.observations.map(o => {
      const fresh = o.status === 'ok' && o.blockTime ? freshnessOf(input.asOf, o.blockTime) : null
      return {wallet_id: o.walletId, asset_id: findAsset(o.assetId).assetId, status: o.status ?? 'unknown',
        freshness: fresh ? fresh.freshness : 'unknown', observation_age_seconds: fresh ? fresh.ageSeconds : null}
    }),
    pending_previews: count(input.pendingPreviews, 'pending_previews'),
    pending_conflicts: count(input.pendingConflicts, 'pending_conflicts'),
    excluded_by_reason: Object.fromEntries(Object.entries(excluded).sort()),
    register_reviewed_at: input.registerReviewedAt,
    not_read: NOT_READ
  }
}

// Private schedule (§6, P5). The same window rules as projectSchedule, for one wallet and one asset, without
// a balance: the schedule groups declared obligations by due date and never needs the chain. Only open
// unfunded or partially funded rows count, at their outstanding amount; escrow-funded rows are excluded.
export function scheduleWallet(input: {asOf: string, days: number, walletId: string, assetId: string, obligations: Obligation[]}) {
  if (!SCHEDULE_WINDOWS.includes(input.days)) throw new DomainError('invalid_request', 'days')
  const asOf = parseInstant(input.asOf, 'as_of')
  const asset = findAsset(input.assetId)
  const rows: (DatedObligation & {category: Category, funding: Funding, revision: number | null})[] = []
  for (const o of input.obligations) {
    if (o.walletId !== input.walletId) throw new DomainError('mixed_wallets', 'obligations')
    if (findAsset(o.assetId) !== asset) throw new DomainError('mixed_assets', 'obligations')
    checkObligation(o)
    if (o.status === 'open' && o.funding !== 'escrow_funded')
      rows.push({id: o.id, amount: o.outstanding, dueAt: o.dueAt, category: o.category, funding: o.funding, revision: o.revision ?? null})
  }
  const p = projectSchedule('0', '0', rows, asOf, input.days)
  return {
    as_of: asOf, cutoff: p.cutoff, days: input.days, wallet_id: input.walletId, asset: asset.symbol, asset_id: asset.assetId,
    decimals: asset.decimals, obligations: p.committed, overdue: p.overdue, due_within_window: p.dueWithinWindow,
    due_later: p.dueLater, near_term: p.nearTerm,
    rows: p.obligations.map(r => ({id: r.id, outstanding: r.amount, due_at: r.dueAt, group: r.group === 'dueWithinWindow' ? 'due_within_window' : r.group === 'dueLater' ? 'due_later' : 'overdue',
      category: r.category, funding: r.funding, revision: r.revision}))
  }
}
