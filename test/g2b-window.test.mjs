// The G2b window helper (scripts/g2b-window.mjs): the SQL it prints runs against the real ledger and control
// migrations, and the app's own reservation (src/app/budget.ts) then grants units only inside the window, only for
// the fixture address, and never past the cap or the close. Offline: in-memory databases, no network.
import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { reserveRpc } from '../src/app/budget.ts'
import { RpcBudgetError } from '../src/chain/rpc.ts'
import { ledger, control } from '../scripts/d1.mjs'
import { CAP, SUBJECT, iso, openSql, readSql, closeSql, check } from '../scripts/g2b-window.mjs'

const NOW = '2026-12-20T08:00:00Z', T = Date.parse(NOW)
const DATE = '2026-12-20'
const exec = (db, sql) => db.raw.exec(sql)
const all = (db, sql) => db.raw.prepare(sql).all().map(r => ({...r}))   // plain objects (node:sqlite rows have no prototype)
const stores = () => ({ledger: ledger(), control: control()})
const take = (s, subject, ms) => reserveRpc(s, 'public_rpc', subject, ms).then(() => 'granted', e => e instanceof RpcBudgetError ? 'refused' : 'error')
const asWrangler = rows => JSON.stringify([{results: rows, success: true}])

test('GW1. open: the printed row is cap 80, the fixture alone, fixed times in the app\'s format', async () => {
  const s = stores()
  exec(s.ledger, openSql({minutes: 120, now: NOW}))
  const [row] = all(s.ledger, readSql({date: DATE}).ledger)
  assert.deepEqual(row, {id: 'g2b-2026-12-20', source_id: 'public_rpc', cap: CAP, used: 0, starts_at: NOW,
    expires_at: '2026-12-20T10:00:00Z', subjects: JSON.stringify([SUBJECT])})
  assert.equal(CAP, 80)
  assert.match(SUBJECT, /^0x[0-9a-f]{40}$/)
  assert.equal(await take(s, SUBJECT, T + 1000), 'granted')
  assert.equal(await take(s, SUBJECT.toUpperCase().replace('0X', '0x'), T + 2000), 'granted')   // the app lower-cases
  assert.equal(await take(s, '0x' + '1'.repeat(40), T + 3000), 'refused')
  assert.equal(await take(s, 'asset_verification', T + 4000), 'refused')
  assert.equal(await take(s, SUBJECT, T - 1000), 'refused')   // before the start
  assert.equal(await take(s, SUBJECT, T + 120 * 60_000), 'refused')   // at the expiry
  assert.deepEqual(all(s.control, readSql({date: DATE}).control), [{budget_id: 'g2b-2026-12-20', used: 2}])
})

test('GW2. the cap holds: 80 granted, the 81st refused, both stores agree', async () => {
  const s = stores()
  exec(s.ledger, openSql({minutes: 60, now: NOW}))
  const results = []
  for (let i = 0; i < 81; i++) results.push(await take(s, SUBJECT, T + 1000 + i))
  assert.equal(results.filter(r => r === 'granted').length, 80)
  assert.equal(results.at(-1), 'refused')
  assert.equal(all(s.ledger, readSql({date: DATE}).ledger)[0].used, 80)
  assert.equal(all(s.control, readSql({date: DATE}).control)[0].used, 80)
})

test('GW3. open refuses anything but a whole window of 1 to 120 minutes, and a second open the same date fails', () => {
  for (const minutes of [0, 121, 1.5, NaN, -5]) assert.throws(() => openSql({minutes, now: NOW}), /--minutes/, String(minutes))
  assert.throws(() => openSql({minutes: 60, now: '2026-12-20 08:00'}), /--now/)
  assert.throws(() => openSql({minutes: 60, now: NOW, date: '20-12-2026'}), /--date/)
  const s = stores()
  exec(s.ledger, openSql({minutes: 60, now: NOW}))
  assert.throws(() => exec(s.ledger, openSql({minutes: 60, now: '2026-12-20T09:00:00Z'})), /UNIQUE|PRIMARY/)
})

test('GW4. close: nothing is granted afterwards, a second close changes nothing, and used stays as it was', async () => {
  const s = stores()
  exec(s.ledger, openSql({minutes: 120, now: NOW}))
  assert.equal(await take(s, SUBJECT, T + 1000), 'granted')
  const closeAt = '2026-12-20T08:30:00Z'
  exec(s.ledger, closeSql({now: closeAt}))
  const [row] = all(s.ledger, readSql({date: DATE}).ledger)
  assert.equal(row.expires_at, closeAt)
  assert.equal(await take(s, SUBJECT, Date.parse(closeAt) + 1000), 'refused')
  exec(s.ledger, closeSql({now: '2026-12-20T08:45:00Z'}))   // already closed: the WHERE matches nothing
  assert.equal(all(s.ledger, readSql({date: DATE}).ledger)[0].expires_at, closeAt)
  assert.equal(all(s.ledger, readSql({date: DATE}).ledger)[0].used, 1)
})

test('GW5. check: none, open, closed, and any difference from the approved window', () => {
  assert.equal(check(asWrangler([]), {now: NOW}).state, 'none')
  const row = {id: 'g2b-2026-12-20', source_id: 'public_rpc', cap: 80, used: 3, starts_at: NOW, expires_at: '2026-12-20T10:00:00Z', subjects: JSON.stringify([SUBJECT])}
  assert.deepEqual(check(asWrangler([row]), {now: '2026-12-20T09:00:00Z'}), {state: 'open', used: 3, cap: 80, starts_at: NOW, expires_at: row.expires_at, problems: []})
  assert.equal(check(asWrangler([row]), {now: '2026-12-20T10:00:00Z'}).state, 'closed')
  assert.equal(check(asWrangler([{...row, used: 80}]), {now: '2026-12-20T09:00:00Z'}).state, 'closed')
  const bad = check(asWrangler([{...row, cap: 81, subjects: JSON.stringify([SUBJECT, '0x' + '2'.repeat(40)]), expires_at: '2026-12-20T10:00:01Z'}]), {now: '2026-12-20T09:00:00Z'})
  assert.equal(bad.problems.length, 3)
  assert.throws(() => check('not json', {now: NOW}), /JSON output/)
  assert.throws(() => check(asWrangler([row, row]), {now: NOW}), /more than one/)
})

test('GW6. the CLI prints SQL only, refuses with exit 2, and check exits 1 when the row is not as approved', () => {
  const run = (args, input) => execFileSync(process.execPath, ['scripts/g2b-window.mjs', ...args], {input, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe']})
  assert.match(run(['open', '--minutes', '120', '--now', NOW]), /^INSERT INTO rpc_budget .*'g2b-2026-12-20', 'public_rpc', 80, 0, '2026-12-20T08:00:00Z', '2026-12-20T10:00:00Z'/)
  assert.match(run(['read', '--date', DATE]), /^ledger: {2}SELECT .* FROM rpc_budget WHERE id = 'g2b-2026-12-20'\ncontrol: SELECT budget_id, used FROM rpc_spend/)
  assert.match(run(['close', '--now', '2026-12-20T09:00:00Z']), /^UPDATE rpc_budget SET expires_at = '2026-12-20T09:00:00Z' WHERE id = 'g2b-2026-12-20' AND expires_at > '2026-12-20T09:00:00Z'/)
  assert.throws(() => run(['open', '--minutes', '121']), e => e.status === 2 && /refused/.test(e.stderr))
  assert.throws(() => run(['drop']), e => e.status === 2)
  const row = {id: 'g2b-2026-12-20', source_id: 'public_rpc', cap: 80, used: 0, starts_at: NOW, expires_at: '2026-12-20T10:00:00Z', subjects: JSON.stringify([SUBJECT])}
  assert.match(run(['check', '--now', '2026-12-20T08:10:00Z'], asWrangler([row])), /window: open, used 0 of 80/)
  assert.throws(() => run(['check', '--now', '2026-12-20T08:10:00Z'], asWrangler([{...row, cap: 90}])), e => e.status === 1 && /not as approved/.test(e.stdout))
  assert.equal(iso(T), NOW)
})
