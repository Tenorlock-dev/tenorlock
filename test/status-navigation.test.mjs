// The status and error lines belong to the page they were written on. Changing page clears them, so a confirmation
// from one page is never read as the outcome of something on the next. A change of unknown outcome and an unconfirmed
// deletion stay reported, because leaving a page settles neither. The live region itself stays in place, so the next
// page's messages are still announced.
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { VUE, without } from './packages.mjs'

// The tests that load the dashboard store need Vue. With nothing installed they skip (test/packages.mjs).
const vueSkip = without(VUE)

const src = path => readFileSync(new URL(`../app/src/${path}`, import.meta.url), 'utf8')
const freshStore = async tag => {
  globalThis.fetch = async () => new Response('{}', {headers: {'content-type': 'application/json'}})
  return import(`../app/src/store.ts?nav=${tag}-${Date.now()}`)
}

test('N-1. a page change clears the last confirmation and a plain error', {skip: vueSkip}, async () => {
  const store = await freshStore('a')
  store.say('Reserve saved.', 'success')
  store.state.error = 'The app could not be reached. Nothing was changed.'
  store.leavePage()
  assert.deepEqual([store.state.status, store.state.error], ['', ''])
})

test('N-2. a change of unknown outcome and an unconfirmed deletion survive a page change', {skip: vueSkip}, async () => {
  const store = await freshStore('b')
  Object.assign(store.state, {uncertain: true, uncertainText: 'The connection was lost before an answer arrived, so this change may or may not have been applied.', status: 'Saved.'})
  store.leavePage()
  assert.equal(store.state.status, '')
  assert.match(store.state.uncertainText, /may or may not have been applied/)
  assert.equal(store.state.uncertain, true)
  Object.assign(store.state, {uncertain: false, deletionUncertain: true, error: store.DELETION_UNCERTAIN})
  store.leavePage()
  assert.equal(store.state.error, store.DELETION_UNCERTAIN)
})

test('N-3. the dashboard clears page messages on every page change, before the next page is drawn', () => {
  const app = src('App.vue')
  assert.match(app, /addEventListener\('hashchange', \(\) => \{ leavePage\(\); current\.value = fromHash\(\) \}\)/)
  assert.match(app, /<div role="status" aria-live="polite"/, 'the status region stays on the page, so later messages are announced')
})
