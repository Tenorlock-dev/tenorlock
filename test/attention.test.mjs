// The "needs attention" summary for a returning operator. Presentation only: these tests check that it takes every
// financial judgement from the API (the schedule's due groups, the coverage report's observations and freshness),
// that data it could not read is reported as could not be checked and never as nothing to do, that the UTC
// boundaries are the server's, that the review reminder is a reminder only, and that it reads only existing GET
// routes, few of them, with no timer, polling, chain read or browser storage.
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { ALICE, SHARED_ADDRESS, world } from './app-world.mjs'
import { agentWorld, call, A2 } from './agent-world.mjs'
import { attention, loadAttention, reviewReminder, needsRead, ageText, UPCOMING_DAYS, REVIEW_REMINDER_DAYS, SUMMARY_VIEWS, REUSE_MS } from '../app/src/lib/attention.ts'
import { coalesce } from '../app/src/lib/reads.ts'
import { ASSET_CHOICES } from '../app/src/lib/amounts.ts'

const ETH = ASSET_CHOICES.find(a => a.symbol === 'ETH').id
const USDG = ASSET_CHOICES.find(a => a.symbol === 'USDG').id
const ASSETS = ASSET_CHOICES.map(a => a.id)
const usdg = n => String(BigInt(n) * 1000000n)
const views = [...readFileSync(new URL('../app/src/App.vue', import.meta.url), 'utf8').matchAll(/\{id: '([a-z]+)'/g)].map(m => '#' + m[1])
const item = (m, id) => m.items.find(i => i.id === id)

// The dashboard's reads against the real API, counted. `fail` makes a route answer 503, as an outage would.
function reader(w, fail = () => false) {
  const log = []
  const raw = async path => {
    log.push(path.split('?')[0])
    await new Promise(r => setImmediate(r))   // a request takes time, even one that fails
    if (fail(path)) throw Object.assign(new Error('test outage'), {status: 503})
    const r = await w.as(ALICE, 'GET', path)
    if (r.status !== 200) throw Object.assign(new Error(r.body.error), {status: r.status})
    return r.body
  }
  return {log, get: coalesce(raw), raw}
}
const known = async w => (await w.as(ALICE, 'GET', '/api/v1/wallets')).body.wallets
const read = async (w, r = reader(w)) => loadAttention(r.get, await known(w), ASSETS)

async function register() {
  const w = world()   // now is 2026-12-18T12:00:00Z; no chain, so no balance has ever been observed
  await w.as(ALICE, 'GET', '/api/v1/me')
  const ops = (await w.as(ALICE, 'POST', '/api/v1/wallets', {address: SHARED_ADDRESS, label: 'Ops'})).body.id
  const spare = (await w.as(ALICE, 'POST', '/api/v1/wallets', {address: A2, label: 'Spare'})).body.id
  const add = async (fields) => {
    const r = await w.as(ALICE, 'POST', '/api/v1/obligations', {wallet_id: ops, asset_id: 'USDG', category: 'debt', funding: 'unfunded', label: 'Synthetic', ...fields})
    assert.equal(r.status, 201, JSON.stringify(r.body))
    return r.body
  }
  const move = async (row, to) => assert.equal((await w.as(ALICE, 'POST', `/api/v1/obligations/item/${to}?id=${row.id}`, {expected_revision: row.revision})).status, 200)
  await add({outstanding: usdg(10), due_at: '2026-12-18T11:59:59Z', label: 'One second past due'})
  await add({outstanding: usdg(20), due_at: '2026-12-18T12:00:00Z', label: 'Due exactly now'})
  await add({funding: 'partially_funded', escrow_funded_amount: usdg(5), outstanding: usdg(30), due_at: '2026-12-25T12:00:00Z', label: 'Window end exactly'})
  await add({outstanding: usdg(40), due_at: '2026-12-25T12:00:01Z', label: 'One second after the window'})
  await move(await add({outstanding: usdg(50), due_at: '2026-12-01', label: 'Settled long ago'}), 'settle')
  await move(await add({outstanding: usdg(60), due_at: '2026-12-02', label: 'Cancelled'}), 'cancel')
  await add({funding: 'escrow_funded', escrow_funded_amount: usdg(70), outstanding: '0', due_at: '2026-12-03', label: 'Fully escrowed, past due'})
  await add({asset_id: 'ETH', outstanding: '1500000000000000000', due_at: '2026-12-10', label: 'Gas top-up'})
  return {w, ops, spare}
}

test('T1. due groups come from the schedule route: UTC boundaries, settled, cancelled and escrow-funded rows, two assets', async () => {
  const {w} = await register()
  const m = attention(await read(w))
  const overdue = item(m, 'overdue')
  // Past due is strictly before now: the row due exactly now is upcoming, the one a second earlier is past due.
  // Settled, cancelled and fully escrow-funded rows are left out by the server, so they never appear.
  assert.equal(overdue.title, '2 obligations past due')
  assert.equal(overdue.group, 'todo')
  assert.deepEqual(overdue.lines.slice(0, 2), [
    'Ops (ETH): 1 obligation, 1.5 ETH outstanding, the oldest due 10 Dec 2026 (end of day, UTC).',
    'Ops (USDG): 1 obligation, 10 USDG outstanding, the oldest due 18 Dec 2026, 11:59 UTC.'])
  const upcoming = item(m, 'upcoming')
  // The window includes its end; the partly funded row counts at its outstanding amount, as the server counts it.
  assert.equal(upcoming.title, `2 obligations due in the next ${UPCOMING_DAYS} days`)
  assert.equal(upcoming.group, 'upcoming')
  assert.equal(upcoming.lines[0], 'Ops (USDG): 2 obligations, 50 USDG, the next due 18 Dec 2026, 12:00 UTC.')
  assert.equal(upcoming.lines.at(-1), 'The window runs to 25 Dec 2026, 12:00 UTC.')
  assert.ok(!m.clear.some(l => /past due|next 7 days/.test(l)))
  // One second later the row due "now" has become past due, by the server's own clock, and the window end has
  // moved by the same second, so the row due a second after the old end is now inside it.
  w.advance(1000)
  const later = attention(await read(w))
  assert.equal(item(later, 'overdue').title, '3 obligations past due')
  assert.match(item(later, 'overdue').lines[1], /^Ops \(USDG\): 2 obligations, 30 USDG outstanding/)
  assert.equal(item(later, 'upcoming').title, '2 obligations due in the next 7 days')
  assert.equal(item(later, 'upcoming').lines[0], 'Ops (USDG): 2 obligations, 70 USDG, the next due 25 Dec 2026, 12:00 UTC.')
})

test('T2. balances: never observed is a step where obligations depend on it, information elsewhere, never zero', async () => {
  const {w} = await register()
  const m = attention(await read(w))
  const never = item(m, 'balance_never')
  assert.equal(never.title, '2 balances never observed')
  assert.equal(never.group, 'todo')
  assert.deepEqual(never.lines.slice(0, 2), ['Ops (ETH): no observation yet.', 'Ops (USDG): no observation yet.'])
  assert.match(never.lines.at(-1), /unavailable, never zero/)
  const elsewhere = item(m, 'balance_never_info')
  assert.equal(elsewhere.group, 'info')
  assert.deepEqual(elsewhere.lines, ['Spare (ETH): no observation yet (no open obligations here).', 'Spare (USDG): no observation yet (no open obligations here).'])
  assert.equal(elsewhere.href, null)
  assert.ok(!m.clear.some(l => /balance/.test(l)))
  for (const i of m.items) if (i.href) assert.ok(views.includes(i.href), `${i.id} links to ${i.href}`)
})

test('T3. staleness keeps the server threshold, is information only, and the summary never reads the chain', async () => {
  const {w, rpc, a, token} = await agentWorld()
  assert.equal((await call(w, token, `/api/v1/agent/check?wallet_id=${a.wallet}&asset_id=USDG&proposal=1`)).status, 200)
  const rpcBefore = rpc.requests.length
  assert.ok(rpcBefore > 0, 'the check read the fake chain')
  const staleLines = m => item(m, 'balance_stale')?.lines ?? []
  assert.ok(!staleLines(attention(await read(w))).some(l => l.startsWith('Synthetic treasury (USDG)')))
  w.advance(900 * 1000)   // 900 s old: aging, not stale
  assert.ok(!staleLines(attention(await read(w))).some(l => l.startsWith('Synthetic treasury (USDG)')))
  w.advance(1000)
  const m = attention(await read(w))
  const stale = item(m, 'balance_stale')
  assert.ok(stale.lines.includes('Synthetic treasury (USDG): last observed 15 min ago.'), JSON.stringify(stale.lines))
  // Ordinary staleness is information: no link, no prompt to refresh, not counted in the headline.
  assert.deepEqual([stale.group, stale.href, stale.action], ['info', null, null])
  assert.match(stale.lines.at(-1), /no need to refresh it otherwise/)
  assert.doesNotMatch(m.headline, /stale|observed/)
  assert.equal(rpc.requests.length, rpcBefore, 'reading the summary made a chain request')
})

test('T4. anything that could not be read is "could not be checked", and nothing is ever called clear without data', async () => {
  const wallets = [{id: 'wal_a', label: 'Ops'}]
  assert.equal(attention({wallets: [], coverage: null, schedules: []}), null, 'an empty workspace is left to the setup checklist')
  const noWallets = attention({wallets: null, coverage: null, schedules: []})
  assert.deepEqual([noWallets.counted, noWallets.headline], [1, '1 could not be checked'])
  const blind = attention({wallets, coverage: null, schedules: [{walletId: 'wal_a', assetId: USDG, result: null}]})
  assert.deepEqual(blind.items.map(i => [i.id, i.group]), [['obligations_unavailable', 'unchecked'], ['coverage_unavailable', 'unchecked']])
  assert.deepEqual(blind.clear, [], 'nothing is called clear when it could not be read')
  assert.equal(blind.headline, '2 could not be checked')
  assert.doesNotMatch(blind.headline, /Nothing/)
  // Through the API: coverage down, then the obligations list down, then one schedule down.
  const {w} = await register()
  const noCoverage = attention(await read(w, reader(w, p => p === '/api/v1/coverage')))
  assert.ok(item(noCoverage, 'coverage_unavailable'))
  assert.ok(item(noCoverage, 'overdue'), 'obligations are still checked from the wallets the dashboard holds')
  // Without the obligations list no schedule is read: every pair could not be checked, and nothing is called clear.
  const noList = reader(w, p => p === '/api/v1/obligations')
  const blindList = attention(await read(w, noList))
  assert.equal(noList.log.filter(p => p === '/api/v1/schedule').length, 0, 'no schedule reads when the list failed')
  assert.equal(item(blindList, 'obligations_unavailable').lines.length - 1, 4)
  assert.ok(!item(blindList, 'overdue') && !blindList.clear.some(l => /past due|due in/.test(l)))
  const oneDown = attention(await read(w, reader(w, p => p.startsWith('/api/v1/schedule') && p.includes(encodeURIComponent(ETH)))))
  assert.equal(item(oneDown, 'obligations_unavailable').lines[0], 'Ops (ETH): unavailable. It is not counted as nothing due.')
  assert.ok(!oneDown.clear.includes('No obligation is past due.'))
  assert.match(oneDown.headline, /could not be checked/)
})

test('T5. the review reminder: 7 days on the server clock, never-reviewed only once records exist, date always shown', () => {
  const at = '2026-12-18T12:00:00Z'
  const c = (reviewed, manual = 1, imports = []) => ({as_of: at, register_reviewed_at: reviewed, sources: {manual: {count: manual}, imports}})
  assert.equal(REVIEW_REMINDER_DAYS, 7)
  assert.deepEqual(reviewReminder(c('2026-12-11T12:00:00Z')), {due: false, title: '', line: '',
    clear: 'Register reviewed within 7 days: last marked 11 Dec 2026, 12:00 UTC (7 days ago).'})   // exactly 7 days: not yet
  const due = reviewReminder(c('2026-12-11T11:59:59Z'))   // one second more
  assert.equal(due.due, true)
  assert.equal(due.title, 'Register review due')
  assert.match(due.line, /^Last marked reviewed 11 Dec 2026, 11:59 UTC \(7 days ago\); the pilot reminder is every 7 days\./)
  assert.equal(reviewReminder(c(at)).clear, 'Register reviewed within 7 days: last marked 18 Dec 2026, 12:00 UTC (today).')
  assert.equal(reviewReminder(c(null, 0)).due, false, 'no records yet: the setup checklist covers it')
  assert.equal(reviewReminder(c(null, 0, [{namespace: 'erp'}])).due, true, 'an applied import is a record')
  assert.equal(reviewReminder(c(null, 3)).title, 'Register never marked reviewed')
  // A date missing or unreadable on either side: no reminder and no item at all.
  for (const bad of [{...c('2026-12-01T00:00:00Z'), as_of: undefined}, c('not a date')])
    assert.deepEqual(reviewReminder(bad), {due: false, title: '', line: '', clear: null})
  const wallets = [{id: 'wal_a', label: 'Ops'}]
  const m = attention({wallets, schedules: [], idle: [], coverage: {...c('not a date'), freshness: [], pending_previews: 0, pending_conflicts: 0}})
  assert.ok(!item(m, 'review') && !m.clear.some(l => /Register/.test(l)))
})

test('T6. the reminder changes nothing but the summary: assessment, coverage and agent answers are identical', async () => {
  const {w, a, token} = await agentWorld()
  const snapshot = async () => {
    const check = (await call(w, token, `/api/v1/agent/check?wallet_id=${a.wallet}&asset_id=USDG&proposal=1`)).body
    const coverage = (await call(w, token, '/api/v1/agent/coverage')).body
    return JSON.stringify([check.reliability, check.reasons, check.warnings, check.available, coverage.complete, coverage.coverage, coverage.register_reviewed_at])
  }
  assert.equal((await w.as(ALICE, 'PUT', '/api/v1/workspace/reviewed', {})).status, 200)
  const before = await snapshot()
  assert.ok(!item(attention(await read(w)), 'review'), 'just reviewed: no reminder')
  w.advance(8 * 86400000)
  const m = attention(await read(w))
  assert.equal(item(m, 'review').group, 'todo')
  assert.match(item(m, 'review').lines[0], /\(8 days ago\)/)
  w.advance(-8 * 86400000)
  assert.equal(await snapshot(), before)
  const source = readFileSync(new URL('../app/src/lib/attention.ts', import.meta.url), 'utf8')
  for (const dir of ['src/core.ts', 'src/app/register.ts', 'src/app/agent.ts'])
    assert.doesNotMatch(readFileSync(new URL('../' + dir, import.meta.url), 'utf8'), /REVIEW_REMINDER|review_due|reviewDue/, dir)
  assert.match(source, /export const REVIEW_REMINDER_DAYS = 7/)
})

test('T7. archived wallets are left out, and groups come in order: to do, could not be checked, coming up, information', async () => {
  const {w, spare} = await register()
  assert.equal((await w.as(ALICE, 'PATCH', `/api/v1/wallets/item?id=${spare}`, {archived: true})).status, 200)
  const m = attention(await read(w))
  assert.ok(!m.items.flatMap(i => i.lines).some(l => l.startsWith('Spare')))
  const order = ['todo', 'unchecked', 'upcoming', 'info']
  const groups = m.items.map(i => order.indexOf(i.group))
  assert.deepEqual(groups, [...groups].sort((x, y) => x - y))
  assert.equal(m.headline, '3 to do · 2 obligations due in the next 7 days')   // overdue, never-observed balances, the review
  assert.deepEqual([ageText(59), ageText(901), ageText(4000), ageText(90000)], ['59 s', '15 min', '1 h 6 min', '1 d 1 h'])
})

// ---- Request counts ------------------------------------------------------------------------------------------------
// What a page sends, per the components' triggers: the setup checklist reads coverage and reserves on every page
// change and after each success; the summary reads on Explain and Obligations only; the Obligations page reads its
// list on open and after each change. Equal reads in flight at once are shared (the dashboard's `shared` reader).
async function page(w, r, view, {open = true, success = true} = {}) {
  const held = await known(w)   // the component takes labels from the wallet list the dashboard already holds
  const before = r.log.length
  const reads = []
  if (open || success) reads.push(r.get('/api/v1/coverage').catch(() => null), r.get('/api/v1/reserves').catch(() => null))   // setup checklist
  if (SUMMARY_VIEWS.includes(view) && (open || success)) reads.push(loadAttention(r.get, held, ASSETS))   // summary
  if (view === 'obligations') reads.push(r.get('/api/v1/obligations').catch(() => null))                              // the page's list
  await Promise.all(reads)
  return r.log.length - before
}
async function wallets(n, {assets = ['USDG']} = {}) {
  const w = world({limit: 100000})
  await w.as(ALICE, 'GET', '/api/v1/me')
  for (let i = 0; i < n; i++) {
    const address = '0x' + String(i + 1).padStart(2, '0').repeat(20)
    const id = (await w.as(ALICE, 'POST', '/api/v1/wallets', {address, label: `W${i + 1}`})).body.id
    for (const asset of assets) assert.equal((await w.as(ALICE, 'POST', '/api/v1/obligations', {wallet_id: id, asset_id: asset, category: 'debt',
      funding: 'unfunded', outstanding: '1', due_at: '2026-12-25', label: 'Synthetic'})).status, 201)
  }
  return w
}

test('T8. request counts: 1, 5 and 10 wallets; only pairs with open obligations read a schedule; shared reads are sent once', async () => {
  const counts = {}
  for (const n of [1, 5, 10]) {
    const w = await wallets(n)
    const r = reader(w)
    counts[n] = {obligations: await page(w, r, 'obligations'), explain: await page(w, r, 'explain'), other: await page(w, r, 'wallets')}
  }
  // Obligations: coverage, reserves, the list (shared by the page and the summary) and one schedule per wallet.
  // Explain: the same without the page's list (the summary reads it). Any other page: the setup checklist only.
  assert.deepEqual(counts, {1: {obligations: 4, explain: 4, other: 2}, 5: {obligations: 8, explain: 8, other: 2}, 10: {obligations: 13, explain: 13, other: 2}})
  // The worst case, both assets owed in every wallet: 3 + 2W.
  const both = await wallets(10, {assets: ['USDG', 'ETH']})
  assert.equal(await page(both, reader(both), 'obligations'), 23)
  // Before these changes the summary alone sent 2 + 2W on every page change: 22 for ten wallets, plus the checklist's 2
  // and the page's own reads, twice around each success. Now a wallet with nothing open costs no schedule read.
  const empty = world({limit: 100000})
  await empty.as(ALICE, 'GET', '/api/v1/me')
  for (let i = 0; i < 10; i++) await empty.as(ALICE, 'POST', '/api/v1/wallets', {address: '0x' + String(i + 1).padStart(2, '0').repeat(20), label: `E${i + 1}`})
  assert.equal(await page(empty, reader(empty), 'explain'), 3)
})

test('T9. request counts: navigation, a settlement, a failed action and outages', async () => {
  const w = await wallets(5)
  const r = reader(w)
  // Repeated navigation: each page change reads once; pages without the summary send only the checklist's reads.
  const tour = []
  for (const v of ['explain', 'obligations', 'wallets', 'reserves', 'obligations', 'explain']) tour.push(await page(w, r, v))
  assert.deepEqual(tour, [8, 8, 2, 2, 8, 8])
  // A successful settlement on Obligations: the status is cleared at send (no reads), then set once (one refresh),
  // while the dialog reloads the list; the shared reader makes those one list read.
  const row = (await w.as(ALICE, 'GET', '/api/v1/obligations')).body.obligations[0]
  assert.equal((await w.as(ALICE, 'POST', `/api/v1/obligations/item/settle?id=${row.id}`, {expected_revision: row.revision})).status, 200)
  assert.equal(await page(w, r, 'obligations', {open: false}), 7, 'one schedule fewer: the settled wallet has nothing open')
  // A failed action: the status is only cleared and an error set, so the summary and the checklist read nothing.
  assert.equal(await page(w, r, 'wallets', {open: false, success: false}), 0)
  assert.equal(await page(w, r, 'obligations', {open: false, success: false}), 1, 'only the page reloading its own list')
  // Outages: coverage down still reads schedules (from the wallets already held); the list down reads every pair.
  const noCoverage = reader(w, p => p === '/api/v1/coverage')
  assert.equal(await page(w, noCoverage, 'explain'), 3 + 4, 'pairs from the held wallet list, kept to the 4 wallets with an open obligation')
  const noList = reader(w, p => p === '/api/v1/obligations')
  assert.equal(await page(w, noList, 'explain'), 3, 'the list failed: no schedule reads at all')
  const noSchedules = reader(w, p => p.startsWith('/api/v1/schedule'))
  const m = attention(await loadAttention(noSchedules.get, await known(w), ASSETS))
  assert.equal(item(m, 'obligations_unavailable').lines.length, 5)
})

test('T10. the component reads only through the shared reader, only where shown, with no timer, polling or storage', () => {
  const vue = readFileSync(new URL('../app/src/components/AttentionSummary.vue', import.meta.url), 'utf8')
  const lib = readFileSync(new URL('../app/src/lib/attention.ts', import.meta.url), 'utf8')
  const reads = readFileSync(new URL('../app/src/lib/reads.ts', import.meta.url), 'utf8')
  const setup = readFileSync(new URL('../app/src/components/SetupChecklist.vue', import.meta.url), 'utf8')
  assert.deepEqual(SUMMARY_VIEWS, ['explain', 'obligations'])
  assert.deepEqual([...lib.matchAll(/get<[^>]*>\(`?'?(\/api\/v1\/[a-z]+)/g)].map(m => m[1]), ['/api/v1/coverage', '/api/v1/obligations', '/api/v1/schedule'])
  assert.doesNotMatch(vue, /\bapi\.|\bfetch\(/, 'the component reads only through loadAttention and the shared reader')
  assert.match(vue, /watch\(\(\) => state\.status, status => \{ if \(status\) \{ changed = true; void refresh\(\) \} \}\)/)
  assert.match(vue, /if \(!needsRead\(\{shown: shown\.value, changed, complete, ageMs: performance\.now\(\) - readAt\}\)\) return/)
  assert.match(setup, /watch\(\(\) => state\.status, status => \{ if \(status\) void refreshSetup\(\) \}\)/)
  for (const text of [vue, lib, reads]) {
    assert.doesNotMatch(text, /setInterval|setTimeout|requestAnimationFrame|EventSource|WebSocket|navigator\.sendBeacon|Notification/)
    assert.doesNotMatch(text, /localStorage|sessionStorage|indexedDB|document\.cookie|v-html|innerHTML/)
    assert.doesNotMatch(text, /['`]\/api\/v1\/(?:agent|assess|check|available|observations|wallets\/item\/observe)/)
  }
  assert.doesNotMatch(lib, /from 'vue'|\bapi\.|\bfetch\(/, 'the model is pure: no Vue, no direct requests')
  for (const f of ['AppDialog.vue', 'ObligationEditor.vue']) {
    const text = readFileSync(new URL('../app/src/components/' + f, import.meta.url), 'utf8')
    assert.match(text, /state\.status = ''/, f + ' clears the status when it sends')
    assert.match(text, /state\.status = ''[^\n]*\n\s*noteWrite\(\)/, f + ' records every change attempt, whatever its outcome')
  }
  // Any write attempt, a refusal or an error line marks the summary out of date; a rejected session drops it.
  assert.match(vue, /watch\(\(\) => writes\.attempts, \(\) => \{ changed = true \}\)/)
  assert.match(vue, /watch\(\(\) => state\.error, error => \{ if \(error\) changed = true \}\)/)
  assert.match(vue, /watch\(\(\) => state\.signedOut, out => \{ if \(out\) drop\(\) \}\)/)
  assert.match(vue, /if \(denied\) return drop\(\)/)
  // Changing workspace clears the stored summary, and a result read for another workspace is never shown.
  assert.match(vue, /watch\(workspaceId, id => \{ if \(id !== readFor\.value\) \{ drop\(\); void refresh\(\) \} \}\)/)
  assert.match(vue, /if \(ws !== workspaceId\(\)\) return drop\(\)/)
  assert.match(vue, /readFor\.value === workspaceId\(\) \? attention\(input\.value\) : null/)
  assert.match(vue, /readFor\.value = ws \}/)
  assert.match(vue, /function drop\(\) \{ latest\+\+; input\.value = null; readAt = -Infinity; changed = true; readFor\.value = null \}/)
  // The reuse lives only in the summary: never in the shared reader or anything a page, list or assessment reads.
  const setupTs = readFileSync(new URL('../app/src/setup.ts', import.meta.url), 'utf8')
  for (const text of [reads, setupTs]) assert.doesNotMatch(text, /REUSE_MS|readAt|needsRead|performance\.now/)
})

test('T11. the shared reader sends equal reads in flight once, and nothing after the answer', async () => {
  let n = 0
  const get = coalesce(async path => { n++; await new Promise(r => setImmediate(r)); return path })
  assert.deepEqual(await Promise.all([get('/a'), get('/a'), get('/b')]), ['/a', '/a', '/b'])
  assert.equal(n, 2)
  await get('/a')
  assert.equal(n, 3, 'a finished read is not kept')
  const failing = coalesce(async () => { n++; throw new Error('down') })
  await assert.rejects(Promise.all([failing('/x'), failing('/x')]))
  await assert.rejects(failing('/x'))
  assert.equal(n, 5, 'a failed read is not kept either')
  // Clearing (on sign-out) stops later callers joining a read made before.
  const waiting = []
  const held = coalesce(async () => { n++; await new Promise(r => waiting.push(r)); return 'answer' })
  const first = held('/me'); held.clear(); const second = held('/me')
  assert.equal(n, 7, 'after clear, the same path is read again')
  waiting.forEach(r => r()); await Promise.all([first, second])
  // Any 401 forgets every read in flight: a read of another path started earlier is not joined afterwards.
  const pendingReads = []
  let calls = 0
  const session = coalesce(async path => { calls++; if (path === '/denied') throw Object.assign(new Error('unauthenticated'), {status: 401}); await new Promise(r => pendingReads.push(r)); return path })
  const before401 = session('/api/v1/coverage')
  await assert.rejects(session('/denied'))
  const after401 = session('/api/v1/coverage')
  assert.equal(calls, 3, 'after a 401, the earlier read in flight is not shared')
  pendingReads.forEach(r => r()); await Promise.all([before401, after401])
  const app = readFileSync(new URL('../app/src/setup.ts', import.meta.url), 'utf8')
  assert.match(app, /watch\(\(\) => state\.signedOut, out => \{ if \(out\) shared\.clear\(\) \}\)/)
})

test('T12. moving between pages reuses a complete result for 30 s; a confirmed change, a gap or a hidden summary does not', () => {
  const base = {shown: true, changed: false, complete: true, ageMs: 1000}
  assert.equal(REUSE_MS, 30000)
  assert.equal(needsRead(base), false, 'back and forth within 30 s: reused')
  assert.equal(needsRead({...base, ageMs: REUSE_MS - 1}), false)
  assert.equal(needsRead({...base, ageMs: REUSE_MS}), true, 'at 30 s: read again')
  assert.equal(needsRead({...base, changed: true}), true, 'after a confirmed change: always read')
  assert.equal(needsRead({...base, complete: false}), true, 'anything that could not be checked: read again')
  assert.equal(needsRead({...base, ageMs: -5}), true, 'a clock that went backwards: read again')
  assert.equal(needsRead({...base, ageMs: Infinity}), true, 'never read')
  for (const changed of [true, false]) assert.equal(needsRead({...base, shown: false, changed}), false, 'not shown: never read')
})
