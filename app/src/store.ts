// Shared dashboard state: the operator, the wallets, and one status line that screen readers announce.
import { reactive } from 'vue'
import { ApiError, createApi, messageFor } from './lib/api.ts'
import { endLife, fromWrite, guardApi, identityOf, isSignInUnverified, isWorkspaceMismatch, newLife, sameIdentity, type Ended } from './lib/session.ts'
import { uncertainWriteText } from './lib/pending.ts'
import { forgetCreateForms } from './lib/requestKey.ts'

type Row = Record<string, any>
export const state = reactive({
  me: null as Row | null, wallets: [] as Row[], status: '', error: '', signedOut: false, busy: false,
  // How the status line reads: a confirmation, neutral information, or a warning (a read that returned no balance).
  statusTone: 'success' as 'success' | 'info' | 'warning',
  // A change whose outcome is not known, with what to tell the operator about it. It stays reported, on every page,
  // until `recheck` has read the records again; no other read or action settles it. `recheck` counts those re-reads.
  uncertain: false, uncertainText: '', recheck: 0,
  // Set after a successful re-read: if the page's own records then fail to load, the change is unresolved again.
  verifying: false,
  // A workspace deletion was sent and never confirmed. Only reading the workspace again can settle it.
  deletionUncertain: false,
  // The session's lifecycle (lib/session.ts): how it ended, if it has, and what was still in flight then.
  ...newLife()
})

// The account and workspace this page signed in to. Kept apart from `me`, which is cleared when the session ends.
let identity: {operator: string, workspace: string} | null = null

// Ends the session: forgets the operator, the wallets and the last messages, so nothing private stays on the page.
// Views, the checklist and the summary are not shown once it has ended, and drop their own copies (`signedOut`).
// A change still unresolved at that moment is kept as the ended page's general notice, which names nothing from the
// workspace.
export function endSession(reason: Exclude<Ended, ''>, otherWrites = state.writesInFlight) {
  if (!endLife(state, reason, otherWrites)) return
  if (state.uncertain) state.interruptedWrite = true
  forgetCreateForms()   // no form content or request key outlives the session
  Object.assign(state, {signedOut: true, me: null, wallets: [], status: '', error: '', uncertain: false, uncertainText: '', verifying: false})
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
// While such a change is unresolved, a failed read says that the records could not be checked, never that nothing
// was changed: the earlier change may still have been applied.
export async function run<T>(fn: () => Promise<T>, done?: string, hint?: string): Promise<T | undefined> {
  if (state.ended) return undefined
  const epoch = state.epoch
  // A follow-up read (no `done`) keeps the confirmation of the action before it.
  state.error = ''
  if (done) { state.status = ''; state.verifying = false }
  state.busy = true
  try {
    const result = await fn()
    if (epoch !== state.epoch) return undefined
    if (done) { state.status = done; state.statusTone = 'success' }
    return result
  } catch (error) {
    if (epoch === state.epoch && !state.ended) {
      const uncertain = fromWrite(error) ? uncertainWriteText(error) : null
      if (uncertain !== null) { state.uncertain = true; state.uncertainText = hint ? `${uncertain} ${hint}` : uncertain }
      else if (!fromWrite(error) && (state.uncertain || state.verifying)) unresolved()
      else state.error = messageFor(error)
    }
    return undefined
  } finally { state.busy = false }
}

// A new page starts without the last page's messages: a confirmation or an error from one page must not be read as
// the outcome of something on the next. A change of unknown outcome, or an unconfirmed deletion, stays reported until
// it is checked, because leaving the page settles nothing.
export function leavePage() {
  state.status = ''
  state.verifying = false
  if (!state.deletionUncertain) state.error = ''
}

// Sets the status line with its tone. A warning or information line is not a confirmation.
export function say(text: string, tone: 'success' | 'info' | 'warning') { state.status = text; state.statusTone = tone }

export const RECHECK_FAILED_TEXT = 'The records could not be checked. Your earlier change may or may not have been applied.'
// The records could not be read while a change is unresolved: it stays unresolved, and the page says so.
function unresolved() {
  Object.assign(state, {uncertain: true, uncertainText: RECHECK_FAILED_TEXT, verifying: false, status: ''})
}

// After a change of unknown outcome: reads the account, the wallets and the current page again, sending nothing
// else. Only when they have been read does the warning give way: the page then shows the records as they are, so the
// operator can see whether the change is there. A failed read keeps the change unresolved and says so; nothing is
// ever sent again automatically.
export async function recheck() {
  if (state.ended) return
  state.error = ''
  state.status = ''
  state.busy = true
  try {
    acceptMe(await api.get<Row>('/api/v1/me'))
    if (state.ended) return
    state.wallets = (await api.get<{wallets: Row[]}>('/api/v1/wallets')).wallets
    Object.assign(state, {uncertain: false, uncertainText: '', verifying: true})
    state.recheck++
    say('Records read again. Check whether your change is there before trying again.', 'info')
  } catch {
    if (!state.ended) unresolved()
  } finally { state.busy = false }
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
export const DELETION_STILL_UNKNOWN = 'Whether the workspace was deleted is still not known.'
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
    if (!state.ended) state.error = `${messageFor(error)} ${DELETION_STILL_UNKNOWN}`
  } finally { state.busy = false }
}
