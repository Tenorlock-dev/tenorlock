// The owner's signing tool (scripts/recovery-authorize.mjs), with disposable keys in a private temporary folder.
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, statSync, readFileSync, chmodSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { execFileSync, spawnSync } from 'node:child_process'
import { keygen, publicKeyOf, signToken, inspect } from '../scripts/recovery-authorize.mjs'
import { admit, expectOf } from '../src/checkpoint/authz.ts'
import { fakeCheckpoint } from './checkpoint-fake.mjs'

const ROOT = new URL('..', import.meta.url).pathname
const PASS = 'disposable-test-passphrase'
const scratch = () => { const d = mkdtempSync(join(tmpdir(), 'tlk-ra-')); chmodSync(d, 0o700); return d }
const open = {state: 'open', epoch: 1, seq: 0, head: '0'.repeat(64), pending: null}

test('RA1. keys live outside the repository, in an owner-only folder, encrypted, at mode 600, never overwritten', () => {
  const d = scratch()
  assert.throws(() => keygen({dir: join(ROOT, '.wrangler/keys'), name: 'k', passphrase: PASS}), /inside the repository/)
  assert.throws(() => keygen({dir: 'relative', name: 'k', passphrase: PASS}), /absolute/)
  const loose = join(d, 'loose'); mkdirSync(loose, {mode: 0o755}); chmodSync(loose, 0o755)
  assert.throws(() => keygen({dir: loose, name: 'k', passphrase: PASS}), /mode 700/)
  assert.throws(() => keygen({dir: join(d, 'keys'), name: 'k', passphrase: 'short'}), /at least 12/)
  const {path, publicKey} = keygen({dir: join(d, 'keys'), name: 'rehearsal', passphrase: PASS, disposable: true})
  assert.match(path, /rehearsal-disposable\.key$/)
  assert.equal(statSync(path).mode & 0o777, 0o600)
  assert.equal(statSync(join(d, 'keys')).mode & 0o777, 0o700)
  assert.match(readFileSync(path, 'utf8'), /^-----BEGIN ENCRYPTED PRIVATE KEY-----/)
  assert.match(publicKey, /^[A-Za-z0-9_-]{43}$/)
  assert.throws(() => keygen({dir: join(d, 'keys'), name: 'rehearsal', passphrase: PASS, disposable: true}), /never overwritten/)
  assert.throws(() => publicKeyOf(path, 'wrong-passphrase-here'), /could not be decrypted/)
  chmodSync(path, 0o644)
  assert.throws(() => publicKeyOf(path, PASS), /mode 600/)
})

test('RA2. a signed token is accepted by a checkpoint holding the public key, for exactly that call', async () => {
  const d = scratch()
  const {path, publicKey} = keygen({dir: join(d, 'keys'), name: 'r', passphrase: PASS, disposable: true})
  let now = Date.now()
  const k = fakeCheckpoint(() => now, ':memory:', {owner: {publicKey, authorizer: () => async () => { throw new Error('unused') }}})
  k.core.init(now)
  const token = await signToken({key: path, passphrase: PASS, env: 'rehearsal', checkpoint: 'tenorlock-checkpoint-test', action: 'suspend',
    args: '{"epoch":2,"reason":"rehearsal"}', expect: JSON.stringify(expectOf(k.core.read())), minutes: 5, now})
  assert.equal((await admit(token, publicKey)).claims.action, 'suspend')
  const seen = inspect(token)
  assert.deepEqual([seen.action, seen.args, seen.env], ['suspend', {epoch: 2, reason: 'rehearsal'}, 'rehearsal'])
  assert.equal(Date.parse(seen.expires) - Date.parse(seen.issued), 5 * 60_000)
  assert.equal((await k.admin.suspend(2, 'rehearsal', token)).state, 'recovering')
  await assert.rejects(signToken({key: path, passphrase: PASS, env: 'rehearsal', checkpoint: 'c', action: 'suspend', args: {epoch: 2, reason: 'rehearsal'}, expect: open, minutes: 16}), /1 to 15/)
  await assert.rejects(signToken({key: path, passphrase: PASS, env: 'production', checkpoint: 'c', action: 'suspend', args: {}, expect: open}), /--env/)
  await assert.rejects(signToken({key: path, passphrase: PASS, env: 'staging', checkpoint: 'c', action: 'delete', args: {}, expect: open}), /--action/)
  await assert.rejects(signToken({key: path, passphrase: PASS, env: 'staging', checkpoint: 'c', action: 'suspend', args: '{', expect: open}), /not JSON/)
})

test('RA3. the command line prints the token and nothing else; refusals name no secret', () => {
  const d = scratch()
  const env = {...process.env, TLK_RECOVERY_PASSPHRASE: PASS}
  const out = execFileSync('node', ['scripts/recovery-authorize.mjs', 'keygen', '--dir', join(d, 'k'), '--name', 'cli'], {cwd: ROOT, env, encoding: 'utf8'})
  const key = join(d, 'k', 'cli-disposable.key')
  assert.match(out, /public key \(RECOVERY_PUBLIC_KEY\): [A-Za-z0-9_-]{43}\n$/)
  assert.ok(!out.includes(PASS) && !out.includes('PRIVATE KEY'))
  const r = spawnSync('node', ['scripts/recovery-authorize.mjs', 'sign', '--key', key, '--env', 'rehearsal', '--checkpoint', 'tenorlock-checkpoint-rehearsal',
    '--action', 'suspend', '--args', '{"epoch":2,"reason":"rehearsal"}', '--expect', JSON.stringify(open)], {cwd: ROOT, env, encoding: 'utf8'})
  assert.equal(r.status, 0)
  assert.match(r.stdout, /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{86}\n$/)
  assert.equal(r.stderr, '')
  const bad = spawnSync('node', ['scripts/recovery-authorize.mjs', 'sign', '--key', key, '--env', 'rehearsal', '--checkpoint', 'x', '--action', 'suspend',
    '--args', '{"epoch":2,"reason":"rehearsal"}', '--expect', JSON.stringify(open)], {cwd: ROOT, env: {...process.env, TLK_RECOVERY_PASSPHRASE: 'not-the-right-one'}, encoding: 'utf8'})
  assert.equal(bad.status, 1)
  assert.match(bad.stderr, /refused: the key could not be decrypted/)
  assert.ok(!bad.stderr.includes('not-the-right-one'))
  const h = execFileSync('node', ['scripts/recovery-authorize.mjs', 'hash', 'workspace', 'wsp_' + 'a'.repeat(32)], {cwd: ROOT, encoding: 'utf8'})
  assert.match(h, /^[0-9a-f]{64}\n$/)
})
