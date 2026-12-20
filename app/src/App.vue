<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { loadMe, loadWallets, state } from './store.ts'
import ExplainView from './views/ExplainView.vue'
import WalletsView from './views/WalletsView.vue'
import ObligationsView from './views/ObligationsView.vue'
import ReservesView from './views/ReservesView.vue'
import ImportsView from './views/ImportsView.vue'
import AgentsView from './views/AgentsView.vue'
import CoverageView from './views/CoverageView.vue'
import WorkspaceView from './views/WorkspaceView.vue'
import ScenariosView from './views/ScenariosView.vue'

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
window.addEventListener('hashchange', () => { current.value = fromHash() })
const view = computed(() => views.find(v => v.id === current.value)!)
const loaded = ref(false)
onMounted(async () => { await loadMe(); if (state.me) await loadWallets(); loaded.value = true })
</script>

<template>
  <a href="#main" @click.prevent="skipToMain" class="sr-only focus:not-sr-only focus:absolute focus:left-2 focus:top-2 focus:bg-white focus:p-2">Skip to content</a>
  <header class="border-b border-stone-300 bg-white">
    <div class="mx-auto flex max-w-5xl flex-wrap items-center justify-between gap-3 px-4 py-3">
      <p class="text-lg font-bold tracking-wide">TENORLOCK</p>
      <p v-if="state.me" class="text-sm text-stone-700">
        {{ state.me.operator.email }} · <a class="underline" href="/cdn-cgi/access/logout">Sign out</a>
      </p>
    </div>
    <nav v-if="state.me" aria-label="Sections" class="mx-auto max-w-5xl px-4">
      <ul class="flex flex-wrap gap-1">
        <li v-for="v in views" :key="v.id">
          <a :href="'#' + v.id" :aria-current="current === v.id ? 'page' : undefined"
             class="inline-block rounded-t-md px-3 py-2 text-sm"
             :class="current === v.id ? 'bg-stone-50 font-semibold text-blue-900 underline' : 'text-stone-700 hover:text-stone-950'">{{ v.label }}</a>
        </li>
      </ul>
    </nav>
  </header>
  <main id="main" tabindex="-1" class="outline-none mx-auto max-w-5xl px-4 py-6">
    <p class="mb-4 text-sm text-stone-700">Private pilot on Robinhood Chain Testnet. Records are declared by you; nothing here moves funds.</p>
    <div role="status" aria-live="polite" class="mb-4 min-h-6 text-sm">
      <span v-if="state.status" class="text-green-800">{{ state.status }}</span>
    </div>
    <div v-if="state.error" role="alert" class="mb-4 rounded-md border border-red-300 bg-red-50 p-3 text-sm text-red-900">{{ state.error }}</div>
    <p v-if="!loaded">Checking your sign-in.</p>
    <p v-else-if="!state.me || state.signedOut">You are not signed in, or this account is not invited. Nothing is shown.</p>
    <component v-else :is="view.component" :key="view.id" />
  </main>
</template>
