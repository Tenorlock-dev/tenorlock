// The agent onboarding guide: what an agent can do, the two credentials, copyable examples and what failures mean.
// Every copyable example holds placeholders only: no host, ID or credential of this workspace ever goes into a
// template or the clipboard. Facts here follow the agent interface as built (src/app/agent.ts, src/app/mcp.ts);
// tests keep the tool list, the error codes and the limits in step with it.
// No Vue import, so the dependency-free tests can run it.

export const PLACEHOLDER = {
  host: 'https://<your-tenorlock-host>',
  wallet: '<wallet_id from get_balances>'
}
// Environment variable names for the three secrets. Examples refer to these names, never to values.
export const ENV = {host: 'TENORLOCK_HOST', clientId: 'TENORLOCK_ACCESS_CLIENT_ID', clientSecret: 'TENORLOCK_ACCESS_CLIENT_SECRET', token: 'TENORLOCK_AGENT_TOKEN'}

// The six tools, all read-only. The ids match the server's tool names; a test checks them.
export const AGENT_TOOLS = [
  {id: 'get_balances', label: 'Balances (and which wallets it may see)', rest: '/api/v1/agent/balances', args: 'wallet_id (optional)', chain: false},
  {id: 'get_commitments', label: 'Commitments', rest: '/api/v1/agent/commitments', args: 'wallet_id, asset_id, status (optional)', chain: false},
  {id: 'get_available_funds', label: 'Available funds', rest: '/api/v1/agent/available', args: 'wallet_id, asset_id', chain: true},
  {id: 'check_affordability', label: 'Check affordability', rest: '/api/v1/agent/check', args: 'wallet_id, asset_id, proposal', chain: true},
  {id: 'get_commitment_schedule', label: 'Schedule', rest: '/api/v1/agent/schedule', args: 'wallet_id, asset_id, days (1, 7 or 30)', chain: false},
  {id: 'get_data_coverage', label: 'Coverage', rest: '/api/v1/agent/coverage', args: 'wallet_id (optional)', chain: false}
] as const

export const MAX_AGENT_DAYS = 90

// A common configuration shape for an MCP client that supports remote Streamable HTTP servers with custom headers.
// Field names differ between clients; the transport, URL and three headers are what matter.
export function mcpConfigExample(): string {
  return JSON.stringify({mcpServers: {tenorlock: {
    type: 'http',
    url: `${PLACEHOLDER.host}/mcp`,
    headers: {
      'CF-Access-Client-Id': '<access-client-id>',
      'CF-Access-Client-Secret': '<access-client-secret>',
      Authorization: 'Bearer <agent-token>'
    }
  }}}, null, 2) + '\n'
}

// REST and raw MCP calls with curl. The three secrets are never command-line arguments, where any local user could
// read them in the process list: curl reads the header lines from standard input (-H @-, curl 7.55 or later), and
// the shell fills them in from environment variables in a here-document, without starting another process. The
// host, the wallet ID and the MCP request body are not secret and stay as arguments.
const stdinHeaders = `-H @- <<EOF\nCF-Access-Client-Id: $${ENV.clientId}\nCF-Access-Client-Secret: $${ENV.clientSecret}\nAuthorization: Bearer $${ENV.token}\nEOF`
export function restExamples(): string {
  return [
    `# Load ${ENV.host}, ${ENV.clientId}, ${ENV.clientSecret} and ${ENV.token} from your secret manager first.`,
    `# The secrets go to curl on standard input, never as arguments. Do not add -v or --trace: they print headers.`,
    ``,
    `# 1. Which wallets this agent may read (start here)`,
    `curl -sS "$${ENV.host}/api/v1/agent/balances" ${stdinHeaders}`,
    ``,
    `# 2. Would a payment of 300 USDG fit? The proposal is in base units: USDG has 6 decimals.`,
    `curl -sS "$${ENV.host}/api/v1/agent/check?wallet_id=${PLACEHOLDER.wallet}&asset_id=USDG&proposal=300000000" ${stdinHeaders}`
  ].join('\n') + '\n'
}
export function mcpCallExample(): string {
  const body = JSON.stringify({jsonrpc: '2.0', id: 1, method: 'tools/call',
    params: {name: 'check_affordability', arguments: {wallet_id: PLACEHOLDER.wallet, asset_id: 'USDG', proposal: '300000000'}}})
  return `curl -sS -X POST "$${ENV.host}/mcp" \\\n  -H "Content-Type: application/json" \\\n  -H "Accept: application/json, text/event-stream" \\\n  -d '${body}' \\\n  ${stdinHeaders}\n`
}

// An instruction an operator can give their own agent. It names no wallet ID and no credential.
export const SAMPLE_INSTRUCTION =
  'Before you commit to any payment from our treasury wallet, call get_balances to find its wallet_id, then call ' +
  'check_affordability with that wallet_id, the asset (USDG) and the amount in base units (USDG has 6 decimals, so ' +
  '300 USDG is 300000000). Report the result exactly as TENORLOCK states it, including its reliability and reasons. ' +
  'If reliability is not "determinate", or the result is a shortfall or has no figures, do not proceed: tell me what ' +
  'it said. TENORLOCK\'s answer is arithmetic on our declared records, not an approval or advice. Never ask for, ' +
  'repeat or store the TENORLOCK credentials in this conversation.'

// How to read an assessment, field by field.
export const RESPONSE_FIELDS: {field: string, meaning: string}[] = [
  {field: 'reliability', meaning: '"determinate": every input present and current enough. "indeterminate": inputs present but stale, ahead of the clock or with import conflicts. "unavailable": a required input is missing, so no figures are given.'},
  {field: 'arithmetic_result', meaning: '"fits" or "shortfall" for a proposal; null when there is no proposal or no result. A shortfall is a normal answer, not an error.'},
  {field: 'available, remaining, shortfall', meaning: 'Base-unit strings (USDG has 6 decimals, ETH 18). When reliability is "unavailable" they are null, never zero.'},
  {field: 'reasons', meaning: 'Why a result is uncertain or missing, with the same codes the Explain view words for you.'},
  {field: 'ownership', meaning: 'Always "unverified": watching an address does not prove who controls it.'},
  {field: 'execution_authorized', meaning: 'Always false. TENORLOCK never approves, reserves or makes a payment.'},
  {field: 'replay_receipt', meaning: 'A signed receipt of the inputs. Paste it into Explain, "Replay a receipt", to see the same result with every input.'}
]
// The one-line text an MCP result carries next to its structured content (format of the server's summary).
export const SUMMARY_EXAMPLE = 'Balance 2500 USDG, minus obligations 150 USDG and reserve 100 USDG, leaves 2250 USDG available. ' +
  'The proposal of 300 USDG fits, leaving 1950 USDG. Reliability: determinate. Ownership unverified. …'

// What a refusal means, by what the agent sees. Codes are the API's own; a test checks each exists in the app.
export const FAILURES: {sign: string, code: string | null, meaning: string, fix: string}[] = [
  {sign: 'An HTML page or a sign-in redirect instead of JSON (hosted environments)', code: null,
    meaning: 'Cloudflare Access stopped the request before TENORLOCK: the service token is missing, wrong, expired or disabled.',
    fix: 'Check the two CF-Access headers. If they are right, ask the TENORLOCK owner whether the service token is still active.'},
  {sign: '401', code: 'unauthenticated',
    meaning: 'The agent token is missing, wrong, expired or revoked; it belongs to another workspace than the service token; or the service token is no longer bound to this workspace.',
    fix: 'Check the Authorization header and this agent\'s status above. A revoked or expired agent needs a new token.'},
  {sign: '403 forbidden_scope', code: 'forbidden_scope',
    meaning: 'The wallet is in this workspace but not granted to this agent, or the tool is not granted.',
    fix: 'Edit the agent\'s grants here. Changes apply from its next request.'},
  {sign: '403 csrf_rejected', code: 'csrf_rejected',
    meaning: 'The request carried an Origin header, which every browser adds. Agents must call from a server or desktop process, not a web page.',
    fix: 'Call from the agent\'s own runtime. Browser-based MCP clients are not supported.'},
  {sign: '404 not_found', code: 'not_found', meaning: 'The wallet ID is not in this workspace (another workspace\'s IDs are never revealed).', fix: 'Use a wallet_id returned by get_balances.'},
  {sign: '400 invalid_request', code: 'invalid_request',
    meaning: 'An argument is missing, unknown or malformed; the response names the field. A proposal must be a base-unit integer string.',
    fix: 'Correct the named field. For 300 USDG send "300000000".'},
  {sign: '406 Not Acceptable (MCP)', code: null, meaning: 'The MCP request did not accept both JSON and event streams.', fix: 'Send Accept: application/json, text/event-stream. Standard MCP clients do.'},
  {sign: '405 method_not_allowed', code: 'method_not_allowed', meaning: 'REST tools are GET only; MCP is POST only. The older HTTP+SSE transport is not served.', fix: 'Use GET for REST, and a Streamable HTTP MCP client.'},
  {sign: '429 rate_limited', code: 'rate_limited', meaning: 'Too many requests in a minute.', fix: 'Wait for the Retry-After time (60 s) and slow down.'},
  {sign: '503 auth_unavailable, storage_unavailable or chain_unavailable', code: 'auth_unavailable',
    meaning: 'A service TENORLOCK depends on did not answer. Nothing is guessed.', fix: 'Try again later. If it persists, tell the TENORLOCK owner.'},
  {sign: '200 with reliability "unavailable"', code: null,
    meaning: 'The call worked, but a required input is missing: for example the balance could not be read or no reserve is set. The figures are null, never zero.',
    fix: 'Read the reasons. The Explain view words them and links to the fix.'},
  {sign: 'No answer, a DNS or TLS error', code: null,
    meaning: 'The agent did not reach TENORLOCK at all. Before Pilot A, no partner host exists yet.',
    fix: 'Check the host you were given. Hosts are provided by the TENORLOCK owner.'}
]

// Steps that depend on the TENORLOCK owner or on infrastructure that is not in place yet.
export const NEEDS_OWNER = [
  'Partner access itself: agents of design partners cannot connect until the owner opens it.',
  'Issuing the Access service token and binding it to this workspace (one token per workspace; partners cannot create one).',
  'The service token\'s duration and its renewal: it is short-lived, and the owner sets how long.',
  'A secure way to deliver the service token secret: never by email, chat or an AI assistant.',
  'The host your agent calls (staging or a pilot environment).',
  'Live testnet balance reads and their rate limits: reads are off on staging today, and can be unavailable or stale, never zero.',
  'Re-provisioning after a recovery, which revokes every agent token and service identity.'
]

// One agent's state in words, from the fields the agents list already returns. Creating a token is not a
// connection: "connected" needs an accepted request, which the server records at most once an hour.
export type AgentState = 'revoked' | 'expired' | 'no_grants' | 'not_connected' | 'accepted'
export function agentState(a: Record<string, any>, nowMs: number): {state: AgentState, text: string} {
  if (a.revoked_at) return {state: 'revoked', text: 'Revoked: every request with its token is refused.'}
  const expires = Date.parse(a.expires_at)
  if (Number.isFinite(expires) && expires <= nowMs) return {state: 'expired', text: 'Expired: every request with its token is refused. Create a new agent to continue.'}
  const grants = (a.grants ?? []) as {kind: string}[]
  const wallets = grants.filter(g => g.kind === 'wallet').length
  const tools = grants.filter(g => g.kind === 'tool').length
  const soon = Number.isFinite(expires) && expires - nowMs <= 7 * 86_400_000
    ? ` Expires in ${Math.max(1, Math.ceil((expires - nowMs) / 86_400_000))} day(s): create its replacement before then.` : ''
  if (!wallets || !tools) return {state: 'no_grants', text: `Cannot read anything yet: grant at least one wallet and one tool.${soon}`}
  if (!a.last_used_at) return {state: 'not_connected', text: `Not connected yet: no request with this agent's token has been accepted. Creating a token does not connect an agent.${soon}`}
  return {state: 'accepted', text: `Credentials accepted: the agent reached TENORLOCK with both credentials (recorded at most once an hour). Its tool results show whether each call worked.${soon}`}
}
