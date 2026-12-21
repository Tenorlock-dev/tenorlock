// The pure entitlement resolver. No dependencies, no I/O.
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { resolveEntitlements, PLACEHOLDER_BASE, CAPACITY_DIMENSIONS, FEATURES, SAFETY_LIMIT_NAMES } from '../src/entitlements.ts'

const NOW = Date.parse('2026-12-20T12:00:00Z')
const base = {kind: 'base', id: 'base', validFrom: null, validUntil: null, capacity: {active_wallets: 3, active_agents: 2}, features: []}
const grant = (extra = {}) => ({kind: 'grant', id: 'g1', validFrom: '2026-12-01T00:00:00Z', validUntil: '2027-01-01T00:00:00Z',
  capacity: {active_agents: 10}, features: ['scenario_compare'], ...extra})
const member = (extra = {}) => ({kind: 'membership', id: 'm1', validFrom: '2026-12-20T00:00:00Z', validUntil: '2026-12-23T00:00:00Z',
  capacity: {active_wallets: 8, active_agents: 4}, features: ['scenario_export'], ...extra})

test('EN1. the highest value per dimension wins, never the sum; features are the union', () => {
  const r = resolveEntitlements([base, grant(), member()], NOW)
  assert.deepEqual(r.capacity, {active_wallets: 8, active_agents: 10})
  assert.deepEqual(r.features, ['scenario_compare', 'scenario_export'])
  assert.deepEqual(r.applied, ['base', 'g1', 'm1'])
  assert.deepEqual(r.ignored, [])
})

test('EN2. the product works with no membership: with no source at all, the placeholder base applies and no dimension is zero', () => {
  const r = resolveEntitlements([], NOW)
  assert.deepEqual(r.capacity, PLACEHOLDER_BASE.capacity)
  assert.ok(CAPACITY_DIMENSIONS.every(d => r.capacity[d] > 0))
  assert.deepEqual(r.features, [])
})

test('EN3. validity windows: from is inclusive, until is exclusive, and an expired source counts as absent', () => {
  const g = grant({validFrom: '2026-12-20T12:00:00Z', validUntil: '2026-12-20T12:00:01Z'})
  assert.equal(resolveEntitlements([base, g], NOW).capacity.active_agents, 10)
  assert.deepEqual(resolveEntitlements([base, g], NOW + 1000).ignored, [{id: 'g1', reason: 'expired'}])
  assert.equal(resolveEntitlements([base, g], NOW + 1000).capacity.active_agents, 2)
  assert.deepEqual(resolveEntitlements([base, g], NOW - 1).ignored, [{id: 'g1', reason: 'not_yet_valid'}])
})

test('EN4. a grant or membership without an expiry is ignored, never treated as permanent', () => {
  for (const s of [grant({validUntil: null}), member({validFrom: null})]) {
    const r = resolveEntitlements([base, s], NOW)
    assert.equal(r.ignored[0].reason, 'missing_expiry')
    assert.deepEqual(r.capacity, base.capacity)
  }
})

test('EN5. malformed sources are reported and ignored: unknown dimension, value, feature, kind, time, second base', () => {
  const cases = [
    [grant({capacity: {open_obligations: 1}}), 'unknown_dimension'],
    [grant({capacity: {active_agents: -1}}), 'invalid_value'],
    [grant({capacity: {active_agents: 1.5}}), 'invalid_value'],
    [grant({capacity: {active_agents: '7'}}), 'invalid_value'],
    [grant({features: ['scenario_basic']}), 'unknown_feature'],
    [grant({kind: 'promo'}), 'unknown_kind'],
    [grant({validUntil: '2027-02-30T00:00:00Z'}), 'invalid_time'],
    [grant({validUntil: '2026-11-01T00:00:00Z'}), 'invalid_time'],
    [{...base, id: 'base2', capacity: {active_wallets: 99}}, 'extra_base']
  ]
  for (const [source, reason] of cases) {
    const r = resolveEntitlements([base, source], NOW)
    assert.deepEqual(r.ignored, [{id: source.id, reason}], reason)
    assert.deepEqual(r.capacity, base.capacity, reason)
  }
})

test('EN6. no capacity dimension can gate recording, correcting or settling records', () => {
  const forbidden = /obligation|import|reserve|review|export|settle|cancel|reopen|amend|archive|delete/
  for (const d of CAPACITY_DIMENSIONS) assert.doesNotMatch(d, forbidden)
  for (const d of ['open_obligations', 'imports_per_month', 'reserves', 'exports'])
    assert.equal(resolveEntitlements([base, grant({capacity: {[d]: 1}})], NOW).ignored[0].reason, 'unknown_dimension')
})

test('EN7. safety limits are outside the catalogue and cannot be raised by any source', () => {
  for (const name of SAFETY_LIMIT_NAMES) {
    assert.ok(!CAPACITY_DIMENSIONS.includes(name) && !FEATURES.includes(name), name)
    const r = resolveEntitlements([base, grant({capacity: {[name]: 999}})], NOW)
    assert.equal(r.ignored[0].reason, 'unknown_dimension')
    assert.ok(!(name in r.capacity))
  }
  assert.ok(Object.isFrozen(SAFETY_LIMIT_NAMES) && Object.isFrozen(PLACEHOLDER_BASE) && Object.isFrozen(PLACEHOLDER_BASE.capacity))
})

test('EN8. deterministic and side-effect free: inputs are not changed and order does not matter', () => {
  const sources = [base, grant(), member()]
  const before = JSON.stringify(sources)
  const a = resolveEntitlements(sources, NOW)
  const b = resolveEntitlements([...sources].reverse(), NOW)
  assert.equal(JSON.stringify(sources), before)
  assert.deepEqual(a.capacity, b.capacity)
  assert.deepEqual(a.features, b.features)
  assert.throws(() => resolveEntitlements([base], Number.NaN))
})

test('EN9. no permissions and no effect on figures: the module imports nothing; core, auth, scope, agent and MCP never import entitlement, membership or siwe code, and the public lab never imports entitlement or membership code', () => {
  const own = readFileSync(new URL('../src/entitlements.ts', import.meta.url), 'utf8')
  assert.doesNotMatch(own, /^\s*import\s/m)
  for (const file of ['../src/core.ts', '../src/app/auth.ts', '../src/app/scope.ts', '../src/app/agent.ts', '../src/app/mcp.ts'])
    assert.doesNotMatch(readFileSync(new URL(file, import.meta.url), 'utf8'), /entitlements|membership|siwe/, file)
  for (const e of readdirSync(new URL('../src/lab/', import.meta.url)))
    assert.doesNotMatch(readFileSync(new URL(`../src/lab/${e}`, import.meta.url), 'utf8'), /entitlements|membership/, `src/lab/${e}`)
})
