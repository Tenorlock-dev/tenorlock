<script setup lang="ts">
// First-run setup checklist. Shown until every step is done; each open step links to the view that does it.
// When only "Explain a balance" is left, it stays out of the Explain view itself, where that step happens.
import { computed, onMounted, watch } from 'vue'
import { state } from '../store.ts'
import { setup, refreshSetup, setupModel } from '../setup.ts'
import { PURPOSE_TEXT } from '../lib/onboarding.ts'

const props = defineProps<{ view: string }>()
const model = computed(() => setup.loaded ? setupModel() : null)
onMounted(refreshSetup)
// After a successful action (a confirmation line appears; clearing it before an action is not one), a change of
// view or a change in the number of wallets, read the setup state again.
watch(() => state.status, status => { if (status) void refreshSetup() })
watch(() => [props.view, state.wallets.length], () => { void refreshSetup() })
</script>

<template>
  <details v-if="model && model.next && !(model.next.id === 'assess' && view === 'explain')" class="card mb-6" :open="view === 'explain'" aria-label="Setup">
    <summary class="cursor-pointer font-semibold">
      Setup {{ model.done }} of {{ model.steps.length }} · Next: {{ model.next.title }}
    </summary>
    <p class="mt-3 text-sm">{{ PURPOSE_TEXT }}</p>
    <ol class="mt-3 space-y-2">
      <li v-for="(s, i) in model.steps" :key="s.id" class="grid grid-cols-[1.5rem_1fr] gap-x-2 text-sm sm:grid-cols-[1.5rem_1fr_auto]"
          :aria-current="s.id === model.next.id ? 'step' : undefined">
        <span aria-hidden="true" :class="s.done ? 'text-green-800' : 'text-stone-500'">{{ s.done ? '✓' : i + 1 }}</span>
        <span>
          <span class="font-semibold">{{ s.title }}</span>
          <span class="sr-only">{{ s.done ? ', done.' : ', to do.' }}</span>
          <span class="block text-stone-700">{{ s.detail }}</span>
        </span>
        <a v-if="!s.done" :href="s.href" class="col-start-2 underline sm:col-start-3"
           :class="s.id === model.next.id ? 'font-semibold text-blue-900' : 'text-stone-700'">{{ s.action }}</a>
      </li>
    </ol>
  </details>
</template>
