// Observation ages read in plain units instead of raw seconds. The figure is the API's whole number of seconds,
// written without rounding up; seconds stay visible below an hour, where the 60 s and 15 minute freshness limits sit;
// timestamps keep their UTC form; a missing or negative age is written as such. Presentation only: no timer.
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { durationText, formatInstant } from '../app/src/lib/display.ts'
import { explain } from '../app/src/lib/explain.ts'

const src = path => readFileSync(new URL(`../app/src/${path}`, import.meta.url), 'utf8')

test('G1. ages in readable units, exact below an hour', () => {
  const cases = [[0, '0 s'], [59, '59 s'], [60, '1 min'], [61, '1 min 1 s'], [563, '9 min 23 s'], [900, '15 min'], [901, '15 min 1 s'],
    [3599, '59 min 59 s'], [3600, '1 h 0 min'], [3725, '1 h 2 min'], [86_399, '23 h 59 min'], [86_400, '1 d 0 h'], [273_600, '3 d 4 h']]
  for (const [s, text] of cases) assert.equal(durationText(s), text, String(s))
})

test('G2. a missing, malformed or negative age is never written as a number of seconds old', () => {
  assert.equal(durationText(null), 'unknown')
  assert.equal(durationText(undefined), 'unknown')
  assert.equal(durationText(12.5), 'unknown', 'a fraction is not the API\'s whole seconds, so it is not guessed')
  assert.equal(durationText(-4), '4 s ahead of the clock')
})

test('G3. either side of the freshness limits reads correctly', () => {
  assert.doesNotMatch(durationText(901), /^15 min$/, 'a stale age (over 15 minutes) never reads as exactly 15 minutes')
  assert.doesNotMatch(durationText(61), /^1 min$/, 'an aging age (over 60 s) never reads as exactly a minute')
})

test('G4. Coverage and Explain use it; timestamps stay in UTC', () => {
  assert.match(src('views/CoverageView.vue'), /<td>\{\{ durationText\(f\.observation_age_seconds\) \}\}<\/td>/)
  assert.doesNotMatch(src('views/CoverageView.vue'), /observation_age_seconds \+ ' s'/)
  const facts = Object.fromEntries(explain({
    asset_id: 'eip155:46630/slip44:60', reliability: 'indeterminate', reasons: ['balance_stale'], freshness: 'stale', observation_age_seconds: 1_000,
    as_of: '2026-12-21T09:00:05Z', observation: null, included: [], excluded: [], coverage_detail: {included_count: 0, pending_conflicts: 0, register_reviewed_at: null},
    warnings: [], last_known: {balance: '1', block_number: 7, age_seconds: 4_000}, balance: null, obligations: '0', reserve: '0', available: null,
    proposal: null, arithmetic_result: null, remaining: null, shortfall: null, notice: 'n', execution_authorized: false
  }, {}).facts.map(f => [f.term, f.detail]))
  assert.match(facts.Freshness, /Age 16 min 40 s at 21 Dec 2026, 09:00 UTC\./)
  assert.match(facts['Last good reading'], /1 h 6 min old\./)
  assert.equal(formatInstant('2026-12-21T09:00:05Z'), '21 Dec 2026, 09:00 UTC')
})

test('G5. no timer or polling was added for ages', () => {
  for (const f of ['lib/display.ts', 'views/CoverageView.vue', 'lib/explain.ts']) assert.doesNotMatch(src(f), /setInterval|setTimeout|requestAnimationFrame/, f)
})
