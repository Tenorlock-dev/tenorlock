// First-run guidance: the setup checklist, wallet read states and the corrective action for every reason an
// assessment can carry. Presentation only, so these tests check that guidance never claims a step is done on
// missing data, never shows a figure for an unavailable result, and only links to views that exist.
// Plain TypeScript with no Vue import, run on real API bodies from the app where it matters.
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { ALICE, world } from './app-world.mjs'
import { agentWorld, A1 } from './agent-world.mjs'
import { REASONS } from '../src/core.ts'
import { setupSteps, observationText, refreshOutcome } from '../app/src/lib/onboarding.ts'
import { explain, fixesFor } from '../app/src/lib/explain.ts'

const base = {activeWallets: 0, balanceStatuses: [], reserveStatuses: [], obligationSources: 0, registerReviewedAt: null, assessed: false}
const views = [...readFileSync(new URL('../app/src/App.vue', import.meta.url), 'utf8').matchAll(/\{id: '([a-z]+)'/g)].map(m => '#' + m[1])

test('O1. an empty workspace starts at "Add a wallet", and every open step links to an existing view', () => {
  const m = setupSteps(base)
  assert.deepEqual(m.steps.map(s => s.id), ['wallet', 'balance', 'reserve', 'obligations', 'assess'])
  assert.equal(m.done, 0)
  assert.equal(m.next.id, 'wallet')
  for (const s of m.steps) assert.ok(views.includes(s.href), `${s.id} links to ${s.href}`)
})

test('O2. data that could not be loaded is unknown, never done', () => {
  const m = setupSteps({...base, activeWallets: 1, balanceStatuses: null, reserveStatuses: null, obligationSources: null})
  for (const id of ['balance', 'reserve', 'obligations']) {
    const s = m.steps.find(x => x.id === id)
    assert.equal(s.done, false, id)
    assert.equal(s.detail, 'Could not be checked right now.', id)
  }
  assert.equal(m.next.id, 'balance')
})

test('O3. a failed or missing read is not a balance, and says none is assumed', () => {
  for (const statuses of [['unknown', 'unknown'], ['unavailable', 'unknown'], ['chain_mismatch'], ['superseded']]) {
    const s = setupSteps({...base, activeWallets: 1, balanceStatuses: statuses}).steps.find(x => x.id === 'balance')
    assert.equal(s.done, false, statuses.join())
  }
  assert.match(setupSteps({...base, activeWallets: 1, balanceStatuses: ['unavailable']}).steps[1].detail, /No balance is assumed/)
  assert.equal(setupSteps({...base, activeWallets: 1, balanceStatuses: ['unknown', 'ok']}).steps[1].done, true)
})

test('O4. a register marked reviewed with nothing recorded counts as done; reserves report how many are set', () => {
  const m = setupSteps({...base, activeWallets: 2, reserveStatuses: ['set', 'not_set', 'not_set', 'not_set'], registerReviewedAt: '2026-12-20T00:00:00Z'})
  assert.equal(m.steps.find(s => s.id === 'obligations').done, true)
  assert.match(m.steps.find(s => s.id === 'obligations').detail, /reviewed with nothing owed/)
  assert.equal(m.steps.find(s => s.id === 'reserve').detail, '1 of 4 set.')
})

test('O5. on the real API bodies, the checklist follows the workspace as it is set up', async () => {
  const {w, a} = await agentWorld()
  const inputs = async assessed => {
    const c = (await w.as(ALICE, 'GET', '/api/v1/coverage')).body
    const reserves = (await w.as(ALICE, 'GET', '/api/v1/reserves')).body.reserves
    return {activeWallets: 2, balanceStatuses: c.freshness.map(f => f.status), reserveStatuses: reserves.map(r => r.status),
      obligationSources: c.sources.manual.count + c.sources.imports.length, registerReviewedAt: c.register_reviewed_at, assessed}
  }
  const before = setupSteps(await inputs(false))
  assert.deepEqual(before.steps.map(s => [s.id, s.done]), [['wallet', true], ['balance', false], ['reserve', true], ['obligations', true], ['assess', false]])
  assert.equal(before.next.id, 'balance')
  const r = await w.as(ALICE, 'GET', `/api/v1/assess?wallet=${a.wallet}&asset=USDG`)   // the assessment reads the balance first
  assert.equal(r.body.reliability, 'determinate')
  const after = setupSteps(await inputs(true))
  assert.equal(after.done, 5)
  assert.equal(after.next, null, 'the checklist hides once every step is done')
  assert.equal(after.steps.find(s => s.id === 'reserve').detail, '1 of 4 set.')
})

test('O6. every reason an assessment can carry has guidance; links go only to existing views', () => {
  const fixes = fixesFor([...REASONS])
  assert.equal(fixes.length, REASONS.length)
  for (const f of fixes) {
    assert.notEqual(f.text, f.reason, `${f.reason} has plain-language guidance`)
    assert.equal(f.href === null, f.action === null, f.reason)
    if (f.href) assert.ok(views.includes(f.href), `${f.reason} links to ${f.href}`)
  }
  assert.deepEqual(fixesFor(['reserve_not_configured'])[0].href, '#reserves')
  assert.deepEqual(fixesFor(['pending_conflicts'])[0].href, '#imports')
  assert.match(fixesFor(['chain_mismatch'])[0].text, /^Nothing to fix here/)
})

test('O7. with chain reads off, the result is unavailable, names its cause and links to the wallet, and shows no figure', async () => {
  const w = world()   // no CHAIN_RPC_URL: reads are off, as on the staging n build
  const wallet = (await w.as(ALICE, 'POST', '/api/v1/wallets', {address: A1, label: 'Synthetic treasury'})).body.id
  assert.equal((await w.as(ALICE, 'PUT', `/api/v1/reserves/item?wallet=${wallet}&asset=USDG`, {amount: '0'})).status, 200)
  const observed = await w.as(ALICE, 'POST', `/api/v1/wallets/item/observe?id=${wallet}`, {})
  assert.equal(observed.body.skipped_reason, 'reads_disabled')
  assert.match(refreshOutcome(observed.body, id => id).text, /chain reads are off in this environment.*None is assumed/)
  const r = await w.as(ALICE, 'GET', `/api/v1/assess?wallet=${wallet}&asset=USDG`)
  const m = explain(r.body)
  assert.equal(m.tone, 'unknown')
  assert.deepEqual(m.fixes.map(f => [f.reason, f.href]), [['balance_unavailable', '#wallets']])
  for (const line of m.lines.filter(l => l.label !== 'Reserve')) assert.equal(line.amount, 'Unknown', line.label)
  const c = (await w.as(ALICE, 'GET', '/api/v1/coverage')).body
  const steps = setupSteps({activeWallets: 1, balanceStatuses: c.freshness.map(f => f.status), reserveStatuses: ['set'],
    obligationSources: 0, registerReviewedAt: null, assessed: false})
  assert.equal(steps.steps.find(s => s.id === 'balance').done, false)
})

test('O8. read states and skipped reads are in plain language', () => {
  assert.equal(observationText('ok'), 'Read')
  assert.equal(observationText(null), 'Not read yet')
  assert.equal(observationText('unknown'), 'Not read yet')
  assert.match(observationText('unavailable'), /could not be reached/)
  for (const reason of ['min_age', 'reads_disabled', 'assets_disabled', 'concurrent', 'rpc_budget'])
    assert.doesNotMatch(refreshOutcome({refreshed: false, skipped_reason: reason, observations: []}, id => id).text, /_/, reason)
  // A finished refresh alone is never reported as a read balance (the per-asset cases are in outcomes.test.mjs).
  assert.notEqual(refreshOutcome({refreshed: true, skipped_reason: null, observations: []}, id => id).kind, 'complete')
})
