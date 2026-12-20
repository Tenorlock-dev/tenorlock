// G2b window helper. It prints, and never runs, the SQL that opens, reads and closes the one bounded RPC window on
// tenorlock-ledger-staging (table rpc_budget) and reads its control copy (rpc_spend on tenorlock-control-staging).
// Every outbound request to the public testnet endpoint takes one unit of this window before it is sent
// (src/app/budget.ts), so the window's cap and fixed expiry bound everything the chain-read build can send.
// It never touches the network or a database: each printed statement is run with
//   wrangler d1 execute <database> --remote -c <rendered n> --command "<sql>" [--json]
// after scripts/staging-verify.mjs d1 --op execute has passed for that database.
//
//   node scripts/g2b-window.mjs open  --minutes <1..120> [--date YYYY-MM-DD] [--now <ISO>]
//   node scripts/g2b-window.mjs read  [--date YYYY-MM-DD]          prints the ledger query and the control query
//   node scripts/g2b-window.mjs close [--date YYYY-MM-DD] [--now <ISO>]
//   wrangler … --json | node scripts/g2b-window.mjs check [--date YYYY-MM-DD] [--now <ISO>]
//       reads the ledger query's JSON output and states whether the window is as approved, open or closed
//
// The window is fixed: cap 80, at most 120 minutes, and one subject, the public testnet fixture address from the P6B live check
// (test/fixtures/p6b-d25.json). Its ID is g2b-<date>, so a second open on the same date fails on the primary key.
// Times use the app's own format (whole seconds, UTC, Z), because the app compares them as text.
import { readFileSync } from 'node:fs'

export const CAP = 80
export const MAX_MINUTES = 120
const FIXTURE = JSON.parse(readFileSync(new URL('../test/fixtures/p6b-d25.json', import.meta.url), 'utf8'))
export const SUBJECT = FIXTURE.fixture_address.toLowerCase()
if (!/^0x[0-9a-f]{40}$/.test(SUBJECT)) throw new Error('the fixture address is malformed')

export const iso = ms => new Date(ms).toISOString().slice(0, 19) + 'Z'
const DATE = /^\d{4}-\d{2}-\d{2}$/
export const windowId = date => {
  if (!DATE.test(date ?? '')) throw new Error('--date must be YYYY-MM-DD')
  return `g2b-${date}`
}
function nowMs(now) {
  if (now === undefined) return Date.now()
  const ms = Date.parse(now)
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/.test(now) || Number.isNaN(ms)) throw new Error('--now must be an ISO time in UTC')
  return ms
}

export function openSql({minutes, date, now}) {
  if (!Number.isInteger(minutes) || minutes < 1 || minutes > MAX_MINUTES) throw new Error(`--minutes must be a whole number from 1 to ${MAX_MINUTES}`)
  const t = nowMs(now)
  const id = windowId(date ?? iso(t).slice(0, 10))
  const start = iso(t), end = iso(t + minutes * 60_000)
  return `INSERT INTO rpc_budget (id, source_id, cap, used, starts_at, expires_at, subjects, created_at) ` +
    `VALUES ('${id}', 'public_rpc', ${CAP}, 0, '${start}', '${end}', '${JSON.stringify([SUBJECT])}', '${start}')`
}
export function readSql({date, now}) {
  const id = windowId(date ?? iso(nowMs(now)).slice(0, 10))
  return {
    ledger: `SELECT id, source_id, cap, used, starts_at, expires_at, subjects FROM rpc_budget WHERE id = '${id}'`,
    control: `SELECT budget_id, used FROM rpc_spend WHERE budget_id = '${id}'`,
  }
}
export function closeSql({date, now}) {
  const t = nowMs(now)
  const id = windowId(date ?? iso(t).slice(0, 10))
  return `UPDATE rpc_budget SET expires_at = '${iso(t)}' WHERE id = '${id}' AND expires_at > '${iso(t)}'`
}

// The ledger query's output, as `wrangler d1 execute --json` prints it: an array of {results: [...]}.
export function check(output, {date, now}) {
  const t = nowMs(now)
  const id = windowId(date ?? iso(t).slice(0, 10))
  let parsed
  try { parsed = JSON.parse(output) } catch { throw new Error('the input is not the JSON output of wrangler d1 execute --json') }
  const rows = (Array.isArray(parsed) ? parsed : [parsed]).flatMap(r => r?.results ?? [])
  if (rows.length === 0) return {state: 'none', problems: []}
  if (rows.length !== 1) throw new Error('more than one row came back')
  const r = rows[0], problems = []
  if (r.id !== id) problems.push('the row is not this date\'s window')
  if (r.source_id !== 'public_rpc') problems.push('source_id is not public_rpc')
  if (r.cap !== CAP) problems.push(`cap is not ${CAP}`)
  let subjects
  try { subjects = JSON.parse(r.subjects) } catch { subjects = null }
  if (!Array.isArray(subjects) || subjects.length !== 1 || subjects[0] !== SUBJECT) problems.push('subjects is not the fixture address alone')
  const start = Date.parse(r.starts_at), end = Date.parse(r.expires_at)
  if (Number.isNaN(start) || Number.isNaN(end) || r.starts_at !== iso(start) || r.expires_at !== iso(end)) problems.push('a time is not in the app\'s format')
  else if (end - start > MAX_MINUTES * 60_000) problems.push(`the window is longer than ${MAX_MINUTES} minutes`)
  const state = iso(t) >= r.starts_at && iso(t) < r.expires_at && r.used < r.cap ? 'open' : 'closed'
  return {state, used: r.used, cap: r.cap, starts_at: r.starts_at, expires_at: r.expires_at, problems}
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const [cmd, ...args] = process.argv.slice(2)
  const opt = k => args.includes('--' + k) ? args[args.indexOf('--' + k) + 1] : undefined
  try {
    const common = {date: opt('date'), now: opt('now')}
    if (cmd === 'open') console.log(openSql({...common, minutes: Number(opt('minutes'))}))
    else if (cmd === 'read') { const q = readSql(common); console.log(`ledger:  ${q.ledger}\ncontrol: ${q.control}`) }
    else if (cmd === 'close') console.log(closeSql(common))
    else if (cmd === 'check') {
      const r = check(readFileSync(0, 'utf8'), common)
      if (r.state === 'none') console.log('window: none')
      else console.log(`window: ${r.state}, used ${r.used} of ${r.cap}, ${r.starts_at} to ${r.expires_at}` + (r.problems.length ? `\nnot as approved: ${r.problems.join('; ')}` : ''))
      if (r.problems?.length) process.exit(1)
    } else throw new Error('usage: g2b-window.mjs open|read|close|check …')
  } catch (e) {
    console.error(`g2b-window: refused: ${e.message}`)
    process.exit(2)
  }
}
