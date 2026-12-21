<script setup lang="ts">
// The wallet connection. The flow lives in wallet.ts (checkFlow): the lab's status first, then the human check,
// and only then the wallet. This component only shows the states. No chain switch is ever asked for: the signed
// text is an off-chain message.
import { ref, onMounted, onBeforeUnmount, nextTick } from 'vue'
import { discoverWallets, checkFlow, labStatus, signOut, watchAccount,
  type DiscoveredWallet, type HolderState, type Phase } from './wallet.ts'
import { humanCheck } from './turnstile.ts'
import { HOLDER as T, STATE_TEXT, SAMPLE, SITE_ORIGIN } from './copy.ts'
import { SAMPLE_ALT, SAMPLE_WIDTH, SAMPLE_HEIGHT } from './sample-alt.ts'

type View = 'idle' | Phase | 'result' | 'signed_out' | 'signout_failed'
const emit = defineEmits<{unlocked: [boolean]}>()
const view = ref<View>('idle')
const state = ref<HolderState | null>(null)
const wallets = ref<DiscoveredWallet[]>([])
const account = ref('')
const status = ref<HTMLElement>()
const widget = ref<HTMLElement>()
let stopWatching = () => {}
let picked: ((wallet: DiscoveredWallet) => void) | null = null

const fetcher = (path: string, init: RequestInit) => fetch(path, init)
const focusStatus = () => nextTick(() => status.value?.focus())

function finish(next: HolderState) {
  state.value = next
  view.value = 'result'
  emit('unlocked', next === 'holder')
  focusStatus()
}

// On load: is the holder check on at all, and does this browser already hold a pass? The pass probe runs only when
// the lab says the check is available; the gated file answers 200 only with a valid pass cookie.
onMounted(async () => {
  const lab = await labStatus(fetcher)
  if (lab === 'unlock_off') { state.value = 'unlock_off'; view.value = 'result'; return }
  if (lab !== 'available') return
  try {
    const r = await fetch('/premium/compare.js', {method: 'HEAD', cache: 'no-store', credentials: 'same-origin'})
    if (r.status === 200) { state.value = 'holder'; view.value = 'result'; emit('unlocked', true) }
  } catch { /* no pass, or offline: stay idle */ }
})
onBeforeUnmount(() => stopWatching())

async function start() {
  stopWatching()
  account.value = ''
  state.value = null
  wallets.value = []
  const result = await checkFlow({
    fetcher,
    human: () => humanCheck(widget.value!),
    discover: () => discoverWallets(window),
    choose: found => { wallets.value = found; return new Promise(resolve => { picked = resolve }) },
    onPhase: phase => { view.value = phase; if (phase === 'pick' || phase === 'connecting') focusStatus() },
    onAccount: (wallet, address) => {
      account.value = address
      // After an unlock, another account in the wallet means another person may be at the keyboard: sign out.
      stopWatching = watchAccount(wallet.provider, address, () => { if (state.value === 'holder') void leave(true) })
    }
  })
  finish(result)
}

function pick(wallet: DiscoveredWallet) {
  picked?.(wallet)
  picked = null
}

async function leave(switched = false) {
  if (!await signOut(fetcher)) { view.value = 'signout_failed'; return focusStatus() }
  stopWatching()
  account.value = ''
  emit('unlocked', false)
  if (switched) return finish('switched_signed_out')
  state.value = null
  view.value = 'signed_out'
  focusStatus()
}

const PHASE_TEXT: Partial<Record<View, string>> = {checking: T.checking, human: T.human, looking: T.looking, pick: T.pick,
  connecting: T.connecting, signing: T.signing, signed_out: T.signedOut, signout_failed: T.signOutFailed}
const short = (a: string) => a ? `${a.slice(0, 6)}…${a.slice(-4)}` : ''
const canStart = () => view.value === 'idle' || view.value === 'signed_out'
const canRetry = () => view.value === 'result' && state.value !== 'holder' && state.value !== 'unlock_off'
const unlocked = () => (view.value === 'result' && state.value === 'holder') || view.value === 'signout_failed'
</script>

<template>
  <section class="band holder" aria-labelledby="holder-heading">
    <div class="w">
      <h2 id="holder-heading">{{ T.heading }}</h2>
      <p class="lede">{{ T.lede }}</p>
      <figure v-if="!unlocked()" class="sample">
        <img src="/sample.svg" :alt="SAMPLE_ALT" :width="SAMPLE_WIDTH" :height="SAMPLE_HEIGHT">
        <figcaption>{{ SAMPLE.label }}</figcaption>
      </figure>
      <p v-for="line in T.summary" :key="line" class="summary">{{ line }}</p>
      <p class="note">{{ T.detailsHint }}</p>
      <p><strong>{{ T.safety }}</strong></p>
      <details class="details">
        <summary>{{ T.detailsLabel }}</summary>
        <p>{{ T.how }}</p>
        <p>{{ T.safety }}</p>
        <p>{{ T.privacy }}</p>
        <p>{{ T.finality }}</p>
        <p>{{ T.cookie }}</p>
        <p>{{ T.token }}</p>
        <p>{{ T.notBenefit }}</p>
        <p>{{ T.identity }}</p>
        <ul class="placeholders">
          <li v-for="l in T.links" :key="l.label">{{ l.label }}: <a v-if="SITE_ORIGIN" :href="SITE_ORIGIN + l.path">{{ SITE_ORIGIN + l.path }}</a><template v-else>{{ l.pending }}</template></li>
          <li v-for="p in T.placeholders" :key="p">{{ p }}</li>
        </ul>
      </details>
      <div class="card">
        <div ref="status" class="status-line" role="status" tabindex="-1">
          <p v-if="view === 'result' && state" :class="state === 'holder' ? 'good' : 'warn'">{{ STATE_TEXT[state] }}</p>
          <p v-else-if="PHASE_TEXT[view]" :class="view === 'signout_failed' ? 'warn' : ''">{{ PHASE_TEXT[view] }}</p>
          <p v-if="account && view !== 'signed_out'" class="mono">{{ T.account }}: {{ short(account) }}</p>
        </div>
        <ul v-if="view === 'pick'" class="wallets">
          <li v-for="w in wallets" :key="w.info.uuid"><button type="button" class="pill" @click="pick(w)">{{ w.info.name }}</button></li>
        </ul>
        <div ref="widget"></div>
        <p class="actions">
          <button v-if="canStart()" type="button" class="pill pill-dark" @click="start">{{ T.start }}</button>
          <button v-else-if="canRetry()" type="button" class="pill" @click="start">{{ T.tryAgain }}</button>
          <button v-if="unlocked()" type="button" class="pill" @click="leave()">{{ T.signOut }}</button>
        </p>
      </div>
    </div>
  </section>
</template>
