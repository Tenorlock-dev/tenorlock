<script setup lang="ts">
import { computed, nextTick, onMounted, ref, watch } from 'vue'
import { DELETION_STILL_UNKNOWN, DELETION_UNCERTAIN, checkSession, leavePage, loadMe, loadWallets, recheck as recheckRecords, state } from './store.ts'
import { DELETION_UNCONFIRMED_TEXT, ENDED_TEXT, INTERRUPTED_CHANGED_TEXT, INTERRUPTED_TEXT, UNAVAILABLE_TEXT, screenFor, shouldRecheck } from './lib/session.ts'
import ExplainView from './views/ExplainView.vue'
import WalletsView from './views/WalletsView.vue'
import ObligationsView from './views/ObligationsView.vue'
import ReservesView from './views/ReservesView.vue'
import ImportsView from './views/ImportsView.vue'
import AgentsView from './views/AgentsView.vue'
import CoverageView from './views/CoverageView.vue'
import WorkspaceView from './views/WorkspaceView.vue'
import ScenariosView from './views/ScenariosView.vue'
import SetupChecklist from './components/SetupChecklist.vue'
import AttentionSummary from './components/AttentionSummary.vue'

const views = [
  {id: 'explain', label: 'Explain', component: ExplainView},
  {id: 'scenarios', label: 'Scenarios', component: ScenariosView},
  {id: 'wallets', label: 'Wallets', component: WalletsView},
  {id: 'obligations', label: 'Obligations', component: ObligationsView},
  {id: 'reserves', label: 'Reserves', component: ReservesView},
  {id: 'imports', label: 'Imports', component: ImportsView},
  {id: 'agents', label: 'Agents', component: AgentsView},
  {id: 'coverage', label: 'Coverage', component: CoverageView},
  {id: 'workspace', label: 'Workspace', component: WorkspaceView}
]
const fromHash = () => views.find(v => '#' + v.id === location.hash)?.id ?? 'explain'
const current = ref(fromHash())
// The hash is the router, so the skip link moves focus without changing it (a #main hash would switch tabs).
function skipToMain() { document.getElementById('main')?.focus() }
window.addEventListener('hashchange', () => { leavePage(); current.value = fromHash() })
const view = computed(() => views.find(v => v.id === current.value)!)
const loaded = ref(false)
// What the page shows: the dashboard, or one dedicated state (checking, could not load, signed out, workspace
// deleted, account changed). Only the dashboard shows the account, the sections and the workspace's data.
const screen = computed(() => screenFor({loaded: loaded.value, ended: state.ended, me: state.me}))
// The error line is about a deletion whose outcome is still unknown (sent without an answer, or the check after it
// failed): it reads as a caution, like any other unresolved change, never as a plain error.
const deletionNotice = computed(() => state.deletionUncertain && (state.error === DELETION_UNCERTAIN || state.error.endsWith(' ' + DELETION_STILL_UNKNOWN)))
const ended = computed(() => state.ended ? ENDED_TEXT[state.ended] : null)
async function load() { loaded.value = false; await loadMe(); if (state.me) await loadWallets(); loaded.value = true }
onMounted(load)
// Signing in again, or seeing another account, needs a fresh page: Access asks for the sign-in on load.
function reload() { location.reload() }
// When the page changes to an ended state, focus moves to its heading, so keyboard and screen reader users are not
// left on a control that has gone.
watch(() => state.ended, async e => { if (e) { await nextTick(); document.getElementById('ended-h')?.focus() } })
// Another tab may have signed out or signed in as someone else: check again when this one is shown or focused.
let lastCheck = Date.now()
function recheck() {
  if (document.visibilityState !== 'visible' || screen.value !== 'dashboard' || !shouldRecheck(Date.now(), lastCheck)) return
  lastCheck = Date.now()
  void checkSession()
}
document.addEventListener('visibilitychange', recheck)
window.addEventListener('focus', recheck)
</script>

<template>
  <a href="#main" @click.prevent="skipToMain" class="sr-only focus:not-sr-only focus:absolute focus:left-2 focus:top-2 focus:bg-surface focus:p-2">Skip to content</a>
  <header class="border-b border-rule bg-surface">
    <div class="mx-auto flex max-w-5xl flex-wrap items-center justify-between gap-3 px-4 py-3">
      <p class="flex items-center gap-2 text-lg font-bold tracking-[.14em]"><span class="mark block size-7 shrink-0 [&>svg]:size-full" aria-hidden="true"><svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 96 96"><rect width="96" height="96" rx="24" fill="#05353B"/><path d="M34.5 37.5V30a13.5 13.5 0 0 1 27 0v7.5" stroke="#9CC1C3" stroke-width="4.8" fill="none" stroke-linecap="round"/><path d="M24 39h48M48 39v22.5" stroke="#D6F05A" stroke-width="7.8" fill="none" stroke-linecap="round"/><circle cx="48" cy="73.5" r="5.7" fill="#fff"/></svg></span>TENORLOCK</p>
      <p v-if="screen === 'dashboard'" class="text-sm text-muted">
        {{ state.me!.operator.email }} · <a class="underline" href="/cdn-cgi/access/logout">Sign out</a>
      </p>
    </div>
    <nav v-if="screen === 'dashboard'" aria-label="Sections" class="mx-auto max-w-5xl px-4">
      <ul class="flex flex-wrap gap-1">
        <li v-for="v in views" :key="v.id">
          <a :href="'#' + v.id" :aria-current="current === v.id ? 'page' : undefined"
             class="nav-link rounded-t-md px-3 py-2 text-sm"
             :class="current === v.id ? 'bg-paper font-semibold text-link underline' : 'text-muted hover:text-ink'">{{ v.label }}</a>
        </li>
      </ul>
    </nav>
  </header>
  <main id="main" tabindex="-1" class="outline-none mx-auto max-w-5xl px-4 py-6">
    <p class="mb-4 text-sm text-muted">Private pilot on Robinhood Chain Testnet. Records are declared by you; nothing here moves funds.</p>
    <div role="status" aria-live="polite" class="mb-4 min-h-6 text-sm">
      <span v-if="state.status" :class="{success: 'text-fits-ink', info: 'text-ink', warning: 'font-medium text-unknown-ink'}[state.statusTone]">{{ state.status }}</span>
    </div>
    <div v-if="(state.error || state.uncertain && screen === 'dashboard') && screen !== 'signed_out'" role="alert" class="mb-4 space-y-2 text-sm">
      <div v-if="state.uncertain && screen === 'dashboard'" data-uncertain-panel class="rounded-md border border-unknown-line bg-unknown-bg p-3 text-unknown-ink">
        <p>{{ state.uncertainText }}</p>
        <button class="btn mt-2" :disabled="state.busy" @click="recheckRecords">Check the records</button>
      </div>
      <p v-if="state.error" class="rounded-md border p-3" :class="deletionNotice ? 'border-unknown-line bg-unknown-bg text-unknown-ink' : 'border-danger bg-danger-bg text-danger'">{{ state.error }}</p>
    </div>
    <p v-if="screen === 'checking'">Checking your sign-in.</p>
    <section v-else-if="ended" aria-labelledby="ended-h" class="card max-w-2xl space-y-3">
      <h1 id="ended-h" tabindex="-1" class="text-2xl font-bold outline-none">{{ ended.title }}</h1>
      <p v-for="line in ended.body" :key="line">{{ line }}</p>
      <p v-if="state.deletionUncertain && screen !== 'deleted'" class="rounded-md border border-unknown-line bg-unknown-bg p-3 text-sm text-unknown-ink">{{ DELETION_UNCONFIRMED_TEXT }}</p>
      <p v-else-if="state.interruptedWrite && screen !== 'deleted'" class="rounded-md border border-unknown-line bg-unknown-bg p-3 text-sm text-unknown-ink">{{ screen === 'changed' ? INTERRUPTED_CHANGED_TEXT : INTERRUPTED_TEXT }}</p>
      <button v-if="ended.action" class="btn btn-primary" @click="reload">{{ ended.action }}</button>
    </section>
    <section v-else-if="screen === 'unavailable'" aria-labelledby="unavailable-h" class="card max-w-2xl space-y-3">
      <h1 id="unavailable-h" class="text-2xl font-bold">Not loaded</h1>
      <p>{{ UNAVAILABLE_TEXT }}</p>
      <button class="btn btn-primary" @click="load">Try again</button>
    </section>
    <template v-else>
      <AttentionSummary :view="view.id" />
      <SetupChecklist :view="view.id" />
      <component :is="view.component" :key="view.id + ':' + state.recheck" />
    </template>
  </main>
</template>
