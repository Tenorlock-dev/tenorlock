<script setup lang="ts">
// One compact "needs attention" line for an operator coming back, with the detail one click away, grouped into
// things to do, what could not be checked, what is coming up and what is for information only. Shown on the pages
// in SUMMARY_VIEWS only; elsewhere it renders nothing and reads nothing. It reads existing GET routes (coverage, the
// obligations list and the schedule of pairs with open obligations) when one of those pages opens and after a
// confirmed action, sharing any identical read already in flight. Moving between pages reuses the last complete
// result for a short while (see REUSE_MS), in memory only. No timer, polling, chain read or storage.
// A failed read is shown as could not be checked; it never touches the shared status or error line.
import { computed, onMounted, ref, watch } from 'vue'
import { state } from '../store.ts'
import { shared, writes } from '../setup.ts'
import { ASSET_CHOICES } from '../lib/amounts.ts'
import { attention, loadAttention, needsRead, GROUP_TITLES, SUMMARY_VIEWS, type AttentionInput, type Group } from '../lib/attention.ts'
import { formatInstant } from '../lib/display.ts'

const props = defineProps<{ view: string }>()
const shown = computed(() => SUMMARY_VIEWS.includes(props.view))
const input = ref<AttentionInput | null>(null)
let latest = 0
let readAt = -Infinity     // when the shown result was read (this page's clock, for reuse only)
let changed = true         // a confirmed change since then
const readFor = ref<string | null>(null)   // the workspace the shown result was read for
const workspaceId = () => (state.me?.workspace?.id as string | undefined) ?? null

// Forgets the shown result, so a summary never survives into another session.
function drop() { latest++; input.value = null; readAt = -Infinity; changed = true; readFor.value = null }

async function refresh() {
  const complete = !!model.value && model.value.items.every(i => i.group !== 'unchecked')
  if (!needsRead({shown: shown.value, changed, complete, ageMs: performance.now() - readAt})) return
  const mine = ++latest
  const ws = workspaceId()
  changed = false
  let denied = false
  const get = <T,>(path: string) => shared<T>(path).catch((e: unknown) => { if ((e as {status?: number} | null)?.status === 401) denied = true; throw e })
  const next = await loadAttention(get, state.wallets as {id: string, label: string, archived_at?: string | null}[], ASSET_CHOICES.map(a => a.id))
  if (denied) return drop()                                                // a rejected session: show nothing
  if (ws !== workspaceId()) return drop()                                  // the workspace changed meanwhile
  if (mine === latest) { input.value = next; readAt = performance.now(); readFor.value = ws }   // keep only the newest read
}
onMounted(refresh)
watch(() => props.view, refresh)
// A confirmation line appearing is a success, wherever it happened; clearing it before an action is not.
watch(() => state.status, status => { if (status) { changed = true; void refresh() } })
// Any change attempt, whatever its outcome, means the shown result may be out of date: never reuse it.
watch(() => writes.attempts, () => { changed = true })
watch(() => state.error, error => { if (error) changed = true })
watch(() => state.signedOut, out => { if (out) drop() })
// Changing workspace (another sign-in, a deletion or a restore) clears the stored summary before anything is shown.
watch(workspaceId, id => { if (id !== readFor.value) { drop(); void refresh() } })

const model = computed(() => shown.value && input.value && readFor.value === workspaceId() ? attention(input.value) : null)
const groups = computed(() => (['todo', 'unchecked', 'upcoming', 'info'] as Group[])
  .map(g => ({id: g, title: GROUP_TITLES[g], items: model.value!.items.filter(i => i.group === g)})).filter(g => g.items.length))
const checkedAt = computed(() => input.value?.coverage?.as_of ?? input.value?.schedules.find(s => s.result)?.result?.as_of ?? '')
</script>

<template>
  <details v-if="model" class="card mb-6" :class="model.counted ? 'border-l-4 border-l-amber-600' : ''" aria-label="Needs attention">
    <summary class="cursor-pointer font-semibold">{{ model.headline }}</summary>
    <!-- Labelled groups, not headings: the summary sits above the page's own h1. -->
    <div v-for="g in groups" :key="g.id" class="mt-4" role="group" :aria-labelledby="'att-' + g.id">
      <p :id="'att-' + g.id" class="text-sm font-bold uppercase tracking-wide" :class="g.id === 'todo' || g.id === 'unchecked' ? 'text-amber-900' : 'text-stone-700'">{{ g.title }}</p>
      <ul class="mt-1 space-y-3">
        <li v-for="item in g.items" :key="item.id" class="text-sm sm:grid sm:grid-cols-[1fr_auto] sm:gap-x-3">
          <span>
            <span class="font-semibold">{{ item.title }}</span>
            <span v-for="(line, i) in item.lines" :key="i" class="block text-stone-700">{{ line }}</span>
          </span>
          <a v-if="item.href" :href="item.href" class="underline" :class="g.id === 'todo' ? 'font-semibold text-blue-900' : 'text-stone-700'">{{ item.action }}</a>
        </li>
      </ul>
    </div>
    <div v-if="model.clear.length" class="mt-4 text-sm" role="group" aria-labelledby="att-clear">
      <p id="att-clear" class="text-sm font-bold uppercase tracking-wide text-stone-700">Checked and clear</p>
      <ul class="list-disc pl-5 text-stone-700"><li v-for="line in model.clear" :key="line">{{ line }}</li></ul>
    </div>
    <p class="mt-3 text-xs text-stone-600">Checked {{ formatInstant(checkedAt, 'just now') }} from the records already here, after each change you confirm and when this page opens (a complete result under 30 seconds old is reused). Nothing runs in the background and nothing is read from the chain for this summary.</p>
  </details>
</template>
