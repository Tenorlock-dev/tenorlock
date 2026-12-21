// The breakdown bar on Explain: owed, reserve and free, as shares of the observed balance. An illustration of
// figures the answer and the "How it adds up" table already state, never their source: the view hides it from
// assistive technology and it carries no number. Exact: the atomic integer strings become BigInt, every share is an
// integer in thousandths of the track, and nothing is parsed as a float.

type Row = Record<string, any>
export type SegmentKind = 'owed' | 'reserve' | 'proposal' | 'free'
export type Segment = { kind: SegmentKind, share: number, tiny: boolean }
// segments fill the track (their shares sum to exactly 1000). overflow is what the commitments, or the proposal,
// exceed the balance by, in thousandths of the track, drawn past its end and capped at a third; overflowTiny marks
// a positive excess under one thousandth, which is drawn at the minimum width rather than hidden.
export type Bar = { segments: Segment[], overflow: number, overflowTiny: boolean }

export const TRACK = 1000n
export const OVERFLOW_CAP = 333

const atomic = (v: unknown): bigint | null => typeof v === 'string' && /^(0|[1-9][0-9]*)$/.test(v) ? BigInt(v) : null

// Null whenever there is nothing exact to draw: an indeterminate or unavailable assessment, a missing or malformed
// amount, or a zero balance (no proportions exist). In those cases the view draws nothing, not even an empty track.
export function breakdownBar(a: Row): Bar | null {
  if (a.reliability !== 'determinate') return null
  const balance = atomic(a.balance), reserve = atomic(a.reserve)
  if (balance === null || reserve === null || balance === 0n || !Array.isArray(a.included)) return null
  let owed = 0n
  for (const o of a.included as Row[]) {
    const v = atomic(o.outstanding)
    if (v === null) return null
    owed += v
  }
  const proposal = a.proposal === null || a.proposal === undefined ? 0n : atomic(a.proposal)
  if (proposal === null) return null

  // Fill the track in order, each part clamped to what is left of it; whatever does not fit is the overflow.
  const parts: [SegmentKind, bigint][] = []
  let left = balance
  for (const [kind, amount] of [['owed', owed], ['reserve', reserve], ['proposal', proposal]] as [SegmentKind, bigint][]) {
    const inside = amount < left ? amount : left
    parts.push([kind, inside])
    left -= inside
  }
  parts.push(['free', left])
  const excess = owed + reserve + proposal - balance

  // Floor every share, then give the leftover thousandths to the largest remainders (ties in segment order).
  // The parts sum to the balance, so the floors fall short of 1000 by less than one per non-zero remainder.
  const shares = parts.map(([, v]) => (v * TRACK) / balance)
  const remainders = parts.map(([, v]) => (v * TRACK) % balance)
  let missing = Number(TRACK - shares.reduce((s, x) => s + x, 0n))
  const order = parts.map((_, i) => i).sort((i, j) => remainders[i] === remainders[j] ? i - j : remainders[j] > remainders[i] ? 1 : -1)
  for (const i of order) { if (missing === 0) break; if (remainders[i] > 0n) { shares[i] += 1n; missing -= 1 } }

  const segments = parts.flatMap(([kind, v], i) => v === 0n ? [] : [{kind, share: Number(shares[i]), tiny: shares[i] === 0n}])
  let overflow = 0
  if (excess > 0n) {
    const share = (excess * TRACK) / balance
    overflow = share > BigInt(OVERFLOW_CAP) ? OVERFLOW_CAP : Number(share)
  }
  return {segments, overflow, overflowTiny: excess > 0n && overflow === 0}
}

// CSS widths, made from the integers only at the end. A non-zero segment under one thousandth is drawn 2 px wide
// so it is not hidden, and the largest segment gives up that room.
const percent = (thousandths: number) => `${Math.floor(thousandths / 10)}.${thousandths % 10}%`
export const MIN_PX = 2
export function segmentWidths(bar: Bar): string[] {
  const tiny = bar.segments.filter(s => s.tiny).length
  const largest = bar.segments.reduce((best, s, i) => s.share > bar.segments[best].share ? i : best, 0)
  return bar.segments.map((s, i) => s.tiny ? `${MIN_PX}px`
    : i === largest && tiny ? `calc(${percent(s.share)} - ${tiny * MIN_PX}px)` : percent(s.share))
}
// The overflow's width, as a share of the track it is drawn after; a tiny one gets the same minimum as a segment.
export const overflowWidth = (bar: Bar) => bar.overflowTiny ? `${MIN_PX}px` : percent(bar.overflow)
