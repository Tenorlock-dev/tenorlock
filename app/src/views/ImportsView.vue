<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { api, run, state, loadMe } from '../store.ts'
import { importBody, resolutions, allowedDecisions, needsReason, countByAction, type Choice } from '../lib/imports.ts'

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

async function loadHistory() { const r = await run(() => api.get<{imports: Row[]}>('/api/v1/imports')); if (r) history.value = r.imports }
async function readFile(event: Event) {
  const file = (event.target as HTMLInputElement).files?.[0]
  if (!file) return
  text.value = await file.text()
  if (file.name.toLowerCase().endsWith('.csv')) format.value = 'csv'
}
async function makePreview() {
  missing.value = []
  const r = await run(() => api.postText<Row>('/api/v1/imports', importBody(text.value, format.value, namespace.value)), 'Preview ready. Nothing has changed yet.')
  if (r) {
    preview.value = r
    choices.value = Object.fromEntries(r.rows.filter((x: Row) => x.action === 'conflict').map((x: Row) => [x.row_no, {decision: '', reason: ''}]))
    await loadHistory()
  }
}
async function apply() {
  const res = resolutions(preview.value!.rows, choices.value)
  if (!res.ok) { missing.value = res.missing; state.error = `Decide every conflict first: rows ${res.missing.join(', ')}.`; return }
  const body = {content_sha256: preview.value!.content_sha256, base_ledger_version: preview.value!.base_ledger_version, resolutions: res.value}
  const r = await run(() => api.post<Row>(`/api/v1/imports/item/apply?id=${preview.value!.id}`, body), 'Import applied.')
  if (r) { preview.value = r; await Promise.all([loadHistory(), loadMe()]) }
}
async function discard() {
  if (await run(() => api.post(`/api/v1/imports/item/discard?id=${preview.value!.id}`, {}), 'Preview discarded.')) { preview.value = null; await loadHistory() }
}
onMounted(loadHistory)
</script>

<template>
  <section aria-labelledby="imp-h">
    <h1 id="imp-h" class="mb-4 text-2xl font-bold">Import obligations</h1>
    <form class="card mb-6 space-y-4" @submit.prevent="makePreview">
      <fieldset class="flex gap-4"><legend class="label mb-1">File format</legend>
        <label class="text-sm"><input v-model="format" type="radio" value="json"> JSON import document</label>
        <label class="text-sm"><input v-model="format" type="radio" value="csv"> CSV</label>
      </fieldset>
      <div v-if="format === 'csv'"><label class="label" for="imp-ns">Source namespace</label>
        <input id="imp-ns" v-model="namespace" class="field max-w-xs" required placeholder="acme-ap"></div>
      <div><label class="label" for="imp-file">Choose a file</label><input id="imp-file" type="file" accept=".json,.csv,application/json,text/csv" class="text-sm" @change="readFile"></div>
      <div><label class="label" for="imp-text">Or paste its contents</label><textarea id="imp-text" v-model="text" class="field mono h-40" required spellcheck="false"></textarea></div>
      <button class="btn btn-primary" :disabled="state.busy">Preview</button>
      <p class="text-sm text-stone-700">A preview changes nothing. Amounts in files are in human units, such as 1250.50.</p>
    </form>

    <div v-if="preview" class="card mb-6 space-y-3" aria-labelledby="imp-prev-h">
      <h2 id="imp-prev-h" class="text-lg font-semibold">Preview {{ preview.id }}: {{ preview.status }}</h2>
      <p class="text-sm">{{ Object.entries(counts).map(([a, n]) => `${n} ${a}`).join(', ') || 'No rows' }} · namespace {{ preview.source_ns }}</p>
      <div class="scroll" tabindex="0" role="region" aria-label="Rows in the preview table"><table class="table">
        <caption class="sr-only">Rows in the preview</caption>
        <thead><tr><th scope="col">Row</th><th scope="col">Source ID</th><th scope="col">Action</th><th scope="col">Reason</th><th scope="col">Decision</th></tr></thead>
        <tbody>
          <tr v-for="r in preview.rows" :key="r.row_no" :class="{'bg-amber-50': missing.includes(r.row_no)}">
            <td>{{ r.row_no }}</td><td class="mono">{{ r.source_id }}</td><td>{{ r.action }}</td>
            <td>{{ r.reason ?? '' }}{{ r.field ? ` (${r.field})` : '' }}</td>
            <td>
              <template v-if="r.action === 'conflict' && preview.status === 'previewed'">
                <label class="sr-only" :for="'dec-' + r.row_no">Decision for row {{ r.row_no }}</label>
                <select :id="'dec-' + r.row_no" v-model="choices[r.row_no].decision" class="field">
                  <option value="">Choose</option>
                  <option v-for="d in allowedDecisions(r)" :key="d" :value="d">{{ d === 'keep_register' ? 'Keep the register' : 'Take the import' }}</option>
                </select>
                <template v-if="needsReason(r, choices[r.row_no])">
                  <label class="label mt-1" :for="'why-' + r.row_no">Reason for reopening</label>
                  <input :id="'why-' + r.row_no" v-model="choices[r.row_no].reason" class="field">
                </template>
              </template>
              <span v-else>{{ r.resolution ?? '' }}</span>
            </td>
          </tr>
        </tbody>
      </table></div>
      <div v-if="preview.status === 'previewed'" class="flex gap-2">
        <button class="btn btn-primary" :disabled="state.busy" @click="apply">Apply {{ conflicts.length ? `with ${conflicts.length} decision(s)` : '' }}</button>
        <button class="btn" :disabled="state.busy" @click="discard">Discard</button>
      </div>
    </div>

    <h2 class="mb-2 text-lg font-semibold">History</h2>
    <p v-if="!history.length" class="text-sm">No imports yet.</p>
    <ul v-else class="text-sm"><li v-for="b in history" :key="b.id"><span class="mono">{{ b.id }}</span> · {{ b.source_ns }} · {{ b.status }} · {{ b.row_count }} rows · {{ b.created_at }}</li></ul>
  </section>
</template>
