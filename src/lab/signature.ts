// Signer recovery for the holder lab: the only file that imports the curve library (@noble/curves, an exact,
// reviewed version). Given the exact message and Ethereum's 65-byte r ‖ s ‖ v signature from personal_sign, it
// returns the signing address, or null. It never signs and never holds a private key.
import { secp256k1 } from '@noble/curves/secp256k1.js'
import { personalMessageDigest } from '../siwe.ts'
import { keccak256 } from '../chain/keccak.ts'
import { signatureParts, type SignatureVerifier } from './verifier.ts'

const hex = (bytes: Uint8Array): string => Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('')

export function recoverPersonalSignerSync(message: string, signature: string): string | null {
  // Shape first: low s only, v of 27, 28, 0 or 1, r and s in range. A malleable twin is refused here.
  const parts = signatureParts(signature)
  if (!parts) return null
  try {
    const sig = new secp256k1.Signature(parts.r, parts.s, parts.recovery)
    // The digest is already the EIP-191 keccak hash: the signature's own recoverPublicKey takes it as is.
    const point = sig.recoverPublicKey(personalMessageDigest(message))
    point.assertValidity()
    const uncompressed = point.toBytes(false)   // 0x04 ‖ x ‖ y
    return '0x' + hex(keccak256(uncompressed.subarray(1)).subarray(12))
  } catch {
    return null
  }
}

export const nobleVerifier: SignatureVerifier = {
  async recoverPersonalSigner(message: string, signature: string): Promise<string | null> {
    return recoverPersonalSignerSync(message, signature)
  }
}
