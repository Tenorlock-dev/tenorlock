// What a person with a calendar and a pocket calculator would write down for each day of an example in ninety-days.json. It uses nothing of
// src/, so the figures in that file do not come from the code they check. Whole amounts only, in the unit of the example.
const DAY = 86_400_000, at = d => Date.parse(d + 'T00:00:00Z'), day = t => new Date(t).toISOString().slice(0, 10)
const lastOf = (y, m) => [31, y % 4 === 0 && (y % 100 !== 0 || y % 400 === 0) ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][m - 1]
const due = (r, month) => { const [y, m] = month.split('-').map(Number); return `${month}-${String(Math.min(r.day, lastOf(y, m))).padStart(2, '0')}` }
const next = (month, n) => { let [y, m] = month.split('-').map(Number); while (n--) if (++m > 12) { m = 1; y++ } return `${y}-${String(m).padStart(2, '0')}` }

export function byHand(example, visits) {
  // A line for each month of each repeat, long enough for the period after the last day.
  const lines = example.repeats.flatMap(r => { const list = []; for (let month = r.first; month <= '2028-12' && (!r.last || month <= r.last); month = next(month, r.every_months)) list.push({repeat: r.name, month, due: due(r, month), from: day(at(due(r, month)) - r.days_before * DAY), owed: r.amount}); return list })
  for (const c of example.commitments) lines.push({repeat: null, name: c.name, due: c.due, from: '0000-00-00', owed: c.amount})
  let balance = example.balance, notYet = 0
  const days = []
  for (let t = at(example.from); t <= at(example.to); t += DAY) {
    const today = day(t), until = day(t + 31 * DAY)
    for (const v of visits.filter(v => v.on === today)) {
      if (v.pay) { const l = lines.find(l => (l.repeat ?? l.name) === v.pay && (l.month ?? null) === (v.month ?? null)); l.owed -= v.amount; notYet += v.amount }
      if (v.cancel) lines.find(l => l.repeat === v.cancel && l.month === v.month).owed = 0
      if (v.balance !== undefined) { balance = v.balance; notYet = 0 }          // the new balance has all payments up to then in it
    }
    const open = lines.filter(l => l.owed > 0), counted = open.filter(l => l.from <= today), coming = open.filter(l => l.from > today && l.due <= until).sort((a, b) => at(a.due) - at(b.due))
    const committed = counted.reduce((n, l) => n + l.owed, 0), available = balance - example.reserve - committed - notYet
    let left = available, short = left < 0 ? today : null
    for (const l of coming) { left -= l.owed; if (left < 0) short ??= l.due }
    days.push({on: today, committed, paid_not_in_balance: notYet, available, overdue: counted.filter(l => l.repeat && l.due < today).length,
      coming: coming.map(l => [l.repeat, l.month, l.owed, l.from]), outcome: left < 0 ? 'shortfall' : 'covered', left_at_end: left, first_short_on: short})
  }
  return days
}
