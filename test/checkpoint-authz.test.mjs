// Owner-signed authorizations for the checkpoint's administrative operations (src/checkpoint/authz.ts), checked
// through the same path as the Worker: admit (signature), then the core (scope, action, arguments, lifetime,
// expected state, nonce) atomically with the change. Disposable keys only; nothing leaves the process.
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fakeCheckpoint, testOwner, TEST_SCOPE } from './checkpoint-fake.mjs'
import { expectOf, admit, MAX_LIFETIME_MS, canonical, scopeOf, AuthRefused } from '../src/checkpoint/authz.ts'
import { suspendCheckpoint } from '../src/app/recovery.ts'

const T = 1_766_200_000_000
function setup(opts) {
  let now = T
  const k = fakeCheckpoint(() => now, ':memory:', opts)
  k.core.init(now)
  return {k, clock: () => now, advance: ms => { now += ms }}
}
const tokenFor = (k, action, args, now, extra) => k.owner.token({action, args, expect: expectOf(k.core.read())}, now, extra)
const unchanged = k => { const s = structuredClone(k.core.read()); return () => assert.deepEqual(k.core.read(), s) }

test('AZ1. every administrative call without a valid owner signature is refused, whoever calls, and K is unchanged', async () => {
  const {k, clock} = setup()
  const same = unchanged(k)
  const other = testOwner()
  const good = await tokenFor(k, 'suspend', {epoch: 2, reason: 'incident'}, clock())
  const [payload] = good.split('.')
  const forged = await other.token({action: 'suspend', args: {epoch: 2, reason: 'incident'}, expect: expectOf(k.core.read())}, clock())
  for (const [label, token, code] of [
    ['none', undefined, /auth_missing/], ['empty', '', /auth_invalid|auth_missing/], ['garbage', 'x.y.z', /auth_invalid/],
    ['another key', forged, /auth_signature/], ['signature cut', payload + '.' + 'A'.repeat(86), /auth_signature/],
    ['payload changed', payload.slice(0, -2) + (payload.endsWith('A') ? 'BA' : 'AA') + '.' + good.split('.')[1], /auth_signature|auth_invalid/]
  ]) {
    // The RecoveryAdmin surface, and the class itself (a rogue Worker binding it directly): the same check.
    for (const via of [k.admin, k.stub]) await assert.rejects(via.suspend(2, 'incident', token), code, label)
  }
  for (const [m, args] of [['recreate', [3]], ['reopen', [2, 0, '0'.repeat(64), 'covered']], ['resolve', [crypto.randomUUID(), 'abort']]])
    await assert.rejects(k.admin[m](...args, undefined), /auth_missing/, m)
  same()
  assert.deepEqual(k.core.transitions().map(t => t.kind), ['init'])
})

test('AZ2. a checkpoint without its public key or scope refuses every administrative call', async () => {
  await assert.rejects(admit('a.b', undefined), /auth_unconfigured/)
  await assert.rejects(admit('a.b', 'not-a-key'), /auth_unconfigured/)
  assert.equal(scopeOf({}), null)
  assert.equal(scopeOf({RECOVERY_SCOPE: 'production', CHECKPOINT_ID: 'x'}), null, 'only staging and rehearsal exist')
  assert.deepEqual(scopeOf({RECOVERY_SCOPE: 'rehearsal', CHECKPOINT_ID: 'tenorlock-checkpoint-rehearsal'}), {env: 'rehearsal', checkpoint: 'tenorlock-checkpoint-rehearsal'})
  let now = T
  const owner = testOwner()
  const k = fakeCheckpoint(() => now, ':memory:', {owner, scope: null})
  k.core.init(now)
  await assert.rejects(k.admin.suspend(2, 'incident', await owner.token({action: 'suspend', args: {epoch: 2, reason: 'incident'}, expect: expectOf(k.core.read())}, now)), /auth_unconfigured/)
  assert.equal(k.core.read().state, 'open')
})

test('AZ3. cross-environment: a token for another environment or another checkpoint is refused', async () => {
  for (const scope of [{env: 'staging', checkpoint: TEST_SCOPE.checkpoint}, {env: TEST_SCOPE.env, checkpoint: 'tenorlock-checkpoint'}]) {
    const owner = testOwner(scope)
    let now = T
    const k = fakeCheckpoint(() => now, ':memory:', {owner, scope: TEST_SCOPE})   // same key, other scope in the token
    k.core.init(now)
    const token = await owner.token({action: 'suspend', args: {epoch: 2, reason: 'rehearsal'}, expect: expectOf(k.core.read())}, now)
    await assert.rejects(k.admin.suspend(2, 'rehearsal', token), /auth_scope/, JSON.stringify(scope))
    assert.equal(k.core.read().state, 'open')
  }
})

test('AZ4. a token authorizes one action with exactly its arguments', async () => {
  const {k, clock} = setup()
  const same = unchanged(k)
  const token = await tokenFor(k, 'suspend', {epoch: 2, reason: 'incident'}, clock())
  await assert.rejects(k.admin.suspend(3, 'incident', token), /auth_action/, 'another epoch')
  await assert.rejects(k.admin.suspend(2, 'restore', token), /auth_action/, 'another reason')
  await assert.rejects(k.admin.reopen(2, 0, '0'.repeat(64), 'covered', token), /auth_action/, 'another action')
  await assert.rejects(k.admin.recreate(2, token), /auth_action/)
  same()
  assert.equal((await k.admin.suspend(2, 'incident', token)).state, 'recovering', 'and the right call is accepted')
})

test('AZ5. a token is bound to the state it expects: any change to K in between makes it useless', async () => {
  const {k, clock} = setup()
  const token = await tokenFor(k, 'suspend', {epoch: 2, reason: 'incident'}, clock())
  // The app announces and confirms a narrowing change: K's position moves.
  const head = 'a'.repeat(64), id = crypto.randomUUID()
  await k.gate.begin({id, base_seq: 0, base_head: '0'.repeat(64), target_seq: 1, target_head: head}, 1)
  await assert.rejects(k.admin.suspend(2, 'incident', token), /auth_state/, 'a change in flight')
  await k.gate.commit(id)
  await assert.rejects(k.admin.suspend(2, 'incident', token), /auth_state/, 'a new position')
  assert.equal(k.core.read().state, 'open')
  // A reopen token minted for one chain position cannot reopen at another, and a recreate token needs K missing.
  await k.admin.suspend(2, 'incident', await tokenFor(k, 'suspend', {epoch: 2, reason: 'incident'}, clock()))
  await assert.rejects(k.admin.recreate(2, await k.owner.token({action: 'recreate', args: {epoch: 2}, expect: {state: 'missing'}}, clock())), /auth_state/)
})

test('AZ6. lifetime: at most 15 minutes, not before it was issued, never after it expires', async () => {
  const {k, clock, advance} = setup()
  const args = {epoch: 2, reason: 'incident'}
  await assert.rejects(k.admin.suspend(2, 'incident', await tokenFor(k, 'suspend', args, clock(), {override: {not_after: clock() + MAX_LIFETIME_MS + 1}})), /auth_lifetime/)
  await assert.rejects(k.admin.suspend(2, 'incident', await tokenFor(k, 'suspend', args, clock() + 5 * 60_000)), /auth_not_yet_valid/)
  const t = await tokenFor(k, 'suspend', args, clock(), {lifetimeMs: 60_000})
  advance(60_000)
  await assert.rejects(k.admin.suspend(2, 'incident', t), /auth_expired/)
  await assert.rejects(k.owner.token({action: 'suspend', args, expect: expectOf(k.core.read())}, clock(), {lifetimeMs: MAX_LIFETIME_MS + 1}), /15 minutes/, 'the signer refuses too')
  assert.equal(k.core.read().state, 'open')
})

test('AZ7. single use: a nonce is accepted once; the same token again changes nothing, even much later', async () => {
  const {k, clock, advance} = setup()
  const suspend = await tokenFor(k, 'suspend', {epoch: 2, reason: 'incident'}, clock())
  assert.equal((await k.admin.suspend(2, 'incident', suspend)).state, 'recovering')
  const reopen = await tokenFor(k, 'reopen', {epoch: 2, seq: 0, head: '0'.repeat(64), reason: 'covered'}, clock())
  assert.equal((await k.admin.reopen(2, 0, '0'.repeat(64), 'covered', reopen)).state, 'open')
  // Replaying the suspend token after K reopened: reported as a replay, K stays open (the action is not repeated).
  const replay = await k.admin.suspend(2, 'incident', suspend)
  assert.equal(replay.replayed, true)
  assert.equal(k.core.read().state, 'open')
  advance(MAX_LIFETIME_MS * 4)
  assert.equal((await k.admin.reopen(2, 0, '0'.repeat(64), 'covered', reopen)).replayed, true, 'a spent token stays a no-op after it expires')
  // A different token reusing a spent nonce is refused outright.
  const [, sig] = suspend.split('.')
  const claims = JSON.parse(Buffer.from(suspend.split('.')[0], 'base64url').toString())
  const again = await k.owner.token({action: 'suspend', args: {epoch: 3, reason: 'incident'}, expect: expectOf(k.core.read())}, clock(), {override: {nonce: claims.nonce}})
  await assert.rejects(k.admin.suspend(3, 'incident', again), /auth_nonce/)
  void sig
  assert.deepEqual(k.core.transitions().map(t => t.kind), ['init', 'suspend', 'reopen'])
})

test('AZ8. a delivery that applied but lost its reply is never applied twice', async () => {
  const {k, clock} = setup()
  const access = {admin: k.admin, authorize: k.authorize}
  k.faults.after = 'suspend'
  await assert.rejects(suspendCheckpoint(access, '2', 'incident'), /reset after the call/)
  assert.equal(k.core.read().state, 'recovering', 'it was applied')
  // The step is run again: K is already recovering at this epoch, so nothing is sent.
  const calls = k.calls.length
  await suspendCheckpoint(access, '2', 'incident')
  assert.deepEqual(k.calls.slice(calls), ['read'])
  // The very same token delivered twice (a duplicated message): one transition only.
  const {k: k2} = setup()
  const t = await tokenFor(k2, 'suspend', {epoch: 2, reason: 'incident'}, clock())
  await Promise.all([k2.admin.suspend(2, 'incident', t), k2.admin.suspend(2, 'incident', t)])
  assert.deepEqual(k2.core.transitions().map(x => x.kind), ['init', 'suspend'])
})

test('AZ9. K stores no token, signature or claim: only the nonce and a digest', async () => {
  const {k, clock} = setup()
  const t = await tokenFor(k, 'suspend', {epoch: 2, reason: 'incident'}, clock())
  await k.admin.suspend(2, 'incident', t)
  const cols = k.db.prepare('PRAGMA table_info(used_nonces)').all().map(c => c.name)
  assert.deepEqual(cols, ['nonce', 'digest', 'action', 'at'])
  const dump = JSON.stringify(['k', 'transitions', 'used_nonces'].map(tb => k.db.prepare(`SELECT * FROM ${tb}`).all()))
  for (const part of t.split('.')) assert.ok(!dump.includes(part.slice(0, 24)), 'no part of the token is stored')
  assert.equal(canonical({b: 1, a: [2, {d: 1, c: 2}]}), '{"a":[2,{"c":2,"d":1}],"b":1}')
})

test('AZ10. the Worker verifies inside the Durable Object, and the app path needs no token', () => {
  const src = readFileSync(new URL('../src/checkpoint/worker.ts', import.meta.url), 'utf8')
  const cls = src.slice(src.indexOf('export class Checkpoint '), src.indexOf('\n}', src.indexOf('export class Checkpoint ')))
  for (const m of ['recreate', 'resolve', 'suspend', 'reopen']) assert.match(cls, new RegExp(`async ${m}\\([^)]*token: string\\)[^\\n]*\\n?[^\\n]*admit\\(token, this\\.env\\.RECOVERY_PUBLIC_KEY\\)`), m)
  for (const m of ['read', 'init', 'begin', 'commit', 'abort']) assert.doesNotMatch(cls.match(new RegExp(`\\n  ${m}\\([^\\n]*`))[0], /token/, m)
  assert.ok(AuthRefused.prototype instanceof Error)
})
