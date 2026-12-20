// ERC-4361 (Sign-In with Ethereum) messages for proving control of an address. Pure: no I/O, no clock.
//
// TENORLOCK writes the whole message itself and accepts back only that exact form:
// - the domain, URI, chain ID and statement are fixed by configuration and must match exactly;
// - Expiration Time is always present (ERC-4361 makes it optional; this is TENORLOCK policy) and at most
//   ten minutes after Issued At; Not Before, Request ID and Resources are never used and are refused;
// - the address must be in its EIP-55 checksummed form, as ERC-4361 requires;
// - times are YYYY-MM-DDTHH:MM:SSZ only; any extra, missing or reordered line, CR, or trailing text is refused.
// This proves nothing by itself. A signature check (a later module, pending dependency approval) and a
// single-use nonce check (storage, later) are both required, and membership never grants access.
import { keccak256 } from './chain/keccak.ts'
import { toChecksumAddress } from './chain/address.ts'

export class SiweError extends Error {
  code: string
  constructor(code: string) { super(code); this.code = code }
}

export type SiweConfig = { domain: string, uri: string, chainId: number, statement: string, maxLifetimeMs: number }
export type SiweFields = { address: string, nonce: string, issuedAt: string, expirationTime: string }

export const MAX_LIFETIME_MS = 10 * 60_000
const DOMAIN = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*(?::[0-9]{1,5})?$/
const NONCE = /^[A-Za-z0-9]{16,64}$/
const UTC = /^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}Z$/
const ADDRESS = /^0x[0-9a-fA-F]{40}$/

function instant(value: string, code: string): number {
  if (!UTC.test(value)) throw new SiweError(code)
  const ms = Date.parse(value)
  if (!Number.isFinite(ms) || new Date(ms).toISOString() !== value.slice(0, 19) + '.000Z') throw new SiweError(code)
  return ms
}
const iso = (ms: number) => new Date(ms).toISOString().slice(0, 19) + 'Z'

export function checkConfig(c: SiweConfig): SiweConfig {
  if (typeof c.domain !== 'string' || !DOMAIN.test(c.domain)) throw new SiweError('invalid_config')
  if (typeof c.uri !== 'string' || !c.uri.startsWith('https://' + c.domain + '/') || /[\s\n\r]/.test(c.uri)) throw new SiweError('invalid_config')
  if (!Number.isSafeInteger(c.chainId) || c.chainId < 1) throw new SiweError('invalid_config')
  if (typeof c.statement !== 'string' || !c.statement || c.statement.length > 200 || /[\n\r]/.test(c.statement)) throw new SiweError('invalid_config')
  if (!Number.isSafeInteger(c.maxLifetimeMs) || c.maxLifetimeMs < 1 || c.maxLifetimeMs > MAX_LIFETIME_MS) throw new SiweError('invalid_config')
  return c
}

function checksummed(address: unknown): string {
  if (typeof address !== 'string' || !ADDRESS.test(address)) throw new SiweError('invalid_address')
  if (toChecksumAddress(address) !== address) throw new SiweError('address_not_checksummed')
  return address
}

// Builds the message to show in the wallet. The caller supplies the nonce (random, single use) and the time.
export function buildMessage(config: SiweConfig, input: {address: string, nonce: string, issuedAtMs: number}): string {
  checkConfig(config)
  const address = checksummed(input.address)
  if (typeof input.nonce !== 'string' || !NONCE.test(input.nonce)) throw new SiweError('invalid_nonce')
  if (!Number.isSafeInteger(input.issuedAtMs) || input.issuedAtMs % 1000 !== 0) throw new SiweError('invalid_time')
  return [
    `${config.domain} wants you to sign in with your Ethereum account:`,
    address, '', config.statement, '',
    `URI: ${config.uri}`, 'Version: 1', `Chain ID: ${config.chainId}`, `Nonce: ${input.nonce}`,
    `Issued At: ${iso(input.issuedAtMs)}`, `Expiration Time: ${iso(input.issuedAtMs + config.maxLifetimeMs)}`
  ].join('\n')
}

// Parses a message and checks it against the configuration and the clock. Returns the four variable fields.
// clockSkewMs allows an Issued At slightly ahead of this server's clock.
export function parseMessage(config: SiweConfig, message: unknown, nowMs: number, clockSkewMs = 5_000): SiweFields {
  checkConfig(config)
  if (typeof message !== 'string' || message.length > 2048) throw new SiweError('malformed')
  if (/\r/.test(message)) throw new SiweError('malformed')
  const lines = message.split('\n')
  if (lines.length !== 11) throw new SiweError('malformed')
  const field = (i: number, label: string) => {
    if (!lines[i].startsWith(label)) throw new SiweError('malformed')
    return lines[i].slice(label.length)
  }
  const header = ' wants you to sign in with your Ethereum account:'
  if (!lines[0].endsWith(header)) throw new SiweError('malformed')
  if (lines[0].slice(0, -header.length) !== config.domain) throw new SiweError('domain_mismatch')
  const address = checksummed(lines[1])
  if (lines[2] !== '' || lines[4] !== '') throw new SiweError('malformed')
  if (lines[3] !== config.statement) throw new SiweError('statement_mismatch')
  if (field(5, 'URI: ') !== config.uri) throw new SiweError('uri_mismatch')
  if (field(6, 'Version: ') !== '1') throw new SiweError('unsupported_version')
  const chain = field(7, 'Chain ID: ')
  if (!/^[1-9][0-9]{0,15}$/.test(chain) || Number(chain) !== config.chainId) throw new SiweError('chain_mismatch')
  const nonce = field(8, 'Nonce: ')
  if (!NONCE.test(nonce)) throw new SiweError('invalid_nonce')
  const issuedAt = field(9, 'Issued At: '), expirationTime = field(10, 'Expiration Time: ')
  const issued = instant(issuedAt, 'invalid_time'), expires = instant(expirationTime, 'invalid_time')
  if (expires <= issued || expires - issued > config.maxLifetimeMs) throw new SiweError('invalid_lifetime')
  if (!Number.isSafeInteger(nowMs)) throw new SiweError('invalid_time')
  if (issued > nowMs + clockSkewMs) throw new SiweError('not_yet_valid')
  if (nowMs >= expires) throw new SiweError('expired')
  return {address, nonce, issuedAt, expirationTime}
}

// The EIP-191 personal_sign digest a wallet signs for this message: keccak256("\x19Ethereum Signed Message:\n" + length + message).
export function personalMessageDigest(message: string): Uint8Array {
  const body = new TextEncoder().encode(message)
  const prefix = new TextEncoder().encode(`\x19Ethereum Signed Message:\n${body.length}`)
  const all = new Uint8Array(prefix.length + body.length)
  all.set(prefix); all.set(body, prefix.length)
  return keccak256(all)
}
