// Human-readable dates, codes and labels for the dashboard. Presentation only: every value shown comes from the
// API unchanged; this file decides only how it is written. Dates stay in UTC and say so, because due dates and
// observations are UTC in the register. A missing value is written as missing, never as a default.
// No Vue import, so the dependency-free tests can run it.

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const ISO = /^([0-9]{4})-([0-9]{2})-([0-9]{2})(?:T([0-9]{2}):([0-9]{2})(?::([0-9]{2}))?(?:\.[0-9]+)?Z)?$/

// "2026-12-20T10:08:59Z" -> "20 Dec 2026, 10:08 UTC". Anything unexpected is shown as it came, never guessed.
export function formatInstant(value: string | null | undefined, missing = 'Never'): string {
  if (value === null || value === undefined || value === '') return missing
  const m = ISO.exec(value)
  if (!m) return value
  const date = `${Number(m[3])} ${MONTHS[Number(m[2]) - 1]} ${m[1]}`
  return m[4] === undefined ? date : `${date}, ${m[4]}:${m[5]} UTC`
}

// A due date stored as the end of a UTC day ("…T23:59:59Z", what a date-only entry becomes) reads as that day.
export function formatDue(value: string | null | undefined): string {
  if (value === null || value === undefined || value === '') return 'No due date'
  return /T23:59:59Z$/.test(value) ? formatInstant(value.slice(0, 10)) + ' (end of day, UTC)' : formatInstant(value)
}
// The date part for a date input, so an edit form starts from the stored day.
export const dueDay = (value: string | null | undefined) => typeof value === 'string' && /^[0-9]{4}-[0-9]{2}-[0-9]{2}/.test(value) ? value.slice(0, 10) : ''

const CODES: Record<string, Record<string, string>> = {
  category: {debt: 'Debt', promise: 'Promise'},
  funding: {unfunded: 'Unfunded', partially_funded: 'Partly funded in escrow', escrow_funded: 'Fully funded in escrow'},
  status: {open: 'Open', settled: 'Settled', cancelled: 'Cancelled'},
  batch: {previewed: 'Not applied yet', applied: 'Applied', discarded: 'Discarded', expired: 'Preview expired'},
  action: {create: 'New', update: 'Update', unchanged: 'No change', conflict: 'Needs a decision', reject: 'Rejected', missing: 'Not in this file'},
  freshness: {current: 'Current', aging: 'Aging', stale: 'Stale', future: 'Ahead of the clock', unknown: 'Unknown'},
  finality: {final: 'Final', posted: 'Posted', soft: 'Soft', unknown: 'Unknown'},
  excluded: {escrow_funded: 'funded in escrow', settled: 'settled', cancelled: 'cancelled'}
}
// One code in plain words. An unknown code is shown as it came, with underscores as spaces.
export function codeText(kind: keyof typeof CODES, code: string | null | undefined): string {
  if (code === null || code === undefined) return 'Unknown'
  return CODES[kind]?.[code] ?? code.replaceAll('_', ' ')
}

// An observation's age in readable units: "45 s", "9 min 23 s", "2 h 5 min", "3 d 4 h". Seconds are kept below an
// hour, where the freshness limits sit (60 s and 15 minutes), so an age never reads as on the other side of one.
// The value is the API's whole number of seconds, written as it is: nothing is rounded up, and a missing age is
// written as missing. A negative age (an observation ahead of this server's clock) says so.
export function durationText(seconds: number | null | undefined, missing = 'unknown'): string {
  if (seconds === null || seconds === undefined || !Number.isInteger(seconds)) return missing
  if (seconds < 0) return `${-seconds} s ahead of the clock`
  if (seconds < 60) return `${seconds} s`
  const m = Math.floor(seconds / 60), h = Math.floor(m / 60), d = Math.floor(h / 24)
  if (d) return `${d} d ${h % 24} h`
  if (h) return `${h} h ${m % 60} min`
  return seconds % 60 ? `${m} min ${seconds % 60} s` : `${m} min`
}

export const assetSymbol = (assetId: string) => assetId.endsWith('slip44:60') ? 'ETH' : 'USDG'

// Where an obligation came from: entered in the dashboard, or an import source with the file's own ID.
export const sourceText = (sourceNs: string | null | undefined, sourceId: string | null | undefined) =>
  !sourceNs || sourceNs === 'manual' ? 'Entered here' : `Import ${sourceNs}, ID ${sourceId ?? 'unknown'}`
