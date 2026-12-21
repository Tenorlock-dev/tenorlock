// First impression and assessment hierarchy on the dashboard: a one-line statement of what the reader gets while
// setup is under way, and on Explain the financial answer first. Replaying a receipt pasted from an agent is a
// secondary disclosure below the result, and every detail of the result (the arithmetic, what it rests on, coverage
// and the notice) stays.
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { PURPOSE_TEXT } from '../app/src/lib/onboarding.ts'

const read = path => readFileSync(new URL('../app/src/' + path, import.meta.url), 'utf8')
const explain = read('views/ExplainView.vue')
const checklist = read('components/SetupChecklist.vue')
const template = explain.slice(explain.indexOf('<template>'))

test('P1. the purpose line says what the reader gets and what is not needed, in at most two short sentences', () => {
  assert.match(PURPOSE_TEXT, /balance/)
  assert.match(PURPOSE_TEXT, /obligations/)
  assert.match(PURPOSE_TEXT, /reserve/)
  assert.match(PURPOSE_TEXT, /receipt/)
  assert.match(PURPOSE_TEXT, /no keys, signatures or funds/i, 'it says up front that nothing is signed or moved')
  assert.ok(PURPOSE_TEXT.length <= 240, 'concise: ' + PURPOSE_TEXT.length)
  assert.ok(PURPOSE_TEXT.split(/\. /).length <= 2, 'at most two sentences')
  assert.doesNotMatch(PURPOSE_TEXT, /\u2014|solvent|guarantee|safe to spend|tokenized stock|\$HOOD/i, 'no claim beyond what the arithmetic shows')
})

test('P2. the setup checklist, shown while setup is under way and open on Explain, leads with the purpose line', () => {
  assert.match(checklist, /import \{[^}]*PURPOSE_TEXT[^}]*\} from '\.\.\/lib\/onboarding\.ts'/)
  const open = checklist.indexOf('</summary>'), purpose = checklist.indexOf('{{ PURPOSE_TEXT }}'), steps = checklist.indexOf('<ol')
  assert.ok(open > 0 && purpose > open && purpose < steps, 'after the summary line, before the steps')
})

test('P3. on Explain the result comes straight after the form, and the pasted-receipt replay is a disclosure below it', () => {
  const form = template.indexOf('@submit.prevent="assess"'), article = template.indexOf('<article'), end = template.indexOf('</article>')
  const disclosure = template.indexOf('<details'), receipt = template.indexOf('id="ex-receipt"')
  assert.ok(form > 0 && article > form, 'the result follows the form')
  assert.ok(!template.slice(form, article).includes('ex-receipt'), 'nothing unrelated between the form and the result')
  assert.ok(disclosure > end && receipt > disclosure, 'the replay of a pasted receipt is in a disclosure after the result')
  assert.doesNotMatch(template.slice(disclosure, template.indexOf('</details>')), /<details[^>]*\sopen\b/, 'closed by default')
  assert.match(template, /<summary[^>]*>Replay a receipt an agent received<\/summary>/)
  assert.match(template, /@submit\.prevent="replayPasted"/)
})

test('P4. the financial answer carries the most weight, names the wallet, and receives focus after Explain', () => {
  assert.match(template, /<h2 id="ex-headline" ref="headline" tabindex="-1" class="[^"]*\btext-2xl font-bold\b[^"]*">\{\{ model\.headline \}\}<\/h2>/)
  assert.match(template, /border-l-4/)
  // Each state has its own look (colours only); the section title still follows the assessment's own tone.
  for (const look of ['fits', 'short', 'uncertain', 'none']) assert.match(template, new RegExp(`'border-[^']+': model\\.look === '${look}'`))
  assert.match(template, /\{\{ model\.tone === 'unknown' \? 'Why there is no result' : 'Why this result is uncertain' \}\}/)
  assert.match(template, /walletLabel\(result\.wallet_id\)/, 'the answer says which wallet it is for')
  // Every other heading of the result stays smaller than the answer.
  for (const m of template.matchAll(/<h2(?![^>]*ex-headline)[^>]*class="([^"]*)"/g)) assert.doesNotMatch(m[1], /text-2xl|text-3xl/)
  assert.match(explain, /if \(r\) \{[^}]*result\.value = r;[^}]*\}\s*\n\s*if \(r\) await showAnswer\(\)/)
  assert.match(explain, /fromPaste\.value = true \}\s*\n\s*if \(r\) await showAnswer\(\)/, 'a pasted replay shows its answer too')
  assert.match(explain, /async function showAnswer\(\) \{ await nextTick\(\); headline\.value\?\.focus\(\); headline\.value\?\.parentElement\?\.scrollIntoView\(\{block: 'nearest'\}\) \}/,
    'scrolled as well as focused: focusing a heading that already has focus does not scroll')
})

test('P5. nothing about the result is removed: arithmetic, reliability, ownership, coverage, notice and replay all stay', () => {
  for (const text of ['How it adds up', 'Not deducted', 'What this rests on', 'Ownership unverified', 'Execution authorized', 'Reproduce this result',
    'Replay the receipt', 'model.fixes', 'model.facts', 'model.notice', 'result.reliability', 'Robinhood Chain Testnet'])
    assert.ok(template.includes(text), text)
})

test('P6. no markup injection, browser storage or em dash in the changed files', () => {
  for (const [name, text] of [['ExplainView', explain], ['SetupChecklist', checklist], ['onboarding', read('lib/onboarding.ts')]]) {
    assert.doesNotMatch(text, /v-html|innerHTML|localStorage|sessionStorage|indexedDB|document\.cookie/, name)
    assert.doesNotMatch(text, /\u2014/, name)
  }
})
