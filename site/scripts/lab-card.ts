// The compact live lab card on Home. Progressive enhancement: the card renders static figures without
// JavaScript; this script reveals the form and checks amounts against GET /api/v1/demo, like the full lab.
import { parseAmount } from '../lib/amount.ts'
import { formatUnits } from '../lib/format.ts'

type Snapshot = {
  asset: string, decimals: number, balance: string, committed: string, reserve: string,
  available: string, after: string, shortfall: string, fits: boolean,
}
export type Outcome =
  | { kind: 'invalid', message: string }
  | { kind: 'unavailable', message: string }
  | { kind: 'result', message: string, data: Snapshot }

const isAtomic = (v: unknown) => typeof v === 'string' && /^-?(0|[1-9][0-9]*)$/.test(v)

/** Pure check: parse the amount, call the API, describe the result. Never turns a failure into zero. */
export async function evaluate(input: string, fetchFn: typeof fetch): Promise<Outcome> {
  const parsed = parseAmount(input)
  if (!parsed.ok) return {
    kind: 'invalid',
    message: parsed.reason === 'zero' ? 'Enter an amount above zero.' : 'Enter a positive number with up to six decimal places.',
  }
  try {
    const r = await fetchFn('/api/v1/demo?proposal=' + parsed.atomic)
    if (!r.ok) throw new Error('status ' + r.status)
    const d = await r.json() as Snapshot
    const fields = ['balance', 'committed', 'reserve', 'available', 'after', 'shortfall'] as const
    if (d.decimals !== 6 || typeof d.asset !== 'string' || typeof d.fits !== 'boolean' || !fields.every(f => isAtomic(d[f])))
      throw new Error('unexpected response')
    const message = d.fits
      ? `Fits this snapshot. ${formatUnits(d.after, d.decimals)} ${d.asset} would still be available.`
      : `Short by ${formatUnits(d.shortfall, d.decimals)} ${d.asset}.`
    return { kind: 'result', message, data: d }
  } catch {
    return { kind: 'unavailable', message: 'Snapshot unavailable. Try again.' }
  }
}

type Root = { querySelector(s: string): any, querySelectorAll(s: string): ArrayLike<any> }

/** Wire the card. Returns the check function so tests can await it. */
export function mount(root: Root | null, fetchFn: typeof fetch = fetch) {
  if (!root) return
  const form = root.querySelector('form'), input = root.querySelector('input'), output = root.querySelector('output')
  if (!form || !input || !output) return
  let revision = 0
  const check = async () => {
    const current = ++revision
    output.textContent = 'Checking…'
    const outcome = await evaluate(input.value, fetchFn)
    if (current !== revision) return // a newer check or edit superseded this one
    output.textContent = outcome.message
    if (outcome.kind === 'result')
      for (const el of Array.from(root.querySelectorAll('[data-field]')))
        el.textContent = formatUnits(outcome.data[el.dataset.field as keyof Snapshot] as string, outcome.data.decimals)
  }
  input.addEventListener('input', () => { revision++; output.textContent = '' })
  form.addEventListener('submit', (e: Event) => { e.preventDefault(); check() })
  form.hidden = false
  return check
}
