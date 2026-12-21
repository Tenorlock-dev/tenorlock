<script setup lang="ts">
import { computed, nextTick, onMounted, ref, watch } from 'vue'
import { api, run, state, loadMe, activeWallets } from '../store.ts'
import { importBody, resolutions, allowedDecisions, needsReason, countByAction, type Choice,
  IMPORT_COLUMNS, exampleCsv, exampleJson, rowExplanation } from '../lib/imports.ts'
import { applyBlock, batchText, comparisonBasis, formErrors, otherOpenPreviews, reviewRow, waitingLine, waitingPreviews,
  OTHER_OPEN_TEXT, type Basis, type RowReview } from '../lib/importReview.ts'
import { codeText, formatInstant } from '../lib/display.ts'

type Row = Record<string, any>
const format = ref<'json' | 'csv'>('json')
const namespace = ref('')
const text = ref('')
const preview = ref<Row | null>(null)
const choices = ref<Record<number, Choice>>({})
const history = ref<Row[]>([])
const missing = ref<number[]>([])
const counts = computed(() => preview.value ? countByAction(preview.value.rows) : {})
const conflicts = computed(() => preview.value?.rows.filter((r: Row) => r.action === 'conflict') ?? [])
const errors = ref<{namespace?: string, text?: string}>({})
// The register as read for the shown preview, and whether it is the register the preview was compared against.
const register = ref<Row[] | null>(null)
const basis = ref<Basis>('unknown')
const comparing = ref(false)
const waiting = computed(() => waitingPreviews(history.value))
const others = computed(() => preview.value ? otherOpenPreviews(history.value, preview.value) : [])
const walletRefs = computed(() => state.wallets.map(w => ({id: w.id as string, label: w.label as string})))
const reviews = computed<Record<number, RowReview>>(() => {
  const p = preview.value
  if (!p || p.status !== 'previewed') return {}
  const ctx = {basis: basis.value, obligations: register.value, sourceNs: p.source_ns as string, wallets: walletRefs.value}
  return Object.fromEntries((p.rows as Row[]).map(r => [r.row_no, comparing.value ? {lines: [], note: null, blocked: true} : reviewRow(r, ctx)]))
})
const review = (r: Row): RowReview => reviews.value[r.row_no] ?? {lines: [], note: null, blocked: false}
// Why Apply is not offered for the shown open preview; null when it is.
const block = computed(() => !preview.value || preview.value.status !== 'previewed' ? null
  : comparing.value ? 'Reading the register to compare it with this preview.' : applyBlock(preview.value, basis.value))
// Apply is offered once a preview waits and nothing blocks it; it is then the page's one primary action.
const applyOffered = computed(() => preview.value?.status === 'previewed' && !block.value)
// After a refused send, the messages follow what is typed, so a corrected field clears its own message.
watch([format, namespace, text], () => { if (errors.value.namespace || errors.value.text) errors.value = formErrors(format.value, namespace.value, text.value) })
// The example uses the operator's first watched wallet, so it previews as new rows instead of unknown wallets.
const exampleWallet = computed(() => activeWallets()[0]?.address as string | undefined)
function useExample() {
  text.value = format.value === 'csv' ? exampleCsv(exampleWallet.value) : exampleJson(exampleWallet.value)
  if (format.value === 'csv' && !namespace.value) namespace.value = 'my-tracker'
  state.status = 'Example filled in. Edit it, then preview: nothing changes until you apply.'
}

async function loadHistory() { const r = await run(() => api.get<{imports: Row[]}>('/api/v1/imports')); if (r) history.value = r.imports }
async function readFile(event: Event) {
  const file = (event.target as HTMLInputElement).files?.[0]
  if (!file) return
  text.value = await file.text()
  if (file.name.toLowerCase().endsWith('.csv')) format.value = 'csv'
}
// Reads the register for an open preview: the obligations list first, the account second, straight through the
// API so the status and error lines stay the operator's. Nothing here writes.
let compareSeq = 0
async function loadComparison(p: Row) {
  const mine = ++compareSeq
  register.value = null
  basis.value = 'unknown'
  if (p.status !== 'previewed') { comparing.value = false; return }
  comparing.value = true
  let obligations: Row[] | null = null, me: Row | null = null
  try {
    obligations = (await api.get<{obligations: Row[]}>('/api/v1/obligations')).obligations
    me = await api.get<Row>('/api/v1/me')
  } catch { /* left unknown: decisions stay withheld, with a way to read again */ }
  if (mine !== compareSeq || preview.value?.id !== p.id) return
  register.value = obligations
  basis.value = comparisonBasis({obligations, me, workspaceId: (state.me?.workspace?.id as string | undefined) ?? null, base: p.base_ledger_version})
  comparing.value = false
}
function showPreview(r: Row): Promise<void> {
  preview.value = r
  missing.value = []
  choices.value = Object.fromEntries(r.rows.filter((x: Row) => x.action === 'conflict').map((x: Row) => [x.row_no, {decision: '', reason: ''}]))
  return loadComparison(r)
}
async function makePreview() {
  errors.value = formErrors(format.value, namespace.value, text.value)
  if (errors.value.namespace || errors.value.text) {
    await nextTick()
    document.getElementById(errors.value.namespace ? 'imp-ns' : 'imp-text')?.focus()
    return
  }
  missing.value = []
  const r = await run(() => api.postText<Row>('/api/v1/imports', importBody(text.value, format.value, namespace.value)), 'Preview ready. Nothing has changed yet.',
    'A preview changes no obligation; check the import history before previewing the file again.')
  if (r) { await loadHistory(); await showPreview(r) }
}
// Opens a preview again from the list: one read of the batch with its rows, then the register to compare.
async function openPreview(id: string) {
  const r = await run(() => api.get<Row>(`/api/v1/imports/item?id=${encodeURIComponent(id)}`))
  if (!r) return
  const compared = showPreview(r)
  await nextTick()
  document.getElementById('imp-prev-h')?.focus()
  await compared
}
async function apply() {
  const res = resolutions(preview.value!.rows, choices.value)
  if (!res.ok) { missing.value = res.missing; state.error = `Decide every conflict first: rows ${res.missing.join(', ')}.`; return }
  const body = {content_sha256: preview.value!.content_sha256, base_ledger_version: preview.value!.base_ledger_version, resolutions: res.value}
  const r = await run(() => api.post<Row>(`/api/v1/imports/item/apply?id=${preview.value!.id}`, body), 'Import applied.',
    'Check the import history and the obligations list first: applying the same preview twice is refused, but a new preview of the same file is not.')
  if (r) { await showPreview(r); await Promise.all([loadHistory(), loadMe()]) }
  // Refused or unanswered: the server's message stays; the register is read again so the page shows where it stands.
  else if (preview.value) await loadComparison(preview.value)
}
async function discard() {
  if (await run(() => api.post(`/api/v1/imports/item/discard?id=${preview.value!.id}`, {}), 'Preview discarded.')) { preview.value = null; await loadHistory() }
}
// Discards another open preview of the same source, only when the operator asks.
async function discardOther(b: Row) {
  if (await run(() => api.post(`/api/v1/imports/item/discard?id=${encodeURIComponent(b.id)}`, {}), 'Earlier preview discarded.')) await loadHistory()
}
onMounted(loadHistory)
</script>

<template>
  <section aria-labelledby="imp-h">
    <h1 id="imp-h" class="mb-4 text-2xl font-bold">Import obligations</h1>
    <section v-if="waiting.length" class="card mb-6" aria-labelledby="imp-wait-h">
      <h2 id="imp-wait-h" class="text-lg font-semibold">Previews waiting</h2>
      <p class="text-sm">Nothing in a preview counts until it is applied. Open one to compare it with the register, then apply or discard it.</p>
      <ul class="mt-2 space-y-2 text-sm">
        <li v-for="b in waiting" :key="b.id" class="flex flex-wrap items-center gap-2">
          <span>{{ waitingLine(b) }}</span>
          <span v-if="preview?.id === b.id" class="text-muted">(shown below)</span>
          <button v-else class="btn" :disabled="state.busy" :aria-label="'Open the preview made ' + formatInstant(b.created_at)" @click="openPreview(b.id)">Open</button>
        </li>
      </ul>
    </section>
    <details class="card mb-6">
      <summary class="cursor-pointer font-semibold">File format and templates</summary>
      <div class="mt-3 space-y-3 text-sm">
        <p>One row per obligation, up to 500 rows and 256 KiB. CSV uses these columns as its header; JSON uses the same names inside
          <span class="mono">{"schema": "tenorlock.obligations/v1", "source": {"namespace": "my-tracker"}, "chain_id": 46630, "obligations": [ … ]}</span>.
          Importing the same source again updates rows by source_id; rows left out are reported, never cancelled.</p>
        <p>
          <a href="/templates/tenorlock-obligations-example.csv" download class="underline">Download the CSV template</a> ·
          <a href="/templates/tenorlock-obligations-example.json" download class="underline">Download the JSON template</a>
          <span class="text-muted"> (replace the wallet with one of yours)</span>
        </p>
        <div class="scroll" tabindex="0" role="region" aria-label="Import columns table"><table class="table">
          <caption class="sr-only">Import columns</caption>
          <thead><tr><th scope="col">Column</th><th scope="col">Required</th><th scope="col">What it holds</th><th scope="col">Example</th></tr></thead>
          <tbody><tr v-for="c in IMPORT_COLUMNS" :key="c.name">
            <th scope="row" class="mono font-normal">{{ c.name }}</th><td>{{ c.required ? 'Yes' : 'No' }}</td><td>{{ c.values }}</td><td class="mono">{{ c.example }}</td>
          </tr></tbody>
        </table></div>
      </div>
    </details>
    <form class="card mb-6 space-y-4" novalidate @submit.prevent="makePreview">
      <fieldset class="flex gap-4"><legend class="label mb-1">File format</legend>
        <label class="choice text-sm"><input v-model="format" type="radio" value="json"> JSON import document</label>
        <label class="choice text-sm"><input v-model="format" type="radio" value="csv"> CSV</label>
      </fieldset>
      <div v-if="format === 'csv'"><label class="label" for="imp-ns">Source namespace</label>
        <input id="imp-ns" v-model="namespace" class="field max-w-xs" required placeholder="acme-ap"
          :aria-invalid="errors.namespace ? 'true' : undefined" :aria-describedby="errors.namespace ? 'imp-ns-err imp-ns-help' : 'imp-ns-help'">
        <p v-if="errors.namespace" id="imp-ns-err" class="mt-1 text-sm font-semibold text-danger">{{ errors.namespace }}</p>
        <p id="imp-ns-help" class="mt-1 text-sm text-muted">A name for where these rows come from: lower-case letters, digits and hyphens. Use the same name each time you import from that source.</p></div>
      <div><label class="label" for="imp-file">Choose a file</label><input id="imp-file" type="file" accept=".json,.csv,application/json,text/csv" class="text-sm" @change="readFile"></div>
      <div><label class="label" for="imp-text">Or paste its contents</label><textarea id="imp-text" v-model="text" class="field mono h-40" required spellcheck="false"
        :aria-invalid="errors.text ? 'true' : undefined" :aria-describedby="errors.text ? 'imp-text-err' : undefined"></textarea>
        <p v-if="errors.text" id="imp-text-err" class="mt-1 text-sm font-semibold text-danger">{{ errors.text }}</p></div>
      <div class="flex flex-wrap gap-2">
        <button class="btn" :class="{'btn-primary': !applyOffered}" :disabled="state.busy">Preview</button>
        <button type="button" class="btn" :disabled="state.busy" @click="useExample">Fill in an example</button>
      </div>
      <p class="text-sm text-muted">A preview changes nothing. Amounts in files are in human units, such as 1250.50.</p>
    </form>

    <div v-if="preview" class="card mb-6 space-y-3" aria-labelledby="imp-prev-h">
      <h2 id="imp-prev-h" class="text-lg font-semibold" tabindex="-1">Preview made {{ formatInstant(preview.created_at) }}</h2>
      <p class="text-sm">{{ batchText(preview) }}</p>
      <p class="text-sm">{{ Object.entries(counts).map(([a, n]) => `${codeText('action', a)}: ${n}`).join(' · ') || 'No rows' }} · source {{ preview.source_ns }}</p>
      <div v-for="b in others" :key="b.id" class="rounded border border-unknown-line bg-unknown-bg p-3 text-sm">
        <p>Another preview of source {{ b.source_ns }} is still open: made {{ formatInstant(b.created_at) }}, expires {{ formatInstant(b.expires_at) }}. {{ OTHER_OPEN_TEXT }}</p>
        <div class="mt-2 flex flex-wrap gap-2">
          <button class="btn" :disabled="state.busy" :aria-label="'Open it: the preview made ' + formatInstant(b.created_at)" @click="openPreview(b.id)">Open it</button>
          <button class="btn" :disabled="state.busy" :aria-label="'Discard it: the preview made ' + formatInstant(b.created_at)" @click="discardOther(b)">Discard it</button>
        </div>
      </div>
      <p v-if="preview.status === 'previewed' && basis === 'current' && !comparing" class="text-sm text-muted">
        Register values below are as they were when this preview was made.</p>
      <div class="scroll" tabindex="0" role="region" aria-label="Rows in the preview table"><table class="table">
        <caption class="sr-only">Rows in the preview</caption>
        <thead><tr><th scope="col">Row</th><th scope="col">Source ID</th><th scope="col">Result</th><th scope="col">What it means</th><th scope="col">Decision</th></tr></thead>
        <tbody>
          <tr v-for="r in preview.rows" :key="r.row_no" :class="{'bg-unknown-bg': missing.includes(r.row_no)}">
            <td>{{ r.row_no }}</td><td class="mono">{{ r.source_id }}<span v-if="r.normalized?.label" class="block font-sans text-xs text-muted">{{ r.normalized.label }}</span></td>
            <td>{{ codeText('action', r.action) }}</td>
            <td>{{ rowExplanation(r) }}
              <ul v-if="review(r).lines.length" class="mt-1 text-sm" :aria-label="'Values for row ' + r.row_no"><li v-for="l in review(r).lines" :key="l">{{ l }}</li></ul>
              <p v-if="review(r).note" class="mt-1 text-sm text-muted">{{ review(r).note }}</p></td>
            <td>
              <template v-if="r.action === 'conflict' && preview.status === 'previewed'">
                <label class="sr-only" :for="'dec-' + r.row_no">Decision for row {{ r.row_no }}</label>
                <select :id="'dec-' + r.row_no" v-model="choices[r.row_no].decision" class="field" :disabled="state.busy || review(r).blocked">
                  <option value="">Choose</option>
                  <option v-for="d in allowedDecisions(r)" :key="d" :value="d">{{ d === 'keep_register' ? 'Keep the register' : 'Take the import' }}</option>
                </select>
                <template v-if="needsReason(r, choices[r.row_no])">
                  <label class="label mt-1" :for="'why-' + r.row_no">Reason for reopening</label>
                  <input :id="'why-' + r.row_no" v-model="choices[r.row_no].reason" class="field">
                </template>
              </template>
              <span v-else>{{ r.resolution === 'keep_register' ? 'Kept the register' : r.resolution === 'take_import' ? 'Took the import' : '' }}</span>
            </td>
          </tr>
        </tbody>
      </table></div>
      <div v-if="applyOffered" class="flex gap-2">
        <button class="btn btn-primary" :disabled="state.busy" @click="apply">Apply {{ conflicts.length ? `with ${conflicts.length} decision(s)` : '' }}</button>
        <button class="btn" :disabled="state.busy" @click="discard">Discard</button>
      </div>
      <div v-else-if="preview.status === 'previewed'" class="space-y-2">
        <p class="text-sm" :class="comparing ? 'text-muted' : 'font-semibold text-unknown-ink'" role="status">{{ block }}</p>
        <div class="flex flex-wrap gap-2">
          <button v-if="!comparing && basis === 'unknown'" class="btn" :disabled="state.busy" @click="loadComparison(preview)">Read the register again</button>
          <button class="btn" :disabled="state.busy" @click="discard">Discard</button>
        </div>
      </div>
    </div>

    <h2 class="mb-2 text-lg font-semibold">History</h2>
    <p v-if="!history.length" class="text-sm">No imports yet.</p>
    <ul v-else class="text-sm"><li v-for="b in history" :key="b.id">{{ formatInstant(b.created_at) }} · source {{ b.source_ns }} · {{ batchText(b) }} · {{ b.row_count }} {{ b.row_count === 1 ? 'row' : 'rows' }}</li></ul>
  </section>
</template>
