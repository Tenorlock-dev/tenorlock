<script setup lang="ts">
// The form that records one obligation. A component of its own so the Obligations page can place it after the list
// once obligations exist (returning operators come to review them) and before it while there are none.
// It emits `recorded` after a confirmed creation, so the page reloads its list.
// Each submission carries a request key, kept until the creation is confirmed, so a repeat never records it twice.
// The key outlives this form (lib/requestKey.ts). While a creation is in flight, Record is disabled wherever this form
// is mounted, and the answer reaches the form that is mounted when it arrives. After an unknown outcome the next
// mount of the page comes back filled in as it was sent, once (the page takes the draft and passes it in as `refill`,
// because it may mount this form twice while its list loads), and sending it again is answered from the first request.
import { onScopeDispose, reactive, ref, type PropType } from 'vue'
import { api, run, state, activeWallets } from '../store.ts'
import { IN_FLIGHT_TEXT } from '../lib/api.ts'
import { ASSET_CHOICES, toBaseUnits } from '../lib/amounts.ts'
import { createForm, keyedCreate, takeUnclaimed, watchCreate, type ObligationDraft as Draft } from '../lib/requestKey.ts'

// A runtime declaration, so compiling this file needs no type from another file.
const props = defineProps({ refill: { type: Object as PropType<Draft | null>, default: null } })
const emit = defineEmits<{ recorded: [] }>()
const submission = createForm<Draft>('obligation')
const form = reactive<Draft>(props.refill ? {...props.refill}
  : {wallet_id: activeWallets()[0]?.id ?? '', asset: 'USDG', category: 'debt', funding: 'unfunded', outstanding: '', escrow: '', due_at: '', label: '', counterparty: ''})
const inFlight = ref(submission.inFlight)
takeUnclaimed(submission)   // a creation confirmed while this form was not mounted: the page loads its list anyway
// A confirmed creation clears the fields if they still hold what was sent, and reloads the list.
onScopeDispose(watchCreate(submission, {
  flight: on => { inFlight.value = on },
  confirmed: sent => {
    if (JSON.stringify(sent) === JSON.stringify({...form})) Object.assign(form, {outstanding: '', escrow: '', due_at: '', label: '', counterparty: ''})
    emit('recorded')
  }
}))
const formError = ref('')
async function create() {
  if (submission.inFlight) return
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
  await run(keyedCreate(submission, {...form}, () => body, (b, k) => api.post('/api/v1/obligations', b, k)), 'Obligation recorded.')
}
</script>

<template>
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
    <div class="sm:col-span-3"><button class="btn btn-primary" :disabled="state.busy || inFlight || !activeWallets().length">Record</button>
      <p v-if="inFlight" class="mt-2 text-sm">{{ IN_FLIGHT_TEXT }}</p></div>
  </form>
</template>
