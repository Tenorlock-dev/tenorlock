<script setup lang="ts">
// An accessible replacement for window.prompt and window.confirm. The native <dialog> opened with showModal()
// keeps focus inside, closes on Escape and returns focus to what opened it. One question at a time; the caller
// awaits the answer: the entered text (prompt), true (confirm) or null when nothing was done.
// The form never submits anywhere: the CSP allows no form action, and the answer is handed back in script.
// With an action, the dialog sends it once and stays open until the outcome is known (lib/pending.ts):
//   - while it runs, neither the dismiss button nor Escape can close the dialog, and the state is announced;
//   - a refusal is shown inside and can be corrected and tried again (nothing was applied);
//   - an unknown result offers no retry, only "Close and check", which reloads the list;
//   - a refusal because the record changed meanwhile reloads the page and offers only closing: retrying the same
//     copy can never succeed.
// Before anything is sent, Escape and the dismiss button close it as usual.
import { computed, nextTick, ref } from 'vue'
import { state } from '../store.ts'
import { noteWrite } from '../setup.ts'
import { keepFocus } from '../lib/focus.ts'
import { send, SLOW_TEXT, type Outcome } from '../lib/pending.ts'
import { STALE_DIALOG_TEXT } from '../lib/obligationList.ts'

type Answer = string | true
type Ask = {
  title: string, message?: string, confirm: string, danger?: boolean,
  dismiss?: string   // the label of the button that closes without acting; "Cancel" unless that word is the action
  // When set, the dialog asks for text. validate returns an error message, or null when the value is fine.
  input?: {label: string, initial?: string, inputmode?: 'text' | 'decimal', maxlength?: number, validate?: (value: string) => string | null}
  // The request to send. It throws on failure (an ApiError); the dialog decides what the failure means.
  action?: (answer: Answer) => Promise<unknown>
  done?: string                     // the page status after success
  after?: () => Promise<unknown>    // reloads what the action changed, after success or an unknown result
}
const el = ref<HTMLDialogElement | null>(null)
const field = ref<HTMLInputElement | null>(null)
const ask = ref<Ask | null>(null)
const value = ref('')
const error = ref('')          // input validation, next to the field
const phase = ref<'idle' | 'working' | 'slow' | 'failed' | 'uncertain' | 'blocked'>('idle')
const outcomeText = ref('')
const busy = computed(() => phase.value === 'working' || phase.value === 'slow')
let settle: ((answer: Answer | null) => void) | null = null
let opener: Element | null = null
let sent: Answer | null = null
const uid = 'dlg-' + Math.random().toString(36).slice(2, 8)

function open(question: Ask): Promise<Answer | null> {
  ask.value = question
  value.value = question.input?.initial ?? ''
  error.value = ''
  phase.value = 'idle'
  outcomeText.value = ''
  sent = null
  opener = document.activeElement
  // Open after the form has rendered, so focus lands on its first control (the dismiss button when confirming).
  void nextTick(() => { el.value?.showModal(); if (question.input) field.value?.select() })
  return new Promise(resolve => { settle = resolve })
}
function finish(answer: Answer | null) {
  const s = settle
  settle = null
  phase.value = 'idle'
  if (el.value?.open) el.value.close()
  s?.(answer)
  void nextTick(() => keepFocus(opener))
}
async function submit() {
  const a = ask.value
  // One request per dialog: a second Enter or click while it runs, or after an unknown result, sends nothing.
  if (!a || busy.value || phase.value === 'uncertain' || phase.value === 'blocked') return
  let answer: Answer = true
  if (a.input) {
    const text = value.value.trim()
    const problem = a.input.validate ? a.input.validate(text) : text ? null : 'Enter a value, or cancel.'
    if (problem) { error.value = problem; field.value?.focus(); return }
    answer = text
  }
  error.value = ''
  if (!a.action) return finish(answer)
  phase.value = 'working'
  outcomeText.value = ''
  state.status = ''   // as run() does: each success is one change to the status line, even when its text repeats
  noteWrite()
  sent = answer
  const outcome = await send(() => a.action!(answer), {onSlow: () => { if (phase.value === 'working') phase.value = 'slow' }, onLate: late})
  await settleOutcome(outcome, answer)
}
async function settleOutcome(o: Outcome, answer: Answer) {
  const a = ask.value!
  if (o.kind === 'done') {
    state.error = ''
    if (a.done) state.status = a.done
    await a.after?.()        // still marked busy, so the page underneath is current before focus returns
    return finish(answer)
  }
  if (o.kind === 'signed_out') { state.signedOut = true; return finish(null) }
  if (o.kind === 'failed' && o.stale) {
    phase.value = 'blocked'
    outcomeText.value = STALE_DIALOG_TEXT
    await a.after?.()
    return
  }
  phase.value = o.kind
  outcomeText.value = o.message
}
// An answer that arrived after the dialog stopped waiting: record it and reload, whether or not it is still open.
function late(o: Outcome) {
  const a = ask.value
  if (o.kind === 'done' && a?.done) state.status = a.done
  if (o.kind === 'failed') state.error = o.stale ? STALE_DIALOG_TEXT : o.message
  void a?.after?.()
  if (o.kind === 'done' && settle && sent !== null) finish(sent)
}
function dismiss() {
  if (busy.value) return
  const wasUncertain = phase.value === 'uncertain'
  const after = ask.value?.after
  finish(null)
  if (wasUncertain) { state.status = 'Check the list: the last change may or may not have been applied.'; void after?.() }
}
// While a request runs, Escape must not close the dialog: the key and the cancel event are both stopped, and a
// close forced by the browser anyway reopens it. After an unknown result, Escape means "Close and check".
function onKeydown(event: KeyboardEvent) { if (event.key === 'Escape' && busy.value) event.preventDefault() }
function onCancel(event: Event) {
  if (busy.value) { event.preventDefault(); return }
  if (phase.value === 'uncertain' || phase.value === 'blocked') { event.preventDefault(); dismiss() }
}
function onClose() {
  if (busy.value) { el.value?.showModal(); return }
  if (settle) finish(null)
}
defineExpose({open})
</script>

<template>
  <dialog ref="el" class="card m-auto w-[min(32rem,calc(100vw-2rem))] p-0 backdrop:bg-ink/40" :aria-labelledby="uid + '-t'"
          :aria-describedby="ask?.message ? uid + '-m' : undefined" @keydown="onKeydown" @cancel="onCancel" @close="onClose">
    <form v-if="ask" class="space-y-3 p-4" novalidate :aria-busy="busy ? 'true' : 'false'" @submit.prevent="submit">
      <h2 :id="uid + '-t'" class="text-lg font-semibold">{{ ask.title }}</h2>
      <p v-if="ask.message" :id="uid + '-m'" class="text-sm">{{ ask.message }}</p>
      <div v-if="ask.input">
        <label class="label" :for="uid + '-f'">{{ ask.input.label }}</label>
        <input :id="uid + '-f'" ref="field" v-model="value" class="field" autocomplete="off" :inputmode="ask.input.inputmode ?? 'text'"
               :maxlength="ask.input.maxlength" :readonly="busy || phase === 'uncertain' || phase === 'blocked'"
               :aria-invalid="error ? 'true' : undefined" :aria-describedby="error ? uid + '-e' : undefined">
        <p v-if="error" :id="uid + '-e'" class="mt-1 text-sm text-danger">{{ error }}</p>
      </div>
      <!-- Always present while open, so screen readers announce each change of state. -->
      <p role="status" class="text-sm" :class="busy ? '' : 'sr-only'">{{ phase === 'working' ? 'Working on it. Keep this open until it finishes.' : phase === 'slow' ? SLOW_TEXT : '' }}</p>
      <p v-if="phase === 'failed' || phase === 'uncertain' || phase === 'blocked'" role="alert" class="text-sm" :class="phase === 'uncertain' ? 'text-unknown-ink' : 'text-danger'">{{ outcomeText }}</p>
      <div class="flex flex-wrap justify-end gap-2">
        <!-- aria-disabled, not disabled, so keyboard focus stays on the button while the request runs. -->
        <button type="button" class="btn" :class="busy ? 'btn-busy' : ''" :aria-disabled="busy ? 'true' : undefined" @click="dismiss">{{ phase === 'uncertain' || phase === 'blocked' ? 'Close and check' : ask.dismiss ?? 'Cancel' }}</button>
        <button v-if="phase !== 'uncertain' && phase !== 'blocked'" type="submit" class="btn" :class="[ask.danger ? 'btn-danger btn-danger-confirm' : 'btn-primary', busy ? 'btn-busy' : '']"
                :aria-disabled="busy ? 'true' : undefined">
          {{ busy ? 'Working…' : ask.confirm }}
        </button>
      </div>
    </form>
  </dialog>
</template>
