// ROADMAP milestone 1 (MVP-PLAN P1): time-aware schedule projection. Dependency-free.
import test from 'node:test'
import assert from 'node:assert/strict'
import { projectSchedule, utcInstant, IncompleteScheduleError } from '../src/core.ts'
import worker from '../src/worker.ts'
import { database } from '../scripts/database.mjs'

const shared = database()
const get = (path, env = shared.env, method = 'GET') =>
  worker.fetch(new Request('http://localhost' + path, { method }), env)
const json = async path => { const r = await get(path); assert.equal(r.status, 200); return r.json() }
const ASOF = '2026-12-18T00:00:00Z'
const row = (id, amount, dueAt) => ({ id, amount, dueAt })

test('7-day totals match the roadmap and reconcile to 700', async () => {
  const data = await json('/api/v1/demo/schedule')
  assert.deepEqual(
    [data.asOf, data.cutoff, data.days, data.overdue, data.dueWithinWindow, data.dueLater],
    [ASOF, '2026-12-25T00:00:00Z', 7, '250000000', '250000000', '200000000'])
  assert.equal(data.unallocatedAfterAll, '150000000')
  assert.equal(data.nearTerm, '500000000')
  assert.equal(BigInt(data.overdue) + BigInt(data.dueWithinWindow) + BigInt(data.dueLater), 700000000n)
  assert.equal(data.committed, '700000000')
  assert.deepEqual([data.mode, data.asset, data.decimals], ['demo', 'DEMO', 6])
  assert.deepEqual(await json('/api/v1/demo/schedule?days=7'), data)
  // The full-horizon figure agrees with the v0.1 decision.
  assert.equal((await json('/api/v1/demo')).available, data.unallocatedAfterAll)
})

test('1- and 30-day windows include both boundaries', async () => {
  const one = await json('/api/v1/demo/schedule?days=1')
  assert.deepEqual([one.cutoff, one.overdue, one.dueWithinWindow, one.dueLater],
    ['2026-12-19T00:00:00Z', '250000000', '150000000', '300000000'])
  const thirty = await json('/api/v1/demo/schedule?days=30')
  assert.deepEqual([thirty.cutoff, thirty.overdue, thirty.dueWithinWindow, thirty.dueLater],
    ['2027-01-17T00:00:00Z', '250000000', '450000000', '0'])
  // Row 05 is due exactly at the 30-day cutoff and row 03 exactly at the 7-day cutoff.
  assert.equal(thirty.obligations.find(o => o.id === '05').group, 'dueWithinWindow')
  assert.equal((await json('/api/v1/demo/schedule')).obligations.find(o => o.id === '03').group, 'dueWithinWindow')
})

test('past due is strictly before asOf; the cutoff is inclusive', () => {
  const s = projectSchedule('10', '0', [
    row('a', '1', '2026-12-17T23:59:59Z'), row('b', '2', ASOF),
    row('c', '3', '2026-12-25T00:00:00Z'), row('d', '4', '2026-12-25T00:00:01Z')
  ], ASOF, 7)
  assert.deepEqual(s.obligations.map(o => o.group), ['overdue', 'dueWithinWindow', 'dueWithinWindow', 'dueLater'])
  assert.deepEqual([s.overdue, s.dueWithinWindow, s.dueLater, s.unallocatedAfterAll], ['1', '5', '4', '0'])
})

test('overdue amounts never expire and no income is assumed', () => {
  const later = projectSchedule('1000000000', '150000000',
    [row('01', '250000000', '2026-12-17T00:00:00Z'), row('05', '120000000', '2027-01-17T00:00:00Z')],
    '2030-01-01T00:00:00Z', 30)
  assert.deepEqual([later.overdue, later.dueWithinWindow, later.dueLater, later.committed],
    ['370000000', '0', '0', '370000000'])
  assert.equal(later.unallocatedAfterAll, '480000000')
  // A deficit stays negative.
  assert.equal(projectSchedule('1', '1', [row('x', '2', ASOF)], ASOF, 1).unallocatedAfterAll, '-2')
})

test('invalid, empty and repeated days are rejected', async () => {
  for (const q of ['days=', 'days=0', 'days=2', 'days=07', 'days=7.0', 'days=-7', 'days=%2B7', 'days=1e1',
    'days=%207', 'days=30%20', 'days=seven', 'days=7&days=7', 'days=1&days=30']) {
    const r = await get('/api/v1/demo/schedule?' + q)
    assert.equal(r.status, 400, q)
    assert.deepEqual(await r.json(), { error: 'invalid_days' })
  }
  for (const days of [0, 2, 7.5, NaN, '7'])
    assert.throws(() => projectSchedule('1', '0', [], ASOF, days), /Invalid schedule window/)
})

test('a missing due date fails explicitly and leaves v0.1 unchanged', async () => {
  const fresh = database()
  fresh.db.prepare("INSERT INTO demo_obligations (id,label,amount,status) VALUES ('08','Undated','1000000','open')").run()
  const r = await get('/api/v1/demo/schedule', fresh.env)
  assert.equal(r.status, 503)
  assert.deepEqual(await r.json(), { error: 'schedule_incomplete', missing: ['08'] })
  const v1 = await get('/api/v1/demo', fresh.env)
  assert.equal(v1.status, 200)
  assert.equal((await v1.json()).committed, '701000000')
  assert.throws(() => projectSchedule('1', '0', [row('a', '1', null), row('b', '1', ASOF)], ASOF, 7),
    e => e instanceof IncompleteScheduleError && e.ids.join() === 'a')
})

test('settled and cancelled rows are excluded, even without dates', async () => {
  const data = await json('/api/v1/demo/schedule')
  assert.deepEqual(data.obligations.map(o => o.id), ['01', '02', '03', '04', '05'])
  const fresh = database()
  fresh.db.prepare("UPDATE demo_obligations SET status='settled' WHERE id='01'").run()
  const r = await get('/api/v1/demo/schedule', fresh.env)
  const settled = await r.json()
  assert.deepEqual([settled.overdue, settled.committed, settled.unallocatedAfterAll], ['0', '450000000', '400000000'])
})

test('timestamps must be exact UTC with a Z suffix', () => {
  assert.equal(utcInstant(ASOF), Date.UTC(2026, 11, 18))
  for (const bad of ['2026-02-30T00:00:00Z', '2026-12-18T24:00:00Z', '2026-12-18T00:00:00', '2026-12-18',
    '2026-12-18T00:00:00.000Z', '2026-12-18T00:00:00+00:00', ' 2026-12-18T00:00:00Z', 1798156800000, null])
    assert.throws(() => utcInstant(bad), /Invalid UTC timestamp/, String(bad))
  assert.throws(() => projectSchedule('1', '0', [row('a', '1', '2026-12-18')], ASOF, 7), /Invalid UTC timestamp/)
  assert.throws(() => projectSchedule('1', '0', [], '2026-12-18', 7), /Invalid UTC timestamp/)
})

test('the database rejects malformed due dates', () => {
  const fresh = database()
  for (const due of ['2026-12-18', '2026-12-18T00:00:00', '2026-12-18 00:00:00Z', 'soon', '2026-02-30T00:00:00Z',
    '2026-12-18T24:00:00Z', '2026-12-18T00:00:00.000Z', '2026-12-18T00:00:00+00:00', ' 2026-12-18T00:00:00Z', ''])
    assert.throws(() => fresh.db.prepare(
      "INSERT INTO demo_obligations VALUES ('x','X','1','open',?)").run(due), due)
  fresh.db.prepare("INSERT INTO demo_obligations VALUES ('y','Y','1','open','2026-12-31T23:59:59Z')").run()
})

test('storage failure and non-GET requests are explicit', async () => {
  const r = await get('/api/v1/demo/schedule', {})
  assert.equal(r.status, 503)
  assert.deepEqual(await r.json(), { error: 'snapshot_unavailable' })
  // A database without migration 0002 has no due_at column.
  const noColumn = { DB: { prepare(sql) {
    return { async all() { if (sql.includes('due_at')) throw new Error('no such column: due_at'); return { results: [] } } }
  } } }
  assert.equal((await get('/api/v1/demo/schedule', noColumn)).status, 503)
  assert.equal((await get('/api/v1/demo/schedule', shared.env, 'POST')).status, 405)
  assert.equal((await get('/api/v1/demo/schedule')).headers.get('cache-control'), 'no-store')
  assert.equal((await get('/api/v1/demo/schedule/extra')).status, 404)
})

test('v0.1 default response is byte-for-byte unchanged', async () => {
  const r = await get('/api/v1/demo')
  assert.equal(await r.text(), JSON.stringify({
    mode: 'demo', asset: 'DEMO', decimals: 6,
    obligations: [
      { id: '01', label: 'Compute reservation', amount: '250000000' },
      { id: '02', label: 'Inference credits', amount: '150000000' },
      { id: '03', label: 'Research agreement', amount: '100000000' },
      { id: '04', label: 'API renewals', amount: '80000000' },
      { id: '05', label: 'Milestone payable', amount: '120000000' }],
    balance: '1000000000', reserve: '150000000', proposal: '200000000', committed: '700000000',
    available: '150000000', after: '-50000000', shortfall: '50000000', fits: false
  }))
})
