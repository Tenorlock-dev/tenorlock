// First-run guidance for the dashboard. Presentation only: it reads what the API already returns and
// decides which setup step comes next. It computes no figure, grants nothing and changes no record.
// An input that could not be loaded stays unknown: a step is never shown as done on missing data.
// No Vue import, so the dependency-free tests can run it.

export type StepId = 'wallet' | 'balance' | 'reserve' | 'obligations' | 'assess'
export type Step = { id: StepId, title: string, done: boolean, detail: string, href: string, action: string }
export type SetupInput = {
  activeWallets: number,
  // Latest observation status per active wallet and asset, from GET /api/v1/coverage. null: not loaded.
  balanceStatuses: string[] | null,
  // Reserve status per active wallet and asset, from GET /api/v1/reserves. null: not loaded.
  reserveStatuses: string[] | null,
  // Manual obligations plus applied import sources, from the coverage report. null: not loaded.
  obligationSources: number | null,
  registerReviewedAt: string | null,
  // A result other than "unavailable" was shown since this page loaded.
  assessed: boolean
}

// What the reader gets, said once while setup is under way. It claims nothing beyond the arithmetic.
export const PURPOSE_TEXT = 'TENORLOCK shows how much of a wallet\'s balance is still free once the obligations and reserve you record are set aside, with a signed receipt you can replay. It only watches addresses: no keys, signatures or funds are needed.'

const UNKNOWN = 'Could not be checked right now.'

export function setupSteps(i: SetupInput): { steps: Step[], done: number, next: Step | null } {
  const hasWallet = i.activeWallets > 0
  const okBalances = i.balanceStatuses?.filter(s => s === 'ok').length ?? 0
  const failed = i.balanceStatuses?.some(s => s !== 'ok' && s !== 'unknown') ?? false
  const reservesSet = i.reserveStatuses?.filter(s => s === 'set').length ?? 0
  const steps: Step[] = [
    {id: 'wallet', title: 'Add a wallet', done: hasWallet, href: '#wallets', action: 'Go to Wallets',
      detail: hasWallet ? `${i.activeWallets} watched.` : 'A Robinhood Chain Testnet address to watch.'},
    {id: 'balance', title: 'Read its balance', done: okBalances > 0, href: '#wallets', action: 'Read balances',
      detail: !hasWallet ? 'Needs a wallet first.' : i.balanceStatuses === null ? UNKNOWN
        : okBalances > 0 ? 'A balance has been read from the chain.'
          : failed ? 'The last read did not return a balance. No balance is assumed.' : 'No balance has been read yet.'},
    {id: 'reserve', title: 'Set a reserve', done: reservesSet > 0, href: '#reserves', action: 'Go to Reserves',
      detail: !hasWallet ? 'Needs a wallet first.' : i.reserveStatuses === null ? UNKNOWN
        : reservesSet > 0 ? `${reservesSet} of ${i.reserveStatuses.length} set.` : 'What you keep aside. 0 is a valid reserve.'},
    {id: 'obligations', title: 'Record what it owes', done: (i.obligationSources ?? 0) > 0 || i.registerReviewedAt !== null,
      href: '#obligations', action: 'Go to Obligations',
      detail: i.obligationSources === null ? UNKNOWN
        : i.obligationSources > 0 ? 'Obligations are recorded.'
          : i.registerReviewedAt !== null ? 'The register is marked reviewed with nothing owed.'
            : 'Record or import them. If nothing is owed, mark the register reviewed under Workspace.'},
    {id: 'assess', title: 'Explain a balance', done: i.assessed, href: '#explain', action: 'Go to Explain',
      detail: i.assessed ? 'A result has been shown.' : 'See what is available after obligations and the reserve.'}
  ]
  const done = steps.filter(s => s.done).length
  return {steps, done, next: steps.find(s => !s.done) ?? null}
}

// Plain-language states for the Wallets view.
const OBSERVATION_TEXT: Record<string, string> = {
  ok: 'Read',
  unavailable: 'Not read: the chain could not be reached',
  chain_mismatch: 'Refused: the RPC answered for another chain',
  asset_mismatch: 'Refused: the asset contract did not match',
  superseded: 'Replaced by a reorganization',
  unknown: 'Not read yet'
}
export const observationText = (status: string | null | undefined) => OBSERVATION_TEXT[status ?? 'unknown'] ?? status ?? OBSERVATION_TEXT.unknown

const SKIP_TEXT: Record<string, string> = {
  min_age: 'No new read: the last read was under 60 s ago. The results of that read are shown.',
  reads_disabled: 'No new read: chain reads are off in this environment, so no balance can be read. None is assumed.',
  assets_disabled: 'No new read: every asset is disabled after a failed contract check. None is assumed.',
  concurrent: 'No new read: another read of this wallet is in progress. Try again in a few seconds.',
  rpc_budget: 'No new read: chain reads are not allowed right now in this environment (the read allowance is closed or used up). None is assumed.'
}
const WARN_SKIPS = new Set(['reads_disabled', 'assets_disabled', 'rpc_budget'])

// One asset's part in a balance refresh: read now, not read now (the read was made but returned no balance), or
// not part of this read (left out by the server, or the whole read was skipped).
export type AssetOutcome = { asset_id: string, symbol: string, outcome: 'read' | 'not_read' | 'not_attempted', text: string }
export type RefreshOutcome = {
  kind: 'complete' | 'partial' | 'failed' | 'skipped' | 'unknown',
  tone: 'success' | 'info' | 'warning',
  text: string,
  assets: AssetOutcome[]
}
type Obs = { asset_id: string, status: string, observed_at: string }
const isObs = (o: unknown): o is Obs => !!o && typeof o === 'object' &&
  typeof (o as Obs).asset_id === 'string' && typeof (o as Obs).status === 'string' && typeof (o as Obs).observed_at === 'string'
const lower = (s: string) => s.charAt(0).toLowerCase() + s.slice(1)
const list = (items: string[]) => items.length < 2 ? items.join('') : `${items.slice(0, -1).join(', ')} and ${items.at(-1)}`

// What a POST …/observe answer says about the balances, per asset. `refreshed: true` only means a read was made and
// stored; whether it returned a balance is each observation's own status, so success is claimed only for assets whose
// newest observation, from this read, is "ok". The observations of one read share their `observed_at`; an asset whose
// newest observation is older was not part of this read (the server reads only enabled assets). An answer of any
// other shape claims nothing.
export function refreshOutcome(answer: unknown, symbolOf: (assetId: string) => string): RefreshOutcome {
  const r = answer as {refreshed?: unknown, skipped_reason?: unknown, observations?: unknown} | null
  const unknown: RefreshOutcome = {kind: 'unknown', tone: 'warning', assets: [],
    text: 'The answer did not show whether any balance was read. No balance is assumed.'}
  if (!r || typeof r !== 'object' || typeof r.refreshed !== 'boolean' || !Array.isArray(r.observations) || !r.observations.every(isObs)) return unknown
  const obs = r.observations as Obs[]
  if (!r.refreshed) {
    const reason = typeof r.skipped_reason === 'string' ? r.skipped_reason : ''
    const assets = obs.map(o => ({asset_id: o.asset_id, symbol: symbolOf(o.asset_id), outcome: 'not_attempted' as const,
      text: `${symbolOf(o.asset_id)}: not read now; the last read ${o.status === 'ok' ? 'returned a balance' : `returned none (${lower(observationText(o.status))})`}`}))
    return {kind: 'skipped', tone: WARN_SKIPS.has(reason) ? 'warning' : 'info', assets,
      text: SKIP_TEXT[reason] ?? 'No new read was made. None is assumed.'}
  }
  if (!obs.length) return unknown
  const latest = obs.map(o => o.observed_at).sort().at(-1)!
  const assets: AssetOutcome[] = obs.map(o => {
    const symbol = symbolOf(o.asset_id)
    if (o.observed_at !== latest) return {asset_id: o.asset_id, symbol, outcome: 'not_attempted', text: `${symbol}: not part of this read (the asset is not enabled for reads)`}
    if (o.status === 'ok') return {asset_id: o.asset_id, symbol, outcome: 'read', text: `${symbol}: read`}
    return {asset_id: o.asset_id, symbol, outcome: 'not_read', text: `${symbol}: ${lower(observationText(o.status))}`}
  })
  const read = assets.filter(a => a.outcome === 'read')
  const rest = assets.filter(a => a.outcome !== 'read')
  if (!rest.length) return {kind: 'complete', tone: 'success', assets, text: `Balances read from the chain: ${list(read.map(a => a.symbol))}.`}
  if (read.length) return {kind: 'partial', tone: 'warning', assets,
    text: `Only part of the balances was read. ${assets.map(a => a.text).join('. ')}. No balance is assumed for the rest.`}
  return {kind: 'failed', tone: 'warning', assets, text: `No balance was read. ${assets.map(a => a.text).join('. ')}. No balance is assumed.`}
}
