// Shared dashboard state: the operator, the wallets, and one status line that screen readers announce.
import { reactive } from 'vue'
import { ApiError, createApi, messageFor } from './lib/api.ts'

export const api = createApi((input, init) => fetch(input, init))
type Row = Record<string, any>
export const state = reactive({
  me: null as Row | null, wallets: [] as Row[], status: '', error: '', signedOut: false, busy: false
})

// Runs one action: clears the old message, reports success or a plain-language error, never a half state.
export async function run<T>(fn: () => Promise<T>, done?: string): Promise<T | undefined> {
  // A follow-up read (no `done`) keeps the confirmation of the action before it.
  state.error = ''
  if (done) state.status = ''
  state.busy = true
  try {
    const result = await fn()
    if (done) state.status = done
    return result
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) state.signedOut = true
    state.error = messageFor(error)
    return undefined
  } finally { state.busy = false }
}
export async function loadMe() { const me = await run(() => api.get<Row>('/api/v1/me')); if (me) state.me = me }
export async function loadWallets() {
  const r = await run(() => api.get<{wallets: Row[]}>('/api/v1/wallets'))
  if (r) state.wallets = r.wallets
}
export const activeWallets = () => state.wallets.filter(w => !w.archived_at)
