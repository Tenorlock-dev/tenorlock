// The holder pass: a short-lived, server-made token that lets one browser load the gated lab features.
// v1.<base64url payload>.<base64url HMAC-SHA-256 of "v1.<payload>">
// Payload {kid, tier, exp, blk, chain, aud, sub}. It never holds an address: sub is an HMAC of chain and address
// under LAB_ADDRESS_KEY. A pass is bound to this lab's origin (aud) and chain, so a testnet pass is refused on
// mainnet even if keys were ever shared. MAC checks use crypto.subtle.verify, which compares in constant time.
// This pass is separate from dashboard accounts and from any permanent access: it only unlocks presentation features.
import { base64url, fromBase64url } from '../app/util.ts'
import type { LabConfig, PassKey } from './config.ts'

export const COOKIE = '__Host-lab_pass'
export type PassPayload = { kid: string, tier: 'holder', exp: number, blk: string, chain: number, aud: string, sub: string }

const encode = (text: string) => new TextEncoder().encode(text)
const hex = (bytes: Uint8Array) => Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('')
const hmacKey = (secret: Uint8Array, usages: ('sign' | 'verify')[]) =>
  crypto.subtle.importKey('raw', secret, {name: 'HMAC', hash: 'SHA-256'}, false, usages)

// The stable, keyed reference to an address on a chain: 64 hex digits. Used for the per-day pass count and as sub.
export async function addressKey(config: Pick<LabConfig, 'addressKey' | 'chainId'>, address: string): Promise<string> {
  const key = await hmacKey(config.addressKey, ['sign'])
  return hex(new Uint8Array(await crypto.subtle.sign('HMAC', key, encode(`${config.chainId}:${address.toLowerCase()}`))))
}

export async function mintPass(config: Pick<LabConfig, 'passKeys' | 'passTtlS' | 'chainId' | 'origin'>,
  input: {sub: string, blk: string, nowMs: number}): Promise<{token: string, payload: PassPayload}> {
  const {kid, secret} = config.passKeys[0]
  const payload: PassPayload = {kid, tier: 'holder', exp: Math.floor(input.nowMs / 1000) + config.passTtlS, blk: input.blk,
    chain: config.chainId, aud: config.origin, sub: input.sub}
  const head = `v1.${base64url(encode(JSON.stringify(payload)))}`
  const mac = new Uint8Array(await crypto.subtle.sign('HMAC', await hmacKey(secret, ['sign']), encode(head)))
  return {token: `${head}.${base64url(mac)}`, payload}
}

const PAYLOAD_KEYS = ['aud', 'blk', 'chain', 'exp', 'kid', 'sub', 'tier']

export async function verifyPass(config: Pick<LabConfig, 'passKeys' | 'passTtlS' | 'chainId' | 'origin'>, token: unknown,
  nowMs: number): Promise<PassPayload | null> {
  if (typeof token !== 'string' || token.length > 1024) return null
  const m = /^v1\.([A-Za-z0-9_-]{1,800})\.([A-Za-z0-9_-]{43})$/.exec(token)
  if (!m) return null
  let payload: PassPayload
  try {
    const parsed = JSON.parse(new TextDecoder('utf-8', {fatal: true}).decode(fromBase64url(m[1])))
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed) || Object.keys(parsed).sort().join() !== PAYLOAD_KEYS.join()) return null
    payload = parsed as PassPayload
  } catch { return null }
  const key: PassKey | undefined = config.passKeys.find(k => k.kid === payload.kid)
  if (!key) return null
  let mac: Uint8Array
  try { mac = fromBase64url(m[2]) } catch { return null }
  if (mac.length !== 32) return null
  if (!await crypto.subtle.verify('HMAC', await hmacKey(key.secret, ['verify']), mac, encode(`v1.${m[1]}`))) return null
  const now = Math.floor(nowMs / 1000)
  if (payload.tier !== 'holder' || payload.aud !== config.origin || payload.chain !== config.chainId) return null
  if (!Number.isSafeInteger(payload.exp) || payload.exp <= now || payload.exp > now + config.passTtlS) return null
  if (typeof payload.sub !== 'string' || !/^[0-9a-f]{64}$/.test(payload.sub)) return null
  if (typeof payload.blk !== 'string' || !/^(0|[1-9][0-9]{0,19})$/.test(payload.blk)) return null
  return payload
}

export const passCookie = (token: string, ttlS: number) =>
  `${COOKIE}=${token}; Max-Age=${Math.min(ttlS, 86_400)}; Path=/; Secure; HttpOnly; SameSite=Strict`
export const clearPassCookie = () => `${COOKIE}=; Max-Age=0; Path=/; Secure; HttpOnly; SameSite=Strict`

export function readPassCookie(header: string | null): string | null {
  if (!header || header.length > 8192) return null
  let found: string | null = null
  for (const part of header.split(';')) {
    const i = part.indexOf('=')
    if (i < 0 || part.slice(0, i).trim() !== COOKIE) continue
    if (found !== null) return null   // two pass cookies: refuse rather than guess
    found = part.slice(i + 1).trim()
  }
  return found
}
