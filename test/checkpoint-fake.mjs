// The recovery checkpoint for the offline tests: the real CheckpointCore (src/checkpoint/core.ts) on node:sqlite,
// behind two surfaces shaped like the Worker's entrypoints: `gate`, the app's AppGate binding, with exactly
// APP_METHODS, and `admin`, the recovery Workflow's RecoveryAdmin binding, with exactly ADMIN_METHODS. Results are
// structured-cloned as Durable Object RPC would. Administrative calls go through the same verification as the
// Worker (admit, then the core's checks) with a disposable owner key made for this test run only. `access` pairs
// `admin` with that owner's authorizer, as the recovery steps expect. `faults` makes the whole object unreachable,
// or single methods fail. Not a test file.
import { DatabaseSync } from 'node:sqlite'
import { generateKeyPairSync } from 'node:crypto'
import { CheckpointCore } from '../src/checkpoint/core.ts'
import { APP_METHODS, ADMIN_METHODS } from '../src/checkpoint/surface.ts'
import { admit, claimsFor, sign } from '../src/checkpoint/authz.ts'

export const TEST_SCOPE = Object.freeze({env: 'rehearsal', checkpoint: 'tenorlock-checkpoint-test'})

// A disposable Ed25519 key pair for one process: never written anywhere.
export function testOwner(scope = TEST_SCOPE) {
  const {privateKey, publicKey} = generateKeyPairSync('ed25519')
  const pub = publicKey.export({format: 'jwk'}).x
  const key = privateKey.toCryptoKey({name: 'Ed25519'}, false, ['sign'])
  return {
    publicKey: pub, scope,
    // Signs exactly the request, valid from `now` for `lifetimeMs`. `override` changes claims after they are built.
    async token(request, now, {lifetimeMs, override = {}} = {}) { return sign(key, {...claimsFor(scope, request, now, lifetimeMs), ...override}) },
    authorizer(clock) { return request => this.token(request, clock()) }
  }
}

export function fakeCheckpoint(clock, path = ':memory:', {owner = testOwner(), scope = TEST_SCOPE} = {}) {
  const db = new DatabaseSync(path)
  const sql = (query, ...params) => {
    const st = db.prepare(query)
    return /^\s*SELECT/i.test(query) ? st.all(...params) : (st.run(...params), [])
  }
  const core = new CheckpointCore(sql)
  const faults = {down: false, fail: new Set(), after: null}
  const calls = []
  const wrap = (name, fn) => async (...args) => {
    calls.push(name)
    if (faults.down || faults.fail.has(name)) throw new Error('Durable Object unreachable')
    const result = structuredClone(await fn(...args))
    if (faults.after === name) { faults.after = null; throw new Error('Durable Object reset after the call') }   // applied, but the reply is lost
    return result
  }
  // As the Worker does: verify the token's signature, then the core checks it with the change, atomically.
  const signed = run => async (...args) => { const token = args.pop(); const a = await admit(token, owner.publicKey); return run(a, ...args) }
  const stub = {
    read: wrap('read', () => core.read()),
    init: wrap('init', () => core.init(clock())),
    recreate: wrap('recreate', signed((a, epoch) => core.recreate(epoch, clock(), a, scope))),
    begin: wrap('begin', (intent, epoch) => core.begin(intent, epoch, clock())),
    commit: wrap('commit', id => core.commit(id, clock())),
    abort: wrap('abort', id => core.abort(id, clock())),
    resolve: wrap('resolve', signed((a, id, outcome) => core.resolve(id, outcome, clock(), a, scope))),
    suspend: wrap('suspend', signed((a, epoch, reason) => core.suspend(epoch, reason, clock(), a, scope))),
    reopen: wrap('reopen', signed((a, epoch, seq, head, reason) => core.reopen(epoch, seq, head, reason, clock(), a, scope))),
    transitions: wrap('transitions', () => core.transitions())
  }
  const surface = methods => Object.freeze(Object.fromEntries(methods.map(m => [m, stub[m]])))
  const admin = surface(ADMIN_METHODS)
  const authorize = owner.authorizer(clock)
  return {gate: surface(APP_METHODS), admin, access: {admin, authorize}, authorize, owner, stub, core, db, faults, calls}
}
