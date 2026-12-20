<script setup lang="ts">
// Hypothetical scenarios. The baseline is the same read the Explain view makes; everything after
// that runs in this browser on a copy. Nothing typed here is sent to the server or shown to agents.
import { computed, ref } from 'vue'
import { api, run, state, activeWallets } from '../store.ts'
import { ASSET_CHOICES, show, toBaseUnits } from '../lib/amounts.ts'
import { parseDueDate, DomainError } from '../../../src/core.ts'
import { baselineFromAssessment, simulate, compareScenarios, dueTimeline, exportCsv, exportJson, ScenarioError,
  HYPOTHETICAL_NOTICE, type Baseline, type Change } from '../lib/scenarios.ts'
import { browserFeatures, SOFT_GATE_NOTICE } from '../lib/features.ts'

const features = browserFeatures()   // soft gate only; no membership source exists in this build
const walletId = ref(activeWallets()[0]?.id ?? '')
const asset = ref('USDG')
const baseline = ref<Baseline | null>(null)
const baselineError = ref('')
const changes = ref<Change[]>([])
const kind = ref<Change['kind']>('add_obligation')
const amount = ref('')
const dueDate = ref('')
const obligationId = ref('')
const category = ref<'debt' | 'promise'>('debt')
const bps = ref('')
const formError = ref('')
const saved = ref<{name: string, changes: Change[]}[]>([])
const scenarioName = ref('')

const BASELINE_TEXT: Record<string, string> = {
  baseline_unavailable: 'A scenario needs a known balance and a configured reserve. Check this wallet under Explain first.',
  baseline_mismatch: 'The figures could not be reproduced in this browser, so no scenario is offered.'
}
const CHANGE_TEXT: Record<string, string> = {
  unknown_obligation: 'Choose an open obligation.', invalid_amount: 'Enter a positive amount no larger than what is outstanding.',
  negative_balance: 'The balance cannot go below zero.', invalid_bps: 'Enter a fall between 0 and 100 percent.',
  invalid_time: 'Enter a valid date.', invalid_date: 'Enter a valid date.'
}

async function load() {
  baselineError.value = ''; baseline.value = null; changes.value = []; saved.value = []
  const q = new URLSearchParams({wallet: walletId.value, asset: asset.value})
  const r = await run(() => api.get<Record<string, any>>('/api/v1/assess?' + q), 'Baseline loaded. Changes below stay in this browser.')
  if (!r) return
  try { baseline.value = baselineFromAssessment(r) } catch (e) {
    baselineError.value = BASELINE_TEXT[e instanceof ScenarioError ? e.code : ''] ?? 'No scenario is available for this wallet.'
  }
}

function base(text: string): string | null {
  const parsed = toBaseUnits(text.replace(/^-/, ''), asset.value)
  if (!parsed.ok) { formError.value = parsed.message; return null }
  return text.trim().startsWith('-') && parsed.value !== '0' ? '-' + parsed.value : parsed.value
}
function due(): string | null {
  try { return parseDueDate(dueDate.value.trim()) } catch { formError.value = 'Enter a date as YYYY-MM-DD.'; return null }
}
function addChange() {
  formError.value = ''
  let c: Change | null = null
  const k = kind.value
  if (k === 'add_obligation') { const a = base(amount.value), d = a && due(); if (a && d) c = {kind: k, amount: a, dueAt: d, category: category.value} }
  else if (k === 'settle') c = {kind: k, id: obligationId.value}
  else if (k === 'partial_payment') { const a = base(amount.value); if (a) c = {kind: k, id: obligationId.value, amount: a} }
  else if (k === 'move_due_date') { const d = due(); if (d) c = {kind: k, id: obligationId.value, dueAt: d} }
  else if (k === 'set_reserve') { const a = base(amount.value); if (a) c = {kind: k, amount: a} }
  else if (k === 'balance_change') { const a = base(amount.value); if (a) c = {kind: k, delta: a} }
  else if (k === 'proposal') { const a = base(amount.value); if (a) c = {kind: k, amount: a} }
  else if (k === 'balance_shock_bps') {
    const m = /^(100|[0-9]{1,2})(\.[0-9]{1,2})?$/.exec(bps.value.trim())
    if (!m) formError.value = CHANGE_TEXT.invalid_bps
    else c = {kind: k, bps: Math.round(Number(bps.value.trim()) * 100)}
  }
  if (!c) return
  try { simulate(baseline.value!, [...changes.value, c]); changes.value = [...changes.value, c] } catch (e) {
    const code = e instanceof ScenarioError || e instanceof DomainError ? e.code : ''
    formError.value = CHANGE_TEXT[code] ?? 'This change cannot be applied.'
  }
}
const result = computed(() => baseline.value ? simulate(baseline.value, changes.value) : null)
const openObligations = computed(() => baseline.value?.input.obligations ?? [])
const describe = (c: Change) => {
  const a = (v: string) => show(v.replace(/^-/, ''), asset.value)
  switch (c.kind) {
    case 'add_obligation': return `Add a ${c.category} of ${a(c.amount)} due ${c.dueAt}`
    case 'settle': return `Settle ${c.id}`
    case 'partial_payment': return `Pay ${a(c.amount)} of ${c.id}`
    case 'move_due_date': return `Move ${c.id} to ${c.dueAt}`
    case 'set_reserve': return `Set the reserve to ${a(c.amount)}`
    case 'balance_change': return `${c.delta.startsWith('-') ? 'Lower' : 'Raise'} the balance by ${a(c.delta)}`
    case 'balance_shock_bps': return `Balance falls by ${c.bps / 100}%`
    case 'proposal': return `Propose a payment of ${a(c.amount)}`
  }
}
const ROWS = ['balance', 'obligations', 'reserve', 'available', 'remaining'] as const
// Signed amounts in hypothetical results (available can go below zero); a real minus sign, as elsewhere.
const signed = (v: string | null) => v === null ? 'Unknown' : v.startsWith('-') ? '−' + show(v.slice(1), asset.value) : show(v, asset.value)

// Advanced presentation, shown only when the soft gate allows it (never in this build).
const comparison = computed(() => baseline.value && saved.value.length ? compareScenarios(baseline.value, saved.value) : null)
const timeline = computed(() => result.value && features.has('scenario_timeline') ? dueTimeline(result.value) : null)
function save() { if (scenarioName.value.trim()) { saved.value = [...saved.value, {name: scenarioName.value.trim(), changes: [...changes.value]}]; scenarioName.value = '' } }
function download(kindOf: 'csv' | 'json') {
  const text = kindOf === 'csv' ? exportCsv(result.value!) : exportJson(result.value!)
  const url = URL.createObjectURL(new Blob([text], {type: kindOf === 'csv' ? 'text/csv' : 'application/json'}))
  const a = document.createElement('a')
  a.href = url; a.download = `hypothetical-scenario.${kindOf}`; a.click()
  URL.revokeObjectURL(url)
}
</script>

<template>
  <section aria-labelledby="sc-h">
    <h1 id="sc-h" class="mb-2 text-2xl font-bold">Hypothetical scenarios</h1>
    <p class="mb-4 text-sm">{{ HYPOTHETICAL_NOTICE }}</p>
    <p v-if="!activeWallets().length" class="text-sm">Add a wallet first, under Wallets.</p>
    <form v-else class="card mb-6 grid gap-4 sm:grid-cols-3" @submit.prevent="load">
      <div>
        <label class="label" for="sc-wallet">Wallet</label>
        <select id="sc-wallet" v-model="walletId" class="field" required>
          <option v-for="w in activeWallets()" :key="w.id" :value="w.id">{{ w.label }}</option>
        </select>
      </div>
      <div>
        <label class="label" for="sc-asset">Asset</label>
        <select id="sc-asset" v-model="asset" class="field">
          <option v-for="a in ASSET_CHOICES" :key="a.id" :value="a.symbol">{{ a.symbol }}</option>
        </select>
      </div>
      <div class="flex items-end"><button class="btn btn-primary" :disabled="state.busy">Start from current records</button></div>
    </form>
    <p v-if="baselineError" role="alert" class="card mb-4 text-sm">{{ baselineError }}</p>

    <template v-if="baseline && result">
      <form class="card mb-6 grid gap-4 sm:grid-cols-4" @submit.prevent="addChange" aria-labelledby="sc-change-h">
        <h2 id="sc-change-h" class="text-lg font-semibold sm:col-span-4">Change something (hypothetically)</h2>
        <div>
          <label class="label" for="sc-kind">Change</label>
          <select id="sc-kind" v-model="kind" class="field">
            <option value="add_obligation">Add an obligation</option>
            <option value="settle">Settle an obligation</option>
            <option value="partial_payment">Pay part of an obligation</option>
            <option value="move_due_date">Move a due date</option>
            <option value="set_reserve">Change the reserve</option>
            <option value="balance_change">Raise or lower the balance</option>
            <option value="balance_shock_bps">Balance falls by a percentage</option>
            <option value="proposal">Propose a payment</option>
          </select>
        </div>
        <div v-if="['settle', 'partial_payment', 'move_due_date'].includes(kind)">
          <label class="label" for="sc-obl">Obligation</label>
          <select id="sc-obl" v-model="obligationId" class="field" required>
            <option v-for="o in openObligations" :key="o.id" :value="o.id">{{ o.id }} · {{ show(o.outstanding, asset) }} · due {{ o.dueAt }}</option>
          </select>
        </div>
        <div v-if="['add_obligation', 'partial_payment', 'set_reserve', 'balance_change', 'proposal'].includes(kind)">
          <label class="label" for="sc-amount">Amount{{ kind === 'balance_change' ? ' (use - to lower)' : '' }}</label>
          <input id="sc-amount" v-model="amount" class="field" inputmode="decimal" autocomplete="off" required>
        </div>
        <div v-if="kind === 'add_obligation' || kind === 'move_due_date'">
          <label class="label" for="sc-due">Due date (YYYY-MM-DD)</label>
          <input id="sc-due" v-model="dueDate" class="field" autocomplete="off" required>
        </div>
        <div v-if="kind === 'add_obligation'">
          <label class="label" for="sc-cat">Category</label>
          <select id="sc-cat" v-model="category" class="field"><option value="debt">Debt</option><option value="promise">Promise</option></select>
        </div>
        <div v-if="kind === 'balance_shock_bps'">
          <label class="label" for="sc-bps">Fall in percent</label>
          <input id="sc-bps" v-model="bps" class="field" inputmode="decimal" autocomplete="off" required>
        </div>
        <div class="flex items-end"><button class="btn">Add change</button></div>
        <p v-if="formError" role="alert" class="text-sm text-red-800 sm:col-span-4">{{ formError }}</p>
      </form>

      <div class="card mb-6">
        <h2 class="mb-2 text-lg font-semibold">Changes in this scenario</h2>
        <ol v-if="changes.length" class="list-decimal pl-5 text-sm">
          <li v-for="(c, i) in changes" :key="i">{{ describe(c) }}
            <button class="ml-2 underline" type="button" @click="changes = changes.filter((_, j) => j !== i)">Remove</button></li>
        </ol>
        <p v-else class="text-sm">None yet. The figures below equal your current records.</p>
      </div>

      <article class="card mb-6 border-amber-700" aria-labelledby="sc-result-h">
        <h2 id="sc-result-h" class="text-lg font-semibold">Hypothetical result</h2>
        <p class="mb-2 text-sm">Reliability {{ result.scenario.reliability }}. As of {{ result.as_of }}. Not a record, not a receipt.</p>
        <div class="scroll" tabindex="0" role="region" aria-label="Hypothetical figures table"><table class="table">
          <caption class="sr-only">Current figures, hypothetical figures and the difference</caption>
          <thead><tr><th scope="col">Figure</th><th scope="col" class="text-right">Current records</th><th scope="col" class="text-right">Hypothetical</th><th scope="col" class="text-right">Difference</th></tr></thead>
          <tbody>
            <tr v-for="k in ROWS" :key="k">
              <th scope="row" class="font-normal capitalize">{{ k }}</th>
              <td class="text-right tabular-nums">{{ signed(result.baseline[k]) }}</td>
              <td class="text-right tabular-nums">{{ signed(result.scenario[k]) }}</td>
              <td class="text-right tabular-nums">{{ signed(result.delta[k]) }}</td>
            </tr>
          </tbody>
        </table></div>
        <h3 class="mt-4 text-sm font-semibold">Due soon in this scenario</h3>
        <ul class="text-sm">
          <li v-for="s in result.schedules" :key="s.days">Within {{ s.days }} day{{ s.days === 1 ? '' : 's' }} (including overdue): {{ show(s.near_term, asset) }}</li>
        </ul>
      </article>

      <section v-if="features.has('scenario_compare') || features.has('scenario_timeline') || features.has('scenario_export')" class="card mb-6" aria-labelledby="sc-adv-h">
        <h2 id="sc-adv-h" class="text-lg font-semibold">More views</h2>
        <p class="mb-2 text-xs text-stone-700">{{ SOFT_GATE_NOTICE }}</p>
        <div v-if="features.has('scenario_compare')" class="mb-4">
          <label class="label" for="sc-name">Keep this scenario to compare</label>
          <div class="flex gap-2"><input id="sc-name" v-model="scenarioName" class="field" autocomplete="off"><button class="btn" type="button" @click="save">Keep</button></div>
          <div v-if="comparison" class="scroll mt-2" tabindex="0" role="region" aria-label="Kept scenarios table"><table class="table">
            <caption class="sr-only">Kept scenarios compared</caption>
            <thead><tr><th scope="col">Scenario</th><th scope="col" class="text-right">Available</th><th scope="col">Result</th></tr></thead>
            <tbody><tr v-for="r in comparison.rows" :key="r.name"><th scope="row" class="font-normal">{{ r.name }}</th>
              <td class="text-right tabular-nums">{{ signed(r.available) }}</td><td>{{ r.arithmetic_result }}</td></tr></tbody>
          </table></div>
        </div>
        <ol v-if="timeline" class="mb-4 text-sm">
          <li v-for="p in timeline.points" :key="p.id">{{ p.due_at }}{{ p.overdue ? ' (overdue)' : '' }}: {{ p.id }}, left after {{ signed(p.left_after) }}</li>
        </ol>
        <div v-if="features.has('scenario_export')" class="flex gap-2">
          <button class="btn" type="button" @click="download('csv')">Download CSV</button>
          <button class="btn" type="button" @click="download('json')">Download JSON</button>
        </div>
      </section>
    </template>
  </section>
</template>
