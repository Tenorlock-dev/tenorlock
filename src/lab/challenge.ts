// Single-use sign-in challenges for the holder lab. The message is a standard ERC-4361 text built by src/siwe.ts;
// the holder signs it in their own wallet (personal_sign, off chain, no transaction). Only the SHA-256 of the
// nonce is stored, with its expiry. Looking a nonce up never writes; consuming it is one conditional UPDATE, so
// two concurrent verifies of the same message cannot both succeed.
import { buildMessage } from '../siwe.ts'
import { randomHex, sha256Hex } from '../app/util.ts'
import { toChecksumAddress } from '../chain/address.ts'
import type { LabConfig } from './config.ts'
import { utcDay } from './limits.ts'

export type NonceState = 'open' | 'expired' | 'replayed'
export const ISSUE_KEEP_DAYS = 2
const DAY_MS = 86_400_000

// Retention cutoffs. A challenge row (a nonce hash and its expiry) is kept until a day after it expires. A per-day
// pass count carries a keyed address reference, so it is kept only for its UTC day and the two after it
// (ISSUE_KEEP_DAYS), then deleted. The daily RPC counter holds no address and follows the same days.
export const challengeCutoff = (nowMs: number) => nowMs - DAY_MS
export const issueCutoff = (nowMs: number) => utcDay(nowMs - ISSUE_KEEP_DAYS * DAY_MS)

export const PURGE_BATCH = 500
export const PURGE_ROUNDS = 20
export type PurgeCounts = { challenges: number, issues: number, spend: number }

// The scheduled purge (the Worker's cron handler). Bounded: each statement deletes at most PURGE_BATCH rows and
// each table gets at most PURGE_ROUNDS statements per run, so one run never holds the database for long; anything
// left is taken by the next run. Idempotent: it deletes only rows past their cutoff, so running it again, or after
// a failed run, deletes nothing that should be kept. It never touches a row a live pass or a verify still needs.
export async function purgeExpired(db: D1Database, nowMs: number): Promise<PurgeCounts> {
  const sweep = async (sql: string, cutoff: number | string) => {
    let total = 0
    for (let round = 0; round < PURGE_ROUNDS; round++) {
      const changes = (await db.prepare(sql).bind(cutoff, PURGE_BATCH).run()).meta.changes ?? 0
      total += changes
      if (changes < PURGE_BATCH) break
    }
    return total
  }
  return {
    challenges: await sweep('DELETE FROM lab_challenge WHERE rowid IN (SELECT rowid FROM lab_challenge WHERE expires_at < ? LIMIT ?)', challengeCutoff(nowMs)),
    issues: await sweep('DELETE FROM lab_issue WHERE rowid IN (SELECT rowid FROM lab_issue WHERE day < ? LIMIT ?)', issueCutoff(nowMs)),
    spend: await sweep('DELETE FROM lab_rpc_spend WHERE rowid IN (SELECT rowid FROM lab_rpc_spend WHERE day < ? LIMIT ?)', issueCutoff(nowMs))
  }
}

export async function issueChallenge(db: D1Database, config: Pick<LabConfig, 'siwe'>, address: string, nowMs: number): Promise<string> {
  const issuedAtMs = Math.floor(nowMs / 1000) * 1000
  const nonce = randomHex(16)
  const message = buildMessage(config.siwe, {address: toChecksumAddress(address), nonce, issuedAtMs})
  const expiresAt = issuedAtMs + config.siwe.maxLifetimeMs
  await db.batch([
    // The lazy purge, a backstop to the scheduled one (purgeExpired): the same two cutoffs, run with each challenge.
    db.prepare('DELETE FROM lab_challenge WHERE expires_at < ?').bind(challengeCutoff(nowMs)),
    db.prepare('DELETE FROM lab_issue WHERE day < ?').bind(issueCutoff(nowMs)),
    db.prepare('INSERT INTO lab_challenge (nonce_hash, expires_at, used_at) VALUES (?, ?, NULL)').bind(await sha256Hex(nonce), expiresAt)
  ])
  return message
}

export async function nonceState(db: D1Database, nonce: string, nowMs: number): Promise<NonceState> {
  const row = await db.prepare('SELECT expires_at, used_at FROM lab_challenge WHERE nonce_hash = ?').bind(await sha256Hex(nonce))
    .first<{expires_at: number, used_at: number | null}>()
  if (!row) return 'expired'          // never issued here, or already pruned
  if (row.used_at !== null) return 'replayed'
  if (row.expires_at <= nowMs) return 'expired'
  return 'open'
}

export async function consumeNonce(db: D1Database, nonce: string, nowMs: number): Promise<boolean> {
  const r = await db.prepare('UPDATE lab_challenge SET used_at = ? WHERE nonce_hash = ? AND used_at IS NULL AND expires_at > ?')
    .bind(nowMs, await sha256Hex(nonce), nowMs).run()
  return r.meta.changes === 1
}
