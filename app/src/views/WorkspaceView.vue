<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { api, run, state, loadMe, deleteWorkspace, checkDeletion } from '../store.ts'
import { formatInstant } from '../lib/display.ts'

const confirmId = ref('')
// The delete button is filled only once the typed ID matches (the same test remove() applies); until then it is an
// outline, because the form on its own is not the confirmation.
const confirmed = computed(() => !!state.me && confirmId.value.trim() === state.me.workspace.id)
onMounted(loadMe)
async function reviewed() { if (await run(() => api.put('/api/v1/workspace/reviewed', {}), 'Register marked as reviewed now.')) await loadMe() }
async function exportAll() {
  const data = await run(() => api.get<Record<string, any>>('/api/v1/export'), 'Export ready. Keep the file somewhere safe: it holds your records.')
  if (!data) return
  const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], {type: 'application/json'}))
  const a = document.createElement('a')
  a.href = url
  a.download = `tenorlock-export-${new Date().toISOString().slice(0, 10)}.json`
  a.click()
  URL.revokeObjectURL(url)
}
async function remove() {
  if (confirmId.value.trim() !== state.me!.workspace.id) { state.error = 'Type the workspace ID exactly to confirm.'; return }
  // A confirmed deletion replaces the whole dashboard with the "Workspace deleted" state (App.vue).
  await deleteWorkspace(confirmId.value.trim())
}
</script>

<template>
  <section aria-labelledby="ws-h">
    <h1 id="ws-h" class="mb-4 text-2xl font-bold">Workspace</h1>
    <dl v-if="state.me" class="card mb-6 grid gap-2 sm:grid-cols-[12rem_1fr]">
      <dt class="font-semibold">Signed in as</dt><dd>{{ state.me.operator.email }}</dd>
      <dt class="font-semibold">Workspace</dt><dd class="mono">{{ state.me.workspace.id }}</dd>
      <dt class="font-semibold">Register last reviewed</dt><dd>{{ formatInstant(state.me.workspace.register_reviewed_at) }}</dd>
      <dt class="font-semibold">Ledger version</dt><dd>{{ state.me.workspace.ledger_version }}</dd>
    </dl>
    <div class="card mb-6 space-y-2">
      <h2 class="font-semibold">Review</h2>
      <p class="text-sm">Mark the register as reviewed when you have checked that every current obligation is recorded. Assessments show this date.</p>
      <button class="btn" :disabled="state.busy" @click="reviewed">Mark reviewed now</button>
    </div>
    <div class="card mb-6 space-y-2">
      <h2 class="font-semibold">Export</h2>
      <p class="text-sm">Downloads every record of this workspace as JSON.</p>
      <button class="btn" :disabled="state.busy" @click="exportAll">Download export</button>
    </div>
    <form class="card space-y-2 border-danger" @submit.prevent="remove">
      <h2 class="font-semibold text-danger">Delete this workspace</h2>
      <p class="text-sm">Deletes every record and revokes every agent at once. It cannot be undone here.</p>
      <label class="label" for="ws-confirm">Type the workspace ID to confirm</label>
      <input id="ws-confirm" v-model="confirmId" class="field mono max-w-md" autocomplete="off" spellcheck="false">
      <div class="flex flex-wrap gap-2">
        <button class="btn btn-danger" :class="{'btn-danger-confirm': confirmed || state.deletionUncertain}" :disabled="state.busy || state.deletionUncertain">Delete workspace</button>
        <button v-if="state.deletionUncertain" type="button" class="btn btn-primary" :disabled="state.busy" @click="checkDeletion">Check whether it was deleted</button>
      </div>
    </form>
  </section>
</template>
