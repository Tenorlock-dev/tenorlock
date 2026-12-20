// Membership state machine. Pure: no I/O, no clock, no chain reads, no imports.
// The caller supplies times, outcomes and randomness. Nothing calls this module yet: membership stays off.
//
// The mixed verification model approved for offline implementation:
// - one shared randomized check time per UTC day, and one pinned block per round, even across batches;
// - one same-day retry after an infrastructure failure, on the same pinned block where it is still readable;
// - a provisional tier at enrollment for a limited time, at most once per address and per workspace
//   within the repeat window;
// - an established tier after qualifying observations on separate UTC days; the tier is the lowest of the
//   last ones, so a rise takes several days and a fall takes effect at once;
// - an infrastructure failure never downgrades at once: an established tier is kept for the grace period
//   counted from the start of the failure, and comes back at the next qualifying observation;
// - one workspace per address per UTC month (the claim), renewed first for the incumbent;
// - a confirmed verification outage pauses an active provisional window: it is extended by the outage time
//   that overlaps it, within a cumulative budget per enrollment and a cap on the total window; an outage is
//   never a qualifying observation, and a window that already ended is never revived;
// - after a confirmed outage ends, one recovery round per incident brings the next check forward;
// - failures are classified: a global infrastructure outage, a service fault (our own credentials or
//   configuration), an individual failure, a confirmed balance below the threshold, and invalid credentials
//   for one membership. Only the first two can open an incident.
// Every value is a policy parameter. Addresses never enter this module: the caller passes an opaque
// keyed hash (64 lower-case hex characters), so a raw 0x address is refused and the address-to-workspace link stays private.

const HOUR_MS = 3_600_000
const DAY_MS = 86_400_000

export type MembershipPolicy = {
  provisionalMs: number, repeatWindowMs: number, qualifyingDays: number, graceMs: number,
  sameDayRetry: boolean, minRetryDelayMs: number, provisionalTier: number,
  outageExtensionMaxMs: number,      // cumulative provisional extension per enrollment
  provisionalMaxTotalMs: number,     // the provisional window, extensions included, never exceeds this
  recoveryRound: boolean, recoveryMinDelayMs: number, recoveryMaxDelayMs: number,
  serviceFaultsExtend: boolean       // whether a service fault (ours) also pauses provisional windows
}
export const DEFAULT_POLICY: Readonly<MembershipPolicy> = Object.freeze({
  provisionalMs: 72 * HOUR_MS, repeatWindowMs: 90 * DAY_MS, qualifyingDays: 3, graceMs: 72 * HOUR_MS,
  sameDayRetry: true, minRetryDelayMs: 15 * 60_000, provisionalTier: 1,
  outageExtensionMaxMs: 72 * HOUR_MS, provisionalMaxTotalMs: 144 * HOUR_MS,
  recoveryRound: true, recoveryMinDelayMs: 5 * 60_000, recoveryMaxDelayMs: 60 * 60_000,
  serviceFaultsExtend: true
})

export class MembershipError extends Error {
  code: string
  constructor(code: string) { super(code); this.code = code }
}

export function checkPolicy(p: MembershipPolicy): MembershipPolicy {
  const ms = (v: number) => Number.isSafeInteger(v) && v >= 0
  if (!ms(p.provisionalMs) || !ms(p.repeatWindowMs) || !ms(p.graceMs) || !ms(p.minRetryDelayMs) ||
      !Number.isSafeInteger(p.qualifyingDays) || p.qualifyingDays < 1 || p.qualifyingDays > 31 ||
      !Number.isSafeInteger(p.provisionalTier) || p.provisionalTier < 1 || typeof p.sameDayRetry !== 'boolean' ||
      !ms(p.outageExtensionMaxMs) || !ms(p.provisionalMaxTotalMs) || p.provisionalMaxTotalMs < p.provisionalMs ||
      typeof p.recoveryRound !== 'boolean' || !ms(p.recoveryMinDelayMs) || !ms(p.recoveryMaxDelayMs) ||
      p.recoveryMaxDelayMs < p.recoveryMinDelayMs || typeof p.serviceFaultsExtend !== 'boolean')
    throw new MembershipError('invalid_policy')
  return p
}

const ADDRESS_KEY = /^[0-9a-f]{64}$/
const WORKSPACE_REF = /^[A-Za-z0-9_-]{1,64}$/
function key(value: unknown): string {
  if (typeof value !== 'string' || !ADDRESS_KEY.test(value)) throw new MembershipError('invalid_address_key')
  return value
}
function ref(value: unknown): string {
  if (typeof value !== 'string' || !WORKSPACE_REF.test(value)) throw new MembershipError('invalid_workspace_ref')
  return value
}
function at(value: unknown): number {
  if (!Number.isSafeInteger(value) || (value as number) < 0) throw new MembershipError('invalid_time')
  return value as number
}

export const utcDay = (ms: number) => new Date(at(ms)).toISOString().slice(0, 10)
export const utcPeriod = (ms: number) => new Date(at(ms)).toISOString().slice(0, 7)
const dayStart = (ms: number) => Math.floor(at(ms) / DAY_MS) * DAY_MS
function periodEnd(period: string): number {
  const [y, m] = period.split('-').map(Number)
  return Date.UTC(y, m, 1)  // first instant of the next month (month index m is the next month)
}

// Tier from a balance in base units: 0 below the first threshold, else the number of thresholds reached.
// Exact integers only. Only the tier leaves this function; callers store the tier, never the balance.
export function tierFor(balance: string, thresholds: readonly string[]): number {
  const canonical = /^(0|[1-9][0-9]{0,77})$/
  if (typeof balance !== 'string' || !canonical.test(balance)) throw new MembershipError('invalid_balance')
  if (!thresholds.length || thresholds.some(t => typeof t !== 'string' || !canonical.test(t) || t === '0'))
    throw new MembershipError('invalid_thresholds')
  const values = thresholds.map(BigInt)
  if (values.some((v, i) => i > 0 && v <= values[i - 1])) throw new MembershipError('invalid_thresholds')
  const b = BigInt(balance)
  return values.filter(v => b >= v).length
}

// ---- Registry: claims and provisional history, shared by every membership ------------------------------
export type Registry = {
  claims: Record<string, Record<string, string | null>>,  // period -> address key -> workspace ref (null: deleted)
  provisionalByAddress: Record<string, number>,
  provisionalByWorkspace: Record<string, number>
}
export const emptyRegistry = (): Registry => ({claims: {}, provisionalByAddress: {}, provisionalByWorkspace: {}})
const copy = <T>(v: T): T => structuredClone(v)

// Takes or confirms the claim for this period. Refused when another workspace, or a deleted one, holds it.
function claim(registry: Registry, addressKey: string, workspaceRef: string, atMs: number): boolean {
  const period = utcPeriod(atMs)
  const claims = registry.claims[period] ?? (registry.claims[period] = {})
  if (!(addressKey in claims)) { claims[addressKey] = workspaceRef; return true }
  return claims[addressKey] === workspaceRef
}

// At the start of a period, incumbents renew before any new enrollment is processed.
export function renewClaims(registry: Registry, memberships: readonly Membership[], atMs: number): Registry {
  const next = copy(registry)
  for (const m of memberships) if (m.status !== 'unlinked') claim(next, m.addressKey, m.workspaceRef, atMs)
  return next
}

// A deleted workspace keeps blocking its claims until they expire, but no longer names the workspace.
export function forgetWorkspace(registry: Registry, workspaceRef: string): Registry {
  const next = copy(registry)
  for (const claims of Object.values(next.claims))
    for (const k of Object.keys(claims)) if (claims[k] === workspaceRef) claims[k] = null
  delete next.provisionalByWorkspace[workspaceRef]
  return next
}

// Claims are kept until one day after their period ends; provisional history for the repeat window.
export function purgeRegistry(registry: Registry, nowMs: number, policy: MembershipPolicy = DEFAULT_POLICY): Registry {
  const next = copy(registry)
  for (const period of Object.keys(next.claims)) if (periodEnd(period) + DAY_MS <= at(nowMs)) delete next.claims[period]
  for (const book of [next.provisionalByAddress, next.provisionalByWorkspace])
    for (const [k, t] of Object.entries(book)) if (nowMs - t >= policy.repeatWindowMs) delete book[k]
  return next
}

// ---- One membership ------------------------------------------------------------------------------------
// qualifies / below: a confirmed reading. failed: no reading for this member (infrastructure, or a fault on our
// side such as our provider credentials or configuration). invalid: the credentials this membership already
// rests on were checked and no longer hold (for example the member revoked the link); no grace, like a below
// reading. The basis is required, so a rejected new attempt can never be passed off as invalid credentials.
export type Outcome = {kind: 'qualifies', tier: number} | {kind: 'below'} | {kind: 'failed'} |
  {kind: 'invalid', basis: 'membership_credentials'}
export type Membership = {
  workspaceRef: string, addressKey: string,
  status: 'collecting' | 'established' | 'unlinked',
  provisionalUntil: number | null,          // end of the provisional window, completed extensions included
  provisionalFrom: number | null,           // start of the provisional window (enrollment)
  provisionalClosed: boolean,               // ended by a rule (below, invalid, claim lost, unlink): never extended again
  extensionUsedMs: number,                  // cumulative outage extension for this enrollment
  pause: {incidentId: string, sinceMs: number} | null,   // an open outage pausing the provisional window
  lastPauseEndMs: number | null,
  streak: {day: string, tier: number}[],   // qualifying observations on separate UTC days, newest last
  failingSince: number | null,             // start of the current infrastructure failure, if any
  lastAt: number
}

export function enroll(registry: Registry, input: {workspaceRef: string, addressKey: string, atMs: number, tier: number},
                       policy: MembershipPolicy = DEFAULT_POLICY): {registry: Registry, membership: Membership} {
  checkPolicy(policy)
  const workspaceRef = ref(input.workspaceRef), addressKey = key(input.addressKey), atMs = at(input.atMs)
  if (!Number.isSafeInteger(input.tier) || input.tier < 1) throw new MembershipError('not_qualifying')
  const next = copy(registry)
  if (!claim(next, addressKey, workspaceRef, atMs)) throw new MembershipError('address_claimed')
  const lastA = next.provisionalByAddress[addressKey], lastW = next.provisionalByWorkspace[workspaceRef]
  const eligible = policy.provisionalMs > 0 && [lastA, lastW].every(t => t === undefined || atMs - t >= policy.repeatWindowMs)
  if (eligible) { next.provisionalByAddress[addressKey] = atMs; next.provisionalByWorkspace[workspaceRef] = atMs }
  const membership: Membership = {workspaceRef, addressKey, status: 'collecting',
    provisionalUntil: eligible ? atMs + policy.provisionalMs : null, provisionalFrom: eligible ? atMs : null,
    provisionalClosed: false, extensionUsedMs: 0, pause: null, lastPauseEndMs: null,
    streak: [{day: utcDay(atMs), tier: input.tier}], failingSince: null, lastAt: atMs}
  return {registry: next, membership: settle(membership, policy)}
}

function settle(m: Membership, policy: MembershipPolicy): Membership {
  if (m.streak.length > policy.qualifyingDays) m.streak = m.streak.slice(-policy.qualifyingDays)
  if (m.status === 'collecting' && m.streak.length >= policy.qualifyingDays) m.status = 'established'
  return m
}

// Applies one round's final outcome (after any retry) to one membership.
export function observe(membership: Membership, registry: Registry, input: {atMs: number, outcome: Outcome},
                        policy: MembershipPolicy = DEFAULT_POLICY): {registry: Registry, membership: Membership} {
  checkPolicy(policy)
  const m = copy(membership), next = copy(registry), atMs = at(input.atMs), o = input.outcome
  if (m.status === 'unlinked') throw new MembershipError('unlinked')
  if (atMs < m.lastAt) throw new MembershipError('out_of_order')
  m.lastAt = atMs
  if (!['qualifies', 'below', 'failed', 'invalid'].includes(o.kind) ||
      (o.kind === 'invalid' && (o as {basis?: unknown}).basis !== 'membership_credentials')) throw new MembershipError('invalid_outcome')
  if (o.kind === 'failed') {
    if (m.failingSince === null) m.failingSince = atMs
    return {registry: next, membership: m}
  }
  if (!claim(next, m.addressKey, m.workspaceRef, atMs)) {
    // Another workspace holds this address for the period: no tier here until a later period.
    m.status = 'collecting'; m.streak = []; m.failingSince = null
    closeProvisional(m, atMs, policy)
    return {registry: next, membership: m}
  }
  m.failingSince = null
  if (o.kind === 'below' || o.kind === 'invalid' || !Number.isSafeInteger(o.tier) || o.tier < 1) {
    // Ordinary rules: a confirmed low balance or invalid credentials end the tier at once, with no grace.
    m.status = 'collecting'; m.streak = []
    closeProvisional(m, atMs, policy)
    return {registry: next, membership: m}
  }
  const day = utcDay(atMs), last = m.streak.at(-1)
  if (last && last.day === day) last.tier = Math.min(last.tier, o.tier)   // a second reading the same day never counts twice
  else m.streak.push({day, tier: o.tier})
  return {registry: next, membership: settle(m, policy)}
}

// A rejected enrollment, replacement or reverification attempt (a bad signature, an expired message, a balance
// too low for a new link) never changes an existing membership: it is not an observation of that membership.
// This returns the membership unchanged; the caller records the attempt elsewhere.
export type RejectedAttempt = {kind: 'enrollment' | 'replacement' | 'reverification', atMs: number, reason: string}
export function attemptRejected(membership: Membership, attempt: RejectedAttempt): Membership {
  at(attempt.atMs)
  if (!['enrollment', 'replacement', 'reverification'].includes(attempt.kind)) throw new MembershipError('invalid_attempt')
  return copy(membership)
}

// Ends the provisional window now, including any extension a running pause would have added.
function closeProvisional(m: Membership, atMs: number, policy: MembershipPolicy) {
  if (m.provisionalUntil !== null) m.provisionalUntil = Math.min(Math.max(m.provisionalUntil, liveEnd(m, atMs, policy)), atMs)
  m.provisionalClosed = true; m.pause = null
}

export function unlink(membership: Membership, atMs: number, policy: MembershipPolicy = DEFAULT_POLICY): Membership {
  const m = copy(membership)
  m.status = 'unlinked'; m.lastAt = Math.max(m.lastAt, at(atMs))
  closeProvisional(m, atMs, policy)
  return m   // the claim stays in the registry until its period ends
}

export type TierView = {tier: number, state: 'none' | 'provisional' | 'established' | 'grace' | 'suspended_infrastructure'}
export function effectiveTier(m: Membership, nowMs: number, policy: MembershipPolicy = DEFAULT_POLICY): TierView {
  at(nowMs)
  if (m.status === 'unlinked') return {tier: 0, state: 'none'}
  if (m.status === 'established') {
    const tier = Math.min(...m.streak.map(s => s.tier))
    if (m.failingSince === null) return {tier, state: 'established'}
    return nowMs < m.failingSince + policy.graceMs ? {tier, state: 'grace'} : {tier: 0, state: 'suspended_infrastructure'}
  }
  if (m.provisionalUntil !== null && nowMs < liveEnd(m, nowMs, policy))
    return {tier: Math.min(policy.provisionalTier, ...m.streak.map(s => s.tier)), state: 'provisional'}
  return {tier: 0, state: 'none'}
}

// ---- Provisional outage compensation -----------------------------------------------------------------
// How much more the provisional window may still grow: the cumulative budget and the total cap, whichever is less.
export function extensionRemaining(m: Membership, policy: MembershipPolicy = DEFAULT_POLICY): number {
  if (m.provisionalUntil === null || m.provisionalFrom === null || m.provisionalClosed) return 0
  return Math.max(0, Math.min(policy.outageExtensionMaxMs - m.extensionUsedMs, m.provisionalFrom + policy.provisionalMaxTotalMs - m.provisionalUntil))
}
// The window's end as seen at nowMs: while a pause runs, the clock stands still, within the remaining budget.
function liveEnd(m: Membership, nowMs: number, policy: MembershipPolicy): number {
  if (m.provisionalUntil === null) return 0
  if (!m.pause || m.provisionalClosed) return m.provisionalUntil
  return m.provisionalUntil + Math.min(Math.max(0, nowMs - m.pause.sinceMs), extensionRemaining(m, policy))
}

// A confirmed outage starts (sinceMs: its first observed failed check). Pauses the window only when it is
// active at that moment; a window that ended, or was ended by a rule, is never revived. One pause at a time,
// and never one that starts before the previous one ended, so a replayed event cannot count twice.
export function pauseProvisional(membership: Membership, input: {incidentId: string, sinceMs: number},
                                 policy: MembershipPolicy = DEFAULT_POLICY): Membership {
  checkPolicy(policy)
  const m = copy(membership), since = at(input.sinceMs)
  if (m.status !== 'collecting' || m.provisionalUntil === null || m.provisionalClosed || m.pause) return m
  if (since >= m.provisionalUntil || (m.provisionalFrom !== null && since < m.provisionalFrom)) return m
  if (m.lastPauseEndMs !== null && since < m.lastPauseEndMs) return m
  m.pause = {incidentId: ref(input.incidentId), sinceMs: since}
  return m
}
// The outage ends (recovery confirmed at atMs). The time it overlapped the window is added, within the limits.
export function resumeProvisional(membership: Membership, input: {incidentId: string, atMs: number},
                                  policy: MembershipPolicy = DEFAULT_POLICY): Membership {
  checkPolicy(policy)
  const m = copy(membership), atMs = at(input.atMs)
  if (!m.pause || m.pause.incidentId !== input.incidentId || atMs < m.pause.sinceMs) return m
  const added = Math.min(atMs - m.pause.sinceMs, extensionRemaining(m, policy))
  m.provisionalUntil = m.provisionalUntil! + added
  m.extensionUsedMs += added
  m.lastPauseEndMs = atMs; m.pause = null
  return m
}

// ---- Incidents: confirmed global outages and service faults ---------------------------------------------
export type Incident = {
  id: string, kind: 'global_outage' | 'service_fault',
  startedAtMs: number,             // the first observed failed check
  endedAtMs: number | null,        // recovery confirmed; null while open
  recoveryRoundAtMs: number | null // the one recovery round of this incident, once planned
}
export const incidentEligible = (i: Incident, policy: MembershipPolicy = DEFAULT_POLICY) =>
  i.kind === 'global_outage' || (i.kind === 'service_fault' && policy.serviceFaultsExtend)

// Opens an incident from a round in which every member failed. Null for any other round.
export function incidentFromRound(id: string, round: Round, result: RoundResult): Incident | null {
  if (result.failureClass !== 'global_outage' && result.failureClass !== 'service_fault') return null
  return {id: ref(id), kind: result.failureClass, startedAtMs: at(round.scheduledAtMs), endedAtMs: null, recoveryRoundAtMs: null}
}
export function closeIncident(incident: Incident, atMs: number): Incident {
  if (incident.endedAtMs !== null) throw new MembershipError('incident_closed')
  if (at(atMs) < incident.startedAtMs) throw new MembershipError('out_of_order')
  return {...incident, endedAtMs: atMs}
}
// A recovery round that fails again reopens the same incident: no second recovery round, and the next
// regular round decides. sinceMs is the failed recovery round, the first failed check of the new stretch.
export function reopenIncident(incident: Incident, sinceMs: number): Incident {
  if (incident.endedAtMs === null || incident.recoveryRoundAtMs === null) throw new MembershipError('incident_not_recovering')
  if (at(sinceMs) < incident.endedAtMs) throw new MembershipError('out_of_order')
  return {...incident, endedAtMs: null}
}
// One recovery round per incident, a short random delay after recovery, shared by every member.
export function planRecoveryRound(incident: Incident, random: () => number, policy: MembershipPolicy = DEFAULT_POLICY):
    {incident: Incident, round: Round} | null {
  checkPolicy(policy)
  if (!policy.recoveryRound) return null
  if (incident.endedAtMs === null) throw new MembershipError('incident_open')
  if (incident.recoveryRoundAtMs !== null) throw new MembershipError('recovery_already_planned')
  const r = random()
  if (!(r >= 0 && r < 1)) throw new MembershipError('invalid_random')
  const atMs = incident.endedAtMs + policy.recoveryMinDelayMs + Math.floor(r * (policy.recoveryMaxDelayMs - policy.recoveryMinDelayMs))
  return {incident: {...incident, recoveryRoundAtMs: atMs}, round: {day: utcDay(atMs), scheduledAtMs: atMs, recoveryOf: incident.id}}
}
// Applies an incident's start or end to every membership. Only eligible incidents pause provisional windows.
export function applyIncident(memberships: Record<string, Membership>, event: {type: 'start' | 'end', incident: Incident, atMs: number},
                              policy: MembershipPolicy = DEFAULT_POLICY): Record<string, Membership> {
  const out: Record<string, Membership> = {}
  for (const [id, m] of Object.entries(memberships)) {
    if (event.type === 'start') out[id] = incidentEligible(event.incident, policy) ? pauseProvisional(m, {incidentId: event.incident.id, sinceMs: event.atMs}, policy) : m
    else out[id] = resumeProvisional(m, {incidentId: event.incident.id, atMs: event.atMs}, policy)
  }
  return out
}

// ---- Rounds: one shared time and one pinned block -----------------------------------------------------
export type Round = {day: string, scheduledAtMs: number, recoveryOf?: string}
// One shared random time inside the UTC day of dayMs. random() must return [0, 1).
export function scheduleRound(dayMs: number, random: () => number): Round {
  const r = random()
  if (!(r >= 0 && r < 1)) throw new MembershipError('invalid_random')
  const start = dayStart(dayMs)
  return {day: utcDay(start), scheduledAtMs: start + Math.floor(r * DAY_MS)}
}
// At most one retry, later the same UTC day and no sooner than the minimum delay. Null when none is possible.
export function planRetry(round: Round, failedAtMs: number, random: () => number, policy: MembershipPolicy = DEFAULT_POLICY): number | null {
  if (!policy.sameDayRetry) return null
  const earliest = at(failedAtMs) + policy.minRetryDelayMs, end = dayStart(round.scheduledAtMs) + DAY_MS
  if (utcDay(failedAtMs) !== round.day || earliest >= end) return null
  const r = random()
  if (!(r >= 0 && r < 1)) throw new MembershipError('invalid_random')
  return earliest + Math.floor(r * (end - earliest))
}

export type BatchResult = {block: string | null, error?: string | null, outcomes: Record<string, Outcome>}
export type ErrorClass = 'infrastructure' | 'service_credentials' | 'configuration'
// Batch error codes by class. Our own credentials or configuration are a service fault, not an outage, and are
// reported apart. Unknown codes count as infrastructure: the member is never blamed for an unexplained error.
// Our provider account: rejected or missing API keys, an unpaid plan or an exhausted quota.
const SERVICE_CREDENTIAL_ERRORS = ['rpc_unauthorized', 'rpc_forbidden', 'api_key_invalid', 'api_key_missing',
  'rpc_payment_required', 'rpc_quota_exhausted']
const CONFIGURATION_ERRORS = ['chain_mismatch', 'contract_missing', 'invalid_thresholds', 'invalid_configuration', 'rpc_endpoint_invalid']
export function errorClass(code: string): ErrorClass {
  if (SERVICE_CREDENTIAL_ERRORS.includes(code)) return 'service_credentials'
  if (CONFIGURATION_ERRORS.includes(code)) return 'configuration'
  return 'infrastructure'
}
export type RetryResult = BatchResult & {repinned?: boolean, repinReason?: 'block_unavailable' | null}
export type RoundResult = {
  outcomes: Record<string, Outcome>, globalOutage: boolean, partial: boolean, repinned: boolean,
  discardedBatches: number, failedMembers: string[],
  // none: every member answered. individual: some failed. global_outage: all failed, infrastructure involved.
  // service_fault: all failed, only because of our credentials or configuration.
  failureClass: 'none' | 'individual' | 'global_outage' | 'service_fault',
  errorClasses: ErrorClass[]
}

// Combines every batch of one round, then the optional retry, into one outcome per expected member.
// - A batch answered at any block other than the pinned one is discarded: its members count as failed.
//   Results from different blocks are never mixed in one round.
// - A member missing from every batch counts as failed, never as skipped.
// - The retry covers only members that failed. It must use the pinned block, unless that block could not
//   be read any more (repinReason 'block_unavailable'); then its new block is accepted and flagged.
export function combineRound(input: {members: readonly string[], pinnedBlock: string | null,
                                     batches: readonly BatchResult[], retry?: RetryResult | null}): RoundResult {
  const block = /^(0|[1-9][0-9]{0,30})$/
  if (input.pinnedBlock !== null && !block.test(input.pinnedBlock)) throw new MembershipError('invalid_block')
  const outcomes: Record<string, Outcome> = {}
  let discardedBatches = 0
  const classes = new Set<ErrorClass>()
  const usable = (b: BatchResult, pinned: string | null) => pinned !== null && !b.error && b.block === pinned
  const discard = (b: BatchResult) => { discardedBatches++; classes.add(b.error ? errorClass(b.error) : 'infrastructure') }
  for (const b of input.batches) {
    if (!usable(b, input.pinnedBlock)) { discard(b); continue }
    for (const [id, o] of Object.entries(b.outcomes)) if (input.members.includes(id)) outcomes[id] = o
  }
  let repinned = false
  const failedFirst = input.members.filter(id => !outcomes[id] || outcomes[id].kind === 'failed')
  const r = input.retry
  if (r && failedFirst.length) {
    const samePin = usable(r, input.pinnedBlock)
    const newPin = !samePin && !r.error && r.block !== null && block.test(r.block) && r.repinned === true &&
      r.repinReason === 'block_unavailable'
    if (samePin || newPin) {
      repinned = newPin
      for (const id of failedFirst) if (r.outcomes[id]) outcomes[id] = r.outcomes[id]
    } else discard(r)
  }
  for (const id of input.members) if (!outcomes[id]) outcomes[id] = {kind: 'failed'}
  const failedMembers = input.members.filter(id => outcomes[id].kind === 'failed')
  const globalOutage = input.members.length > 0 && failedMembers.length === input.members.length
  const serviceOnly = classes.size > 0 && !classes.has('infrastructure')
  const failureClass = !failedMembers.length ? 'none' : !globalOutage ? 'individual' : serviceOnly ? 'service_fault' : 'global_outage'
  return {outcomes, globalOutage, partial: failedMembers.length > 0 && failedMembers.length < input.members.length, repinned,
    discardedBatches, failedMembers, failureClass, errorClasses: [...classes].sort()}
}

// Applies a combined round to many memberships. A failure is dated at the round's scheduled time, which for
// a global outage is the start of the outage: the grace period runs from there for every member.
export function applyRound(memberships: Record<string, Membership>, registry: Registry, round: Round, result: RoundResult,
                           policy: MembershipPolicy = DEFAULT_POLICY): {registry: Registry, memberships: Record<string, Membership>} {
  let reg = registry
  const out: Record<string, Membership> = {}
  for (const [id, m] of Object.entries(memberships)) {
    if (m.status === 'unlinked' || !result.outcomes[id]) { out[id] = m; continue }
    const r = observe(m, reg, {atMs: round.scheduledAtMs, outcome: result.outcomes[id]}, policy)
    reg = r.registry; out[id] = r.membership
  }
  return {registry: reg, memberships: out}
}
