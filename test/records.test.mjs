// The records file: reading, checking, writing. No dependencies, no I/O besides the shared cases.
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { assess, formatUnits } from '../src/core.ts'
import { FEATURES, MAX_DEPTH, MAX_FEW, MAX_FILE_LENGTH, MAX_REVISION, MAX_ROWS, RECORDS_SCALE, compareRecords, decimalsUsed, labelProblem, readRecords, writeRecords } from '../src/records.ts'
import { withRepeats } from '../src/repeats.ts'
import { NOW, accountId, refused, refusedInside, refusedRepeats, unknown, valid } from './fixtures/records/cases.mjs'

const ALL = {supports: FEATURES}
const file = name => valid.find(c => c.name === name).text
const read = (text, program = ALL, now = NOW) => { const r = readRecords(text, program, now); assert.ok(r.ok, JSON.stringify(r)); return r }
const human = v => formatUnits(v, RECORDS_SCALE)
const refusal = (code, field = null, names = []) => ({ok: false, code, field, names})
const lacks = (...found) => ({...refusal('unsupported', null, found.map(f => f[0])), found: found.map(([name, count, first]) => ({name, count, first}))})

// Written here on its own, so that the figures of the shared cases do not depend on any program that uses them.
function figures(records) {
  const out = {}
  records.accounts.forEach(a => {
    const n = Number(a.id.slice(4)), missing = ['balance', 'reserve'].filter(k => a[k] === null)
    // Which entries of repeats count is checked in repeats.test.mjs. Here only the sum is taken, from the figures beside the cases.
    const rows = records.repeats ? withRepeats({holds: [], budgets: [], ...records}, records.repeats, NOW).counted : records.commitments
    const open = rows.filter(c => c.account_id === a.id && c.status === 'open').map(c => c.outstanding)
    const pending = states => records.payments.filter(p => p.account_id === a.id && p.status === 'recorded' && states.includes(p.in_balance)).map(p => p.amount)
    // Money on hold for a commitment is a part of it in all shared cases, so it adds nothing.
    const held = doubtful => (records.holds ?? []).filter(x => x.account_id === a.id && x.commitment_id === null && (doubtful || !x.newer_balance)).map(x => x.amount)
    if (missing.length) { out[n] = {available: null, missing}; return }
    const available = states => human(assess(a.balance.amount, a.reserve.amount, [...open, ...pending(states), ...held(states.includes('unknown'))], '0').available)
    out[n] = {available: available(['no', 'unknown'])}
    if (pending(['unknown']).length || held(true).length > held(false).length) out[n].available_if_included = available(['no'])
  })
  return out
}

test('RF1. every valid case is read with its features, its decimals and its figures', () => {
  for (const c of valid) {
    const r = read(c.text)
    assert.deepEqual(r.contents.features, c.features, c.name)
    assert.equal(r.contents.decimals, c.decimals, c.name)
    assert.deepEqual(figures(r.records), c.figures, c.name)
    assert.deepEqual([r.contents.times_in_future, r.contents.balance_needed], [c.times_in_future, c.balance_needed], c.name)
  }
  const names = readdirSync(new URL('./fixtures/records/', import.meta.url)).filter(f => f.endsWith('.json')).map(f => f.slice(0, -5))
  assert.deepEqual(names.sort(), valid.map(c => c.name).sort(), 'every file in the folder is a case')
})

test('RF2. reading and writing again gives the same text, the same IDs and the same figures', () => {
  for (const c of valid) {
    const first = read(c.text), written = writeRecords(first.records, NOW)
    assert.ok(written.ok, c.name)
    assert.equal(written.text, file(c.sameAs ?? c.name), c.name)
    assert.deepEqual(read(written.text), first, c.name)
    assert.deepEqual(written.contents, first.contents, c.name)
  }
})

test('RF3. every refused case is refused with its reason, its place and its names, also by a program that supports everything', () => {
  for (const c of refused) for (const program of [ALL, {supports: []}]) {
    const {found = [], ...r} = readRecords(c.text, program, NOW)
    assert.deepEqual(r, refusal(c.code, c.field, c.names), c.why)
    assert.deepEqual(found.map(f => f.name), c.names, c.why)
  }
})

test('RF3b. faults inside budgets and holds: named exactly by a program that uses them; any other program says what it lacks, whatever is inside', () => {
  const without = names => ({supports: FEATURES.filter(f => !names.includes(f))})
  for (const c of refusedInside) {
    const {found, ...r} = readRecords(c.text, ALL, NOW)
    assert.deepEqual([r, found], [refusal(c.code, c.field), undefined], c.why)
    assert.deepEqual(readRecords(c.text, without(['holds', 'budgets']), NOW).names, ['holds', 'budgets'], c.why)
  }
  for (const c of unknown) {
    const {found, ...r} = readRecords(c.text, without(['holds', 'budgets']), NOW)
    assert.deepEqual(r, refusal('unsupported', null, c.names), c.why)
    assert.equal(readRecords(c.text, ALL, NOW).ok, c.names[0] === 'holds' && c.why.startsWith('a payment'), c.why)
  }
  // A program with only one of the two names the other.
  const both = file('budgets-and-holds')
  assert.deepEqual([readRecords(both, without(['holds']), NOW).names, readRecords(both, without(['budgets']), NOW).names], [['holds'], ['budgets']])
  assert.deepEqual(readRecords(both.replace('"account_id": "acc_', '"budgets": "x", "account_id": "acc_'), ALL, NOW).code, 'unknown_field')
})

test('RF3c. a file without budgets and holds is the same text as before, and one with them can be told by its names', () => {
  for (const c of valid) if (!c.features.includes('budgets') && !c.features.includes('holds')) assert.doesNotMatch(writeRecords(read(c.text).records, NOW).text, /budget|hold|"bud_|"hld_/, c.name)
  const r = structuredClone(read(file('plain')).records)
  Object.assign(r, {budgets: [], holds: []})
  assert.equal(writeRecords(r, NOW).text, file('plain'), 'empty lists are left out')
  const {contents} = read(file('budgets-and-holds'))
  assert.deepEqual([contents.budgets, contents.holds, read(file('plain')).contents.budgets], [2, 3, undefined])
  assert.deepEqual(Object.keys(read(file('budgets-and-holds')).records).slice(-2), ['budgets', 'holds'])
})

test('RF4. a file cut at any place is refused', () => {
  const text = file('several-accounts').trimEnd()
  for (let i = 0; i < text.length; i++) assert.equal(readRecords(text.slice(0, i), ALL, NOW).ok, false, `cut after ${i} characters`)
})

test('RF5. a program gets the names of exactly the features it lacks, all at once', () => {
  for (const c of valid) for (const missing of FEATURES) {
    const r = readRecords(c.text, {supports: FEATURES.filter(f => f !== missing)}, NOW)
    assert.deepEqual(r.ok ? [] : r.names, c.features.includes(missing) ? [missing] : [], `${c.name} without ${missing}`)
  }
  assert.deepEqual(readRecords(file('several-accounts'), {supports: []}, NOW), lacks(['payments_without_commitment', 1, 'payments[0]'], ['several_units', 2, 'accounts[1]'], ['several_accounts_in_one_unit', 1, 'accounts[2]'], ['closed_accounts', 1, 'accounts[3]']))
  const mixed = file('undated').replace('"payments": []', '"payments": [], "holds": [{}, {}]')
  assert.deepEqual(readRecords(mixed, {supports: []}, NOW), lacks(['holds', 2, 'holds[0]'], ['undated_commitments', 1, 'commitments[0]']))
  // Without a list of their own, the rows that mention them are counted, each once.
  const rows = file('dates').replaceAll('"category"', '"budget_id": "b", "budget_period": "all", "category"')
  assert.deepEqual(readRecords(rows, {supports: FEATURES.filter(f => f !== 'budgets')}, NOW), lacks(['budgets', 4, 'commitments[0].budget_id']))
  // Listing a reserved name does not make a program able to read it.
  const wallet = file('plain').replace('"unit"', '"address": "0x1", "unit"')
  assert.deepEqual(readRecords(wallet, {supports: [...FEATURES, 'wallet_accounts']}, NOW).names, ['wallet_accounts'])
})

test('RF6. a program with fewer decimals or a shorter list refuses, it never rounds or cuts', () => {
  const six = {supports: FEATURES, maxDecimals: 6}
  assert.ok(readRecords(file('decimals-6'), six, NOW).ok)
  assert.deepEqual(readRecords(file('decimals-18'), six, NOW), lacks(['decimals', 3, 'accounts[0].balance.amount']))
  for (const [from, to] of [['"outstanding": "700000000000000000000"', '"outstanding": "1"'], ['"amount": "1000000000000000000000"', '"amount": "1"'], ['"amount": "150000000000000000000"', '"amount": "1"']])
    assert.deepEqual(readRecords(file('plain').replace(from, to), six, NOW).names, ['decimals'], from)
  assert.deepEqual(readRecords(file('payment-without-commitment').replace('40250000000000000000', '40250000000000000001'), six, NOW).names, ['decimals'])
  assert.ok(readRecords(file('dates'), {supports: [], maxOpenCommitments: 4}, NOW).ok)
  assert.deepEqual(readRecords(file('dates'), {supports: [], maxOpenCommitments: 3}, NOW), lacks(['open_commitments', 4, 'commitments[3]']))
  assert.ok(readRecords(file('paid-not-in-balance'), {supports: [], maxOpenCommitments: 0}, NOW).ok, 'closed ones do not count')
  assert.deepEqual(['0', '1', '10', '1000000000000000000', '1500000000000000000', '1' + '0'.repeat(35)].map(decimalsUsed), [0, 18, 17, 0, 1, 0])
})

test('RF7. a wrong clock locks nobody out: times in the future are kept, saved again and reported, and a due date is never one of them', () => {
  const text = file('plain'), ahead = (t, now) => read(t, {supports: []}, now).contents.times_in_future   // saved at 11:00
  assert.deepEqual(ahead(text, '2027-03-10T10:55:00Z'), [], 'five minutes of tolerance')
  assert.deepEqual(ahead(text, '2027-03-10T10:54:59Z'), ['saved_at'])
  // The clock fell back to 2020: everything is ahead of it, and the same text comes out again.
  const back = '2020-01-01T00:00:00Z', all = read(text, {supports: []}, back)
  assert.deepEqual(all.contents.times_in_future, ['saved_at', ...['created_at', 'balance.as_of', 'balance.recorded_at', 'reserve.recorded_at'].map(f => `accounts[0].${f}`), 'commitments[0].created_at'])
  assert.deepEqual(writeRecords(all.records, back), {ok: true, text, contents: all.contents})
  // The clock was a year ahead for one save, or for a payment and the balance after it.
  const once = writeRecords({...all.records, revision: 8, saved_at: '2028-03-10T12:00:00Z'}, '2028-03-10T12:00:00Z')
  assert.deepEqual([once.contents.times_in_future, ahead(once.text, NOW)], [[], ['saved_at']])
  const later = file('paid-in-balance').replaceAll('2027-03-09', '2028-03-09')
  assert.deepEqual(ahead(later, NOW), ['accounts[0].balance.as_of', 'accounts[0].balance.recorded_at', 'payments[0].paid_at', 'payments[0].created_at'])
  assert.equal(writeRecords(read(later).records, NOW).text, later)
  assert.throws(() => readRecords(text, ALL, 'today'), /Invalid UTC timestamp/, 'a wrong clock is a fault of the program, not of the file')
})

test('RF8. the writer refuses what the reader would refuse, and what the file has no place for', () => {
  const change = (name, edit) => { const r = structuredClone(read(file(name)).records); edit(r); return writeRecords(r, NOW) }
  assert.deepEqual(change('plain', r => { r.commitments[0].outstanding = '0' }), refusal('zero_amount', 'commitments[0].outstanding'))
  assert.deepEqual(change('plain', r => { delete r.accounts[0].reserve }), refusal('missing_field', 'accounts[0].reserve'))
  assert.deepEqual(change('plain', r => { r.accounts[0].reserve = undefined }), refusal('missing_field', 'accounts[0].reserve'))
  assert.deepEqual(change('plain', r => { r.commitments[0].agent = 'A' }), refusal('unknown_field', 'commitments[0].agent'))
  assert.deepEqual(change('paid-not-in-balance', r => { r.payments[0].external_ref = 'A-1' }), lacks(['payment_references', 1, 'payments[0].external_ref']))
  assert.deepEqual(change('plain', r => { r.holds = [{}] }), refusal('missing_field', 'holds[0].id'))
  assert.deepEqual(change('budgets-and-holds', r => { r.holds[0].run_id = 'x' }), refusal('unknown_field', 'holds[0].run_id'))
  const before = structuredClone(read(file('plain')).records), kept = structuredClone(before)
  writeRecords(before, NOW)
  assert.deepEqual(before, kept, 'the records of the caller are not changed')
})

test('RF9. the limits: rows and length, and a full file still fits', () => {
  const r = structuredClone(read(file('paid-not-in-balance')).records), id = (p, n) => p + String(n).padStart(32, '0')
  const [c, p] = [r.commitments[0], r.payments[0]], full = '9'.repeat(36), label = '"'.repeat(60)
  Object.assign(r.accounts[0], {unit: 'USDG', network: 'robinhood', wallet_unit: 'USDG'})
  r.commitments = Array.from({length: MAX_ROWS}, (_, i) => ({...c, id: id('obl_', i), status: 'open', outstanding: full, label}))
  r.payments = Array.from({length: MAX_ROWS}, (_, i) => ({...p, id: id('pay_', i), commitment_id: id('obl_', i), amount: full, covered: full}))
  r.budgets = Array.from({length: MAX_FEW}, (_, i) => ({id: id('bud_', i), unit: r.accounts[0].unit, account_id: r.accounts[0].id, label, limit_amount: full, period: 'month', status: 'closed', revision: MAX_REVISION, created_at: c.created_at}))
  r.holds = Array.from({length: MAX_FEW}, (_, i) => ({id: id('hld_', i), account_id: c.account_id, amount: full, commitment_id: id('obl_', i), budget_id: id('bud_', i), budget_period: '2027-03', state: 'paying', ttl_ms: 86_400_000, left_ms: 86_400_000, newer_balance: false, label, revision: MAX_REVISION, created_at: c.created_at}))
  for (const row of [...r.commitments, ...r.payments]) Object.assign(row, {budget_id: id('bud_', 1), budget_period: '2027-03'})
  for (const row of r.payments) row.match = {day: '2027-03-09'}
  Object.assign(r, {version: 3, repeats: Array.from({length: MAX_FEW}, (_, i) => ({id: `rep_${String(i).padStart(24, 'f')}20270100`, account_id: c.account_id, category: 'promise', amount: full, label, every_months: 1, day: 28, first: '2027-01', last: '9998-12', days_before: 30, budget_id: id('bud_', 1), revision: MAX_REVISION, created_at: c.created_at}))})
  const written = writeRecords(r, NOW)
  assert.ok(written.ok, JSON.stringify(written).slice(0, 300))
  assert.deepEqual(read(written.text).records, r)
  assert.deepEqual(writeRecords({...r, commitments: [...r.commitments, c]}, NOW), refusal('too_many_rows', 'commitments'))
  assert.ok(written.text.length < MAX_FILE_LENGTH - 2_000_000, String(written.text.length))
  assert.deepEqual(readRecords(' '.repeat(MAX_FILE_LENGTH + 1), ALL, NOW), refusal('too_large'))
  // Counters stop far enough before the highest whole number to go on counting.
  assert.ok(read(file('plain').replace('"revision": 7', `"revision": ${MAX_REVISION}`)))
})

test('RF10. a reason never repeats foreign text: the name of an unknown field is shortened and cleaned', () => {
  const r = readRecords(file('plain').replace('"scale"', `"<img src=x>\\u202e${'y'.repeat(100)}": 1, "scale"`), ALL, NOW)
  assert.equal(r.code, 'unknown_field')
  assert.match(r.field, /^[A-Za-z0-9_?-]{40}$/)
})

test('RF11. one rule for labels', () => {
  for (const ok of ['Rent', 'Miete für März', '家賃 🏠', 'r'.repeat(60), '🏠'.repeat(60), 'Invoice 2027-0001-4711', 'نامه\u200cها', '👩\u200d💻', '❤\ufe0f', '❤\ufe0f\u200d🔥', 'e\u0301']) assert.equal(labelProblem(ok), null, ok)
  for (const [bad, why] of [['', 'empty'], ['  ', 'empty'], ['r'.repeat(61), 'too_long'], [' a', 'characters'], ['a\nb', 'characters'], ['a\u0000', 'characters'], ['a\u2066b', 'characters'],
    ['a\u200bb', 'characters'], ['\ud800', 'characters'], ['a\u{e0041}', 'characters'], [null, 'characters'], [5, 'characters'], ['0x' + 'Ab'.repeat(20), 'address'], ['ab'.repeat(20), 'address'],
    ...['\u3164', '\u200d', '\u2800', '\u0301', 'Re\u00adnt', 'a\u180eb', 'a\ufff9b', 'a\ufffdb', 'a\u115fb', 'a\u1160b', 'a\uffa0b', 'a\u034fb', 'Rent\u{e0101}\u{e0102}', 'Rent\u200d', '\u200dRent', 'a\u200d\u200db',
      'a\u200c b', 'a \u200cb', 'a\ufe0f\ufe0fb', '\ufe0fa', 'a\u200d\ufe0fb'].map(x => [x, 'characters']), ['x'.repeat(5_000_000), 'too_long']])
    assert.equal(labelProblem(bad), why, JSON.stringify(bad))
})

test('RF12. the module reaches nothing but the rules in core.ts and repeats.ts, and has no clock of its own', () => {
  const source = readFileSync(new URL('../src/records.ts', import.meta.url), 'utf8')
  assert.deepEqual([...source.matchAll(/from '([^']+)'/g)].map(m => m[1]), ['./core.ts', './repeats.ts'])
  assert.doesNotMatch(source, /import\(|Date\.now|new Date|fetch|localStorage|indexedDB/)
})

test('RF13. random changes to one character never give a different amount without a refusal or a visible difference', () => {
  // Deterministic, so a failure can be repeated.
  let seed = 7
  const next = n => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % n }
  const text = file('paid-not-in-balance'), alphabet = '0123456789"{}[]:,abcdefnotruly -Z\\'
  for (let i = 0; i < 5000; i++) {
    const at = next(text.length), changed = text.slice(0, at) + alphabet[next(alphabet.length)] + text.slice(at + 1)
    const r = readRecords(changed, ALL, NOW)
    if (r.ok) assert.deepEqual(r.records, JSON.parse(changed), `character ${at}`)   // read exactly as written
    else assert.equal(typeof r.code, 'string')
  }
})

test('RF14. one text of millions of characters is refused or read like any other, as a value and as a name', () => {
  const n = MAX_FILE_LENGTH - 5_000, plain = file('plain')
  for (const long of ['x'.repeat(n), '\\"'.repeat(n / 2), '\\\\'.repeat(n / 2), '\\u0041'.repeat(n / 6)]) {
    assert.deepEqual(readRecords(`{"photo":"${long}"}`, ALL, NOW), refusal('not_records'))
    assert.deepEqual(readRecords(plain.replace('"Rent"', () => `"${long}"`), ALL, NOW), refusal('invalid_label', 'commitments[0].label'))
    const name = readRecords(plain.replace('"scale"', () => `"${long}": 1, "scale"`), ALL, NOW)
    assert.equal(name.code, 'unknown_field')
    assert.ok(name.field.length <= 40)
  }
  assert.equal(readRecords(plain.replace('"revision": 7', `"revision": 7.${'0'.repeat(n)}1`), ALL, NOW).code, 'invalid_value')
  assert.deepEqual(readRecords(plain.replace('"revision": 7', `"revision":${' '.repeat(n)}7`), ALL, NOW), readRecords(plain, ALL, NOW))
})

test('RF15. nesting deeper than any records file is refused before it is built', () => {
  assert.deepEqual(readRecords('['.repeat(MAX_FILE_LENGTH), ALL, NOW), refusal('not_records'))
  const deep = n => file('plain').replace('"version": 1', `"version": 4, "goals": ${'['.repeat(n)}${']'.repeat(n)}`)
  assert.equal(readRecords(deep(MAX_DEPTH - 1), ALL, NOW).code, 'newer_version', 'a newer version is still called that')
  assert.equal(readRecords(deep(MAX_DEPTH), ALL, NOW).code, 'not_records')
  assert.ok(read(file('plain').replace('"Rent"', `"${'['.repeat(60)}"`)), 'brackets inside a text are text')
  // Names are compared inside one entry only, also after another entry of the same depth has ended.
  assert.deepEqual(readRecords(file('dates').replace(/("due_at": "[^"]*")(?![^]*"due_at")/, '$1, $1'), ALL, NOW), refusal('duplicate_field', 'due_at'))
})

test('RF16. two sets side by side: what only one has, and what differs, whatever the order of the rows', () => {
  const at = name => structuredClone(read(file(name)).records), none = {only_first: [], only_second: [], different: []}
  for (const c of valid) {
    const a = at(c.name), b = at(c.name)
    for (const rows of [b.accounts, b.commitments, b.payments]) { rows.reverse(); for (const row of rows) { row.revision += 5; if (row.paid_at !== null) row.created_at = NOW } }
    for (const x of b.accounts) { if (x.balance?.as_of) x.balance.recorded_at = NOW; if (x.reserve) x.reserve.recorded_at = NOW }
    Object.assign(b, {revision: 99, saved_at: NOW})
    assert.deepEqual(compareRecords(a, b), {same: true, same_workspace: true, accounts: none, commitments: none, payments: none, ...(a.budgets && {budgets: none}), ...(a.holds && {holds: none}), ...(a.repeats && {repeats: none})}, c.name)
  }
  // The rent is recorded as paid in one program, the reserve is changed and a debt added in the other.
  const first = at('paid-not-in-balance'), second = at('plain')
  const debt = {...second.commitments[0], id: 'obl_' + '9'.repeat(32), category: 'debt'}
  second.accounts[0].reserve = null
  second.commitments.push(debt)
  const c = compareRecords(first, second)
  assert.deepEqual([c.same, c.payments.only_first, c.payments.only_second, c.commitments.only_first, c.commitments.only_second], [false, first.payments, [], [], [debt]])
  assert.deepEqual(c.commitments.different, [{first: first.commitments[0], second: second.commitments[0], fields: ['status', 'outstanding']}])
  assert.deepEqual(c.accounts.different, [{first: first.accounts[0], second: second.accounts[0], fields: ['reserve.amount']}])
  // Every field that a person entered or that counts is noticed, by its name.
  const other = {accounts: {unit: 'EUR', label: 'x', is_default: false, status: 'closed'}, commitments: {account_id: accountId(9), category: 'debt', status: 'cancelled', outstanding: '5', due_at: null, label: 'x'},
    payments: {account_id: accountId(9), amount: '5', paid_at: null, commitment_id: null, covered: '5', in_balance: 'unknown', conflict: 'already_settled', status: 'voided'}}
  for (const [kind, fields] of Object.entries(other)) for (const [field, value] of Object.entries(fields)) {
    const a = at('paid-not-in-balance'), b = at('paid-not-in-balance')
    b[kind][0][field] = value
    assert.deepEqual([compareRecords(a, b).same, compareRecords(a, b)[kind].different[0].fields], [false, [field]], field)
  }
  for (const [field, value] of [['amount', '0'], ['as_of', null]]) {
    const b = at('plain'); b.accounts[0].balance[field] = value
    assert.deepEqual(compareRecords(at('plain'), b).accounts.different[0].fields, [`balance.${field}`])
  }
  const b = at('plain'); b.accounts[0].balance = null
  assert.deepEqual(compareRecords(at('plain'), b).accounts.different[0].fields, ['balance.amount', 'balance.as_of'], 'not entered is not zero')
  assert.equal(compareRecords(at('plain'), {...at('plain'), workspace_id: 'wsp_' + '9'.repeat(32)}).same_workspace, false)
})

test('RF17. the small rules of the reader: quotes and spaces, the order of the reasons, and amounts and names at every place', () => {
  const plain = file('plain'), label = 'a\\": 1, \\"label\\": \\\\'
  assert.equal(read(plain.replace('"Rent"', () => `"${label}"`)).records.commitments[0].label, JSON.parse(`"${label}"`), 'a text that looks like fields is a text')
  for (const space of ['', ' ', '\n\t\r ']) assert.deepEqual(readRecords(plain.replace('"scale": 18', `"scale"${space}: 18, "scale"${space}: 18`), ALL, NOW), refusal('duplicate_field', 'scale'))
  assert.deepEqual(readRecords('{"a": 1.0, "a": 2}', ALL, NOW), refusal('not_records'), 'first of all: is it a records file')
  assert.equal(readRecords(plain.replace('"version": 1', '"version": 4, "a": 1.0, "a": 2'), ALL, NOW).code, 'newer_version')
  // Of a payment above its commitment, only the covered part is finer than the program can calculate.
  const covered = file('paid-not-in-balance').replace('"covered": "700000000000000000000"', '"covered": "699999999999999999999"')
  assert.deepEqual(readRecords(covered, {supports: FEATURES, maxDecimals: 0}, NOW), lacks(['decimals', 1, 'payments[0].covered']))
  // The writer refuses what the file has no place for, and only that.
  const r = structuredClone(read(file('undated')).records)
  r.accounts[0].address = '0x1'
  assert.deepEqual(writeRecords(r, NOW), lacks(['wallet_accounts', 1, 'accounts[0].address']))
  // Without a balance there is none to correct.
  const none = structuredClone(read(file('undone-in-balance')).records)
  none.accounts[0].balance = null
  assert.deepEqual(writeRecords(none, NOW).contents.balance_needed, [])
  // An entry that only one set has is a difference by itself, on either side.
  const more = structuredClone(read(plain).records)
  more.commitments.push({...more.commitments[0], id: 'obl_' + '9'.repeat(32)})
  assert.deepEqual([compareRecords(more, read(plain).records).same, compareRecords(read(plain).records, more).same], [false, false])
})

test('RF16b. budgets and holds side by side: what differs is named, the time left is not', () => {
  const pair = edit => { const [a, b] = [0, 1].map(() => structuredClone(read(file('budgets-and-holds')).records)); edit(b); return compareRecords(a, b) }
  assert.equal(pair(b => { b.holds[0].left_ms = 5; b.budgets[0].revision = 9 }).same, true)
  assert.deepEqual(pair(b => { b.holds[1].state = 'paying' }).holds.different.map(d => d.fields), [['state']])
  assert.deepEqual(pair(b => { b.budgets[1].limit_amount = '1' }).budgets.different.map(d => d.fields), [['limit_amount']])
  const c = pair(b => { delete b.commitments[0].budget_id; delete b.commitments[0].budget_period; delete b.payments[0].budget_id; delete b.payments[0].budget_period; delete b.holds })
  assert.deepEqual([c.same, c.commitments.different[0].fields, c.payments.different[0].fields, c.holds.only_first.length], [false, ['budget_id', 'budget_period'], ['budget_id', 'budget_period'], 3])
  assert.equal(Object.hasOwn(compareRecords(read(file('plain')).records, read(file('plain')).records), 'budgets'), false)
})

test('RF18. a time of saving counts in the comparison only where it stands in for a date nobody stated', () => {
  const pair = (name, edit, change) => { const [a, b] = [0, 1].map(() => { const r = structuredClone(read(file(name)).records); edit(r); return r }); change(b); return [compareRecords(a, b), compareRecords(b, a)] }
  const of = c => [c.same, c.accounts.different.map(d => d.fields), c.payments.different.map(d => d.fields)]
  const balance = r => r.accounts[0].balance, payment = r => r.payments[0], nothing = () => {}
  const undated = r => { balance(r).as_of = null; payment(r).paid_at = null }, name = 'paid-in-balance'
  const cases = [
    [undated, r => { balance(r).recorded_at = NOW }, [false, [['balance.recorded_at']], []]],
    [undated, r => { payment(r).created_at = NOW }, [false, [], [['created_at']]]],
    [undated, nothing, [true, [], []]],
    [nothing, r => { balance(r).recorded_at = NOW; payment(r).created_at = NOW }, [true, [], []]],
    // A date in one set and none in the other is one difference, not two.
    [nothing, r => { undated(r); balance(r).recorded_at = NOW; payment(r).created_at = NOW }, [false, [['balance.as_of']], [['paid_at']]]],
    [undated, r => { r.accounts[0].reserve.recorded_at = r.accounts[0].created_at = r.commitments[0].created_at = r.saved_at = NOW; r.revision = 99; payment(r).revision = 9 }, [true, [], []]],
    [undated, r => { r.accounts[0].balance = null }, [false, [['balance.amount']], []]]
  ]
  for (const [i, [edit, change, want]] of cases.entries()) for (const c of pair(name, edit, change)) assert.deepEqual(of(c), want, `case ${i}`)
})

test('RF19. a character this program does not know yet is no fault: the same label is accepted by older and newer programs', () => {
  for (const label of ['\u{1faea}', '\u0378', '\u{1fffd}', 'Rent \u{1faea}', '\ue000']) {
    assert.equal(labelProblem(label), null, JSON.stringify(label))
    assert.equal(read(file('plain').replace('"Rent"', `"${label}"`)).records.commitments[0].label, label)
  }
  for (const label of ['\u0301', '\u0301\u0302', '\u0301 \u0302', '\u20dd', '\u0903', '\u0301\u200d\u0301', '\u20dd\u200c\u20dd', '\u0301\u200d\u0301 \u0302', '\u0301\ufe0f']) assert.equal(labelProblem(label), 'characters', JSON.stringify(label))
})

test('RF20. version 2 is written only for a wallet, whatever version the caller names, and comparing two sets shows what is new', () => {
  const wallet = read(file('wallet')).records, plain = read(file('plain')).records
  for (const version of [1, 2]) {
    assert.match(writeRecords({...wallet, version}, NOW).text, /"version": 2,/)
    assert.equal(writeRecords({...plain, version}, NOW).text, file('plain'), 'without a wallet it is the same text as before')
  }
  assert.equal(read(file('wallet')).contents.network, 'robinhood')
  const other = structuredClone(wallet)
  delete other.accounts[0].failed_reading; delete other.payments[0].match; delete other.payments[1].paid_elsewhere; delete other.accounts[1].balance.source
  for (const [a, b] of [[wallet, other], [other, wallet]]) {
    const c = compareRecords(a, b)
    assert.deepEqual([c.same, c.accounts.different.map(d => d.fields), c.payments.different.map(d => d.fields)], [false, [['failed_reading'], ['balance.source']], [['match'], ['paid_elsewhere']]])
  }
  assert.equal(compareRecords(wallet, structuredClone(wallet)).same, true)
  // A program that knows the version but not what is new in it names exactly that.
  const old = readRecords(file('wallet'), {supports: FEATURES.filter(f => !['wallet_readings', 'payment_matches', 'payments_elsewhere'].includes(f))}, NOW)
  assert.deepEqual([old.code, old.names], ['unsupported', ['wallet_readings', 'payment_matches', 'payments_elsewhere']])
})

test('RF22. a file with one of several currencies says so, keeps it when saved again, and cannot get another currency', () => {
  const r = read(file('one-currency')), {records} = r; assert.deepEqual([r.contents.left_out, r.contents.units, records.version], [['ETH', 'EUR'], ['USDG'], 2])
  assert.equal(writeRecords({...records, version: 1, left_out: ['EUR', 'ETH']}, NOW).text, file('one-currency'), 'in alphabetical order, whatever the caller gives')
  const old = readRecords(file('one-currency-typed'), {supports: FEATURES.filter(f => f !== 'left_out')}, NOW); assert.deepEqual([old.code, old.names], ['unsupported', ['left_out']])
  const {left_out, ...whole} = read(file('one-currency-typed')).records; assert.equal(writeRecords(whole, NOW).text, file('plain')); assert.equal(compareRecords(whole, {...whole, left_out}).same, true, 'the rows are the same; contents says what is missing')
  for (const accounts of [read(file('wallet-typed-on-testnet')).records, records]) { const x = structuredClone(accounts); delete x.left_out; x.accounts[0].unit = 'ETH'; const w = writeRecords(x, NOW); assert.deepEqual([w.ok, w.code, w.field], [false, 'contradiction', 'accounts[0].wallet_unit']) }
  // A budget has no account, but a currency: it cannot be one that is said to be left out, nor a third one.
  const budget = unit => ({id: 'bud_' + '9'.repeat(32), unit, account_id: null, label: null, limit_amount: '5', period: 'once', status: 'open', revision: 1, created_at: '2027-03-01T09:00:00Z'}), part = read(file('one-currency-typed')).records
  for (const [unit, want] of [['CHF', 'budgets[0].unit'], ['EUR', 'budgets[0].unit'], ['USD', undefined]]) assert.equal(writeRecords({...part, budgets: [budget(unit)]}, NOW).field, want, unit)
})

test('RF23. figures of a trial without a currency of the wallet: the file says it, and a program that does not know that refuses it', () => {
  const r = read(file('one-currency-of-a-trial')); assert.deepEqual([r.contents.network, r.records.trial_network, r.records.accounts[0].network], ['robinhood-testnet', 'robinhood-testnet', undefined])
  const old = readRecords(file('one-currency-of-a-trial'), {supports: FEATURES.filter(f => f !== 'trial_network')}, NOW); assert.deepEqual([old.code, old.names], ['unsupported', ['trial_network']])
  const {left_out, ...whole} = r.records, w = writeRecords(whole, NOW); assert.deepEqual([w.ok, JSON.parse(w.text).version, w.contents.network], [true, 2, 'robinhood-testnet'], 'also when nothing is left out')
})

test('RF21. an address, a block and a transaction have no place in version 2 either', () => {
  for (const [from, to, name] of [['"network": "robinhood"', '"network": "robinhood", "address": "0x1"', 'wallet_accounts'], ['"source": "wallet"', '"source": "wallet", "block_number": "5"', 'wallet_accounts'],
    ['"source": "wallet"', '"source": "wallet", "block_hash": "0x1"', 'wallet_accounts'], ['"in_balance"', '"external_ref": "0x1", "in_balance"', 'payment_references']]) {
    const r = readRecords(file('wallet').replace(from, to), ALL, NOW)
    assert.deepEqual([r.code, r.names], ['unsupported', [name]], to)
  }
})

test('RF24. faults inside repeats are named exactly; a program without repeats says what it lacks, whatever is inside', () => {
  const without = {supports: FEATURES.filter(f => f !== 'repeats')}
  for (const c of refusedRepeats) {
    const {found, ...r} = readRecords(c.text, ALL, NOW)
    assert.deepEqual([r, found], [refusal(c.code, c.field), undefined], c.why)
    if (c.why !== 'an empty list of repeats') assert.deepEqual(readRecords(c.text, without, NOW).names, ['repeats'], c.why)
  }
  assert.deepEqual(readRecords(file('repeats'), {supports: FEATURES.filter(f => f !== 'budgets')}, NOW).names, ['budgets'])
  assert.deepEqual(readRecords(file('repeats'), {supports: []}, NOW).names.toSorted(), ['budgets', 'repeats'])
})

test('RF25. version 3 is written exactly while there is a repeat, and may have everything that version 2 has', () => {
  for (const c of valid) {
    const {records, contents} = read(c.text), has = c.features.includes('repeats')
    assert.deepEqual([records.version === 3, contents.repeats !== undefined, /"version": 3|"repeats"|"rep_/.test(c.text)], [has, has, has], c.name)
    for (const version of [1, 2, 3]) assert.equal(writeRecords({...records, version}, NOW).text, file(c.sameAs ?? c.name), `${c.name}: the caller cannot choose the version`)
    if (has) continue
    assert.equal(writeRecords({...records, repeats: []}, NOW).text, file(c.sameAs ?? c.name), 'an empty list is left out')
  }
  const {repeats} = read(file('repeats')).records, once = [{...repeats[4], account_id: accountId(1)}]
  // Together with one currency, and with a trial. Without the repeat it is the file from before.
  for (const name of ['one-currency', 'one-currency-typed', 'one-currency-of-a-trial', 'wallet']) {
    const w = writeRecords({...read(file(name)).records, repeats: once}, NOW)
    assert.ok(w.ok, name)
    assert.deepEqual([JSON.parse(w.text).version, w.contents.repeats, w.contents.network], [3, 1, read(file(name)).contents.network])
    const {repeats: _, ...rest} = read(w.text).records
    assert.equal(writeRecords(rest, NOW).text, file(name))
  }
  assert.deepEqual([read(file('repeats')).contents.repeats, read(file('repeats')).contents.units], [7, ['USD']])
})

test('RF26. a repeat takes one place of a limit on open commitments, and its amount is one of those with decimals', () => {
  const six = {supports: FEATURES, maxDecimals: 6}
  assert.ok(readRecords(file('repeats'), {supports: FEATURES, maxOpenCommitments: 6}, NOW).ok)
  assert.deepEqual(readRecords(file('repeats'), {supports: FEATURES, maxOpenCommitments: 5}, NOW), lacks(['open_commitments', 6, 'repeats[6]']))
  assert.deepEqual(readRecords(file('repeat').replace('"amount": "1000000000000000000000"', '"amount": "1"'), six, NOW), lacks(['decimals', 1, 'repeats[0].amount']))
})

test('RF27. two sets with repeats: a month that was paid in one of them is a difference of that month, not a month that the other lacks', () => {
  const {records} = read(file('repeat')), id = 'obl_' + 'b'.repeat(24) + '20270300'
  const entry = {id, account_id: accountId(1), category: 'promise', status: 'open', outstanding: records.repeats[0].amount, due_at: '2027-03-20T23:59:59Z', label: 'Rent', revision: 1, created_at: NOW}
  const kept = {...records, commitments: [entry]}
  for (const [a, b] of [[records, kept], [kept, records]]) assert.deepEqual([compareRecords(a, b).same, compareRecords(a, b).commitments.different], [true, []], 'stored as the rule says: the same')
  const paid = {...records, commitments: [{...entry, status: 'settled', outstanding: '0'}]}, c = compareRecords(records, paid)
  assert.deepEqual([c.same, c.commitments.only_second, c.commitments.different.map(d => [d.first.id, d.fields])], [false, [], [[id, ['status', 'outstanding']]]])
  const other = structuredClone(records)
  Object.assign(other.repeats[0], {amount: '5', last: '2027-09', revision: 9})
  assert.deepEqual([compareRecords(records, other).same, compareRecords(records, other).repeats.different[0].fields], [false, ['amount', 'last']])
  const {repeats, ...none} = records
  assert.equal(compareRecords(records, none).repeats.only_first.length, 1)
})
