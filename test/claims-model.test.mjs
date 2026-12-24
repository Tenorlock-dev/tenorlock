// A second, independent calculation of the money rules, and a random walk that compares it with src/claims.ts after every step.
// The model keeps facts (what was promised, held, paid, undone and typed) and derives every figure from them. It never reads a row of the module.
// More steps: CLAIMS_STEPS=200000. One world again after a failure: CLAIMS_SEED=<the printed seed>.
import test from 'node:test'
import assert from 'node:assert/strict'
import * as claims from '../src/claims.ts'
import { world as workspace } from './fixtures/local-mcp/world.mjs'

const STEPS = Number(process.env.CLAIMS_STEPS ?? 28800), ONLY = process.env.CLAIMS_SEED ? Number(process.env.CLAIMS_SEED) : null
const WORLD = 100, TOP = 10n ** 36n, DAY = 86_400_000
const sum = list => list.reduce((a, b) => a + b, 0n)
const larger = (a, b) => a > b ? a : b, smaller = (a, b) => a < b ? a : b
const monthOf = at => at.slice(0, 7)
const iso = ms => new Date(ms).toISOString().slice(0, 19) + 'Z'
const judge = (low, high, want) => want <= low ? 'fits' : want <= high ? 'unclear' : 'does_not_fit'
const judged = (low, high, want) => ({verdict: judge(low, high, want), available: String(low), after: String(low - want), shortfall: String(larger(want - low, 0n)),
  available_at_most: String(high), after_at_most: String(high - want)})

// ---- The model ----
class Facts {
  constructor(units, budgets, at) {
    Object.assign(this, {units, budgets, readings: [], reserves: {}, bills: new Map(), holds: new Map(), pays: new Map(), clock: 0, last: at})
  }

  // Time on holds is one clock that only runs while the computer is seen running. A noticed restart adds nothing to it.
  noticed(at) { return at.boot_id !== this.last.boot_id || (at.boot_id === null && at.up_ms < this.last.up_ms) }
  clockAt(at) { return this.clock + (this.noticed(at) ? 0 : at.up_ms - this.last.up_ms) }
  tick(at) { this.clock = this.clockAt(at); this.last = at }
  during(at, look) { const before = this.clock; this.clock = this.clockAt(at); try { look() } finally { this.clock = before } }

  // A hold has no stored state: its state is what happened to it.
  state(id) {
    const h = this.holds.get(id)
    if (h.back) return 'released'
    if (this.madeFrom(id)) return 'converted'
    if ([...this.pays.values()].some(p => p.hold === id)) return 'settled'
    return h.start ? 'paying' : this.clock >= h.end ? 'expired' : 'active'
  }
  live(id) { return ['active', 'paying'].includes(this.state(id)) }
  madeFrom(hold) { return [...this.bills].find(([, b]) => b.from === hold)?.[0] ?? null }

  // What is owed is the full amount promised minus everything paid for it and not undone, never below zero. What was paid while the
  // promise was cancelled waits: it counts when the promise is opened again. Another amount for an open promise changes what was promised.
  // `part` is only how much of each payment counts, and is kept to compare it row by row: what is owed never comes from it.
  standing() { return [...this.pays.values()].filter(p => !p.undone) }
  taken(id) { return sum(this.standing().filter(p => p.bill === id).map(p => p.part)) }
  paidOn(id) { return sum(this.standing().filter(p => p.bill === id && !p.waits).map(p => p.amount)) }
  owed(id) { return larger(this.bills.get(id).face - this.paidOn(id), 0n) }
  // Something is owed again: the oldest payments that do not count fully take it over. Returns which ones.
  refill(id) {
    let left = this.bills.get(id).face - this.taken(id)
    const changed = []
    for (const [key, p] of [...this.pays].filter(([, p]) => p.bill === id && !p.undone).sort(([, a], [, b]) => a.at < b.at ? -1 : a.at > b.at ? 1 : 0)) {
      const more = smaller(left, p.amount - p.part)
      if (more > 0n) { p.part += more; left -= more; changed.push(key) }
    }
    return changed
  }
  status(id) { return this.bills.get(id).cancelled ? 'cancelled' : this.owed(id) ? 'open' : 'settled' }
  owing(id) { return this.status(id) === 'open' ? this.owed(id) : 0n }
  heldOn(id) { return sum([...this.holds].filter(([h, x]) => x.bill === id && this.live(h)).map(([, x]) => x.amount)) }
  // A promise and the holds on it overlap: together they weigh as much as the larger of the two.
  weight(id) { return larger(this.owing(id), this.heldOn(id)) }

  usable(account) { return this.readings.filter(r => r.account === account && r.amount !== null).at(-1) ?? null }
  money(account) {
    const mine = map => [...map].filter(([, x]) => x.account === account), balance = this.usable(account), reserve = this.reserves[account] ?? null
    const bills = mine(this.bills).map(([id]) => id), holds = mine(this.holds).filter(([id]) => this.live(id)), open = this.standing().filter(p => p.account === account && p.known !== 'yes')
    const committed = sum(bills.map(id => this.owing(id))), paid = sum(open.map(p => p.amount)), all = sum(holds.map(([, h]) => h.amount))
    const claimed = sum(bills.map(id => this.weight(id))) + sum(holds.filter(([, h]) => !h.bill).map(([, h]) => h.amount)) + paid
    // Nobody knows whether a balance typed after the start of a payment already contains it.
    const doubt = sum(holds.filter(([, h]) => h.start && (balance?.seq ?? 0) > h.start.after).map(([, h]) => h.amount)) + sum(open.filter(p => p.known === 'unknown').map(p => p.amount))
    const missing = [...(balance ? [] : ['balance']), ...(reserve === null ? ['reserve'] : [])], start = missing.length ? null : balance.amount - reserve
    return {balance, reserve, missing, committed, paid, held: claimed - committed - paid, doubt, low: start === null ? null : start - claimed, cash: start === null ? null : start - all - paid}
  }

  monthFor(budget, due) { return !budget ? null : this.budgets[budget].monthly ? due ? monthOf(due) : 'undated' : 'all' }
  spent(budget, month) {
    const inside = m => month === 'all' || m === 'undated' || m === month
    return sum([...this.bills].filter(([, b]) => b.budget === budget && inside(this.monthFor(budget, b.due))).map(([id]) => this.weight(id))) +
      sum([...this.holds].filter(([id, h]) => !h.bill && h.budget === budget && inside(h.month) && this.live(id)).map(([, h]) => h.amount)) +
      sum(this.standing().filter(p => p.budget === budget && inside(p.month)).map(p => p.amount))
  }
  // Without a date an amount counts in every month, so the fullest month decides.
  used(budget, month, now) {
    if (month !== 'undated') return this.spent(budget, month)
    const months = [monthOf(now), ...[...this.bills.values()].map(b => b.due && monthOf(b.due)), ...[...this.holds.values(), ...this.pays.values()].map(x => x.month)]
    return [...new Set(months.filter(m => /^\d{4}-/.test(m)))].map(m => this.spent(budget, m)).reduce(larger)
  }

  // Refusals: every reason that applies, with the rows it is about where the answer has to name them.
  amountNo(amount) { return amount === 0n ? {zero_amount: null} : amount >= TOP ? {amount_out_of_range: null} : {} }
  budgetNo(id, account) {
    const b = this.budgets[id]
    if (!id) return {}
    if (!b) return {not_found: null}
    return {...(b.closed && {budget_closed: null}), ...(b.unit !== this.units[account] && {mixed_units: null}), ...(b.account && b.account !== account && {other_account: null})}
  }
  billNo(id, account) {
    const b = this.bills.get(id)
    return !b ? {not_found: null} : {...(b.account !== account && {other_account: null}), ...(this.status(id) !== 'open' && {commitment_closed: null})}
  }

  check(q) {
    const {account_id: account, commitment_id: bill = null} = q, amount = BigInt(q.amount), budget = bill ? this.bills.get(bill)?.budget ?? null : q.budget_id ?? null
    const m = this.money(account), no = {...this.amountNo(amount), ...(bill ? {...this.billNo(bill, account), ...(q.budget_id && {budget_from_commitment: null})} : this.budgetNo(budget, account))}
    if (q.budget_only && !budget) no.budget_required = null
    if (q.budget_only && m.balance) no.balance_is_known = null
    if (Object.keys(no).length) return {no}
    const free = bill ? larger(this.owed(bill) - this.heldOn(bill), 0n) : 0n, extra = amount - smaller(amount, free), known = m.low !== null && !q.budget_only
    const account_ = known ? judged(m.low, m.low + m.doubt, extra) : null, cash = known && bill ? judged(m.cash, m.cash + m.doubt, amount) : null
    const period = !budget ? null : bill ? this.monthFor(budget, this.bills.get(bill).due) : this.monthFor(budget, q.due_at === undefined ? q.now : q.due_at)
    const used = budget ? this.used(budget, period, q.now) : 0n, left = budget ? this.budgets[budget].limit - used : 0n
    const votes = [...(cash ? [cash.verdict] : []), ...(account_ && extra ? [account_.verdict] : []), ...(budget && extra ? [judge(left, left, extra)] : []), ...(known || q.budget_only ? [] : ['unknown'])]
    const worst = ['does_not_fit', 'unknown', 'unclear', 'fits'].find(v => votes.includes(v))
    return {no, extra, period, budget, verdict: worst, open: worst === 'does_not_fit' && votes.includes('unknown'), missing: q.budget_only ? [] : m.missing, account: account_, cash,
      commitment: bill ? {id: bill, outstanding: String(this.owed(bill)), free: String(free), extra: String(extra)} : null,
      covers_all: account_ ? {fits: true, does_not_fit: false, unclear: null}[account_.verdict] : null,
      use: budget ? {used: String(used), left: String(left), after: String(left - extra), verdict: judge(left, left, extra)} : null}
  }

  dayOf(p) { return p.paid_at ?? p.at }
  open(account) { return [...this.pays].filter(([, p]) => p.account === account && !p.undone && p.known !== 'yes').map(([id]) => id) }
  included(account) { return [...this.pays].filter(([, p]) => p.account === account && !p.undone && p.known === 'yes').map(([id]) => id) }
  typedNo(q) {
    const placed = q.payments ?? {}, open = this.open(q.account_id), inside = this.included(q.account_id), no = {...(BigInt(q.amount) >= TOP && {amount_out_of_range: null})}
    const add = (code, ids) => { if (ids.length) no[code] = ids }
    if (q.seen !== (this.usable(q.account_id)?.seq ?? null)) no.stale_balance = null
    if (q.as_of && q.as_of > q.now) no.future_date = null
    add('unknown_payment', Object.keys(placed).filter(id => !open.includes(id) && !inside.includes(id)))
    add('payments_not_placed', [...open, ...(q.correction ? inside : [])].filter(id => !placed[id]))
    if (!q.correction) add('correction_required', inside.filter(id => placed[id] && placed[id] !== 'yes'))
    if (!q.correction && !q.as_of && !q.still_included) add('confirm_included', inside.filter(id => placed[id] !== 'yes'))
    if (q.as_of) {
      // Payments the balance is said to contain, although they were reported later. One without a date may be older than its report.
      const later = [...open, ...inside].filter(id => (placed[id] ?? (inside.includes(id) && !q.correction ? 'yes' : 'no')) === 'yes' && this.dayOf(this.pays.get(id)) > q.as_of)
      const maybe = later.filter(id => { const p = this.pays.get(id); return !p.paid_at && Date.parse(p.at) - Date.parse(q.as_of) <= (q.undated_back_ms ?? 0) })
      add('balance_older_than_payment', later.filter(id => !maybe.includes(id)))
      if (!q.still_included) add('confirm_included', maybe)
    }
    return no
  }

  payment(q) {
    const h = q.hold_id ? this.holds.get(q.hold_id) : null, state = h && this.state(q.hold_id), own = h && (h.bill ?? this.madeFrom(q.hold_id)), bill = q.commitment_id ?? own ?? null
    const b = bill && this.bills.get(bill), lost = (q.hold_id && !h) || (bill && !b), no = lost ? {not_found: null} : {}, given = q.budget_id ?? null, amount = BigInt(q.amount), balance = this.usable(q.account_id)
    if ((h && h.account !== q.account_id) || (b && b.account !== q.account_id)) no.other_account = null
    if (h && q.commitment_id && q.commitment_id !== own) no.other_commitment = null
    const first = h ? [...this.pays].find(([, p]) => p.hold === q.hold_id && !p.undone)?.[0] ?? null : null
    if (first && !q.separate) return {no, already: first}
    if (given && b && given !== b.budget) no.budget_from_commitment = null
    if (given && !b && h && given !== h.budget) no.budget_from_hold = null
    if (given && !b && !h) { const {budget_closed, ...rest} = this.budgetNo(given, q.account_id); Object.assign(no, rest) }
    if (q.seen !== (balance?.seq ?? null)) no.stale_balance = null
    if (balance && !q.in_balance) no.in_balance_required = null
    if (!balance && q.in_balance && q.in_balance !== 'no') no.no_balance = null
    if (q.in_balance === 'yes' && balance?.as_of && q.paid_at && q.paid_at.slice(0, 10) > balance.as_of.slice(0, 10)) no.balance_before_payment = null
    if (q.paid_at && q.paid_at > q.now) no.future_date = null
    Object.assign(no, this.amountNo(amount))
    if (Object.keys(no).length) return {no}
    const budget = b ? b.budget : h ? h.budget : given, dated = b ? this.monthFor(budget, b.due) : h ? h.month : 'undated', part = b ? smaller(amount, this.owing(bill)) : null
    const others = b ? this.heldOn(bill) - (h?.bill === bill && this.live(q.hold_id) ? h.amount : 0n) : 0n
    return {no, already: null, others, conflicts: {separate_payment: Boolean(first), already_settled: Boolean(b) && this.status(bill) !== 'open', late: !first && ['released', 'expired'].includes(state)},
      fact: {account: q.account_id, amount, paid_at: q.paid_at, at: q.now, hold: first || state === 'converted' ? null : q.hold_id ?? null, bill, part, budget,
        month: !budget ? null : !this.budgets[budget].monthly ? 'all' : dated === 'undated' ? monthOf(q.paid_at ?? q.now) : dated, known: q.in_balance ?? 'no', undone: false, waits: Boolean(b) && this.status(bill) === 'cancelled'}}
  }

  // What may be done with a hold: `start`, `extend`, `release` or `convert`.
  holdNo(what, id, q = {}) {
    const h = this.holds.get(id), state = h && this.state(id)
    if (!h) return {not_found: null}
    if (what === 'release' && ['released', 'expired'].includes(state)) return {}
    if (!this.live(id)) return {['hold_' + state]: [id]}
    if (what === 'start') return h.start && h.start.key !== q.key ? {already_started: [id]} : {}
    if (what === 'release') return {...(q.run_id !== h.run && !q.other_run && {hold_of_another_run: [id]}), ...(h.start && !q.not_paid && {confirm_not_paid: [id]})}
    return {...(h.start && {hold_paying: [id]}), ...(what === 'extend' && this.ttlNo(q.ttl_ms)), ...(what === 'convert' && h.bill && {already_a_commitment: [id]})}
  }
  // Starting is the last look before money goes out: no closed bill, no second payment under way for it, and still enough of everything.
  startNo(id, q) {
    const no = this.holdNo('start', id, q), h = this.holds.get(id)
    if (Object.keys(no).length) return {no}
    const m = this.money(h.account), others = !h.bill ? [] : [...this.holds].filter(([x, o]) => x !== id && o.bill === h.bill && this.live(x)), paying = others.filter(([x]) => this.state(x) === 'paying')
    if (h.bill && this.status(h.bill) !== 'open') return {no: {['commitment_' + (this.status(h.bill) === 'settled' ? 'paid' : 'cancelled')]: null}}
    const owed = h.bill ? this.owed(h.bill) : null
    if (paying.length && sum(paying.map(([, o]) => o.amount)) + h.amount > owed) return {no: {other_payment_started: paying.map(([x]) => x)}}
    if (h.bill && h.amount > owed) return {no: {less_is_owed: [id]}}
    // What is new spending weighs on the account as it is with this hold; a bill itself needs the cash only. A budget that is exceeded is said for both.
    const fresh = !h.bill || sum(others.map(([, o]) => o.amount)) + h.amount > owed, budget = h.bill ? this.bills.get(h.bill).budget : h.budget, month = h.bill ? this.monthFor(budget, this.bills.get(h.bill).due) : h.month
    const alone = !h.bill && budget && !m.balance, short = !alone && (m.low === null || (h.bill && m.cash < 0n) || (fresh && m.low < 0n)) || budget && this.used(budget, month, q.now) > this.budgets[budget].limit
    return {no: short && !q.anyway ? {confirm_start: [id]} : {}, short: Boolean(short)}
  }
  ttlNo(ttl) { return Number.isInteger(ttl) && ttl >= 1 && ttl <= DAY ? {} : {invalid_hold_time: null} }
}

// ---- The walk ----
const seen = new Map(), count = name => seen.set(name, (seen.get(name) ?? 0) + 1)
const random = seed => () => { // mulberry32
  seed = seed + 0x6D2B79F5 | 0
  let t = Math.imul(seed ^ seed >>> 15, 1 | seed)
  t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t
  return ((t ^ t >>> 14) >>> 0) / 2 ** 32
}
// How amounts look: `one` is the usual step, `rich` the size of a balance in steps, `dust` what is sometimes added.
const SCALES = {
  small: {one: 1n, rich: 40, dust: [0n]},
  decimals: {one: 10n ** 18n, rich: 60, dust: [0n, 0n, 1n, 123456789012345678n, 999999999999999999n]},
  huge: {one: 10n ** 34n, rich: 99, dust: [0n, 0n, 1n, 10n ** 34n - 1n]}
}
const RUNS = ['run-a', 'run-b']

function walk(scale, seed, steps) {
  const next = random(seed), chance = p => next() < p, int = (a, b) => a + Math.floor(next() * (b - a + 1)), pick = list => list[int(0, list.length - 1)]
  const {one, rich, dust} = SCALES[scale], clamp = v => v < 1n ? 1n : v >= TOP ? TOP - 1n : v
  const size = (max = 9) => clamp(BigInt(int(1, max)) * one + pick(dust))
  const units = {a: 'USD', b: 'USD', e: 'EUR'}, limit = () => size(rich)
  const budgets = {all_month: {unit: 'USD', account: null, monthly: true, limit: limit()}, a_once: {unit: 'USD', account: 'a', monthly: false, limit: limit()}, b_month: {unit: 'USD', account: 'b', monthly: true, limit: limit()},
    all_once: {unit: 'USD', account: null, monthly: false, limit: limit()}, e_month: {unit: 'EUR', account: null, monthly: true, limit: limit()}, shut: {unit: 'USD', account: null, monthly: false, limit: limit(), closed: true}}
  const book = {accounts: Object.entries(units).map(([id, unit]) => ({id, unit})), balances: [], reserves: [], commitments: [], holds: [], payments: [],
    budgets: Object.entries(budgets).map(([id, b]) => ({id, unit: b.unit, account_id: b.account, limit_amount: String(b.limit), period: b.monthly ? 'month' : 'once', status: b.closed ? 'closed' : 'open'}))}
  let wall = Date.UTC(2027, 2, 30, 12), ids = 0, boots = 1, identity = chance(0.5), up = int(0, 5000), written = {boot_id: identity ? 'boot-1' : null, up_ms: up}, doing = 'nothing yet'
  const facts = new Facts(units, budgets, written), here = () => ({boot_id: identity ? 'boot-' + boots : null, up_ms: up}), now = () => iso(wall), id = kind => kind + ++ids
  const row = (table, key) => book[table].find(r => r.id === key), some = map => map.size && !chance(0.02) ? pick([...map.keys()].slice(-12)) : 'nobody'
  const among = (map, test) => { const fit = [...map.keys()].filter(test); return fit.length && !chance(0.1) ? pick(fit) : some(map) }
  const holdsNow = states => among(facts.holds, h => states.includes(facts.state(h)))

  // Calls the module and compares a refusal with the reasons the model has. Returns null when both refuse.
  const attempt = (no, call) => {
    let answer, error = null
    try { answer = call() } catch (e) { error = e }
    if (error && !error.code) throw error
    const reasons = Object.keys(no)
    if (!error) { assert.deepEqual(reasons, [], 'the model refuses, the module accepts'); return answer }
    assert.ok(reasons.includes(error.code), `the module refuses with ${error.code}, the model has ${reasons.join(', ') || 'no reason'}`)
    if (no[error.code]) assert.deepEqual([...error.ids].sort(), [...no[error.code]].sort(), error.code)
    count('refused: ' + error.code)
    return null
  }

  // Everything the module says about the rows, against the model.
  const compare = (view, at) => {
    const today = now()
    for (const account of Object.keys(units)) {
      const p = claims.position(view, account, today), m = facts.money(account), high = m.low === null ? null : m.low + m.doubt, text = v => v === null ? null : String(v)
      assert.deepEqual({missing: p.missing, balance: p.balance?.amount ?? null, seq: p.balance?.seq ?? null, reserve: p.reserve, committed: p.committed, held: p.held, paid: p.paid_not_in_balance, doubt: p.doubtful, low: p.available, high: p.available_at_most},
        {missing: m.missing, balance: text(m.balance?.amount ?? null), seq: m.balance?.seq ?? null, reserve: text(m.reserve), committed: String(m.committed), held: String(m.held), paid: String(m.paid), doubt: String(m.doubt), low: text(m.low), high: text(high)}, 'position of ' + account)
      assert.equal(sum(p.claims.map(c => BigInt(c.amount))), m.committed + m.held + m.paid, 'the claims add up')
      assert.equal(sum(p.claims.filter(c => c.doubtful).map(c => BigInt(c.amount))), m.doubt, 'the doubtful claims add up')
      if (m.low === null || m.low >= 0n || high < 0n) assert.equal(p.overcommitted, m.low === null ? null : m.low < 0n, 'overcommitted')
      const last = facts.readings.filter(r => r.account === account).at(-1), age = m.balance ? Date.parse(today) - Date.parse(m.balance.as_of ?? m.balance.at) : 0
      assert.equal(p.failed_reading?.seq ?? null, last && last.amount === null ? last.seq : null, 'later failed reading')
      if (m.balance && age !== 7 * DAY) assert.equal(p.balance.old, age > 7 * DAY, 'age of the balance')
      assert.deepEqual(claims.unplaced(view, account).map(x => x.id).sort(), facts.open(account).sort(), 'payments to place')
      if (!chance(0.2)) continue
      const days = pick([1, 7, 30]), s = claims.schedule(view, account, today, days), end = iso(Date.parse(today) + days * DAY), due = {overdue: 0n, due_within: 0n, due_later: 0n, undated: 0n}
      for (const [key, b] of facts.bills) if (b.account === account) due[!b.due ? 'undated' : b.due < today ? 'overdue' : b.due <= end ? 'due_within' : 'due_later'] += facts.owing(key)
      for (const [name, total] of Object.entries(due)) assert.equal(s[name], String(total), 'schedule: ' + name)
    }
    for (const [key, b] of facts.bills) {
      const c = row('commitments', key)
      assert.deepEqual([c.outstanding, c.status, c.budget_id, c.budget_period], [String(facts.owed(key)), facts.status(key), b.budget, facts.monthFor(b.budget, b.due)], 'commitment ' + key)
      assert.ok(c.status !== 'open' || c.outstanding !== '0', 'an open commitment of zero')
      const its = book.payments.filter(p => p.commitment_id === key)
      for (const p of its) assert.equal(p.covered, String(facts.pays.get(p.id).part), 'how much counts of payment ' + p.id)
      assert.ok(its.every(p => p.covered === '0' || p.conflict !== 'already_settled'), 'a payment that counts is not marked as one too many')
      if (c.status === 'open') assert.deepEqual(claims.notCounted(book, key), [], 'while it is open, all its payments count fully')
      assert.equal(BigInt(c.outstanding) + sum(its.filter(p => p.status === 'recorded').map(p => BigInt(p.covered))), b.face, 'what is open and what was paid make up the promise')
    }
    for (const [key, h] of facts.holds) {
      const r = view.holds.find(x => x.id === key)
      assert.equal(r.state, facts.state(key), 'hold ' + key)
      if (r.state === 'active') assert.equal(claims.timeLeft(r, at), h.end - facts.clock, 'time left on ' + key)
    }
    for (const [key, b] of Object.entries(budgets)) for (const period of b.monthly ? ['undated', monthOf(today), pick(['2027-02', '2027-03', '2027-04', '2027-05'])] : ['all']) {
      const u = claims.budgetUse(view, key, period, '0', today), used = facts.used(key, period, today)
      assert.deepEqual([u.used, u.left, u.verdict], [String(used), String(b.limit - used), used <= b.limit ? 'fits' : 'does_not_fit'], `budget ${key} ${period}`)
      if (period === 'undated') assert.equal(facts.spent(key, u.month), used, 'the month named is the fullest one')
    }
  }

  const sameDecision = (d, m) => {
    // Without a balance or reserve and with a full budget the rules do not say which of the two answers comes first.
    if (m.open) assert.ok(['unknown', 'does_not_fit'].includes(d.verdict)); else assert.equal(d.verdict, m.verdict)
    assert.deepEqual([d.missing, d.account, d.cash, d.commitment, d.covers_all], [m.missing, m.account, m.cash, m.commitment, m.covers_all])
    assert.equal(d.budget?.budget_id ?? null, m.budget)
    if (m.budget) assert.deepEqual({used: d.budget.used, left: d.budget.left, after: d.budget.after, verdict: d.budget.verdict, period: d.budget.period}, {...m.use, period: m.period})
    count('verdict: ' + m.verdict)
    if (m.commitment) count(m.extra ? 'verdict: with an extra part' : 'verdict: inside the commitment')
  }
  // Amounts at the edge: exactly what is left, and one more.
  const edge = (account, {bill = null, budget = null} = {}) => {
    const m = facts.money(account), b = facts.bills.has(bill) ? bill : null, limits = [m.low, m.low === null ? null : m.low + m.doubt, ...(b ? [facts.owed(b), facts.owed(b) - facts.heldOn(b), m.cash, m.cash === null ? null : m.cash + m.doubt] : []),
      ...(budgets[budget] ? [budgets[budget].limit - facts.used(budget, monthOf(now()), now())] : [])].filter(v => v !== null)
    if (chance(0.01)) return pick(['0', String(TOP)])
    return String(limits.length && chance(0.4) ? clamp(pick(limits) + pick([0n, 0n, 1n])) : size())
  }
  const day = () => iso(wall + pick([-40, -8, -1, 0, 1, 7, 30, 45]) * DAY), budgetFor = account => chance(0.05) ? pick([...Object.keys(budgets), 'nobody']) : pick(account === 'e' ? ['e_month', null] : ['all_month', 'all_once', account === 'a' ? 'a_once' : 'b_month', null])
  const question = (account, withBill) => {
    const q = {account_id: account, now: now()}, bill = withBill ? among(facts.bills, b => facts.bills.get(b).account === account && facts.status(b) === 'open') : null
    if (withBill && chance(0.98)) return {...q, commitment_id: bill, amount: edge(account, {bill, budget: facts.bills.get(bill)?.budget})}
    const budget_id = budgetFor(account), only = !withBill && chance(facts.usable(account) ? 0.02 : 0.4)
    return {...q, amount: edge(account, {budget: budget_id}), ...(withBill && {commitment_id: bill}), ...(budget_id && {budget_id}), ...(only && {budget_only: true})}
  }

  const change = (r, values) => {
    if (values.state && r.state !== values.state) assert.ok(r.state === 'active' || (r.state === 'paying' && ['settled', 'released'].includes(values.state)) || (r.state === 'expired' && values.state === 'settled'), `hold from ${r.state} to ${values.state}`)
    Object.assign(r, values)
  }
  const changeBill = c => { if (c) { const {kind, ...values} = c; Object.assign(row('commitments', c.id), values) } }
  // The payments that count differently now, as the module names them, against the ones the model has.
  const savePays = (rows, keys) => { assert.deepEqual(rows.map(p => p.id), keys, 'the payments that count now'); for (const p of rows) Object.assign(row('payments', p.id), p) }
  const addBill = (key, r, fact) => { book.commitments.push({id: key, status: 'open', from_hold: null, ...r}); facts.bills.set(key, {cancelled: false, from: null, ...fact}) }

  // Undone payments that a balance was said to contain ask for a new balance. Once there is one, they are settled.
  const settleUndone = account => { for (const p of facts.pays.values()) if (p.account === account && p.undone && p.known === 'yes') { p.known = 'no'; count('undone payment settled by a new balance') } }
  const sameMarks = account => { for (const [id, p] of facts.pays) if (p.account === account) assert.equal(row('payments', id).in_balance, p.known, `mark of ${id}`) }
  const actions = {
    promise(account) {
      const amount = size(), due = chance(0.3) ? null : day(), budget = budgetFor(account)
      doing = {account, amount: String(amount), due, budget}
      const b = attempt(facts.budgetNo(budget, account), () => claims.commitmentBudget(book, account, budget, due))
      if (b) addBill(id('c'), {account_id: account, outstanding: String(amount), due_at: due, ...b}, {account, face: amount, due, budget})
    },
    amend(account) {
      const key = among(facts.bills, b => facts.status(b) === 'open' && (facts.heldOn(b) || chance(0.6))), b = facts.bills.get(key), patch = {}
      if (chance(0.6)) patch.outstanding = b && chance(0.3) ? String(clamp(facts.heldOn(key) - pick([0n, 1n, one]))) : edge(b?.account ?? account, {bill: key})
      if (chance(0.5)) patch.due_at = chance(0.3) ? null : day()
      if (chance(0.3)) patch.budget_id = budgetFor(b?.account ?? account)
      doing = {key, patch}
      const no = !b ? {not_found: null} : facts.status(key) !== 'open' ? {commitment_closed: null} : {...(patch.outstanding && facts.amountNo(BigInt(patch.outstanding))), ...facts.budgetNo(patch.budget_id, b.account)}
      const r = attempt(no, () => claims.amendCommitment(book, key, patch))
      if (!r) return
      assert.deepEqual(r.payments, [], 'while it is open, every payment counts')
      changeBill(r.commitment)
      if (patch.outstanding) b.face = BigInt(patch.outstanding) + facts.paidOn(key)
      if ('due_at' in patch) b.due = patch.due_at
      if ('budget_id' in patch) b.budget = patch.budget_id
    },
    cancel() {
      const open = [...facts.bills.keys()].filter(b => facts.owing(b)), aim = pick([open.filter(b => facts.heldOn(b)), open.filter(b => facts.taken(b)), []]), key = aim.length ? pick(aim) : among(facts.bills, b => facts.status(b) === 'open'), b = facts.bills.get(key), held = [...facts.holds].filter(([h, x]) => x.bill === key && facts.live(h)).map(([h]) => h)
      doing = {key}
      const r = attempt(!b ? {not_found: null} : {...(facts.status(key) !== 'open' && {invalid_transition: null}), ...(held.length && {commitment_held: held})}, () => claims.closeCommitment(book, key, 'cancelled'))
      if (r) { assert.deepEqual(r.payments, []); changeBill(r.commitment); b.cancelled = true }
    },
    reopen() {
      const key = among(facts.bills, b => facts.status(b) === 'cancelled'), b = facts.bills.get(key), status = b && facts.status(key)
      doing = {key}
      const r = attempt(!b ? {not_found: null} : status === 'open' ? {invalid_transition: null} : status === 'settled' ? {undo_a_payment: null} : {}, () => claims.closeCommitment(book, key, 'open'))
      if (!r) return
      changeBill(r.commitment)
      b.cancelled = false
      for (const p of facts.pays.values()) if (p.bill === key) p.waits = false
      savePays(r.payments, facts.refill(key))
      if (r.payments.length) count(facts.status(key) === 'settled' ? 'opened again: settled at once by what was paid' : 'opened again: a payment counts now')
    },
    type(account) {
      const balance = facts.usable(account), open = facts.open(account), inside = facts.included(account), correction = chance(0.18), payments = {}, past = [...open, ...inside].map(p => facts.dayOf(facts.pays.get(p)))
      for (const p of [...open, ...(correction ? inside : [])]) if (!chance(0.04)) payments[p] = pick(['yes', 'yes', 'no', 'unknown'])
      if (chance(0.03)) payments[some(facts.pays)] = 'yes'
      if (inside.length && !correction && chance(0.2)) payments[pick(inside)] = pick(['yes', 'no'])
      const as_of = chance(0.5) ? null : chance(0.5) ? now() : past.length && chance(0.6) ? iso(Date.parse(pick(past)) + pick([-1000, 0, 0])) : iso(wall + pick([-9 * DAY, -DAY, -1000, 1000]))
      const q = {account_id: account, amount: String(chance(0.03) ? 0n : size(rich)), now: now(), seen: chance(0.05) ? pick([null, 1, ids]) : balance?.seq ?? null, as_of, payments, still_included: chance(0.75), correction, ...(chance(0.5) && {undated_back_ms: pick([1000, DAY, 8 * DAY])})}
      doing = q
      const r = attempt(facts.typedNo(q), () => claims.placeBalance(book, q))
      if (!r) return
      if (correction && inside.length) count('correction that moves payments')
      if ([...facts.holds].some(([h, x]) => x.account === account && facts.state(h) === 'paying')) count('balance while a payment is under way')
      const seq = ++ids
      book.balances.push({seq, account_id: account, source: 'typed', status: 'ok', recorded_at: q.now, ...r.balance})
      for (const p of r.payments) row('payments', p.id).in_balance = p.in_balance
      facts.readings.push({account, seq, amount: BigInt(q.amount), as_of: q.as_of, at: q.now})
      for (const [p, known] of Object.entries(payments)) { facts.pays.get(p).known = known; count('payment placed: ' + known) }
      settleUndone(account)
      sameMarks(account)
    },
    forgetBalance(account) {
      const balance = facts.usable(account), seen = chance(0.1) ? pick([null, 1, ids]) : balance?.seq ?? null
      doing = {account, seen}
      const no = seen !== (balance?.seq ?? null) ? {stale_balance: null} : balance ? {} : {no_balance: null}
      const r = attempt(no, () => claims.removeBalance(book, {account_id: account, seen}))
      if (!r) return
      book.balances = book.balances.filter(b => b.account_id !== account)
      for (const p of r.payments) row('payments', p.id).in_balance = p.in_balance
      facts.readings = facts.readings.filter(x => x.account !== account)
      for (const p of facts.pays.values()) if (p.account === account) p.known = 'no'
      sameMarks(account)
    },
    failedReading(account) {
      const seq = ++ids
      book.balances.push({seq, account_id: account, source: 'chain', status: pick(['unavailable', 'chain_mismatch']), amount: null, as_of: null, recorded_at: now()})
      facts.readings.push({account, seq, amount: null})
    },
    reserve(account) {
      const amount = chance(0.12) ? null : chance(0.2) ? 0n : size(5)
      if (amount === null) count('reserve withdrawn')
      book.reserves.push({seq: ++ids, account_id: account, amount: amount === null ? null : String(amount)})
      facts.reserves[account] = amount
    },
    limit() { const key = pick(Object.keys(budgets)); budgets[key].limit = limit(); row('budgets', key).limit_amount = String(budgets[key].limit) },
    hold(account) {
      const withBill = chance(0.5)
      const q = {...question(account, withBill), ttl_ms: chance(0.03) ? pick([0, -1, 1.5, DAY + 1]) : pick(withBill ? [500, DAY, DAY] : [1, 5, 50, 500, 5000, DAY, DAY])}, run = pick(RUNS), key = id('h'), at = here()
      // Two holds for one bill are what the rules about a second payment are for, so they are looked for.
      const taken = [...facts.bills].filter(([b, x]) => x.account === account && facts.status(b) === 'open' && facts.heldOn(b)).map(([b]) => b), bill = pick(taken.length ? taken : [null])
      if (withBill && taken.length && chance(0.6)) Object.assign(q, {commitment_id: bill, amount: String(chance(0.6) ? facts.owed(bill) : size(3)), ttl_ms: DAY})
      const m = facts.check(q), on = [...facts.holds].filter(([x, o]) => q.commitment_id && o.bill === q.commitment_id && facts.live(x)).map(([x]) => x)
      if (withBill && chance(on.length ? 0.8 : 0.3)) q.separate = true
      doing = {...q, key}
      const r = attempt({...m.no, ...facts.ttlNo(q.ttl_ms), ...(on.length && m.extra && !q.separate && {commitment_on_hold: on})}, () => claims.planHold(book, q, at))
      if (!r) return
      sameDecision(r.decision, m)
      assert.equal(r.hold !== null, m.verdict === 'fits', 'held exactly when it fits')
      if (!r.hold) return
      count(!m.commitment ? 'hold: free' : m.extra ? 'hold: larger than the free part' : 'hold: on a commitment')
      if (q.budget_only) count('hold: budget only')
      book.holds.push({id: key, run_id: run, ...r.hold})
      facts.holds.set(key, {account, amount: BigInt(q.amount), bill: q.commitment_id ?? null, budget: m.budget, month: m.period, end: facts.clock + q.ttl_ms, run, start: null, back: false})
      assert.deepEqual([r.hold.budget_id, r.hold.budget_period], [m.budget, m.period], 'budget of the hold')
    },
    start() {
      const second = [...facts.holds].filter(([x, o]) => o.bill && facts.state(x) === 'active' && [...facts.holds].some(([y, z]) => x !== y && z.bill === o.bill && facts.live(y))).map(([x]) => x)
      const key = second.length && chance(0.8) ? pick(second) : holdsNow(['active', 'active', 'paying']), h = facts.holds.get(key), k = pick(['key-1', 'key-2']), q = {now: now(), anyway: chance(0.4)}
      doing = {key, k, ...q}
      const m = facts.startNo(key, {key: k, ...q}), r = attempt(m.no, () => claims.startPayment(book, key, k, q))
      if (!r) return
      assert.equal(r.repeat, h.start !== null)
      assert.equal(r.again.fits, !m.short, 'whether it still fits')
      count(m.short ? 'start: although something is short' : 'start: everything fits')
      if (r.repeat) return count('repeat: start')
      change(row('holds', key), r.change)
      h.start = {key: k, after: facts.usable(h.account)?.seq ?? 0}
    },
    extend() {
      const key = holdsNow(['active']), ttl = chance(0.05) ? 0 : pick([1, 50, 5000, DAY]), at = here()
      doing = {key, ttl}
      const r = attempt(facts.holdNo('extend', key, {ttl_ms: ttl}), () => claims.extendHold(book, key, ttl, at))
      if (r) { const h = facts.holds.get(key); if (h.end > facts.clock + ttl) count('extended for less than it had left'); else h.end = facts.clock + ttl; change(row('holds', key), r) }
    },
    release() {
      const key = holdsNow(['active', 'paying']), q = {run_id: pick(RUNS), ...(chance(0.5) && {not_paid: true}), ...(chance(0.6) && {other_run: true})}, h = facts.holds.get(key)
      doing = {key, ...q}
      const r = attempt(facts.holdNo('release', key, q), () => claims.releaseHold(book, key, q))
      if (!r) return
      assert.equal(r.repeat, !facts.live(key))
      if (r.repeat) return count('repeat: release')
      if (q.run_id !== h.run) count('released by another run')
      change(row('holds', key), r.change)
      h.back = true
    },
    convert() {
      const key = holdsNow(['active']), h = facts.holds.get(key), due = chance(0.3) ? null : day()
      doing = {key, due}
      const r = attempt(facts.holdNo('convert', key), () => claims.commitHold(book, key, due))
      if (!r) return
      change(row('holds', key), r.hold)
      addBill(id('c'), r.commitment, {account: h.account, face: h.amount, due, budget: h.budget, from: key})
    },
    pay(account) {
      const q = {account_id: account, now: now()}, way = next()
      if (way < 0.45) q.hold_id = among(facts.holds, h => facts.holds.get(h).account === account && (chance(0.4) || facts.live(h)))
      else if (way < 0.88) q.commitment_id = among(facts.bills, b => facts.bills.get(b).account === account && (facts.heldOn(b) > 0n || chance(0.3)))
      else q.budget_id = budgetFor(account)
      const h = facts.holds.get(q.hold_id), bill = q.commitment_id ?? h?.bill ?? null
      if (h && chance(0.2)) q.commitment_id = chance(0.6) ? h.bill ?? facts.madeFrom(q.hold_id) : some(facts.bills)
      if (h && chance(0.3)) q.separate = true
      const again = h && !q.separate && facts.standing().some(p => p.hold === q.hold_id)
      if (!again && chance(h ? 0.2 : 0.03)) q.budget_id = budgetFor(account)
      const amount = h && chance(0.5) ? String(h.amount) : edge(account, {bill}), balance = facts.usable(account)
      Object.assign(q, {amount: again && BigInt(amount) % TOP === 0n ? '1' : amount, seen: chance(0.04) ? pick([null, 1, ids]) : balance?.seq ?? null, in_balance: chance(0.04) ? pick([null, 'yes']) : balance ? pick(['no', 'no', 'yes', 'unknown']) : chance(0.12) ? 'unknown' : pick([null, 'no']),
        paid_at: chance(0.5) ? null : chance(0.03) ? iso(wall + 1000) : iso(wall - pick([0, 1000, DAY, 35 * DAY]))})
      doing = q
      const m = facts.payment(q), r = attempt(m.no, () => claims.recordPayment(book, q))
      if (!r) return
      assert.equal(r.already, m.already)
      if (m.already) return count('payment: reported twice')
      const f = m.fact, p = r.payment, was = h && facts.state(q.hold_id), shut = f.bill && facts.status(f.bill)
      assert.deepEqual({...p, conflict: null}, {amount: q.amount, paid_at: q.paid_at, hold_id: f.hold, commitment_id: f.bill, covered: f.part === null ? null : String(f.part), budget_id: f.budget, budget_period: f.month, in_balance: f.known, conflict: null}, 'the payment')
      for (const [name, there] of Object.entries(m.conflicts)) assert.equal(r.conflicts.includes(name), there, 'conflict ' + name)
      // Another hold beside the payment has to be named at least when it no longer fits into what is left.
      if (r.conflicts.includes('other_hold')) { assert.ok(m.others > 0n, 'another hold is named, there is none'); count('conflict: other_hold') }
      else if (shut === 'open') assert.ok(m.others <= facts.owed(f.bill) - f.part, 'another hold is not named')
      assert.equal(p.conflict, r.conflicts[0] ?? null)
      for (const [name, there] of Object.entries(m.conflicts)) if (there) count('conflict: ' + name)
      count(h ? was === 'converted' ? 'payment: on a converted hold' : 'payment: on a hold, ' + was : f.bill ? 'payment: on a commitment, ' + shut : 'payment: on its own')
      if (f.bill && f.part < f.amount && shut === 'open') count('payment: more than outstanding')
      if (f.bill && f.part < facts.owing(f.bill)) count('payment: a part')
      const key = id('p')
      facts.pays.set(key, f)
      book.payments.push({id: key, account_id: account, status: 'recorded', created_at: q.now, ...p})
      if (r.hold) change(row('holds', r.hold.id), r.hold)
      changeBill(r.commitment)
      assert.ok(!f.hold || book.payments.filter(x => x.hold_id === f.hold && x.status === 'recorded').length === 1, 'two payments on one hold')
    },
    undo() {
      const onCancelled = [...facts.pays].filter(([, p]) => !p.undone && p.part && facts.status(p.bill) === 'cancelled').map(([id]) => id)
      const key = onCancelled.length && chance(0.6) ? pick(onCancelled) : among(facts.pays, p => !facts.pays.get(p).undone && (facts.pays.get(p).part === 0n || chance(0.7))), p = facts.pays.get(key), before = p?.bill && facts.status(p.bill)
      doing = {key}
      const r = attempt(!p ? {not_found: null} : p.undone ? {already_voided: null} : p.bill && facts.owed(p.bill) + p.part >= TOP ? {amount_out_of_range: null} : {}, () => claims.undoPayment(book, key))
      if (!r) return
      assert.equal(r.balance_needed, p.known === 'yes')
      Object.assign(row('payments', key), r.payment)
      changeBill(r.commitment)
      p.undone = true
      savePays(r.payments, before && before !== 'cancelled' && p.part ? facts.refill(p.bill) : [])
      if (r.payments.length) count(facts.status(p.bill) === 'settled' ? 'undone: others settle it' : 'undone: others count for it')
      if (before) count(`undone: ${before} to ${facts.status(p.bill)}`)
      if (before === 'cancelled' && p.part) count('undone: a part of a cancelled commitment')
    }
  }
  const weights = {promise: 9, amend: 7, cancel: 5, reopen: 3, type: 10, forgetBalance: 1, failedReading: 1, reserve: 3, limit: 2, hold: 18, start: 10, extend: 3, release: 5, convert: 7, pay: 18, undo: 8}
  const bag = Object.entries(weights).flatMap(([name, n]) => Array(n).fill(name))

  // Time passes: the clock on the wall may jump both ways, the uptime only runs forward or starts again.
  const passTime = () => {
    wall += pick([0, 0, 1000, 1000, 61_000, 3_600_000])
    if (chance(0.06)) { const jump = pick([-400, -35, -2, 1, 8, 31]) * DAY; wall += wall + jump < Date.UTC(2026, 5, 1) || wall + jump > Date.UTC(2028, 5, 1) ? -jump : jump; count(jump < 0 ? 'wall clock back' : 'wall clock forward') }
    const ends = [...facts.holds].filter(([h]) => facts.state(h) === 'active').map(([, h]) => h.end - facts.clock)
    up += chance(0.12) && ends.length ? larger(pick(ends) - pick([0, 1]), 0) : chance(0.03) ? pick([600, 6000, DAY]) : int(0, 3)
    if (chance(0.05)) {
      boots++
      if (chance(0.15)) identity = !identity
      up = chance(0.4) ? up + int(1, 2000) : int(0, 2000)
      const at = here(), hidden = at.boot_id === null && written.boot_id === null && at.up_ms >= written.up_ms
      count(hidden ? 'restart: not noticed' : at.boot_id === null && written.boot_id === null ? 'restart: smaller uptime' : at.boot_id && written.boot_id ? 'restart: other identity' : 'restart: identity appears or is lost')
    }
  }

  let n = 0, name = ''
  try {
    for (n = 1; n <= steps; n++) {
      name = 'time', doing = ''
      passTime()
      const at = here(), r = claims.holdsNow(book.holds, written, at)
      assert.equal(claims.restarted(written, at), facts.noticed(at), 'restart noticed')
      // Somebody only looks: nothing is stored, and the clock of the last write stays.
      if (n > 1 && chance(0.15)) { name = 'look'; count('step: look'); facts.during(at, () => compare({...book, holds: r.holds}, at)); passTime() }
      name = 'expiry'
      const start = here(), stored = claims.holdsNow(book.holds, written, start)
      for (const h of stored.changed) { if (h.state === 'expired') count('hold: expired'); change(row('holds', h.id), h) }
      written = start
      facts.tick(start)
      name = n <= 4 ? ['type', 'reserve'][n % 2] : pick(bag)
      count('step: ' + name)
      actions[name](n <= 4 ? n <= 2 ? 'a' : 'b' : pick(['a', 'a', 'a', 'b', 'b', 'e']))
      compare(book, start)
      for (const key of facts.bills.keys()) {
        const held = facts.heldOn(key), balance = facts.usable(facts.bills.get(key).account)
        if (held > facts.owing(key)) count(facts.status(key) === 'open' ? 'state: holds larger than their commitment' : 'state: hold on a closed commitment')
        if (held && [...facts.holds.values()].some(h => h.bill === key && h.start && !h.back && balance?.seq > h.start.after)) count('state: doubtful hold on a commitment')
      }
      name += ', then a check'
      for (const withBill of [false, true]) {
        const q = question(pick(['a', 'a', 'b', 'e']), withBill)
        if (!withBill && chance(0.4)) q.due_at = chance(0.3) ? null : day()
        doing = q
        const m = facts.check(q), d = attempt(m.no, () => claims.decide(book, q))
        if (d) sameDecision(d, m)
      }
    }
  } catch (cause) {
    throw new Error(`amounts ${scale}, seed ${seed}, step ${n} (${name}) ${JSON.stringify(doing)}: ${cause.message}`, {cause})
  }
}

const ran = {}
for (const [i, scale] of Object.keys(SCALES).entries()) test(`CM${i + 1} random steps agree with the independent model: ${scale} amounts`, () => {
  const first = (i + 1) * 1_000_000, worlds = Math.ceil(STEPS / 3 / WORLD)
  for (let w = 0; w < worlds; w++) if (ONLY === null || ONLY === first + w) walk(scale, first + w, WORLD)
  ran[scale] = worlds * WORLD
})

if (ONLY === null) test('CM4 the random steps reached every kind of step, answer and refusal', () => {
  const step = ['look', 'promise', 'amend', 'cancel', 'reopen', 'type', 'forgetBalance', 'failedReading', 'reserve', 'limit', 'hold', 'start', 'extend', 'release', 'convert', 'pay', 'undo'].map(x => 'step: ' + x)
  const refused = ['zero_amount', 'amount_out_of_range', 'not_found', 'other_account', 'mixed_units', 'budget_closed', 'budget_from_commitment', 'budget_from_hold', 'budget_required', 'balance_is_known', 'commitment_closed', 'commitment_held',
    'invalid_transition', 'undo_a_payment', 'stale_balance', 'future_date', 'unknown_payment', 'payments_not_placed', 'correction_required', 'confirm_included', 'balance_older_than_payment', 'in_balance_required', 'balance_before_payment', 'no_balance', 'other_commitment',
    'invalid_hold_time', 'hold_settled', 'hold_converted', 'hold_released', 'hold_expired', 'hold_paying', 'already_started', 'hold_of_another_run', 'confirm_not_paid', 'commitment_on_hold', 'commitment_paid', 'other_payment_started', 'less_is_owed', 'confirm_start', 'already_a_commitment', 'already_voided'].map(x => 'refused: ' + x)
  const rest = ['verdict: fits', 'verdict: does_not_fit', 'verdict: unclear', 'verdict: unknown', 'verdict: with an extra part', 'verdict: inside the commitment', 'hold: free', 'hold: on a commitment', 'hold: larger than the free part', 'hold: budget only', 'hold: expired',
    'state: holds larger than their commitment', 'state: hold on a closed commitment', 'state: doubtful hold on a commitment', 'repeat: start', 'start: although something is short', 'start: everything fits', 'repeat: release', 'extended for less than it had left', 'released by another run', 'payment placed: yes', 'payment placed: no', 'payment placed: unknown', 'correction that moves payments', 'balance while a payment is under way', 'undone payment settled by a new balance', 'reserve withdrawn',
    'payment: reported twice', 'payment: on its own', 'payment: a part', 'payment: more than outstanding', 'payment: on a converted hold', ...['active', 'paying', 'released', 'expired', 'settled'].map(x => 'payment: on a hold, ' + x),
    ...['open', 'settled', 'cancelled'].map(x => 'payment: on a commitment, ' + x), 'conflict: separate_payment', 'conflict: already_settled', 'conflict: other_hold', 'conflict: late', 'undone: open to open', 'undone: settled to open', 'undone: settled to settled', 'undone: others count for it', 'undone: others settle it', 'opened again: a payment counts now', 'opened again: settled at once by what was paid', 'undone: cancelled to cancelled', 'undone: a part of a cancelled commitment',
    'wall clock back', 'wall clock forward', 'restart: other identity', 'restart: smaller uptime', 'restart: not noticed', 'restart: identity appears or is lost']
  assert.ok(Object.values(ran).reduce((a, b) => a + b, 0) >= 4000, 'at least 4000 steps')
  assert.deepEqual([...step, ...refused, ...rest].filter(x => (seen.get(x) ?? 0) < 3), [], 'reached fewer than three times')
  assert.deepEqual([...seen.keys()].filter(x => ![...step, ...refused, ...rest].includes(x)), [], 'not expected')
})

test('CM5 the model gives the worked figures by itself', () => {
  const at = '2027-03-30T12:00:00Z', world = (balance, reserve = 0n) => {
    const f = new Facts({a: 'USD'}, {m: {unit: 'USD', account: null, monthly: true, limit: 1000n}}, {boot_id: null, up_ms: 0})
    f.readings.push({account: 'a', seq: 1, amount: balance, as_of: null, at})
    f.reserves.a = reserve
    f.bill = (id, face, x = {}) => { f.bills.set(id, {account: 'a', face, due: null, budget: null, cancelled: false, from: null, ...x}); return f }
    f.hold = (id, amount, bill = null, x = {}) => { f.holds.set(id, {account: 'a', amount, bill, budget: null, month: null, end: 1000, run: 'r', start: null, back: false, ...x}); return f }
    f.pay = (id, amount, x = {}) => { f.pays.set(id, f.payment({account_id: 'a', amount: String(amount), now: at, seen: 1, in_balance: 'no', paid_at: null, ...x}).fact); return f }
    f.undo = id => { f.pays.get(id).undone = true; return f }
    return f
  }
  const low = f => f.money('a').low, verdict = (f, amount, commitment_id) => f.check({account_id: 'a', amount: String(amount), now: at, commitment_id}).verdict
  // 900 by mistake, then the right 400, then the 900 undone: 600 of 1,000 is owed, not 900.
  const mistake = world(5000n).bill('b', 1000n).pay('p1', 900n, {commitment_id: 'b'}).pay('p2', 400n, {commitment_id: 'b'}).undo('p1')
  assert.deepEqual([mistake.owed('b'), low(mistake), mistake.refill('b').join(), mistake.pays.get('p2').part], [600n, 4000n, 'p2', 400n])
  const parts = () => world(1000n).bill('b', 300n).pay('p1', 100n, {commitment_id: 'b'}).pay('p2', 200n, {commitment_id: 'b'})
  assert.equal(low(parts().undo('p1')), 700n)
  assert.equal(low(parts().undo('p2')), 700n)
  assert.deepEqual([parts().status('b'), parts().undo('p1').status('b'), parts().undo('p1').owed('b')], ['settled', 'open', 100n])
  assert.equal(low(world(1000n).bill('b', 300n).hold('h', 300n, 'b').pay('p', 300n, {commitment_id: 'b'})), 400n)
  assert.equal(low(world(1000n).bill('b', 300n).hold('h', 300n, 'b').pay('p', 200n, {commitment_id: 'b'})), 500n)
  assert.equal(low(world(1000n).bill('b', 300n, {cancelled: true}).pay('p', 300n, {commitment_id: 'b'})), 700n)
  assert.equal(low(world(1000n).hold('h', 300n).bill('b', 300n, {from: 'h'}).pay('p', 300n, {hold_id: 'h'})), 700n)
  assert.equal(low(world(1000n, 100n).bill('b', 300n).hold('h', 100n, 'b').hold('f', 50n)), 550n)
  assert.equal(low(world(500n, 150n).bill('r', 700n).pay('p', 700n, {commitment_id: 'r'})), -350n)
  assert.equal(verdict(world(1000n).bill('a', 600n).bill('c', 400n), 600n, 'a'), 'fits')
  assert.equal(verdict(world(1000n).bill('a', 100n).bill('c', 800n), 900n, 'a'), 'does_not_fit')
  assert.equal(verdict(world(500n).bill('a', 300n).hold('h', 300n, 'a'), 300n, 'a'), 'does_not_fit')
  assert.equal(verdict(world(1000n).bill('a', 300n).hold('h', 300n, 'a', {start: {key: 'k', after: 0}}), 800n), 'unclear')
  assert.equal(world(1000n).bill('b', 300n, {budget: 'm'}).bill('d', 40n, {budget: 'm', due: '2027-05-01T00:00:00Z'}).used('m', 'undated', at), 340n)
})

// The day rule of the local server, by its own calculation: it goes through all places on earth and lists the days that can be meant.
test('CM6 a new balance and a payment of the old one: asked whenever both can be from one day at any place, by a calculation of its own', async () => {
  const HOUR = 3_600_000, places = Array.from({length: 27}, (_, i) => i - 12), day = (ms, place) => iso(ms + place * HOUR).slice(0, 10), reached = {}
  let seed = ONLY ?? 77, w
  const upTo = n => { seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648; return Math.floor(seed / 2_147_483_648 * n) }
  // What a stated day can mean when it is told, and the moment it is saved with.
  const meant = (stated, told) => { const end = stated && Date.parse(`${stated}T23:59:59Z`); return end && end <= told ? {days: [stated], at: end} : {days: places.map(place => day(told, place)), at: told} }
  for (let i = 0; i < 600; i++) {
    if (i % 20 === 0) { w?.close(); w = workspace() }
    // Somebody at one place pays, tells it, looks at the account and tells the balance, now or that of the day before. "Today" can be the day there or the day in UTC.
    const unit = `D${i}`, place = places[upTo(27)], paid = Date.parse('2027-01-01T00:00:00Z') + i * 20 * DAY + upTo(48 * 60) * 60_000, told = paid + upTo(3) * upTo(20 * 60) * 60_000, then = told + 60_000 + upTo(2) * upTo(12 * 60) * 60_000 + upTo(2) * upTo(3) * DAY
    const say = (real, now, how) => how === 0 ? undefined : how === 1 ? day(real, place) : day(now, 0), one = say(paid, told, upTo(3)), before = upTo(4) === 0, two = before ? day(then - DAY, place) : say(then, then, 1 + upTo(2))
    w.time.ms = told
    await w.ok('set_balance', {unit, amount: '1000'}); await w.ok('record_payment', {unit, amount: '400', date: one, in_balance: 'yes', balance_number: (await w.ok('get_overview', {unit})).positions[0].balance_number})
    w.time.ms = then
    const p = meant(one, told), b = meant(two, then), number = (await w.ok('get_overview', {unit})).positions[0].balance_number
    const want = b.at < p.at && one ? 'balance_older_than_payment' : b.at < p.at || p.days.some(d => b.days.includes(d)) || !one && then - told < DAY ? 'confirm_included' : 'saved'
    const r = await w.call('set_balance', {unit, amount: '1400', date: two, balance_number: number}), got = r.isError ? r.structuredContent.error : 'saved'
    const what = `seed ${ONLY ?? 77}, case ${i}: UTC${place}, paid ${iso(paid)}, told ${iso(told)} as ${one}, balance ${iso(then)} as ${two}`
    assert.equal(got, want, what)
    // Whatever was stated: if the payment was told on its own day, a balance from that day never replaces the old one without a question.
    if (!before && day(paid, place) === day(told, place) && day(told, place) === day(then, place)) { assert.notEqual(got, 'saved', what); reached['one day at that place'] = (reached['one day at that place'] ?? 0) + 1 }
    reached[got] = (reached[got] ?? 0) + 1
  }
  w.close()
  for (const [k, n] of [['saved', 50], ['confirm_included', 50], ['one day at that place', 50], ['balance_older_than_payment', 15]]) assert.ok(reached[k] >= n, `${k}: ${reached[k]}`)
})
