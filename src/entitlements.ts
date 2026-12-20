// Entitlement resolver. Pure: no I/O, no clock, no Cloudflare APIs, no imports.
//
// An entitlement says how much capacity a workspace may add and which presentation features it may use.
// It never grants a permission, never changes a financial figure and never relaxes a safety limit:
// - the catalogue below has no dimension for obligations, reserves, imports, reviews or exports, so
//   recording and correcting records can never be gated;
// - safety limits live in their own frozen list that the resolver never reads or returns;
// - nothing here knows about sessions, tokens, scopes or agents, and src/core.ts never imports it.
// Enforcement (refusing a create over the limit) is a later module and is not wired anywhere yet.

export const CAPACITY_DIMENSIONS = ['active_wallets', 'active_agents'] as const
export type CapacityDimension = typeof CAPACITY_DIMENSIONS[number]

// Presentation features only. The basic scenario simulator is not listed: every workspace has it.
export const FEATURES = ['schedule_extended', 'scenario_compare', 'scenario_timeline', 'scenario_export', 'saved_views'] as const
export type Feature = typeof FEATURES[number]

// Named for documentation and tests only. The resolver cannot read, return or change any of these.
export const SAFETY_LIMIT_NAMES: readonly string[] = Object.freeze([
  'import_rows', 'import_bytes', 'label_length', 'json_body_bytes', 'mcp_body_bytes', 'requests_per_minute',
  'agent_token_days', 'invited_operators', 'refresh_min_age', 'freshness_bands', 'clock_skew', 'rpc_budget',
  'refresh_ceiling_per_workspace'
])

export const SOURCE_KINDS = ['base', 'grant', 'membership', 'subscription'] as const
export type SourceKind = typeof SOURCE_KINDS[number]

export type EntitlementSource = {
  kind: SourceKind,
  id: string,
  validFrom: string | null,   // YYYY-MM-DDTHH:MM:SSZ, or null for "from the start" (base only)
  validUntil: string | null,  // exclusive; null means no end (base only). A grant must always expire.
  capacity: Partial<Record<string, number>>,
  features: readonly string[]
}

export type IgnoredSource = { id: string, reason: 'expired' | 'not_yet_valid' | 'invalid_time' | 'missing_expiry' |
  'unknown_kind' | 'unknown_dimension' | 'invalid_value' | 'unknown_feature' | 'extra_base' }

export type Resolution = {
  capacity: Record<CapacityDimension, number>,
  features: Feature[],
  applied: string[],
  ignored: IgnoredSource[]
}

// Placeholder values, to be set after measurement. Nothing enforces them yet.
export const PLACEHOLDER_BASE: EntitlementSource = Object.freeze({
  kind: 'base', id: 'base', validFrom: null, validUntil: null,
  capacity: Object.freeze({active_wallets: 5, active_agents: 5}), features: Object.freeze([])
}) as EntitlementSource

const UTC = /^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}Z$/
function instant(value: string): number | null {
  if (!UTC.test(value)) return null
  const ms = Date.parse(value)
  return Number.isFinite(ms) && new Date(ms).toISOString() === value.slice(0, 19) + '.000Z' ? ms : null
}
const MAX_CAPACITY = 1_000_000

function check(source: EntitlementSource, nowMs: number): IgnoredSource['reason'] | null {
  if (!(SOURCE_KINDS as readonly string[]).includes(source.kind)) return 'unknown_kind'
  const from = source.validFrom === null ? null : instant(source.validFrom)
  const until = source.validUntil === null ? null : instant(source.validUntil)
  if ((source.validFrom !== null && from === null) || (source.validUntil !== null && until === null)) return 'invalid_time'
  if (source.kind !== 'base' && (source.validUntil === null || source.validFrom === null)) return 'missing_expiry'
  if (from !== null && until !== null && until <= from) return 'invalid_time'
  for (const [key, value] of Object.entries(source.capacity)) {
    if (!(CAPACITY_DIMENSIONS as readonly string[]).includes(key)) return 'unknown_dimension'
    if (!Number.isSafeInteger(value) || (value as number) < 0 || (value as number) > MAX_CAPACITY) return 'invalid_value'
  }
  if (!Array.isArray(source.features) || source.features.some(f => !(FEATURES as readonly string[]).includes(f))) return 'unknown_feature'
  if (from !== null && nowMs < from) return 'not_yet_valid'
  if (until !== null && nowMs >= until) return 'expired'
  return null
}

// The effective entitlement at nowMs: for each capacity dimension the highest value among valid sources,
// never a sum; features are the union. A source that is invalid, expired or not yet valid counts as
// absent and is reported, never treated as implied. Exactly one base source is required; without it every
// dimension resolves to the placeholder base, so a missing base can never mean zero capacity.
export function resolveEntitlements(sources: readonly EntitlementSource[], nowMs: number): Resolution {
  if (!Number.isSafeInteger(nowMs)) throw new Error('Invalid clock')
  const applied: string[] = []
  const ignored: IgnoredSource[] = []
  const valid: EntitlementSource[] = []
  let sawBase = false
  for (const source of sources) {
    const reason = check(source, nowMs)
    if (reason) { ignored.push({id: String(source.id), reason}); continue }
    if (source.kind === 'base') {
      if (sawBase) { ignored.push({id: source.id, reason: 'extra_base'}); continue }
      sawBase = true
    }
    valid.push(source)
    applied.push(source.id)
  }
  if (!sawBase) { valid.unshift(PLACEHOLDER_BASE); applied.unshift(PLACEHOLDER_BASE.id) }
  const capacity = Object.fromEntries(CAPACITY_DIMENSIONS.map(d =>
    [d, Math.max(...valid.map(s => s.capacity[d] ?? 0))])) as Record<CapacityDimension, number>
  const features = FEATURES.filter(f => valid.some(s => s.features.includes(f)))
  return {capacity, features, applied, ignored}
}
