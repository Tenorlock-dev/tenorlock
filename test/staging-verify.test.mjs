// The P8 G1 operation guard (scripts/staging-verify.mjs) and the approved mapping loader
// (scripts/staging-approved.mjs). Synthetic values only: no account, no network.
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync, readFileSync, chmodSync, symlinkSync, mkdirSync, rmSync, statSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'
import { publicResources } from '../scripts/deploy-lint.mjs'
import { render } from '../scripts/render-staging.mjs'
import { loadApproved, saveApproved } from '../scripts/staging-approved.mjs'
import { checkCreate, capture, checkD1, checkDeploy } from '../scripts/staging-verify.mjs'

const ROOT = new URL('..', import.meta.url).pathname.replace(/\/$/, '')
const ACCOUNT = '0123456789abcdef0123456789abcdef'
const L_ID = '11111111-2222-4333-8444-555555555555', C_ID = '66666666-7777-4888-9999-aaaaaaaaaaaa'
const APPROVED = {version: 1, account_id: ACCOUNT, staging_host: 'staging.synthetic.example',
  d1: {LEDGER: {name: 'tenorlock-ledger-staging', id: L_ID}, CONTROL: {name: 'tenorlock-control-staging', id: C_ID}}}
const PRE = {...APPROVED, d1: {LEDGER: {...APPROVED.d1.LEDGER, id: null}, CONTROL: {...APPROVED.d1.CONTROL, id: null}}}
const VALUES = {STAGING_HOST: 'staging.synthetic.example', TEAM: 'synthetic-team', ACCESS_AUD: 'a'.repeat(64), LEDGER_DB_ID: L_ID, CONTROL_DB_ID: C_ID, CONTROL_EPOCH: '1'}
const ENV = {CLOUDFLARE_ACCOUNT_ID: ACCOUNT}
const PUB = publicResources()
const clone = o => JSON.parse(JSON.stringify(o))

// A rendered config written as render-staging.mjs writes it: under .wrangler/staging/, mode 600.
let serial = 0
const written = []
test.after(() => { for (const f of written) rmSync(f, {force: true}) })
function renderedFile(kind, values = VALUES) {
  const path = join(ROOT, `.wrangler/staging/sv-${process.pid}-${serial++}-${kind}.jsonc`)
  mkdirSync(join(ROOT, '.wrangler/staging'), {recursive: true})
  writeFileSync(path, JSON.stringify(render(kind, values, path)), {mode: 0o600})
  written.push(path)
  return path
}
const creationOutput = (name, id) => `✅ Successfully created DB '${name}' in region WEUR\nCreated your new D1 database.\n\n` +
  `To access your new D1 Database in your Worker, add the following snippet to your configuration file:\n` +
  JSON.stringify({d1_databases: [{binding: name.replace(/-/g, '_'), database_name: name, database_id: id}]}, null, 2) + '\n'
const privateDir = () => mkdtempSync(join(tmpdir(), 'tlk-sv-'))

test('SV1. the mapping file: absolute, outside the repository, a regular owner-only file, well formed', () => {
  const dir = privateDir(), file = join(dir, 'approved.json')
  writeFileSync(file, JSON.stringify(APPROVED), {mode: 0o600})
  assert.deepEqual(loadApproved(file), APPROVED)
  assert.throws(() => loadApproved('approved.json'), /absolute path/)
  assert.throws(() => loadApproved(join(ROOT, 'deploy/approved.json')), /inside the repository/)
  assert.throws(() => loadApproved(join(dir, 'missing.json')), /missing or unreadable/)
  chmodSync(file, 0o644)
  assert.throws(() => loadApproved(file), /mode 600/)
  chmodSync(file, 0o600)
  const link = join(dir, 'link.json'); symlinkSync(file, link)
  assert.throws(() => loadApproved(link), /regular file/)
  writeFileSync(join(dir, 'bad.json'), '{"version": 1,', {mode: 0o600})
  assert.throws(() => loadApproved(join(dir, 'bad.json')), /malformed/)
  writeFileSync(join(dir, 'pub.json'), JSON.stringify({...APPROVED, staging_host: [...PUB.hosts][0]}), {mode: 0o600})
  assert.throws(() => loadApproved(join(dir, 'pub.json')), /planned production hostname/)
})

test('SV2. the account must be set explicitly and be the approved one, for every check', () => {
  const n = renderedFile('n')
  for (const env of [{}, {CLOUDFLARE_ACCOUNT_ID: 'f'.repeat(32)}]) {
    assert.throws(() => checkCreate({approved: PRE, binding: 'LEDGER', env}), /CLOUDFLARE_ACCOUNT_ID/)
    assert.throws(() => checkD1({approved: APPROVED, binding: 'LEDGER', configPath: n, op: 'migrate', env}), /CLOUDFLARE_ACCOUNT_ID/)
    assert.throws(() => checkDeploy({approved: APPROVED, kind: 'n', configPath: n, env}), /CLOUDFLARE_ACCOUNT_ID/)
  }
})

test('SV3. pre-creation: only an approved, not yet recorded database; the command never touches a config', () => {
  const r = checkCreate({approved: PRE, binding: 'LEDGER', env: ENV})
  assert.equal(r.command, 'wrangler d1 create tenorlock-ledger-staging --update-config=false')
  assert.match(r.note, /empty folder/)
  assert.throws(() => checkCreate({approved: APPROVED, binding: 'LEDGER', env: ENV}), /never create it again/)
  assert.throws(() => checkCreate({approved: PRE, binding: 'DB', env: ENV}), /LEDGER or CONTROL/)
})

test('SV4. capture: exactly the approved name and one new ID, straight from the creation output', () => {
  const next = capture({approved: PRE, binding: 'LEDGER', output: creationOutput('tenorlock-ledger-staging', L_ID), pub: PUB})
  assert.equal(next.d1.LEDGER.id, L_ID)
  assert.equal(next.d1.CONTROL.id, null)
  assert.equal(PRE.d1.LEDGER.id, null, 'the input mapping is not modified')
  const refusals = [
    [PRE, 'LEDGER', creationOutput('tenorlock-control-staging', L_ID), /not for tenorlock-ledger-staging/],
    [PRE, 'LEDGER', creationOutput('tenorlock-ledger-staging', L_ID) + creationOutput('tenorlock-ledger-staging', C_ID), /exactly one/],
    [PRE, 'LEDGER', 'Error: something failed', /exactly one/],
    [PRE, 'LEDGER', creationOutput('tenorlock-ledger-staging', C_ID.toUpperCase()), /lowercase UUID/],
    [PRE, 'LEDGER', creationOutput('tenorlock-ledger-staging', [...PUB.ids][0]), /public website/],
    [{...PRE, d1: {...PRE.d1, CONTROL: {...PRE.d1.CONTROL, id: L_ID}}}, 'LEDGER', creationOutput('tenorlock-ledger-staging', L_ID), /other database/],
    [APPROVED, 'LEDGER', creationOutput('tenorlock-ledger-staging', C_ID), /never overwritten/]
  ]
  for (const [approved, binding, output, expected] of refusals) assert.throws(() => capture({approved, binding, output, pub: PUB}), expected)
})

test('SV5. capture through the CLI writes the mapping atomically, owner-only, and prints no ID', () => {
  const dir = privateDir(), file = join(dir, 'approved.json')
  writeFileSync(file, JSON.stringify(PRE), {mode: 0o600})
  const run = (binding, output) => execFileSync(process.execPath, [join(ROOT, 'scripts/staging-verify.mjs'), 'capture', '--binding', binding],
    {env: {...process.env, TLK_APPROVED: file}, input: output, encoding: 'utf8', stdio: 'pipe'})
  const printed = run('LEDGER', creationOutput('tenorlock-ledger-staging', L_ID))
  assert.match(printed, /captured the LEDGER ID/)
  assert.ok(!printed.includes(L_ID), 'the ID is not printed')
  assert.equal(JSON.parse(readFileSync(file, 'utf8')).d1.LEDGER.id, L_ID)
  assert.equal(statSync(file).mode & 0o777, 0o600)
  assert.deepEqual(readdirSync(dir), ['approved.json'], 'no temporary file is left')
  let failed = ''
  try { run('LEDGER', creationOutput('tenorlock-ledger-staging', C_ID)) } catch (e) { failed = e.stderr }
  assert.match(failed, /never overwritten/)
  assert.equal(JSON.parse(readFileSync(file, 'utf8')).d1.LEDGER.id, L_ID, 'a refused capture leaves the file unchanged')
  assert.throws(() => saveApproved(file, {...APPROVED, staging_host: 'Bad Host'}), /staging_host/)
})

test('SV6. before a migration or write: explicit rendered config, approved name, ID and migrations folder', () => {
  const n = renderedFile('n')
  assert.equal(checkD1({approved: APPROVED, binding: 'LEDGER', configPath: n, op: 'migrate', env: ENV}).command,
    `wrangler d1 migrations apply tenorlock-ledger-staging --remote -c ${n}`)
  assert.match(checkD1({approved: APPROVED, binding: 'CONTROL', configPath: n, op: 'execute', env: ENV}).command, /^wrangler d1 execute tenorlock-control-staging --remote -c /)
  const unrelated = '99999999-8888-4777-8666-555555555555'
  const refusals = [
    [{approved: PRE, binding: 'LEDGER', configPath: n, op: 'migrate'}, /no recorded ID yet/],
    [{approved: APPROVED, binding: 'LEDGER', configPath: undefined, op: 'migrate'}, /--config is required/],
    [{approved: APPROVED, binding: 'LEDGER', configPath: join(ROOT, 'wrangler.app.jsonc'), op: 'migrate'}, /under .wrangler\/staging/],
    [{approved: APPROVED, binding: 'LEDGER', configPath: n, op: 'drop'}, /migrate or execute/],
    [{approved: APPROVED, binding: 'LEDGER', configPath: renderedFile('n', {...VALUES, LEDGER_DB_ID: C_ID, CONTROL_DB_ID: L_ID}), op: 'migrate'}, /does not lint/],
    [{approved: APPROVED, binding: 'CONTROL', configPath: renderedFile('n', {...VALUES, CONTROL_DB_ID: unrelated}), op: 'execute'}, /does not lint/],
    [{approved: APPROVED, binding: 'LEDGER', configPath: renderedFile('c0-routed'), op: 'migrate'}, /does not lint/]
  ]
  for (const [args, expected] of refusals) assert.throws(() => checkD1({...args, env: ENV}), expected)
  // A config whose migrations folder points elsewhere, and one that is not owner-only.
  const moved = renderedFile('n'); const c = JSON.parse(readFileSync(moved, 'utf8'))
  c.d1_databases[0].migrations_dir = c.d1_databases[0].migrations_dir.replace('migrations-ledger', 'migrations')
  writeFileSync(moved, JSON.stringify(c))
  assert.throws(() => checkD1({approved: APPROVED, binding: 'LEDGER', configPath: moved, op: 'migrate', env: ENV}), /migrations_dir/)
  // One that passes the lint (the folder name is right) but is another copy, outside this repository.
  const elsewhere = renderedFile('n'); const e = JSON.parse(readFileSync(elsewhere, 'utf8'))
  e.d1_databases[0].migrations_dir = join(privateDir(), 'migrations-ledger')
  writeFileSync(elsewhere, JSON.stringify(e))
  assert.throws(() => checkD1({approved: APPROVED, binding: 'LEDGER', configPath: elsewhere, op: 'migrate', env: ENV}), /in this repository/)
  const open = renderedFile('n'); chmodSync(open, 0o644)
  assert.throws(() => checkD1({approved: APPROVED, binding: 'LEDGER', configPath: open, op: 'migrate', env: ENV}), /mode 600/)
})

test('SV7. before a deploy: the config lints as the stated kind against the mapping and names that Worker', () => {
  for (const kind of ['c0', 'c0-routed', 'checkpoint', 'n']) {
    const r = checkDeploy({approved: APPROVED, kind, configPath: renderedFile(kind), env: ENV})
    assert.match(r.command, /^wrangler deploy -c /, kind)
    assert.equal(r.command.includes('--secrets-file'), kind === 'n', kind)
  }
  assert.throws(() => checkDeploy({approved: APPROVED, kind: 'n', configPath: renderedFile('c0-routed'), env: ENV}), /does not lint as n/)
  assert.throws(() => checkDeploy({approved: APPROVED, kind: 'n-rpc', configPath: renderedFile('n'), env: ENV}), /--kind n-rpc is allowed for --gate g2b only/)
  assert.throws(() => checkDeploy({approved: APPROVED, kind: 'n-rpc', configPath: renderedFile('n'), env: ENV, gate: 'g2b'}), /does not lint as n-rpc/)
  assert.throws(() => checkDeploy({approved: {...APPROVED, staging_host: 'other.synthetic.example'}, kind: 'c0-routed', configPath: renderedFile('c0-routed'), env: ENV}), /approved staging hostname/)
  const renamed = renderedFile('checkpoint'); const c = JSON.parse(readFileSync(renamed, 'utf8')); c.name = 'tenorlock-app'
  writeFileSync(renamed, JSON.stringify(c))
  assert.throws(() => checkDeploy({approved: APPROVED, kind: 'checkpoint', configPath: renamed, env: ENV}), /does not lint|must deploy/)
})

test('SV8. the CLI refuses without a mapping and prints no ID or account on success', () => {
  const dir = privateDir(), file = join(dir, 'approved.json')
  writeFileSync(file, JSON.stringify(APPROVED), {mode: 0o600})
  const n = renderedFile('n')
  const cli = (args, env) => execFileSync(process.execPath, [join(ROOT, 'scripts/staging-verify.mjs'), ...args], {env: {...process.env, ...env}, encoding: 'utf8', stdio: 'pipe'})
  let failed = ''
  try { cli(['deploy', '--kind', 'n', '--config', n], {TLK_APPROVED: '', CLOUDFLARE_ACCOUNT_ID: ACCOUNT}) } catch (e) { failed = e.stderr }
  assert.match(failed, /TLK_APPROVED is not set/)
  const out = cli(['d1', '--binding', 'LEDGER', '--config', n, '--op', 'migrate'], {TLK_APPROVED: file, CLOUDFLARE_ACCOUNT_ID: ACCOUNT})
  assert.match(out, /verify: pass \(d1\)/)
  for (const v of [ACCOUNT, L_ID, C_ID]) assert.ok(!out.includes(v), 'no identifier printed')
  rmSync(dir, {recursive: true, force: true})
})

test('SV9. n-rpc, the chain-read build: G2b only, the approved endpoint only, no secrets file', () => {
  const rpc = renderedFile('n-rpc')
  const r = checkDeploy({approved: APPROVED, kind: 'n-rpc', configPath: rpc, env: ENV, gate: 'g2b'})
  assert.equal(r.command, `wrangler deploy -c ${rpc}`)
  for (const gate of ['g1', 'g2a', 'g2c']) assert.throws(() => checkDeploy({approved: APPROVED, kind: 'n-rpc', configPath: rpc, env: ENV, gate}), /g2b only/, gate)
  const other = renderedFile('n-rpc'); const c = JSON.parse(readFileSync(other, 'utf8')); c.vars.CHAIN_RPC_URL = 'https://rpc.other.synthetic.example'
  writeFileSync(other, JSON.stringify(c))
  assert.throws(() => checkDeploy({approved: APPROVED, kind: 'n-rpc', configPath: other, env: ENV, gate: 'g2b'}), /approved public testnet endpoint/)
  assert.throws(() => checkDeploy({approved: APPROVED, kind: 'n', configPath: rpc, env: ENV, gate: 'g2b'}), /does not lint as n/)
  assert.throws(() => checkDeploy({approved: APPROVED, kind: 'n-rpc', configPath: rpc, env: {}, gate: 'g2b'}), /CLOUDFLARE_ACCOUNT_ID/)
})
