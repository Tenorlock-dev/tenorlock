<script setup lang="ts">
import { computed, onMounted, onScopeDispose, ref, watch } from 'vue'
import { api, run, say, state, activeWallets } from '../store.ts'
import { IN_FLIGHT_TEXT } from '../lib/api.ts'
import { formatInstant } from '../lib/display.ts'
import { AGENT_TOOLS, agentState } from '../lib/agentGuide.ts'
import AppDialog from '../components/AppDialog.vue'
import AgentGuide from '../components/AgentGuide.vue'
import { createForm, keyedCreate, takeRefill, takeUnclaimed, watchCreate, type ShownToken } from '../lib/requestKey.ts'

type Row = Record<string, any>
const TOOLS = AGENT_TOOLS
const loaded = ref(false)
const agents = ref<Row[]>([])
const name = ref('')
const days = ref('30')
const editing = ref<string | null>(null)
// Save grants is the page's primary action only while its form is actually shown: the agent being edited is listed.
const editingShown = computed(() => editing.value !== null && agents.value.some(a => a.id === editing.value))
const wallets = ref<string[]>([])
const tools = ref<string[]>([])
const dialog = ref<InstanceType<typeof AppDialog> | null>(null)

async function load() { const r = await run(() => api.get<{agents: Row[]}>('/api/v1/agents')); if (r) agents.value = r.agents; loaded.value = true }
const status = (a: Row) => agentState(a, Date.now())
// One request key per submission, kept until the creation is confirmed, outside this view (lib/requestKey.ts). While a
// creation is in flight, Create agent is disabled wherever this view is mounted, and the answer, token included,
// reaches the view mounted when it arrives. After an unknown outcome the next mount comes back filled in, once. Sending
// the same name and period again sends the same body, expiry included, so the server recognises it as a repeat.
type Draft = {name: string, days: string}
const submission = createForm<Draft>('agent')
// The token on screen lives in the module-level form, so mounting this view again shows it until it is dismissed.
const secret = ref<ShownToken | null>(submission.shown)
watch(secret, v => { submission.shown = v })
const refill = takeRefill(submission)
if (refill) { name.value = refill.name; days.value = refill.days }
const inFlight = ref(submission.inFlight)
const agentBody = (d: Draft) => ({name: d.name.trim(), expires_at: new Date(Date.now() + Number(d.days) * 86_400_000).toISOString().replace(/\.\d{3}Z$/, 'Z')})
// A confirmed creation shows its token in this view, even when the answer arrived while another page was open.
function created(sent: Draft, result: unknown) {
  const r = result as Row
  secret.value = {name: r.agent.name, token: r.token}
  if (sent.name === name.value && sent.days === days.value) name.value = ''
  load().then(() => startEdit(r.agent))
}
onScopeDispose(watchCreate(submission, {flight: on => { inFlight.value = on }, confirmed: created}))
const missed = takeUnclaimed(submission)
if (missed) created(missed.draft, missed.result)
async function create() {
  if (submission.inFlight) return
  let spent = false
  const made = await run(keyedCreate(submission, {name: name.value, days: days.value}, agentBody, (b, k) => api.post<Row>('/api/v1/agents', b, k), () => { spent = true }),
    'Agent created. Copy its token now: it is shown only once.',
    'If the list then shows an agent you cannot use because its token was never shown, revoke it and create a new one.')
  // Answered while another page was open: the token waits for the next visit to Agents, so the message says where it is.
  if (made && submission.unclaimed) say('Agent created. Open Agents to copy its token: it is shown only once.', 'success')
  // The agent an earlier copy made is listed, ready to revoke. A quiet reload, so the message about it stays.
  if (spent) { try { agents.value = (await api.get<{agents: Row[]}>('/api/v1/agents')).agents } catch { /* the next load reports it */ } }
}
function startEdit(a: Row) {
  editing.value = a.id
  wallets.value = (a.grants ?? []).filter((g: Row) => g.kind === 'wallet').map((g: Row) => g.value)
  tools.value = (a.grants ?? []).filter((g: Row) => g.kind === 'tool').map((g: Row) => g.value)
}
async function saveGrants() {
  const grants = [...wallets.value.map(value => ({kind: 'wallet', value})), ...tools.value.map(value => ({kind: 'tool', value}))]
  if (await run(() => api.put(`/api/v1/agents/item/grants?id=${editing.value}`, {grants}), 'Grants saved. They apply from the agent\'s next request.')) { editing.value = null; await load() }
}
async function revoke(a: Row) {
  await dialog.value!.open({title: `Revoke ${a.name}?`, message: 'Its next request will be refused. This cannot be undone.', confirm: 'Revoke', danger: true,
    action: () => api.post(`/api/v1/agents/item/revoke?id=${a.id}`, {}), done: 'Agent revoked.', after: load})
}
async function copy() { try { await navigator.clipboard.writeText(secret.value!.token); state.status = 'Token copied.' } catch { state.status = 'Select the token and copy it.' } }
const walletLabel = (id: string) => state.wallets.find(w => w.id === id)?.label ?? id
onMounted(load)
</script>

<template>
  <section aria-labelledby="ag-h">
    <h1 id="ag-h" class="mb-4 text-2xl font-bold">Agents</h1>
    <p class="mb-4 text-sm">An agent can only read: balances, commitments and checks for the wallets and tools you grant. It needs your Access service token and its own token on every request.</p>
    <AgentGuide v-if="loaded" :open="!agents.length" />
    <form class="card mb-6 flex flex-wrap items-end gap-4" @submit.prevent="create">
      <div><label class="label" for="ag-name">Agent name</label><input id="ag-name" v-model="name" class="field" required maxlength="60"></div>
      <div><label class="label" for="ag-days">Expires after</label>
        <select id="ag-days" v-model="days" class="field"><option value="7">7 days</option><option value="30">30 days</option><option value="90">90 days</option></select></div>
      <button class="btn" :class="{'btn-primary': !editingShown}" :disabled="state.busy || inFlight">Create agent</button>
      <p v-if="inFlight" class="text-sm">{{ IN_FLIGHT_TEXT }}</p>
    </form>

    <div v-if="secret" class="card mb-6 border-unknown-line" role="region" aria-labelledby="ag-secret-h">
      <h2 id="ag-secret-h" class="font-semibold">Token for {{ secret.name }}</h2>
      <p class="text-sm">Shown only now. Store it in your agent's secret manager or environment; TENORLOCK keeps only its hash. Never paste it into a chat, a prompt or a repository. The agent also needs the Access service token from the TENORLOCK owner.</p>
      <label class="sr-only" for="ag-token">Agent token</label>
      <input id="ag-token" class="field mono my-2" readonly :value="secret.token" @focus="($event.target as HTMLInputElement).select()">
      <div class="flex gap-2"><button class="btn" @click="copy">Copy</button><button class="btn" @click="secret = null">I have stored it</button></div>
    </div>

    <p v-if="!agents.length" class="text-sm">No agents yet.</p>
    <ul class="space-y-4">
      <li v-for="a in agents" :key="a.id" class="card">
        <div class="flex flex-wrap items-start justify-between gap-2">
          <div>
            <h2 class="font-semibold">{{ a.name }} <span class="text-sm font-normal text-muted">{{ a.revoked_at ? '(revoked)' : '' }}</span></h2>
            <p class="text-sm" :class="status(a).state === 'accepted' ? 'text-muted' : 'text-unknown-ink'">{{ status(a).text }}</p>
            <p class="text-sm text-muted">Token {{ a.token_prefix }}… · expires {{ formatInstant(a.expires_at) }} · last accepted request {{ formatInstant(a.last_used_at, 'never') }}</p>
            <p class="text-sm">Wallets: {{ a.grants.filter((g: any) => g.kind === 'wallet').map((g: any) => walletLabel(g.value)).join(', ') || 'none' }}.
              Tools: {{ a.grants.filter((g: any) => g.kind === 'tool').length }} of 6.</p>
          </div>
          <div v-if="!a.revoked_at" class="flex gap-2">
            <button class="btn" :disabled="state.busy" @click="startEdit(a)">Edit grants</button>
            <button class="btn btn-danger" :disabled="state.busy" :aria-label="'Revoke ' + a.name" @click="revoke(a)">Revoke</button>
          </div>
        </div>
        <form v-if="editing === a.id" class="mt-4 grid gap-4 sm:grid-cols-2" @submit.prevent="saveGrants">
          <fieldset><legend class="label mb-1">Wallets it may read</legend>
            <label v-for="w in activeWallets()" :key="w.id" class="choice text-sm"><input v-model="wallets" type="checkbox" :value="w.id"> {{ w.label }}</label>
          </fieldset>
          <fieldset><legend class="label mb-1">Tools it may use (all read-only)</legend>
            <label v-for="t in TOOLS" :key="t.id" class="choice text-sm"><input v-model="tools" type="checkbox" :value="t.id"> {{ t.label }}</label>
          </fieldset>
          <div class="flex gap-2 sm:col-span-2"><button class="btn btn-primary" :disabled="state.busy">Save grants</button><button type="button" class="btn" @click="editing = null">Close</button></div>
        </form>
      </li>
    </ul>
    <AppDialog ref="dialog" />
  </section>
</template>
