<script setup lang="ts">
import { ref } from 'vue'
import { api, run, state, loadWallets } from '../store.ts'
import { show } from '../lib/amounts.ts'

const address = ref('')
const label = ref('')
const observed = ref<Record<string, any>>({})
async function add() {
  const r = await run(() => api.post('/api/v1/wallets', {address: address.value.trim(), label: label.value.trim()}), 'Wallet added. Ownership stays unverified.')
  if (r) { address.value = ''; label.value = ''; await loadWallets() }
}
async function rename(w: Record<string, any>) {
  const next = window.prompt('New label', w.label)
  if (next === null || next.trim() === w.label) return
  if (await run(() => api.patch(`/api/v1/wallets/item?id=${w.id}`, {label: next.trim()}), 'Label saved.')) await loadWallets()
}
async function archive(w: Record<string, any>, archived: boolean) {
  if (await run(() => api.patch(`/api/v1/wallets/item?id=${w.id}`, {archived}), archived ? 'Wallet archived. Its history is kept.' : 'Wallet restored.')) await loadWallets()
}
async function refresh(w: Record<string, any>) {
  const r = await run(() => api.post<Record<string, any>>(`/api/v1/wallets/item/observe?id=${w.id}`, {}))
  if (r) {
    observed.value[w.id] = r
    state.status = r.refreshed ? 'Balances read from the chain.' : r.skipped_reason === 'min_age' ? 'Balances were read under 60 s ago; showing those.' :
      r.skipped_reason === 'reads_disabled' ? 'Chain reads are off in this environment.' : 'No new read: ' + r.skipped_reason + '.'
  }
}
</script>

<template>
  <section aria-labelledby="wallets-h">
    <h1 id="wallets-h" class="mb-4 text-2xl font-bold">Watched wallets</h1>
    <p class="mb-4 text-sm">Ownership of every address is unverified: watching an address does not prove who controls it.</p>
    <form class="card mb-6 grid gap-4 sm:grid-cols-3" @submit.prevent="add">
      <div class="sm:col-span-2">
        <label class="label" for="w-address">Testnet address</label>
        <input id="w-address" v-model="address" class="field mono" required pattern="0x[0-9a-fA-F]{40}" autocomplete="off" spellcheck="false" placeholder="0x…">
      </div>
      <div>
        <label class="label" for="w-label">Label</label>
        <input id="w-label" v-model="label" class="field" required maxlength="120">
      </div>
      <div><button class="btn btn-primary" :disabled="state.busy">Add wallet</button></div>
    </form>
    <p v-if="!state.wallets.length" class="text-sm">No wallets yet.</p>
    <ul class="space-y-4">
      <li v-for="w in state.wallets" :key="w.id" class="card">
        <div class="flex flex-wrap items-start justify-between gap-2">
          <div>
            <h2 class="font-semibold">{{ w.label }} <span v-if="w.archived_at" class="text-sm font-normal text-stone-600">(archived)</span></h2>
            <p class="mono">{{ w.address }}</p>
            <p class="text-sm text-stone-700">Ownership unverified · <span class="mono">{{ w.id }}</span></p>
          </div>
          <div class="flex flex-wrap gap-2">
            <button v-if="!w.archived_at" class="btn" :disabled="state.busy" @click="refresh(w)">Read balances</button>
            <button class="btn" :disabled="state.busy" @click="rename(w)">Rename</button>
            <button class="btn" :disabled="state.busy" @click="archive(w, !w.archived_at)">{{ w.archived_at ? 'Restore' : 'Archive' }}</button>
          </div>
        </div>
        <div v-if="observed[w.id]?.observations.length" class="scroll mt-3" tabindex="0" role="region" aria-label="Balances table"><table class="table">
          <caption class="sr-only">Latest observations for {{ w.label }}</caption>
          <thead><tr><th scope="col">Asset</th><th scope="col">Status</th><th scope="col" class="text-right">Balance</th><th scope="col">Block</th><th scope="col">Finality</th></tr></thead>
          <tbody>
            <tr v-for="o in observed[w.id].observations" :key="o.id">
              <td>{{ o.asset_id.endsWith('slip44:60') ? 'ETH' : 'USDG' }}</td><td>{{ o.status }}</td>
              <td class="text-right tabular-nums">{{ o.status === 'ok' ? show(o.amount, o.asset_id) : 'Unknown' }}</td>
              <td>{{ o.block_number ?? 'none' }}</td><td>{{ o.finality ?? 'unknown' }}</td>
            </tr>
          </tbody>
        </table></div>
      </li>
    </ul>
  </section>
</template>
