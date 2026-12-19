// The agent interface (P7): six read-only tools. Each one is a thin view over one service call,
// and the agent REST mirror and MCP both call the functions below, so nothing else computes. An agent sees only
// the wallets it is granted: a wallet of another workspace is 404, an ungranted one in this workspace is 403.
import type { WorkspaceScope } from './scope.ts'
import { HttpError, isoSeconds } from './util.ts'
import { snapshot, TOOLS as TOOL_NAMES } from './store.ts'
import * as register from './register.ts'
import { ASSETS, findAsset, formatUnits, freshnessOf } from '../core.ts'

export { TOOLS as TOOL_NAMES } from './store.ts'
export type ToolName = typeof TOOL_NAMES[number]

export type AgentCtx = {
  db: D1Database
  receiptKeys: string | undefined
  scope: WorkspaceScope
  wallets: ReadonlySet<string>           // the agent's wallet grants
  nowMs: number
  refresh: (walletId: string) => Promise<unknown>   // the same 60 s minimum-age refresh as the operator's assess
}
type Args = Record<string, string | undefined>
type Param = { name: string, required: boolean, description: string }
export type Tool = {
  name: ToolName, path: string, title: string, description: string, params: Param[],
  run: (c: AgentCtx, args: Args) => Promise<Record<string, unknown>>,
  summary: (body: Record<string, unknown>) => string
}

const WALLET: Param = {name: 'wallet_id', required: true, description: 'A wallet ID from get_balances (wal_…).'}
const ASSET: Param = {name: 'asset_id', required: true, description: 'ETH, USDG, or a CAIP-19 asset ID such as eip155:46630/erc20:0x7E95…802F.'}
const optional = (p: Param, description: string): Param => ({...p, required: false, description})
const ID = /^wal_[0-9a-f]{32}$/

// 404 when the wallet is not in this workspace (its existence is not revealed), 403 when it is not granted.
async function access(c: AgentCtx, walletId: string | undefined) {
  if (walletId === undefined || !ID.test(walletId)) throw new HttpError(400, 'invalid_request', 'wallet_id')
  const row = await c.db.prepare('SELECT id FROM wallets WHERE workspace_id = ? AND id = ?').bind(c.scope.workspaceId, walletId).first()
  if (!row) throw new HttpError(404, 'not_found')
  if (!c.wallets.has(walletId)) throw new HttpError(403, 'forbidden_scope', 'wallet_id')
  return walletId
}
function asset(ref: string | undefined) {
  if (ref === undefined || ref === '') throw new HttpError(400, 'invalid_request', 'asset_id')
  try { return findAsset(ref) } catch { throw new HttpError(400, 'invalid_request', 'asset_id') }
}
const units = (amount: unknown, decimals: number) => typeof amount === 'string' ? formatUnits(amount, decimals) : 'unknown'

// The newest observation per granted wallet and asset: one index seek each (migration 0006), never the history.
// CROSS JOIN fixes SQLite's join order (wallets, then assets, then the lookup); with a plain JOIN the planner may
// start from observations and walk the workspace. The ids are distinct (a single id, or the grant set).
export const BALANCES_LATEST_SQL = `SELECT o.wallet_id, o.asset_id, o.id, o.status, o.amount, o.block_number, o.block_time, o.observed_at, o.finality,
    o.source_id, o.error_code
  FROM (SELECT value AS wallet_id FROM json_each(?)) w CROSS JOIN assets a CROSS JOIN observations o ON o.workspace_id = ? AND o.id =
    (SELECT id FROM observations WHERE workspace_id = ? AND wallet_id = w.wallet_id AND asset_id = a.asset_id ORDER BY observed_at DESC, id DESC LIMIT 1)`
async function balances(c: AgentCtx, args: Args) {
  const ids = args.wallet_id !== undefined ? [await access(c, args.wallet_id)] : [...c.wallets]
  const json = JSON.stringify(ids)
  const [ws, wallets, assets, observations] = await snapshot(c.db, [
    c.db.prepare('SELECT id FROM workspaces WHERE id = ?').bind(c.scope.workspaceId),
    c.db.prepare(`SELECT id, label, address, archived_at FROM wallets WHERE workspace_id = ? AND id IN (SELECT value FROM json_each(?))
      ${args.wallet_id === undefined ? 'AND archived_at IS NULL' : ''} ORDER BY created_at, id`).bind(c.scope.workspaceId, json),
    c.db.prepare('SELECT asset_id, verification_status FROM assets').bind(),
    c.db.prepare(BALANCES_LATEST_SQL).bind(json, c.scope.workspaceId, c.scope.workspaceId)])
  // Checked again inside the snapshot: a deletion after access() must be 404, never an empty answer.
  if (!ws.length || (args.wallet_id !== undefined && !wallets.length)) throw new HttpError(404, 'not_found')
  const asOf = isoSeconds(c.nowMs)
  return {as_of: asOf, wallets: wallets.map(w => ({
    wallet_id: w.id, label: w.label, address: w.address, ownership: 'unverified', archived_at: w.archived_at,
    balances: ASSETS.map(a => {
      const o = observations.find(x => x.wallet_id === w.id && x.asset_id === a.assetId)
      const fresh = o && o.status === 'ok' && o.block_time ? freshnessOf(asOf, o.block_time as string) : null
      return {asset_id: a.assetId, symbol: a.symbol, decimals: a.decimals,
        verification_status: (assets.find(x => x.asset_id === a.assetId)?.verification_status as string | undefined) ?? null,
        balance: o && o.status === 'ok' ? o.amount : null, freshness: fresh ? fresh.freshness : null, observation_age_seconds: fresh ? fresh.ageSeconds : null,
        observation: o ? {id: o.id, status: o.status, block_number: o.block_number, block_time: o.block_time, observed_at: o.observed_at,
          finality: o.finality, source: o.source_id, error_code: o.error_code} : null}
    })
  }))}
}

async function commitments(c: AgentCtx, args: Args) {
  const walletId = await access(c, args.wallet_id)
  const a = asset(args.asset_id)
  const status = args.status ?? 'open'
  if (!['open', 'settled', 'cancelled'].includes(status)) throw new HttpError(400, 'invalid_request', 'status')
  // The wallet is checked again in the same snapshot as the rows: a deletion in between is 404, never an empty list.
  const [wallet, rows] = await snapshot(c.db, [
    c.db.prepare('SELECT id FROM wallets WHERE workspace_id = ? AND id = ?').bind(c.scope.workspaceId, walletId),
    c.db.prepare(`SELECT id, category, funding, escrow_funded_amount, outstanding, due_at, label, counterparty, source_kind, source_ns, source_id, revision
      FROM obligations WHERE workspace_id = ? AND wallet_id = ? AND asset_id = ? AND status = ? ORDER BY due_at, id`)
      .bind(c.scope.workspaceId, walletId, a.assetId, status)])
  if (!wallet.length) throw new HttpError(404, 'not_found')
  return {wallet_id: walletId, asset_id: a.assetId, status, commitments: rows}
}

async function assessment(c: AgentCtx, args: Args, proposal: string | null) {
  const walletId = await access(c, args.wallet_id)
  const a = asset(args.asset_id)
  if (proposal !== null && proposal === '') throw new HttpError(400, 'invalid_request', 'proposal')
  register.proposalOf(proposal)   // a bad proposal is 400 before any chain read, so bad input never spends an RPC call
  await c.refresh(walletId)
  return register.assess(c.db, c.receiptKeys, c.scope, walletId, a.assetId, proposal, c.nowMs)
}

async function schedule(c: AgentCtx, args: Args) {
  const walletId = await access(c, args.wallet_id)
  const a = asset(args.asset_id)
  if (args.days === undefined) throw new HttpError(400, 'invalid_request', 'days')
  return register.schedule(c.db, c.scope, walletId, a.assetId, args.days, c.nowMs)
}

async function coverage(c: AgentCtx, args: Args) {
  const ids = args.wallet_id !== undefined ? [await access(c, args.wallet_id)] : [...c.wallets]
  return register.coverage(c.db, c.scope, c.nowMs, ids)
}

function assessmentSummary(body: Record<string, unknown>) {
  const a = findAsset(body.asset_id)
  const fmt = (k: string) => `${units(body[k], a.decimals)} ${a.symbol}`
  const head = body.reliability === 'unavailable'
    ? `Unavailable (${(body.reasons as string[]).join(', ')}): no figures are given.`
    : `Balance ${fmt('balance')}, minus obligations ${fmt('obligations')} and reserve ${fmt('reserve')}, leaves ${fmt('available')} available.`
  const fit = body.proposal === null || body.arithmetic_result === null ? ''
    : body.arithmetic_result === 'fits' ? ` The proposal of ${fmt('proposal')} fits, leaving ${fmt('remaining')}.`
      : ` The proposal of ${fmt('proposal')} does not fit: the shortfall is ${fmt('shortfall')}.`
  return `${head}${fit} Reliability: ${body.reliability}. Ownership unverified. ${body.notice}`
}

export const TOOLS: Record<ToolName, Tool> = {
  get_balances: {
    name: 'get_balances', path: '/api/v1/agent/balances', title: 'Watched balances',
    description: 'The wallets this agent may read, with each asset\'s latest stored observation. Start here to discover your scope. ' +
      'Ownership of every address is unverified. This does not read the chain.',
    params: [optional(WALLET, 'Limit to one wallet. Omit for every granted wallet.')], run: balances,
    summary: b => `${(b.wallets as unknown[]).length} wallet(s) in scope. Ownership unverified.`
  },
  get_commitments: {
    name: 'get_commitments', path: '/api/v1/agent/commitments', title: 'Declared commitments',
    description: 'Obligations declared by the operator for one wallet and asset, with their source. Amounts are base-unit strings.',
    params: [WALLET, ASSET, {name: 'status', required: false, description: 'open (default), settled or cancelled.'}], run: commitments,
    summary: b => `${(b.commitments as unknown[]).length} ${b.status} commitment(s).`
  },
  get_available_funds: {
    name: 'get_available_funds', path: '/api/v1/agent/available', title: 'Available funds',
    description: 'Observed balance minus open obligations and the reserve, with freshness, finality and coverage. ' +
      'Refreshes the balance when the stored one is over 60 s old. Arithmetic only, not a statement of solvency.',
    params: [WALLET, ASSET], run: (c, args) => assessment(c, args, null), summary: assessmentSummary
  },
  check_affordability: {
    name: 'check_affordability', path: '/api/v1/agent/check', title: 'Check affordability',
    description: 'Whether a proposed amount fits in the available funds. A shortfall is a normal result, not an error. ' +
      'Returns a signed replay receipt the operator can reproduce. It never authorizes execution.',
    params: [WALLET, ASSET, {name: 'proposal', required: true, description: 'The proposed amount in base units, as a decimal string (USDG has 6 decimals).'}],
    run: (c, args) => assessment(c, args, args.proposal ?? ''), summary: assessmentSummary
  },
  get_commitment_schedule: {
    name: 'get_commitment_schedule', path: '/api/v1/agent/schedule', title: 'Commitment schedule',
    description: 'Open obligations grouped by due date over the next 1, 7 or 30 days. Does not read the chain.',
    params: [WALLET, ASSET, {name: 'days', required: true, description: '1, 7 or 30.'}], run: schedule,
    summary: () => 'Schedule of declared obligations.'
  },
  get_data_coverage: {
    name: 'get_data_coverage', path: '/api/v1/agent/coverage', title: 'Data coverage',
    description: 'What the records cover for this agent\'s wallets: sources, freshness, pending conflicts and exclusions. ' +
      'Coverage is operator-declared and never complete.',
    params: [optional(WALLET, 'Limit to one wallet. Omit for every granted wallet.')], run: coverage,
    summary: b => `Coverage is ${b.coverage}; ${b.pending_conflicts} pending conflict(s).`
  }
}

// REST arguments: each named parameter at most once, no unknown parameter, no empty value.
export function restArgs(tool: Tool, url: URL): Args {
  const known = new Set(tool.params.map(p => p.name))
  for (const name of url.searchParams.keys()) if (!known.has(name)) throw new HttpError(400, 'invalid_request', name)
  const args: Args = {}
  for (const p of tool.params) {
    const values = url.searchParams.getAll(p.name)
    if (values.length > 1 || values[0] === '' || (p.required && !values.length)) throw new HttpError(400, 'invalid_request', p.name)
    if (values.length) args[p.name] = values[0]
  }
  return args
}

export const AGENT_TOOLS: readonly Tool[] = Object.values(TOOLS)
