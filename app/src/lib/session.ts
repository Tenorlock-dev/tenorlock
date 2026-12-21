// The dashboard session's lifecycle. A session ends in one of three ways: the API rejects the sign-in (401 on any
// request), the operator deletes the workspace, or the signed-in account changes under this tab (another tab signed
// in as someone else). Once it ends, nothing from it is shown again: every answer that arrives later, from a read or
// a write sent before the end, is dropped and never stored, and the page shows one dedicated state instead.
// A 401 ends a session as signed out, and a workspace mismatch (the request or its answer names another
// workspace than this tab's) ends it as changed. A 403 (this account may not do that), a 503 (sign-in cannot be checked
// right now), a lost connection or any other failure is reported as it is and leaves the session open.
// An edge redirect arrives as a 401 (see api.ts) and ends the session as signed out. A success status whose body is
// not the app's JSON (an HTML page served in its place) ends it as "unverified": nothing private stays on screen, and
// the page does not claim a sign-out it cannot confirm.
// No Vue import, so the dependency-free tests can run it.
import { ApiError, SIGNIN_UNVERIFIED, WORKSPACE_MISMATCH, type Api } from './api.ts'

export type Ended = '' | 'signed_out' | 'deleted' | 'changed' | 'unverified'
export type Life = {ended: Ended, epoch: number, writesInFlight: number, interruptedWrite: boolean}
export type Screen = 'checking' | 'unavailable' | 'dashboard' | Exclude<Ended, ''>

export const newLife = (): Life => ({ended: '', epoch: 0, writesInFlight: 0, interruptedWrite: false})

// The error a caller gets for an answer that arrived after its session ended. It is never shown.
export const SESSION_ENDED = 'session_ended'
export const isSessionEnded = (error: unknown) => error instanceof ApiError && error.code === SESSION_ENDED
export const isSessionRejection = (error: unknown) => error instanceof ApiError && error.status === 401
// The browser is signed in to another workspace now: the server refused the request, or its answer named another one.
export const isWorkspaceMismatch = (error: unknown) => error instanceof ApiError && error.code === WORKSPACE_MISMATCH
// The answer was not the app's: the sign-in can be neither confirmed nor ruled out.
export const isSignInUnverified = (error: unknown) => error instanceof ApiError && error.code === SIGNIN_UNVERIFIED

// Ends the session. The first end wins, except that a confirmed deletion replaces any other: a read refused while
// the deletion was in flight must not hide that the workspace is gone. `otherWrites` counts writes still waiting for
// an answer, apart from the one that brought the end: their outcome can no longer be shown, so the page says so.
// Returns false when the session had already ended this way.
export function endLife(life: Life, reason: Exclude<Ended, ''>, otherWrites = life.writesInFlight): boolean {
  if (life.ended && !(reason === 'deleted' && life.ended !== 'deleted')) return false
  if (otherWrites > 0) life.interruptedWrite = true
  life.ended = reason
  life.epoch++
  return true
}

// Wraps the API client: a 401 from any call ends the session (a workspace mismatch ends it as changed), and once the session has ended (or ended while a call
// was in flight) the call fails with SESSION_ENDED instead of delivering its answer. A 401 is passed on as it is, so a
// dialog still knows its change was refused rather than lost.
// POST routes that change nothing: a failure there is never a change of uncertain outcome.
const READ_ONLY_POSTS = new Set(['/api/v1/assess/replay'])
const WRITE = Symbol('write')
// Whether a failure came from a request that could change records, so its outcome may be uncertain.
export const fromWrite = (error: unknown) => !!error && typeof error === 'object' && (error as {[WRITE]?: boolean})[WRITE] === true

export function guardApi(base: Api, life: Life, end: (reason: 'signed_out' | 'changed' | 'unverified', otherWrites: number) => void): Api {
  function wrap<A extends unknown[], T>(writes: boolean, call: (...args: A) => Promise<T>) {
    return async (...args: A): Promise<T> => {
      const write = writes && !READ_ONLY_POSTS.has(String(args[0]).split('?')[0])
      if (life.ended) throw new ApiError(0, SESSION_ENDED)
      const epoch = life.epoch
      if (write) life.writesInFlight++
      try {
        const value = await call(...args)
        if (epoch !== life.epoch) throw new ApiError(0, SESSION_ENDED)
        return value
      } catch (error) {
        if (isSessionEnded(error)) throw error
        if (epoch !== life.epoch) throw new ApiError(0, SESSION_ENDED)
        if (isSessionRejection(error)) end('signed_out', life.writesInFlight - (write ? 1 : 0))
        else if (isWorkspaceMismatch(error)) end('changed', life.writesInFlight - (write ? 1 : 0))
        // A write answered this way may or may not have reached the app, so it counts among the unanswered ones.
        else if (isSignInUnverified(error)) end('unverified', life.writesInFlight)
        if (write && error && typeof error === 'object') Object.defineProperty(error, WRITE, {value: true})
        throw error
      } finally { if (write) life.writesInFlight-- }
    }
  }
  return {
    get: wrap(false, base.get) as Api['get'],
    post: wrap(true, base.post) as Api['post'],
    put: wrap(true, base.put) as Api['put'],
    patch: wrap(true, base.patch) as Api['patch'],
    postText: wrap(true, base.postText) as Api['postText']
  }
}

type Me = {operator: {id: string}, workspace: {id: string}}
// The account and workspace a session belongs to. A later /me that names another one means the sign-in changed
// under this tab.
export const identityOf = (me: Me) => ({operator: me.operator.id, workspace: me.workspace.id})
export const sameIdentity = (a: {operator: string, workspace: string}, b: {operator: string, workspace: string}) =>
  a.operator === b.operator && a.workspace === b.workspace

// Which screen the dashboard shows. An ended session always wins; a first load that failed for another reason
// (no answer, sign-in cannot be checked right now) is "unavailable", never "signed out".
export function screenFor(s: {loaded: boolean, ended: Ended, me: unknown}): Screen {
  if (s.ended) return s.ended
  if (!s.loaded) return 'checking'
  return s.me ? 'dashboard' : 'unavailable'
}

// The tab checks its sign-in again when it is shown or focused again, at most this often.
export const RECHECK_MS = 15_000
export const shouldRecheck = (now: number, last: number) => now - last >= RECHECK_MS

export const ENDED_TEXT: Record<Exclude<Ended, ''>, {title: string, body: string[], action: string | null}> = {
  signed_out: {
    title: 'You are signed out',
    body: ['Your sign-in has ended, or this account is no longer invited. Nothing from the workspace is shown.'],
    action: 'Sign in again'
  },
  deleted: {
    title: 'Workspace deleted',
    body: ['Every record in the workspace was deleted and every agent credential was revoked. Nothing from it is shown here any more.',
      'This account cannot open a workspace again until it is invited again. You can close this tab.'],
    action: null
  },
  changed: {
    title: 'The signed-in account changed',
    body: ['This browser is now signed in to a different account or workspace, for example from another tab. Nothing from the earlier workspace is shown.'],
    action: 'Reload'
  },
  unverified: {
    title: 'Your sign-in could not be confirmed',
    body: ['The app answered with a page instead of your records. This happens when a sign-in has ended, but also for other reasons, ' +
      'such as a network sign-in page. Nothing from the workspace is shown.'],
    action: 'Reload'
  }
}
export const INTERRUPTED_TEXT = 'A change you sent just before this happened had not been answered yet, so it may or may not have been applied. Check it after signing in again.'
// The same notice when the account changed: every request names its workspace, so such a change was either applied
// to the earlier workspace or refused, never applied to the one the browser is signed in to now.
export const INTERRUPTED_CHANGED_TEXT = 'A change you sent just before this happened had not been answered yet. It was either applied to the earlier ' +
  'workspace or refused, never applied to the one this browser is signed in to now. Check it after signing in to the earlier account again.'
// Shown with the signed-out state when a workspace deletion was sent but never confirmed. A refused sign-in follows a
// deletion, but it also follows an ended sign-in, so it proves nothing about the deletion.
export const DELETION_UNCONFIRMED_TEXT = 'Your request to delete the workspace was never confirmed. The sign-in was refused afterwards, which happens ' +
  'after a deletion but also for other reasons, so it is not known whether the workspace was deleted. Sign in again to check: ' +
  'if the workspace still exists, it opens as before.'
export const UNAVAILABLE_TEXT = 'The dashboard could not be loaded. This is not a sign-in refusal: try again in a moment.'
