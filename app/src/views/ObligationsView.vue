<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { api, run, state, activeWallets } from '../store.ts'
import { show } from '../lib/amounts.ts'
import { assetSymbol, codeText, formatDue, sourceText } from '../lib/display.ts'
import AppDialog from '../components/AppDialog.vue'
import ObligationEditor from '../components/ObligationEditor.vue'
import ObligationForm from '../components/ObligationForm.vue'
import { closingEffect } from '../lib/edits.ts'
import { pastDue, reopenReason, schedulePairs, schedulePath, splitRows } from '../lib/obligationList.ts'
import { shared } from '../setup.ts'
import { createForm, takeRefill, type ObligationDraft } from '../lib/requestKey.ts'

type Row = Record<string, any>
const rows = ref<Row[]>([])
const loaded = ref(false)
const filter = ref('')
const overdue = ref<Set<string>>(new Set())
const unchecked = ref<{walletId: string, assetId: string}[]>([])
const dialog = ref<InstanceType<typeof AppDialog> | null>(null)
const editor = ref<InstanceType<typeof ObligationEditor> | null>(null)
const walletLabel = (id: string) => state.wallets.find(w => w.id === id)?.label ?? id
const shown = computed(() => rows.value.filter(r => !filter.value || r.wallet_id === filter.value))
// Open obligations first; settled and cancelled after them. Returning operators see the list before the record form.
const groups = computed(() => {
  const {open, closed} = splitRows(shown.value)
  return [{key: 'open', title: `Open (${open.length})`, rows: open}, {key: 'closed', title: `Settled and cancelled (${closed.length})`, rows: closed}]
    .filter(g => g.rows.length)
})
const listFirst = computed(() => loaded.value && rows.value.length > 0)
// A draft left by a create of unknown outcome, taken once by this page rather than by the form: the form sits before
// the list until rows have loaded and after it once they have, so one visit may mount it twice. A confirmed create
// drops it.
const refill = ref<ObligationDraft | null>(takeRefill(createForm<ObligationDraft>('obligation')))
function recorded() { refill.value = null; load() }
const uncheckedText = computed(() => unchecked.value.map(p => `${walletLabel(p.walletId)} (${assetSymbol(p.assetId)})`).join(', '))
async function load() {
  const r = await run(() => shared<{obligations: Row[]}>('/api/v1/obligations'))   // shared with the attention summary's read
  if (!r) return
  rows.value = r.obligations
  loaded.value = true
  await loadMarks(r.obligations)
}
// Past-due marks from the schedule route: the API's own rule (due strictly before its as_of), never this browser's
// clock. The paths are the attention summary's, so a read already in flight for it is shared. A failed read leaves
// its rows unmarked and says so.
let marksFor = 0
async function loadMarks(list: Row[]) {
  const mine = ++marksFor
  const results = await Promise.all(schedulePairs(list).map(p => shared<Row>(schedulePath(p.walletId, p.assetId))
    .then(result => ({...p, result}), () => ({...p, result: null}))))
  if (mine !== marksFor || state.ended) return
  const m = pastDue(results)
  overdue.value = m.overdue
  unchecked.value = m.unchecked
}
// A status change, sent once from a dialog with the revision the row was loaded at: a repeat or a stale copy is
// refused by the API instead of being applied twice.
const transition = (r: Row, to: 'settle' | 'cancel' | 'reopen', reason?: string) =>
  api.post(`/api/v1/obligations/item/${to}?id=${r.id}`, {expected_revision: r.revision, ...(reason ? {reason} : {})})
// Settling or cancelling is undone only by reopening with a reason, so both ask first, saying what it changes.
async function confirmMove(r: Row, to: 'settle' | 'cancel') {
  const message = closingEffect(r.funding, show(r.outstanding, r.asset_id))
  const ask = to === 'settle'
    ? {title: `Mark ${r.label} as settled?`, confirm: 'Mark as settled', dismiss: 'Keep it open', message}
    : {title: `Cancel ${r.label}?`, confirm: 'Cancel obligation', dismiss: 'Keep it open', danger: true, message}
  await dialog.value!.open({...ask, action: () => transition(r, to), done: to === 'settle' ? 'Marked as settled.' : 'Cancelled.', after: load})
}
async function reopen(r: Row) {
  await dialog.value!.open({title: `Reopen ${r.label}`, message: 'It counts as open again from now. The reason is kept in its history.',
    confirm: 'Reopen', input: {label: 'Why is it being reopened?', maxlength: 500, validate: reopenReason},
    action: reason => transition(r, 'reopen', reason as string), done: 'Reopened.', after: load})
}
async function edit(r: Row) { await editor.value!.open(r, load) }
onMounted(load)
</script>

<template>
  <section aria-labelledby="obl-h">
    <h1 id="obl-h" class="mb-4 text-2xl font-bold">Obligations</h1>
    <p class="mb-4 text-sm">Record what each wallet has promised or owes, with its due date. Only what is recorded here is deducted. For many at once, use Imports.</p>
    <p v-if="!activeWallets().length" class="mb-4 text-sm">No wallet yet. <a href="#wallets" class="underline">Add a wallet</a> first.</p>
    <ObligationForm v-if="!listFirst" :refill="refill" @recorded="recorded" />

    <section v-if="loaded" class="mb-6" aria-labelledby="obl-list-h">
      <h2 id="obl-list-h" class="mb-2 text-lg font-semibold">Recorded obligations</h2>
      <div class="mb-3 flex items-end gap-2">
        <div><label class="label" for="o-filter">Show wallet</label>
          <select id="o-filter" v-model="filter" class="field"><option value="">All wallets</option><option v-for="w in state.wallets" :key="w.id" :value="w.id">{{ w.label }}</option></select></div>
      </div>
      <p v-if="uncheckedText" class="mb-3 text-sm text-unknown-ink">Past-due marks could not be checked for {{ uncheckedText }}, so those rows show none. A due date never removes an obligation either way.</p>
      <p v-if="!shown.length" class="text-sm">No obligations.</p>
      <template v-else>
        <div class="scroll card hidden sm:block" tabindex="0" role="region" aria-label="Obligations table"><table class="table">
          <caption class="sr-only">Obligations, open first</caption>
          <thead><tr><th scope="col">Label</th><th scope="col">Wallet</th><th scope="col">Status</th><th scope="col">Due</th><th scope="col" class="text-right">Outstanding</th><th scope="col">Source</th><th scope="col">Actions</th></tr></thead>
          <tbody v-for="g in groups" :key="g.key">
            <tr><th colspan="7" scope="colgroup" class="bg-paper text-left">{{ g.title }}</th></tr>
            <tr v-for="r in g.rows" :key="r.id">
              <td>{{ r.label }}<span class="block text-xs text-muted">{{ codeText('category', r.category) }}, {{ codeText('funding', r.funding).toLowerCase() }}{{ r.counterparty ? ', to ' + r.counterparty : '' }}</span></td>
              <td>{{ walletLabel(r.wallet_id) }}</td>
              <td><span class="whitespace-nowrap"><span class="pill">{{ codeText('status', r.status) }}</span><span v-if="overdue.has(r.id)" class="ml-1 whitespace-nowrap rounded bg-unknown-bg px-1.5 text-xs font-semibold text-unknown-ink">Past due</span></span></td>
              <td>{{ formatDue(r.due_at) }}</td>
              <td class="amount text-right">{{ show(r.outstanding, r.asset_id) }}</td>
              <td>{{ sourceText(r.source_ns, r.source_id) }}</td>
              <td class="whitespace-nowrap">
                <template v-if="r.status === 'open'">
                  <button class="btn mr-1" :disabled="state.busy" :aria-label="'Edit ' + r.label" @click="edit(r)">Edit</button>
                  <button class="btn mr-1" :disabled="state.busy" :aria-label="'Settle ' + r.label" @click="confirmMove(r, 'settle')">Settle</button>
                  <button class="btn btn-danger" :disabled="state.busy" :aria-label="'Cancel ' + r.label" @click="confirmMove(r, 'cancel')">Cancel</button>
                </template>
                <button v-else class="btn" :disabled="state.busy" :aria-label="'Reopen ' + r.label" @click="reopen(r)">Reopen</button>
              </td>
            </tr>
          </tbody>
        </table></div>
        <!-- Below the small breakpoint: one card per obligation, its actions in view without scrolling sideways. -->
        <div class="space-y-5 sm:hidden">
          <section v-for="g in groups" :key="'c-' + g.key" :aria-labelledby="'obl-g-' + g.key">
            <h3 :id="'obl-g-' + g.key" class="mb-2 font-semibold">{{ g.title }}</h3>
            <ul class="space-y-3">
              <li v-for="r in g.rows" :key="r.id" class="card">
                <p class="font-semibold">{{ r.label }}<span v-if="overdue.has(r.id)" class="ml-1 whitespace-nowrap rounded bg-unknown-bg px-1.5 text-xs font-semibold text-unknown-ink">Past due</span></p>
                <p class="text-xs text-muted">{{ codeText('category', r.category) }}, {{ codeText('funding', r.funding).toLowerCase() }}{{ r.counterparty ? ', to ' + r.counterparty : '' }}</p>
                <dl class="mt-2 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-sm">
                  <dt class="text-muted">Status</dt><dd><span class="pill">{{ codeText('status', r.status) }}</span></dd>
                  <dt class="text-muted">Due</dt><dd>{{ formatDue(r.due_at) }}</dd>
                  <dt class="text-muted">Outstanding</dt><dd class="amount">{{ show(r.outstanding, r.asset_id) }}</dd>
                  <dt class="text-muted">Wallet</dt><dd>{{ walletLabel(r.wallet_id) }}</dd>
                  <dt class="text-muted">Source</dt><dd class="break-words">{{ sourceText(r.source_ns, r.source_id) }}</dd>
                </dl>
                <div class="mt-3 flex flex-wrap gap-2">
                  <template v-if="r.status === 'open'">
                    <button class="btn" :disabled="state.busy" :aria-label="'Edit ' + r.label" @click="edit(r)">Edit</button>
                    <button class="btn" :disabled="state.busy" :aria-label="'Settle ' + r.label" @click="confirmMove(r, 'settle')">Settle</button>
                    <button class="btn btn-danger" :disabled="state.busy" :aria-label="'Cancel ' + r.label" @click="confirmMove(r, 'cancel')">Cancel</button>
                  </template>
                  <button v-else class="btn" :disabled="state.busy" :aria-label="'Reopen ' + r.label" @click="reopen(r)">Reopen</button>
                </div>
              </li>
            </ul>
          </section>
        </div>
      </template>
    </section>

    <ObligationForm v-if="listFirst" :refill="refill" @recorded="recorded" />
    <AppDialog ref="dialog" />
    <ObligationEditor ref="editor" />
  </section>
</template>
