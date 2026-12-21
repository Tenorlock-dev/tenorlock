<script setup lang="ts">
import { computed, nextTick, onMounted, ref } from 'vue'
import { api, run, state, activeWallets } from '../store.ts'
import { ASSET_CHOICES, toBaseUnits } from '../lib/amounts.ts'
import { explain, compareReplay } from '../lib/explain.ts'
import { breakdownBar, overflowWidth, segmentWidths } from '../lib/bar.ts'
import { formatInstant } from '../lib/display.ts'
import { markAssessed, shared } from '../setup.ts'

const walletId = ref(activeWallets()[0]?.id ?? '')
const asset = ref('USDG')
const proposal = ref('')
const proposalError = ref('')
const result = ref<Record<string, any> | null>(null)
const replay = ref<Record<string, any> | null>(null)
// Obligation labels, so deductions read by name. Presentation only: the figures come from the assessment.
const labels = ref<Record<string, string>>({})
onMounted(async () => {
  const r = await shared<{obligations: Record<string, any>[]}>('/api/v1/obligations').catch(() => null)
  if (r) labels.value = Object.fromEntries(r.obligations.map(o => [o.id, o.label]))
})
// The answer is the page's main point: after Explain (or a replay), focus moves to it, so it is read first.
const headline = ref<HTMLElement | null>(null)
// Scrolled as well as focused: the heading may already have focus from an earlier result, and focusing it again
// does not scroll.
async function showAnswer() { await nextTick(); headline.value?.focus(); headline.value?.parentElement?.scrollIntoView({block: 'nearest'}) }
const walletLabel = (id: string) => state.wallets.find(w => w.id === id)?.label ?? 'a removed wallet'
const model = computed(() => result.value ? explain(result.value, labels.value) : null)
// The breakdown bar: an illustration of the table's figures, drawn only for a determinate answer (lib/bar.ts).
const bar = computed(() => result.value ? breakdownBar(result.value) : null)
const barWidths = computed(() => bar.value ? segmentWidths(bar.value) : [])
const comparison = computed(() => result.value && replay.value ? compareReplay(result.value, replay.value.replayed) : null)

async function assess() {
  proposalError.value = ''
  let atomic: string | null = null
  if (proposal.value.trim()) {
    const parsed = toBaseUnits(proposal.value, asset.value)
    if (!parsed.ok) { proposalError.value = parsed.message; return }
    atomic = parsed.value
  }
  replay.value = null
  fromPaste.value = false
  const q = new URLSearchParams({wallet: walletId.value, asset: asset.value, ...(atomic ? {proposal: atomic} : {})})
  const r = await run(() => api.get<Record<string, any>>('/api/v1/assess?' + q), 'Explanation ready.')
  if (r) { result.value = r; if (r.reliability !== 'unavailable') markAssessed() }
  if (r) await showAnswer()
}
// Journey step 10: a receipt an agent received (or any earlier one) is replayed here by the operator.
const pasted = ref('')
const fromPaste = ref(false)
async function replayPasted() {
  const receipt = pasted.value.trim()
  const r = await run(() => api.post<Record<string, any>>('/api/v1/assess/replay', {receipt}), 'Receipt replayed.')
  if (r) { result.value = {...r.replayed, replay_receipt: receipt}; replay.value = r; fromPaste.value = true }
  if (r) await showAnswer()
}
async function replayReceipt() {
  const r = await run(() => api.post<Record<string, any>>('/api/v1/assess/replay', {receipt: result.value!.replay_receipt}), 'Receipt replayed.')
  if (r) replay.value = r
}
const changes = computed(() => {
  const c = replay.value?.changes_since
  if (!c) return []
  const out: string[] = []
  if (c.obligations_revised.length) out.push(`${c.obligations_revised.length} obligation(s) revised since`)
  if (c.obligations_added.length) out.push(`${c.obligations_added.length} obligation(s) added since`)
  if (c.reserve) out.push('the reserve changed since')
  if (c.pending_conflicts) out.push(`pending conflicts went from ${c.pending_conflicts.from} to ${c.pending_conflicts.to}`)
  if (c.observation.replaced) out.push('a newer balance observation exists')
  if (c.observation.reorged) out.push('the observed block was reorganized away')
  if (c.asset_status) out.push(`the asset status changed to ${c.asset_status.to}`)
  return out
})
</script>

<template>
  <section aria-labelledby="explain-h">
    <h1 id="explain-h" class="mb-4 text-2xl font-bold">Explain a balance</h1>
    <p v-if="!activeWallets().length" class="text-sm">No wallet yet. <a href="#wallets" class="underline">Add a wallet</a> to explain its balance.</p>
    <form v-else class="card mb-6 grid gap-4 sm:grid-cols-4" @submit.prevent="assess">
      <div>
        <label class="label" for="ex-wallet">Wallet</label>
        <select id="ex-wallet" v-model="walletId" class="field" required>
          <option v-for="w in activeWallets()" :key="w.id" :value="w.id">{{ w.label }}</option>
        </select>
      </div>
      <div>
        <label class="label" for="ex-asset">Asset</label>
        <select id="ex-asset" v-model="asset" class="field">
          <option v-for="a in ASSET_CHOICES" :key="a.id" :value="a.symbol">{{ a.symbol }}</option>
        </select>
      </div>
      <div>
        <label class="label" for="ex-proposal">Proposed amount (optional)</label>
        <input id="ex-proposal" v-model="proposal" class="field" inputmode="decimal" autocomplete="off"
               :aria-invalid="proposalError ? 'true' : undefined" :aria-describedby="proposalError ? 'ex-proposal-err' : undefined">
        <p v-if="proposalError" id="ex-proposal-err" class="mt-1 text-sm text-danger">{{ proposalError }}</p>
      </div>
      <div class="flex items-end"><button class="btn btn-primary" :disabled="state.busy">Explain</button></div>
    </form>

    <p v-if="fromPaste && result" class="mb-2 text-sm">Replayed from the receipt, as of {{ formatInstant(result.as_of) }}: the figures below are recomputed from the inputs the receipt names.</p>
    <article v-if="model && result" class="space-y-6" aria-labelledby="ex-headline">
      <div class="card border-l-4" :class="{'border-l-fits-ink bg-fits-bg text-fits-ink': model.look === 'fits', 'border-l-short-ink bg-short-bg text-short-ink': model.look === 'short',
        'border-unknown-line': model.look === 'uncertain', 'border-unknown-line bg-unknown-bg text-unknown-ink': model.look === 'none'}">
        <p class="text-sm font-semibold" :class="{'text-unknown-ink': model.look === 'uncertain'}">{{ walletLabel(result.wallet_id) }}, {{ result.asset }}</p>
        <h2 id="ex-headline" ref="headline" tabindex="-1" class="mt-1 text-2xl font-bold outline-none">{{ model.headline }}</h2>
        <p class="mt-1 text-sm">Ownership unverified · {{ result.reliability === 'determinate' ? 'Determinate' : result.reliability === 'indeterminate' ? 'Indeterminate' : 'Unavailable' }} · {{ result.asset }} on Robinhood Chain Testnet ({{ result.chain_id }})</p>
        <div v-if="model.fixes.length && !fromPaste" class="mt-3">
          <h3 class="text-sm font-semibold" :class="{'text-unknown-ink': model.look === 'uncertain'}">{{ model.tone === 'unknown' ? 'Why there is no result' : 'Why this result is uncertain' }}</h3>
          <ul class="mt-1 space-y-1 text-sm">
            <li v-for="f in model.fixes" :key="f.reason">{{ f.text }} <a v-if="f.href" :href="f.href" class="font-semibold underline" :class="model.look === 'none' ? 'text-unknown-ink' : 'text-link'">{{ f.action }}</a></li>
          </ul>
        </div>
      </div>

      <div class="card">
        <h2 class="mb-2 text-lg font-semibold">How it adds up</h2>
        <div v-if="bar" class="relative mb-3 w-3/4" aria-hidden="true" data-bar>
          <div class="flex h-4 overflow-hidden rounded-[7px] border border-control">
            <span v-for="(s, i) in bar.segments" :key="s.kind" class="block h-full shrink-0" :class="'bar-' + s.kind" :style="{width: barWidths[i]}"></span>
          </div>
          <span v-if="bar.overflow || bar.overflowTiny" class="bar-over absolute left-full top-0 block h-4" :style="{width: overflowWidth(bar)}"></span>
        </div>
        <div class="scroll" tabindex="0" role="region" aria-label="How it adds up table"><table class="table">
          <caption class="sr-only">Balance, deductions, reserve and result</caption>
          <thead><tr><th scope="col">Item</th><th scope="col" class="text-right">Amount</th><th scope="col">Details</th></tr></thead>
          <tbody>
            <tr v-for="(line, i) in model.lines" :key="i" :class="{'font-semibold': line.sign === '='}">
              <th scope="row" class="font-normal">{{ line.sign ? line.sign + ' ' : '' }}{{ line.label }}</th>
              <td class="amount text-right">{{ line.amount }}</td>
              <td class="text-muted">{{ line.note ?? '' }}</td>
            </tr>
          </tbody>
        </table></div>
        <div class="mt-3">
          <h3 class="text-sm font-semibold">Not deducted</h3>
          <ul v-if="model.excluded.length" class="list-disc pl-5 text-sm"><li v-for="e in model.excluded" :key="e" class="mono">{{ e }}</li></ul>
          <p v-else class="text-sm">Nothing was excluded.</p>
        </div>
      </div>

      <div class="card">
        <h2 class="mb-2 text-lg font-semibold">What this rests on</h2>
        <dl class="grid gap-2 sm:grid-cols-[10rem_1fr]">
          <template v-for="f in model.facts" :key="f.term"><dt class="font-semibold">{{ f.term }}</dt><dd class="text-sm">{{ f.detail }}</dd></template>
        </dl>
        <p class="mt-3 text-sm">{{ model.notice }} Execution authorized: {{ model.executionAuthorized ? 'yes' : 'no' }}.</p>
      </div>

      <p v-if="fromPaste" class="card text-sm">{{ changes.length ? 'Since then: ' + changes.join('; ') + '.' : 'Nothing has changed since.' }}</p>
      <div v-else class="card">
        <h2 class="mb-2 text-lg font-semibold">Reproduce this result</h2>
        <p class="text-sm">The signed receipt names every input. Replaying it recomputes the figures from those inputs and reports later changes separately.</p>
        <button class="btn mt-2" :disabled="state.busy" @click="replayReceipt">Replay the receipt</button>
        <div v-if="comparison" class="mt-3 text-sm" :hidden="fromPaste">
          <p :class="comparison.same ? 'text-fits-ink' : 'text-danger'">
            {{ comparison.same ? 'Replayed: the same figures, field by field.' : 'Replayed figures differ in: ' + comparison.differences.join(', ') }}
          </p>
          <p>{{ changes.length ? 'Since then: ' + changes.join('; ') + '.' : 'Nothing has changed since.' }}</p>
        </div>
      </div>
    </article>

    <!-- Secondary: replaying a receipt pasted from elsewhere, below the result and closed by default. -->
    <details id="ex-replay" class="card mt-6">
      <summary class="cursor-pointer font-semibold">Replay a receipt an agent received</summary>
      <form class="mt-3 space-y-2" @submit.prevent="replayPasted">
        <label class="label" for="ex-receipt">Paste the receipt</label>
        <textarea id="ex-receipt" v-model="pasted" class="field mono h-16" required spellcheck="false"></textarea>
        <p class="text-sm text-muted">The figures are recomputed from the inputs it names; later changes are listed separately.</p>
        <button class="btn" :disabled="state.busy">Replay</button>
      </form>
    </details>
  </section>
</template>
