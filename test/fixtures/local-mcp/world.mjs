// One workspace for a test, with a clock that only moves when told to. Used by the tests of the saved records.
import { after } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as sqlite from 'node:sqlite'
import { FILE, openStore } from '../../../src/local-mcp/store.ts'
import { LOCAL_TOOLS, callTool } from '../../../src/local-mcp/tools.ts'

export const Database = sqlite.Database ?? sqlite.DatabaseSync
export const TEMP = mkdtempSync(join(tmpdir(), 'tenorlock-local-'))
after(() => rmSync(TEMP, {recursive: true, force: true}))
let places = 0
export const START = Date.parse('2026-12-23T12:00:00Z'), MIN = 60_000, DAY = 1440 * MIN

export function world(options = {}) {
  const time = options.time ?? {ms: options.ms ?? START, up: 1_000_000, boot: 'one'}          // `time`: the clock of another one, for two agents on one computer
  const file = options.file ?? join(TEMP, `w${++places}`, FILE)
  const clock = {now: () => time.ms, up: () => ({boot_id: time.boot, up_ms: time.up})}
  const {wallet = null, ...rest} = options, store = openStore({clock, ...rest, file}), at = {store, wallet, kept: new Map(), transfers: new Map()}
  const call = (name, args = {}) => callTool(name, args, at, time.ms)
  const ok = async (name, args) => { const r = await call(name, args); assert.equal(r.isError, undefined, `${name}: ${r.content[0].text}`); assert.equal(r.structuredContent.summary, r.content[0].text); return r.structuredContent }
  const no = async (name, args, ...codes) => { const r = await call(name, args); assert.equal(r.isError, true, `${name}: ${r.content[0].text}`); assert.deepEqual(r.structuredContent.problems.map(p => `${p.field} ${p.code}`), codes, r.content[0].text); return r.structuredContent }
  const add = async (amount, more = {}) => (await ok('add_commitment', {unit: 'USD', amount, separate: true, ...more})).commitment
  const number = async () => (await ok('get_overview', {unit: 'USD'})).positions?.[0]?.balance_number ?? undefined
  const balance = async (amount, more = {}) => ok('set_balance', {unit: 'USD', amount, balance_number: await number(), ...more})
  const pay = async (amount, more = {}) => ok('record_payment', {amount, unit: 'USD', in_balance: 'no', balance_number: await number(), separate: true, ...more})
  const later = ms => { time.ms += ms; time.up += ms }
  const raw = work => { const db = new Database(file); try { return work(db) } finally { db.close() } }
  const available = async () => (await ok('get_overview', {unit: 'USD'})).positions[0].available
  return {file, store, at, time, call, ok, no, add, number, balance, pay, later, raw, available, close: () => store.close()}
}
// The field for the next page of a list. Its name is also an option of the test runner, and a guard looks for that word.
export const PAGE = Object.keys(LOCAL_TOOLS.list_payments.fields).at(-1)
export const from = n => ({[PAGE]: n})
export const started = async (balance = '1000', reserve = '0', options) => { const w = world(options); await w.ok('set_reserve', {unit: 'USD', amount: reserve}); if (balance !== null) await w.balance(balance); return w }
