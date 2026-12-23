// The one public MCP tool: does one more payment fit, after the open commitments and the reserve? Everything comes
// from the caller and nothing is kept. No SDK import here, so the tests of the calculation need no packages.
//
// Every figure is computed by src/core.ts. This file only checks the shape of the input, chooses which rows go into
// which call, and words the answer. An error names the field and the rule, never the value that was sent.
import { DomainError, assess, formatUnits, parseDueDate, parseHumanAmount, projectSchedule } from '../core.ts'

export const DECIMALS = 18            // fine enough for any common currency or token; more digits are refused, never rounded
export const MAX_COMMITMENTS = 100
export const MAX_TEXT = 64            // characters of one amount: checked before any parsing, so long text costs nothing
export const MAX_PROBLEMS = 20        // listed in one answer; problem_count always tells how many there are
const UNIT = '^[A-Za-z][A-Za-z0-9]{0,9}$'
export const TOOL_NAME = 'check_payment'
export const NOTICE = 'Arithmetic on the figures supplied by the caller. TENORLOCK did not check them and keeps no copy. ' +
  'Commitments that were not supplied are not counted. Nothing is reserved, paid or approved, and this is not advice.'

const AMOUNT = 'Decimal text such as "1250" or "1250.50": digits and one dot, no sign, no thousands separators, no currency symbol.'
export const TOOL = {
  title: 'Check a payment',
  description: 'Calculates whether one more payment fits: balance minus open commitments minus reserve, compared with the payment. ' +
    'Use it before agreeing to a payment. It needs the balance, the reserve, every open commitment and the payment, all in one currency. ' +
    'If the user has not given one of them, ask; never guess, and never send "0" or an empty list unless the user said there is none. ' +
    'Do not send names, descriptions, account numbers or wallet addresses. ' +
    'Quote the returned figures instead of recalculating them. A payment that does not fit is a normal result, not an error. ' +
    'Nothing is stored, reserved or paid.',
  annotations: {readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false},
  inputSchema: {
    type: 'object',
    properties: {
      unit: {type: 'string', pattern: UNIT,
        description: 'Currency or token code for all amounts, such as "USD". One unit per call, no conversion. Send "units" if the user named none.'},
      balance: {type: 'string', description: 'Money held now. ' + AMOUNT},
      reserve: {type: 'string', description: 'Amount the user wants to keep untouched. Send "0" only if the user said there is no reserve. ' + AMOUNT},
      commitments: {type: 'array', maxItems: MAX_COMMITMENTS,
        description: 'Every open commitment not yet paid, one entry each. Send [] only if the user said there are none. Do not include the new payment.',
        items: {type: 'object', properties: {
          amount: {type: 'string', description: 'Above zero. ' + AMOUNT},
          due: {type: 'string', description: 'Due date as YYYY-MM-DD, meaning the end of that day in UTC. Leave it out if unknown; never invent one.'}
        }, required: ['amount'], additionalProperties: false}},
      payment: {type: 'string', description: 'The new payment being considered. ' + AMOUNT}
    },
    required: ['unit', 'balance', 'reserve', 'commitments', 'payment'],
    additionalProperties: false
  }
} as const

export type Problem = {field: string, code: string, message: string}
export type ToolResult = {content: {type: 'text', text: string}[], structuredContent: Record<string, unknown>, isError?: true}

const TEXT: Record<string, string> = {
  missing: 'This is missing. Ask the user for it; do not assume a value.',
  not_text: 'Send the amount as text in quotes, such as "1250.50".',
  signed_amount: 'Send the amount without a plus or minus sign.',
  exponent_not_allowed: 'Write the amount in full, without an exponent.',
  ambiguous_separator: 'Use digits and one dot only, without thousands separators.',
  excess_precision: `Use at most ${DECIMALS} decimal places. Nothing is rounded.`,
  amount_out_of_range: 'The amount is too large for this tool.',
  invalid_amount: 'Send digits and at most one dot, such as "1250" or "1250.50", without a currency symbol.',
  zero_amount: 'A commitment must be above zero. Leave out commitments that are already paid.',
  invalid_unit: 'Send a code of 1 to 10 letters or digits that starts with a letter, such as "USD".',
  invalid_list: 'Send a list of commitments, or [] if the user said there are none.',
  too_many: `Send at most ${MAX_COMMITMENTS} commitments. Nothing was calculated from a part of the list.`,
  invalid_entry: 'Each commitment is an object with "amount" and, if known, "due".',
  invalid_date: 'Send a real date as YYYY-MM-DD, or leave "due" out if it is unknown.',
  unknown_field: 'Only unit, balance, reserve, commitments (amount, due) and payment are accepted. Do not send names or descriptions.'
}
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const absent = (v: unknown) => v === undefined || v === null || v === ''

type Row = {id: string, amount: string, dueAt: string | null}
type Input = {unit: string, balance: string, reserve: string, payment: string, rows: Row[]}

// All problems at once, so an agent can ask the user for everything in one question.
function readInput(args: unknown): {input: Input} | {problems: Problem[]} {
  const problems: Problem[] = []
  const problem = (field: string, code: string) => { problems.push({field, code, message: TEXT[code]}) }
  const source = isObject(args) ? args : {}
  const amount = (value: unknown, field: string): string => {
    if (absent(value)) problem(field, 'missing')
    else if (typeof value !== 'string') problem(field, 'not_text')
    else if (value.length > MAX_TEXT) problem(field, 'invalid_amount')
    else try { return parseHumanAmount(value, DECIMALS, field) } catch (error) {
      problem(field, error instanceof DomainError && Object.hasOwn(TEXT, error.code) ? error.code : 'invalid_amount')
    }
    return '0'   // never used: a problem was recorded, so nothing is calculated
  }
  if (absent(source.unit)) problem('unit', 'missing')
  else if (typeof source.unit !== 'string' || !new RegExp(UNIT).test(source.unit)) problem('unit', 'invalid_unit')
  const balance = amount(source.balance, 'balance')
  const reserve = amount(source.reserve, 'reserve')
  const rows: Row[] = []
  const list = source.commitments
  if (absent(list)) problem('commitments', 'missing')
  else if (!Array.isArray(list)) problem('commitments', 'invalid_list')
  else if (list.length > MAX_COMMITMENTS) problem('commitments', 'too_many')
  else list.forEach((entry: unknown, i) => {
    const field = `commitments[${i}]`
    if (!isObject(entry)) return problem(field, 'invalid_entry')
    if (Object.keys(entry).some(k => k !== 'amount' && k !== 'due')) problem(field, 'unknown_field')
    const before = problems.length
    const value = amount(entry.amount, `${field}.amount`)
    if (value === '0' && problems.length === before) problem(`${field}.amount`, 'zero_amount')
    let dueAt: string | null = null
    if (entry.due !== undefined && entry.due !== null) {
      try {
        // core also reads a time of day; the tool promises whole days, so only a plain date goes there.
        if (typeof entry.due !== 'string' || !/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(entry.due)) throw new DomainError('invalid_time')
        dueAt = parseDueDate(entry.due)
      } catch { problem(`${field}.due`, 'invalid_date') }
    }
    rows.push({id: String(i), amount: value, dueAt})
  })
  const payment = amount(source.payment, 'payment')
  if (Object.keys(source).some(k => !Object.hasOwn(TOOL.inputSchema.properties, k))) problem('input', 'unknown_field')
  return problems.length ? {problems} : {input: {unit: source.unit as string, balance, reserve, payment, rows}}
}

const human = (atomic: string) => formatUnits(atomic, DECIMALS)

// Four periods that never overlap: each commitment is in exactly one, so an agent may add them and gets the committed
// total. The rows core puts after day 7 go through core again with 30 days, so nothing is added or subtracted here.
function periods(rows: Row[], asOf: string) {
  const week = projectSchedule('0', '0', rows, asOf, 7)
  const month = projectSchedule('0', '0', rows.filter((_, i) => week.obligations[i].group === 'dueLater'), asOf, 30)
  return {ends: [week.cutoff, month.cutoff], amounts: {overdue: human(week.overdue), due_in_days_0_to_7: human(week.dueWithinWindow),
    due_in_days_8_to_30: human(month.dueWithinWindow), due_after_day_30: human(month.dueLater)}}
}

export function checkPayment(args: unknown, nowMs: number): ToolResult {
  const read = readInput(args)
  if ('problems' in read) {
    const problems = read.problems.slice(0, MAX_PROBLEMS), more = read.problems.length - problems.length
    const text = 'Nothing was calculated. ' + problems.map(p => `${p.field}: ${p.message}`).join(' ') + (more ? ` And ${more} more.` : '')
    return {isError: true, content: [{type: 'text', text}],
      structuredContent: {error: 'invalid_input', problem_count: read.problems.length, problems}}
  }
  const {unit, balance, reserve, payment, rows} = read.input
  const asOf = new Date(nowMs).toISOString().slice(0, 19) + 'Z'
  const r = assess(balance, reserve, rows.map(row => row.amount), payment)
  const m = (atomic: string) => `${human(atomic)} ${unit}`
  const undated = rows.filter(row => row.dueAt === null).length
  const p = undated === 0 ? periods(rows, asOf) : null
  const schedule = p && p.amounts
  const count = `${rows.length} commitment${rows.length === 1 ? '' : 's'}`
  const summary = (r.fits ? `The payment of ${m(payment)} fits: ${m(r.after)} would be left above the reserve.`
    : `The payment of ${m(payment)} does not fit: short by ${m(r.shortfall)}.`) +
    ` Available = balance ${m(balance)} - committed ${m(r.committed)} (${count}) - reserve ${m(reserve)} = ${m(r.available)}.` +
    (r.available.startsWith('-') ? ' Commitments and reserve are already higher than the balance before this payment.' : '')
  const schedule_note = p
    ? 'The four periods do not overlap: each commitment is counted in exactly one, and together they equal committed. ' +
      `Counted from as_of in full days of 24 hours: day 7 ends at ${p.ends[0]} and day 30 at ${p.ends[1]}. A due date means the end of that day in UTC.`
    : `No periods, because ${undated} of ${count} ${undated === 1 ? 'has' : 'have'} no due date. All commitments are still counted in full in the result above.`
  const body = {fits: r.fits, unit, balance: human(balance), committed: human(r.committed), commitment_count: rows.length,
    reserve: human(reserve), available: human(r.available), payment: human(payment), after_payment: human(r.after),
    shortfall: human(r.shortfall), as_of: asOf, schedule, schedule_note, summary, notice: NOTICE}
  const dates = p && rows.length ? ` Due in ${unit}, without overlap: overdue ${p.amounts.overdue}; days 0 to 7 (until ${p.ends[0]}) ${p.amounts.due_in_days_0_to_7}; ` +
    `days 8 to 30 (until ${p.ends[1]}) ${p.amounts.due_in_days_8_to_30}; after day 30 ${p.amounts.due_after_day_30}.` : p ? '' : ' ' + schedule_note
  return {content: [{type: 'text', text: `${summary}${dates} ${NOTICE}`}], structuredContent: body}
}
