// The holder check in the browser, without any framework: wallet discovery (EIP-6963), the account request
// (EIP-1193), the challenge, personal_sign and the verify call. The page (Holder.vue) only shows the states this
// module returns, so the whole flow can be tested with a mock provider and a mock fetch.
//
// What it never does: ask for a private key or recovery phrase, send a transaction, switch or add a chain (the
// signed text is an off-chain message), or keep the account anywhere but in memory. Wallet announcements are
// untrusted: only a bounded name is kept and shown as text; icons are ignored.

export type RequestArgs = {method: string, params?: readonly unknown[]}
export type Eip1193Provider = {
  request(args: RequestArgs): Promise<unknown>
  on?(event: string, listener: (...args: unknown[]) => void): unknown
  removeListener?(event: string, listener: (...args: unknown[]) => void): unknown
}
export type WalletInfo = {uuid: string, name: string, rdns: string}
export type DiscoveredWallet = {info: WalletInfo, provider: Eip1193Provider}

// What the Worker answers, plus the states that arise in the browser.
// Texts depend on how far the flow got: before the challenge nothing was sent; after it the address was sent; after
// personal_sign returned, something was signed. Each state below is reached at one of those stages only, except the
// neutral ones (network_error, wallet_error, unavailable) whose texts hold at any stage.
export type HolderState =
  | 'holder' | 'below_threshold' | 'could_not_check' | 'limit' | 'rate_limited' | 'unlock_off' | 'expired' | 'replayed'
  | 'invalid_signature' | 'invalid_message' | 'turnstile_failed' | 'unavailable'
  | 'not_ready' | 'no_wallet' | 'rejected' | 'rejected_signature' | 'account_changed' | 'no_account' | 'wallet_error'
  | 'network_error' | 'bad_reply' | 'not_accepted' | 'switched_signed_out'

const WORKER_OUTCOMES: readonly HolderState[] = ['holder', 'below_threshold', 'could_not_check', 'limit', 'rate_limited', 'unlock_off', 'expired',
  'replayed', 'invalid_signature', 'invalid_message', 'turnstile_failed', 'unavailable']

const ADDRESS = /^0x[0-9a-fA-F]{40}$/
const USER_REJECTED = 4001

export function cleanInfo(info: unknown): WalletInfo | null {
  if (!info || typeof info !== 'object') return null
  const {uuid, name, rdns} = info as Record<string, unknown>
  if (typeof uuid !== 'string' || !/^[0-9a-fA-F-]{8,64}$/.test(uuid)) return null
  if (typeof name !== 'string') return null
  const shown = name.replace(/[\u0000-\u001f\u007f-\u009f​-‏‪-‮⁦-⁩]/g, '').trim().slice(0, 40)
  if (!shown) return null
  return {uuid, name: shown, rdns: typeof rdns === 'string' ? rdns.slice(0, 100) : ''}
}

// EIP-6963: ask every installed wallet to announce itself, then collect the answers for a short while. Duplicates
// (same uuid) count once. A wallet that never answers is simply not listed.
export async function discoverWallets(target: EventTarget, waitMs = 400,
  wait: (ms: number) => Promise<void> = ms => new Promise(resolve => setTimeout(resolve, ms))): Promise<DiscoveredWallet[]> {
  const found = new Map<string, DiscoveredWallet>()
  const listener = (event: Event) => {
    const detail = (event as CustomEvent).detail as {info?: unknown, provider?: unknown} | undefined
    const info = cleanInfo(detail?.info)
    const provider = detail?.provider as Eip1193Provider | undefined
    if (!info || !provider || typeof provider.request !== 'function' || found.has(info.uuid)) return
    found.set(info.uuid, {info, provider})
  }
  target.addEventListener('eip6963:announceProvider', listener)
  try {
    target.dispatchEvent(new Event('eip6963:requestProvider'))
    await wait(waitMs)
  } finally {
    target.removeEventListener('eip6963:announceProvider', listener)
  }
  return [...found.values()]
}

const errorCode = (error: unknown): number | undefined =>
  error && typeof error === 'object' && typeof (error as {code?: unknown}).code === 'number' ? (error as {code: number}).code : undefined

export class FlowStop extends Error {
  state: HolderState
  constructor(state: HolderState) { super(state); this.state = state }
}

async function call(provider: Eip1193Provider, args: RequestArgs, rejected: HolderState = 'rejected'): Promise<unknown> {
  try { return await provider.request(args) } catch (error) {
    throw new FlowStop(errorCode(error) === USER_REJECTED ? rejected : 'wallet_error')
  }
}

function firstAccount(value: unknown): string {
  if (!Array.isArray(value) || value.length === 0) throw new FlowStop('no_account')
  const account = value[0]
  if (typeof account !== 'string' || !ADDRESS.test(account)) throw new FlowStop('wallet_error')
  return account
}

// Asks the chosen wallet for its account. The user may refuse (4001).
export async function requestAccount(provider: Eip1193Provider): Promise<string> {
  return firstAccount(await call(provider, {method: 'eth_requestAccounts'}))
}

// The account the wallet reports now, without prompting.
export async function currentAccount(provider: Eip1193Provider): Promise<string | null> {
  try { return firstAccount(await call(provider, {method: 'eth_accounts'})) } catch { return null }
}

const utf8Hex = (text: string): string => '0x' + Array.from(new TextEncoder().encode(text), b => b.toString(16).padStart(2, '0')).join('')
const sameAccount = (a: string | null, b: string) => a !== null && a.toLowerCase() === b.toLowerCase()

type Fetcher = (path: string, init: RequestInit) => Promise<Response>

async function post(fetcher: Fetcher, path: string, body: unknown): Promise<{status: number, data: Record<string, unknown>}> {
  let response: Response
  try {
    response = await fetcher(path, {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify(body),
      credentials: 'same-origin', cache: 'no-store', redirect: 'error'})
  } catch { throw new FlowStop('network_error') }
  let data: unknown
  try { data = await response.json() } catch { throw new FlowStop('bad_reply') }
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new FlowStop('bad_reply')
  return {status: response.status, data: data as Record<string, unknown>}
}

const workerState = (data: Record<string, unknown>): HolderState =>
  WORKER_OUTCOMES.includes(data.outcome as HolderState) ? data.outcome as HolderState : 'bad_reply'

// The whole check for one account: challenge, sign, verify. Returns the final state; a pass cookie is set by the
// Worker only on 'holder'. The account must not change between the request and the signature.
export async function holderCheck(input: {provider: Eip1193Provider, account: string, turnstile: string, fetcher: Fetcher}): Promise<HolderState> {
  const {provider, account, fetcher} = input
  try {
    if (!ADDRESS.test(account)) return 'no_account'
    const challenge = await post(fetcher, '/api/lab/challenge', {address: account, turnstile: input.turnstile})
    if (challenge.status !== 200) return workerState(challenge.data)
    const message = challenge.data.message
    if (challenge.data.outcome !== 'challenge' || typeof message !== 'string' || message.length > 2000) return 'bad_reply'
    // The message must name the account we asked about, on its second line, before anything is signed.
    if (!sameAccount(message.split('\n')[1] ?? null, account)) return 'bad_reply'
    if (!sameAccount(await currentAccount(provider), account)) return 'account_changed'
    const signature = await call(provider, {method: 'personal_sign', params: [utf8Hex(message), account]}, 'rejected_signature')
    if (typeof signature !== 'string' || !/^0x[0-9a-fA-F]{130}$/.test(signature)) return 'wallet_error'
    if (!sameAccount(await currentAccount(provider), account)) return 'account_changed'
    // From here on something was signed: an unexpected reply means the signature was not accepted.
    let verify: {status: number, data: Record<string, unknown>}
    try { verify = await post(fetcher, '/api/lab/verify', {message, signature}) } catch (error) {
      if (error instanceof FlowStop && error.state === 'bad_reply') return 'not_accepted'
      throw error
    }
    const state = workerState(verify.data)
    return state === 'bad_reply' ? 'not_accepted' : state
  } catch (error) {
    if (error instanceof FlowStop) return error.state
    return 'wallet_error'
  }
}

// Whether the holder check can run at all, asked before any wallet is touched. Sends no address and no body.
export async function labStatus(fetcher: Fetcher): Promise<'available' | 'unlock_off' | 'unavailable' | 'network_error'> {
  let response: Response
  try { response = await fetcher('/api/lab/status', {method: 'GET', credentials: 'omit', cache: 'no-store', redirect: 'error'}) } catch { return 'network_error' }
  let data: unknown
  try { data = await response.json() } catch { return 'unavailable' }
  const outcome = data && typeof data === 'object' ? (data as {outcome?: unknown}).outcome : undefined
  if (response.status === 200 && (outcome === 'available' || outcome === 'unlock_off')) return outcome
  return 'unavailable'
}

export type Phase = 'checking' | 'human' | 'looking' | 'pick' | 'connecting' | 'signing'
export type FlowDeps = {
  fetcher: Fetcher
  human: () => Promise<string | null>               // the Turnstile token, or null when no human check can run here
  discover: () => Promise<DiscoveredWallet[]>
  choose: (wallets: DiscoveredWallet[]) => Promise<DiscoveredWallet>   // asked only when several wallets answer
  onPhase?: (phase: Phase) => void
  onAccount?: (wallet: DiscoveredWallet, account: string) => void
}

// The whole check, in the order that keeps a wallet untouched until it is needed: the lab's status, the human
// check, wallet discovery, the account request, then challenge, signature and verify. With holder features off,
// or no human check possible, no wallet is ever asked anything.
export async function checkFlow(deps: FlowDeps): Promise<HolderState> {
  const phase = (p: Phase) => deps.onPhase?.(p)
  phase('checking')
  const status = await labStatus(deps.fetcher)
  if (status !== 'available') return status
  phase('human')
  const token = await deps.human().catch(() => null)
  if (token === null) return 'not_ready'
  phase('looking')
  const wallets = await deps.discover()
  if (wallets.length === 0) return 'no_wallet'
  let wallet = wallets[0]
  if (wallets.length > 1) { phase('pick'); wallet = await deps.choose(wallets) }
  phase('connecting')
  let account: string
  try { account = await requestAccount(wallet.provider) } catch (error) { return error instanceof FlowStop ? error.state : 'wallet_error' }
  deps.onAccount?.(wallet, account)
  phase('signing')
  return holderCheck({provider: wallet.provider, account, turnstile: token, fetcher: deps.fetcher})
}

export async function signOut(fetcher: Fetcher): Promise<boolean> {
  try { return (await post(fetcher, '/api/lab/signout', {})).data.outcome === 'signed_out' } catch { return false }
}

// Watches for the wallet switching accounts or disconnecting. Returns a function that stops watching.
export function watchAccount(provider: Eip1193Provider, account: string, onChange: () => void): () => void {
  if (typeof provider.on !== 'function') return () => {}
  const listener = (...args: unknown[]) => {
    const list = args[0]
    if (!Array.isArray(list) || !sameAccount(typeof list[0] === 'string' ? list[0] : null, account)) onChange()
  }
  provider.on('accountsChanged', listener)
  return () => { provider.removeListener?.('accountsChanged', listener) }
}
