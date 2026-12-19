// Cloudflare Access JWT verification (MVP-PLAN §9). RS256 only, key chosen by kid from the configured
// JWKS URL (never one named by the token), and iss, aud, exp and nbf checked on every request.
import { HttpError, fromBase64url } from './util.ts'

export type AccessConfig = { issuer: string, audience: string, jwksUrl: string }
export type Identity =
  | { kind: 'operator', sub: string, email: string }
  | { kind: 'service', commonName: string }

type Jwk = { kid?: string, kty?: string, n?: string, e?: string, alg?: string }
const SKEW_SECONDS = 30
const JWKS_TTL_MS = 10 * 60_000
const REFRESH_MIN_MS = 60_000
const cache = new Map<string, { fetchedAt: number, keys: Map<string, CryptoKey> }>()
// After a failed or empty fetch, requests are refused for a few seconds without fetching again (no stampede).
const FAILURE_BACKOFF_MS = 5_000
const failures = new Map<string, number>()

export function clearJwksCache() { cache.clear(); failures.clear() }

async function loadKeys(url: string, fetcher: typeof fetch, now: number): Promise<Map<string, CryptoKey>> {
  const response = await fetcher(url, { headers: { accept: 'application/json' } })
  if (!response.ok) throw new HttpError(503, 'auth_unavailable')
  const body = await response.json() as { keys?: Jwk[] }
  const keys = new Map<string, CryptoKey>()
  for (const jwk of body.keys ?? []) {
    if (jwk.kty !== 'RSA' || typeof jwk.kid !== 'string' || (jwk.alg && jwk.alg !== 'RS256')) continue
    // One malformed key is skipped, so it cannot take every other key down with it.
    try {
      keys.set(jwk.kid, await crypto.subtle.importKey('jwk', {kty: 'RSA', n: jwk.n, e: jwk.e, alg: 'RS256', ext: true},
        {name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256'}, false, ['verify']))
    } catch { continue }
  }
  cache.set(url, {fetchedAt: now, keys})
  return keys
}

async function keyFor(kid: string, url: string, fetcher: typeof fetch, now: number): Promise<CryptoKey | undefined> {
  const cached = cache.get(url)
  if (cached && now - cached.fetchedAt < JWKS_TTL_MS && cached.keys.has(kid)) return cached.keys.get(kid)
  // An unknown kid triggers at most one refresh a minute, so a flood of bad tokens cannot hammer the JWKS URL.
  if (cached && cached.keys.size && now - cached.fetchedAt < REFRESH_MIN_MS) return cached.keys.get(kid)
  const failedAt = failures.get(url)
  if (failedAt !== undefined && now - failedAt < FAILURE_BACKOFF_MS) throw new HttpError(503, 'auth_unavailable')
  let keys
  try { keys = await loadKeys(url, fetcher, now) } catch { failures.set(url, now); throw new HttpError(503, 'auth_unavailable') }
  if (!keys.size) { failures.set(url, now); cache.delete(url); throw new HttpError(503, 'auth_unavailable') }
  failures.delete(url)
  return keys.get(kid)
}

const decode = (part: string): Record<string, unknown> => {
  const value = JSON.parse(new TextDecoder().decode(fromBase64url(part)))
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new Error('bad part')
  return value
}

export async function verifyAccessJwt(token: string | null, config: AccessConfig, fetcher: typeof fetch, nowMs: number): Promise<Identity> {
  const fail = () => new HttpError(401, 'unauthenticated')
  if (!token || token.length > 8192) throw fail()
  const parts = token.split('.')
  if (parts.length !== 3) throw fail()
  let header: Record<string, unknown>, payload: Record<string, unknown>, signature: Uint8Array
  try { header = decode(parts[0]); payload = decode(parts[1]); signature = fromBase64url(parts[2]) } catch { throw fail() }
  if (header.alg !== 'RS256' || typeof header.kid !== 'string') throw fail()
  const key = await keyFor(header.kid, config.jwksUrl, fetcher, nowMs)
  if (!key) throw fail()
  const signed = new TextEncoder().encode(parts[0] + '.' + parts[1])
  if (!await crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, signature, signed)) throw fail()
  const now = Math.floor(nowMs / 1000)
  const aud = Array.isArray(payload.aud) ? payload.aud : [payload.aud]
  if (payload.iss !== config.issuer || !aud.includes(config.audience)) throw fail()
  // Access application tokens carry type "app". A global session token ("org") is not accepted here.
  if (payload.type !== undefined && payload.type !== 'app') throw fail()
  if (typeof payload.exp !== 'number' || payload.exp + SKEW_SECONDS <= now) throw fail()
  if (payload.nbf !== undefined && (typeof payload.nbf !== 'number' || payload.nbf - SKEW_SECONDS > now)) throw fail()
  // A service token's assertion carries the client ID in common_name and an empty sub. A person's carries
  // sub and email. Anything else is refused.
  if (typeof payload.common_name === 'string' && payload.common_name && !payload.email && !payload.sub)
    return {kind: 'service', commonName: payload.common_name}
  if (typeof payload.sub === 'string' && payload.sub && typeof payload.email === 'string' && payload.email && !payload.common_name)
    return {kind: 'operator', sub: payload.sub, email: payload.email.toLowerCase()}
  throw fail()
}
