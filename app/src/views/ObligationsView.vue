<script setup lang="ts">
import { computed, onMounted, reactive, ref } from 'vue'
import { api, run, state, activeWallets } from '../store.ts'
import { ASSET_CHOICES, show, toBaseUnits } from '../lib/amounts.ts'

type Row = Record<string, any>
const rows = ref<Row[]>([])
const filter = ref('')
const form = reactive({wallet_id: activeWallets()[0]?.id ?? '', asset: 'USDG', category: 'debt', funding: 'unfunded', outstanding: '', escrow: '', due_at: '', label: '', counterparty: ''})
const formError = ref('')
const walletLabel = (id: string) => state.wallets.find(w => w.id === id)?.label ?? id
const shown = computed(() => rows.value.filter(r => !filter.value || r.wallet_id === filter.value))
async function load() {
  const r = await run(() => api.get<{obligations: Row[]}>('/api/v1/obligations'))
  if (r) rows.value = r.obligations
}
async function create() {
  formError.value = ''
  const outstanding = form.funding === 'escrow_funded' ? {ok: true as const, value: '0'} : toBaseUnits(form.outstanding, form.asset)
  if (!outstanding.ok) { formError.value = 'Outstanding: ' + outstanding.message; return }
  let escrow: string | undefined
  if (form.funding !== 'unfunded') {
    const e = toBaseUnits(form.escrow, form.asset)
    if (!e.ok) { formError.value = 'Escrowed amount: ' + e.message; return }
    escrow = e.value
  }
  const body = {wallet_id: form.wallet_id, asset_id: form.asset, category: form.category, funding: form.funding, outstanding: outstanding.value,
    ...(escrow ? {escrow_funded_amount: escrow} : {}), due_at: form.due_at, label: form.label.trim(), ...(form.counterparty.trim() ? {counterparty: form.counterparty.trim()} : {})}
  if (await run(() => api.post('/api/v1/obligations', body), 'Obligation recorded.')) {
    Object.assign(form, {outstanding: '', escrow: '', due_at: '', label: '', counterparty: ''})
    await load()
  }
}
async function move(r: Row, to: 'settle' | 'cancel' | 'reopen') {
  let reason: string | undefined
  if (to === 'reopen') {
    const given = window.prompt('Why is this obligation being reopened?')
    if (!given?.trim()) return
    reason = given.trim()
  }
  const done = {settle: 'Marked as settled.', cancel: 'Cancelled.', reopen: 'Reopened.'}[to]
  if (await run(() => api.post(`/api/v1/obligations/item/${to}?id=${r.id}`, {expected_revision: r.revision, ...(reason ? {reason} : {})}), done)) await load()
}
async function pay(r: Row) {
  const given = window.prompt(`New outstanding amount in ${r.asset_id.endsWith('slip44:60') ? 'ETH' : 'USDG'} (lower than now for a partial payment)`)
  if (given === null) return
  const parsed = toBaseUnits(given, r.asset_id)
  if (!parsed.ok) { state.error = parsed.message; return }
  if (await run(() => api.patch(`/api/v1/obligations/item?id=${r.id}`, {expected_revision: r.revision, outstanding: parsed.value}), 'Outstanding amount updated.')) await load()
}
onMounted(load)
</script>

<template>
  <section aria-labelledby="obl-h">
    <h1 id="obl-h" class="mb-4 text-2xl font-bold">Obligations</h1>
    <form class="card mb-6 grid gap-4 sm:grid-cols-3" @submit.prevent="create" aria-labelledby="obl-new-h">
      <h2 id="obl-new-h" class="text-lg font-semibold sm:col-span-3">Record an obligation</h2>
      <div><label class="label" for="o-wallet">Wallet</label>
        <select id="o-wallet" v-model="form.wallet_id" class="field" required><option v-for="w in activeWallets()" :key="w.id" :value="w.id">{{ w.label }}</option></select></div>
      <div><label class="label" for="o-asset">Asset</label>
        <select id="o-asset" v-model="form.asset" class="field"><option v-for="a in ASSET_CHOICES" :key="a.id" :value="a.symbol">{{ a.symbol }}</option></select></div>
      <div><label class="label" for="o-cat">Category</label>
        <select id="o-cat" v-model="form.category" class="field"><option value="debt">Debt</option><option value="promise">Promise</option></select></div>
      <div><label class="label" for="o-fund">Funding</label>
        <select id="o-fund" v-model="form.funding" class="field"><option value="unfunded">Unfunded</option><option value="partially_funded">Partially funded in escrow</option><option value="escrow_funded">Fully funded in escrow</option></select></div>
      <div v-if="form.funding !== 'escrow_funded'"><label class="label" for="o-out">Outstanding from the wallet</label>
        <input id="o-out" v-model="form.outstanding" class="field" inputmode="decimal" required></div>
      <div v-if="form.funding !== 'unfunded'"><label class="label" for="o-esc">Amount in escrow</label>
        <input id="o-esc" v-model="form.escrow" class="field" inputmode="decimal" required></div>
      <div><label class="label" for="o-due">Due date</label><input id="o-due" v-model="form.due_at" type="date" class="field" required></div>
      <div><label class="label" for="o-label">Label</label><input id="o-label" v-model="form.label" class="field" required maxlength="120"></div>
      <div><label class="label" for="o-cp">Counterparty (optional)</label><input id="o-cp" v-model="form.counterparty" class="field" maxlength="120"></div>
      <p v-if="formError" role="alert" class="text-sm text-red-800 sm:col-span-3">{{ formError }}</p>
      <div class="sm:col-span-3"><button class="btn btn-primary" :disabled="state.busy || !activeWallets().length">Record</button></div>
    </form>

    <div class="mb-3 flex items-end gap-2">
      <div><label class="label" for="o-filter">Show wallet</label>
        <select id="o-filter" v-model="filter" class="field"><option value="">All wallets</option><option v-for="w in state.wallets" :key="w.id" :value="w.id">{{ w.label }}</option></select></div>
    </div>
    <p v-if="!shown.length" class="text-sm">No obligations.</p>
    <div v-else class="scroll card" tabindex="0" role="region" aria-label="Obligations table"><table class="table">
      <caption class="sr-only">Obligations</caption>
      <thead><tr><th scope="col">Label</th><th scope="col">Wallet</th><th scope="col">Status</th><th scope="col">Due</th><th scope="col" class="text-right">Outstanding</th><th scope="col">Source</th><th scope="col">Actions</th></tr></thead>
      <tbody>
        <tr v-for="r in shown" :key="r.id">
          <td>{{ r.label }}<span class="block text-xs text-stone-600">{{ r.category }}, {{ r.funding.replace('_', ' ') }}</span></td>
          <td>{{ walletLabel(r.wallet_id) }}</td><td>{{ r.status }}</td><td>{{ r.due_at }}</td>
          <td class="text-right tabular-nums">{{ show(r.outstanding, r.asset_id) }}</td>
          <td class="mono">{{ r.source_ns }}/{{ r.source_id }} · rev {{ r.revision }}</td>
          <td class="whitespace-nowrap">
            <template v-if="r.status === 'open'">
              <button class="btn mr-1" :disabled="state.busy" @click="pay(r)">Update amount</button>
              <button class="btn mr-1" :disabled="state.busy" @click="move(r, 'settle')">Settle</button>
              <button class="btn btn-danger" :disabled="state.busy" @click="move(r, 'cancel')">Cancel</button>
            </template>
            <button v-else class="btn" :disabled="state.busy" @click="move(r, 'reopen')">Reopen</button>
          </td>
        </tr>
      </tbody>
    </table></div>
  </section>
</template>
