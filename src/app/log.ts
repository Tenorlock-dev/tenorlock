// Request logs (MVP-PLAN §18): request ID, route template, status, error code, workspace and agent references
// and duration only. Nothing else can be passed through: no address, amount, label, email, token or body.
// P6 adds the chain read's outcome code and its request count: no address, block or balance.
// D33: workspace and agent IDs never reach the log. Each becomes a keyed pseudonym, HMAC-SHA-256 under the
// dedicated secret LOG_PSEUDONYM_KEY, so lines about one workspace can still be correlated, but an ID cannot be
// recovered or confirmed without the key. Internal IDs stay in the ledger's audit records, which only the
// workspace's operator and the owner can read. `detail` names the case of a suspension (a checkpoint code).
export const LOG_FIELDS = ['request_id', 'route', 'status', 'error', 'detail', 'workspace_ref', 'agent_ref', 'duration_ms', 'rpc', 'rpc_requests'] as const
type Fields = Partial<Record<typeof LOG_FIELDS[number], string | number | null>>
// The raw IDs are held on the entry while the request runs, and are never written out as they are.
export type LogEntry = Fields & { workspace_id?: string | null, agent_id?: string | null }

export function logLine(entry: Fields): string {
  return JSON.stringify(Object.fromEntries(LOG_FIELDS.filter(k => entry[k] !== undefined).map(k => [k, entry[k]])))
}

// The key: base64url of 32 to 128 random bytes. Missing or malformed means no pseudonym at all (null), never the ID.
let lastKey: {raw: string, key: Promise<CryptoKey | null>} | null = null
export function logKey(raw: unknown): Promise<CryptoKey | null> {
  if (typeof raw !== 'string' || !/^[A-Za-z0-9_-]{43,171}$/.test(raw)) return Promise.resolve(null)
  if (lastKey?.raw === raw) return lastKey.key
  const bytes = Uint8Array.from(atob(raw.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - raw.length % 4) % 4)), c => c.charCodeAt(0))
  const key = bytes.length >= 32 && bytes.length <= 128
    ? crypto.subtle.importKey('raw', bytes, {name: 'HMAC', hash: 'SHA-256'}, false, ['sign']).catch(() => null)
    : Promise.resolve(null)
  lastKey = {raw, key}
  return key
}
export async function pseudonym(key: CryptoKey, kind: 'workspace' | 'agent', id: string): Promise<string> {
  const mac = new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(`tenorlock-log-v1\n${kind}\n${id}`)))
  return 'p_' + [...mac.subarray(0, 16)].map(b => b.toString(16).padStart(2, '0')).join('')
}

export async function pseudonymLine(entry: LogEntry, rawKey: unknown): Promise<string> {
  const {workspace_id, agent_id, ...fields} = entry
  const out: Fields = {...fields}
  if (workspace_id !== undefined || agent_id !== undefined) {
    let key: CryptoKey | null = null
    try { key = await logKey(rawKey) } catch { key = null }
    const ref = async (kind: 'workspace' | 'agent', id: string | null | undefined) => {
      if (id === undefined) return undefined
      if (id === null || !key) return null
      try { return await pseudonym(key, kind, id) } catch { return null }
    }
    out.workspace_ref = await ref('workspace', workspace_id)
    out.agent_ref = await ref('agent', agent_id)
  }
  return logLine(out)
}
