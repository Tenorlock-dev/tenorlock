// The anonymous example the free simulator works on: numbers typed into the page, never records. Built in the
// browser and never sent anywhere. Amounts use the engine's 6-decimal scale for exact arithmetic; the page and the
// exports call them plain units and name no asset, and amount problems are worded by the lab (AMOUNT_TEXT).
import { ASSET_CHOICES, signed } from '../../app/src/lib/amounts.ts'
import type { Baseline, Change } from '../../app/src/lib/scenarios.ts'
import { DomainError, parseHumanAmount } from '../../src/core.ts'
import { AMOUNT_TEXT, SIMULATOR } from './copy.ts'

export type LabInput = {baseline: Baseline, changes: Change[]}
export type Row = {amount: string, due: string, kind: 'promise' | 'debt'}
export type Form = {balance: string, reserve: string, rows: Row[], planned: string, fallPercent: string}

export const ASSET = ASSET_CHOICES.find(a => a.decimals === 6)!
const WALLET = 'example'
export const MAX_ROWS = 10
export const UNIT_LABEL = 'units'

// A typed amount in base units, or the lab's text for the problem.
export function labAmount(text: string): {ok: true, value: string} | {ok: false, code: string, message: string} {
  try { return {ok: true, value: parseHumanAmount(text.trim(), ASSET.decimals)} } catch (error) {
    const code = error instanceof DomainError && error.code in AMOUNT_TEXT ? error.code : 'invalid_amount'
    return {ok: false, code, message: AMOUNT_TEXT[code]}
  }
}

export const units = (base: string | null | undefined): string => signed(base, ASSET.id, {symbol: false})

// The example the "Try an example" button fills in: realistic numbers with due dates counted from `todayMs`, so the
// page never shows an overdue example. (The locked-state sample has its own numbers: lab/src/premium/sample.ts.)
export const EXAMPLE = {balance: '18500', reserve: '1500', planned: '2400', fallPercent: '10',
  rows: [{amount: '3200', days: 5, kind: 'promise'}, {amount: '1800', days: 12, kind: 'debt'},
    {amount: '2500', days: 26, kind: 'promise'}, {amount: '4100', days: 40, kind: 'debt'}]} as const
export function exampleForm(todayMs: number): Form {
  const day = (d: number) => new Date(todayMs + d * 86_400_000).toISOString().slice(0, 10)
  return {balance: EXAMPLE.balance, reserve: EXAMPLE.reserve, planned: EXAMPLE.planned, fallPercent: EXAMPLE.fallPercent,
    rows: EXAMPLE.rows.map(r => ({amount: r.amount, due: day(r.days), kind: r.kind}))}
}

export function nowUtc(ms = Date.now()): string { return new Date(ms).toISOString().slice(0, 19) + 'Z' }

// The form as an engine input, or the first problem found (shown next to the field).
export function buildInput(form: Form, asOf: string): {ok: true, input: LabInput} | {ok: false, field: string, message: string} {
  const amount = (text: string, field: string, allowZero = true) => {
    const r = labAmount(text)
    if (!r.ok) return {error: {ok: false as const, field, message: r.message}}
    if (!allowZero && r.value === '0') return {error: {ok: false as const, field, message: AMOUNT_TEXT.zero}}
    return {value: r.value}
  }
  const balance = amount(form.balance, 'balance'); if ('error' in balance) return balance.error!
  // An empty reserve is a missing value, not zero (the visitor types 0 for no reserve).
  if (!form.reserve.trim()) return {ok: false, field: 'reserve', message: SIMULATOR.noReserve}
  const reserve = amount(form.reserve, 'reserve'); if ('error' in reserve) return reserve.error!
  const obligations = []
  for (const [i, row] of form.rows.entries()) {
    const a = amount(row.amount, `row-${i}-amount`, false); if ('error' in a) return a.error!
    // The date must exist: Date.parse rolls an impossible day such as 2027-02-30 over, so it must read back the same.
    const dueMs = Date.parse(row.due + 'T00:00:00Z')
    if (!/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(row.due) || Number.isNaN(dueMs) || new Date(dueMs).toISOString().slice(0, 10) !== row.due)
      return {ok: false, field: `row-${i}-due`, message: 'Choose a due date.'}
    // A typed due date means the end of that UTC day, as core reads a date-only value, so a payment due today is
    // not overdue.
    obligations.push({id: `row_${i + 1}`, walletId: WALLET, assetId: ASSET.id, category: row.kind, funding: 'unfunded' as const,
      status: 'open' as const, outstanding: a.value!, escrowFundedAmount: null, dueAt: row.due + 'T23:59:59Z'})
  }
  const changes: Change[] = []
  if (form.planned.trim()) {
    const p = amount(form.planned, 'planned'); if ('error' in p) return p.error!
    changes.push({kind: 'proposal', amount: p.value!})
  }
  if (form.fallPercent.trim()) {
    const pct = form.fallPercent.trim()
    if (!/^(100|[1-9]?[0-9])$/.test(pct)) return {ok: false, field: 'fall', message: 'Enter a whole percentage from 0 to 100.'}
    if (pct !== '0') changes.push({kind: 'balance_shock_bps', bps: Number(pct) * 100})
  }
  const baseline: Baseline = {asset: UNIT_LABEL, decimals: ASSET.decimals, input: {asOf, walletId: WALLET, assetId: ASSET.id,
    assetStatus: 'docs_listed', observation: {walletId: WALLET, assetId: ASSET.id, status: 'ok', amount: balance.value!, blockTime: asOf},
    reserve: reserve.value!, obligations, proposal: null, pendingConflicts: 0}}
  return {ok: true, input: {baseline, changes}}
}
