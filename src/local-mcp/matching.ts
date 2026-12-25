// Which recorded payment may be which transfer out of the wallet. Pure: it gets two lists and says what fits. It decides nothing and
// changes nothing. Amounts have to be equal to the last digit; days may differ by one, because a day begins at another time elsewhere.
//
// Equal amounts come first. Only what has no equal on the other side is tried as a sum of several payments. That a sum of payments which
// have their own transfer would fit as well is common when there are many payments, so it is a remark (`sums`) and changes no list.
//
//   suggested   one transfer that can only be this payment, or exactly these payments together
//   several     more than one way fits, so only the user can say
//   not_found   no transfer in the blocks that were read. That is no statement about whether it was paid
//   unrecorded  a transfer that no recorded payment explains
//   sums        a transfer that is named above, and other payments that are as much together. more: true if there are more such ways.
//               might: every payment that is in one of them
//   untried     transfers with too many payments to try all sums, so there is no such remark
//   parts       a payment that is as large as several transfers together
//   undecided   there are too many ways to try all of them, so nothing is said about these transfers and payments
const DAY_MS = 86_400_000, WEEK_MS = 7 * DAY_MS
const MOST_STEPS = 200_000, MOST_WORK = 2_000_000  // sums tried for one transfer, and for one comparison
export type Paid = {id: string, amount: string, paid_at: string | null, created_at: string}
export type Left = {id: string, time: string, left: string}               // left: what no confirmed payment has used yet
// The time that was read completely, and the blocks in it whose list of transfers may have been cut by the endpoint.
export type Range = {from: string, to: string, gaps?: readonly string[]}
export type Matching = {
  suggested: {transfer: string, payments: string[], whole_time_read: boolean}[], several: {transfers: string[], payments: string[]}[],
  not_found: {payment: string, whole_time_read: boolean}[], unrecorded: string[], parts: {payment: string, transfers: string[]}[],
  undecided: {transfers: string[], payments: string[]}[], sums: {transfer: string, payments: string[], more: boolean, might: string[]}[], untried: string[]
}

// When a payment may have been made: `day` as it was stated, `wide` with a day before and after. Without a date: the week before it was told.
export function timesOf(p: Paid) {
  const told = Date.parse(p.created_at)
  if (p.paid_at === null) return {day: [told - WEEK_MS, told] as const, wide: [told - WEEK_MS, told + DAY_MS] as const}
  const start = Date.parse(p.paid_at.slice(0, 10) + 'T00:00:00Z'), end = start + DAY_MS - 1000
  return {day: [start, Math.min(end, Math.max(told, start))] as const, wide: [start - DAY_MS, end + DAY_MS] as const}
}

// Which of these amounts can be part of `sum` together with at least one other. Nothing is left out: every one that is in some way to reach
// it is named, and `one` is one of the ways, with the largest amounts. ways: 0 to 3, where 3 is for more than two. null: there are too many ways to try all, so nothing is said.
// `list` never holds the whole sum by itself. For each place in the list: what can be reached before it, and what after it.
type Work = {left: number}
type Parts = {ways: 0 | 1 | 2 | 3, ids: string[], one: string[]}
function partsOf(sum: bigint, items: {id: string, amount: bigint}[], work: Work): Parts | null {
  const list = [...items].sort((a, b) => a.amount < b.amount ? -1 : a.amount > b.amount ? 1 : 0)
  if (list.reduce((a, x) => a + x.amount, 0n) < sum) return {ways: 0, ids: [], one: []}
  let steps = MOST_STEPS
  const reach = (items: {amount: bigint}[]) => {
    let now = new Map<bigint, number>([[0n, 1]]); const all = [now]
    for (const {amount} of items) {
      const next = new Map<bigint, number>()
      const add = (to: bigint, n: number) => { if (to <= sum) next.set(to, Math.min(3, (next.get(to) ?? 0) + n)) }
      for (const [at, n] of now) { add(at, n); add(at + amount, n) }
      steps -= now.size; work.left -= now.size
      if (steps < 0 || work.left < 0) return null
      all.push(now = next)
    }
    return all
  }
  const before = reach(list), after = before && reach([...list].reverse())
  if (!before || !after) return null
  const ways = (before[list.length].get(sum) ?? 0) as Parts['ways'], one: string[] = []
  if (ways) for (let i = list.length - 1, at = sum; i >= 0; i--) if (before[i].has(at - list[i].amount)) { one.push(list[i].id); at -= list[i].amount }
  const some = new Set(!ways ? [] : list.filter((x, i) => [...before[i].keys()].some(at => after[list.length - 1 - i].has(sum - at - x.amount))).map(x => x.id))
  return {ways, one, ids: items.filter(x => some.has(x.id)).map(x => x.id)}
}

// Transfers with the payments that fit them. Everything that hangs together, also through a third one, is one group.
function groups(fits: ReadonlyMap<string, string[]>): {transfers: string[], payments: string[]}[] {
  const list: {transfers: string[], payments: string[]}[] = []
  for (const [transfer, payments] of fits) {
    if (!payments.length) continue
    const touching = list.filter(g => g.payments.some(p => payments.includes(p)))
    for (const g of touching) list.splice(list.indexOf(g), 1)
    list.push({transfers: [...touching.flatMap(g => g.transfers), transfer], payments: [...new Set([...touching.flatMap(g => g.payments), ...payments])]})
  }
  return list
}

export function matchPayments(payments: readonly Paid[], transfers: readonly Left[], read: Range): Matching {
  const out: Matching = {suggested: [], several: [], not_found: [], unrecorded: [], parts: [], undecided: [], sums: [], untried: []}, [from, to] = [Date.parse(read.from), Date.parse(read.to)], gaps = (read.gaps ?? []).map(g => Date.parse(g))
  const times = new Map(payments.map(p => [p.id, timesOf(p)])), near = (p: Paid, t: Left) => { const [a, b] = times.get(p.id)!.wide, at = Date.parse(t.time); return at >= a && at <= b }
  // Whether the whole time was read in which these payments may have been made. If not, another transfer may fit as well.
  const covers = (ids: string[]) => ids.every(id => { const {day} = times.get(id)!; return day[0] >= from && day[1] <= to && !gaps.some(g => g >= day[0] && g <= day[1]) })
  const work: Work = {left: MOST_WORK}
  const free = transfers.filter(t => t.left !== '0'), done = new Set<string>()

  const smaller = (t: Left, but: ReadonlySet<string>) => payments.filter(p => !but.has(p.id) && near(p, t) && BigInt(p.amount) < BigInt(t.left)).map(p => ({id: p.id, amount: BigInt(p.amount)}))
  const suggest = (transfer: string, ids: string[]) => out.suggested.push({transfer, payments: ids, whole_time_read: covers(ids)}), name = (g: {transfers: string[], payments: string[]}) => { for (const id of [...g.transfers, ...g.payments]) done.add(id) }

  // ---- The same amount. If one transfer and one payment fit only each other, that is a suggestion.
  for (const g of groups(new Map(free.map(t => [t.id, payments.filter(p => p.amount === t.left && near(p, t)).map(p => p.id)])))) {
    if (g.transfers.length === 1 && g.payments.length === 1) suggest(g.transfers[0], g.payments); else out.several.push(g)
    name(g)
  }
  // ---- Several of the payments that are left, for a transfer that is left.
  const own = new Set(done), sums = new Map(free.filter(t => !done.has(t.id)).map(t => { const list = smaller(t, own); return [t.id, partsOf(BigInt(t.left), list, work) ?? {ways: null, ids: list.map(x => x.id)}] }))
  for (const g of groups(new Map([...sums].map(([id, x]) => [id, x.ids])))) {
    if (g.transfers.some(id => sums.get(id)!.ways === null)) out.undecided.push(g)
    else if (g.transfers.length === 1 && sums.get(g.transfers[0])!.ways === 1) suggest(g.transfers[0], g.payments); else out.several.push(g)
    name(g)
  }

  // ---- What is left on either side.
  const alone = free.filter(t => !done.has(t.id)), open = new Map<string, string[]>(), rest: {payment: string, whole_time_read: boolean}[] = []
  for (const p of payments) {
    const named = done.has(p.id), {day, wide} = times.get(p.id)!
    if (wide[1] < from || wide[0] > to) continue                               // another time than the one that was asked about
    const list = alone.filter(t => near(p, t) && BigInt(t.left) < BigInt(p.amount)).map(t => ({id: t.id, amount: BigInt(t.left)})), pieces = partsOf(BigInt(p.amount), list, work)
    if (named) { if (pieces?.ways === 1) out.parts.push({payment: p.id, transfers: pieces.ids}); continue }      // the same amount was named, and this fits as well
    if (!pieces) { open.set(p.id, list.map(x => x.id)); continue }
    if (pieces.ways === 1) out.parts.push({payment: p.id, transfers: pieces.ids})
    if (day[1] < from || day[0] > to) continue
    rest.push({payment: p.id, whole_time_read: covers([p.id])})
  }
  // Too many transfers that one payment may have been made in: nothing is said about any of them.
  for (const g of groups(open)) { out.undecided.push({transfers: g.payments, payments: g.transfers}); for (const id of g.payments) done.add(id) }
  // ---- The remarks: other payments that are as much together, also those with a transfer of their own. First for what is not explained.
  const told = new Map(out.suggested.map(x => [x.transfer, x.payments])), skip = new Set(out.undecided.flatMap(g => g.transfers).concat(out.several.flatMap(g => g.transfers).filter(id => sums.has(id))))
  for (const t of [...free].sort((a, b) => Number(done.has(a.id)) - Number(done.has(b.id)))) {
    if (skip.has(t.id)) continue
    const found = partsOf(BigInt(t.left), smaller(t, new Set()), work), mine = told.get(t.id) ?? []
    if (!found) { out.untried.push(t.id); continue }
    // A sum that is itself the suggestion is no other way. Without one of its payments, only the others are found.
    const others = mine.length < 2 ? [found] : found.ways < 2 ? [] : mine.map(id => partsOf(BigInt(t.left), smaller(t, new Set([id])), work)), other = others.find(x => x?.ways)
    if (other) out.sums.push({transfer: t.id, payments: other.one, more: found.ways > (mine.length < 2 ? 1 : 2), might: found.ids})
    else if (others.includes(null)) out.untried.push(t.id)
  }
  out.not_found = rest
  out.unrecorded = alone.filter(t => !done.has(t.id)).map(t => t.id)
  return out
}
