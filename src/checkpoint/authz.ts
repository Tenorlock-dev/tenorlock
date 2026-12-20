// Owner-signed authorizations for the checkpoint's administrative operations (suspend, recreate, reopen,
// resolve). Pure and portable: WebCrypto Ed25519 only, the same in workerd and Node. The checkpoint holds the
// owner's public key as a plain variable; the private key never leaves the owner's machine
// (scripts/recovery-authorize.mjs signs there and prints only the token).
//
// An authorization is bound to: the environment and the checkpoint it is for, one action with its exact arguments,
// the checkpoint state it expects to find, a lifetime of at most 15 minutes, and a nonce the checkpoint accepts
// once. Its token is `<payload>.<signature>`, both base64url, the signature over DOMAIN + payload.
//
// The checks are split in two. `admit` (async) parses the token and verifies the signature. The checkpoint
// core then checks everything else synchronously, together with the action itself, so that inside the Durable
// Object the state comparison, the nonce and the change are one atomic step.
export const AUTH_VERSION = 1
export const DOMAIN = 'tenorlock-recovery-authorization-v1.'
export const MAX_LIFETIME_MS = 15 * 60_000
export const CLOCK_SKEW_MS = 60_000
export const ADMIN_ACTIONS = ['suspend', 'recreate', 'reopen', 'resolve'] as const
export type AdminAction = typeof ADMIN_ACTIONS[number]
export const SCOPES = ['staging', 'rehearsal'] as const
export type Scope = { env: string, checkpoint: string }

// The checkpoint state an authorization expects: missing, or its exact position (with the change in flight, if any).
export type Expect = { state: 'missing' } |
  { state: 'open' | 'recovering', epoch: number, seq: number, head: string, pending: string | null }
export type Claims = {
  v: number, env: string, checkpoint: string, action: AdminAction, args: Record<string, string | number>,
  expect: Expect, issued_at: number, not_after: number, nonce: string
}
export type Admitted = { claims: Claims, digest: string }
export type AuthRequest = { action: AdminAction, args: Record<string, string | number>, expect: Expect }
// What a recovery step calls to obtain a token for one operation: the owner's signer in tests and local runs,
// or, in the Workflow, the token the owner supplied for that operation.
export type Authorizer = (request: AuthRequest) => Promise<string>

// Every refusal carries a stable code, as the checkpoint's own refusals do.
export class AuthRefused extends Error {}
const refuse = (code: string): never => { throw new AuthRefused('checkpoint_auth_' + code) }

const HEX64 = /^[0-9a-f]{64}$/
const NONCE = /^[0-9a-f]{32}$/
const B64URL = /^[A-Za-z0-9_-]+$/

export const b64url = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
export function fromB64url(text: string): Uint8Array {
  if (!B64URL.test(text)) refuse('invalid')
  const bin = atob(text.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - text.length % 4) % 4))
  return Uint8Array.from(bin, c => c.charCodeAt(0))
}
const utf8 = (s: string) => new TextEncoder().encode(s)
export async function sha256Hex(text: string) {
  const d = new Uint8Array(await crypto.subtle.digest('SHA-256', utf8(text)))
  return [...d].map(b => b.toString(16).padStart(2, '0')).join('')
}

// Canonical JSON (sorted keys): how arguments and expected states are compared.
export function canonical(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value)
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']'
  return '{' + Object.keys(value as object).sort().map(k => JSON.stringify(k) + ':' + canonical((value as Record<string, unknown>)[k])).join(',') + '}'
}

// The state a token must name, from the checkpoint as it is now.
export function expectOf(k: { state: 'open' | 'recovering', epoch: number, seq: number, head: string, pending: { id: string } | null } | null): Expect {
  return k ? {state: k.state, epoch: k.epoch, seq: k.seq, head: k.head, pending: k.pending?.id ?? null} : {state: 'missing'}
}

function wellFormedExpect(e: unknown): e is Expect {
  const x = e as Record<string, unknown>
  if (!x || typeof x !== 'object') return false
  if (x.state === 'missing') return Object.keys(x).length === 1
  return (x.state === 'open' || x.state === 'recovering') && Number.isSafeInteger(x.epoch) && (x.epoch as number) >= 1 &&
    Number.isSafeInteger(x.seq) && (x.seq as number) >= 0 && typeof x.head === 'string' && HEX64.test(x.head) &&
    (x.pending === null || (typeof x.pending === 'string' && /^[0-9a-f-]{36}$/.test(x.pending))) && Object.keys(x).length === 5
}
export function wellFormedClaims(c: unknown): c is Claims {
  const x = c as Record<string, unknown>
  return !!x && typeof x === 'object' && !Array.isArray(x) && x.v === AUTH_VERSION &&
    typeof x.env === 'string' && (SCOPES as readonly string[]).includes(x.env) &&
    typeof x.checkpoint === 'string' && /^[a-z0-9-]{1,63}$/.test(x.checkpoint) &&
    typeof x.action === 'string' && (ADMIN_ACTIONS as readonly string[]).includes(x.action) &&
    !!x.args && typeof x.args === 'object' && !Array.isArray(x.args) &&
    Object.values(x.args as object).every(v => typeof v === 'string' || Number.isSafeInteger(v)) &&
    wellFormedExpect(x.expect) && Number.isSafeInteger(x.issued_at) && Number.isSafeInteger(x.not_after) &&
    typeof x.nonce === 'string' && NONCE.test(x.nonce) &&
    Object.keys(x).sort().join() === 'action,args,checkpoint,env,expect,issued_at,nonce,not_after,v'
}

// The public key: 32 raw bytes, base64url (as scripts/recovery-authorize.mjs prints it).
export async function importPublicKey(text: string | undefined): Promise<CryptoKey> {
  if (typeof text !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(text)) refuse('unconfigured')
  try { return await crypto.subtle.importKey('raw', fromB64url(text as string), {name: 'Ed25519'}, false, ['verify']) } catch { return refuse('unconfigured') }
}

// Parses and verifies a token's signature. Nothing about time, scope, state or nonce: the core checks those.
export async function admit(token: unknown, publicKey: string | undefined): Promise<Admitted> {
  const key = await importPublicKey(publicKey)
  if (typeof token !== 'string' || token.length > 4096) refuse('missing')
  const parts = (token as string).split('.')
  if (parts.length !== 2) refuse('invalid')
  const [payload, signature] = parts
  let claims: unknown
  try { claims = JSON.parse(new TextDecoder('utf-8', {fatal: true}).decode(fromB64url(payload))) } catch (e) { if (e instanceof AuthRefused) throw e; refuse('invalid') }
  const sig = fromB64url(signature)
  if (sig.length !== 64) refuse('signature')
  let ok = false
  try { ok = await crypto.subtle.verify({name: 'Ed25519'}, key, sig, utf8(DOMAIN + payload)) } catch { ok = false }
  if (!ok) refuse('signature')
  if (!wellFormedClaims(claims)) refuse('invalid')
  return {claims: claims as Claims, digest: await sha256Hex(token as string)}
}

// The synchronous checks, run by the checkpoint core right before the action, against its current state.
// `used` is the digest recorded with this nonce, if it was used before. Returns 'replay' when this exact token
// already did its work: the caller then returns the current state without acting again.
export function check(a: Admitted, scope: Scope | null, action: AdminAction, args: Record<string, string | number>,
    current: Expect, used: string | null, nowMs: number): 'act' | 'replay' {
  const c = a.claims
  if (!scope) refuse('unconfigured')
  if (c.env !== scope!.env || c.checkpoint !== scope!.checkpoint) refuse('scope')
  if (c.action !== action || canonical(c.args) !== canonical(args)) refuse('action')
  if (used !== null) return used === a.digest ? 'replay' : refuse('nonce')
  if (c.not_after - c.issued_at > MAX_LIFETIME_MS || c.not_after <= c.issued_at) refuse('lifetime')
  if (c.issued_at > nowMs + CLOCK_SKEW_MS) refuse('not_yet_valid')
  if (nowMs >= c.not_after) refuse('expired')
  if (canonical(c.expect) !== canonical(current)) refuse('state')
  return 'act'
}

// The scope a checkpoint Worker serves, from its variables. Anything incomplete means no administrative call at all.
export function scopeOf(env: { RECOVERY_SCOPE?: string, CHECKPOINT_ID?: string }): Scope | null {
  const e = env.RECOVERY_SCOPE, id = env.CHECKPOINT_ID
  if (typeof e !== 'string' || !(SCOPES as readonly string[]).includes(e) || typeof id !== 'string' || !/^[a-z0-9-]{1,63}$/.test(id)) return null
  return {env: e, checkpoint: id}
}

// Signing, for the owner's tool and the tests (never used by a Worker). `key` is an Ed25519 private CryptoKey.
export async function sign(key: CryptoKey, claims: Claims): Promise<string> {
  if (!wellFormedClaims(claims)) throw new Error('refusing to sign malformed claims')
  const payload = b64url(utf8(JSON.stringify(claims)))
  const sig = new Uint8Array(await crypto.subtle.sign({name: 'Ed25519'}, key, utf8(DOMAIN + payload)))
  return payload + '.' + b64url(sig)
}
export function newNonce() {
  return [...crypto.getRandomValues(new Uint8Array(16))].map(b => b.toString(16).padStart(2, '0')).join('')
}
export function claimsFor(scope: Scope, request: AuthRequest, nowMs: number, lifetimeMs = MAX_LIFETIME_MS): Claims {
  if (!(lifetimeMs > 0 && lifetimeMs <= MAX_LIFETIME_MS)) throw new Error('lifetime must be at most 15 minutes')
  return {v: AUTH_VERSION, env: scope.env, checkpoint: scope.checkpoint, action: request.action, args: request.args,
    expect: request.expect, issued_at: nowMs, not_after: nowMs + lifetimeMs, nonce: newNonce()}
}
