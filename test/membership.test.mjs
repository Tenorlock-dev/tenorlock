// The pure membership state machine (mixed verification model). Deterministic, no I/O.
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import {
  DEFAULT_POLICY, MembershipError, checkPolicy, tierFor, emptyRegistry, enroll, observe, unlink, effectiveTier,
  renewClaims, forgetWorkspace, purgeRegistry, scheduleRound, planRetry, combineRound, applyRound, utcDay, utcPeriod,
  pauseProvisional, resumeProvisional, extensionRemaining, incidentFromRound, closeIncident, reopenIncident, planRecoveryRound,
  applyIncident, incidentEligible, errorClass, attemptRejected
} from '../src/membership.ts'

const H = 3_600_000, D = 24 * H
const t = (iso) => Date.parse(iso)
const A = 'a'.repeat(64), B = 'b'.repeat(64)
const Q = (tier = 1) => ({kind: 'qualifies', tier})
const BELOW = {kind: 'below'}, FAILED = {kind: 'failed'}
const code = (fn, expected) => assert.throws(fn, e => e instanceof MembershipError && e.code === expected, expected)
function seq(start, steps, policy = DEFAULT_POLICY) {
  // steps: [isoTime, outcome]; returns the final {registry, membership}
  let s = enroll(emptyRegistry(), {workspaceRef: 'w1', addressKey: A, atMs: t(start), tier: 2}, policy)
  for (const [iso, outcome] of steps) s = observe(s.membership, s.registry, {atMs: t(iso), outcome}, policy)
  return s
}
function rng(seed) { let s = seed >>> 0 || 1; return () => { s ^= s << 13; s >>>= 0; s ^= s >>> 17; s ^= s << 5; s >>>= 0; return s / 4294967296 } }

test('M1. honest member: provisional at enrollment, established on the third separate UTC day, inside the 72 h window', () => {
  const e = enroll(emptyRegistry(), {workspaceRef: 'w1', addressKey: A, atMs: t('2026-12-10T10:00:00Z'), tier: 2})
  assert.deepEqual(effectiveTier(e.membership, t('2026-12-10T10:00:00Z')), {tier: 1, state: 'provisional'}, 'provisional is the lowest tier')
  const s = seq('2026-12-10T10:00:00Z', [['2026-12-11T03:00:00Z', Q(2)], ['2026-12-12T22:00:00Z', Q(2)]])
  assert.equal(s.membership.status, 'established')
  assert.deepEqual(effectiveTier(s.membership, t('2026-12-12T22:00:00Z')), {tier: 2, state: 'established'})
  assert.ok(t('2026-12-12T22:00:00Z') < s.membership.provisionalUntil, 'established before provisional ends')
  assert.deepEqual(effectiveTier(e.membership, t('2026-12-13T10:00:00Z')), {tier: 0, state: 'none'}, 'provisional alone ends at 72 h')
})

test('M2. two readings on one UTC day count once, and keep the lower tier', () => {
  const s = seq('2026-12-10T01:00:00Z', [['2026-12-10T20:00:00Z', Q(3)], ['2026-12-11T05:00:00Z', Q(1)], ['2026-12-11T09:00:00Z', Q(3)]])
  assert.equal(s.membership.status, 'collecting')
  assert.deepEqual(s.membership.streak, [{day: '2026-12-10', tier: 2}, {day: '2026-12-11', tier: 1}])
})

test('M3. the established tier is the lowest of the last three: a fall is immediate, a rise takes three days', () => {
  let s = seq('2026-12-10T01:00:00Z', [['2026-12-11T01:00:00Z', Q(2)], ['2026-12-12T01:00:00Z', Q(2)], ['2026-12-13T01:00:00Z', Q(1)]])
  assert.equal(effectiveTier(s.membership, t('2026-12-13T01:00:00Z')).tier, 1)
  for (const d of ['14', '15']) s = observe(s.membership, s.registry, {atMs: t(`2026-12-${d}T01:00:00Z`), outcome: Q(2)})
  assert.equal(effectiveTier(s.membership, t('2026-12-15T01:00:00Z')).tier, 1)
  s = observe(s.membership, s.registry, {atMs: t('2026-12-16T01:00:00Z'), outcome: Q(2)})
  assert.equal(effectiveTier(s.membership, t('2026-12-16T01:00:00Z')).tier, 2)
})

test('M4. a below-threshold reading ends the tier at once, ends provisional, and restarts the count', () => {
  const p = seq('2026-12-10T01:00:00Z', [['2026-12-10T05:00:00Z', BELOW]])
  assert.deepEqual(effectiveTier(p.membership, t('2026-12-10T06:00:00Z')), {tier: 0, state: 'none'}, 'provisional ended by selling')
  let s = seq('2026-12-10T01:00:00Z', [['2026-12-11T01:00:00Z', Q(2)], ['2026-12-12T01:00:00Z', Q(2)], ['2026-12-13T01:00:00Z', BELOW]])
  assert.deepEqual(effectiveTier(s.membership, t('2026-12-13T01:00:00Z')), {tier: 0, state: 'none'})
  for (const d of ['14', '15']) s = observe(s.membership, s.registry, {atMs: t(`2026-12-${d}T01:00:00Z`), outcome: Q(2)})
  assert.equal(s.membership.status, 'collecting')
  s = observe(s.membership, s.registry, {atMs: t('2026-12-16T01:00:00Z'), outcome: Q(2)})
  assert.equal(s.membership.status, 'established')
})

test('M5. one provisional per address and per workspace within 90 days', () => {
  let r = enroll(emptyRegistry(), {workspaceRef: 'w1', addressKey: A, atMs: t('2026-10-01T00:00:00Z'), tier: 1}).registry
  const same = enroll(r, {workspaceRef: 'w1', addressKey: A, atMs: t('2026-10-02T00:00:00Z'), tier: 1})
  assert.equal(same.membership.provisionalUntil, null, 'relink: no second provisional')
  assert.equal(enroll(r, {workspaceRef: 'w1', addressKey: B, atMs: t('2026-10-05T00:00:00Z'), tier: 1}).membership.provisionalUntil, null, 'same workspace, new address')
  assert.equal(enroll(r, {workspaceRef: 'w2', addressKey: A, atMs: t('2026-11-05T00:00:00Z'), tier: 1}).membership.provisionalUntil, null, 'same address, new workspace, new month')
  assert.notEqual(enroll(r, {workspaceRef: 'w2', addressKey: B, atMs: t('2026-10-05T00:00:00Z'), tier: 1}).membership.provisionalUntil, null)
  const later = enroll(r, {workspaceRef: 'w1', addressKey: A, atMs: t('2026-10-01T00:00:00Z') + 90 * D, tier: 1})
  assert.notEqual(later.membership.provisionalUntil, null, 'eligible again after exactly 90 days')
  code(() => enroll(r, {workspaceRef: 'w1', addressKey: A, atMs: t('2026-10-03T00:00:00Z'), tier: 0}), 'not_qualifying')
})

test('M6. one workspace per address per UTC month; incumbents renew first; unlink keeps the claim until the month ends', () => {
  let s = enroll(emptyRegistry(), {workspaceRef: 'w1', addressKey: A, atMs: t('2026-12-05T00:00:00Z'), tier: 1})
  code(() => enroll(s.registry, {workspaceRef: 'w2', addressKey: A, atMs: t('2026-12-06T00:00:00Z'), tier: 1}), 'address_claimed')
  const gone = unlink(s.membership, t('2026-12-07T00:00:00Z'))
  code(() => enroll(s.registry, {workspaceRef: 'w2', addressKey: A, atMs: t('2026-12-31T23:59:59Z'), tier: 1}), 'address_claimed')
  assert.doesNotThrow(() => enroll(s.registry, {workspaceRef: 'w1', addressKey: A, atMs: t('2026-12-08T00:00:00Z'), tier: 1}), 'same workspace may relink')
  assert.equal(enroll(s.registry, {workspaceRef: 'w2', addressKey: A, atMs: t('2027-01-01T00:00:00Z'), tier: 1}).registry.claims['2027-01'][A], 'w2')
  code(() => observe(gone, s.registry, {atMs: t('2026-12-08T00:00:00Z'), outcome: Q()}), 'unlinked')
  // Incumbent renewal at the period start wins over a new enrollment.
  const renewed = renewClaims(s.registry, [s.membership], t('2027-01-01T00:00:00Z'))
  code(() => enroll(renewed, {workspaceRef: 'w2', addressKey: A, atMs: t('2027-01-01T00:00:05Z'), tier: 1}), 'address_claimed')
  // An incumbent that finds its claim taken in the new period loses the tier there.
  const taken = enroll(s.registry, {workspaceRef: 'w2', addressKey: A, atMs: t('2027-01-01T00:00:00Z'), tier: 1}).registry
  const lost = observe(s.membership, taken, {atMs: t('2027-01-01T06:00:00Z'), outcome: Q()})
  assert.deepEqual(effectiveTier(lost.membership, t('2027-01-01T06:00:00Z')), {tier: 0, state: 'none'})
})

test('M7. deleting a workspace keeps its claims blocking without naming it, until the month ends', () => {
  const s = enroll(emptyRegistry(), {workspaceRef: 'w1', addressKey: A, atMs: t('2026-12-05T00:00:00Z'), tier: 1})
  const r = forgetWorkspace(s.registry, 'w1')
  assert.equal(r.claims['2026-12'][A], null)
  assert.ok(!('w1' in r.provisionalByWorkspace))
  assert.ok(!JSON.stringify(r).includes('w1'))
  code(() => enroll(r, {workspaceRef: 'w3', addressKey: A, atMs: t('2026-12-20T00:00:00Z'), tier: 1}), 'address_claimed')
  const next = enroll(r, {workspaceRef: 'w3', addressKey: A, atMs: t('2027-01-01T00:00:00Z'), tier: 1})
  assert.equal(next.membership.provisionalUntil, null, 'the address still had its provisional within 90 days')
})

test('M8. purge: claims one day after the month ends, provisional history after the repeat window', () => {
  const s = enroll(emptyRegistry(), {workspaceRef: 'w1', addressKey: A, atMs: t('2026-12-05T00:00:00Z'), tier: 1})
  assert.ok(purgeRegistry(s.registry, t('2027-01-01T23:59:59Z')).claims['2026-12'])
  assert.ok(!purgeRegistry(s.registry, t('2027-01-02T00:00:00Z')).claims['2026-12'])
  assert.ok(purgeRegistry(s.registry, t('2026-12-05T00:00:00Z') + 90 * D - 1).provisionalByAddress[A])
  assert.ok(!purgeRegistry(s.registry, t('2026-12-05T00:00:00Z') + 90 * D).provisionalByAddress[A])
})

function established() {
  return seq('2026-12-10T01:00:00Z', [['2026-12-11T01:00:00Z', Q(2)], ['2026-12-12T01:00:00Z', Q(2)]])
}

test('M9. outage: grace runs 72 h from the start of the failure, then the tier pauses, and one qualifying reading restores it at once', () => {
  let s = established()
  const start = t('2026-12-13T08:00:00Z')
  for (const iso of ['2026-12-13T08:00:00Z', '2026-12-14T02:00:00Z', '2026-12-15T23:00:00Z'])
    s = observe(s.membership, s.registry, {atMs: t(iso), outcome: FAILED})
  assert.equal(s.membership.failingSince, start, 'later failures never move the start')
  assert.deepEqual(effectiveTier(s.membership, start + 72 * H - 1), {tier: 2, state: 'grace'})
  assert.deepEqual(effectiveTier(s.membership, start + 72 * H), {tier: 0, state: 'suspended_infrastructure'})
  s = observe(s.membership, s.registry, {atMs: t('2026-12-17T04:00:00Z'), outcome: Q(2)})
  assert.deepEqual(effectiveTier(s.membership, t('2026-12-17T04:00:00Z')), {tier: 2, state: 'established'}, 'no new three-day count')
})

test('M10. a provisional member gets no grace, and failed days never count toward establishment', () => {
  let s = enroll(emptyRegistry(), {workspaceRef: 'w1', addressKey: A, atMs: t('2026-12-10T10:00:00Z'), tier: 1})
  for (const iso of ['2026-12-11T10:00:00Z', '2026-12-12T10:00:00Z']) s = observe(s.membership, s.registry, {atMs: t(iso), outcome: FAILED})
  assert.equal(s.membership.status, 'collecting')
  assert.deepEqual(effectiveTier(s.membership, t('2026-12-13T10:00:00Z')), {tier: 0, state: 'none'})
  s = observe(s.membership, s.registry, {atMs: t('2026-12-13T12:00:00Z'), outcome: Q()})
  assert.equal(s.membership.streak.length, 2)
})

test('M11. a round uses one pinned block across batches; anything else counts as failed, never mixed', () => {
  const members = ['m1', 'm2', 'm3', 'm4']
  const r = combineRound({members, pinnedBlock: '1000', batches: [
    {block: '1000', outcomes: {m1: Q(1), m2: BELOW}},
    {block: '1001', outcomes: {m3: Q(1)}}          // answered at another block: discarded
  ]})                                              // m4 is in no batch
  assert.deepEqual(r.outcomes, {m1: Q(1), m2: BELOW, m3: FAILED, m4: FAILED})
  assert.deepEqual([r.partial, r.globalOutage, r.discardedBatches, r.failedMembers], [true, false, 1, ['m3', 'm4']])
  const errored = combineRound({members, pinnedBlock: '1000', batches: [{block: '1000', error: 'rpc_unavailable', outcomes: {m1: Q(1)}}]})
  assert.equal(errored.globalOutage, true, 'an errored batch is never read')
  assert.equal(combineRound({members, pinnedBlock: null, batches: []}).globalOutage, true, 'no pinned block, no reading')
  code(() => combineRound({members, pinnedBlock: '0x10', batches: []}), 'invalid_block')
})

test('M12. retry: one, same day, same pinned block; a new block only when the pinned one is unreadable, and flagged', () => {
  const members = ['m1', 'm2']
  const first = [{block: '1000', outcomes: {m1: Q(1)}}, {block: '1000', error: 'rpc_unavailable', outcomes: {}}]
  const same = combineRound({members, pinnedBlock: '1000', batches: first, retry: {block: '1000', outcomes: {m2: Q(2), m1: BELOW}}})
  assert.deepEqual(same.outcomes, {m1: Q(1), m2: Q(2)}, 'the retry only fills members that failed')
  assert.equal(same.repinned, false)
  const moved = combineRound({members, pinnedBlock: '1000', batches: first, retry: {block: '1200', outcomes: {m2: Q(2)}}})
  assert.deepEqual(moved.outcomes.m2, FAILED, 'a retry at another block without cause is discarded')
  const repin = combineRound({members, pinnedBlock: '1000', batches: first,
    retry: {block: '1200', repinned: true, repinReason: 'block_unavailable', outcomes: {m2: Q(2)}}})
  assert.deepEqual([repin.outcomes.m2, repin.repinned], [Q(2), true])
  // The retry is planned later the same UTC day, never sooner than the minimum delay, and at most once.
  const round = scheduleRound(t('2026-12-20T00:00:00Z'), () => 0.5)
  assert.deepEqual(round, {day: '2026-12-20', scheduledAtMs: t('2026-12-20T12:00:00Z')})
  const retryAt = planRetry(round, round.scheduledAtMs, () => 0)
  assert.equal(retryAt, round.scheduledAtMs + DEFAULT_POLICY.minRetryDelayMs)
  assert.ok(planRetry(round, round.scheduledAtMs, () => 0.999999) < t('2026-12-21T00:00:00Z'))
  assert.equal(planRetry(round, t('2026-12-20T23:50:00Z'), () => 0), null, 'too late for a retry today')
  assert.equal(planRetry(round, t('2026-12-21T01:00:00Z'), () => 0), null, 'never on another day')
  assert.equal(planRetry(round, round.scheduledAtMs, () => 0, {...DEFAULT_POLICY, sameDayRetry: false}), null)
  code(() => scheduleRound(0, () => 1), 'invalid_random')
})

test('M13. partial batch failure through applyRound: only failed members enter grace, dated at the round time', () => {
  let s = established()
  let other = enroll(s.registry, {workspaceRef: 'w2', addressKey: B, atMs: t('2026-12-10T02:00:00Z'), tier: 1})
  let reg = other.registry
  for (const iso of ['2026-12-11T02:00:00Z', '2026-12-12T02:00:00Z'])
    ({registry: reg, membership: other.membership} = observe(other.membership, reg, {atMs: t(iso), outcome: Q(1)}))
  const round = {day: '2026-12-13', scheduledAtMs: t('2026-12-13T09:00:00Z')}
  const result = combineRound({members: ['x', 'y'], pinnedBlock: '5', batches: [{block: '5', outcomes: {x: Q(2)}}, {block: '5', error: 'timeout', outcomes: {}}]})
  const applied = applyRound({x: s.membership, y: other.membership}, reg, round, result)
  assert.equal(applied.memberships.x.failingSince, null)
  assert.equal(applied.memberships.y.failingSince, round.scheduledAtMs)
  assert.equal(effectiveTier(applied.memberships.y, round.scheduledAtMs + 71 * H).state, 'grace')
})

test('M14. cross-period: provisional and outages run across the month boundary; the claim renews on the first reading', () => {
  let s = enroll(emptyRegistry(), {workspaceRef: 'w1', addressKey: A, atMs: t('2026-12-31T22:00:00Z'), tier: 1})
  assert.equal(effectiveTier(s.membership, t('2027-01-02T12:00:00Z')).state, 'provisional')
  s = observe(s.membership, s.registry, {atMs: t('2027-01-01T03:00:00Z'), outcome: Q()})
  assert.equal(s.registry.claims['2027-01'][A], 'w1', 'claim renewed in the new month')
  s = observe(s.membership, s.registry, {atMs: t('2027-01-02T03:00:00Z'), outcome: Q()})
  assert.equal(s.membership.status, 'established', 'days on both sides of the boundary count')
  s = observe(s.membership, s.registry, {atMs: t('2027-01-31T20:00:00Z'), outcome: FAILED})
  assert.equal(effectiveTier(s.membership, t('2027-02-03T19:59:59Z')).state, 'grace', 'grace crosses into February')
  assert.equal(effectiveTier(s.membership, t('2027-02-03T20:00:00Z')).state, 'suspended_infrastructure')
  assert.deepEqual([utcDay(t('2027-01-31T23:59:59Z')), utcPeriod(t('2027-02-01T00:00:00Z'))], ['2027-01-31', '2027-02'])
  code(() => observe(s.membership, s.registry, {atMs: t('2027-01-30T00:00:00Z'), outcome: Q()}), 'out_of_order')
})

test('M15. privacy: only keyed hashes enter the module; no address or balance is ever stored', () => {
  code(() => enroll(emptyRegistry(), {workspaceRef: 'w1', addressKey: '0x' + 'a'.repeat(40), atMs: 0, tier: 1}), 'invalid_address_key')
  code(() => enroll(emptyRegistry(), {workspaceRef: 'w1', addressKey: 'A'.repeat(64), atMs: 0, tier: 1}), 'invalid_address_key')
  code(() => enroll(emptyRegistry(), {workspaceRef: 'w 1', addressKey: A, atMs: 0, tier: 1}), 'invalid_workspace_ref')
  const s = established()
  const text = JSON.stringify(s)
  assert.doesNotMatch(text, /0x[0-9a-fA-F]{40}/)
  assert.deepEqual(Object.keys(s.membership).sort(), ['addressKey', 'extensionUsedMs', 'failingSince', 'lastAt', 'lastPauseEndMs', 'pause', 'provisionalClosed', 'provisionalFrom', 'provisionalUntil', 'status', 'streak', 'workspaceRef'])
  assert.deepEqual(Object.keys(s.membership.streak[0]).sort(), ['day', 'tier'])
})

test('M16. tiers from exact base units, 18 decimals, at the threshold edges', () => {
  const th = ['1000000000000000000000', '10000000000000000000000']
  assert.equal(tierFor('999999999999999999999', th), 0)
  assert.equal(tierFor('1000000000000000000000', th), 1)
  assert.equal(tierFor('10000000000000000000000', th), 2)
  for (const bad of [['10', '10'], ['0'], [], ['5', '1'], ['1.5']]) code(() => tierFor('1', bad), 'invalid_thresholds')
  for (const bad of ['-1', '01', '1e3', 1]) code(() => tierFor(bad, th), 'invalid_balance')
})

test('M17. every policy value is configurable, and invalid policies are refused', () => {
  const p = {...DEFAULT_POLICY, qualifyingDays: 2, provisionalMs: 0, graceMs: 24 * H}
  let s = enroll(emptyRegistry(), {workspaceRef: 'w1', addressKey: A, atMs: t('2026-12-10T01:00:00Z'), tier: 1}, p)
  assert.equal(s.membership.provisionalUntil, null, 'provisional can be switched off')
  s = observe(s.membership, s.registry, {atMs: t('2026-12-11T01:00:00Z'), outcome: Q()}, p)
  assert.equal(s.membership.status, 'established')
  s = observe(s.membership, s.registry, {atMs: t('2026-12-12T01:00:00Z'), outcome: FAILED}, p)
  assert.equal(effectiveTier(s.membership, t('2026-12-13T01:00:00Z'), p).state, 'suspended_infrastructure')
  for (const bad of [{qualifyingDays: 0}, {graceMs: -1}, {provisionalTier: 0}, {sameDayRetry: 'yes'}, {repeatWindowMs: 1.5}])
    code(() => checkPolicy({...DEFAULT_POLICY, ...bad}), 'invalid_policy')
  assert.ok(Object.isFrozen(DEFAULT_POLICY))
})

test('M18. inputs are never mutated', () => {
  const s = established()
  const before = JSON.stringify(s)
  observe(s.membership, s.registry, {atMs: t('2026-12-13T01:00:00Z'), outcome: FAILED})
  unlink(s.membership, t('2026-12-13T01:00:00Z'))
  forgetWorkspace(s.registry, 'w1'); renewClaims(s.registry, [s.membership], t('2027-01-01T00:00:00Z')); purgeRegistry(s.registry, t('2028-01-01T00:00:00Z'))
  assert.equal(JSON.stringify(s), before)
})

// Regression scenarios from the verification simulation, run on this state machine with a seeded generator.
function memberRun({days = 60, p = 0, retry = true, outage = null, seed = 7}) {
  const random = rng(seed)
  const policy = {...DEFAULT_POLICY, sameDayRetry: retry}
  const enrolledAt = t('2026-11-01T00:00:00Z') + Math.floor(random() * D)
  let s = enroll(emptyRegistry(), {workspaceRef: 'w1', addressKey: A, atMs: enrolledAt, tier: 1}, policy)
  let lostHours = 0, gapAfterProvisional = false
  for (let d = 1; d < days; d++) {
    const round = scheduleRound(t('2026-11-01T00:00:00Z') + d * D, random)
    const down = (ms) => (outage && ms >= outage[0] && ms < outage[1]) || random() < p
    let ok = !down(round.scheduledAtMs)
    if (!ok) { const r = planRetry(round, round.scheduledAtMs, random, policy); if (r !== null) ok = !down(r) }
    const result = combineRound({members: ['m'], pinnedBlock: '1', batches: [{block: '1', ...(ok ? {} : {error: 'rpc_unavailable'}), outcomes: ok ? {m: Q(1)} : {}}]})
    const before = effectiveTier(s.membership, round.scheduledAtMs, policy)
    if (s.membership.status === 'collecting' && d >= 3 && before.state === 'none') gapAfterProvisional = true
    const prevAt = round.scheduledAtMs
    s = observe(s.membership, s.registry, {atMs: round.scheduledAtMs, outcome: result.outcomes.m}, policy)
    for (let h = 0; h < 24; h++) if (s.membership.status === 'established' && effectiveTier(s.membership, prevAt + h * H, policy).tier === 0) lostHours++
  }
  return {established: s.membership.status === 'established', lostHours, gapAfterProvisional}
}

test('M19. regression: with no failures an honest member is never without a tier after enrollment', () => {
  for (let seed = 1; seed <= 50; seed++) {
    const r = memberRun({seed})
    assert.equal(r.established, true)
    assert.equal(r.gapAfterProvisional, false, `seed ${seed}`)
    assert.equal(r.lostHours, 0, `seed ${seed}`)
  }
})

test('M20. regression: outages up to 24 h never cost a tier; up to 72 h the loss is bounded by the wait for the next check; longer ones pause and recover', () => {
  // Grace runs 72 h from the first failed round. After the outage ends, the next successful reading is the
  // same-day retry or the next day's round, so outages between about 24 h and 72 h can cost some hours
  // (a measured property of the approved parameters, reported to the owner, not a defect).
  const worst = {}
  for (const hours of [24, 48, 71]) {
    worst[hours] = 0
    for (let seed = 1; seed <= 30; seed++) {
      const start = t('2026-11-20T00:00:00Z') + (seed * 3_600_000) % D
      const r = memberRun({seed, outage: [start, start + hours * H]})
      assert.ok(r.established, `${hours} h seed ${seed}`)
      worst[hours] = Math.max(worst[hours], r.lostHours)
    }
  }
  assert.equal(worst[24], 0)
  assert.ok(worst[48] <= 48 && worst[71] <= 48, JSON.stringify(worst))
  const start = t('2026-11-20T06:00:00Z')
  const long = memberRun({seed: 3, outage: [start, start + 120 * H]})
  assert.ok(long.lostHours > 0 && long.established, 'paused during a 5-day outage, restored afterwards')
})

test('M21. regression: 5% independent failures with the same-day retry cost almost nothing', () => {
  let lost = 0
  for (let seed = 1; seed <= 200; seed++) lost += memberRun({seed, p: 0.05}).lostHours
  assert.equal(lost, 0)
})

test('M22. regression: one balance across N workspaces with one shared check time keeps at most one established workspace', () => {
  const random = rng(11)
  const keys = [A, B, 'c'.repeat(64), 'd'.repeat(64), 'e'.repeat(64)]
  let reg = emptyRegistry()
  const ms = {}
  keys.forEach((k, i) => { const e = enroll(reg, {workspaceRef: 'w' + i, addressKey: k, atMs: t('2026-11-01T00:00:00Z') + i * 1000, tier: 1}); reg = e.registry; ms['m' + i] = e.membership })
  let maxEstablished = 0
  for (let d = 1; d < 90; d++) {
    const round = scheduleRound(t('2026-11-01T00:00:00Z') + d * D, random)
    const holding = 'm' + (d % 3 === 0 ? 0 : Math.floor(random() * keys.length))  // the balance sits at one address at the shared time
    const outcomes = Object.fromEntries(Object.keys(ms).map(id => [id, id === holding ? Q(1) : BELOW]))
    const applied = applyRound(ms, reg, round, combineRound({members: Object.keys(ms), pinnedBlock: '9', batches: [{block: '9', outcomes}]}))
    reg = applied.registry; Object.assign(ms, applied.memberships)
    maxEstablished = Math.max(maxEstablished, Object.values(ms).filter(m => effectiveTier(m, round.scheduledAtMs).state === 'established').length)
  }
  assert.ok(maxEstablished <= 1, `established at once: ${maxEstablished}`)
})

test('M23. the module imports nothing, and nothing in the request path or the public lab imports it', () => {
  const own = readFileSync(new URL('../src/membership.ts', import.meta.url), 'utf8')
  assert.doesNotMatch(own, /^\s*import\s/m)
  for (const file of ['../src/core.ts', '../src/app/app.ts', '../src/app/auth.ts', '../src/app/store.ts', '../src/worker.ts'])
    assert.doesNotMatch(readFileSync(new URL(file, import.meta.url), 'utf8'), /membership|entitlements|siwe/, file)
  for (const e of readdirSync(new URL('../src/lab/', import.meta.url)))
    assert.doesNotMatch(readFileSync(new URL(`../src/lab/${e}`, import.meta.url), 'utf8'), /membership/, `src/lab/${e}`)
})

// ---- Outage compensation for provisional windows, recovery rounds and failure classes -------------------
const ENROLLED = t('2026-12-10T10:00:00Z')
const fresh = (policy = DEFAULT_POLICY, atMs = ENROLLED) => enroll(emptyRegistry(), {workspaceRef: 'w1', addressKey: A, atMs, tier: 1}, policy)
const incident = (startedAtMs, id = 'inc1', kind = 'global_outage') => ({id, kind, startedAtMs, endedAtMs: null, recoveryRoundAtMs: null})
const outage = (m, since, until, id = 'inc1', policy = DEFAULT_POLICY) =>
  resumeProvisional(pauseProvisional(m, {incidentId: id, sinceMs: since}, policy), {incidentId: id, atMs: until}, policy)

test('M24. an outage pauses an active provisional window: the tier holds through it and the window grows by the overlap', () => {
  const {membership: m} = fresh()
  const paused = pauseProvisional(m, {incidentId: 'inc1', sinceMs: ENROLLED + 50 * H})
  assert.equal(effectiveTier(paused, ENROLLED + 75 * H).state, 'provisional', 'still provisional during the outage, past the normal end')
  const after = resumeProvisional(paused, {incidentId: 'inc1', atMs: ENROLLED + 80 * H})
  assert.equal(after.provisionalUntil, ENROLLED + 102 * H, '72 h plus the 30 h the outage overlapped')
  assert.equal(after.extensionUsedMs, 30 * H)
  assert.equal(after.streak.length, 1, 'the outage is not a qualifying observation')
  assert.equal(after.status, 'collecting')
  assert.equal(effectiveTier(after, ENROLLED + 102 * H).tier, 0)
})

test('M25. the extension budget is cumulative per enrollment and the total window is capped; both are configurable', () => {
  let {membership: m} = fresh()
  m = outage(m, ENROLLED + 10 * H, ENROLLED + 40 * H, 'a')          // 30 h
  m = outage(m, ENROLLED + 50 * H, ENROLLED + 80 * H, 'b')          // 30 h
  m = outage(m, ENROLLED + 90 * H, ENROLLED + 130 * H, 'c')         // 40 h asked, 12 h left
  assert.equal(m.extensionUsedMs, 72 * H, 'several outages never reset the budget')
  assert.equal(m.provisionalUntil, ENROLLED + 144 * H)
  assert.equal(extensionRemaining(m), 0)
  assert.equal(outage(m, ENROLLED + 140 * H, ENROLLED + 143 * H, 'd').provisionalUntil, ENROLLED + 144 * H)
  const p = {...DEFAULT_POLICY, outageExtensionMaxMs: 100 * H, provisionalMaxTotalMs: 120 * H}
  assert.equal(outage(fresh(p).membership, ENROLLED + 10 * H, ENROLLED + 90 * H, 'a', p).provisionalUntil, ENROLLED + 120 * H, 'the total cap binds first')
  const off = {...DEFAULT_POLICY, outageExtensionMaxMs: 0}
  assert.equal(outage(fresh(off).membership, ENROLLED + 10 * H, ENROLLED + 40 * H, 'a', off).provisionalUntil, ENROLLED + 72 * H, 'compensation can be switched off')
})

test('M26. no revival and no double counting: expired or rule-ended windows stay ended, replays are ignored', () => {
  const {membership: m, registry} = fresh()
  assert.equal(pauseProvisional(m, {incidentId: 'late', sinceMs: ENROLLED + 72 * H}).pause, null, 'an outage after the end revives nothing')
  const below = observe(m, registry, {atMs: ENROLLED + 20 * H, outcome: BELOW}).membership
  assert.equal(pauseProvisional(below, {incidentId: 'x', sinceMs: ENROLLED + 30 * H}).pause, null, 'a window ended by a low balance is never extended')
  assert.equal(pauseProvisional(unlink(m, ENROLLED + 5 * H), {incidentId: 'x', sinceMs: ENROLLED + 6 * H}).pause, null)
  const once = outage(m, ENROLLED + 10 * H, ENROLLED + 20 * H, 'a')
  assert.equal(outage(once, ENROLLED + 10 * H, ENROLLED + 20 * H, 'a').provisionalUntil, once.provisionalUntil, 'a replayed outage adds nothing')
  assert.equal(pauseProvisional(once, {incidentId: 'b', sinceMs: ENROLLED + 15 * H}).pause, null, 'no pause may start inside an earlier one')
  const paused = pauseProvisional(m, {incidentId: 'a', sinceMs: ENROLLED + 10 * H})
  assert.deepEqual(pauseProvisional(paused, {incidentId: 'b', sinceMs: ENROLLED + 11 * H}).pause, paused.pause, 'one pause at a time')
  assert.equal(resumeProvisional(paused, {incidentId: 'other', atMs: ENROLLED + 20 * H}).pause.incidentId, 'a', 'only its own incident ends it')
  // A second enrollment within 90 days has no provisional window, so nothing to extend.
  const again = enroll(forgetWorkspace(registry, 'w1'), {workspaceRef: 'w2', addressKey: B, atMs: ENROLLED + 100 * H, tier: 1})
  const second = enroll(again.registry, {workspaceRef: 'w2', addressKey: B, atMs: ENROLLED + 100 * H, tier: 1}).membership
  assert.equal(pauseProvisional(second, {incidentId: 'z', sinceMs: ENROLLED + 101 * H}).pause, null)
  assert.equal(extensionRemaining(second), 0)
})

test('M27. an outage starting just before the window ends still extends it by its overlap', () => {
  const {membership: m} = fresh()
  const paused = pauseProvisional(m, {incidentId: 'edge', sinceMs: ENROLLED + 72 * H - 60_000})
  for (const h of [72, 90, 119]) assert.equal(effectiveTier(paused, ENROLLED + h * H).state, 'provisional', `hour ${h}`)
  const after = resumeProvisional(paused, {incidentId: 'edge', atMs: ENROLLED + 120 * H})
  assert.equal(after.extensionUsedMs, 48 * H + 60_000)
  assert.equal(after.provisionalUntil, ENROLLED + 120 * H + 60_000)
})

test('M28. recovery round: one per incident, soon after recovery, never a duplicate observation; restores at once', () => {
  const inc = closeIncident(incident(ENROLLED), ENROLLED + 30 * H)
  const planned = planRecoveryRound(inc, () => 0.5)
  assert.equal(planned.round.scheduledAtMs, ENROLLED + 30 * H + 5 * 60_000 + Math.floor(0.5 * 55 * 60_000))
  assert.equal(planned.round.recoveryOf, 'inc1')
  code(() => planRecoveryRound(planned.incident, () => 0.5), 'recovery_already_planned')
  code(() => planRecoveryRound(incident(ENROLLED), () => 0.5), 'incident_open')
  assert.equal(planRecoveryRound(inc, () => 0.5, {...DEFAULT_POLICY, recoveryRound: false}), null)
  // An established member suspended by an outage comes back at the recovery reading, without a new count.
  let s = established()
  s = observe(s.membership, s.registry, {atMs: t('2026-12-13T01:00:00Z'), outcome: FAILED})
  assert.equal(effectiveTier(s.membership, t('2026-12-16T02:00:00Z')).state, 'suspended_infrastructure')
  const rec = observe(s.membership, s.registry, {atMs: t('2026-12-16T02:00:00Z'), outcome: Q(1)})
  assert.equal(effectiveTier(rec.membership, t('2026-12-16T02:00:00Z')).state, 'established')
  // The regular round later the same UTC day adds no second observation.
  const same = observe(rec.membership, rec.registry, {atMs: t('2026-12-16T20:00:00Z'), outcome: Q(2)})
  assert.equal(same.membership.streak.filter(x => x.day === '2026-12-16').length, 1)
  // A confirmed low balance at recovery follows the ordinary rules.
  const low = observe(s.membership, s.registry, {atMs: t('2026-12-16T02:00:00Z'), outcome: BELOW})
  assert.deepEqual([low.membership.status, effectiveTier(low.membership, t('2026-12-16T02:00:00Z')).tier], ['collecting', 0])
})

test('M29. failures are classified: outage, service fault, individual, low balance and invalid credentials differ', () => {
  const members = ['m1', 'm2']
  const ok = {block: '7', outcomes: {m1: Q(1), m2: Q(1)}}
  assert.equal(combineRound({members, pinnedBlock: '7', batches: [ok]}).failureClass, 'none')
  assert.equal(combineRound({members, pinnedBlock: '7', batches: [{block: '7', outcomes: {m1: Q(1)}}]}).failureClass, 'individual')
  assert.equal(combineRound({members, pinnedBlock: '7', batches: [{block: null, error: 'rpc_unavailable', outcomes: {}}]}).failureClass, 'global_outage')
  const svc = combineRound({members, pinnedBlock: '7', batches: [{block: null, error: 'rpc_unauthorized', outcomes: {}}, {block: null, error: 'chain_mismatch', outcomes: {}}]})
  assert.deepEqual([svc.failureClass, svc.errorClasses], ['service_fault', ['configuration', 'service_credentials']])
  assert.equal(combineRound({members, pinnedBlock: '7', batches: [{block: null, error: 'rpc_unauthorized', outcomes: {}}, {block: '8', outcomes: ok.outcomes}]}).failureClass,
    'global_outage', 'a wrong block is infrastructure, so the mix is an outage')
  assert.deepEqual(['timeout', 'api_key_invalid', 'contract_missing', 'something_new'].map(errorClass),
    ['infrastructure', 'service_credentials', 'configuration', 'infrastructure'])
  const round = {day: '2026-12-10', scheduledAtMs: ENROLLED}
  assert.equal(incidentFromRound('i1', round, combineRound({members, pinnedBlock: '7', batches: [ok]})), null)
  const fault = incidentFromRound('i2', round, svc)
  assert.equal(fault.kind, 'service_fault')
  assert.equal(incidentEligible(fault), true)
  assert.equal(incidentEligible(fault, {...DEFAULT_POLICY, serviceFaultsExtend: false}), false)
  const {membership: m} = fresh()
  const ms = applyIncident({x: m}, {type: 'start', incident: fault, atMs: ENROLLED + 5 * H}, {...DEFAULT_POLICY, serviceFaultsExtend: false})
  assert.equal(ms.x.pause, null, 'a service fault pauses nothing when the policy says so')
  // Invalid credentials for one membership: no grace, and the provisional window closes.
  const s = established()
  const inv = observe(s.membership, s.registry, {atMs: t('2026-12-13T01:00:00Z'), outcome: {kind: 'invalid', basis: 'membership_credentials'}})
  assert.deepEqual([inv.membership.status, inv.membership.failingSince], ['collecting', null])
  const pv = fresh()
  assert.equal(observe(pv.membership, pv.registry, {atMs: ENROLLED + H, outcome: {kind: 'invalid', basis: 'membership_credentials'}}).membership.provisionalClosed, true)
  code(() => observe(pv.membership, pv.registry, {atMs: ENROLLED + H, outcome: {kind: 'maybe'}}), 'invalid_outcome')
})

test('M30. recovery then a new failure: the same incident reopens, with no second recovery round and the same budget', () => {
  let inc = closeIncident(incident(ENROLLED + 10 * H), ENROLLED + 30 * H)
  let ms = applyIncident({x: fresh().membership}, {type: 'start', incident: inc, atMs: inc.startedAtMs})
  ms = applyIncident(ms, {type: 'end', incident: inc, atMs: inc.endedAtMs})
  const planned = planRecoveryRound(inc, () => 0)
  inc = reopenIncident(planned.incident, planned.round.scheduledAtMs)
  ms = applyIncident(ms, {type: 'start', incident: inc, atMs: planned.round.scheduledAtMs})
  inc = closeIncident(inc, ENROLLED + 100 * H)
  ms = applyIncident(ms, {type: 'end', incident: inc, atMs: ENROLLED + 100 * H})
  // 20 h, then about 70 h more: the second stretch is cut at the 72 h budget for the enrollment.
  assert.equal(ms.x.extensionUsedMs, 72 * H)
  assert.equal(ms.x.provisionalUntil, ENROLLED + 144 * H)
  code(() => planRecoveryRound(inc, () => 0), 'recovery_already_planned')
  code(() => reopenIncident(closeIncident(incident(ENROLLED), ENROLLED + H), ENROLLED + 2 * H), 'incident_not_recovering')
  code(() => closeIncident(incident(ENROLLED), ENROLLED - 1), 'out_of_order')
})

test('M31. outages across UTC days and months: the window grows across the boundary and the claim rules stay', () => {
  const start = t('2026-12-30T18:00:00Z')
  let s = fresh(DEFAULT_POLICY, start)
  const m = outage(s.membership, t('2026-12-31T20:00:00Z'), t('2027-01-02T02:00:00Z'))
  assert.equal(m.provisionalUntil, start + 72 * H + 30 * H)
  assert.equal(effectiveTier(m, t('2027-01-03T20:00:00Z')).state, 'provisional')
  // January: the incumbent renews first; another workspace cannot take the address, outage or not.
  const reg = renewClaims(s.registry, [m], t('2027-01-01T00:00:00Z'))
  code(() => enroll(reg, {workspaceRef: 'w2', addressKey: A, atMs: t('2027-01-02T03:00:00Z'), tier: 1}), 'address_claimed')
  // Qualifying readings on 2 and 3 January establish it (three separate UTC days with enrollment day).
  let r = observe(m, reg, {atMs: t('2027-01-02T03:00:00Z'), outcome: Q(1)})
  r = observe(r.membership, r.registry, {atMs: t('2027-01-03T03:00:00Z'), outcome: Q(1)})
  assert.equal(r.membership.status, 'established')
})

test('M32. a balance sold during an outage keeps the tier only until the recovery reading', () => {
  const {membership, registry} = fresh()
  let inc = incident(ENROLLED + 40 * H)
  let ms = applyIncident({x: membership}, {type: 'start', incident: inc, atMs: inc.startedAtMs})
  inc = closeIncident(inc, ENROLLED + 90 * H)
  ms = applyIncident(ms, {type: 'end', incident: inc, atMs: inc.endedAtMs})
  const rec = planRecoveryRound(inc, () => 0.2)
  const after = observe(ms.x, registry, {atMs: rec.round.scheduledAtMs, outcome: BELOW}).membership
  assert.equal(effectiveTier(after, rec.round.scheduledAtMs).tier, 0)
  assert.equal(after.provisionalUntil, rec.round.scheduledAtMs, 'the extension ends at the low reading')
  assert.equal(after.provisionalClosed, true)
})

test('M33. the new policy values are checked', () => {
  for (const bad of [{outageExtensionMaxMs: -1}, {provisionalMaxTotalMs: 71 * H}, {recoveryRound: 'yes'},
    {recoveryMinDelayMs: 2 * H, recoveryMaxDelayMs: H}, {serviceFaultsExtend: 1}])
    code(() => checkPolicy({...DEFAULT_POLICY, ...bad}), 'invalid_policy')
})

// ---- Clarifications: one budget across incident kinds, rejected attempts, service faults, failed recovery ----
test('M34. one extension budget across outages and service faults; a reclassified incident never resets it', () => {
  let ms = {x: fresh().membership}
  const fault = {...incident(ENROLLED + 10 * H, 'f1', 'service_fault')}
  ms = applyIncident(ms, {type: 'start', incident: fault, atMs: fault.startedAtMs})
  ms = applyIncident(ms, {type: 'end', incident: closeIncident(fault, ENROLLED + 50 * H), atMs: ENROLLED + 50 * H})
  assert.equal(ms.x.extensionUsedMs, 40 * H)
  // The same disruption turns out to be infrastructure: closed and reopened as an outage at once.
  const out = incident(ENROLLED + 50 * H, 'o1')
  ms = applyIncident(ms, {type: 'start', incident: out, atMs: out.startedAtMs})
  ms = applyIncident(ms, {type: 'end', incident: closeIncident(out, ENROLLED + 100 * H), atMs: ENROLLED + 100 * H})
  assert.equal(ms.x.extensionUsedMs, 72 * H, '40 h + 32 h: the second kind draws on the same budget')
  assert.equal(ms.x.provisionalUntil, ENROLLED + 144 * H)
  // The budget never goes down, whatever the sequence of events.
  let m = fresh().membership, last = 0
  const random = rng(5)
  for (let k = 0, tm = ENROLLED + H; k < 40; k++) {
    const id = 'k' + k, kind = random() < 0.5 ? 'service_fault' : 'global_outage', len = Math.floor(random() * 20 * H)
    m = applyIncident({x: m}, {type: 'start', incident: incident(tm, id, kind), atMs: tm}).x
    m = applyIncident({x: m}, {type: 'end', incident: {...incident(tm, id, kind), endedAtMs: tm + len}, atMs: tm + len}).x
    assert.ok(m.extensionUsedMs >= last && m.extensionUsedMs <= 72 * H); last = m.extensionUsedMs
    tm += len + Math.floor(random() * 5 * H)
  }
})

test('M35. a rejected enrollment, replacement or reverification attempt never touches a valid membership', () => {
  const s = established()
  for (const kind of ['enrollment', 'replacement', 'reverification']) {
    const after = attemptRejected(s.membership, {kind, atMs: t('2026-12-13T01:00:00Z'), reason: 'signature_invalid'})
    assert.deepEqual(after, s.membership, kind)
    assert.equal(effectiveTier(after, t('2026-12-13T02:00:00Z')).state, 'established')
  }
  code(() => attemptRejected(s.membership, {kind: 'other', atMs: 1, reason: 'x'}), 'invalid_attempt')
  // A failed enrollment changes nothing either: no claim taken, no provisional window used up.
  const before = JSON.stringify(s.registry)
  code(() => enroll(s.registry, {workspaceRef: 'w2', addressKey: B, atMs: t('2026-12-13T01:00:00Z'), tier: 0}), 'not_qualifying')
  code(() => enroll(s.registry, {workspaceRef: 'w2', addressKey: A, atMs: t('2026-12-13T01:00:00Z'), tier: 1}), 'address_claimed')
  assert.equal(JSON.stringify(s.registry), before)
  assert.notEqual(enroll(s.registry, {workspaceRef: 'w2', addressKey: B, atMs: t('2026-12-13T02:00:00Z'), tier: 1}).membership.provisionalUntil, null)
  // Only an explicit check of this membership's own credentials ends it; a bare 'invalid' is refused.
  code(() => observe(s.membership, s.registry, {atMs: t('2026-12-13T01:00:00Z'), outcome: {kind: 'invalid'}}), 'invalid_outcome')
  code(() => observe(s.membership, s.registry, {atMs: t('2026-12-13T01:00:00Z'), outcome: {kind: 'invalid', basis: 'reverification'}}), 'invalid_outcome')
})

test('M36. our own provider credentials and configuration are service faults: members fail softly, never as invalid', () => {
  const s = established(), members = ['x']
  for (const error of ['rpc_unauthorized', 'api_key_missing', 'rpc_payment_required', 'rpc_quota_exhausted', 'rpc_endpoint_invalid', 'chain_mismatch']) {
    const r = combineRound({members, pinnedBlock: '7', batches: [{block: null, error, outcomes: {}}]})
    assert.deepEqual([r.failureClass, r.outcomes.x.kind], ['service_fault', 'failed'], error)
    const after = observe(s.membership, s.registry, {atMs: t('2026-12-13T01:00:00Z'), outcome: r.outcomes.x}).membership
    assert.deepEqual([after.status, effectiveTier(after, t('2026-12-14T01:00:00Z')).state], ['established', 'grace'], error)
  }
  const partial = combineRound({members: ['x', 'y'], pinnedBlock: '7', batches: [{block: null, error: 'rpc_unauthorized', outcomes: {}}, {block: '7', outcomes: {y: Q(1)}}]})
  assert.deepEqual([partial.failureClass, partial.outcomes.x.kind, partial.errorClasses], ['individual', 'failed', ['service_credentials']])
})

test('M37. after its recovery round is used up, an ordinary round still restores members, with no budget reset', () => {
  // x: established; z: established; y: provisional. The outage starts at a failed round.
  let st = established(), reg = st.registry
  const y0 = enroll(reg, {workspaceRef: 'w2', addressKey: B, atMs: t('2026-12-12T09:00:00Z'), tier: 1}); reg = y0.registry
  const zKey = 'c'.repeat(64)
  let z = enroll(reg, {workspaceRef: 'w3', addressKey: zKey, atMs: t('2026-12-10T05:00:00Z'), tier: 1}); reg = z.registry
  for (const iso of ['2026-12-11T05:00:00Z', '2026-12-12T05:00:00Z']) { z = observe(z.membership, reg, {atMs: t(iso), outcome: Q(1)}); reg = z.registry }
  let ms = {x: st.membership, y: y0.membership, z: z.membership}
  const r0 = {day: '2026-12-13', scheduledAtMs: t('2026-12-13T08:00:00Z')}
  const down = combineRound({members: ['x', 'y', 'z'], pinnedBlock: '9', batches: [{block: null, error: 'timeout', outcomes: {}}]})
  let inc = incidentFromRound('o1', r0, down)
  ms = applyIncident(ms, {type: 'start', incident: inc, atMs: r0.scheduledAtMs});
  ({registry: reg, memberships: ms} = applyRound(ms, reg, r0, down))
  inc = closeIncident(inc, t('2026-12-14T06:00:00Z'))
  ms = applyIncident(ms, {type: 'end', incident: inc, atMs: inc.endedAtMs})
  const plan = planRecoveryRound(inc, () => 0)
  inc = plan.incident
  // The recovery round fails: the incident reopens and the extension continues from there.
  ;({registry: reg, memberships: ms} = applyRound(ms, reg, plan.round, down))
  inc = reopenIncident(inc, plan.round.scheduledAtMs)
  ms = applyIncident(ms, {type: 'start', incident: inc, atMs: plan.round.scheduledAtMs})
  const usedBefore = ms.y.extensionUsedMs
  // The next ordinary round answers for x and y but not z: it closes the incident and restores x at once.
  const r1 = {day: '2026-12-15', scheduledAtMs: t('2026-12-15T10:00:00Z')}
  const up = combineRound({members: ['x', 'y', 'z'], pinnedBlock: '10', batches: [{block: '10', outcomes: {x: Q(1), y: Q(1)}}, {block: null, error: 'timeout', outcomes: {}}]})
  assert.equal(up.failureClass, 'individual')
  inc = closeIncident(inc, r1.scheduledAtMs)
  ms = applyIncident(ms, {type: 'end', incident: inc, atMs: r1.scheduledAtMs});
  ({registry: reg, memberships: ms} = applyRound(ms, reg, r1, up))
  assert.equal(effectiveTier(ms.x, r1.scheduledAtMs).state, 'established', 'restored by an ordinary round')
  assert.equal(ms.x.failingSince, null)
  assert.equal(ms.z.failingSince, r0.scheduledAtMs, 'grace for a member still failing still counts from the first failed check')
  assert.equal(effectiveTier(ms.z, r0.scheduledAtMs + 72 * H).state, 'suspended_infrastructure')
  assert.ok(ms.y.extensionUsedMs > usedBefore && ms.y.extensionUsedMs <= 72 * H, 'the budget only grew')
  assert.equal(ms.y.streak.length, 2, 'the failed recovery round added no observation')
  code(() => planRecoveryRound(inc, () => 0), 'recovery_already_planned')
})

