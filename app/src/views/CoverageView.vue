<script setup lang="ts">
import { onMounted, ref } from 'vue'
import { run, state } from '../store.ts'
import { shared } from '../setup.ts'
import { codeText, durationText, formatInstant } from '../lib/display.ts'
import { observationText } from '../lib/onboarding.ts'

const report = ref<Record<string, any> | null>(null)
const walletLabel = (id: string) => state.wallets.find(w => w.id === id)?.label ?? id
onMounted(async () => { const r = await run(() => shared<Record<string, any>>('/api/v1/coverage')); if (r) report.value = r })   // shared with the setup checklist's read
</script>

<template>
  <section aria-labelledby="cov-h">
    <h1 id="cov-h" class="mb-4 text-2xl font-bold">Coverage</h1>
    <div v-if="report" class="space-y-4">
      <p class="card text-sm">Coverage is declared by you and never complete: only the obligations recorded here count. {{ report.not_read }}</p>
      <div class="card">
        <h2 class="mb-2 font-semibold">Sources</h2>
        <p class="text-sm">Manual entries: {{ report.sources.manual.count }}.</p>
        <ul class="text-sm"><li v-for="i in report.sources.imports" :key="i.namespace">Import {{ i.namespace }}: last applied {{ formatInstant(i.last_applied_at) }}</li></ul>
        <p class="text-sm">Open previews: {{ report.pending_previews }}. Unresolved conflicts: {{ report.pending_conflicts }}. Register last reviewed: {{ formatInstant(report.register_reviewed_at, 'never') }}.</p>
        <p class="text-sm">Not deducted: {{ Object.entries(report.excluded_by_reason).map(([k, n]) => `${n} ${codeText('excluded', k)}`).join(', ') || 'none' }}.</p>
      </div>
      <div class="scroll card card-compact" tabindex="0" role="region" aria-label="Coverage by wallet and asset table"><table class="table table-compact">
        <caption class="text-left font-semibold">Balance freshness</caption>
        <thead><tr><th scope="col">Wallet</th><th scope="col">Asset</th><th scope="col">Status</th><th scope="col">Freshness</th><th scope="col">Age</th></tr></thead>
        <tbody><tr v-for="f in report.freshness" :key="f.wallet_id + f.asset_id">
          <td>{{ walletLabel(f.wallet_id) }}</td><td>{{ f.asset_id.endsWith('slip44:60') ? 'ETH' : 'USDG' }}</td><td><span class="pill pill-wrap">{{ observationText(f.status) }}</span></td><td><span class="pill">{{ codeText('freshness', f.freshness) }}</span></td>
          <td>{{ durationText(f.observation_age_seconds) }}</td></tr></tbody>
      </table></div>
    </div>
  </section>
</template>
