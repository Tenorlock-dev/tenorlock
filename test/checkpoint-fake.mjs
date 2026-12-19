// The recovery checkpoint for the offline tests: the real CheckpointCore (src/checkpoint/core.ts) on node:sqlite,
// behind two surfaces shaped like the Worker's entrypoints (D35): `gate`, the app's AppGate binding, with exactly
// APP_METHODS, and `admin`, the recovery Worker's RecoveryAdmin binding, with exactly ADMIN_METHODS. Results are structured-cloned
// as Durable Object RPC would. `faults` makes the whole object unreachable, or single methods fail. Not a test file.
import { DatabaseSync } from 'node:sqlite'
import { CheckpointCore } from '../src/checkpoint/core.ts'
import { APP_METHODS, ADMIN_METHODS } from '../src/checkpoint/surface.ts'

export function fakeCheckpoint(clock, path = ':memory:') {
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
    const result = structuredClone(fn(...args))
    if (faults.after === name) { faults.after = null; throw new Error('Durable Object reset after the call') }   // applied, but the reply is lost
    return result
  }
  const stub = {
    read: wrap('read', () => core.read()),
    init: wrap('init', () => core.init(clock())),
    recreate: wrap('recreate', epoch => core.recreate(epoch, clock())),
    begin: wrap('begin', (intent, epoch) => core.begin(intent, epoch, clock())),
    commit: wrap('commit', id => core.commit(id, clock())),
    abort: wrap('abort', id => core.abort(id, clock())),
    resolve: wrap('resolve', (id, outcome) => core.resolve(id, outcome, clock())),
    suspend: wrap('suspend', (epoch, reason) => core.suspend(epoch, reason, clock())),
    reopen: wrap('reopen', (epoch, seq, head, reason) => core.reopen(epoch, seq, head, reason, clock())),
    transitions: wrap('transitions', () => core.transitions())
  }
  const surface = methods => Object.freeze(Object.fromEntries(methods.map(m => [m, stub[m]])))
  return {gate: surface(APP_METHODS), admin: surface(ADMIN_METHODS), stub, core, db, faults, calls}
}
