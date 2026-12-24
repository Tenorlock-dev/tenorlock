// Browser-side hypothetical scenarios. They run on real assessment bodies from the app,
// on in-memory copies, and are never sent anywhere. Plain TypeScript, no Vue, no dependencies.
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { ALICE } from './app-world.mjs'
import { agentWorld, usdg } from './agent-world.mjs'
import { baselineFromAssessment, simulate, compareScenarios, dueTimeline, exportCsv, exportJson, ScenarioError, HYPOTHETICAL_NOTICE } from '../app/src/lib/scenarios.ts'
import { browserFeatures, ADVANCED_SCENARIO_FEATURES, SOFT_GATE_NOTICE } from '../app/src/lib/features.ts'
import { assessWallet } from '../src/core.ts'

const code = (fn, expected) => assert.throws(fn, e => e instanceof ScenarioError && e.code === expected, expected)
async function world() {
  const {w, a, other} = await agentWorld()
  const body = (await w.as(ALICE, 'GET', `/api/v1/assess?wallet=${a.wallet}&asset=USDG`)).body
  return {w, a, other, body}
}
const deepFreeze = o => { if (o && typeof o === 'object' && !Object.isFrozen(o)) { Object.freeze(o); Object.values(o).forEach(deepFreeze) } return o }

test('SC1. the baseline reproduces the authoritative assessment exactly, and an empty scenario changes nothing', async () => {
  const {body} = await world()
  const b = baselineFromAssessment(body)
  const r = simulate(b, [])
  for (const k of ['balance', 'obligations', 'reserve', 'available', 'reliability']) assert.equal(r.scenario[k], body[k], k)
  assert.deepEqual(r.scenario.reasons, body.reasons)
  assert.deepEqual(Object.values(r.delta), ['0', '0', '0', '0', '0'])
  assert.equal(r.baseline.available, usdg(775))
})

test('SC2. every result is labelled hypothetical and carries no receipt or assessment ID', async () => {
  const {body} = await world()
  const r = simulate(baselineFromAssessment(body), [{kind: 'proposal', amount: usdg(10)}])
  assert.equal(r.hypothetical, true)
  assert.equal(r.notice, HYPOTHETICAL_NOTICE)
  assert.match(HYPOTHETICAL_NOTICE, /^Hypothetical\./)
  const text = JSON.stringify(r)
  assert.ok(body.replay_receipt && body.assessment_id, 'the authoritative body has them')
  assert.ok(!text.includes(body.replay_receipt) && !text.includes(body.assessment_id))
  assert.doesNotMatch(text, /replay_receipt|assessment_id/)
  assert.equal(r.scenario.execution_authorized, false)
})

test('SC3. the authoritative assessment and the baseline are never mutated', async () => {
  const {body} = await world()
  const frozen = deepFreeze(structuredClone(body))
  const b = deepFreeze(baselineFromAssessment(frozen))
  const before = JSON.stringify(b)
  const id = b.input.obligations[0].id
  assert.doesNotThrow(() => simulate(b, [{kind: 'settle', id}, {kind: 'set_reserve', amount: '0'}, {kind: 'balance_shock_bps', bps: 5000},
    {kind: 'add_obligation', amount: usdg(5), dueAt: '2027-01-05T00:00:00Z', category: 'promise'}, {kind: 'move_due_date', id, dueAt: '2027-03-01T00:00:00Z'}]))
  assert.equal(JSON.stringify(b), before)
})

test('SC3b. a baseline held in a reactive Proxy (as the Vue view holds it) works and stays unchanged', async () => {
  const {body} = await world()
  const wrap = o => o && typeof o === 'object' ? new Proxy(o, {get: (t, k) => wrap(t[k]), set: () => { throw new Error('mutated') }}) : o
  const b = wrap(baselineFromAssessment(wrap(body)))
  const id = b.input.obligations[0].id
  const r = simulate(b, wrap([{kind: 'settle', id}]))
  assert.equal(r.scenario.available, usdg(900))
  assert.equal(compareScenarios(b, wrap([{name: 'x', changes: []}])).rows[0].available, usdg(775))
})

test('SC4. each change gives the exact figure the engine would give for that register', async () => {
  const {body} = await world()
  const b = baselineFromAssessment(body)
  const id = b.input.obligations[0].id
  const cases = [
    [[{kind: 'add_obligation', amount: usdg(300), dueAt: '2027-01-10T00:00:00Z', category: 'debt'}], usdg(475)],
    [[{kind: 'settle', id}], usdg(900)],
    [[{kind: 'partial_payment', id, amount: usdg(25)}], usdg(800)],
    [[{kind: 'partial_payment', id, amount: usdg(125)}], usdg(900)],
    [[{kind: 'set_reserve', amount: usdg(0)}], usdg(875)],
    [[{kind: 'balance_change', delta: '-' + usdg(1000)}], '-' + usdg(225)],
    [[{kind: 'balance_shock_bps', bps: 2500}], usdg(525)]
  ]
  for (const [changes, available] of cases) {
    const r = simulate(b, changes)
    assert.equal(r.scenario.available, available, JSON.stringify(changes))
    // Independent check: the engine on a hand-built input gives the same figure.
    const input = structuredClone(b.input)
    input.observation.amount = r.scenario.balance; input.reserve = r.scenario.reserve
    input.obligations = r.scenario.included.map(o => ({id: o.id, walletId: input.walletId, assetId: input.assetId, category: o.category, funding: o.funding,
      status: 'open', outstanding: o.outstanding, escrowFundedAmount: o.escrow_funded_amount, dueAt: o.due_at}))
    assert.equal(assessWallet(input).available, available)
  }
  assert.equal(simulate(b, [{kind: 'proposal', amount: usdg(800)}]).scenario.shortfall, usdg(25))
})

test('SC5. the balance shock rounds the fall up to a whole base unit, on the cautious side', async () => {
  const {body} = await world()
  const b = baselineFromAssessment(body)
  b.input.observation.amount = '999'
  assert.equal(simulate(b, [{kind: 'balance_shock_bps', bps: 1}]).scenario.balance, '998')
  assert.equal(simulate(b, [{kind: 'balance_shock_bps', bps: 10000}]).scenario.balance, '0')
  assert.equal(simulate(b, [{kind: 'balance_shock_bps', bps: 0}]).scenario.balance, '999')
})

test('SC6. invalid changes are refused, never guessed', async () => {
  const {body} = await world()
  const b = baselineFromAssessment(body)
  const id = b.input.obligations[0].id
  code(() => simulate(b, [{kind: 'settle', id: 'obl_missing'}]), 'unknown_obligation')
  code(() => simulate(b, [{kind: 'partial_payment', id, amount: usdg(126)}]), 'invalid_amount')
  code(() => simulate(b, [{kind: 'partial_payment', id, amount: '0'}]), 'invalid_amount')
  code(() => simulate(b, [{kind: 'add_obligation', amount: '0', dueAt: '2027-01-01T00:00:00Z', category: 'debt'}]), 'invalid_amount')
  code(() => simulate(b, [{kind: 'add_obligation', amount: '1.5', dueAt: '2027-01-01T00:00:00Z', category: 'debt'}]), 'invalid_amount')
  code(() => simulate(b, [{kind: 'balance_change', delta: '-' + usdg(1001)}]), 'negative_balance')
  code(() => simulate(b, [{kind: 'balance_shock_bps', bps: 10001}]), 'invalid_bps')
  code(() => simulate(b, [{kind: 'set_reserve', amount: '-1'}]), 'invalid_amount')
  code(() => simulate(b, [{kind: 'transfer'}]), 'unknown_change')
  assert.throws(() => simulate(b, [{kind: 'move_due_date', id, dueAt: '2027-02-30T00:00:00Z'}]), /invalid_time/)
})

test('SC7. a baseline with an unknown balance or reserve is refused; no hypothetical starts from a zero guess', async () => {
  const {w, other, body} = await world()
  const noReserve = (await w.as(ALICE, 'GET', `/api/v1/assess?wallet=${other}&asset=USDG`)).body
  code(() => baselineFromAssessment(noReserve), 'baseline_unavailable')
  code(() => baselineFromAssessment({...body, balance: null}), 'baseline_unavailable')
  code(() => baselineFromAssessment({...body, available: usdg(1)}), 'baseline_mismatch')
  code(() => baselineFromAssessment({...body, coverage_detail: {}}), 'baseline_mismatch')
})

test('SC8. schedules use the existing 1, 7 and 30 day windows only', async () => {
  const {body} = await world()
  const r = simulate(baselineFromAssessment(body), [{kind: 'add_obligation', amount: usdg(1), dueAt: body.as_of, category: 'debt'}])
  assert.deepEqual(r.schedules.map(s => s.days), [1, 7, 30])
  assert.ok(r.schedules.every(s => BigInt(s.obligations) === BigInt(r.scenario.obligations)))
})

test('SC9. advanced: comparison, due timeline and exports are exact and labelled', async () => {
  const {body} = await world()
  const b = baselineFromAssessment(body)
  const id = b.input.obligations[0].id
  const cmp = compareScenarios(b, [{name: 'pay it', changes: [{kind: 'settle', id}]}, {name: 'shock', changes: [{kind: 'balance_shock_bps', bps: 9000}]}])
  assert.equal(cmp.hypothetical, true)
  assert.deepEqual(cmp.rows.map(r => [r.name, r.available, r.arithmetic_result]), [['pay it', usdg(900), 'fits'], ['shock', '-' + usdg(125), 'shortfall']])
  const r = simulate(b, [{kind: 'add_obligation', amount: usdg(800), dueAt: '2099-01-01T00:00:00Z', category: 'promise'}])
  const tl = dueTimeline(r)
  assert.equal(tl.start, usdg(900))
  assert.deepEqual(tl.points.map(p => p.left_after), [usdg(775), '-' + usdg(25)])
  const csv = exportCsv(r)
  assert.ok(csv.startsWith(HYPOTHETICAL_NOTICE.includes(',') ? '"' + HYPOTHETICAL_NOTICE : HYPOTHETICAL_NOTICE))
  assert.match(csv, new RegExp(`available,${usdg(775)},-${usdg(25)},-${usdg(800)}`))
  const json = JSON.parse(exportJson(r))
  assert.deepEqual([json.hypothetical, json.notice, json.scenario.available], [true, HYPOTHETICAL_NOTICE, '-' + usdg(25)])
  assert.doesNotMatch(exportJson(r) + csv, /replay_receipt|assessment_id/)
})

test('SC10. CSV cells cannot start a spreadsheet formula', async () => {
  const {body} = await world()
  const r = simulate(baselineFromAssessment(body), [])
  r.changes = [{kind: '=HYPERLINK("x")'}]
  assert.match(exportCsv(r), /'=HYPERLINK/)
})

test('SC11. soft gate: the basic simulator is for everyone; advanced features are hidden in this build', () => {
  const f = browserFeatures()
  for (const feature of ADVANCED_SCENARIO_FEATURES) assert.equal(f.has(feature), false, feature)
  assert.match(SOFT_GATE_NOTICE, /controls no access/)
  const granted = browserFeatures([{kind: 'grant', id: 'g', validFrom: '2026-01-01T00:00:00Z', validUntil: '2099-01-01T00:00:00Z',
    capacity: {}, features: ['scenario_compare']}], Date.parse('2026-12-20T00:00:00Z'))
  assert.equal(granted.has('scenario_compare'), true, 'the switch works when a source exists')
})

test('SC12. nothing here can send data: no network or API code in the scenario modules or the view', () => {
  for (const file of ['../app/src/lib/scenarios.ts', '../app/src/lib/features.ts']) {
    const src = readFileSync(new URL(file, import.meta.url), 'utf8')
    assert.doesNotMatch(src, /fetch|XMLHttpRequest|sendBeacon|WebSocket|localStorage|from '\.\/api|store\.ts/, file)
  }
  const view = readFileSync(new URL('../app/src/views/ScenariosView.vue', import.meta.url), 'utf8')
  assert.equal((view.match(/api\.(get|post|put|patch|delete)/g) ?? []).join(), 'api.get', 'the view only reads the baseline')
  assert.doesNotMatch(view, /api\.(post|put|patch|delete)|sendBeacon|fetch\(/)
  // The hosted agent endpoints give no hypothetical results. Only the local MCP server answers a basic what-if, one at a time.
  for (const file of ['../src/app/agent.ts', '../src/app/mcp.ts', '../src/mcp.ts', ...readdirSync(new URL('../src/public-mcp/', import.meta.url)).map(f => '../src/public-mcp/' + f)])
    assert.doesNotMatch(readFileSync(new URL(file, import.meta.url), 'utf8'), /scenario|hypothetical/i, file)
  // Comparing several scenarios and the largest fall that a plan survives stay out of it.
  for (const file of readdirSync(new URL('../src/local-mcp/', import.meta.url)))
    assert.doesNotMatch(readFileSync(new URL('../src/local-mcp/' + file, import.meta.url), 'utf8'), /compareScenarios|breakEven|dueTimeline|fitsAtBps/, file)
})

test('SC13. the calculation engine is unchanged: core.ts has no scenario, entitlement or membership code', () => {
  const core = readFileSync(new URL('../src/core.ts', import.meta.url), 'utf8')
  assert.doesNotMatch(core, /scenario|hypothetical|entitlement|membership|siwe/i)
})
