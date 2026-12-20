// What needs attention when an operator comes back: overdue and upcoming obligations, balances that are missing or
// could not be read, import work left open and the register review. Presentation only. Every financial judgement
// comes from the API: due groups from the schedule route (overdue is strictly before its as_of, the window includes
// both ends, only open obligations that are not fully escrow-funded count), freshness and observation status from
// the coverage report. This file counts and words what those reports say. Its one rule of its own is the register
// review reminder below, which is a maintenance prompt only: it changes no figure, reliability, coverage conclusion,
// agent permission or assessment. Data that could not be read is reported as such, never as nothing to do.
// No Vue import, so the dependency-free tests can run it.
import { show } from './amounts.ts'
import { formatInstant, formatDue, assetSymbol } from './display.ts'
import { observationText } from './onboarding.ts'

type Row = Record<string, any>
// The upcoming window, in days. One of the schedule route's own windows (1, 7 or 30).
export const UPCOMING_DAYS = 7
// The register review reminder for the pilot: a review older than this many days, compared on the server's own
// as_of, becomes a maintenance item. A reminder only; nothing else depends on it.
export const REVIEW_REMINDER_DAYS = 7
// The pages that show the summary. Elsewhere it is not shown and reads nothing.
export const SUMMARY_VIEWS = ['explain', 'obligations']
// Moving between pages reuses the last complete summary for this long, in memory only, so going back and forth
// does not repeat the same reads. A confirmed change always reads again, and so does a summary with anything that
// could not be checked. The request limit (60 a minute per workspace in the pilot) is why.
export const REUSE_MS = 30000
export function needsRead(s: {shown: boolean, changed: boolean, complete: boolean, ageMs: number}): boolean {
  return s.shown && (s.changed || !s.complete || !(s.ageMs >= 0 && s.ageMs < REUSE_MS))
}

export type Pair = {walletId: string, assetId: string}
export type AttentionInput = {
  wallets: {id: string, label: string}[] | null,   // active wallets; null when they could not be determined
  coverage: Row | null,                            // GET /api/v1/coverage, or null when it could not be read
  schedules: {walletId: string, assetId: string, result: Row | null}[],   // GET /api/v1/schedule per pair; null = not read
  idle?: Pair[]                                    // pairs the obligations list shows with no open obligation (not read)
}
// todo: a maintenance step for the operator. unchecked: could not be checked. upcoming: commitments coming due.
// info: for information only.
export type Group = 'todo' | 'unchecked' | 'upcoming' | 'info'
export type AttentionItem = {id: string, group: Group, title: string, lines: string[], href: string | null, action: string | null}
export type Attention = {items: AttentionItem[], counted: number, clear: string[], headline: string}
export const GROUP_TITLES: Record<Group, string> = {todo: 'To do', unchecked: 'Could not be checked', upcoming: 'Coming up', info: 'For information'}

const plural = (n: number, one: string, many = one + 's') => `${n} ${n === 1 ? one : many}`
const same = (a: Pair, b: {wallet_id?: string, walletId?: string, asset_id?: string, assetId?: string}) =>
  a.walletId === (b.walletId ?? b.wallet_id) && a.assetId === (b.assetId ?? b.asset_id)

// The wallet and asset pairs: every active wallet with every asset the coverage report lists for it; without a
// report, every active wallet with both supported assets.
export function schedulePairs(wallets: {id: string}[], coverage: Row | null, assets: string[]): Pair[] {
  if (coverage) return (coverage.freshness as Row[]).filter(f => wallets.some(w => w.id === f.wallet_id)).map(f => ({walletId: f.wallet_id, assetId: f.asset_id}))
  return wallets.flatMap(w => assets.map(assetId => ({walletId: w.id, assetId})))
}

// Reads what the summary needs with as few requests as the existing routes allow:
//   1. the coverage report and the obligations list, together (pages showing the summary read both anyway, so an
//      identical read in flight is shared by the caller's `get`);
//   2. the schedule only for pairs with an open obligation in that list. A pair with none cannot have anything due.
// Active wallets come from the coverage report, labels from `known` (the wallet list the dashboard already holds).
// If the coverage report fails, `known` gives the pairs. If the obligations list fails, no schedule is read: every
// pair is reported as could not be checked, rather than sending 2 reads per wallet when requests are already failing
// (for example under the rate limit).
export async function loadAttention(get: <T>(path: string) => Promise<T>, known: {id: string, label: string, archived_at?: string | null}[],
                                    assets: string[]): Promise<AttentionInput> {
  const [coverage, obligations] = await Promise.all([
    get<Row>('/api/v1/coverage').catch(() => null),
    get<{obligations: Row[]}>('/api/v1/obligations').then(r => r.obligations, () => null)])
  const label = (id: string) => known.find(w => w.id === id)?.label ?? id
  const fromKnown = known.filter(w => !w.archived_at).map(w => ({id: w.id, label: w.label}))
  const wallets = coverage ? [...new Set((coverage.freshness as Row[]).map(f => f.wallet_id as string))].map(id => ({id, label: label(id)}))
    : fromKnown.length ? fromKnown : null
  if (!wallets) return {wallets: null, coverage, schedules: []}
  const pairs = schedulePairs(wallets, coverage, assets)
  const open = obligations ? obligations.filter(o => o.status === 'open') : null
  if (!open) return {wallets, coverage, schedules: pairs.map(p => ({...p, result: null})), idle: []}
  const wanted = pairs.filter(p => open.some(o => same(p, o)))
  const idle = pairs.filter(p => !open.some(o => same(p, o)))
  const schedules = await Promise.all(wanted.map(p =>
    get<Row>(`/api/v1/schedule?wallet=${encodeURIComponent(p.walletId)}&asset=${encodeURIComponent(p.assetId)}&days=${UPCOMING_DAYS}`)
      .then(result => ({...p, result}), () => ({...p, result: null}))))
  return {wallets, coverage, schedules, idle}
}

export function attention(input: AttentionInput): Attention | null {
  if (input.wallets === null) return finish([{id: 'wallets_unavailable', group: 'unchecked', title: 'Wallets could not be read',
    lines: ['Nothing can be checked until the wallet list loads. It is not assumed that nothing needs attention.'], href: '#wallets', action: 'Open wallets'}], [])
  if (!input.wallets.length) return null   // an empty workspace: the setup checklist is the guidance
  const wallets = input.wallets
  const idle = input.idle ?? []
  const label = (id: string) => wallets.find(w => w.id === id)?.label ?? id
  const where = (walletId: string, assetId: string) => `${label(walletId)} (${assetSymbol(assetId)})`
  const items: AttentionItem[] = []
  const clear: string[] = []

  // Obligations, from the schedule route.
  const read = input.schedules.filter(s => s.result)
  const missing = input.schedules.filter(s => !s.result)
  const rowsIn = (s: AttentionInput['schedules'][number], group: string) => (s.result!.rows as Row[]).filter(r => r.group === group)
  const overdue = read.filter(s => rowsIn(s, 'overdue').length)
  const upcoming = read.filter(s => rowsIn(s, 'due_within_window').length)
  if (overdue.length) {
    const n = overdue.reduce((t, s) => t + rowsIn(s, 'overdue').length, 0)
    items.push({id: 'overdue', group: 'todo', title: `${plural(n, 'obligation')} past due`,
      lines: overdue.map(s => {
        const rows = rowsIn(s, 'overdue')
        return `${where(s.walletId, s.assetId)}: ${plural(rows.length, 'obligation')}, ${show(s.result!.overdue, s.assetId)} outstanding, the oldest due ${formatDue(rows[0].due_at)}.`
      }).concat('Past-due amounts still count in full. Settle, cancel or correct each one under Obligations.'),
      href: '#obligations', action: 'Review obligations'})
  }
  if (missing.length) {
    items.push({id: 'obligations_unavailable', group: 'unchecked', title: 'Obligation due dates could not be read',
      lines: missing.map(s => `${where(s.walletId, s.assetId)}: unavailable. It is not counted as nothing due.`)
        .concat('This can also mean an open obligation has no due date. Check Obligations, or reload the page to try again.'),
      href: '#obligations', action: 'Open obligations'})
  }
  if (upcoming.length) {
    const n = upcoming.reduce((t, s) => t + rowsIn(s, 'due_within_window').length, 0)
    items.push({id: 'upcoming', group: 'upcoming', title: `${plural(n, 'obligation')} due in the next ${UPCOMING_DAYS} days`,
      lines: upcoming.map(s => {
        const rows = rowsIn(s, 'due_within_window')
        return `${where(s.walletId, s.assetId)}: ${plural(rows.length, 'obligation')}, ${show(s.result!.due_within_window, s.assetId)}, the next due ${formatDue(rows[0].due_at)}.`
      }).concat(`The window runs to ${formatInstant(upcoming[0].result!.cutoff)}.`),
      href: '#obligations', action: 'Review obligations'})
  }
  if (!missing.length) {
    if (!overdue.length) clear.push('No obligation is past due.')
    if (!upcoming.length) clear.push(`No obligation is due in the next ${UPCOMING_DAYS} days.`)
  }

  // Balances and import work, from the coverage report.
  const c = input.coverage
  if (!c) {
    items.push({id: 'coverage_unavailable', group: 'unchecked', title: 'Balances, imports and the register review could not be checked',
      lines: ['The coverage report could not be read, so balance states, previews, conflicts and the review date are unknown. None of them is assumed fine.'],
      href: '#coverage', action: 'Open coverage'})
  } else {
    const active = (c.freshness as Row[]).filter(f => wallets.some(w => w.id === f.wallet_id))
    // A balance problem matters where obligations are due from it, or where that is unknown.
    const owes = (f: Row) => {
      if (idle.some(p => same(p, f))) return false
      const s = input.schedules.find(x => same(x, f))
      return !s || !s.result || s.result.obligations !== '0'
    }
    const failed = active.filter(f => f.status !== 'ok' && f.status !== 'unknown')
    const never = active.filter(f => f.status === 'unknown')
    const stale = active.filter(f => f.status === 'ok' && f.freshness === 'stale')
    const ahead = active.filter(f => f.status === 'ok' && (f.freshness === 'future' || f.freshness === 'unknown'))
    const age = (f: Row) => f.observation_age_seconds === null ? 'age unknown' : ageText(f.observation_age_seconds)
    const note = (f: Row) => owes(f) ? '' : ' (no open obligations here)'
    // Failed, missing and unknown-age reads are a step to take where obligations depend on them; elsewhere, information.
    const genuine = (id: string, list: Row[], title: (n: number) => string, line: (f: Row) => string, explain: string) => {
      const due = list.filter(owes), rest = list.filter(f => !owes(f))
      if (due.length) items.push({id, group: 'todo', title: title(due.length), lines: due.map(f => `${where(f.wallet_id, f.asset_id)}: ${line(f)}.`).concat(explain),
        href: '#explain', action: 'Run an assessment in Explain'})
      if (rest.length) items.push({id: id + '_info', group: 'info', title: title(rest.length) + ' where nothing is owed',
        lines: rest.map(f => `${where(f.wallet_id, f.asset_id)}: ${line(f)}${note(f)}.`), href: null, action: null})
    }
    genuine('balance_failed', failed, n => `${plural(n, 'balance')} whose last read failed`, f => observationText(f.status),
      'A failed read leaves the balance unavailable, never zero, so an assessment of it is unavailable too. Running an assessment reads it again.')
    genuine('balance_never', never, n => `${plural(n, 'balance')} never observed`, () => 'no observation yet',
      'Until a balance is read it is unavailable, never zero, so an assessment of it is unavailable too. Running an assessment reads it.')
    genuine('balance_future', ahead, n => `${plural(n, 'balance')} of unknown age`, f => f.freshness === 'future' ? 'its block time is ahead of the clock' : 'no block time',
      'Its age cannot be worked out, so it is not treated as recent. Running an assessment reads it again.')
    // Ordinary staleness is information: an assessment reads the balance again when it needs to, and explains it.
    if (stale.length) items.push({id: 'balance_stale', group: 'info', title: `${plural(stale.length, 'balance')} last observed over 15 minutes ago`,
      lines: stale.map(f => `${where(f.wallet_id, f.asset_id)}: last observed ${age(f)} ago${note(f)}.`)
        .concat('This is normal between assessments. An assessment reads the balance again when it needs to and says so in its result; there is no need to refresh it otherwise.'),
      href: null, action: null})
    if (!failed.some(owes) && !never.some(owes) && !ahead.some(owes)) clear.push('Every balance that obligations depend on has been read.')

    if (c.pending_conflicts > 0) items.push({id: 'conflicts', group: 'todo', title: `${plural(c.pending_conflicts, 'import conflict')} waiting`,
      lines: ['An import preview disagrees with obligations already recorded. Nothing changes until you resolve it.'], href: '#imports', action: 'Resolve in Imports'})
    if (c.pending_previews > 0) items.push({id: 'previews', group: 'todo', title: `${plural(c.pending_previews, 'import preview')} not applied`,
      lines: ['Previewed obligations do not count until the batch is applied. A preview expires if left.'], href: '#imports', action: 'Open imports'})
    if (!(c.pending_conflicts > 0) && !(c.pending_previews > 0)) clear.push('No import is waiting to be applied.')

    const review = reviewReminder(c)
    if (review.due) items.push({id: 'review', group: 'todo', title: review.title, lines: [review.line], href: '#workspace', action: 'Review the register'})
    else if (review.clear) clear.push(review.clear)
    else if (review.title) items.push({id: 'review', group: 'info', title: review.title, lines: [review.line], href: '#workspace', action: 'Review the register'})
  }
  return finish(items, clear)
}

// The review reminder. The age is the server's as_of minus the stored review time, both UTC instants from the same
// coverage report; over REVIEW_REMINDER_DAYS (strictly) it is due. A register never reviewed is due once the
// workspace has records (manual obligations or an applied import); before that the setup checklist covers it.
export function reviewReminder(c: Row): {due: boolean, title: string, line: string, clear: string | null} {
  const reviewed = c.register_reviewed_at as string | null
  const hasRecords = (c.sources?.manual?.count ?? 0) > 0 || (c.sources?.imports ?? []).length > 0
  const how = 'Coverage is what you declare: only recorded obligations count. Check that every commitment is recorded, then mark the register reviewed under Workspace.'
  if (!reviewed) return hasRecords
    ? {due: true, title: 'Register never marked reviewed', line: `Records exist but the register has never been marked reviewed. ${how}`, clear: null}
    : {due: false, title: 'Register never marked reviewed', line: 'No obligations are recorded yet. The setup checklist covers this step.', clear: null}
  const ageMs = Date.parse(c.as_of) - Date.parse(reviewed)
  if (!Number.isFinite(ageMs)) return {due: false, title: '', line: '', clear: null}   // a date missing or unreadable: no reminder at all
  const days = Math.floor(ageMs / 86400000)
  const when = `${formatInstant(reviewed)} (${days === 0 ? 'today' : plural(days, 'day') + ' ago'})`
  return ageMs > REVIEW_REMINDER_DAYS * 86400000
    ? {due: true, title: 'Register review due', line: `Last marked reviewed ${when}; the pilot reminder is every ${REVIEW_REMINDER_DAYS} days. ${how}`, clear: null}
    : {due: false, title: '', line: '', clear: `Register reviewed within ${REVIEW_REMINDER_DAYS} days: last marked ${when}.`}
}

function finish(items: AttentionItem[], clear: string[]): Attention {
  const order: Group[] = ['todo', 'unchecked', 'upcoming', 'info']
  const ids = ['overdue', 'conflicts', 'previews', 'review', 'balance_failed', 'balance_never', 'balance_future',
    'wallets_unavailable', 'obligations_unavailable', 'coverage_unavailable', 'upcoming']
  const rank = (i: AttentionItem) => ids.indexOf(i.id) < 0 ? ids.length : ids.indexOf(i.id)
  items.sort((a, b) => order.indexOf(a.group) - order.indexOf(b.group) || rank(a) - rank(b))
  const n = (g: Group) => items.filter(i => i.group === g).length
  const todo = n('todo'), unchecked = n('unchecked'), upcoming = items.filter(i => i.group === 'upcoming')
  // Never "Nothing to do" while a part could not be checked.
  const parts = [todo ? `${todo} to do` : unchecked ? '' : 'Nothing to do', unchecked ? `${unchecked} could not be checked` : '',
    upcoming.length ? upcoming[0].title : ''].filter(Boolean)
  return {items, counted: todo + unchecked, clear, headline: parts.join(' · ')}
}

// 4000 -> "1 h 6 min". Whole units only; the exact seconds stay on the Coverage page.
export function ageText(seconds: number): string {
  if (seconds < 60) return `${seconds} s`
  const m = Math.floor(seconds / 60), h = Math.floor(m / 60), d = Math.floor(h / 24)
  if (d) return `${d} d ${h % 24} h`
  if (h) return `${h} h ${m % 60} min`
  return `${m} min`
}
