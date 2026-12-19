// The G1 operation guard, used unchanged before each G2a binding write (package 4.3): `staging-verify.mjs d1
// --binding LEDGER --op execute --gate g2a` against the rendered n, run from the G1 checkout. Synthetic values only:
// no account, no network.
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync, mkdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'
import { render } from '../scripts/render-staging.mjs'
import { checkD1 } from '../scripts/staging-verify.mjs'

const ROOT = new URL('..', import.meta.url).pathname.replace(/\/$/, '')
const ACCOUNT = 'fedcba9876543210fedcba9876543210'
const L_ID = '12121212-3434-4565-8787-909090909090', C_ID = 'abababab-cdcd-4efe-8f0f-121212121212'
const APPROVED = {version: 1, account_id: ACCOUNT, staging_host: 'staging.synthetic.example',
  d1: {LEDGER: {name: 'tenorlock-ledger-staging', id: L_ID}, CONTROL: {name: 'tenorlock-control-staging', id: C_ID}}}
const VALUES = {STAGING_HOST: 'staging.synthetic.example', TEAM: 'synthetic-team', ACCESS_AUD: 'b'.repeat(64), LEDGER_DB_ID: L_ID, CONTROL_DB_ID: C_ID, CONTROL_EPOCH: '1'}
const written = []
test.after(() => { for (const f of written) rmSync(f, {force: true}) })
function renderedN(values = VALUES) {
  const path = join(ROOT, `.wrangler/staging/g2a-guard-${process.pid}-${written.length}-n.jsonc`)
  mkdirSync(join(ROOT, '.wrangler/staging'), {recursive: true})
  writeFileSync(path, JSON.stringify(render('n', values, path)), {mode: 0o600})
  written.push(path)
  return path
}

test('GG1. the G2a binding write: the guard approves exactly `wrangler d1 execute tenorlock-ledger-staging --remote` for gate g2a', () => {
  const n = renderedN()
  const rel = n.slice(ROOT.length + 1)
  assert.equal(checkD1({approved: APPROVED, binding: 'LEDGER', configPath: n, op: 'execute', gate: 'g2a', env: {CLOUDFLARE_ACCOUNT_ID: ACCOUNT}}).command,
    `wrangler d1 execute tenorlock-ledger-staging --remote -c ${n}`)
  // The command line the package gives, from the checkout root, with the mapping and account in the environment.
  const dir = mkdtempSync(join(tmpdir(), 'tlk-g2a-guard-')), mapping = join(dir, 'approved.json')
  writeFileSync(mapping, JSON.stringify(APPROVED), {mode: 0o600})
  const cli = env => execFileSync('node', ['scripts/staging-verify.mjs', 'd1', '--binding', 'LEDGER', '--config', rel, '--op', 'execute', '--gate', 'g2a'],
    {cwd: ROOT, env: {PATH: process.env.PATH, TLK_APPROVED: mapping, ...env}, stdio: ['ignore', 'pipe', 'pipe']}).toString()
  const out = cli({CLOUDFLARE_ACCOUNT_ID: ACCOUNT})
  assert.match(out, /^verify: pass \(d1\)\n {2}approved command: wrangler d1 execute tenorlock-ledger-staging --remote -c /)
  assert.ok(!out.includes(L_ID) && !out.includes(ACCOUNT), 'the guard prints no ID')
  // Refusals: no account, another account, the CONTROL database, a config whose LEDGER is not the approved one.
  const refused = env => { try { cli(env); return null } catch (e) { return String(e.stderr) } }
  assert.match(refused({}), /CLOUDFLARE_ACCOUNT_ID is not set/)
  assert.match(refused({CLOUDFLARE_ACCOUNT_ID: '0'.repeat(32)}), /not the approved account/)
  const other = renderedN({...VALUES, LEDGER_DB_ID: '99999999-8888-4777-8666-555555555555'})
  assert.throws(() => checkD1({approved: APPROVED, binding: 'LEDGER', configPath: other, op: 'execute', gate: 'g2a', env: {CLOUDFLARE_ACCOUNT_ID: ACCOUNT}}), /not the approved one|does not lint/)
  rmSync(dir, {recursive: true, force: true})
})
