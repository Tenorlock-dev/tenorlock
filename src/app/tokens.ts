// Agent bearer credentials: tlk_agt_<32 hex agent id>_<43 base64url chars = 256 bits>. Only the SHA-256 of
// the whole token is stored; the secret is shown once at creation.
import { base64url, randomHex, sha256Hex } from './util.ts'

const TOKEN = /^tlk_agt_([0-9a-f]{32})_([A-Za-z0-9_-]{43})$/
export const MAX_AGENT_DAYS = 90

export async function mintAgentToken() {
  const idHex = randomHex(16)
  const token = `tlk_agt_${idHex}_${base64url(crypto.getRandomValues(new Uint8Array(32)))}`
  return {agentId: `agt_${idHex}`, token, hash: await sha256Hex(token), prefix: `tlk_agt_${idHex.slice(0, 8)}`}
}

// Returns the agent ID a bearer claims, or null if the header is not exactly one well-formed token.
export function parseBearer(header: string | null): {agentId: string, token: string} | null {
  if (!header) return null
  const m = /^bearer (\S+)$/i.exec(header)   // the scheme name is case-insensitive (RFC 9110)
  const t = m ? TOKEN.exec(m[1]) : null
  return t ? {agentId: `agt_${t[1]}`, token: m![1]} : null
}
