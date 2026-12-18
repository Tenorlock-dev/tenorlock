// Synthetic asset. 1 DEMO = 1,000,000 atomic units. Never use floating point.
export function units(value: unknown): bigint {
  if (typeof value !== 'string' || !/^(0|[1-9][0-9]{0,35})$/.test(value))
    throw new Error('Invalid atomic amount')
  return BigInt(value)
}
export function assess(balance: string, reserve: string, outstanding: string[], proposal: string) {
  const committed = outstanding.reduce((sum, item) => sum + units(item), 0n)
  const available = units(balance) - units(reserve) - committed
  const after = available - units(proposal)
  return {
    balance, reserve, proposal, committed: String(committed),
    available: String(available), after: String(after),
    shortfall: String(after < 0n ? -after : 0n), fits: after >= 0n
  }
}

// Exact atomic-to-human formatting: formatUnits('-50000000', 6) === '-50'. No rounding, no separators.
export function formatUnits(value: string, decimals: number): string {
  if (!/^-?(0|[1-9][0-9]*)$/.test(value) || value === '-0' || !Number.isInteger(decimals) || decimals < 0 || decimals > 77)
    throw new Error('Invalid amount or scale')
  const negative = value.startsWith('-')
  const digits = (negative ? value.slice(1) : value).padStart(decimals + 1, '0')
  const whole = digits.slice(0, digits.length - decimals)
  const fraction = digits.slice(digits.length - decimals).replace(/0+$/, '')
  return (negative ? '-' : '') + whole + (fraction ? '.' + fraction : '')
}

// Schedule projection (ROADMAP milestone 1). Pure: the caller supplies the clock.
const DAY_MS = 86_400_000
export const SCHEDULE_WINDOWS: readonly number[] = [1, 7, 30]

// Parses exactly YYYY-MM-DDTHH:MM:SSZ and rejects impossible dates such as 2026-02-30.
export function utcInstant(value: unknown): number {
  if (typeof value !== 'string' || !/^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}Z$/.test(value))
    throw new Error('Invalid UTC timestamp')
  const ms = Date.parse(value)
  if (!Number.isFinite(ms) || new Date(ms).toISOString() !== value.slice(0, 19) + '.000Z')
    throw new Error('Invalid UTC timestamp')
  return ms
}
const utcString = (ms: number) => new Date(ms).toISOString().slice(0, 19) + 'Z'

// An open obligation without a due date makes the whole schedule unanswerable. Never guess a date.
export class IncompleteScheduleError extends Error {
  ids: string[]
  constructor(ids: string[]) {
    super('Open obligations without a due date: ' + ids.join(', '))
    this.ids = ids
  }
}

export type ScheduleGroup = 'overdue' | 'dueWithinWindow' | 'dueLater'
export type DatedObligation = { id: string, amount: string, dueAt: string | null }

// Past due is strictly before asOf. The window [asOf, asOf + days] includes both ends.
// A due date never removes an obligation: overdue amounts keep counting in full. No income is assumed.
export function projectSchedule<T extends DatedObligation>(
  balance: string, reserve: string, rows: T[], asOf: string, days: number
) {
  if (!SCHEDULE_WINDOWS.includes(days)) throw new Error('Invalid schedule window')
  const start = utcInstant(asOf)
  const end = start + days * DAY_MS
  const missing = rows.filter(row => row.dueAt === null || row.dueAt === undefined).map(row => row.id)
  if (missing.length) throw new IncompleteScheduleError(missing)
  const totals: Record<ScheduleGroup, bigint> = { overdue: 0n, dueWithinWindow: 0n, dueLater: 0n }
  let committed = 0n
  const grouped = rows.map(row => {
    const due = utcInstant(row.dueAt)
    const group: ScheduleGroup = due < start ? 'overdue' : due <= end ? 'dueWithinWindow' : 'dueLater'
    const amount = units(row.amount)
    totals[group] += amount
    committed += amount
    return { ...row, group }
  })
  if (totals.overdue + totals.dueWithinWindow + totals.dueLater !== committed)
    throw new Error('Schedule does not reconcile')
  return {
    asOf, cutoff: utcString(end), days, balance, reserve, committed: String(committed),
    overdue: String(totals.overdue), dueWithinWindow: String(totals.dueWithinWindow),
    dueLater: String(totals.dueLater), nearTerm: String(totals.overdue + totals.dueWithinWindow),
    unallocatedAfterAll: String(units(balance) - units(reserve) - committed),
    obligations: grouped
  }
}
