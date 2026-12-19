// Replay receipts (MVP-PLAN §11, D8). v1.<kid>.<base64url payload>.<base64url HMAC-SHA-256>, signed
// under a Worker secret with a key ID so keys can rotate. A receipt travels only in bodies, never in URLs
// or logs. It names its inputs; it does not carry their values.
import { HttpError, base64url, fromBase64url } from './util.ts'

export const RULES_VERSION = 'p6.1'   // p6.1 adds `last` (the last_known observation, D20)
// A receipt names every obligation of its wallet and asset (about 60 characters each once encoded), so it
// grows with the register. 120,000 characters covers about 2,000 obligations and fits the 128 KiB replay body.
export const MAX_RECEIPT_CHARS = 120_000
export type ReceiptPayload = {
  ws: string, wallet: string, chain: number, asset: string, proposal: string | null, as_of: string,
  obs: string | null, obls: [string, number][], reserve_rev: number | null, rules: string,
  coverage: 'operator_declared', conflicts: number, excluded: [string, string][],
  // Also bound, because a replay cannot read them back from history: the observation's status at the time
  // (a later reorg marks it superseded), the asset's verification status, and the coverage dates.
  obs_status: string | null, asset_status: string, reviewed: string | null, last_import: string | null,
  last: string | null   // the observation shown as last_known, if any
}

const PAYLOAD_KEYS = ['ws', 'wallet', 'chain', 'asset', 'proposal', 'as_of', 'obs', 'obls', 'reserve_rev', 'rules', 'coverage', 'conflicts',
  'excluded', 'obs_status', 'asset_status', 'reviewed', 'last_import', 'last'].sort().join()

// RECEIPT_KEYS is "kid:base64url-secret[,kid:secret…]". The first key signs; every listed key verifies.
// A missing or malformed setting fails closed.
export function receiptKeys(setting: string | undefined): {kid: string, secret: Uint8Array}[] {
  if (!setting) throw new HttpError(503, 'auth_unavailable')
  const keys = setting.split(',').map(entry => {
    const m = /^([a-z0-9]{1,16}):([A-Za-z0-9_-]{43,})$/.exec(entry.trim())
    if (!m) throw new HttpError(503, 'auth_unavailable')
    const secret = fromBase64url(m[2])
    if (secret.length < 32) throw new HttpError(503, 'auth_unavailable')
    return {kid: m[1], secret}
  })
  if (new Set(keys.map(k => k.kid)).size !== keys.length) throw new HttpError(503, 'auth_unavailable')
  return keys
}

const hmacKey = (secret: Uint8Array, use: 'sign' | 'verify') =>
  crypto.subtle.importKey('raw', secret, {name: 'HMAC', hash: 'SHA-256'}, false, [use])
const encode = (text: string) => new TextEncoder().encode(text)

export async function signReceipt(setting: string | undefined, payload: ReceiptPayload): Promise<string> {
  const {kid, secret} = receiptKeys(setting)[0]
  const head = `v1.${kid}.${base64url(encode(JSON.stringify(payload)))}`
  const mac = new Uint8Array(await crypto.subtle.sign('HMAC', await hmacKey(secret, 'sign'), encode(head)))
  return `${head}.${base64url(mac)}`
}

// Any defect (format, unknown key, bad signature, payload shape) is 400 invalid_receipt.
export async function verifyReceipt(setting: string | undefined, receipt: unknown): Promise<ReceiptPayload> {
  const keys = receiptKeys(setting)
  const bad = () => new HttpError(400, 'invalid_receipt')
  if (typeof receipt !== 'string' || receipt.length > MAX_RECEIPT_CHARS) throw bad()
  const m = /^v1\.([a-z0-9]{1,16})\.([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]{43})$/.exec(receipt)
  if (!m) throw bad()
  const key = keys.find(k => k.kid === m[1])
  if (!key) throw bad()
  const ok = await crypto.subtle.verify('HMAC', await hmacKey(key.secret, 'verify'), fromBase64url(m[3]), encode(`v1.${m[1]}.${m[2]}`))
  if (!ok) throw bad()
  let p: ReceiptPayload
  try { p = JSON.parse(new TextDecoder('utf-8', {fatal: true}).decode(fromBase64url(m[2]))) } catch { throw bad() }
  const str = (v: unknown) => typeof v === 'string'
  const int = (v: unknown) => Number.isSafeInteger(v) && (v as number) >= 0
  // Exactly the bound fields: a payload with an unknown or missing key is not a receipt this server issued.
  if (!p || typeof p !== 'object' || Array.isArray(p) || Object.keys(p).sort().join() !== PAYLOAD_KEYS) throw bad()
  if (!str(p.ws) || !str(p.wallet) || p.chain !== 46630 || !str(p.asset) || !(p.proposal === null || str(p.proposal)) ||
    !str(p.as_of) || !(p.obs === null || str(p.obs)) || !Array.isArray(p.obls) || !p.obls.every(o => Array.isArray(o) && str(o[0]) && int(o[1])) ||
    !(p.reserve_rev === null || int(p.reserve_rev)) || !str(p.rules) || p.coverage !== 'operator_declared' || !int(p.conflicts) ||
    !Array.isArray(p.excluded) || !p.excluded.every(e => Array.isArray(e) && str(e[0]) && str(e[1])) ||
    !(p.obs_status === null || str(p.obs_status)) || (p.obs === null) !== (p.obs_status === null) || !str(p.asset_status) ||
    !(p.reviewed === null || str(p.reviewed)) || !(p.last_import === null || str(p.last_import)) || !(p.last === null || str(p.last))) throw bad()
  return p
}
