<script setup lang="ts">
import { onMounted, ref } from 'vue'
import { api, run, state } from '../store.ts'
import { shared } from '../setup.ts'
import { show, toBaseUnits, assetOf } from '../lib/amounts.ts'

const reserves = ref<Record<string, any>[]>([])
const drafts = ref<Record<string, string>>({})
const errors = ref<Record<string, string>>({})
const key = (r: Record<string, any>) => r.wallet_id + '|' + r.asset_id
const walletLabel = (id: string) => state.wallets.find(w => w.id === id)?.label ?? id
async function load() { const r = await run(() => shared<{reserves: Record<string, any>[]}>('/api/v1/reserves')); if (r) reserves.value = r.reserves }
async function save(r: Record<string, any>) {
  const parsed = toBaseUnits(drafts.value[key(r)] ?? '', r.asset_id)
  if (!parsed.ok) { errors.value[key(r)] = parsed.message; return }
  errors.value[key(r)] = ''
  const body = {amount: parsed.value, ...(r.revision !== null ? {expected_revision: r.revision} : {})}
  if (await run(() => api.put(`/api/v1/reserves/item?wallet=${r.wallet_id}&asset=${encodeURIComponent(r.asset_id)}`, body), 'Reserve saved.')) {
    drafts.value[key(r)] = ''
    await load()
  }
}
onMounted(load)
</script>

<template>
  <section aria-labelledby="reserves-h">
    <h1 id="reserves-h" class="mb-4 text-2xl font-bold">Reserves</h1>
    <p class="mb-4 text-sm">A reserve is an amount you keep aside. It is deducted before anything counts as available. Until one is set, even 0, a result is unavailable.</p>
    <p v-if="!reserves.length" class="text-sm">No wallet yet. <a href="#wallets" class="underline">Add a wallet</a> first.</p>
    <div v-else class="scroll card" tabindex="0" role="region" aria-label="Reserves table"><table class="table">
      <caption class="sr-only">Reserve per wallet and asset</caption>
      <thead><tr><th scope="col">Wallet</th><th scope="col">Asset</th><th scope="col" class="text-right">Reserve</th><th scope="col">New amount</th></tr></thead>
      <tbody>
        <tr v-for="r in reserves" :key="key(r)">
          <td>{{ walletLabel(r.wallet_id) }}</td>
          <td>{{ assetOf(r.asset_id).symbol }}</td>
          <td class="amount text-right">{{ r.status === 'set' ? show(r.amount, r.asset_id) : 'Not set' }}<span v-if="r.status !== 'set'" class="block whitespace-normal text-xs text-muted">Needed for a result</span></td>
          <td>
            <form class="flex flex-wrap items-start gap-2" @submit.prevent="save(r)">
              <label class="sr-only" :for="'res-' + key(r)">New reserve for {{ walletLabel(r.wallet_id) }}, {{ assetOf(r.asset_id).symbol }}</label>
              <input :id="'res-' + key(r)" v-model="drafts[key(r)]" class="field w-36" inputmode="decimal" required
                     :aria-invalid="errors[key(r)] ? 'true' : undefined" :aria-describedby="errors[key(r)] ? 'res-err-' + key(r) : undefined">
              <button class="btn" :disabled="state.busy">Save</button>
              <p v-if="errors[key(r)]" :id="'res-err-' + key(r)" class="w-full text-sm text-danger">{{ errors[key(r)] }}</p>
            </form>
          </td>
        </tr>
      </tbody>
    </table></div>
  </section>
</template>
