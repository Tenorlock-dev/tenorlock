// A step runner that behaves like the Workflows engine, for the offline tests: completed steps are remembered, an
// instance waits at waitForEvent until its event arrives, and an interruption between a step's work and its
// record makes the engine run that step again. Not a test file.
import assert from 'node:assert/strict'
import { runRecovery } from '../src/recovery/run.ts'

export class Waiting extends Error {}
export class Interrupted extends Error {}
// One Workflow instance: its remembered steps and events survive restarts, as the platform's do.
export function instance(params, id, deps) {
  const done = new Map(), events = new Map(), ran = []
  let interruptAfter = null
  const step = {
    async do(name, config, fn) {
      assert.deepEqual(config.retries, {limit: 0, delay: 0}, `${name}: no automatic retries`)
      if (done.has(name)) return structuredClone(done.get(name))
      ran.push(name)
      const out = await fn()
      if (interruptAfter === name) { interruptAfter = null; throw new Interrupted(name) }   // worked, but never recorded
      done.set(name, structuredClone(out))
      return out
    },
    async waitForEvent(name, {type}) {
      if (done.has(name)) return structuredClone(done.get(name))
      if (!events.has(type)) throw new Waiting(type)
      done.set(name, {payload: events.get(type)})
      return {payload: events.get(type)}
    }
  }
  return {
    done, ran,
    interruptAfter: name => { interruptAfter = name },
    send: (type, payload) => events.set(type, payload),
    // Runs until it waits, finishes or fails; an interruption restarts it, as the engine would.
    async run() {
      for (;;) {
        try { return {state: 'complete', output: await runRecovery(params, id, step, deps)} } catch (e) {
          if (e instanceof Waiting) return {state: 'waiting', for: e.message}
          if (e instanceof Interrupted) continue
          return {state: 'errored', error: e}
        }
      }
    }
  }
}

