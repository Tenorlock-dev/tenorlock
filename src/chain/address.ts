// EVM address checks (D15, MVP-PLAN §16 P6). The address is kept exactly as written and compared in lower case.
//
// The rule written in P6 for letter case:
// - Mixed case is an EIP-55 checksum and must match it exactly. A mismatch is a typo or a tampered address.
// - All lower case (or digits only) and all upper case carry no checksum. They are accepted as written,
//   because EIP-55 defines them as unchecksummed, and wallets and explorers print the lower-case form.
// The form is reported, so a screen can show that an address was not checksummed.
import { DomainError } from '../core.ts'
import { keccak256 } from './keccak.ts'

const SYNTAX = /^0x[0-9a-fA-F]{40}$/
export type AddressForm = 'checksummed' | 'lowercase' | 'uppercase'

export function toChecksumAddress(address: string): string {
  if (!SYNTAX.test(address)) throw new DomainError('bad_address', 'address')
  const hex = address.slice(2).toLowerCase()
  const hash = keccak256(new TextEncoder().encode(hex))
  let out = '0x'
  for (let i = 0; i < 40; i++) {
    const nibble = (hash[i >> 1] >> (i % 2 === 0 ? 4 : 0)) & 0x0f
    out += nibble >= 8 ? hex[i].toUpperCase() : hex[i]
  }
  return out
}

// Throws DomainError 'bad_address' (syntax) or 'bad_checksum' (mixed case that is not the EIP-55 form).
export function checkAddress(address: unknown, field = 'address'): {address: string, form: AddressForm} {
  if (typeof address !== 'string' || !SYNTAX.test(address)) throw new DomainError('bad_address', field)
  const hex = address.slice(2)
  if (hex === hex.toLowerCase()) return {address, form: 'lowercase'}
  if (hex === hex.toUpperCase()) return {address, form: 'uppercase'}
  if (toChecksumAddress(address) !== address) throw new DomainError('bad_checksum', field)
  return {address, form: 'checksummed'}
}
