// The signature check the holder lab depends on, as an interface, plus the shape checks that need no curve
// arithmetic. The implementation that recovers the signer is src/lab/signature.ts, the only file that uses the
// curve library; tests may inject a fake instead. Nothing in this file imports a curve library.
//
// A signature is Ethereum's 65 bytes r ‖ s ‖ v from personal_sign, over the EIP-191 digest of the exact message.

// The group order n of the curve Ethereum uses, and half of it: a valid s is in [1, n/2] (low s only, no malleable twin).
export const SECP256K1_N = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n
export const SECP256K1_HALF_N = SECP256K1_N >> 1n

export type SignatureParts = { r: bigint, s: bigint, recovery: 0 | 1 }

// Returns the parts of a well-formed, low-s signature, or null. v may be 27 or 28 (personal_sign) or 0 or 1.
export function signatureParts(signature: unknown): SignatureParts | null {
  if (typeof signature !== 'string' || !/^0x[0-9a-fA-F]{130}$/.test(signature)) return null
  const hex = signature.slice(2)
  const r = BigInt('0x' + hex.slice(0, 64)), s = BigInt('0x' + hex.slice(64, 128)), v = Number.parseInt(hex.slice(128), 16)
  if (r < 1n || r >= SECP256K1_N) return null
  if (s < 1n || s > SECP256K1_HALF_N) return null
  const recovery = v === 27 || v === 0 ? 0 : v === 28 || v === 1 ? 1 : null
  if (recovery === null) return null
  return {r, s, recovery}
}

export interface SignatureVerifier {
  // The address (lower case, 0x and 40 hex digits) whose key produced this signature over the EIP-191 digest of
  // message, or null if the signature is malformed or recovers to no valid point. It proves only who signed: the
  // caller still compares the address with the one named in the message.
  recoverPersonalSigner(message: string, signature: string): Promise<string | null>
}
