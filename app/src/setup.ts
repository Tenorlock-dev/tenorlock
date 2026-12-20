// Setup state for the first-run checklist. Reads only: the coverage report and the reserve list, the same
// GET routes the Coverage and Reserves views use. Reads go through `shared`, so the same route asked for twice at once
// (by the checklist, the attention summary or a page) is one request. A failed read leaves its part unknown, and it never touches the
// shared status or error line, so the checklist cannot hide or replace the message of the operator's last action.
import { reactive, watch } from 'vue'
import { api, state, activeWallets } from './store.ts'
import { setupSteps } from './lib/onboarding.ts'
import { coalesce } from './lib/reads.ts'

type Row = Record<string, any>
export const shared = coalesce(path => api.get(path))
// A rejected session ends every shared read: after signing in again, nothing joins a read made before.
watch(() => state.signedOut, out => { if (out) shared.clear() })
// Nothing is kept in browser storage (a dashboard rule): the last step resets when the page reloads.
export const setup = reactive({coverage: null as Row | null, reserves: null as Row[] | null, assessed: false, loaded: false})
// An ended session (signed out, workspace deleted, account changed) keeps none of the workspace's setup state.
export function clearSetup() { Object.assign(setup, {coverage: null, reserves: null, assessed: false, loaded: false}) }
watch(() => state.ended, ended => { if (ended) clearSetup() })

// Counts change attempts sent from a dialog, whatever their outcome (done, refused, or may or may not have been
// applied), so views that show a summary know their copy may be out of date. Writes through run() end in a status
// or an error line, which those views watch instead.
export const writes = reactive({attempts: 0})
export const noteWrite = () => { writes.attempts++ }

export async function refreshSetup() {
  const [coverage, reserves] = await Promise.all([
    shared<Row>('/api/v1/coverage').catch(() => null),
    shared<{reserves: Row[]}>('/api/v1/reserves').then(r => r.reserves).catch(() => null)])
  if (!state.ended) Object.assign(setup, {coverage, reserves, loaded: true})
}

// Called by the Explain view when a result other than "unavailable" is shown.
export function markAssessed() { setup.assessed = true }

export function setupModel() {
  const active = new Set(activeWallets().map(w => w.id as string))
  const c = setup.coverage
  return setupSteps({
    activeWallets: active.size,
    balanceStatuses: c ? (c.freshness as Row[]).filter(f => active.has(f.wallet_id)).map(f => f.status as string) : null,
    reserveStatuses: setup.reserves ? setup.reserves.filter(r => active.has(r.wallet_id)).map(r => r.status as string) : null,
    obligationSources: c ? (c.sources.manual.count as number) + (c.sources.imports as Row[]).length : null,
    registerReviewedAt: c ? c.register_reviewed_at ?? null : state.me?.workspace?.register_reviewed_at ?? null,
    assessed: setup.assessed
  })
}
