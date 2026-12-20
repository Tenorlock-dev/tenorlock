// One change sent from a dialog, and what is known about its outcome. A refusal from the API (a 4xx answer) means
// nothing was applied, so it can be corrected and tried again, and so does 503 auth_unavailable. No answer, a lost
// connection or any other server error (5xx) means the change may or may not have been applied: the dialog then offers no retry, so a second click can
// never send it twice, and asks the operator to check the list first. Closing a dialog never cancels a request
// that has been sent, and the wording never says it did.
// No Vue import, so the dependency-free tests can run it.
import { ApiError, messageFor } from './api.ts'

export type Outcome =
  | {kind: 'done', value: unknown}
  | {kind: 'failed', message: string, stale?: true}   // refused: nothing was applied; stale: the copy sent was out of date
  | {kind: 'uncertain', message: string}    // may or may not have been applied
  | {kind: 'signed_out', message: string}

export const SLOW_MS = 8_000
export const GIVE_UP_MS = 30_000
export const SLOW_TEXT = 'Still waiting for the server. The request has been sent, so closing this would not stop it.'
const UNCERTAIN_TEXT = 'may or may not have been applied. Close this and check the list before trying again.'

export function classify(error: unknown): Outcome {
  if (error instanceof ApiError && error.status === 401) return {kind: 'signed_out', message: messageFor(error)}
  // 409 stale_revision is the one refusal that means the copy sent is out of date (every change raises a record's
  // revision, checked before anything else), so retrying that copy can never succeed.
  if (error instanceof ApiError && error.status === 409 && error.code === 'conflict' && error.reason === 'stale_revision')
    return {kind: 'failed', message: messageFor(error), stale: true}
  if (error instanceof ApiError && error.status >= 400 && error.status < 500) return {kind: 'failed', message: messageFor(error)}
  // The API raises 503 auth_unavailable only before a change is made (the sign-in, checkpoint and rate checks), so
  // it is a refusal. Every other 5xx can come after the change is in force.
  if (error instanceof ApiError && error.status === 503 && error.code === 'auth_unavailable') return {kind: 'failed', message: messageFor(error)}
  if (error instanceof ApiError && error.code === 'network') return {kind: 'uncertain', message: `The connection was lost, so the change ${UNCERTAIN_TEXT}`}
  return {kind: 'uncertain', message: `The server could not confirm the result, so the change ${UNCERTAIN_TEXT}`}
}

// The same judgement for a change sent from a form rather than a dialog: null when the outcome is known (done, or
// refused), otherwise the guidance to show. It never says that nothing was changed, and nothing is sent again.
export function uncertainWriteText(error: unknown): string | null {
  if (classify(error).kind !== 'uncertain') return null
  const cause = error instanceof ApiError && error.code === 'network' ? 'The connection was lost before an answer arrived' : 'The server could not confirm the result'
  return `${cause}, so this change may or may not have been applied. It has not been sent again. Check the records before trying again, so it is not applied twice.`
}

// Sends the request once and reports: onSlow after slowMs; the outcome when it settles, or "uncertain" after
// giveUpMs with no answer. An answer that arrives after giving up goes to onLate, so the list can still be reloaded.
export function send(request: () => Promise<unknown>, opts: {onSlow: () => void, onLate: (o: Outcome) => void, slowMs?: number, giveUpMs?: number}): Promise<Outcome> {
  let settled = false
  let gaveUp = false
  const outcome = request().then((value): Outcome => ({kind: 'done', value}), classify)
  return new Promise(resolve => {
    const slow = setTimeout(() => { if (!settled) opts.onSlow() }, opts.slowMs ?? SLOW_MS)
    const giveUp = setTimeout(() => {
      if (settled) return
      gaveUp = true
      resolve({kind: 'uncertain', message: `No answer after ${Math.round((opts.giveUpMs ?? GIVE_UP_MS) / 1000)} seconds, so the change ${UNCERTAIN_TEXT}`})
    }, opts.giveUpMs ?? GIVE_UP_MS)
    void outcome.then(o => {
      settled = true
      clearTimeout(slow)
      clearTimeout(giveUp)
      if (gaveUp) opts.onLate(o)
      else resolve(o)
    })
  })
}
