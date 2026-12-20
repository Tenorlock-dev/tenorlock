// Guarded rehearsal operations: D1 restore, the missing-checkpoint deploy and the stale-version rollback. The rule
// under test: every check runs before any remote write, and a refused operation hands no write to the runner.
// The runner here is a mock that records each command; nothing reaches Wrangler or the network. Synthetic values only.
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { lint, G2C_KINDS, UNBOUND_SCENARIO } from '../scripts/deploy-lint.mjs'
import { render } from '../scripts/render-staging.mjs'
import { checkDeploy, checkD1, Refused } from '../scripts/staging-verify.mjs'
import { restore, deployUnbound, rollback, checkRestore, isWrite, BOOKMARK } from '../scripts/rehearsal-ops.mjs'

const ROOT = new URL('..', import.meta.url).pathname.replace(/\/$/, '')
const ACCOUNT = '0123456789abcdef0123456789abcdef'
const L_ID = '11111111-2222-4333-8444-555555555555', C_ID = '66666666-7777-4888-9999-aaaaaaaaaaaa'
const A_ID = '22222222-3333-4444-8555-666666666666', B_ID = '77777777-8888-4999-8aaa-bbbbbbbbbbbb'
const APPROVED = Object.freeze({version: 1, account_id: ACCOUNT, staging_host: 'staging.synthetic.example',
  d1: {LEDGER: {name: 'tenorlock-ledger-staging', id: L_ID}, CONTROL: {name: 'tenorlock-control-staging', id: C_ID}}})
const REH = Object.freeze({version: 1, account_id: ACCOUNT, rehearsal_host: 'rehearsal.synthetic.example', access_aud: 'b'.repeat(64),
  d1: {LEDGER: {name: 'tenorlock-ledger-rehearsal', id: A_ID}, CONTROL: {name: 'tenorlock-control-rehearsal', id: B_ID}}})
const VALUES = {STAGING_HOST: 'staging.synthetic.example', TEAM: 'synthetic-team', ACCESS_AUD: 'b'.repeat(64), LEDGER_DB_ID: L_ID, CONTROL_DB_ID: C_ID,
  CONTROL_EPOCH: '1', REHEARSAL_HOST: 'rehearsal.synthetic.example', REHEARSAL_LEDGER_DB_ID: A_ID, REHEARSAL_CONTROL_DB_ID: B_ID, RECOVERY_PUBLIC_KEY: 'A'.repeat(43)}
const ENV = {CLOUDFLARE_ACCOUNT_ID: ACCOUNT}
const BM = '00000085-0000024c-00004c6d-8e61117bf38d7adb71b934ebbf891683'
const clone = o => JSON.parse(JSON.stringify(o))
const has = (problems, re) => problems.some(p => re.test(p))

// Rendered configs written as the renderer writes them (owner-only, under .wrangler/staging/).
const files = []
function file(kind, change = c => c) {
  mkdirSync(join(ROOT, '.wrangler/staging'), {recursive: true})
  const p = join(ROOT, `.wrangler/staging/ro-${process.pid}-${files.length}-${kind}.jsonc`)
  writeFileSync(p, JSON.stringify(change(render(kind, VALUES, p))), {mode: 0o600}); files.push(p); return p
}
test.after(() => { for (const f of files) rmSync(f, {force: true}) })

// The mock runner: records every command; answers the two reads from fixtures.
function mock(answers = {}) {
  const calls = []
  const exec = (argv, {write}) => {
    calls.push({argv, write})
    if (write) return ''
    const what = argv[1]
    if (answers[what] instanceof Error) throw answers[what]
    return answers[what] ?? ''
  }
  return {exec, calls, writes: () => calls.filter(c => c.write || isWrite(c.argv))}
}
// Asserts a refusal, and that the runner saw no write (and, when `reads` is 0, nothing at all).
function refused(fn, re, m, label, reads) {
  assert.throws(fn, e => e instanceof Refused && re.test(e.message), label)
  assert.equal(m.writes().length, 0, `${label}: no remote write`)
  if (reads !== undefined) assert.equal(m.calls.length, reads, `${label}: ${reads} reads`)
}

test('RO1. restore: each rehearsal role restores its own database, and only with --run', () => {
  const cfg = file('r-app')
  for (const [binding, database] of [['LEDGER', 'tenorlock-ledger-rehearsal'], ['CONTROL', 'tenorlock-control-rehearsal']]) {
    const dry = mock()
    const r = restore({approved: APPROVED, rehearsal: REH, env: ENV, binding, database, bookmark: BM, configPath: cfg}, dry.exec)
    assert.deepEqual(r.argv, ['wrangler', 'd1', 'time-travel', 'restore', database, '--bookmark', BM, '-c', cfg])
    assert.equal(dry.calls.length, 0, 'without --run nothing runs')
    const live = mock()
    restore({approved: APPROVED, rehearsal: REH, env: ENV, binding, database, bookmark: BM, configPath: cfg}, live.exec, true)
    assert.equal(live.calls.length, 1); assert.equal(live.calls[0].write, true)
  }
  assert.ok(BOOKMARK.test(BM))
})

test('RO2. restore refuses staging, unknown, missing, ambiguous and mismatched databases before any write', () => {
  const cfg = file('r-app'), staging = file('n')
  const otherDb = file('r-app', c => { c.d1_databases[0].database_id = '99999999-8888-4777-8666-555555555555'; return c })
  const stagingHost = file('r-app', c => { c.routes = [{pattern: 'staging.synthetic.example', custom_domain: true}]; return c })
  const ok = {approved: APPROVED, rehearsal: REH, env: ENV, binding: 'LEDGER', database: 'tenorlock-ledger-rehearsal', bookmark: BM, configPath: cfg}
  const reh = f => { const r = clone(REH); f(r); return r }
  for (const [label, change, re] of [
    ['no rehearsal mapping', o => { o.rehearsal = undefined }, /rehearsal stack only/],
    ['no account in the environment', o => { o.env = {} }, /CLOUDFLARE_ACCOUNT_ID is not set/],
    ['another account', o => { o.env = {CLOUDFLARE_ACCOUNT_ID: 'f'.repeat(32)} }, /not the approved account/],
    ['staging ledger by name', o => { o.database = 'tenorlock-ledger-staging' }, /staging database/],
    ['staging control by ID', o => { o.database = C_ID }, /staging database/],
    ['the CONTROL database for the LEDGER role', o => { o.database = 'tenorlock-control-rehearsal' }, /rehearsal CONTROL database, not the LEDGER role's/],
    ['an unknown database', o => { o.database = 'tenorlock-ledger-other' }, /not a known rehearsal database/],
    ['no database', o => { delete o.database }, /--database is required/],
    ['an unknown role', o => { o.binding = 'OTHER' }, /--binding must be LEDGER or CONTROL/],
    ['no role', o => { delete o.binding }, /--binding must be/],
    ['no bookmark', o => { delete o.bookmark }, /--bookmark must be/],
    ['a timestamp, not a bookmark', o => { o.bookmark = '2026-12-20T11:00:00Z' }, /--bookmark must be/],
    ['IDs not yet recorded', o => { o.rehearsal = reh(r => { r.d1.CONTROL.id = null }) }, /both rehearsal database IDs must be recorded/],
    ['the same ID for both roles', o => { o.rehearsal = reh(r => { r.d1.CONTROL.id = A_ID }) }, /must differ \(an ambiguous mapping\)/],
    ['a rehearsal ID that is staging\'s', o => { o.rehearsal = reh(r => { r.d1.LEDGER.id = L_ID }) }, /a recorded rehearsal ID is a staging database/],
    ['a malformed recorded ID', o => { o.rehearsal = reh(r => { r.d1.LEDGER.id = 'x' }) }, /malformed/],
    ['the staging config', o => { o.configPath = staging }, /must be tenorlock-ledger-rehearsal/],
    ['a rehearsal config on the staging hostname', o => { o.configPath = stagingHost }, /does not lint as r-app/],
    ['a config with another database ID', o => { o.configPath = otherDb }, /^the config's LEDGER database_id is not the approved rehearsal LEDGER ID$/],
    ['no config', o => { delete o.configPath }, /--config is required/],
    ['a config outside .wrangler/staging', o => { o.configPath = join(ROOT, 'wrangler.app.jsonc') }, /rendered config under/]
  ]) {
    const o = clone({...ok, approved: APPROVED, rehearsal: REH}); o.env = {...ENV}; change(o)
    const m = mock()
    refused(() => restore(o, m.exec, true), re, m, label, 0)
  }
  // The staging guard still has no restore operation at all.
  assert.throws(() => checkD1({approved: APPROVED, binding: 'LEDGER', configPath: staging, op: 'restore', env: ENV, gate: 'g2c'}), /--op must be migrate or execute/)
})

test('RO3. the unbound rehearsal app: only for the missing-checkpoint scenario, every other check kept', () => {
  assert.ok(G2C_KINDS.includes('r-app-unbound'))
  const unbound = render('r-app-unbound', VALUES, join(ROOT, '.wrangler/staging/ro-x.jsonc')), app = render('r-app', VALUES, join(ROOT, '.wrangler/staging/ro-y.jsonc'))
  assert.deepEqual(unbound.services, [], 'no service binding at all')
  assert.deepEqual({...unbound, services: app.services}, app, 'identical to r-app otherwise')
  const L = (c, kind, gate = 'g2c') => lint(c, {kind, gate, approved: APPROVED, rehearsal: REH})
  assert.deepEqual(L(unbound, 'r-app-unbound'), [])
  // Every r-app check still applies to the unbound kind.
  for (const [label, change, re] of [
    ['a checkpoint binding', c => { c.services = app.services }, /services must be empty/],
    ['the staging checkpoint', c => { c.services = [{binding: 'CHECKPOINT', service: 'tenorlock-checkpoint', entrypoint: 'AppGate'}] }, /services must be empty/],
    ['the staging hostname', c => { c.routes = [{pattern: 'staging.synthetic.example', custom_domain: true}]; c.vars.APP_ORIGIN = 'https://staging.synthetic.example' }, /approved rehearsal hostname/],
    ['a staging database', c => { c.d1_databases[0].database_id = L_ID }, /is a staging database/],
    ['the staging audience', c => { c.vars.ACCESS_AUD = 'a'.repeat(64) }, /own audience tag/],
    ['chain reads', c => { c.vars.CHAIN_RPC_URL = 'https://rpc.testnet.chain.robinhood.com' }, /CHAIN_RPC_URL must be unset/],
    ['the staging name', c => { c.name = 'tenorlock-app' }, /name must be tenorlock-app-rehearsal/],
    ['a workers.dev address', c => { c.workers_dev = true }, /workers_dev must be false/],
    ['a Durable Object binding', c => { c.durable_objects = {bindings: [{name: 'K', class_name: 'Checkpoint', script_name: 'tenorlock-checkpoint'}]} }, /no durable_objects/]
  ]) {
    const c = clone(unbound); change(c)
    assert.ok(has(L(c, 'r-app-unbound'), re), `${label}: ${L(c, 'r-app-unbound').join('; ')}`)
  }
  assert.ok(has(L(unbound, 'r-app-unbound', 'g2b'), /allowed in G2c only/))
  // The exception never reaches staging or the normal rehearsal app.
  assert.ok(has(L(unbound, 'r-app'), /services must be exactly CHECKPOINT/), 'unbound as a normal rehearsal deploy')
  const nNoCk = render('n', VALUES, join(ROOT, '.wrangler/staging/ro-z.jsonc')); delete nNoCk.services
  assert.ok(has(lint(nNoCk, {kind: 'n', gate: 'g2c', approved: APPROVED}), /services must be exactly CHECKPOINT/), 'staging without its checkpoint')
})

test('RO4. the unbound deploy guard: scenario required, no secrets file, and no write on refusal', () => {
  const unbound = file('r-app-unbound'), app = file('r-app'), n = file('n')
  assert.equal(checkDeploy({approved: APPROVED, kind: 'r-app-unbound', configPath: unbound, env: ENV, gate: 'g2c', rehearsal: REH, scenario: UNBOUND_SCENARIO}).command, `wrangler deploy -c ${unbound}`)
  const ok = {approved: APPROVED, rehearsal: REH, env: ENV, scenario: UNBOUND_SCENARIO, configPath: unbound}
  const live = mock(); deployUnbound(ok, live.exec, true)
  assert.deepEqual(live.calls, [{argv: ['wrangler', 'deploy', '-c', unbound], write: true}])
  for (const [label, change, re] of [
    ['no scenario', o => { delete o.scenario }, /--scenario must be/],
    ['another scenario', o => { o.scenario = 'stale-version' }, /--scenario must be/],
    ['the normal rehearsal config', o => { o.configPath = app }, /does not lint as r-app-unbound/],
    ['the staging config', o => { o.configPath = n }, /does not lint as r-app-unbound/],
    ['no rehearsal mapping', o => { o.rehearsal = undefined }, /rehearsal stack only/],
    ['another account', o => { o.env = {CLOUDFLARE_ACCOUNT_ID: 'f'.repeat(32)} }, /not the approved account/]
  ]) {
    const o = {...ok}; change(o)
    const m = mock()
    refused(() => deployUnbound(o, m.exec, true), re, m, label, 0)
  }
  const g = o => () => checkDeploy({approved: APPROVED, env: ENV, gate: 'g2c', rehearsal: REH, ...o})
  assert.throws(g({kind: 'r-app-unbound', configPath: unbound}), /needs --scenario/)
  assert.throws(g({kind: 'r-app-unbound', configPath: unbound, gate: 'g2b', scenario: UNBOUND_SCENARIO}), /g2c only/)
  assert.throws(g({kind: 'r-app', configPath: app, scenario: UNBOUND_SCENARIO}), /accepted for --kind r-app-unbound only/)
  assert.throws(g({kind: 'n', configPath: n, scenario: UNBOUND_SCENARIO}), /accepted for --kind r-app-unbound only/)
  assert.throws(g({kind: 'r-app-unbound', configPath: unbound, scenario: UNBOUND_SCENARIO, rehearsal: undefined}), /needs the rehearsal mapping/)
  // The normal deploys are unchanged.
  assert.match(checkDeploy({approved: APPROVED, kind: 'r-app', configPath: app, env: ENV, gate: 'g2c', rehearsal: REH}).command, /--secrets-file "\$SECRETS"$/)
})

const V = n => `aaaaaaaa-0000-4000-8000-00000000000${n}`
const versions = [1, 2, 3].map(n => ({id: V(n), number: n, metadata: {created_on: `2026-12-2${n}T10:00:00Z`}}))
const deployments = [
  {created_on: '2026-12-21T10:00:01Z', versions: [{version_id: V(1), percentage: 100}]},
  {created_on: '2026-12-23T10:00:01Z', versions: [{version_id: V(3), percentage: 100}]},
  {created_on: '2026-12-22T10:00:01Z', versions: [{version_id: V(2), percentage: 100}]}
]
const answers = (v = versions, d = deployments) => ({versions: JSON.stringify(v), deployments: JSON.stringify(d)})

test('RO5. rollback: reads the rehearsal Worker, then rolls back to an earlier version, and only with --run', () => {
  const ok = {approved: APPROVED, rehearsal: REH, env: ENV, worker: 'tenorlock-app-rehearsal', version: V(2), expectCurrent: V(3)}
  const dry = mock(answers())
  const r = rollback(ok, dry.exec)
  assert.deepEqual(r.argv, ['wrangler', 'rollback', V(2), '--name', 'tenorlock-app-rehearsal', '--message', 'rehearsal stale-version row'])
  assert.deepEqual(dry.calls.map(c => [c.argv.slice(1, 3).join(' '), c.argv[4], c.write]),
    [['versions list', 'tenorlock-app-rehearsal', false], ['deployments list', 'tenorlock-app-rehearsal', false]], 'two reads, of the rehearsal Worker only')
  assert.equal(dry.writes().length, 0)
  const live = mock(answers()); rollback(ok, live.exec, true)
  assert.equal(live.writes().length, 1)
})

test('RO6. rollback refuses staging and unknown targets and incomplete verification, with no write', () => {
  const ok = {approved: APPROVED, rehearsal: REH, env: ENV, worker: 'tenorlock-app-rehearsal', version: V(2), expectCurrent: V(3)}
  // Refused before any read.
  for (const [label, change, re] of [
    ['the staging app', o => { o.worker = 'tenorlock-app' }, /staging Worker/],
    ['the staging checkpoint', o => { o.worker = 'tenorlock-checkpoint' }, /staging Worker/],
    ['the rehearsal checkpoint', o => { o.worker = 'tenorlock-checkpoint-rehearsal' }, /must be tenorlock-app-rehearsal/],
    ['an unknown Worker', o => { o.worker = 'something-else' }, /must be tenorlock-app-rehearsal/],
    ['no Worker', o => { delete o.worker }, /must be tenorlock-app-rehearsal/],
    ['a malformed version', o => { o.version = 'v2' }, /--version must be/],
    ['no expected live version', o => { delete o.expectCurrent }, /--expect-current must be/],
    ['the live version as target', o => { o.version = V(3) }, /nothing to roll back to/],
    ['another account', o => { o.env = {CLOUDFLARE_ACCOUNT_ID: 'f'.repeat(32)} }, /not the approved account/],
    ['no rehearsal mapping', o => { o.rehearsal = undefined }, /rehearsal stack only/]
  ]) {
    const o = {...ok}; change(o)
    const m = mock(answers())
    refused(() => rollback(o, m.exec, true), re, m, label, 0)
  }
  // Refused after the reads, before the write.
  const split = [...deployments, {created_on: '2026-12-24T10:00:00Z', versions: [{version_id: V(3), percentage: 50}, {version_id: V(2), percentage: 50}]}]
  for (const [label, o, a, re] of [
    ['a version of another Worker', {version: 'bbbbbbbb-0000-4000-8000-000000000009'}, answers(), /is not a version of/],
    ['a later version', {version: V(3), expectCurrent: V(2)}, answers(versions, deployments.slice(0, 1).concat([{created_on: '2026-12-25T00:00:00Z', versions: [{version_id: V(2), percentage: 100}]}])), /not earlier than the live version/],
    ['an unexpected live version', {expectCurrent: V(1), version: V(2)}, answers(), /not the one stated in --expect-current/],
    ['a split deployment', {}, answers(versions, split), /exactly one version at 100/],
    ['an empty version list', {}, answers([], deployments), /missing or empty/],
    ['an empty deployment list', {}, answers(versions, []), /missing or empty/],
    ['a malformed version entry', {}, answers([...versions, {id: 'x'}]), /malformed/],
    ['a repeated version', {}, answers([...versions, versions[0]]), /repeats a version/],
    ['an undated deployment', {}, answers(versions, [{versions: []}]), /malformed/],
    ['the live version missing from the list', {}, answers(versions.slice(0, 2)), /live version is not in the version list/],
    ['an unreadable list', {}, {versions: 'not json', deployments: JSON.stringify(deployments)}, /could not be read/],
    ['a failed read', {}, {versions: new Error('wrangler exited with 1'), deployments: JSON.stringify(deployments)}, /could not be read/]
  ]) {
    const m = mock(a)
    refused(() => rollback({...ok, ...o}, m.exec, true), re, m, label)
    assert.ok(m.calls.every(c => !c.write), `${label}: reads only`)
  }
})

test('RO7. the runner itself refuses anything but the expected commands', () => {
  assert.ok(isWrite(['wrangler', 'd1', 'time-travel', 'restore', 'x']))
  assert.ok(isWrite(['wrangler', 'rollback', 'x']))
  assert.ok(isWrite(['wrangler', 'deploy', '-c', 'x']))
  assert.ok(!isWrite(['wrangler', 'versions', 'list']))
  // A check that passes still cannot run anything other than its own command (checkRestore returns a fixed shape).
  const cfg = file('r-app')
  const r = checkRestore({approved: APPROVED, rehearsal: REH, env: ENV, binding: 'CONTROL', database: 'tenorlock-control-rehearsal', bookmark: BM, configPath: cfg})
  assert.equal(r.argv[0], 'wrangler'); assert.ok(isWrite(r.argv))
})
