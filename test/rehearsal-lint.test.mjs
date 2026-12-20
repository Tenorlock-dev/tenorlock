// G2c deploy kinds: the signed staging checkpoint and the isolated rehearsal stack (render, lint and operation
// guard). The rule under test: nothing crosses between staging and the rehearsal. Synthetic values only.
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, cpSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { lint, G2C_KINDS, KINDS, publicResources, validateRehearsal } from '../scripts/deploy-lint.mjs'
import { render } from '../scripts/render-staging.mjs'
import { checkCreate, capture, checkD1, checkDeploy } from '../scripts/staging-verify.mjs'

const ROOT = new URL('..', import.meta.url).pathname.replace(/\/$/, '')
const ACCOUNT = '0123456789abcdef0123456789abcdef'
const L_ID = '11111111-2222-4333-8444-555555555555', C_ID = '66666666-7777-4888-9999-aaaaaaaaaaaa'
const A_ID = '22222222-3333-4444-8555-666666666666', B_ID = '77777777-8888-4999-8aaa-bbbbbbbbbbbb'
const APPROVED = Object.freeze({version: 1, account_id: ACCOUNT, staging_host: 'staging.synthetic.example',
  d1: {LEDGER: {name: 'tenorlock-ledger-staging', id: L_ID}, CONTROL: {name: 'tenorlock-control-staging', id: C_ID}}})
const REH = Object.freeze({version: 1, account_id: ACCOUNT, rehearsal_host: 'rehearsal.synthetic.example', access_aud: 'b'.repeat(64),
  d1: {LEDGER: {name: 'tenorlock-ledger-rehearsal', id: A_ID}, CONTROL: {name: 'tenorlock-control-rehearsal', id: B_ID}}})
const KEY = 'A'.repeat(43)
const VALUES = {STAGING_HOST: 'staging.synthetic.example', TEAM: 'synthetic-team', ACCESS_AUD: 'b'.repeat(64), LEDGER_DB_ID: L_ID, CONTROL_DB_ID: C_ID,
  CONTROL_EPOCH: '1', REHEARSAL_HOST: 'rehearsal.synthetic.example', REHEARSAL_LEDGER_DB_ID: A_ID, REHEARSAL_CONTROL_DB_ID: B_ID, RECOVERY_PUBLIC_KEY: KEY}
const OUT = join(ROOT, '.wrangler/staging/rl-test.jsonc')
const rendered = (kind, values = VALUES) => render(kind, values, OUT)
const L = (config, kind, gate = 'g2c', extra = {}) => lint(config, {kind, gate, approved: APPROVED, rehearsal: REH, ...extra})
const clone = o => JSON.parse(JSON.stringify(o))
const has = (problems, re) => problems.some(p => re.test(p))

test('RL1. every G2c kind renders from the tracked configs and passes in G2c only', () => {
  for (const kind of G2C_KINDS) {
    assert.deepEqual(L(rendered(kind), kind), [], kind)
    for (const gate of ['g1', 'g2a', 'g2b']) assert.ok(has(L(rendered(kind), kind, gate), /allowed in G2c only/), `${kind} ${gate}`)
  }
  const app = rendered('r-app'), rec = rendered('r-recovery'), ck = rendered('r-checkpoint'), signed = rendered('checkpoint-signed')
  assert.equal(app.name, 'tenorlock-app-rehearsal')
  assert.deepEqual(app.services, [{binding: 'CHECKPOINT', service: 'tenorlock-checkpoint-rehearsal', entrypoint: 'AppGate'}])
  assert.deepEqual(rec.services, [{binding: 'ADMIN', service: 'tenorlock-checkpoint-rehearsal', entrypoint: 'RecoveryAdmin'}])
  assert.equal(rec.routes, undefined, 'the Workflow has no hostname')
  assert.deepEqual(ck.vars, {RECOVERY_PUBLIC_KEY: KEY, RECOVERY_SCOPE: 'rehearsal', CHECKPOINT_ID: 'tenorlock-checkpoint-rehearsal'})
  assert.deepEqual(signed.vars, {RECOVERY_PUBLIC_KEY: KEY, RECOVERY_SCOPE: 'staging', CHECKPOINT_ID: 'tenorlock-checkpoint'})
  // The staging kinds are unchanged: the plain checkpoint takes no variable at all.
  assert.deepEqual(rendered('checkpoint').vars, undefined)
  assert.ok(!KINDS.some(k => G2C_KINDS.includes(k)))
})

test('RL2. the rehearsal app refuses every staging resource, and its own must be the approved ones', () => {
  const base = rendered('r-app')
  for (const [label, change, re] of [
    ['staging checkpoint', c => { c.services[0].service = 'tenorlock-checkpoint' }, /never the staging checkpoint/],
    ['RecoveryAdmin', c => { c.services[0].entrypoint = 'RecoveryAdmin' }, /services must be exactly CHECKPOINT/],
    ['staging ledger ID', c => { c.d1_databases[0].database_id = L_ID }, /is a staging database/],
    ['staging control name', c => { c.d1_databases[1].database_name = 'tenorlock-control-staging' }, /must be the rehearsal database/],
    ['an unapproved rehearsal control database', c => { c.d1_databases[1].database_id = '99999999-8888-4777-8666-555555555555' }, /not the approved rehearsal CONTROL ID/],
    ['staging hostname', c => { c.routes = [{pattern: 'staging.synthetic.example', custom_domain: true}]; c.vars.APP_ORIGIN = 'https://staging.synthetic.example' }, /approved rehearsal hostname/],
    ['staging Access audience', c => { c.vars.ACCESS_AUD = 'a'.repeat(64) }, /rehearsal Access application's own audience/],
    ['chain reads', c => { c.vars.CHAIN_RPC_URL = 'https://rpc.testnet.chain.robinhood.com' }, /CHAIN_RPC_URL must be unset/],
    ['a secret as a variable', c => { c.vars.RECEIPT_KEYS = 'x' }, /Worker secret, never a variable/],
    ['a Durable Object binding', c => { c.durable_objects = {bindings: [{name: 'K', class_name: 'Checkpoint', script_name: 'tenorlock-checkpoint'}]} }, /no durable_objects/]
  ]) {
    const c = clone(base); change(c)
    assert.ok(has(L(c, 'r-app'), re), `${label}: ${L(c, 'r-app').join('; ')}`)
  }
  assert.ok(has(lint(base, {kind: 'r-app', gate: 'g2c', approved: APPROVED}), /both required/), 'no rehearsal mapping')
})

test('RL3. the recovery Workflow binds only the rehearsal databases and checkpoint, and has no hostname', () => {
  const base = rendered('r-recovery')
  for (const [label, change, re] of [
    ['staging checkpoint', c => { c.services[0].service = 'tenorlock-checkpoint' }, /never the staging checkpoint/],
    ['AppGate', c => { c.services[0].entrypoint = 'AppGate' }, /RecoveryAdmin entrypoint/],
    ['staging database', c => { c.d1_databases[0].database_id = L_ID }, /is a staging database/],
    ['a hostname', c => { c.routes = [{pattern: 'recovery.synthetic.example', custom_domain: true}] }, /no hostname or route/],
    ['a variable', c => { c.vars = {X: '1'} }, /no vars/],
    ['a second workflow', c => { c.workflows.push({name: 'other', binding: 'O', class_name: 'RecoveryWorkflow'}) }, /workflows must be exactly/],
    ['a KV namespace', c => { c.kv_namespaces = [{binding: 'KV', id: 'x'}] }, /no kv_namespaces/]
  ]) {
    const c = clone(base); change(c)
    assert.ok(has(L(c, 'r-recovery'), re), label)
  }
})

test('RL4. a signed checkpoint carries exactly its key and scope; staging and rehearsal scopes never mix', () => {
  for (const [kind, other] of [['checkpoint-signed', 'rehearsal'], ['r-checkpoint', 'staging']]) {
    const base = rendered(kind)
    for (const [label, change, re] of [
      ['other scope', c => { c.vars.RECOVERY_SCOPE = other }, /RECOVERY_SCOPE must be/],
      ['other checkpoint ID', c => { c.vars.CHECKPOINT_ID = kind === 'r-checkpoint' ? 'tenorlock-checkpoint' : 'tenorlock-checkpoint-rehearsal' }, /CHECKPOINT_ID must be the Worker's own name/],
      ['no key', c => { delete c.vars.RECOVERY_PUBLIC_KEY }, /vars must be exactly/],
      ['malformed key', c => { c.vars.RECOVERY_PUBLIC_KEY = 'short' }, /43 base64url/],
      ['an extra variable', c => { c.vars.DEBUG = '1' }, /vars must be exactly/],
      ['a hostname', c => { c.routes = [{pattern: 'k.synthetic.example', custom_domain: true}] }, /no hostname or route/]
    ]) {
      const c = clone(base); change(c)
      assert.ok(has(L(c, kind), re), `${kind}: ${label}`)
    }
  }
  // The plain staging kind still refuses any variable, so a key cannot reach the checkpoint outside G2c.
  const plain = clone(rendered('checkpoint')); plain.vars = {RECOVERY_PUBLIC_KEY: KEY}
  assert.ok(has(lint(plain, {kind: 'checkpoint', gate: 'g2c'}), /checkpoint: no vars/))
  // A tree built before signed recovery cannot be deployed as a signed checkpoint.
  const root = mkdtempSync(join(tmpdir(), 'tlk-rl-'))
  mkdirSync(join(root, 'src/checkpoint'), {recursive: true})
  for (const f of ['core.ts', 'authz.ts']) cpSync(join(ROOT, 'src/checkpoint', f), join(root, 'src/checkpoint', f))
  const worker = readFileSync(join(ROOT, 'src/checkpoint/worker.ts'), 'utf8')
  writeFileSync(join(root, 'src/checkpoint/worker.ts'), worker.replace(/const a = await admit\(token, this\.env\.RECOVERY_PUBLIC_KEY\); return this\.core\.suspend/, 'const a = token as never; return this.core.suspend'))
  assert.ok(has(L(rendered('checkpoint-signed'), 'checkpoint-signed', 'g2c', {root}), /does not verify an owner-signed authorization for suspend/))
  rmSync(root, {recursive: true, force: true})
})

test('RL5. the rehearsal mapping shares nothing with staging but the account', () => {
  const pub = publicResources()
  assert.deepEqual(validateRehearsal(REH, APPROVED, pub), [])
  const m = f => { const r = clone(REH); f(r); return validateRehearsal(r, APPROVED, pub) }
  assert.ok(has(m(r => { r.account_id = 'f'.repeat(32) }), /approved staging account/))
  assert.ok(has(m(r => { r.rehearsal_host = APPROVED.staging_host }), /must differ from the staging hostname/))
  assert.ok(has(m(r => { r.d1.LEDGER.id = L_ID }), /is a staging database/))
  assert.ok(has(m(r => { r.d1.CONTROL.id = A_ID }), /different IDs/))
  assert.ok(has(m(r => { r.d1.LEDGER.name = 'tenorlock-ledger-staging' }), /name must be tenorlock-ledger-rehearsal/))
  assert.ok(has(m(r => { r.access_aud = 'x' }), /audience tag/))
  assert.ok(has(m(r => { r.extra = 1 }), /keys must be exactly/))
  assert.deepEqual(m(r => { r.d1.LEDGER.id = null; r.d1.CONTROL.id = null }), [], 'IDs are null until each database is created')
})

test('RL6. the operation guard: rehearsal databases by --set rehearsal, rehearsal kinds in G2c only', () => {
  const env = {CLOUDFLARE_ACCOUNT_ID: ACCOUNT}
  const pre = clone(REH); pre.d1.LEDGER.id = null; pre.d1.CONTROL.id = null
  assert.match(checkCreate({approved: APPROVED, binding: 'LEDGER', env, rehearsal: pre}).command, /^wrangler d1 create tenorlock-ledger-rehearsal /)
  assert.throws(() => checkCreate({approved: APPROVED, binding: 'LEDGER', env, rehearsal: REH}), /already has a recorded ID/)
  const out = (name, id) => `Successfully created DB '${name}'\n` + JSON.stringify({d1_databases: [{binding: 'X', database_name: name, database_id: id}]})
  const pub = publicResources()
  assert.equal(capture({approved: APPROVED, binding: 'LEDGER', output: out('tenorlock-ledger-rehearsal', A_ID), pub, rehearsal: pre}).d1.LEDGER.id, A_ID)
  assert.throws(() => capture({approved: APPROVED, binding: 'LEDGER', output: out('tenorlock-ledger-rehearsal', L_ID), pub, rehearsal: pre}), /staging database/)
  assert.throws(() => capture({approved: APPROVED, binding: 'LEDGER', output: out('tenorlock-ledger-staging', A_ID), pub, rehearsal: pre}), /not for tenorlock-ledger-rehearsal/)
  // Rendered files, written as the renderer writes them.
  mkdirSync(join(ROOT, '.wrangler/staging'), {recursive: true})
  const files = []
  const file = kind => { const p = join(ROOT, `.wrangler/staging/rl-${process.pid}-${kind}.jsonc`); writeFileSync(p, JSON.stringify(render(kind, VALUES, p)), {mode: 0o600}); files.push(p); return p }
  try {
    const app = file('r-app'), n = file('n')
    assert.match(checkD1({approved: APPROVED, binding: 'CONTROL', configPath: app, op: 'migrate', env, gate: 'g2c', rehearsal: REH}).command, /^wrangler d1 migrations apply tenorlock-control-rehearsal --remote/)
    assert.throws(() => checkD1({approved: APPROVED, binding: 'CONTROL', configPath: n, op: 'execute', env, gate: 'g2c', rehearsal: REH}), /does not lint as r-app/, 'a staging config for a rehearsal database')
    assert.throws(() => checkD1({approved: APPROVED, binding: 'CONTROL', configPath: app, op: 'execute', env, gate: 'g2c'}), /does not lint as n/, 'a rehearsal config for a staging database')
    assert.match(checkDeploy({approved: APPROVED, kind: 'r-app', configPath: app, env, gate: 'g2c', rehearsal: REH}).command, /--secrets-file "\$SECRETS"$/)
    assert.throws(() => checkDeploy({approved: APPROVED, kind: 'r-app', configPath: app, env, gate: 'g2b', rehearsal: REH}), /g2c only/)
    for (const kind of ['r-recovery', 'r-checkpoint', 'checkpoint-signed'])
      assert.match(checkDeploy({approved: APPROVED, kind, configPath: file(kind), env, gate: 'g2c', rehearsal: REH}).command, /^wrangler deploy -c \S+$/, kind)
    assert.throws(() => checkDeploy({approved: APPROVED, kind: 'r-recovery', configPath: app, env, gate: 'g2c', rehearsal: REH}), /does not lint as r-recovery/)
  } finally { for (const f of files) rmSync(f, {force: true}) }
})
