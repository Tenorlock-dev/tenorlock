<script setup lang="ts">
// The free simulator: anonymous, no wallet, no cookie, no network call. It reuses the dashboard's scenario
// engine (simulate) on numbers typed here.
import { reactive, ref, computed, watch, nextTick } from 'vue'
import { simulate } from '../../app/src/lib/scenarios.ts'
import { buildInput, exampleForm, nowUtc, units, MAX_ROWS, type Form, type LabInput } from './example.ts'
import { SIMULATOR as T } from './copy.ts'

const emit = defineEmits<{update: [LabInput | null]}>()
const asOf = nowUtc()
const inDays = (d: number) => new Date(Date.now() + d * 86_400_000).toISOString().slice(0, 10)
const form = reactive<Form>({balance: '5000', reserve: '500', planned: '1000', fallPercent: '',
  rows: [{amount: '1200', due: inDays(7), kind: 'promise'}, {amount: '800', due: inDays(20), kind: 'debt'}]})

// "Try an example": fills realistic numbers with due dates counted from today. Once the visitor has typed anything,
// it asks before replacing.
const typed = ref(false)
const filled = ref('')
function tryExample() {
  if (typed.value && !window.confirm(T.exampleConfirm)) return
  Object.assign(form, exampleForm(Date.now()))
  typed.value = false
  filled.value = T.exampleDone
}
function onInput() { typed.value = true; filled.value = '' }

const built = computed(() => buildInput(form, asOf))
const result = computed(() => {
  if (!built.value.ok) return null
  try { return simulate(built.value.input.baseline, built.value.input.changes) } catch { return null }
})
watch(built, b => emit('update', b.ok ? b.input : null), {immediate: true, deep: true})

const error = (field: string) => !built.value.ok && built.value.field === field ? built.value.message : ''
const rowsFull = computed(() => form.rows.length >= MAX_ROWS)
const FIGURES = [['available', T.available], ['remaining', T.remaining], ['obligations', T.obligations]] as const
const verdict = computed(() => {
  const r = result.value
  if (!r) return T.invalid
  if (r.scenario.proposal === null) return T.none
  return r.scenario.arithmetic_result === 'fits' ? T.fits : T.short
})

// Removing a row destroys the focused button: move focus to the next row's amount, or to the Add button.
function removeRow(i: number) {
  form.rows.splice(i, 1)
  nextTick(() => (document.getElementById(`row-${i}-amount`) ?? document.getElementById('add-row'))?.focus())
}
</script>

<template>
  <section class="band" aria-labelledby="sim-heading">
    <div class="w">
      <h2 id="sim-heading">{{ T.heading }}</h2>
      <p class="note">{{ T.notice }}</p>
      <div class="grid sim-grid">
        <form class="card" @submit.prevent @input="onInput" @change="onInput" novalidate>
          <p class="actions example"><button type="button" class="pill" @click="tryExample">{{ T.example }}</button></p>
          <p class="note" role="status">{{ filled }}</p>
          <div class="field">
            <label for="balance">{{ T.balance }}</label>
            <input id="balance" v-model="form.balance" inputmode="decimal" autocomplete="off" :aria-invalid="!!error('balance')" aria-describedby="balance-error">
            <p id="balance-error" class="error">{{ error('balance') }}</p>
          </div>
          <div class="field">
            <label for="reserve">{{ T.reserve }}</label>
            <input id="reserve" v-model="form.reserve" inputmode="decimal" autocomplete="off" :aria-invalid="!!error('reserve')" aria-describedby="reserve-help reserve-error">
            <p id="reserve-help" class="help">{{ T.explain.reserve }}</p>
            <p id="reserve-error" class="error">{{ error('reserve') }}</p>
          </div>
          <fieldset>
            <legend>{{ T.rows }}</legend>
            <p id="kind-help" class="help">{{ T.explain.kind }}</p>
            <div v-for="(row, i) in form.rows" :key="i" class="row">
              <div class="field">
                <label :for="`row-${i}-amount`">{{ T.amount }} {{ i + 1 }}</label>
                <input :id="`row-${i}-amount`" v-model="row.amount" inputmode="decimal" autocomplete="off"
                  :aria-invalid="!!error(`row-${i}-amount`)" :aria-describedby="`row-${i}-error`">
              </div>
              <div class="field">
                <label :for="`row-${i}-due`">{{ T.due }} {{ i + 1 }}</label>
                <input :id="`row-${i}-due`" v-model="row.due" type="date" :aria-invalid="!!error(`row-${i}-due`)" :aria-describedby="`row-${i}-error`">
              </div>
              <div class="field">
                <label :for="`row-${i}-kind`">{{ T.kind }} {{ i + 1 }}</label>
                <select :id="`row-${i}-kind`" v-model="row.kind" aria-describedby="kind-help">
                  <option value="promise">{{ T.promise }}</option>
                  <option value="debt">{{ T.debt }}</option>
                </select>
              </div>
              <button type="button" class="ghost" @click="removeRow(i)">{{ T.remove }} {{ i + 1 }}</button>
              <p :id="`row-${i}-error`" class="error">{{ error(`row-${i}-amount`) || error(`row-${i}-due`) }}</p>
            </div>
            <button id="add-row" type="button" class="ghost" :disabled="rowsFull" @click="form.rows.push({amount: '', due: inDays(14), kind: 'promise'})">{{ T.add }}</button>
          </fieldset>
          <div class="field">
            <label for="planned">{{ T.planned }}</label>
            <input id="planned" v-model="form.planned" inputmode="decimal" autocomplete="off" :aria-invalid="!!error('planned')" aria-describedby="planned-help planned-error">
            <p id="planned-help" class="help">{{ T.explain.planned }}</p>
            <p id="planned-error" class="error">{{ error('planned') }}</p>
          </div>
          <div class="field">
            <label for="fall">{{ T.fall }}</label>
            <input id="fall" v-model="form.fallPercent" inputmode="numeric" autocomplete="off" :aria-invalid="!!error('fall')" aria-describedby="fall-help fall-error">
            <p id="fall-help" class="help">{{ T.explain.fall }}</p>
            <p id="fall-error" class="error">{{ error('fall') }}</p>
          </div>
        </form>
        <div class="card result">
          <h3>{{ T.result }}</h3>
          <p class="verdict" aria-live="polite">{{ verdict }}</p>
          <template v-if="result">
            <div class="scroll" tabindex="0" role="region" :aria-label="T.result"><table class="stack">
              <caption class="sr">{{ T.result }}</caption>
              <thead><tr><th scope="col">{{ T.figure }}</th><th scope="col">{{ T.without }}</th><th scope="col">{{ T.withWhatIf }}</th><th scope="col">{{ T.difference }}</th></tr></thead>
              <tbody>
                <tr v-for="[key, label] in FIGURES" :key="key">
                  <th scope="row">{{ label }}</th>
                  <td :data-label="T.without">{{ units(result.baseline[key]) }}<span v-if="key === 'remaining'" class="cell-note">{{ T.noPlannedIncluded }}</span></td>
                  <td :data-label="T.withWhatIf">{{ units(result.scenario[key]) }}</td>
                  <td :data-label="T.difference">{{ units(result.delta[key]) }}</td>
                </tr>
              </tbody>
            </table></div>
          </template>
        </div>
      </div>
    </div>
  </section>
</template>
