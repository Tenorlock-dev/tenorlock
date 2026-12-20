// Browser feature switches: a soft gate for presentation features in this dashboard.
//
// This is NOT an access control and NOT a confidentiality boundary. The code for every feature ships to
// every browser, and anyone can change what this function returns. It only decides what the dashboard
// shows. It may hide only presentation features that compute on data the operator already has.
// The basic scenario simulator is always available. Membership is not wired: in this build no source
// besides the placeholder base exists, so every advanced feature stays hidden.
import { resolveEntitlements, type EntitlementSource, type Feature } from '../../../src/entitlements.ts'

export const ADVANCED_SCENARIO_FEATURES: readonly Feature[] = Object.freeze(['scenario_compare', 'scenario_timeline', 'scenario_export'])
export const SOFT_GATE_NOTICE = 'Display preference only. This hides presentation features in this browser; it controls no access.'

export function browserFeatures(sources: readonly EntitlementSource[] = [], nowMs: number = Date.now()): ReadonlySet<Feature> {
  return new Set(resolveEntitlements(sources, nowMs).features)
}
