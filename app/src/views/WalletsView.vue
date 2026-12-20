<script setup lang="ts">
import { ref } from 'vue'
import { api, run, say, state, loadWallets } from '../store.ts'
import { ASSET_CHOICES, show } from '../lib/amounts.ts'
import { observationText, refreshOutcome, type RefreshOutcome } from '../lib/onboarding.ts'
import { setup } from '../setup.ts'
import { codeText } from '../lib/display.ts'
import AppDialog from '../components/AppDialog.vue'

const dialog = ref<InstanceType<typeof AppDialog> | null>(null)

// The latest read per asset, from the coverage report the setup checklist already loads. Status only, no amount.
const readState = (id: string) => ((setup.coverage?.freshness ?? []) as Record<string, any>[]).filter(f => f.wallet_id === id)
  .map(f => `${f.asset_id.endsWith('slip44:60') ? 'ETH' : 'USDG'}: ${observationText(f.status).toLowerCase()}${f.status === 'ok' ? ', ' + codeText('freshness', f.freshness).toLowerCase() : ''}`).join(' · ')

const address = ref('')
const label = ref('')
const observed = ref<Record<string, any>>({})
// What the last "Read balances" of each wallet returned, per asset: claimed from each observation, never from the
// fact that the request finished.
const outcome = ref<Record<string, RefreshOutcome>>({})
const symbolOf = (id: string) => ASSET_CHOICES.find(a => a.id === id)?.symbol ?? id
async function add() {
  const r = await run(() => api.post('/api/v1/wallets', {address: address.value.trim(), label: label.value.trim()}), 'Wallet added. Ownership stays unverified.')
  if (r) { address.value = ''; label.value = ''; await loadWallets() }
}
async function rename(w: Record<string, any>) {
  await dialog.value!.open({title: `Rename ${w.label}`, confirm: 'Save', input: {label: 'New label', initial: w.label, maxlength: 120},
    action: next => next === w.label ? Promise.resolve(null) : api.patch(`/api/v1/wallets/item?id=${w.id}`, {label: next}),
    done: 'Label saved.', after: loadWallets})
}
async function archive(w: Record<string, any>, archived: boolean) {
  if (await run(() => api.patch(`/api/v1/wallets/item?id=${w.id}`, {archived}), archived ? 'Wallet archived. Its history is kept.' : 'Wallet restored.')) await loadWallets()
}
async function refresh(w: Record<string, any>) {
  const r = await run(() => api.post<Record<string, any>>(`/api/v1/wallets/item/observe?id=${w.id}`, {}))
  if (r) {
    const o = refreshOutcome(r, symbolOf)
    observed.value[w.id] = r
    outcome.value[w.id] = o
    say(o.text, o.tone)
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
    <p v-if="!state.wallets.length" class="text-sm">No wallets yet. Add one above, then read its balance.</p>
    <ul class="space-y-4">
      <li v-for="w in state.wallets" :key="w.id" class="card">
        <div class="flex flex-wrap items-start justify-between gap-2">
          <div>
            <h2 class="font-semibold">{{ w.label }} <span v-if="w.archived_at" class="text-sm font-normal text-stone-600">(archived)</span></h2>
            <p class="mono">{{ w.address }}</p>
            <p class="text-sm text-stone-700">Ownership unverified</p>
            <p v-if="!w.archived_at && readState(w.id)" class="text-sm text-stone-700">Balance {{ readState(w.id) }}</p>
          </div>
          <div class="flex flex-wrap gap-2">
            <button v-if="!w.archived_at" class="btn" :disabled="state.busy" @click="refresh(w)">Read balances</button>
            <button class="btn" :disabled="state.busy" :aria-label="'Rename ' + w.label" @click="rename(w)">Rename</button>
            <button class="btn" :disabled="state.busy" :aria-label="(w.archived_at ? 'Restore ' : 'Archive ') + w.label" @click="archive(w, !w.archived_at)">{{ w.archived_at ? 'Restore' : 'Archive' }}</button>
          </div>
        </div>
        <ul v-if="outcome[w.id]?.assets.length" class="mt-3 space-y-1 text-sm" :aria-label="'Result of the last read for ' + w.label">
          <li v-for="a in outcome[w.id].assets" :key="a.asset_id" :class="a.outcome === 'read' ? 'text-green-800' : 'font-medium text-amber-900'">{{ a.text }}</li>
        </ul>
        <div v-if="observed[w.id]?.observations.length" class="scroll mt-3" tabindex="0" role="region" :aria-label="'Balances table for ' + w.label"><table class="table">
          <caption class="sr-only">Latest observations for {{ w.label }}</caption>
          <thead><tr><th scope="col">Asset</th><th scope="col">Status</th><th scope="col" class="text-right">Balance</th><th scope="col">Block</th><th scope="col">Finality</th></tr></thead>
          <tbody>
            <tr v-for="o in observed[w.id].observations" :key="o.id">
              <td>{{ o.asset_id.endsWith('slip44:60') ? 'ETH' : 'USDG' }}</td><td>{{ observationText(o.status) }}</td>
              <td class="text-right tabular-nums">{{ o.status === 'ok' ? show(o.amount, o.asset_id) : 'Unknown' }}</td>
              <td>{{ o.block_number ?? 'None' }}</td><td>{{ o.finality ? codeText('finality', o.finality) : 'Unknown' }}</td>
            </tr>
          </tbody>
        </table></div>
      </li>
    </ul>
    <AppDialog ref="dialog" />
  </section>
</template>
