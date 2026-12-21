// The dashboard's API client (P7). Same-origin only: Access sets the session cookie and the Worker checks the
// signed assertion on every request. Writes send JSON with X-Tenorlock-Request: 1; the browser adds Origin.
// No Vue import, so the dependency-free tests can run it with a fake fetch.
import { fileErrorText } from './imports.ts'
export class ApiError extends Error {
  status: number
  code: string
  reason: string | null
  field: string | null
  constructor(status: number, code: string, reason: string | null = null, field: string | null = null) {
    super(code)
    this.status = status
    this.code = code
    this.reason = reason
    this.field = field
  }
}

type Fetch = (input: string, init?: RequestInit) => Promise<Response>
// Workspace binding. Once the session knows its workspace, every request states it, and the server refuses
// one whose workspace differs from the browser's current sign-in (409 workspace_mismatch) before any side effect.
// Every answer after sign-in names the workspace it was answered for; an answer for another workspace is never
// returned to the page, whatever its status.
export const WORKSPACE_HEADER = 'x-tenorlock-workspace'
export const WORKSPACE_MISMATCH = 'workspace_mismatch'
// An edge redirect, reported as a refused sign-in (401) with this reason.
export const EDGE_SIGNIN = 'edge_signin'
// A success status whose body is not the app's JSON: the sign-in could not be confirmed.
export const SIGNIN_UNVERIFIED = 'signin_unverified'
// A create sent with a request key is applied at most once: a repeat of it, sent again by the browser or by the
// operator, is answered from the first (see lib/requestKey.ts).
export const IDEMPOTENCY_HEADER = 'idempotency-key'
// Shown beside a create button that is disabled because the form's earlier request has not been answered.
export const IN_FLIGHT_TEXT = 'The earlier request from this form has not been answered yet.'
export function createApi(fetchFn: Fetch, workspace: () => string | null = () => null) {
  async function request<T>(method: string, path: string, body?: unknown, raw?: string, key?: string): Promise<T> {
    const headers: Record<string, string> = {accept: 'application/json'}
    if (method !== 'GET') Object.assign(headers, {'content-type': 'application/json', 'x-tenorlock-request': '1'})
    if (key) headers[IDEMPOTENCY_HEADER] = key
    const bound = workspace()
    if (bound) headers[WORKSPACE_HEADER] = bound
    let response: Response
    try {
      // Redirects are not followed: an API path is never redirected by the app itself, so a redirect can only come
      // from the edge (Access sending an ended sign-in to its login page), and following it would hide that.
      response = await fetchFn(path, {method, headers, credentials: 'same-origin', cache: 'no-store', redirect: 'manual',
        body: method === 'GET' ? undefined : raw ?? JSON.stringify(body ?? {})})
    } catch { throw new ApiError(0, 'network') }
    // A browser reports an unfollowed redirect as an opaque answer with status 0; other fetch implementations pass
    // the 3xx through. Either way the request was refused at the edge before the app saw it: nothing was applied.
    if (response.type === 'opaqueredirect' || (response.status >= 300 && response.status < 400))
      throw new ApiError(401, 'unauthenticated', EDGE_SIGNIN)
    const answeredFor = response.headers.get(WORKSPACE_HEADER)
    if (bound && answeredFor && answeredFor !== bound) throw new ApiError(409, WORKSPACE_MISMATCH)
    let data: unknown = null
    try { data = await response.json() } catch { /* an error page from outside the app, such as Access */ }
    if (!response.ok) {
      const e = (data ?? {}) as {error?: string, reason?: string, field?: string}
      throw new ApiError(response.status, e.error ?? 'unexpected_response', e.reason ?? null, e.field ?? null)
    }
    // A success answer that is not the app's JSON (for example an HTML sign-in page served in its place) cannot be
    // told apart from an ended sign-in, so the page treats it as an unconfirmed sign-in, never as data.
    if (data === null) throw new ApiError(response.status, SIGNIN_UNVERIFIED)
    return data as T
  }
  return {
    get: <T>(path: string) => request<T>('GET', path),
    post: <T>(path: string, body?: unknown, key?: string) => request<T>('POST', path, body, undefined, key),
    put: <T>(path: string, body?: unknown) => request<T>('PUT', path, body),
    patch: <T>(path: string, body?: unknown) => request<T>('PATCH', path, body),
    // An import file is sent as it is, so its content hash is the file's own (the P5 import contract).
    postText: <T>(path: string, text: string) => request<T>('POST', path, undefined, text)
  }
}
export type Api = ReturnType<typeof createApi>

const CODES: Record<string, string> = {
  network: 'The app could not be reached. Nothing was changed.',
  unauthenticated: 'You are not signed in, or this account is not invited. Sign in again.',
  forbidden_scope: 'This action is not allowed for this account.',
  csrf_rejected: 'The request was refused as a possible cross-site request. Reload the page and try again.',
  not_found: 'Not found. It may have been deleted.',
  method_not_allowed: 'That action is not available.',
  payload_too_large: 'The file or request is too large.',
  import_invalid: 'The import file is not valid.',
  invalid_receipt: 'The receipt is not valid. It may have been altered, or its key is unknown.',
  replay_expired: 'The records this receipt names are no longer kept, so it cannot be replayed exactly.',
  rate_limited: 'Too many requests. Wait a minute and try again.',
  auth_unavailable: 'Sign-in cannot be checked right now. Nothing was changed.',
  storage_unavailable: 'Storage is unavailable right now. Nothing was changed.',
  chain_unavailable: 'The chain reader is unavailable.',
  internal_error: 'Something went wrong. Nothing was changed.',
  unexpected_response: 'The app answered unexpectedly. Nothing is shown.',
  signin_unverified: 'Your sign-in could not be confirmed. Nothing from the workspace is shown.',
  workspace_mismatch: 'This page belongs to a different workspace from the one this browser is now signed in to. Nothing was changed. Reload the page.',
  create_in_flight: `${IN_FLIGHT_TEXT} Nothing was sent.`,
  workspace_required: 'The request did not say which workspace it was for, so it was refused. Nothing was changed. Reload the page.'
}
const REASONS: Record<string, string> = {
  stale_revision: 'Someone changed this record since you loaded it. Reload and try again.',
  ledger_changed: 'The register changed after this preview was made. Preview the file again.',
  invalid_transition: 'That status change is not allowed.',
  already_applied: 'This file has already been applied.',
  preview_expired: 'This preview is over 24 hours old. Preview the file again.',
  preview_closed: 'This preview was discarded.',
  request_key_reused: 'This form was sent before with different values, and that earlier request may have been recorded. Check the list before sending it again.',
  duplicate_request: 'This agent was already created by an earlier copy of the same request, but its token cannot be shown again. Revoke that agent in the list and create a new one.'
}
// The API names the field at fault, not the rule it broke, so the message names the field in plain words.
const FIELDS: Record<string, string> = {
  address: 'the address (0x and 40 hex digits)', label: 'the label (up to 120 characters)', name: 'the name',
  outstanding: 'the outstanding amount', escrow_funded_amount: 'the amount in escrow', amount: 'the amount',
  due_at: 'the due date', counterparty: 'the counterparty (up to 120 characters)', category: 'the category', funding: 'the funding',
  reason: 'the reason', wallet_id: 'the wallet', asset_id: 'the asset', asset: 'the asset', expires_at: 'the expiry', proposal: 'the proposed amount'
}
export function messageFor(error: unknown): string {
  if (!(error instanceof ApiError)) return CODES.internal_error
  if (error.code === 'conflict') return (error.reason && REASONS[error.reason]) ?? (error.field === 'address' ? 'This address is already watched in this workspace.' : 'This conflicts with the current records.')
  if (error.code === 'invalid_request') {
    if (error.field === 'address' && error.reason === 'bad_checksum') return 'The address mixes upper and lower case but is not a valid checksum. Paste it again, or write it all in lower case.'
    return error.field && error.field !== 'body' ? `Check ${FIELDS[error.field] ?? `the field "${error.field}"`}.` : 'The request is not valid.'
  }
  if (error.code === 'import_invalid') return fileErrorText(error.field)
  return CODES[error.code] ?? CODES.internal_error
}
