// Small shared helpers for the private app Worker. WebCrypto only; runs in Workers and in Node 24.

export class HttpError extends Error {
  status: number
  code: string
  field: string | null
  reason: string | null   // the specific case of a 409 conflict: stale_revision, ledger_changed, …
  extra: Record<string, string> | null   // more fields for the error body, such as the agent_id of duplicate_request
  constructor(status: number, code: string, field: string | null = null, reason: string | null = null, extra: Record<string, string> | null = null) {
    super(code)
    this.status = status
    this.code = code
    this.field = field
    this.reason = reason
    this.extra = extra
  }
}

const hex = (bytes: Uint8Array) => Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('')
export const randomHex = (bytes: number) => hex(crypto.getRandomValues(new Uint8Array(bytes)))
// IDs are random 128-bit values with a prefix, e.g. wsp_<32 hex>.
export const newId = (prefix: 'opr' | 'wsp' | 'wal' | 'obl' | 'agt' | 'imp' | 'obs' | 'aud' | 'asm' | 'res' | 'chk') => `${prefix}_${randomHex(16)}`

export async function sha256Hex(text: string): Promise<string> {
  return hex(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))))
}

export function base64url(bytes: Uint8Array): string {
  let s = ''
  for (const b of bytes) s += String.fromCharCode(b)
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}
export function fromBase64url(text: string): Uint8Array {
  if (!/^[A-Za-z0-9_-]*$/.test(text)) throw new Error('not base64url')
  const b = atob(text.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - text.length % 4) % 4))
  return Uint8Array.from(b, c => c.charCodeAt(0))
}

// Compares two equal-length strings without an early exit.
export function sameText(a: string, b: string): boolean {
  if (a.length !== b.length) return false
  let diff = 0
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i)
  return diff === 0
}

export const isoSeconds = (ms: number) => new Date(ms).toISOString().slice(0, 19) + 'Z'

// Operator-supplied text (labels, names). Returned as data only, never placed in tool descriptions.
export function cleanText(value: unknown, field: string, max: number): string {
  if (typeof value !== 'string' || value.length < 1 || value.length > max || value.trim() !== value || /[\u0000-\u001f\u007f]/.test(value))
    throw new HttpError(400, 'invalid_request', field)
  return value
}

export const conflict = (reason: string, field: string | null = null) => new HttpError(409, 'conflict', field, reason)
