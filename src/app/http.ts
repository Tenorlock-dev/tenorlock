// Request body limits and CSRF checks for the private app (MVP-PLAN §9, §12, §18).
import { HttpError } from './util.ts'
import { DomainError } from '../core.ts'

export const MAX_JSON_BYTES = 16_384
export const MAX_MCP_BYTES = 65_536   // one MCP request body (P7)

// Reads at most `limit` bytes and stops as soon as the body would exceed it, before any parsing.
export async function readBody(request: Request, limit: number): Promise<string> {
  const declared = request.headers.get('content-length')
  if (declared !== null && (!/^[0-9]+$/.test(declared) || Number(declared) > limit)) throw new HttpError(413, 'payload_too_large')
  if (!request.body) return ''
  const reader = request.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  for (;;) {
    const {done, value} = await reader.read()
    if (done) break
    total += value.byteLength
    if (total > limit) { await reader.cancel(); throw new HttpError(413, 'payload_too_large') }
    chunks.push(value)
  }
  const bytes = new Uint8Array(total)
  let offset = 0
  for (const c of chunks) { bytes.set(c, offset); offset += c.byteLength }
  try { return new TextDecoder('utf-8', {fatal: true}).decode(bytes) } catch { throw new HttpError(400, 'invalid_request', 'body') }
}

export async function readJson(request: Request, limit = MAX_JSON_BYTES): Promise<Record<string, unknown>> {
  const text = await readBody(request, limit)
  let value: unknown
  try { value = JSON.parse(text) } catch { throw new HttpError(400, 'invalid_request', 'body') }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new HttpError(400, 'invalid_request', 'body')
  return value as Record<string, unknown>
}

// State-changing operator requests need JSON, the app's own Origin and X-Tenorlock-Request: 1.
export function checkCsrf(request: Request, appOrigin: string) {
  const type = request.headers.get('content-type') ?? ''
  if (!/^application\/json(;\s*charset=utf-8)?$/i.test(type) || request.headers.get('origin') !== appOrigin ||
      request.headers.get('x-tenorlock-request') !== '1') throw new HttpError(403, 'csrf_rejected')
}

// Maps any thrown value to the app's error codes (§11). Shared by the REST routes and MCP (P7).
export function toHttpError(error: unknown): HttpError {
  if (error instanceof HttpError) return error
  if (error instanceof DomainError) {
    if (error.code === 'payload_too_large') return new HttpError(413, 'payload_too_large', error.field)
    if (error.code === 'import_invalid') return new HttpError(422, 'import_invalid', error.field)
    if (error.code === 'unknown_asset') return new HttpError(400, 'invalid_request', error.field ?? 'asset_id')
    if (error.code === 'invalid_transition') return new HttpError(409, 'conflict', error.field, 'invalid_transition')
    return new HttpError(400, 'invalid_request', error.field)
  }
  // A write that loses a race with a workspace deletion fails its foreign key: the workspace is gone.
  if (error instanceof Error && /FOREIGN KEY constraint failed/.test(error.message)) return new HttpError(404, 'not_found')
  if (error instanceof Error && /UNIQUE constraint failed/.test(error.message)) return new HttpError(409, 'conflict')
  return new HttpError(500, 'internal_error')
}
export const errorBody = (e: HttpError) => ({error: e.code, ...(e.reason ? {reason: e.reason} : {}), ...(e.field ? {field: e.field} : {})})
