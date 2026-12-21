<script setup lang="ts">
// The gated features: the headline, chart and timeline with export first, then the comparison. Their code is not in this bundle: it is fetched
// from /premium/ only after a pass exists, and the Worker serves it only to a browser holding a valid pass.
import { ref, computed, onMounted, watch, nextTick } from 'vue'
import type { LabInput } from './example.ts'
import { PREMIUM as T } from './copy.ts'

type GatedModule = {mount(el: HTMLElement, input: LabInput): void}
const props = defineProps<{input: LabInput | null}>()
const phase = ref<'loading' | 'ready' | 'failed'>('loading')
const compareEl = ref<HTMLElement>()
const timelineEl = ref<HTMLElement>()
let modules: GatedModule[] = []

const COMPARE_URL = '/premium/compare.js'
const TIMELINE_URL = '/premium/timeline.js'

function render() {
  if (phase.value !== 'ready' || !props.input) return
  const input = JSON.parse(JSON.stringify(props.input)) as LabInput
  try {
    modules[0].mount(compareEl.value!, input)
    modules[1].mount(timelineEl.value!, input)
  } catch { /* an input the engine refuses: the simulator already shows the problem */ }
}

onMounted(async () => {
  try {
    modules = await Promise.all([import(/* @vite-ignore */ COMPARE_URL), import(/* @vite-ignore */ TIMELINE_URL)]) as GatedModule[]
    phase.value = 'ready'
    await nextTick()
    render()
  } catch { phase.value = 'failed' }
})
watch(() => props.input, render, {deep: true})
// One persistent status element for loading and failure; only its text changes. The "fill in the simulator" hint
// is plain text, so it is not announced again each time a field is cleared while typing.
const statusText = computed(() => phase.value === 'loading' ? T.loading : phase.value === 'failed' ? T.failed : '')
</script>

<template>
  <section class="band premium" aria-labelledby="premium-heading">
    <div class="w">
      <h2 id="premium-heading">{{ T.heading }}</h2>
      <p role="status" :class="phase === 'failed' ? 'warn' : ''">{{ statusText }}</p>
      <p v-if="phase === 'ready' && !input" class="note">{{ T.needInput }}</p>
      <div v-show="phase === 'ready' && input" class="stack-cards">
        <div class="card"><h3>{{ T.timeline }}</h3><div ref="timelineEl"></div></div>
        <div class="card"><h3>{{ T.compare }}</h3><div ref="compareEl"></div></div>
      </div>
    </div>
  </section>
</template>
