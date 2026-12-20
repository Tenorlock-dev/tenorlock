<script setup lang="ts">
// How to connect an agent: concise steps first, technical detail behind disclosures. Copyable examples hold
// placeholders only (lib/agentGuide.ts). The dashboard never asks for, stores or checks a credential: whether an
// agent has connected is read from the agent list ("last accepted request"), never inferred from creating a token.
import { state } from '../store.ts'
import { AGENT_TOOLS, ENV, FAILURES, MAX_AGENT_DAYS, NEEDS_OWNER, RESPONSE_FIELDS, SAMPLE_INSTRUCTION, SUMMARY_EXAMPLE,
  mcpCallExample, mcpConfigExample, restExamples } from '../lib/agentGuide.ts'

defineProps<{open: boolean}>()
const examples = {mcp: mcpConfigExample(), rest: restExamples(), call: mcpCallExample(), instruction: SAMPLE_INSTRUCTION}
async function copy(key: keyof typeof examples) {
  try {
    await navigator.clipboard.writeText(examples[key])
    state.status = 'Copied. It holds placeholders only: put the real values in where your agent runs, never here.'
  } catch { state.status = 'Select the example and copy it.' }
}
</script>

<template>
  <details class="card mb-6" :open="open" aria-label="How to connect an agent">
    <summary class="cursor-pointer font-semibold">How to connect an agent</summary>
    <div class="mt-3 space-y-4 text-sm">
      <div>
        <h2 class="font-semibold">What an agent can and cannot do</h2>
        <ul class="ml-5 list-disc">
          <li>It can only read: balances, declared commitments, available funds, affordability checks, the schedule and coverage.</li>
          <li>It sees only the wallets and tools you grant it here, and nothing of any other workspace.</li>
          <li>It cannot change records, move funds, approve a payment or see operator pages. TENORLOCK gives arithmetic, not spending advice.</li>
          <li>Missing data is reported as unavailable, never as zero. Robinhood Chain Testnet only.</li>
        </ul>
      </div>

      <div>
        <h2 class="font-semibold">Steps</h2>
        <ol class="ml-5 list-decimal space-y-1">
          <li><strong>Create an agent</strong> below, then grant it the wallets and tools it needs. It expires after at most {{ MAX_AGENT_DAYS }} days.</li>
          <li><strong>Store its token</strong> when it is shown: it is shown once. Put it in your agent's secret manager or environment, never in code, a prompt or a chat.</li>
          <li><strong>Get the Access service token</strong> from the TENORLOCK owner. <span class="text-amber-900">Needs the owner: partners cannot create one.</span></li>
          <li><strong>Configure the agent</strong> with the host, both credentials and the MCP or REST examples below.</li>
          <li><strong>Run a first check</strong> from the agent: get_balances, then check_affordability.</li>
          <li><strong>Confirm here:</strong> the agent's status changes from "Not connected yet" once a request with its credentials is accepted.</li>
        </ol>
      </div>

      <div class="rounded border border-stone-300 p-3">
        <h2 class="font-semibold">Two credentials, both required on every request</h2>
        <dl class="mt-1 grid gap-1 sm:grid-cols-[14rem_1fr]">
          <dt class="font-medium">Access service token</dt>
          <dd>A client ID and secret, sent as <span class="mono">CF-Access-Client-Id</span> and <span class="mono">CF-Access-Client-Secret</span>. Issued by the TENORLOCK owner and bound to this workspace only. Short-lived; the owner sets its duration and renews it.</dd>
          <dt class="font-medium">TENORLOCK agent token</dt>
          <dd>Starts with <span class="mono">tlk_agt_</span>, sent as <span class="mono">Authorization: Bearer …</span>. Created by you here, with its own grants. TENORLOCK keeps only its hash.</dd>
        </dl>
        <p class="mt-1">The service token gets a request through the door; the agent token says which agent it is and what it may read. One without the other is refused, and so are two from different workspaces.</p>
      </div>

      <div class="rounded border border-amber-700 bg-amber-50 p-3">
        <h2 class="font-semibold">Needs the TENORLOCK owner or infrastructure not yet in place</h2>
        <ul class="ml-5 list-disc"><li v-for="n in NEEDS_OWNER" :key="n">{{ n }}</li></ul>
      </div>

      <details>
        <summary class="cursor-pointer font-semibold">MCP configuration</summary>
        <div class="mt-2 space-y-2">
          <p>Use an MCP client that supports a remote <strong>Streamable HTTP</strong> server with custom headers, and that runs outside a browser. Endpoint: <span class="mono">https://&lt;your-tenorlock-host&gt;/mcp</span> (POST only). A common configuration shape follows; field names vary by client, and support by any particular client is not verified here. If your client can read values from environment variables, use that instead of writing secrets into a file.</p>
          <pre class="scroll rounded bg-stone-100 p-2 font-mono text-xs" tabindex="0" role="region" aria-label="MCP configuration example">{{ examples.mcp }}</pre>
          <button type="button" class="btn" @click="copy('mcp')">Copy MCP example</button>
        </div>
      </details>

      <details>
        <summary class="cursor-pointer font-semibold">REST examples</summary>
        <div class="mt-2 space-y-2">
          <p>Each tool is also a GET route. Load {{ ENV.host }}, {{ ENV.clientId }}, {{ ENV.clientSecret }} and {{ ENV.token }} from your secret manager. The examples give curl the three secret headers on standard input (curl 7.55 or later), so the values never appear as command arguments, where other processes could read them. Never type a value into the command itself, and do not add -v or --trace.</p>
          <div class="scroll" tabindex="0" role="region" aria-label="Agent tools table"><table class="table">
            <caption class="sr-only">Agent tools</caption>
            <thead><tr><th scope="col">Tool</th><th scope="col">REST route</th><th scope="col">Arguments</th><th scope="col">Reads the chain</th></tr></thead>
            <tbody><tr v-for="t in AGENT_TOOLS" :key="t.id"><th scope="row" class="mono font-normal">{{ t.id }}</th><td class="mono">{{ t.rest }}</td><td>{{ t.args }}</td><td>{{ t.chain ? 'When the stored balance is over 60 s old' : 'No' }}</td></tr></tbody>
          </table></div>
          <pre class="scroll rounded bg-stone-100 p-2 font-mono text-xs" tabindex="0" role="region" aria-label="REST examples">{{ examples.rest }}</pre>
          <button type="button" class="btn" @click="copy('rest')">Copy REST examples</button>
          <p>The same check as one raw MCP call:</p>
          <pre class="scroll rounded bg-stone-100 p-2 font-mono text-xs" tabindex="0" role="region" aria-label="Raw MCP call example">{{ examples.call }}</pre>
          <button type="button" class="btn" @click="copy('call')">Copy MCP call</button>
        </div>
      </details>

      <details>
        <summary class="cursor-pointer font-semibold">First check and a sample instruction</summary>
        <div class="mt-2 space-y-2">
          <p>Call <span class="mono">get_balances</span> first: it lists the wallets this agent may read, with their <span class="mono">wallet_id</span>. Then call <span class="mono">check_affordability</span> with a wallet_id, the asset (USDG or ETH) and the proposal in <strong>base units</strong>: USDG has 6 decimals, so 300 USDG is <span class="mono">300000000</span>; ETH has 18.</p>
          <p>A sample instruction for your agent:</p>
          <blockquote class="rounded border-l-4 border-stone-400 bg-stone-50 p-2">{{ examples.instruction }}</blockquote>
          <button type="button" class="btn" @click="copy('instruction')">Copy instruction</button>
        </div>
      </details>

      <details>
        <summary class="cursor-pointer font-semibold">Reading the response</summary>
        <div class="mt-2 space-y-2">
          <p>REST returns the assessment as JSON. MCP returns the same object as structured content, plus one line of text such as:</p>
          <p class="mono rounded bg-stone-100 p-2">{{ SUMMARY_EXAMPLE }}</p>
          <dl class="grid gap-1 sm:grid-cols-[14rem_1fr]">
            <template v-for="f in RESPONSE_FIELDS" :key="f.field"><dt class="mono">{{ f.field }}</dt><dd>{{ f.meaning }}</dd></template>
          </dl>
        </div>
      </details>

      <details>
        <summary class="cursor-pointer font-semibold">Expiry, rotation and revocation</summary>
        <ul class="mt-2 ml-5 list-disc space-y-1">
          <li><strong>Agent token:</strong> lasts 7, 30 or {{ MAX_AGENT_DAYS }} days as you choose, and is shown once. To rotate it, create a new agent with the same grants, update your agent's secret store, wait for the new one to show "Credentials accepted", then revoke the old one.</li>
          <li><strong>Revoking</strong> an agent here refuses its next request at once. Grant changes apply from its next request.</li>
          <li><strong>Service token:</strong> short-lived, with a duration set by the owner. Ask the owner for renewal before it ends; when it ends, every agent of this workspace is refused.</li>
          <li><strong>After a recovery</strong> of the service, every agent token and service identity may be revoked. The owner re-provisions the service token; you create new agent tokens.</li>
          <li><strong>If a credential may have leaked:</strong> revoke the agent here now, and tell the TENORLOCK owner so they can disable the service token.</li>
        </ul>
      </details>

      <details>
        <summary class="cursor-pointer font-semibold">When something fails</summary>
        <div class="scroll mt-2" tabindex="0" role="region" aria-label="Common failures table"><table class="table">
          <caption class="sr-only">Common failures</caption>
          <thead><tr><th scope="col">What the agent sees</th><th scope="col">What it means</th><th scope="col">What to do</th></tr></thead>
          <tbody><tr v-for="f in FAILURES" :key="f.sign"><th scope="row" class="font-normal">{{ f.sign }}</th><td>{{ f.meaning }}</td><td>{{ f.fix }}</td></tr></tbody>
        </table></div>
      </details>
    </div>
  </details>
</template>
