// The dashboard's controls and outcome messages after the visual alignment: an outcome that may or may not have been
// applied is shown in the caution style, never as an error; each view has one primary action; and the smaller touch
// and layout rules. Read from the sources, as the other wiring tests do.
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const src = p => readFileSync(new URL(`../app/src/${p}`, import.meta.url), 'utf8')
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
  assert.match(app, /<p v-if="state\.uncertain && screen === 'dashboard'" class="[^"]*\btext-unknown-ink\b[^"]*">/)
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
