// Repeat-safe creates. A create request may carry an Idempotency-Key header; the key is recorded in
// create_requests in the same batch as the row it creates, so a second request with the same key creates nothing.
// The repeat is answered from the recorded row: the same body gets the original result, a different body (or a key
// first used for another kind of create) is 409 request_key_reused. Requests without the header are not deduplicated.
import type { WorkspaceScope } from './scope.ts'
import { HttpError, conflict, sha256Hex } from './util.ts'

export type CreateKind = 'obligation' | 'agent'
export type CreateRequest = { key: string, kind: CreateKind, bodySha256: string }
const KEY = /^[A-Za-z0-9_-]{16,128}$/

// The request's key and body hash, or null without the header. A malformed key is 400 before anything is read.
// The hash covers the parsed body with its keys sorted, so the same values in another key order are the same body.
export async function createRequest(request: Request, kind: CreateKind, body: Record<string, unknown>): Promise<CreateRequest | null> {
  const key = request.headers.get('idempotency-key')
  if (key === null) return null
  if (!KEY.test(key)) throw new HttpError(400, 'invalid_request', 'idempotency-key')
  const canonical = JSON.stringify(Object.keys(body).sort().map(k => [k, body[k]]))
  return {key, kind, bodySha256: await sha256Hex(`${kind}\n${canonical}`)}
}

// The ID a key already created, when it was sent with the same body for the same kind; null when the key is unused.
export async function earlierResult(db: D1Database, scope: WorkspaceScope, req: CreateRequest): Promise<string | null> {
  const row = await db.prepare('SELECT kind, body_sha256, result_id FROM create_requests WHERE workspace_id = ? AND request_key = ?')
    .bind(scope.workspaceId, req.key).first<{kind: string, body_sha256: string, result_id: string}>()
  if (!row) return null
  if (row.kind !== req.kind || row.body_sha256 !== req.bodySha256) throw conflict('request_key_reused')
  return row.result_id
}

export const recordStatement = (db: D1Database, scope: WorkspaceScope, req: CreateRequest, resultId: string, at: string) =>
  db.prepare('INSERT INTO create_requests (workspace_id, request_key, kind, body_sha256, result_id, created_at) VALUES (?, ?, ?, ?, ?, ?)')
    .bind(scope.workspaceId, req.key, req.kind, req.bodySha256, resultId, at)

// Runs a create batch that includes the key's row. When a concurrent request with the same key committed first, the
// batch fails as a whole; the earlier result is then returned instead. Any other failure is passed on. The caller
// compares the result with its own new ID: the same ID means this batch committed and only its answer failed.
export async function createOnce(db: D1Database, scope: WorkspaceScope, req: CreateRequest | null, statements: D1PreparedStatement[]): Promise<string | null> {
  try { await db.batch(statements) } catch (error) {
    if (!req) throw error
    const earlier = await earlierResult(db, scope, req)
    if (earlier === null) throw error
    return earlier
  }
  return null
}
