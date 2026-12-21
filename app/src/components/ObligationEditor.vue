<script setup lang="ts">
// Edit an open obligation: every field the existing PATCH /api/v1/obligations/item accepts (label, due date,
// counterparty, category, funding, outstanding, amount in escrow). Only changed fields are sent, with the revision
// the row was loaded at, so a concurrent change is refused rather than overwritten. The API checks every rule.
// Saving follows the same rules as AppDialog (lib/pending.ts): sent once, the dialog stays open and announces
// progress until the outcome is known, a refusal can be corrected, and an unknown result offers only "Close and check".
// A refusal because the obligation changed after it was opened reads the current version and reloads the list: the
// operator's edits are kept, untouched fields take the current values (so saving again cannot undo the other change),
// and the message says what changed. If it is no longer open, or cannot be read, only closing is offered.
import { computed, nextTick, reactive, ref } from 'vue'
import { api, state } from '../store.ts'
import { noteWrite } from '../setup.ts'
import { send, SLOW_TEXT, type Outcome } from '../lib/pending.ts'
import { toBaseUnits, assetOf } from '../lib/amounts.ts'
import { obligationChanges, type EditForm } from '../lib/edits.ts'
import { editFormFor, rebaseEdit, staleEditText, STALE_UNREAD_TEXT } from '../lib/obligationList.ts'
import { keepFocus } from '../lib/focus.ts'

type Row = Record<string, any>
const el = ref<HTMLDialogElement | null>(null)
const row = ref<Row | null>(null)
const form = reactive<EditForm>({label: '', due: '', counterparty: '', category: 'debt', funding: 'unfunded', outstanding: '', escrow: ''})
const error = ref('')
const phase = ref<'idle' | 'working' | 'slow' | 'failed' | 'uncertain' | 'blocked'>('idle')
const busy = computed(() => phase.value === 'working' || phase.value === 'slow')
let settle: ((saved: boolean) => void) | null = null
let opener: Element | null = null
let reload: () => Promise<unknown> = async () => undefined

// after reloads the list; it runs before the dialog closes, so focus returns to a current page.
function open(r: Row, after?: () => Promise<unknown>): Promise<boolean> {
  row.value = r
  reload = after ?? (async () => undefined)
  phase.value = 'idle'
  opener = document.activeElement
  Object.assign(form, editFormFor(r))
  error.value = ''
  void nextTick(() => el.value?.showModal())   // after the form renders, so focus starts on the first field
  return new Promise(resolve => { settle = resolve })
}
function finish(saved: boolean) {
  const s = settle
  settle = null
  phase.value = 'idle'
  if (el.value?.open) el.value.close()
  s?.(saved)
  void nextTick(() => keepFocus(opener))
}
async function save() {
  if (busy.value || phase.value === 'uncertain' || phase.value === 'blocked') return     // one request per dialog
  const r = row.value!
  const result = obligationChanges(r, form, (text: string) => toBaseUnits(text, r.asset_id))
  if (!result.ok) { error.value = result.message; return }
  if (!Object.keys(result.changes).length) { error.value = 'Nothing has changed.'; return }
  error.value = ''
  phase.value = 'working'
  state.status = ''   // as run() does: each success is one change to the status line
  noteWrite()
  const outcome = await send(() => api.patch(`/api/v1/obligations/item?id=${r.id}`, {expected_revision: r.revision, ...result.changes}),
    {onSlow: () => { if (phase.value === 'working') phase.value = 'slow' }, onLate: late})
  await settleOutcome(outcome)
}
async function settleOutcome(o: Outcome) {
  if (o.kind === 'done') { state.error = ''; state.status = 'Obligation updated.'; await reload(); return finish(true) }
  if (o.kind === 'signed_out') { state.signedOut = true; return finish(false) }
  if (o.kind === 'failed' && o.stale) return recover()
  phase.value = o.kind
  error.value = o.message
}
// After a stale refusal: one read of the current version, and the list behind is reloaded. Nothing is sent again.
async function recover() {
  const loaded = row.value!
  let current: Row | null = null
  try { current = await api.get<Row>(`/api/v1/obligations/item?id=${encodeURIComponent(loaded.id)}`) } catch { /* shown as not read */ }
  await reload()
  if (!current) { phase.value = 'blocked'; error.value = STALE_UNREAD_TEXT; return }
  const {form: next, both} = rebaseEdit({...form}, loaded, current)
  error.value = staleEditText(loaded, current, both)
  if (current.status !== 'open') { phase.value = 'blocked'; return }
  row.value = current
  Object.assign(form, next)
  phase.value = 'failed'
}
function late(o: Outcome) {
  if (o.kind === 'done') state.status = 'Obligation updated.'
  if (o.kind === 'failed') state.error = o.stale ? 'Someone changed this obligation after you opened it, so nothing was saved. The list has been read again.' : o.message
  void reload()
  if (o.kind === 'done' && settle) finish(true)
}
function dismiss() {
  if (busy.value) return
  const wasUncertain = phase.value === 'uncertain'
  finish(false)
  if (wasUncertain) { state.status = 'Check the list: the last change may or may not have been applied.'; void reload() }
}
function onKeydown(event: KeyboardEvent) { if (event.key === 'Escape' && busy.value) event.preventDefault() }
function onCancel(event: Event) {
  if (busy.value) { event.preventDefault(); return }
  if (phase.value === 'uncertain' || phase.value === 'blocked') { event.preventDefault(); dismiss() }
}
function onClose() {
  if (busy.value) { el.value?.showModal(); return }
  if (settle) finish(false)
}
defineExpose({open})
</script>

<template>
  <dialog ref="el" class="card m-auto w-[min(40rem,calc(100vw-2rem))] p-0 backdrop:bg-ink/40" aria-labelledby="oe-t" @keydown="onKeydown" @cancel="onCancel" @close="onClose">
    <form v-if="row" class="grid gap-3 p-4 sm:grid-cols-2" novalidate :aria-busy="busy ? 'true' : 'false'" @submit.prevent="save">
      <h2 id="oe-t" class="text-lg font-semibold sm:col-span-2">Edit {{ row.label }}</h2>
      <p class="text-sm text-muted sm:col-span-2">Wallet and asset ({{ assetOf(row.asset_id).symbol }}) cannot change. To move it, cancel this one and record a new one.</p>
      <div class="sm:col-span-2"><label class="label" for="oe-label">Label</label><input id="oe-label" v-model="form.label" class="field" :readonly="busy || phase === 'uncertain' || phase === 'blocked'" maxlength="120" required></div>
      <div><label class="label" for="oe-due">Due date</label><input id="oe-due" v-model="form.due" type="date" class="field" :readonly="busy || phase === 'uncertain' || phase === 'blocked'" required></div>
      <div><label class="label" for="oe-cp">Counterparty (optional)</label><input id="oe-cp" v-model="form.counterparty" class="field" :readonly="busy || phase === 'uncertain' || phase === 'blocked'" maxlength="120"></div>
      <div><label class="label" for="oe-cat">Category</label>
        <select id="oe-cat" v-model="form.category" class="field" :disabled="busy || phase === 'uncertain' || phase === 'blocked'"><option value="debt">Debt</option><option value="promise">Promise</option></select></div>
      <div><label class="label" for="oe-fund">Funding</label>
        <select id="oe-fund" v-model="form.funding" class="field" :disabled="busy || phase === 'uncertain' || phase === 'blocked'"><option value="unfunded">Unfunded</option><option value="partially_funded">Partly funded in escrow</option><option value="escrow_funded">Fully funded in escrow</option></select></div>
      <div v-if="form.funding !== 'escrow_funded'"><label class="label" for="oe-out">Outstanding from the wallet ({{ assetOf(row.asset_id).symbol }})</label>
        <input id="oe-out" v-model="form.outstanding" class="field" :readonly="busy || phase === 'uncertain' || phase === 'blocked'" inputmode="decimal" required></div>
      <div v-if="form.funding !== 'unfunded'"><label class="label" for="oe-esc">Amount in escrow ({{ assetOf(row.asset_id).symbol }})</label>
        <input id="oe-esc" v-model="form.escrow" class="field" :readonly="busy || phase === 'uncertain' || phase === 'blocked'" inputmode="decimal" required></div>
      <p v-if="error" role="alert" class="text-sm sm:col-span-2" :class="phase === 'uncertain' ? 'text-unknown-ink' : 'text-danger'">{{ error }}</p>
      <p role="status" class="text-sm sm:col-span-2" :class="busy ? '' : 'sr-only'">{{ phase === 'working' ? 'Saving. Keep this open until it finishes.' : phase === 'slow' ? SLOW_TEXT : '' }}</p>
      <div class="flex flex-wrap justify-end gap-2 sm:col-span-2">
        <!-- aria-disabled, not disabled, so keyboard focus stays on the button while the request runs. -->
        <button type="button" class="btn" :class="busy ? 'btn-busy' : ''" :aria-disabled="busy ? 'true' : undefined" @click="dismiss">
          {{ phase === 'uncertain' || phase === 'blocked' ? 'Close and check' : 'Cancel' }}</button>
        <button v-if="phase !== 'uncertain' && phase !== 'blocked'" type="submit" class="btn btn-primary" :class="busy ? 'btn-busy' : ''"
                :aria-disabled="busy ? 'true' : undefined">{{ busy ? 'Saving…' : 'Save changes' }}</button>
      </div>
    </form>
  </dialog>
</template>
