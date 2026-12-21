// Settings of the public holder lab (tenorlock-holder-lab). Every value is checked; anything missing or invalid
// fails closed. This is the only file in src/ that may name chain 4663 or a provider host (test/chain.test.mjs C14).
//
// The lab reads the standard ERC-20 functions decimals() and balanceOf() of one configured token on one configured
// chain, through one configured RPC endpoint. It knows nothing of any launchpad, pool, fee or price.
import type { SiweConfig } from '../siwe.ts'
import { checkConfig, MAX_LIFETIME_MS } from '../siwe.ts'
import { checkAddress, toChecksumAddress } from '../chain/address.ts'
import { fromBase64url } from '../app/util.ts'

export const MAINNET_CHAIN_ID = 4663
export const TESTNET_CHAIN_ID = 46630
const CHAIN_HEX: Record<number, string> = {[MAINNET_CHAIN_ID]: '0x1237', [TESTNET_CHAIN_ID]: '0xb626'}

// RPC endpoints the lab may call, per chain. The provider key travels in the URL path, so the URL is a secret
// (LAB_RPC_URL) and is never logged. http://127.0.0.1:<port>/ is a local fixture for tests and local runs only.
const PROVIDER_HOSTS: Record<number, readonly string[]> = {
  [MAINNET_CHAIN_ID]: ['robinhood-mainnet.g.alchemy.com'],
  [TESTNET_CHAIN_ID]: ['robinhood-testnet.g.alchemy.com', 'rpc.testnet.chain.robinhood.com']
}
export const ALLOWED_HOSTS: readonly string[] = [...PROVIDER_HOSTS[MAINNET_CHAIN_ID], ...PROVIDER_HOSTS[TESTNET_CHAIN_ID], 'challenges.cloudflare.com']

export const TURNSTILE_ACTION = 'lab_challenge'
export const STATEMENT = 'Check a token holding for the TENORLOCK holder scenario lab. This is not a transaction, grants no permission to spend or move anything, and needs no network fee.'
export const MAX_PASS_TTL_S = 86_400
export const MAX_FANOUT_PER_DAY = 5         // the owner's maximum, also the schema ceiling (migrations-lab/0001_lab.sql)
export const MAX_RPC_DAILY_CAP = 200_000    // the schema ceiling
const MAX_UINT256 = (1n << 256n) - 1n

export type PassKey = { kid: string, secret: Uint8Array }
export type LabConfig = {
  origin: string, host: string,
  chainId: number, chainHex: string,
  token: string,                // lower case, for eth_call
  decimals: number, threshold: bigint,
  passTtlS: number, fanoutPerDay: number, rpcDailyCap: number,
  rpcUrl: string, rpcSourceId: string,
  passKeys: PassKey[], addressKey: Uint8Array, turnstileSecret: string,
  turnstileStub: boolean,       // local runs only: see turnstileMode
  siwe: SiweConfig
}
export type LabSettings = Partial<Record<'LAB_ORIGIN' | 'LAB_CHAIN_ID' | 'TOKEN_ADDRESS' | 'TOKEN_DECIMALS' | 'HOLDER_THRESHOLD' |
  'PASS_TTL_S' | 'FANOUT_PER_DAY' | 'RPC_DAILY_CAP' | 'LAB_RPC_URL' | 'LAB_PASS_KEYS' | 'LAB_ADDRESS_KEY' | 'TURNSTILE_SECRET' |
  'HOLDER_UNLOCK' | 'TURNSTILE_MODE', string>>

export class LabConfigError extends Error {
  field: string
  constructor(field: string) { super(`lab_config: ${field}`); this.field = field }
}

// The holder-unlock switch. Only the exact value "on" turns it on; anything else, including a missing value, is off.
export const holderUnlockOn = (s: LabSettings): boolean => s.HOLDER_UNLOCK === 'on'

function integer(value: string | undefined, field: string, min: number, max: number): number {
  if (typeof value !== 'string' || !/^(0|[1-9][0-9]{0,8})$/.test(value)) throw new LabConfigError(field)
  const n = Number(value)
  if (n < min || n > max) throw new LabConfigError(field)
  return n
}

function origin(value: string | undefined): {origin: string, host: string} {
  if (typeof value !== 'string' || !/^https:\/\/[a-z0-9.-]+(?::[0-9]{1,5})?$/.test(value)) throw new LabConfigError('LAB_ORIGIN')
  const url = new URL(value)
  if (url.origin !== value) throw new LabConfigError('LAB_ORIGIN')
  return {origin: value, host: url.host}
}

// The Turnstile check. Absent or empty: the real siteverify. "local_stub": a fixed local token stands in for the
// widget, for local and emulated runs where loading the real widget would need the network. The stub is refused
// unless the lab's origin is this machine (localhost or 127.0.0.1) and the chain is the testnet, so no deployed
// or mainnet configuration can turn it on. Any other value is refused.
const LOCAL_HOSTNAMES = ['localhost', '127.0.0.1']
export function turnstileMode(value: string | undefined, originValue: string, chainId: number): boolean {
  if (value === undefined || value === '') return false
  if (value !== 'local_stub') throw new LabConfigError('TURNSTILE_MODE')
  if (!LOCAL_HOSTNAMES.includes(new URL(originValue).hostname) || chainId !== TESTNET_CHAIN_ID) throw new LabConfigError('TURNSTILE_MODE')
  return true
}

export function rpcEndpointFor(chainId: number, value: string | undefined): {url: string, sourceId: string} {
  if (typeof value !== 'string' || value.length > 300) throw new LabConfigError('LAB_RPC_URL')
  // A local fixture node is accepted only for the testnet chain, never for mainnet.
  if (/^http:\/\/127\.0\.0\.1:[0-9]{1,5}\/$/.test(value)) {
    if (chainId !== TESTNET_CHAIN_ID) throw new LabConfigError('LAB_RPC_URL')
    return {url: value, sourceId: 'local_fixture'}
  }
  let url: URL
  try { url = new URL(value) } catch { throw new LabConfigError('LAB_RPC_URL') }
  if (url.protocol !== 'https:' || url.username || url.password || url.port || url.search || url.hash) throw new LabConfigError('LAB_RPC_URL')
  if (!PROVIDER_HOSTS[chainId].includes(url.hostname)) throw new LabConfigError('LAB_RPC_URL')
  if (url.hostname.endsWith('.g.alchemy.com') ? !/^\/v2\/[A-Za-z0-9_-]{8,128}$/.test(url.pathname) : url.pathname !== '/')
    throw new LabConfigError('LAB_RPC_URL')
  return {url: value, sourceId: url.hostname.endsWith('.g.alchemy.com') ? 'alchemy' : 'public_rpc'}
}

// "kid:base64url[,kid:base64url]": the first key signs new passes, every listed key verifies. At least 32 bytes each.
export function passKeys(value: string | undefined): PassKey[] {
  if (typeof value !== 'string' || !value) throw new LabConfigError('LAB_PASS_KEYS')
  const keys = value.split(',').map(part => {
    const m = /^([a-z0-9]{1,16}):([A-Za-z0-9_-]{43,128})$/.exec(part)
    if (!m) throw new LabConfigError('LAB_PASS_KEYS')
    const secret = fromBase64url(m[2])
    if (secret.length < 32) throw new LabConfigError('LAB_PASS_KEYS')
    return {kid: m[1], secret}
  })
  if (new Set(keys.map(k => k.kid)).size !== keys.length) throw new LabConfigError('LAB_PASS_KEYS')
  return keys
}

function secretBytes(value: string | undefined, field: string): Uint8Array {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]{43,128}$/.test(value)) throw new LabConfigError(field)
  const bytes = fromBase64url(value)
  if (bytes.length < 32) throw new LabConfigError(field)
  return bytes
}

export function labConfig(s: LabSettings): LabConfig {
  const {origin: o, host} = origin(s.LAB_ORIGIN)
  const chainId = s.LAB_CHAIN_ID === '4663' ? MAINNET_CHAIN_ID : s.LAB_CHAIN_ID === '46630' ? TESTNET_CHAIN_ID : null
  if (chainId === null) throw new LabConfigError('LAB_CHAIN_ID')
  let token: string
  try {
    // Must be written exactly in its EIP-55 form (for an address whose checksum has no capital letter, that is
    // the lower-case form).
    const {address} = checkAddress(s.TOKEN_ADDRESS, 'TOKEN_ADDRESS')
    if (toChecksumAddress(address) !== address) throw new LabConfigError('TOKEN_ADDRESS')
    token = address.toLowerCase()
  } catch { throw new LabConfigError('TOKEN_ADDRESS') }
  if (/^0x0{40}$/.test(token)) throw new LabConfigError('TOKEN_ADDRESS')
  const decimals = integer(s.TOKEN_DECIMALS, 'TOKEN_DECIMALS', 0, 36)
  if (typeof s.HOLDER_THRESHOLD !== 'string' || !/^[1-9][0-9]{0,77}$/.test(s.HOLDER_THRESHOLD)) throw new LabConfigError('HOLDER_THRESHOLD')
  const threshold = BigInt(s.HOLDER_THRESHOLD)
  if (threshold > MAX_UINT256) throw new LabConfigError('HOLDER_THRESHOLD')
  const {url: rpcUrl, sourceId: rpcSourceId} = rpcEndpointFor(chainId, s.LAB_RPC_URL)
  if (typeof s.TURNSTILE_SECRET !== 'string' || !/^[\x21-\x7e]{8,256}$/.test(s.TURNSTILE_SECRET)) throw new LabConfigError('TURNSTILE_SECRET')
  let siwe: SiweConfig
  try {
    siwe = checkConfig({domain: host, uri: o + '/', chainId, statement: STATEMENT, maxLifetimeMs: MAX_LIFETIME_MS})
  } catch { throw new LabConfigError('LAB_ORIGIN') }
  return {
    origin: o, host, chainId, chainHex: CHAIN_HEX[chainId], token, decimals, threshold,
    passTtlS: integer(s.PASS_TTL_S, 'PASS_TTL_S', 60, MAX_PASS_TTL_S),
    fanoutPerDay: integer(s.FANOUT_PER_DAY, 'FANOUT_PER_DAY', 1, MAX_FANOUT_PER_DAY),
    rpcDailyCap: integer(s.RPC_DAILY_CAP, 'RPC_DAILY_CAP', 1, MAX_RPC_DAILY_CAP),
    rpcUrl, rpcSourceId,
    passKeys: passKeys(s.LAB_PASS_KEYS), addressKey: secretBytes(s.LAB_ADDRESS_KEY, 'LAB_ADDRESS_KEY'), turnstileSecret: s.TURNSTILE_SECRET,
    turnstileStub: turnstileMode(s.TURNSTILE_MODE, o, chainId),
    siwe
  }
}
