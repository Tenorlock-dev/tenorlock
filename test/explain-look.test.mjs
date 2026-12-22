// The Explain answer's look: a presentation value for colours only. The words (headline, section titles, the
// reliability line, the reasons) stay driven by the assessment, so restyling a state can never change what it says.
// The five states' rendered text is recorded here and must not change.
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { pathToFileURL, fileURLToPath } from 'node:url'
import { explain, lookOf } from '../app/src/lib/explain.ts'
import { VUE, without } from './packages.mjs'

// Rendering the page needs Vue. With nothing installed that test skips (test/packages.mjs).
const vueSkip = without(VUE)

const USDG = 'eip155:46630/erc20:0x0000000000000000000000000000000000000000'
const WALLET = '00000000-0000-4000-8000-000000000001'
// A synthetic assessment in the API's shape. Amounts are USDG base units (6 decimals).
function assessment(over = {}) {
  return {
    assessment_id: 'asm_1', wallet_id: WALLET, asset: 'USDG', asset_id: 'USDG', chain_id: 46630,
    reliability: 'determinate', reasons: [], warnings: [], arithmetic_result: 'fits',
    balance: '5000000000', reserve: '1000000000', available: '2500000000', proposal: null, remaining: null, shortfall: null,
    included: [{id: 'obl_1', source_ns: 'manual', source_id: 'payroll-dec', outstanding: '1500000000', category: 'payroll', due_at: '2026-12-31T23:59:59Z'}],
    excluded: [], freshness: 'current', observation_age_seconds: 12, as_of: '2026-12-21T10:00:00Z',
    observation: {block_number: '1000', block_time: '2026-12-21T09:59:48Z', observed_at: '2026-12-21T09:59:50Z', source: 'local_fixture', finality: 'final'},
    coverage_detail: {included_count: 1, pending_conflicts: 0, register_reviewed_at: null},
    last_known: null, notice: 'Operator-declared obligations only.', execution_authorized: false, replay_receipt: 'r',
    ...over
  }
}
const STATES = {
  'determinate fits': assessment({proposal: '500000000', remaining: '2000000000'}),
  'determinate shortfall': assessment({arithmetic_result: 'shortfall', proposal: '3100000000', shortfall: '600000000'}),
  'indeterminate fits': assessment({reliability: 'indeterminate', reasons: ['pending_conflicts'], freshness: 'current'}),
  'indeterminate shortfall': assessment({reliability: 'indeterminate', reasons: ['balance_stale'], arithmetic_result: 'shortfall',
    available: '-200000000', shortfall: '200000000', freshness: 'stale', observation_age_seconds: 1200}),
  unavailable: assessment({reliability: 'unavailable', reasons: ['reserve_not_configured'], arithmetic_result: null,
    reserve: null, available: null})
}

test('XL1. each state gets its own look; indeterminate and unavailable never share one, and indeterminate is never fits or short', () => {
  const looks = Object.fromEntries(Object.entries(STATES).map(([k, a]) => [k, lookOf(a)]))
  assert.deepEqual(looks, {'determinate fits': 'fits', 'determinate shortfall': 'short', 'indeterminate fits': 'uncertain',
    'indeterminate shortfall': 'uncertain', unavailable: 'none'})
  assert.equal(explain(STATES['indeterminate fits']).look, 'uncertain')
  for (const k of Object.keys(STATES)) assert.equal(explain(STATES[k]).look, looks[k])
})

test('XL2. the look feeds no text: the model\'s words are the same whatever the look', () => {
  const lib = readFileSync(new URL('../app/src/lib/explain.ts', import.meta.url), 'utf8')
  const body = lib.slice(lib.indexOf('export function explain('), lib.indexOf('// Replay:'))
  // The look is computed once and only returned: no other expression in explain() reads it.
  assert.deepEqual(body.match(/\blook\b/g), ['look', 'look'], 'computed, then returned')
  const view = readFileSync(new URL('../app/src/views/ExplainView.vue', import.meta.url), 'utf8')
  const template = view.slice(view.indexOf('<template>'))
  assert.match(template, /:class="[^"]*\bmodel\.look\b/)
  // Every reference sits inside a :class binding: removing those bindings leaves no reference at all, so no text
  // interpolation, v-if or attribute that picks words can read it.
  assert.doesNotMatch(template.replace(/:class="[^"]*"/g, ''), /\blook\b/)
  assert.doesNotMatch(template, /\{\{[^}]*\blook\b[^}]*\}\}/)
})

// The rendered text of each state's answer, recorded on the build before the visual alignment.
const BEFORE = JSON.parse(readFileSync(new URL('./fixtures/explain-text-before.json', import.meta.url), 'utf8')).states

// Compiles ExplainView for server rendering with its real setup, then sets the assessment it would have received.
async function renderExplain(dir, result) {
  const file = fileURLToPath(new URL('../app/src/views/ExplainView.vue', import.meta.url))
  const { parse, compileScript, compileTemplate } = await import('vue/compiler-sfc')
  const { descriptor } = parse(readFileSync(file, 'utf8'), {filename: file})
  const script = compileScript(descriptor, {id: 'explain', inlineTemplate: false, genDefaultAs: '__component'})
  const template = compileTemplate({source: descriptor.template.content, filename: file, id: 'explain', ssr: true,
    compilerOptions: {bindingMetadata: script.bindings}})
  const resolve = code => code.replace(/from ['"](vue(?:\/server-renderer)?)['"]/g, (_, p) => `from '${import.meta.resolve(p)}'`)
    .replace(/from '(\.\.?\/[^']+\.ts)'/g, (_, p) => `from '${pathToFileURL(join(dirname(file), p)).href}'`)
  const out = join(dir, `explain-${Math.random().toString(36).slice(2)}.ts`)
  writeFileSync(out, resolve(script.content) + '\n' + resolve(template.code) + '\n__component.ssrRender = ssrRender\nexport default __component\n')
  const component = (await import(pathToFileURL(out).href)).default
  const { createSSRApp } = await import('vue')
  const { renderToString } = await import('vue/server-renderer')
  const { state } = await import('../app/src/store.ts')
  state.wallets = [{id: WALLET, label: 'Treasury', archived_at: null}]
  const html = await renderToString(createSSRApp({...component, setup(props, ctx) {
    const bindings = component.setup(props, ctx)
    bindings.result.value = result
    return bindings
  }}))
  return html
}
const articleText = html => html.slice(html.indexOf('<article'), html.indexOf('</article>')).replace(/<!--[^]*?-->/g, '')
  .replace(/<[^>]+>/g, ' ').replace(/&#39;/g, "'").replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim()

// The one approved change: a negative amount's ASCII hyphen-minus becomes a true minus sign.
const expectedText = name => BEFORE[name].replace(/ -(?=\d)/g, ' \u2212')

test('XL3 (recorded text). only the negative Available row differs from the recorded text', () => {
  for (const name of Object.keys(STATES)) assert.equal(expectedText(name) !== BEFORE[name], name === 'indeterminate shortfall', 'only the negative Available row changes')
})

test('XL3. the five states read exactly as before the visual alignment, apart from the true minus sign', {skip: vueSkip}, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'tenorlock-explain-'))
  try {
    for (const [name, a] of Object.entries(STATES)) {
      const html = await renderExplain(dir, a)
      assert.equal(articleText(html), expectedText(name), name)
      // The breakdown bar is drawn for a determinate answer only, hidden from assistive technology, with no text.
      assert.equal(html.includes('data-bar'), name.startsWith('determinate'), name)
    }
  } finally { rmSync(dir, {recursive: true, force: true}) }
})
