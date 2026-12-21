// One request key per form submission, so a create is applied at most once. The key is kept until the create is
// confirmed: a repeat sent by the browser after a dropped connection, or by the operator after an uncertain outcome,
// carries the same key and the server answers it from the first. A confirmed create, or the server saying the key
// was already used, starts a new key, so the next submission is a new create.
// The key lives here at module level and not in the form: "Check the records" and a change of page mount the form
// afresh, and a fresh form must not start a fresh key while an earlier submission is in flight or unresolved.
// - In flight: the form's submit is disabled, wherever it is mounted, and the answer reaches the form mounted when it
//   arrives (`watchCreate`), so a confirmed create clears that form and reloads its list. An answer that arrives
//   while the form is not mounted is held, in memory only, until the next mount takes it (`takeUnclaimed`): an
//   agent's token is shown once and must reach the operator.
// - Unresolved (no answer, or an answer that cannot say): what was sent is kept, so sending the same draft again sends
//   the same bytes, even after a refusal in between. The next mount of the form is filled in with it once; after that
//   the operator's own edits are never overwritten.
// Everything is forgotten when the session ends. No Vue import, so the dependency-free tests can run it.
import { ApiError } from './api.ts'
import { classify } from './pending.ts'

export type RequestKey = { readonly current: string, renew(): void }
export function requestKey(make: () => string = () => crypto.randomUUID()): RequestKey {
  let key = make()
  return { get current() { return key }, renew() { key = make() } }
}

// The obligation form as the operator filled it in (human units), shared by the form and the page that places it.
export type ObligationDraft = {wallet_id: string, asset: string, category: string, funding: string, outstanding: string, escrow: string,
  due_at: string, label: string, counterparty: string}
// An agent token on screen. Kept here, in page memory only, until the operator says it is stored or the session ends,
// so "Check the records" or a change of page, which mount the Agents view again, never lose it.
export type ShownToken = {name: string, token: string}

type Watcher<D> = { flight?: (inFlight: boolean) => void, confirmed?: (draft: D, result: unknown) => void }
export type CreateForm<D> = {
  key: RequestKey,
  inFlight: boolean,
  // The last submission under this key whose outcome is unknown, exactly as sent.
  unresolved: {draft: D, body: unknown} | null,
  // A draft for the next mount of the form to show, set by an unknown outcome and taken once.
  refill: D | null,
  // A confirmed answer no mounted form received yet.
  unclaimed: {draft: D, result: unknown} | null,
  shown: ShownToken | null,
  watchers: Set<Watcher<D>>
}
let make: () => string = () => crypto.randomUUID()
const forms = new Map<string, CreateForm<unknown>>()
export function createForm<D>(kind: 'obligation' | 'agent'): CreateForm<D> {
  let form = forms.get(kind)
  if (!form) forms.set(kind, form = {key: requestKey(() => make()), inFlight: false, unresolved: null, refill: null, unclaimed: null, shown: null, watchers: new Set()})
  return form as CreateForm<D>
}
// The draft a newly mounted form starts from, if an unknown outcome left one; only the first mount after it gets it.
export function takeRefill<D>(form: CreateForm<D>): D | null {
  const draft = form.refill
  form.refill = null
  return draft === null ? null : structuredClone(draft)
}
// A confirmed answer that arrived while no form was mounted; the first mount after it gets it.
export function takeUnclaimed<D>(form: CreateForm<D>): {draft: D, result: unknown} | null {
  const answer = form.unclaimed
  form.unclaimed = null
  return answer
}
// A mounted form follows its create while mounted. Returns the function that stops it (call it on unmount).
export function watchCreate<D>(form: CreateForm<D>, watcher: Watcher<D>): () => void {
  form.watchers.add(watcher)
  return () => { form.watchers.delete(watcher) }
}
// When the session ends: no key, form content or unclaimed answer (an agent token) outlives it.
export function forgetCreateForms() { forms.clear() }
// For tests: a predictable key maker.
export function setKeyMaker(fn: () => string) { make = fn; forms.clear() }

// The refusals that mean the key has done its work: the same key would only be refused again.
const SPENT = new Set(['request_key_reused', 'duplicate_request'])
export const keySpent = (error: unknown) =>
  error instanceof ApiError && error.status === 409 && error.code === 'conflict' && SPENT.has(error.reason ?? '')
// Sent nothing because the form's earlier create is still in flight.
export const IN_FLIGHT = 'create_in_flight'

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)

// Wraps one keyed create for the store's `run`. `build` turns the draft into the request body; when the same draft
// is unresolved, the body sent then is sent again instead (an agent's expiry is computed once). `onSpent` lets the
// page react to a spent key (reload its list).
export function keyedCreate<D, T>(form: CreateForm<D>, draft: D, build: (draft: D) => unknown, send: (body: unknown, key: string) => Promise<T>,
  onSpent?: (error: ApiError) => void): () => Promise<T> {
  return async () => {
    if (form.inFlight) throw new ApiError(0, IN_FLIGHT)
    const key = form.key.current
    const sentDraft = structuredClone(draft)
    const body = form.unresolved && same(form.unresolved.draft, draft) ? form.unresolved.body : build(draft)
    const flight = (on: boolean) => { form.inFlight = on; for (const w of form.watchers) w.flight?.(on) }
    const settle = () => { if (form.key.current === key) { form.key.renew(); form.unresolved = null; form.refill = null } }
    flight(true)
    try {
      const result = await send(body, key)
      settle()
      flight(false)
      const receivers = [...form.watchers].filter(w => w.confirmed)
      if (receivers.length) for (const w of receivers) w.confirmed!(sentDraft, result)
      else form.unclaimed = {draft: sentDraft, result}
      return result
    } catch (error) {
      if (keySpent(error)) { settle(); onSpent?.(error as ApiError) }
      // Unknown outcome: keep what was sent, and offer it to the next mount of the form.
      else if (classify(error).kind === 'uncertain' && form.key.current === key) { form.unresolved = {draft: sentDraft, body}; form.refill = sentDraft }
      // A refusal means this request recorded nothing. An earlier unresolved one under the key is kept as it was.
      flight(false)
      throw error
    }
  }
}
