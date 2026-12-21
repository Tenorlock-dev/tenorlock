// Shared dashboard state: the operator, the wallets, and one status line that screen readers announce.
import { reactive } from 'vue'
import { ApiError, createApi, messageFor } from './lib/api.ts'
import { endLife, fromWrite, guardApi, identityOf, isSignInUnverified, isWorkspaceMismatch, newLife, sameIdentity, type Ended } from './lib/session.ts'
import { uncertainWriteText } from './lib/pending.ts'

type Row = Record<string, any>
export const state = reactive({
  me: null as Row | null, wallets: [] as Row[], status: '', error: '', signedOut: false, busy: false,
  // How the status line reads: a confirmation, neutral information, or a warning (a read that returned no balance).
  statusTone: 'success' as 'success' | 'info' | 'warning',
  // The error line describes a change whose outcome is not known; `recheck` re-reads the page's records.
  uncertain: false, recheck: 0,
  // A workspace deletion was sent and never confirmed. Only reading the workspace again can settle it.
  deletionUncertain: false,
  // The session's lifecycle (lib/session.ts): how it ended, if it has, and what was still in flight then.
  ...newLife()
})

// The account and workspace this page signed in to. Kept apart from `me`, which is cleared when the session ends.
let identity: {operator: string, workspace: string} | null = null

// Ends the session: forgets the operator, the wallets and the last messages, so nothing private stays on the page.
// Views, the checklist and the summary are not shown once it has ended, and drop their own copies (`signedOut`).
export function endSession(reason: Exclude<Ended, ''>, otherWrites = state.writesInFlight) {
  if (!endLife(state, reason, otherWrites)) return
  Object.assign(state, {signedOut: true, me: null, wallets: [], status: '', error: ''})
}

// Every dashboard request goes through the guard: a 401 on any of them ends the session, and an answer that
// arrives after the end is dropped. Once the first /me has fixed the workspace, every request states it,
// so the server refuses one that would act on another workspace, and an answer for another workspace is dropped.
const client = createApi((input, init) => fetch(input, init), () => identity?.workspace ?? null)
export const api = guardApi(client, state, endSession)

// Runs one action: clears the old message, reports success or a plain-language error, never a half state.
// Once the session has ended it reports nothing: the page shows the ended state instead.
// A change that got no definite answer (lost connection, or a server error that can come after the change) is
// reported as possibly applied, with `hint` added when the page has more specific advice; it is never sent again.
export async function run<T>(fn: () => Promise<T>, done?: string, hint?: string): Promise<T | undefined> {
  if (state.ended) return undefined
  const epoch = state.epoch
  // A follow-up read (no `done`) keeps the confirmation of the action before it.
  state.error = ''
  state.uncertain = false
  if (done) state.status = ''
  state.busy = true
  try {
    const result = await fn()
    if (epoch !== state.epoch) return undefined
    if (done) { state.status = done; state.statusTone = 'success' }
    return result
  } catch (error) {
    if (epoch === state.epoch && !state.ended) {
      const uncertain = fromWrite(error) ? uncertainWriteText(error) : null
      state.uncertain = uncertain !== null
      state.error = uncertain === null ? messageFor(error) : hint ? `${uncertain} ${hint}` : uncertain
    }
    return undefined
  } finally { state.busy = false }
}

// A new page starts without the last page's messages: a confirmation or an error from one page must not be read as
// the outcome of something on the next. A change of unknown outcome, or an unconfirmed deletion, stays reported until
// it is checked, because leaving the page settles nothing.
export function leavePage() {
  state.status = ''
  if (!state.uncertain && !state.deletionUncertain) state.error = ''
}

// Sets the status line with its tone. A warning or information line is not a confirmation.
export function say(text: string, tone: 'success' | 'info' | 'warning') { state.status = text; state.statusTone = tone }

// After a change of unknown outcome: reads the account, the wallets and the current page again, sending nothing
// else. The page then shows the records as they are, so the operator can see whether the change is there.
export async function recheck() {
  state.uncertain = false
  await loadMe()
  if (state.ended || !state.me) return
  await loadWallets()
  state.recheck++
  if (!state.error) say('Records read again. Check whether your change is there before trying again.', 'info')
}

// Takes a /me answer. The first one fixes the session's account and workspace; a later one that names another
// means the browser signed in again as someone else (another tab), so the session ends instead.
function acceptMe(me: Row) {
  const seen = identityOf(me as {operator: {id: string}, workspace: {id: string}})
  if (identity && !sameIdentity(identity, seen)) return endSession('changed')
  identity = seen
  state.me = me
}
export async function loadMe() { const me = await run(() => api.get<Row>('/api/v1/me')); if (me) acceptMe(me) }
// The same check without touching the status or error line, for when the tab is shown again. A refusal ends the
// session through the guard; any other failure is left for the next action to report.
export async function checkSession() {
  if (state.ended || !identity) return
  try { acceptMe(await api.get<Row>('/api/v1/me')) } catch { /* reported by the guard, or left for later */ }
}
export async function loadWallets() {
  const r = await run(() => api.get<{wallets: Row[]}>('/api/v1/wallets'))
  if (r) state.wallets = r.wallets
}
export const activeWallets = () => state.wallets.filter(w => !w.archived_at)

// Deletes the workspace. Its confirmed answer ends the session as deleted even if another request was refused in
// the meantime (the workspace is gone, so that refusal is expected), which is why it goes to the client directly.
// Without a definite answer the deletion stays unconfirmed: the form offers a check instead of sending it again, and
// a later refused sign-in is not taken as proof that the workspace was deleted.
export async function deleteWorkspace(workspaceId: string): Promise<boolean> {
  if (state.ended) return false
  state.error = ''
  state.status = ''
  state.uncertain = false
  state.busy = true
  try {
    await client.post('/api/v1/workspace/delete', {workspace_id: workspaceId})
    endSession('deleted', 0)
    return true
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) endSession('signed_out', 0)
    // The browser is signed in to another workspace now: the server refused the deletion before doing anything.
    else if (isWorkspaceMismatch(error)) endSession('changed', 0)
    // An answer that was not the app's: whether the deletion happened is unknown, and nothing private stays shown.
    else if (isSignInUnverified(error)) { state.deletionUncertain = true; endSession('unverified', 0) }
    else if (!state.ended) {
      const uncertain = uncertainWriteText(error)
      if (uncertain === null) state.error = messageFor(error)
      else { state.deletionUncertain = true; state.error = DELETION_UNCERTAIN }
    }
    return false
  } finally { state.busy = false }
}
export const DELETION_UNCERTAIN = 'No definite answer came back, so the workspace may or may not have been deleted. ' +
  'The deletion has not been sent again. Check whether it was deleted before doing anything else.'
// Settles an unconfirmed deletion by reading the workspace: still there means it was not deleted. A refusal ends the
// session as signed out, with the deletion still described as unconfirmed; any other failure leaves it unconfirmed.
export async function checkDeletion() {
  if (state.ended) return
  state.error = ''
  state.status = ''
  state.busy = true
  try {
    const me = await api.get<Row>('/api/v1/me')
    acceptMe(me)
    if (!state.ended) {
      state.deletionUncertain = false
      say('The workspace was still there when checked just now, so it was not deleted. You can send the deletion again if you still want to.', 'info')
    }
  } catch (error) {
    if (!state.ended) state.error = `${messageFor(error)} Whether the workspace was deleted is still not known.`
  } finally { state.busy = false }
}
