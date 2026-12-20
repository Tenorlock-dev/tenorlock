// Shares identical GET reads that are in flight at the same moment, so two parts of a page asking for the same
// route at once (the setup checklist, the attention summary, a page's own list) cause one request. Reads match on
// method plus full path and query. Nothing is kept after a read settles, on success or failure: the next read goes
// to the server again. Every caller waiting on a read gets the same answer or the same failure; nothing is retried.
// Everything in flight is forgotten on any 401 and on sign-out (`clear`), so no answer crosses sessions.
// No storage, no timer.
export function coalesce(get: <T>(path: string) => Promise<T>) {
  const inflight = new Map<string, Promise<unknown>>()
  function shared<T>(path: string): Promise<T> {
    const key = 'GET ' + path
    const pending = inflight.get(key)
    if (pending) return pending as Promise<T>
    const request: Promise<T> = get<T>(path).then(value => value, error => {
      if ((error as {status?: number} | null)?.status === 401) inflight.clear()
      throw error
    }).finally(() => { if (inflight.get(key) === request) inflight.delete(key) })
    inflight.set(key, request)
    return request
  }
  shared.clear = () => inflight.clear()
  return shared
}
