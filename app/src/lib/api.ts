// The dashboard's API client (P7). Same-origin only: Access sets the session cookie and the Worker checks the
// signed assertion on every request. Writes send JSON with X-Tenorlock-Request: 1; the browser adds Origin.
// No Vue import, so the dependency-free tests can run it with a fake fetch.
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
export function createApi(fetchFn: Fetch) {
  async function request<T>(method: string, path: string, body?: unknown, raw?: string): Promise<T> {
    const headers: Record<string, string> = {accept: 'application/json'}
    if (method !== 'GET') Object.assign(headers, {'content-type': 'application/json', 'x-tenorlock-request': '1'})
    let response: Response
    try {
      response = await fetchFn(path, {method, headers, credentials: 'same-origin', cache: 'no-store',
        body: method === 'GET' ? undefined : raw ?? JSON.stringify(body ?? {})})
    } catch { throw new ApiError(0, 'network') }
    let data: unknown = null
    try { data = await response.json() } catch { /* an error page from outside the app, such as Access */ }
    if (!response.ok) {
      const e = (data ?? {}) as {error?: string, reason?: string, field?: string}
      throw new ApiError(response.status, e.error ?? 'unexpected_response', e.reason ?? null, e.field ?? null)
    }
    if (data === null) throw new ApiError(response.status, 'unexpected_response')
    return data as T
  }
  return {
    get: <T>(path: string) => request<T>('GET', path),
    post: <T>(path: string, body?: unknown) => request<T>('POST', path, body),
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
  unexpected_response: 'The app answered unexpectedly. Nothing is shown.'
}
const REASONS: Record<string, string> = {
  stale_revision: 'Someone changed this record since you loaded it. Reload and try again.',
  ledger_changed: 'The register changed after this preview was made. Preview the file again.',
  invalid_transition: 'That status change is not allowed.',
  already_applied: 'This file has already been applied.',
  preview_expired: 'This preview is over 24 hours old. Preview the file again.',
  preview_closed: 'This preview was discarded.'
}
export function messageFor(error: unknown): string {
  if (!(error instanceof ApiError)) return CODES.internal_error
  if (error.code === 'conflict') return (error.reason && REASONS[error.reason]) ?? (error.field === 'address' ? 'This address is already watched in this workspace.' : 'This conflicts with the current records.')
  if (error.code === 'invalid_request') return error.field ? `Check the field "${error.field}".` : 'The request is not valid.'
  return CODES[error.code] ?? CODES.internal_error
}
