// The dashboard's controls and outcome messages after the visual alignment: an outcome that may or may not have been
// applied is shown in the caution style, never as an error; each view has one primary action; and the smaller touch
// and layout rules. Read from the sources, as the other wiring tests do.
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { VUE_PARSER, without } from './packages.mjs'

// The template tests need Vue's parser. With nothing installed they skip (test/packages.mjs).
const vueSkip = without(VUE_PARSER)
// The element tree of a component's template, as Vue parses it.
const tree = async file => (await import('@vue/compiler-dom')).parse(src(file).match(/<template>([^]*)<\/template>\s*$/)[1]).children
const elements = nodes => nodes.flatMap(n => n.type === 1 ? [n, ...elements(n.children)] : [])
const attr = (el, name) => el.props.find(p => p.type === 6 && p.name === name)?.value?.content
const bound = (el, arg) => el.props.find(p => p.type === 7 && p.arg?.content === arg)?.exp?.content
const text = el => el.children.map(c => c.type === 2 ? c.content : c.type === 1 ? text(c) : '').join('')

const src = p => readFileSync(new URL(`../app/src/${p}`, import.meta.url), 'utf8')
// Every component of the dashboard, so a new one is checked without editing the list.
const VUE = readdirSync(new URL('../app/src/', import.meta.url), {recursive: true}).filter(f => f.endsWith('.vue')).sort()
const UNKNOWN = 'text-unknown-ink', DANGER = 'text-danger'
// Evaluates a Vue class binding with the given values, as the template would.
const classes = (binding, scope) => {
  const value = new Function(...Object.keys(scope), `return (${binding})`)(...Object.values(scope))
  return typeof value === 'string' ? value.split(/\s+/).filter(Boolean)
    : Object.entries(value).filter(([, on]) => on).flatMap(([c]) => c.split(/\s+/))
}

test('AC1. a deletion whose outcome is unknown reads in the caution style, also after a failed check; other errors stay danger', () => {
  const store = src('store.ts'), app = src('App.vue')
  assert.match(store, /state\.deletionUncertain = true; state\.error = DELETION_UNCERTAIN/)
  assert.match(store, /if \(!state\.ended\) state\.error = `\$\{messageFor\(error\)\} \$\{DELETION_STILL_UNKNOWN\}`/, 'a failed check keeps the deletion unknown')
  assert.match(store, /export const DELETION_STILL_UNKNOWN = 'Whether the workspace was deleted is still not known\.'/)
  assert.match(app, /import \{ DELETION_STILL_UNKNOWN, DELETION_UNCERTAIN,[^}]*\} from '\.\/store\.ts'/)
  const m = app.match(/<p v-if="state\.error" class="rounded-md border p-3" :class="([^"]+)">\{\{ state\.error \}\}<\/p>/)
  assert.ok(m, 'the error paragraph')
  const notice = app.match(/const deletionNotice = computed\(\(\) => ([^\n]+)\)\n/)[1]
  const DELETION_UNCERTAIN = 'No definite answer came back, so the workspace may or may not have been deleted.'
  const DELETION_STILL_UNKNOWN = 'Whether the workspace was deleted is still not known.'
  const look = (error, deletionUncertain) => {
    const state = {error, deletionUncertain}
    const deletionNotice = new Function('state', 'DELETION_UNCERTAIN', 'DELETION_STILL_UNKNOWN', `return ${notice}`)(state, DELETION_UNCERTAIN, DELETION_STILL_UNKNOWN)
    return classes(m[1], {deletionNotice})
  }
  for (const error of [DELETION_UNCERTAIN, `The request could not be completed. ${DELETION_STILL_UNKNOWN}`]) {
    assert.ok(look(error, true).includes(UNKNOWN), error)
    assert.ok(!look(error, true).some(c => /danger/.test(c)), error)
  }
  assert.ok(look('Refused.', true).includes(DANGER), 'another error while the deletion is unknown stays danger')
  assert.ok(look(DELETION_UNCERTAIN, false).includes(DANGER), 'settled: no caution style left over')
  // The uncertain change of any other kind already has its own caution paragraph.
  assert.match(app, /<div v-if="state\.uncertain && screen === 'dashboard'" data-uncertain-panel class="[^"]*\btext-unknown-ink\b[^"]*">/)
})

test('AC2. in a dialog, only the uncertain outcome uses the caution style; a failure or a blocked change stays danger', () => {
  for (const [file, text] of [['components/AppDialog.vue', 'outcomeText'], ['components/ObligationEditor.vue', 'error']]) {
    const m = src(file).match(new RegExp(`role="alert" class="[^"]*" :class="([^"]+)">\\{\\{ ${text} \\}\\}</p>`))
    assert.ok(m, file)
    assert.deepEqual(classes(m[1], {phase: 'uncertain'}), [UNKNOWN], file)
    for (const phase of ['failed', 'blocked', 'idle']) assert.deepEqual(classes(m[1], {phase}), [DANGER], `${file} ${phase}`)
  }
})

test('AC3. one primary action per view: the later step of a task, once offered, is primary and the earlier one outlined', () => {
  const imports = src('views/ImportsView.vue')
  assert.match(imports, /const applyOffered = computed\(\(\) => preview\.value\?\.status === 'previewed' && !block\.value\)/)
  const preview = imports.match(/<button class="btn" :class="([^"]+)" :disabled="state\.busy">Preview<\/button>/)
  assert.ok(preview)
  assert.deepEqual(classes(preview[1], {applyOffered: false}), ['btn-primary'], 'no preview waiting, or Apply refused: Preview leads')
  assert.deepEqual(classes(preview[1], {applyOffered: true}), [], 'Apply offered: Preview is outlined')
  assert.match(imports, /<div v-if="applyOffered" class="flex gap-2">\s*<button class="btn btn-primary" :disabled="state\.busy" @click="apply">Apply/)
  const agents = src('views/AgentsView.vue')
  const create = agents.match(/<button class="btn" :class="([^"]+)" :disabled="state\.busy \|\| inFlight">Create agent<\/button>/)
  assert.ok(create)
  const shown = agents.match(/const editingShown = computed\(\(\) => ([^\n]+)\)\n/)[1]
  const primary = (editing, list) => classes(create[1], {editingShown: new Function('editing', 'agents', `return ${shown}`)({value: editing}, {value: list})})
  assert.deepEqual(primary(null, [{id: 'agent-1'}]), ['btn-primary'])
  assert.deepEqual(primary('agent-1', [{id: 'agent-1'}]), [], 'while grants are edited, Save grants is the primary')
  assert.deepEqual(primary('agent-2', [{id: 'agent-1'}]), ['btn-primary'], 'editing an agent the list does not show: no form, so Create stays primary')
  assert.deepEqual(primary('agent-1', []), ['btn-primary'], 'the list failed to load')
  assert.match(agents, /<form v-if="editing === a\.id"[^]*?<button class="btn btn-primary" :disabled="state\.busy">Save grants<\/button>/)
  // No other view has more than one unconditional primary.
  for (const f of ['ExplainView', 'ScenariosView', 'WalletsView', 'ObligationsView', 'ReservesView', 'CoverageView', 'WorkspaceView'])
    assert.ok((src(`views/${f}.vue`).match(/class="btn btn-primary"/g) ?? []).length <= 1, f)
})

test('AC4. code blocks in the agent guide sit on the info fill; amounts in Scenarios sentences keep their unit', () => {
  const guide = src('components/AgentGuide.vue')
  assert.equal((guide.match(/rounded bg-info-bg p-2/g) ?? []).length, 4)
  assert.doesNotMatch(guide, /<pre[^>]*bg-paper/)
  const scenarios = src('views/ScenariosView.vue')
  assert.match(scenarios, /\(including overdue\): <span class="whitespace-nowrap">\{\{ show\(s\.near_term, asset\) \}\}<\/span><\/li>/)
  assert.match(scenarios, /, left after <span class="whitespace-nowrap">\{\{ signed\(p\.left_after\) \}\}<\/span><\/li>/)
})

test('AC5. touch: every checkbox and radio button sits inside its own label, which carries the 44 px choice class', {skip: vueSkip}, async () => {
  let count = 0
  for (const file of VUE) {
    const walk = (nodes, label) => { for (const n of nodes) if (n.type === 1) {
      if (n.tag === 'input' && ['checkbox', 'radio'].includes(attr(n, 'type'))) {
        count++
        assert.ok(label, `${file}: a ${attr(n, 'type')} outside a label`)
        assert.ok(attr(label, 'class').split(/\s+/).includes('choice'), `${file}: label without the choice class`)
        assert.ok(!attr(label, 'for') && !attr(n, 'id'), `${file}: one control per label, by wrapping`)
        assert.equal(elements(label.children).filter(e => e.tag === 'input').length, 1, file)
      }
      walk(n.children, n.tag === 'label' ? n : label)
    } }
    walk(await tree(file), null)
  }
  assert.equal(count, 4, 'the two import formats and the two grant lists')
})

test('AC5b. the same rule without dependencies: each checkbox or radio is the first thing inside a choice label, and the rule has its gap', () => {
  let count = 0
  for (const file of VUE) {
    const source = src(file)
    for (const m of source.matchAll(/<input\b[^>]*\btype="(?:checkbox|radio)"[^>]*>/g)) {
      count++
      const before = source.slice(0, m.index)
      const label = before.slice(before.lastIndexOf('<label'))
      assert.match(label, /^<label\b[^>]*\bclass="(?:[^"]*\s)?choice(?:\s[^"]*)?"[^>]*>$/, `${file}: ${m[0]} must open its choice label`)
      assert.doesNotMatch(label, /\s:?for=/, `${file}: wrapped, not tied by for`)
      assert.match(source.slice(m.index + m[0].length), /^[^<]*(?:\{\{[^}]*\}\}[^<]*)?<\/label>/, `${file}: the label closes after the text`)
    }
  }
  assert.equal(count, 4)
  assert.match(src('style.css'), /\.choice \{ @apply flex w-fit items-center gap-2; \}/)
  assert.match(src('style.css'), /@media \(pointer: coarse\) \{\s*\.btn, \.field, \.nav-link, \.choice \{ @apply min-h-11; \}/)
})

test('AC6. the delete button is an outline until the typed ID matches, then filled; while a deletion is unknown it stays as it was', () => {
  const ws = src('views/WorkspaceView.vue')
  const b = ws.match(/<button class="btn btn-danger" :class="([^"]+)" :disabled="state\.busy \|\| state\.deletionUncertain">Delete workspace<\/button>/)
  assert.ok(b, 'enabled and disabled exactly as before')
  const rule = ws.match(/const confirmed = computed\(\(\) => ([^\n]+)\)\n/)[1]
  assert.match(ws, /if \(confirmId\.value\.trim\(\) !== state\.me!\.workspace\.id\)/, 'the confirmation rule is unchanged')
  const look = (typed, deletionUncertain = false) => {
    const state = {me: {workspace: {id: 'wsp_example'}}, deletionUncertain}
    const confirmed = new Function('state', 'confirmId', `return ${rule}`)(state, {value: typed})
    return ['btn', 'btn-danger', ...classes(b[1], {confirmed, state})]
  }
  assert.deepEqual(look(''), ['btn', 'btn-danger'], 'empty: outline')
  assert.deepEqual(look('wsp_examp'), ['btn', 'btn-danger'], 'not matching: outline')
  assert.deepEqual(look(' wsp_example '), ['btn', 'btn-danger', 'btn-danger-confirm'], 'matching: filled')
  assert.deepEqual(look('', true), ['btn', 'btn-danger', 'btn-danger-confirm'], 'deletion unknown: as before')
})

test('AC7. "Check the records" renders inside the caution panel, after its text', {skip: vueSkip}, async () => {
  const panel = elements(await tree('App.vue')).find(e => e.props.some(p => p.type === 6 && p.name === 'data-uncertain-panel'))
  assert.ok(panel, 'the caution panel')
  assert.match(attr(panel, 'class'), /\bbg-unknown-bg\b/)
  const kids = panel.children.filter(n => n.type === 1)
  assert.deepEqual(kids.map(k => k.tag), ['p', 'button'])
  assert.equal(kids[0].children.length, 1)
  assert.equal(kids[0].children[0].content?.content, 'state.uncertainText', 'the warning text')
  assert.equal(text(kids[1]), 'Check the records')
  assert.equal(attr(kids[1], 'class'), 'btn mt-2')
})

test('AC8. Coverage shows the reading status as a pill that wraps; on Obligations, Past due stays on one line with the status', () => {
  // On a phone the freshness table is set closer so the wrapped statuses do not push Freshness and Age out of the card.
  assert.match(src('views/CoverageView.vue'), /<div class="scroll card card-compact" tabindex="0" role="region" aria-label="Coverage by wallet and asset table"><table class="table table-compact">/)
  for (const rule of [/\.table-compact \{ @apply max-sm:text-xs; \}/, /\.table-compact th, \.table-compact td \{ @apply max-sm:pr-2; \}/,
    /\.table-compact th:last-child, \.table-compact td:last-child \{ @apply max-sm:pr-0; \}/, /\.table-compact \.pill \{ @apply max-sm:px-1; \}/,
    /\.card\.card-compact \{ @apply max-sm:px-2; \}/]) assert.match(src('style.css'), rule)
  assert.match(src('views/CoverageView.vue'), /<td><span class="pill pill-wrap">\{\{ observationText\(f\.status\) \}\}<\/span><\/td>/)
  // The failure statuses are sentences of about 40 characters: the pill must wrap, or the table outgrows a phone.
  const css = src('style.css')
  assert.match(css, /\.pill \{ @apply [^}]*\bwhitespace-nowrap\b/)
  assert.match(css, /\.pill-wrap \{ @apply max-w-full whitespace-normal leading-snug; \}/)
  assert.ok(css.indexOf('.pill-wrap {') > css.indexOf('.pill {'), 'declared after the pill, so it wins at equal specificity')
  assert.match(src('views/ObligationsView.vue'), /<td><span class="whitespace-nowrap"><span class="pill">\{\{ codeText\('status', r\.status\) \}\}<\/span><span v-if="overdue\.has\(r\.id\)" class="ml-1 whitespace-nowrap rounded bg-unknown-bg px-1\.5 text-xs font-semibold text-unknown-ink">Past due<\/span><\/span><\/td>/)
})
