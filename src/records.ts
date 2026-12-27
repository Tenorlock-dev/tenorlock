// The TENORLOCK records file, versions 1 to 3: one person's commitments, recorded payments, balances and reserves as JSON text.
// Every program that opens or saves such a file uses this module, so there is one format and one set of checks.
// Pure, like core.ts: no storage, no clock. It reads, checks and writes. Which rows count is decided elsewhere.
//
// Nothing is repaired, converted, rounded or left out. A file is either read whole or refused with a reason:
//   - A field that is missing, unknown or written twice refuses the file.
//   - null means "not entered" and stays null. It never becomes zero.
//   - Each program says which features it supports. A file that contains anything else is refused by the name of it.
//   - A time that lies in the future is kept as it is and reported: the clock of a computer was or is wrong, the records are not.
//     New entries with such a date are refused where they are entered.
// The file holds no wallet address, block, transaction, endpoint, sign-in, agent name or result.
// Version 2 says in addition what came from a wallet: the network, that a balance was read from it, a later reading that failed, and which
// payments were matched with a movement of the wallet or were not made from it. And a file with one currency names in left_out the others
// that the records it came from also have, so that nobody takes it for a full copy. If none of its currencies is one of the wallet, trial_network says that the records are from a trial. Version 2 is written only when a file says one of these
// things. Every earlier program refuses it as made by a newer version. Without them the file is version 1, the same text as before.
// Budgets and money on hold were added later, under names that every earlier program refuses. They are written only when there
// are any: a file without them is the same text as before and opens everywhere.
// Version 3 has repeating commitments, as rules. It is written only while there is such a rule, and may have everything that version 2 has.
// Every earlier program refuses it as made by a newer version: without the rules it would show too much money. The entries that nobody has
// acted on are not in the file. repeats.ts works them out, the same ones in every program. A repeat that is over is not in the file either.
// A program must decode a file strictly as UTF-8 (TextDecoder with fatal: true) and refuse what cannot be decoded.
import { CATEGORIES, DomainError, STATUSES, parseAtomic, parseInstant, utcInstant, type Category, type Status } from './core.ts'
import { MAX_DAYS_BEFORE, STEPS, entryOf, hasMonth, isMonth, monthIn, placesOf, ruleOf, sameRhythm, seriesOf, startFits, type Repeat } from './repeats.ts'

export const RECORDS_FORMAT = 'tenorlock-records'
export const RECORDS_VERSION = 1
export const WALLET_VERSION = 2           // only for a file that says something about a wallet, or that is a part; writeRecords() chooses
export const REPEATS_VERSION = 3          // only for a file with repeating commitments
export const RECORDS_SCALE = 18            // every amount: whole number as text, 1 = 0.000000000000000001 of the unit
export const MAX_LABEL = 60                // characters, the same in every program
export const MAX_ACCOUNTS = 100
export const MAX_ROWS = 10_000             // commitments and payments, each
export const MAX_FEW = 1000              // budgets, holds and repeats, each
export const MAX_HOLD_MS = 86_400_000    // a hold ends after at most 24 hours
export const MAX_FILE_LENGTH = 16_000_000  // characters of the whole text, checked before anything is parsed; a full file has at most about 14 million
export const MAX_DEPTH = 8                 // lists and entries inside each other. This one needs 4; the rest is for a newer one to be recognised
export const MAX_REVISION = 1_000_000_000_000   // far below the highest whole number, so that the next save is always possible
export const CLOCK_TOLERANCE_MS = 300_000  // two computers rarely agree exactly on the time

// The networks a balance can be read from, by the name in the file and the name to show. A figure from the test network is not real money.
export const NETWORKS = Object.freeze({robinhood: 'Robinhood Chain', 'robinhood-testnet': 'Robinhood Chain Testnet'})
export type Network = keyof typeof NETWORKS
export const isTestNetwork = (network: string | null | undefined) => network === 'robinhood-testnet'
export const WALLET_UNITS = ['ETH', 'USDG'] as const
// Why a reading failed. 'interrupted': the program was stopped before it had an answer.
export const READING_FAILURES = ['rpc_unavailable', 'rpc_rate_limited', 'rpc_invalid_response', 'block_replaced', 'chain_mismatch', 'time_differs', 'node_behind',
  'missing_code', 'bad_return', 'call_reverted', 'decimals_mismatch', 'amount_out_of_range', 'interrupted'] as const
export type FailedReading = {at: string, reason: typeof READING_FAILURES[number]}
// as_of null: the date was not stated. source 'wallet': read from a wallet, and as_of is the time of the block. Without it the user stated the balance.
export type Balance = {amount: string, as_of: string | null, recorded_at: string, source?: 'wallet'}
export type Reserve = {amount: string, recorded_at: string}
export type Account = {
  id: string, unit: string, label: string | null, is_default: boolean, status: 'open' | 'closed', revision: number, created_at: string,
  balance: Balance | null, reserve: Reserve | null,                                  // the newest of each
  network?: Network,                                                                 // these records belong to a wallet on this network; the same in the whole file
  wallet_unit?: typeof WALLET_UNITS[number],                                         // always with network: the currency read there. It has to equal unit, so a figure that was read is never shown in another currency
  failed_reading?: FailedReading                                                     // a later reading failed, so the balance above, read before it, is older
}
export type Commitment = {
  id: string, account_id: string, category: Category, status: Status, outstanding: string, due_at: string | null, label: string | null,
  revision: number, created_at: string, budget_id?: string, budget_period?: string    // both or none
}
// in_balance: is this payment already part of the balance above? 'unknown' means that nobody could say.
// covered: how much of the payment was taken off its commitment. conflict: the commitment was already closed.
// A voided payment with in_balance 'yes' was undone after the balance was said to contain it. So that balance is wrong and must
// be entered again (contents.balance_needed). Whoever saves the new balance sets the in_balance of these payments to 'no'.
// Without a balance no recorded payment can be in it: removing the balance sets them all to 'no', and the next one asks again.
export type Payment = {
  id: string, account_id: string, amount: string, paid_at: string | null, commitment_id: string | null, covered: string | null,
  in_balance: 'yes' | 'no' | 'unknown', conflict: 'already_settled' | 'other_hold' | 'late' | 'separate_payment' | null, status: 'recorded' | 'voided',
  revision: number, created_at: string, budget_id?: string, budget_period?: string,
  match?: {day: string},                               // the user confirmed that a movement of the wallet on this day (UTC) is this payment
  paid_elsewhere?: true                                // not paid from this wallet: nothing of it is subtracted, and in_balance is 'yes'
}
// One amount in all ('once'), or one for each month in UTC. account_id null: for all accounts of the currency.
// budget_period says where a row counts: 'all', a month as YYYY-MM, or 'undated' for a commitment without a due date, which counts in every month.
export type Budget = {
  id: string, unit: string, account_id: string | null, label: string | null, limit_amount: string, period: 'once' | 'month', status: 'open' | 'closed',
  revision: number, created_at: string
}
// Money on hold. Only a hold that counts at the time of saving is in the file; ended ones are history.
// left_ms: the time it had left at saved_at. A program that opens the file goes on from there, and a started payment never ends by itself.
// newer_balance: a balance was saved after the payment was started, so nobody knows whether that balance contains it.
export type Hold = {
  id: string, account_id: string, amount: string, commitment_id: string | null, budget_id: string | null, budget_period: string | null,
  state: 'active' | 'paying', ttl_ms: number, left_ms: number, newer_balance: boolean, label: string | null, revision: number, created_at: string
}
// revision counts the changed saves inside one program: a save that finds a higher number than the one it started from must stop.
// Between two programs it proves nothing. Both go on counting from the same file, so neither the higher number nor the later
// saved_at shows which set is newer or what the other one lacks. compareRecords() shows that.
export type Records = {
  format: typeof RECORDS_FORMAT, version: typeof RECORDS_VERSION | typeof WALLET_VERSION | typeof REPEATS_VERSION, scale: typeof RECORDS_SCALE,
  workspace_id: string, revision: number, saved_at: string, accounts: Account[], commitments: Commitment[], payments: Payment[],
  budgets?: Budget[], holds?: Hold[],                                                // left out when there are none
  repeats?: Repeat[],                                                                // the same. Only in version 3; the type is in repeats.ts
  trial_network?: Network                                                            // only of a test network, and only if no account says it: the figures are from a trial, not real money
  left_out?: string[]                                                                // this file has one currency; the records it came from also have these
}

// What a valid file may contain beyond one open account with dated commitments and their payments.
export const FEATURES = ['undated_commitments', 'payments_in_doubt', 'payments_without_commitment', 'several_units',
  'several_accounts_in_one_unit', 'closed_accounts', 'settled_without_payment', 'holds', 'budgets', 'wallet_readings', 'payment_matches', 'payments_elsewhere', 'left_out', 'trial_network', 'repeats'] as const
export type Feature = typeof FEATURES[number]
// Names kept free for later. No program can read them yet, so a file that uses one is refused whatever the program supports.
export const RESERVED = ['wallet_accounts', 'payment_references', 'import_sources'] as const
export type Reserved = typeof RESERVED[number]
export type Limit = 'decimals' | 'open_commitments'

export type Program = {supports: readonly Feature[], maxDecimals?: number, maxOpenCommitments?: number}
export type Contents = {
  accounts: number, units: string[], commitments: Record<Status, number>, payments: Record<Payment['status'], number>, budgets?: number, holds?: number, repeats?: number, network?: Network, left_out?: string[],
  decimals: number, features: Feature[],
  times_in_future: string[],   // the places of all times but due dates that lie ahead of now: "check the clock of this computer"
  balance_needed: string[]     // the accounts whose balance still counts an undone payment and must be entered again
}
export type RefusalCode = 'too_large' | 'not_json' | 'duplicate_field' | 'not_records' | 'newer_version' | 'invalid_version' |
  'invalid_object' | 'invalid_list' | 'too_many_rows' | 'unknown_field' | 'missing_field' | 'invalid_value' | 'invalid_id' | 'duplicate_id' |
  'unknown_reference' | 'invalid_unit' | 'invalid_amount' | 'amount_out_of_range' | 'zero_amount' | 'invalid_time' |
  'invalid_label' | 'contradiction' | 'unsupported'
// field: where the fault is, such as "commitments[2].due_at". names: only with 'unsupported', everything the program cannot read.
// found: the same names with the number of entries that need them, and the place of the first one.
//   decimals: the amounts with too many places. open_commitments: all open ones, and the first one that is too much. A repeat counts as one,
//   with all its entries: see placesOf().
export type Found = {name: Feature | Reserved | Limit, count: number, first: string}
export type Refusal = {ok: false, code: RefusalCode, field: string | null, names: Found['name'][], found?: Found[]}
export type ReadResult = {ok: true, records: Records, contents: Contents} | Refusal
export type WriteResult = {ok: true, text: string, contents: Contents} | Refusal

class Refused extends Error {
  code: RefusalCode
  field: string | null
  constructor(code: RefusalCode, field: string | null) { super(code); this.code = code; this.field = field }
}
const refuse = (code: RefusalCode, field: string | null = null): never => { throw new Refused(code, field) }
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
// A field name can come from a foreign file: shortened, and without characters that could disturb a message.
const child = (at: string, key: string) => (at ? at + '.' : '') + key.slice(0, 40).replace(/[^A-Za-z0-9_-]/g, '?')

// One rule for labels in every program. Labels are shown to people and read by AI apps, so invisible and direction-changing
// characters are refused. A wallet address is refused because the file promises to hold none.
export type LabelProblem = 'empty' | 'too_long' | 'characters' | 'address'
// What is visible is not asked for by its class: every program knows another version of Unicode, and a new emoji must not make a
// file unreadable in an older one. Only marks and spaces alone are no label, also with a joiner between them.
// Everything that is not drawn. Four of them are needed inside words and emoji and have a rule of their own.
const HIDDEN = /[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}\u2800\ufffd]/u, JOINER = /[\u200c\u200d]/g, STYLE = /[\ufe0e\ufe0f]/g
export function labelProblem(value: unknown): LabelProblem | null {
  if (typeof value !== 'string') return 'characters'
  if (value.length > 2 * MAX_LABEL) return 'too_long'       // before anything slower
  if (value.trim() === '') return 'empty'
  if ([...value].length > MAX_LABEL) return 'too_long'
  const drawn = value.replace(JOINER, '').replace(STYLE, '')
  if (value !== value.trim() || HIDDEN.test(drawn) || !/[^\p{M}\p{Z}]/u.test(drawn)) return 'characters'
  // A joiner stands between two other characters, a style mark behind one, and never two of them in a row.
  if (/(?:^|[\s\u200c\u200d])[\u200c\u200d]|[\u200c\u200d](?:\s|$)|(?:^|[\s\u200c\u200d\ufe0e\ufe0f])[\ufe0e\ufe0f]/.test(value)) return 'characters'
  return /[0-9a-f]{40}/i.test(value) ? 'address' : null
}

// How many decimal places an amount uses: '1500000000000000000' (1.5) uses 1.
export const decimalsUsed = (amount: string): number => amount === '0' ? 0 : Math.max(0, RECORDS_SCALE - /0*$/.exec(amount)![0].length)

// One walk over the characters of a text, without a regular expression: those run out of memory on a text of millions.
// Before parsing: nesting that no records file has is refused, because building it costs seconds and gigabytes.
// After parsing (names): JSON.parse keeps the last of two fields with the same name and drops the first without a word, and it
// rounds 7.0000000000000000001 to 7. The text is valid JSON then, so a text followed by a colon is a field name.
const QUOTE = 34, BACKSLASH = 92, COLON = 58
const isSpace = (c: number) => c === 32 || (c >= 9 && c <= 13)
const isNumber = (c: number) => (c >= 48 && c <= 57) || c === 43 || c === 45 || c === 46 || c === 69 || c === 101   // 0-9 + - . E e
function walk(text: string, names: boolean): void {
  const open: Set<string>[] = []
  let depth = 0, field = ''
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i)
    if (c === QUOTE) {
      let end = i
      for (let escaped = true; escaped;) {
        end = text.indexOf('"', end + 1)
        if (end < 0) return                                 // cut off: JSON.parse says so
        let slashes = 0
        while (text.charCodeAt(end - 1 - slashes) === BACKSLASH) slashes++
        escaped = slashes % 2 === 1
      }
      if (names) {
        let next = end + 1
        while (isSpace(text.charCodeAt(next))) next++
        if (text.charCodeAt(next) === COLON) {
          field = JSON.parse(text.slice(i, end + 1)) as string
          const known = open[depth] ??= new Set()
          if (known.has(field)) refuse('duplicate_field', child('', field))
          known.add(field)
        }
      }
      i = end
    } else if (c === 123 || c === 91) {                     // { [
      if (++depth > MAX_DEPTH) refuse('not_records')
      delete open[depth]
    } else if (c === 125 || c === 93) depth--               // } ]
    else if (names && isNumber(c) && (c === 45 || c < 58 && c > 47)) {
      let end = i + 1
      while (isNumber(text.charCodeAt(end))) end++
      const written = text.slice(i, end)
      if (String(Number(written)) !== written) refuse('invalid_value', child('', field))
      i = end - 1
    }
  }
}

// Is it a records file at all, and of a version this module knows? Before anything else is judged.
function checkHead(value: unknown): void {
  if (!isObject(value) || value.format !== RECORDS_FORMAT) return refuse('not_records')
  if (!Number.isSafeInteger(value.version) || (value.version as number) < 1) refuse('invalid_version', 'version')
  if ((value.version as number) > REPEATS_VERSION) refuse('newer_version', 'version')
}

const HOLD_CONFLICTS = ['other_hold', 'late', 'separate_payment']     // these only arise with holds
type Check = (value: unknown, at: string) => void
type Place = {value: string, at: string}
type Fields = Record<string, Check>
type ReservedFields = Record<string, Reserved | Feature>

// Checks a whole value and returns a clean copy in a fixed order. Throws Refused for the first fault.
// knows: whether the program uses holds, budgets and repeats. If not, they are named as such and nothing is said about what is inside.
type Knows = {holds: boolean, budgets: boolean, repeats: boolean}
function check(value: unknown, now: string, knows: Knows): {records: Records, contents: Contents, found: Found[], amounts: Place[], open: string[]} {
  const latest = utcInstant(now) + CLOCK_TOLERANCE_MS
  const times_in_future: string[] = []
  // What needs a later version. A list of its own says how many there are; without one the rows that mention it are counted.
  const reserved = new Map<Reserved | Feature, {rows: Set<string>, listed: number | null, first: string}>()
  const reserve = (name: Reserved | Feature, at: string, listed: number | null = null) => {
    const seen = reserved.get(name) ?? {rows: new Set<string>(), listed, first: at}
    seen.rows.add(at.split('.')[0])
    reserved.set(name, seen)
  }

  const orNull = (inner: Check): Check => (v, at) => { if (v !== null) inner(v, at) }
  const oneOf = (list: readonly unknown[]): Check => (v, at) => { if (!list.includes(v)) refuse('invalid_value', at) }
  const amount: Check = (v, at) => {
    try { parseAtomic(v, 'amount') } catch (e) { refuse(e instanceof DomainError && e.code === 'amount_out_of_range' ? e.code : 'invalid_amount', at) }
  }
  const aboveZero: Check = (v, at) => { amount(v, at); if (v === '0') refuse('zero_amount', at) }
  // Only the one written form is accepted: UTC, whole seconds, a real date. A time with another zone is refused, not converted.
  const instant: Check = (v, at) => {
    try { if (parseInstant(v) === v) return } catch { /* refused below */ }
    refuse('invalid_time', at)
  }
  const past: Check = (v, at) => { instant(v, at); if (utcInstant(v) > latest) times_in_future.push(at) }
  const counter: Check = (v, at) => { if (!Number.isSafeInteger(v) || (v as number) < 1 || (v as number) > MAX_REVISION) refuse('invalid_value', at) }
  const id = (prefix: string): Check => (v, at) => {
    if (typeof v !== 'string' || !new RegExp(`^${prefix}_[0-9a-f]{32}$`).test(v)) refuse('invalid_id', at)
  }
  const unit: Check = (v, at) => { if (typeof v !== 'string' || !/^[A-Z][A-Z0-9]{0,9}$/.test(v)) refuse('invalid_unit', at) }
  const label: Check = (v, at) => { if (labelProblem(v)) refuse('invalid_label', at) }
  // What only version 2 or 3 has. In version 1 these names are as unknown as they are to an earlier program.
  const wallet = isObject(value) && (value.version === WALLET_VERSION || value.version === REPEATS_VERSION), repeating = isObject(value) && value.version === REPEATS_VERSION
  // The currencies that this file does not hold, each once.
  const others: Check = (v, at) => {
    list(MAX_ACCOUNTS - 1, unit)(v, at)
    const names = v as string[], twice = names.findIndex((x, i) => names.indexOf(x) < i)
    if (!names.length) refuse('invalid_value', at)
    if (twice >= 0) refuse('contradiction', `${at}[${twice}]`)
  }
  const day: Check = (v, at) => { if (typeof v !== 'string') refuse('invalid_time', at); past(v + 'T00:00:00Z', at) }
  const calendarDay: Check = (v, at) => { if (typeof v !== 'string') refuse('invalid_time', at); instant(v + 'T00:00:00Z', at) }
  const month: Check = (v, at) => { if (!isMonth(v)) refuse('invalid_time', at) }
  const between = (least: number, most: number): Check => (v, at) => { if (!Number.isSafeInteger(v) || (v as number) < least || (v as number) > most) refuse('invalid_value', at) }
  const period: Check = (v, at) => { if (typeof v !== 'string' || !/^(all|undated|[0-9]{4}-(0[1-9]|1[0-2]))$/.test(v)) refuse('invalid_value', at) }
  const duration = (least: number): Check => (v, at) => { if (!Number.isSafeInteger(v) || (v as number) < least || (v as number) > MAX_HOLD_MS) refuse('invalid_value', at) }

  const unknown = (name: Feature): Check => (v, at) => { if (v !== null) reserve(name, at) }
  const onBudget: Fields = knows.budgets ? {budget_id: id('bud'), budget_period: period} : {}, noBudget: ReservedFields = knows.budgets ? {} : {budget_id: 'budgets', budget_period: 'budgets'}
  // The hold that a commitment or a payment came from has ended, so it is not in the file and must not be named.
  const ended: Check = (_, at) => refuse('unknown_reference', at)

  // Exactly the listed fields. A reserved name may be there as long as it says nothing: null, or an empty list.
  // An optional field may be missing, and null says the same.
  const object = (fields: Fields, later: ReservedFields = {}, optional: Fields = {}): Check => (v, at) => {
    if (!isObject(v)) return refuse('invalid_object', at || null)
    for (const key of Object.keys(v)) {
      if (Object.hasOwn(fields, key)) continue
      if (Object.hasOwn(optional, key)) { if (v[key] !== null && v[key] !== undefined) optional[key](v[key], child(at, key)); continue }
      if (!Object.hasOwn(later, key)) refuse('unknown_field', child(at, key))
      const inside = v[key]
      if (inside === null || inside === undefined || (Array.isArray(inside) && inside.length === 0)) continue
      if (at === '' && Array.isArray(inside)) reserve(later[key], `${key}[0]`, inside.length)
      else reserve(later[key], child(at, key))
    }
    for (const key of Object.keys(fields)) {
      if (!Object.hasOwn(v, key) || v[key] === undefined) refuse('missing_field', child(at, key))
      fields[key](v[key], child(at, key))
    }
  }
  const list = (max: number, entry: Check): Check => (v, at) => {
    if (!Array.isArray(v)) return refuse('invalid_list', at)
    if (v.length > max) refuse('too_many_rows', at)
    for (let i = 0; i < v.length; i++) entry(v[i], `${at}[${i}]`)
  }

  checkHead(value)
  object({
    format: oneOf([RECORDS_FORMAT]), version: oneOf([RECORDS_VERSION, WALLET_VERSION, REPEATS_VERSION]), scale: oneOf([RECORDS_SCALE]),
    workspace_id: id('wsp'), revision: counter, saved_at: past,
    accounts: list(MAX_ACCOUNTS, object({
      id: id('acc'), unit, label: orNull(label), is_default: oneOf([true, false]), status: oneOf(['open', 'closed']), revision: counter, created_at: past,
      balance: orNull(object({amount, as_of: orNull(past), recorded_at: past}, {...(wallet ? {} : {source: 'wallet_accounts' as const}), block_number: 'wallet_accounts',
        block_hash: 'wallet_accounts', block_time: 'wallet_accounts', finality: 'wallet_accounts'}, wallet ? {source: oneOf(['wallet'])} : {})),
      reserve: orNull(object({amount, recorded_at: past}))
    }, {chain_id: 'wallet_accounts', address: 'wallet_accounts', asset_ref: 'wallet_accounts', asset_decimals: 'wallet_accounts'},
    wallet ? {network: oneOf(Object.keys(NETWORKS)), wallet_unit: oneOf(WALLET_UNITS), failed_reading: object({at: past, reason: oneOf(READING_FAILURES)})} : {})),
    // Zero would be a commitment that cannot be paid, or one that opens again at nothing. Only a settled one has nothing left.
    commitments: list(MAX_ROWS, (row, at) => object({
      id: id('obl'), account_id: id('acc'), category: oneOf(CATEGORIES), status: oneOf(STATUSES),
      outstanding: isObject(row) && row.status === 'settled' ? amount : aboveZero, due_at: orNull(instant), label: orNull(label), revision: counter, created_at: past
    }, {source_ns: 'import_sources', source_id: 'import_sources', ...noBudget, ...(knows.holds ? {} : {from_hold: 'holds'})}, {...onBudget, ...(knows.holds ? {from_hold: ended} : {})})(row, at)),
    payments: list(MAX_ROWS, object({
      id: id('pay'), account_id: id('acc'), amount: aboveZero, paid_at: orNull(past), commitment_id: orNull(id('obl')), covered: orNull(amount),
      in_balance: oneOf(['yes', 'no', 'unknown']), status: oneOf(['recorded', 'voided']), revision: counter, created_at: past,
      conflict: (v, at) => { if (!knows.holds && HOLD_CONFLICTS.includes(v as string)) reserve('holds', at); else oneOf([null, 'already_settled', ...HOLD_CONFLICTS])(v, at) }
    }, {external_ref: 'payment_references', ...noBudget, ...(knows.holds ? {} : {hold_id: 'holds'})}, {...onBudget, ...(knows.holds ? {hold_id: ended} : {}), ...(wallet ? {match: object({day}), paid_elsewhere: oneOf([true])} : {})}))
  }, {...(knows.holds ? {} : {holds: 'holds'}), ...(knows.budgets ? {} : {budgets: 'budgets'}), ...(repeating && !knows.repeats ? {repeats: 'repeats'} : {})}, {
    ...(wallet && {left_out: others, trial_network: oneOf(Object.keys(NETWORKS).filter(isTestNetwork))}),
    ...(knows.budgets && {budgets: list(MAX_FEW, object({
      id: id('bud'), unit, account_id: orNull(id('acc')), label: orNull(label), limit_amount: amount, period: oneOf(['once', 'month']), status: oneOf(['open', 'closed']),
      revision: counter, created_at: past
    }))}),
    ...(knows.holds && {holds: list(MAX_FEW, object({
      id: id('hld'), account_id: id('acc'), amount: aboveZero, commitment_id: orNull(id('obl')), budget_id: knows.budgets ? orNull(id('bud')) : unknown('budgets'), budget_period: knows.budgets ? orNull(period) : unknown('budgets'),
      state: oneOf(['active', 'paying']), ttl_ms: duration(1), left_ms: duration(0), newer_balance: oneOf([true, false]), label: orNull(label), revision: counter, created_at: past
    }))}),
    ...(repeating && knows.repeats && {repeats: list(MAX_FEW, object({
      id: id('rep'), account_id: id('acc'), category: oneOf(CATEGORIES), amount: aboveZero, label: orNull(label), every_months: oneOf(STEPS), day: between(1, 31), first: month, last: orNull(month),
      days_before: between(1, MAX_DAYS_BEFORE), revision: counter, created_at: past
    }, knows.budgets ? {} : {budget_id: 'budgets'}, {counts_from: calendarDay, ...(knows.budgets ? {budget_id: id('bud')} : {})}))})
  })(value, '')
  const file = value as unknown as Records, allBudgets = knows.budgets ? file.budgets ?? [] : [], allHolds = knows.holds ? file.holds ?? [] : [], allRepeats = repeating && knows.repeats ? file.repeats ?? [] : []

  // Links between the rows. Each fault names the row that points to the wrong place.
  const accounts = new Map<string, Account>(), commitments = new Map<string, Commitment>(), payments = new Set<string>()
  const network = wallet ? file.accounts.find(a => a.network)?.network : undefined
  const left_out = wallet && file.left_out ? [...file.left_out].sort() : null
  if (file.trial_network && network) refuse('contradiction', 'trial_network')
  if (wallet && !repeating && !network && !left_out && !file.trial_network) refuse('contradiction', 'version')  // such a file is version 1, so it opens everywhere
  if (repeating && !file.repeats?.length) refuse('contradiction', 'version')                                    // the same: version 1 or 2
  if (left_out && new Set(file.accounts.map(a => a.unit)).size !== 1) refuse('contradiction', 'left_out')
  if (left_out) { const here = file.left_out!.indexOf(file.accounts[0].unit); if (here >= 0) refuse('contradiction', `left_out[${here}]`) }
  const defaults = new Set<string>(), paid = new Set<string>(), toCorrect = new Set<string>()
  file.accounts.forEach((a, i) => {
    const at = `accounts[${i}]`
    if (accounts.has(a.id)) refuse('duplicate_id', at + '.id')
    if (a.is_default && defaults.has(a.unit)) refuse('contradiction', at + '.is_default')
    if (a.balance?.as_of && a.balance.as_of > a.balance.recorded_at) refuse('contradiction', at + '.balance.as_of')
    if (wallet && a.network && (a.network !== network || !(WALLET_UNITS as readonly string[]).includes(a.unit))) refuse('contradiction', at + '.network')
    if (wallet && a.network && !a.wallet_unit) refuse('missing_field', at + '.wallet_unit')
    if (wallet && a.wallet_unit && (!a.network || a.wallet_unit !== a.unit)) refuse('contradiction', at + '.wallet_unit')
    if (wallet && a.balance?.source && (!a.network || a.balance.as_of === null)) refuse('contradiction', at + '.balance.source')
    if (a.failed_reading && !a.balance?.source) refuse('contradiction', at + '.failed_reading')
    if (a.is_default) defaults.add(a.unit)
    accounts.set(a.id, a)
  })
  file.commitments.forEach((c, i) => {
    const at = `commitments[${i}]`
    if (commitments.has(c.id)) refuse('duplicate_id', at + '.id')
    if (!accounts.has(c.account_id)) refuse('unknown_reference', at + '.account_id')
    commitments.set(c.id, c)
  })
  file.payments.forEach((p, i) => {
    const at = `payments[${i}]`
    if (payments.has(p.id)) refuse('duplicate_id', at + '.id')
    payments.add(p.id)
    const account = accounts.get(p.account_id) ?? refuse('unknown_reference', at + '.account_id')
    if (p.commitment_id !== null && commitments.get(p.commitment_id)?.account_id !== p.account_id) refuse('unknown_reference', at + '.commitment_id')
    if ((p.commitment_id === null) !== (p.covered === null)) refuse('contradiction', at + '.covered')
    if (p.covered !== null && parseAtomic(p.covered) > parseAtomic(p.amount)) refuse('contradiction', at + '.covered')
    if (p.conflict === 'already_settled' && p.covered !== '0') refuse('contradiction', at + '.conflict')
    if (p.status === 'recorded' && p.in_balance !== 'no' && account.balance === null) refuse('contradiction', at + '.in_balance')
    if (p.match && (!account.network || p.status !== 'recorded')) refuse('contradiction', at + '.match')
    if (p.paid_elsewhere && (!account.network || p.status !== 'recorded' || p.in_balance !== 'yes' || p.match)) refuse('contradiction', at + '.paid_elsewhere')
    if (p.status === 'recorded' && p.commitment_id !== null && p.covered !== '0') paid.add(p.commitment_id)
    if (p.status === 'voided' && p.in_balance === 'yes' && account.balance !== null) toCorrect.add(account.id)
  })

  // Where a row counts follows from its budget. A payment always has a month, the others may have no date.
  const budgets = new Map<string, Budget>(), holds = new Set<string>(), unitOf = (account_id: string) => accounts.get(account_id)!.unit
  allBudgets.forEach((b, i) => {
    const at = `budgets[${i}]`
    if (budgets.has(b.id)) refuse('duplicate_id', at + '.id')
    if (b.account_id !== null && accounts.get(b.account_id)?.unit !== b.unit) refuse('unknown_reference', at + '.account_id')
    if (left_out && b.unit !== file.accounts[0].unit) refuse('contradiction', at + '.unit')      // a part has one currency
    budgets.set(b.id, b)
  })
  const placed = (row: {account_id: string, budget_id?: string | null, budget_period?: string | null}, at: string, undated: boolean) => {
    if (!knows.budgets) return
    const {budget_id = null, budget_period = null} = row
    if ((budget_id === null) !== (budget_period === null)) refuse('contradiction', at + '.budget_period')
    if (budget_id === null) return
    const b = budgets.get(budget_id) ?? refuse('unknown_reference', at + '.budget_id')
    if (b.unit !== unitOf(row.account_id) || (b.account_id !== null && b.account_id !== row.account_id)) refuse('contradiction', at + '.budget_id')
    if ((b.period === 'once') !== (budget_period === 'all') || (budget_period === 'undated' && !undated)) refuse('contradiction', at + '.budget_period')
  }
  file.commitments.forEach((c, i) => {
    placed(c, `commitments[${i}]`, true)
    if (knows.budgets && c.budget_period && c.budget_period !== 'all' && c.budget_period !== (c.due_at === null ? 'undated' : c.due_at.slice(0, 7))) refuse('contradiction', `commitments[${i}].budget_period`)
  })
  file.payments.forEach((p, i) => placed(p, `payments[${i}]`, false))
  allHolds.forEach((h, i) => {
    const at = `holds[${i}]`
    if (holds.has(h.id)) refuse('duplicate_id', at + '.id')
    holds.add(h.id)
    const account = accounts.get(h.account_id) ?? refuse('unknown_reference', at + '.account_id')
    // A commitment on which money is held cannot be cancelled.
    if (h.commitment_id !== null) {
      const c = commitments.get(h.commitment_id)
      if (c?.account_id !== h.account_id) refuse('unknown_reference', at + '.commitment_id')
      if (c!.status === 'cancelled') refuse('contradiction', at + '.commitment_id')
    }
    placed(h, at, true)
    if (h.left_ms > h.ttl_ms || (h.state === 'active' && h.left_ms === 0)) refuse('contradiction', at + '.left_ms')
    if (h.newer_balance && (h.state !== 'paying' || account.balance === null)) refuse('contradiction', at + '.newer_balance')
  })

  // A repeat: its ID says its first month, its last month is one of its months, and two rules of one repeat have one rhythm and no month in common.
  // An entry of a repeat that is stored belongs to the same account, and its ID ends with a month.
  const series = new Map<string, Repeat[]>()
  allRepeats.forEach((r, i) => {
    const at = `repeats[${i}]`, others = series.get(seriesOf(r.id)) ?? []
    if (allRepeats.findIndex(x => x.id === r.id) < i) refuse('duplicate_id', at + '.id')
    if (monthIn(r.id) !== r.first) refuse('contradiction', at + '.first')
    if (r.last !== null && !hasMonth({...r, last: null}, r.last)) refuse('contradiction', at + '.last')
    if (!startFits(r)) refuse('contradiction', at + '.counts_from')
    if (!accounts.has(r.account_id) || others.some(x => x.account_id !== r.account_id)) refuse(accounts.has(r.account_id) ? 'contradiction' : 'unknown_reference', at + '.account_id')
    if (others.some(x => !sameRhythm(x, r))) refuse('contradiction', at + '.every_months')
    if (others.some(x => (x.last === null || r.first <= x.last) && (r.last === null || x.first <= r.last))) refuse('contradiction', at + '.first')
    if (knows.budgets && r.budget_id) {
      const b = budgets.get(r.budget_id) ?? refuse('unknown_reference', at + '.budget_id')
      if (b.unit !== unitOf(r.account_id) || (b.account_id !== null && b.account_id !== r.account_id)) refuse('contradiction', at + '.budget_id')
    }
    series.set(seriesOf(r.id), [...others, r])
  })
  if (series.size) file.commitments.forEach((c, i) => {
    const rules = series.get(seriesOf(c.id))
    if (rules && monthIn(c.id) === null) refuse('contradiction', `commitments[${i}].id`)
    if (rules && rules[0].account_id !== c.account_id) refuse('contradiction', `commitments[${i}].account_id`)
  })

  const where = <T>(rows: T[], name: string, test: (row: T, i: number) => boolean) => rows.flatMap((row, i) => test(row, i) ? [`${name}[${i}]`] : [])
  const units = [...new Set(file.accounts.map(a => a.unit))]
  const uses: Record<Feature, string[]> = {
    undated_commitments: where(file.commitments, 'commitments', c => c.due_at === null),
    payments_in_doubt: where(file.payments, 'payments', p => p.status === 'recorded' && p.in_balance === 'unknown'),
    payments_without_commitment: where(file.payments, 'payments', p => p.commitment_id === null),
    several_units: where(file.accounts, 'accounts', a => a.unit !== units[0]),
    several_accounts_in_one_unit: where(file.accounts, 'accounts', (a, i) => file.accounts.findIndex(b => b.unit === a.unit) < i),
    closed_accounts: where(file.accounts, 'accounts', a => a.status === 'closed'),
    settled_without_payment: where(file.commitments, 'commitments', c => c.status === 'settled' && (c.outstanding !== '0' || !paid.has(c.id))),
    holds: !knows.holds ? [] : allHolds.length ? where(allHolds, 'holds', () => true) : where(file.payments, 'payments', p => HOLD_CONFLICTS.includes(p.conflict!)),
    budgets: where(allBudgets, 'budgets', () => true),
    wallet_readings: where(file.accounts, 'accounts', a => !!a.network),
    payment_matches: where(file.payments, 'payments', p => !!p.match),
    payments_elsewhere: where(file.payments, 'payments', p => !!p.paid_elsewhere),
    left_out: (left_out ?? []).map((_, i) => `left_out[${i}]`), trial_network: file.trial_network ? ['trial_network'] : [],
    repeats: where(allRepeats, 'repeats', () => true)
  }
  const found: Found[] = [
    ...(['holds', 'budgets', 'repeats', ...RESERVED] as const).flatMap(name => { const r = reserved.get(name); return r ? [{name, count: r.listed ?? r.rows.size, first: r.first}] : [] }),
    ...FEATURES.filter(f => uses[f].length).map(name => ({name, count: uses[name].length, first: uses[name][0]}))
  ]
  const amounts: Place[] = []
  const add = (value: string | null | undefined, at: string) => { if (value) amounts.push({value, at}) }
  file.accounts.forEach((a, i) => { add(a.balance?.amount, `accounts[${i}].balance.amount`); add(a.reserve?.amount, `accounts[${i}].reserve.amount`) })
  file.commitments.forEach((c, i) => add(c.outstanding, `commitments[${i}].outstanding`))
  file.payments.forEach((p, i) => { add(p.amount, `payments[${i}].amount`); add(p.covered, `payments[${i}].covered`) })
  allBudgets.forEach((b, i) => add(b.limit_amount, `budgets[${i}].limit_amount`))
  allHolds.forEach((h, i) => add(h.amount, `holds[${i}].amount`))
  allRepeats.forEach((r, i) => add(r.amount, `repeats[${i}].amount`))
  const contents: Contents = {
    accounts: file.accounts.length, units: units.sort(),
    commitments: {open: 0, settled: 0, cancelled: 0}, payments: {recorded: 0, voided: 0},
    decimals: amounts.reduce((most, a) => Math.max(most, decimalsUsed(a.value)), 0), features: FEATURES.filter(f => uses[f].length),
    times_in_future, balance_needed: [...toCorrect]
  }
  for (const c of file.commitments) contents.commitments[c.status]++
  for (const p of file.payments) contents.payments[p.status]++
  if (network ?? file.trial_network) contents.network = network ?? file.trial_network
  if (left_out) contents.left_out = left_out
  if (allBudgets.length) contents.budgets = allBudgets.length
  if (allHolds.length) contents.holds = allHolds.length
  if (allRepeats.length) contents.repeats = allRepeats.length

  // A copy with a fixed order of fields, so the same records always give the same text.
  const counted = (row: {budget_id?: string | null, budget_period?: string | null}) => row.budget_id ? {budget_id: row.budget_id, budget_period: row.budget_period!} : {}
  const records: Records = {
    format: RECORDS_FORMAT, version: allRepeats.length ? REPEATS_VERSION : network || left_out || file.trial_network ? WALLET_VERSION : RECORDS_VERSION, scale: RECORDS_SCALE, workspace_id: file.workspace_id, revision: file.revision, saved_at: file.saved_at,
    ...(left_out ? {left_out} : {}), ...(file.trial_network ? {trial_network: file.trial_network} : {}),
    accounts: file.accounts.map(a => ({
      id: a.id, unit: a.unit, label: a.label, is_default: a.is_default, status: a.status, revision: a.revision, created_at: a.created_at,
      balance: a.balance && {amount: a.balance.amount, as_of: a.balance.as_of, recorded_at: a.balance.recorded_at, ...(a.balance.source ? {source: a.balance.source} : {})},
      reserve: a.reserve && {amount: a.reserve.amount, recorded_at: a.reserve.recorded_at},
      ...(a.network ? {network: a.network, wallet_unit: a.wallet_unit} : {}), ...(a.failed_reading ? {failed_reading: {at: a.failed_reading.at, reason: a.failed_reading.reason}} : {})
    })),
    commitments: file.commitments.map(c => ({
      id: c.id, account_id: c.account_id, category: c.category, status: c.status, outstanding: c.outstanding, due_at: c.due_at, label: c.label,
      revision: c.revision, created_at: c.created_at, ...counted(c)
    })),
    payments: file.payments.map(p => ({
      id: p.id, account_id: p.account_id, amount: p.amount, paid_at: p.paid_at, commitment_id: p.commitment_id, covered: p.covered,
      in_balance: p.in_balance, conflict: p.conflict, status: p.status, revision: p.revision, created_at: p.created_at, ...counted(p),
      ...(p.match ? {match: {day: p.match.day}} : {}), ...(p.paid_elsewhere ? {paid_elsewhere: true as const} : {})
    })),
    ...(allBudgets.length ? {budgets: allBudgets.map(b => ({
      id: b.id, unit: b.unit, account_id: b.account_id, label: b.label, limit_amount: b.limit_amount, period: b.period, status: b.status, revision: b.revision, created_at: b.created_at
    }))} : {}),
    ...(allHolds.length ? {holds: allHolds.map(h => ({
      id: h.id, account_id: h.account_id, amount: h.amount, commitment_id: h.commitment_id, budget_id: h.budget_id, budget_period: h.budget_period, state: h.state,
      ttl_ms: h.ttl_ms, left_ms: h.left_ms, newer_balance: h.newer_balance, label: h.label, revision: h.revision, created_at: h.created_at
    }))} : {}),
    ...(allRepeats.length ? {repeats: allRepeats.map(r => ({
      id: r.id, account_id: r.account_id, category: r.category, amount: r.amount, label: r.label, every_months: r.every_months, day: r.day, first: r.first, last: r.last, days_before: r.days_before,
      ...(r.counts_from ? {counts_from: r.counts_from} : {}), ...(r.budget_id ? {budget_id: r.budget_id} : {}), revision: r.revision, created_at: r.created_at
    }))} : {})
  }
  return {records, contents, found, amounts, open: placesOf(file.commitments, allRepeats)}
}

const failed = (error: unknown): Refusal => {
  if (error instanceof Refused) return {ok: false, code: error.code, field: error.field, names: []}
  throw error
}
const isReserved = (f: Found) => (RESERVED as readonly string[]).includes(f.name)
const unsupported = (found: Found[]): Refusal => ({ok: false, code: 'unsupported', field: null, names: found.map(f => f.name), found})

// Reads the text of a file, or the same text kept in a browser. now: the present time, as YYYY-MM-DDTHH:MM:SSZ.
export function readRecords(text: string, program: Program, now: string): ReadResult {
  try {
    if (text.length > MAX_FILE_LENGTH) refuse('too_large')
    const body = text.startsWith('\ufeff') ? text.slice(1) : text   // some editors put this mark in front of a text
    walk(body, false)
    let value: unknown
    try { value = JSON.parse(body) } catch { refuse('not_json') }    // foreign, damaged or cut off
    checkHead(value)
    walk(body, true)
    const {records, contents, found, amounts, open} = check(value, now, {holds: program.supports.includes('holds'), budgets: program.supports.includes('budgets'), repeats: program.supports.includes('repeats')})
    const missing = found.filter(f => isReserved(f) || !(program.supports as readonly string[]).includes(f.name))
    const {maxDecimals = RECORDS_SCALE, maxOpenCommitments = Infinity} = program
    const finer = amounts.filter(a => decimalsUsed(a.value) > maxDecimals)
    if (finer.length) missing.push({name: 'decimals', count: finer.length, first: finer[0].at})
    if (open.length > maxOpenCommitments) missing.push({name: 'open_commitments', count: open.length, first: open[maxOpenCommitments]})
    return missing.length ? unsupported(missing) : {ok: true, records, contents}
  } catch (error) { return failed(error) }
}

// Writes the text of a file. It passes through the same checks, so no program can save a file that cannot be opened again,
// and a row with something the file has no place for is refused instead of losing it. The version follows from what is in it.
export function writeRecords(value: Records, now: string): WriteResult {
  try {
    const {repeats, ...rest} = value, repeating = repeats !== undefined && !(Array.isArray(repeats) && !repeats.length)   // an empty list is left out
    const version = repeating ? REPEATS_VERSION : value.left_out || value.trial_network || Array.isArray(value.accounts) && value.accounts.some(a => a?.network) ? WALLET_VERSION : RECORDS_VERSION
    const {records, contents, found} = check({...rest, version, ...(repeating && {repeats})}, now, {holds: true, budgets: true, repeats: true})
    if (found.some(isReserved)) return unsupported(found.filter(isReserved))
    return {ok: true, text: JSON.stringify(records, null, 2) + '\n', contents}   // always shorter than MAX_FILE_LENGTH, see the row limits
  } catch (error) { return failed(error) }
}

// Two record sets side by side, by ID and whatever the order of the rows: what only one of them has, and what differs.
// What a file says it leaves out (left_out) is not compared: two sets with the same rows are the same. contents.left_out shows it. Nor is
// trial_network, which contents.network shows.
// `fields` names what a person entered or what counts, such as 'outstanding' or 'balance.amount'. The bookkeeping (revision and the
// times of saving) is left out: two sets that differ in nothing else are the same records. Two times of saving do count, because
// they stand in for a date nobody stated: 'balance.recorded_at' where as_of is null in both, 'created_at' where paid_at is.
// An entry of a repeat that is stored in one set and only follows from the rule in the other is the same entry: it is compared with what the
// rule says there. So a month that was paid in one of them shows as a difference of that month, not as a month that the other one lacks.
export type Difference<T> = {first: T, second: T, fields: string[]}
export type Compared<T> = {only_first: T[], only_second: T[], different: Difference<T>[]}
export type Comparison = {
  same: boolean, same_workspace: boolean, accounts: Compared<Account>, commitments: Compared<Commitment>, payments: Compared<Payment>,
  budgets?: Compared<Budget>, holds?: Compared<Hold>, repeats?: Compared<Repeat>     // only if one of the two sets has any
}
export function compareRecords(first: Records, second: Records): Comparison {
  const compare = <T extends {id: string}>(a: T[], b: T[], view: (row: T, other: T) => Record<string, unknown>): Compared<T> => {
    const inFirst = new Set(a.map(row => row.id)), inSecond = new Map(b.map(row => [row.id, row]))
    return {
      only_first: a.filter(row => !inSecond.has(row.id)), only_second: b.filter(row => !inFirst.has(row.id)),
      different: a.flatMap(row => {
        const other = inSecond.get(row.id)
        if (!other) return []
        const x = view(row, other), y = view(other, row), fields = Object.keys(x).filter(key => x[key] !== y[key])
        return fields.length ? [{first: row, second: other, fields}] : []
      })
    }
  }
  type OnBudget = {budget_id?: string, budget_period?: string}         // named only if one of the two is on a budget
  const budgetOf = (row: OnBudget, other: OnBudget) => row.budget_id || other.budget_id ? {budget_id: row.budget_id ?? null, budget_period: row.budget_period ?? null} : {}
  const accounts = compare(first.accounts, second.accounts, (a, other) => ({unit: a.unit, label: a.label, is_default: a.is_default, status: a.status,
    'balance.amount': a.balance?.amount ?? null, 'balance.as_of': a.balance?.as_of ?? null,
    'balance.recorded_at': a.balance?.as_of === null && other.balance?.as_of === null ? a.balance.recorded_at : null, 'reserve.amount': a.reserve?.amount ?? null,
    'balance.source': a.balance?.source ?? null, network: a.network ?? null, failed_reading: a.failed_reading ? `${a.failed_reading.at} ${a.failed_reading.reason}` : null}))
  const filled = (set: Records, other: Records) => {
    const have = new Set(set.commitments.map(c => c.id))
    return [...set.commitments, ...other.commitments.flatMap(c => {
      const r = have.has(c.id) || !set.repeats ? null : ruleOf(set.repeats, c.id)
      if (!r) return []
      const {budget_id, budget_period, from_hold, ...entry} = entryOf(r, monthIn(c.id)!, set.budgets)
      return [{...entry, ...(budget_id ? {budget_id, budget_period: budget_period!} : {})} as Commitment]
    })]
  }
  const commitments = compare(filled(first, second), filled(second, first), ({revision, created_at, ...c}, other) => ({...c, ...budgetOf(c, other)}))
  const payments = compare(first.payments, second.payments, ({revision, created_at, match, paid_elsewhere, ...p}, other) => ({...p, ...budgetOf(p, other),
    ...(match || other.match ? {match: match?.day ?? null} : {}), ...(paid_elsewhere || other.paid_elsewhere ? {paid_elsewhere: !!paid_elsewhere} : {}), created_at: p.paid_at === null && other.paid_at === null ? created_at : null}))
  const budgets = first.budgets || second.budgets ? compare(first.budgets ?? [], second.budgets ?? [], ({revision, created_at, ...b}) => b) : null
  // The time left always differs.
  const holds = first.holds || second.holds ? compare(first.holds ?? [], second.holds ?? [], ({revision, created_at, ttl_ms, left_ms, ...h}) => h) : null
  const repeats = first.repeats || second.repeats ? compare(first.repeats ?? [], second.repeats ?? [], ({revision, created_at, ...r}) => ({...r, budget_id: r.budget_id ?? null, counts_from: r.counts_from ?? null})) : null
  const same = [accounts, commitments, payments, budgets, holds, repeats].every(c => !c || !c.only_first.length && !c.only_second.length && !c.different.length)
  return {same, same_workspace: first.workspace_id === second.workspace_id, accounts, commitments, payments, ...(budgets && {budgets}), ...(holds && {holds}), ...(repeats && {repeats})}
}
