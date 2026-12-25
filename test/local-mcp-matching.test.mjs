// What fits together: recorded payments and transfers, as two made-up lists.
import test from 'node:test'
import assert from 'node:assert/strict'
import { matchPayments } from '../src/local-mcp/matching.ts'
const DAY = {from: '2026-12-20T00:00:00Z', to: '2026-12-22T23:59:59Z'}
const pay = (id, amount, day = '2026-12-21', told = '2026-12-22T09:00:00Z') => ({id, amount: String(amount), paid_at: day && day + 'T23:59:59Z', created_at: told}), out = (id, left, time = '2026-12-21T12:00:00Z') => ({id, left: String(left), time})
// Suggestions are of a time that was read completely, unless a test says otherwise.
const none = {suggested: [], several: [], not_found: [], unrecorded: [], parts: [], undecided: [], sums: [], untried: []}, is = (got, {suggested = [], ...want}) => assert.deepEqual(got, {...none, ...want, suggested: suggested.map(s => ({whole_time_read: true, ...s}))})

test('MP1. one of each amount: suggested. Nothing else of the same amount: not found, or not recorded', () => {
  is(matchPayments([pay('p1', 40), pay('p2', 41)], [out('t1', 40), out('t2', 7)], DAY), {suggested: [{transfer: 't1', payments: ['p1']}], not_found: [{payment: 'p2', whole_time_read: true}], unrecorded: ['t2']})
  is(matchPayments([pay('p1', '40000000000000000001')], [out('t1', '40000000000000000000')], DAY), {not_found: [{payment: 'p1', whole_time_read: true}], unrecorded: ['t1']})
})
test('MP2. equal amounts on one day are never sorted out by the program', () => {
  is(matchPayments([pay('p1', 40), pay('p2', 40)], [out('t1', 40), out('t2', 40)], DAY), {several: [{transfers: ['t1', 't2'], payments: ['p1', 'p2']}]})
  is(matchPayments([pay('p1', 40), pay('p2', 40)], [out('t1', 40)], DAY), {several: [{transfers: ['t1'], payments: ['p1', 'p2']}]})
  is(matchPayments([pay('p1', 40)], [out('t1', 40), out('t2', 40, '2026-12-20T03:00:00Z')], DAY), {several: [{transfers: ['t1', 't2'], payments: ['p1']}]})
  // A payment between two transfers ties them together, also where the ends do not touch.
  is(matchPayments([pay('p1', 40, '2026-12-19'), pay('p2', 40, '2026-12-22')], [out('t1', 40, '2026-12-20T10:00:00Z'), out('t2', 40, '2026-12-21T10:00:00Z')], DAY), {suggested: [{transfer: 't1', payments: ['p1'], whole_time_read: false}, {transfer: 't2', payments: ['p2']}]})
})
test('MP3. a day may be a day off, not two; without a date the week before it was told counts', () => {
  for (const [time, hit] of [['2026-12-20T00:00:00Z', 1], ['2026-12-22T23:59:59Z', 1], ['2026-12-19T23:59:59Z', 0], ['2026-12-23T00:00:00Z', 0]]) assert.equal(matchPayments([pay('p', 40)], [out('t', 40, time)], {from: '2026-12-18T00:00:00Z', to: '2026-12-24T00:00:00Z'}).suggested.length, hit, time)
  for (const [time, hit] of [['2026-12-15T09:00:00Z', 1], ['2026-12-15T08:59:59Z', 0], ['2026-12-22T10:00:00Z', 1]]) assert.equal(matchPayments([pay('p', 40, null)], [out('t', 40, time)], {from: '2026-12-10T00:00:00Z', to: '2026-12-24T00:00:00Z'}).suggested.length, hit, time)
})
test('MP4. not found says whether the whole time was read; a payment of another time is not mentioned', () => {
  is(matchPayments([pay('p1', 40, null), pay('p2', 5, '2026-12-01'), pay('p3', 6, '2026-12-23')], [], DAY), {not_found: [{payment: 'p1', whole_time_read: false}]})
  is(matchPayments([pay('p1', 40, '2026-12-22', '2026-12-22T09:00:00Z')], [], {from: DAY.from, to: '2026-12-22T10:00:00Z'}), {not_found: [{payment: 'p1', whole_time_read: true}]})
  is(matchPayments([pay('p1', 40, '2026-12-22', '2026-12-22T09:00:00Z')], [], {from: DAY.from, to: '2026-12-22T08:00:00Z'}), {not_found: [{payment: 'p1', whole_time_read: false}]})
})
test('MP5. one transfer for several payments, only if there is one way; one payment in parts is a remark', () => {
  is(matchPayments([pay('p1', 40), pay('p2', 60), pay('p3', 9)], [out('t1', 100)], DAY), {suggested: [{transfer: 't1', payments: ['p1', 'p2']}], not_found: [{payment: 'p3', whole_time_read: true}]})
  is(matchPayments([pay('p1', 40), pay('p2', 60), pay('p3', 60)], [out('t1', 100)], DAY), {several: [{transfers: ['t1'], payments: ['p1', 'p2', 'p3']}]})
  is(matchPayments([pay('p1', 40), pay('p2', 60)], [out('t1', 100), out('t2', 100)], DAY), {several: [{transfers: ['t1', 't2'], payments: ['p1', 'p2']}]})
  is(matchPayments([pay('p1', 100)], [out('t1', 40), out('t2', 60)], DAY), {not_found: [{payment: 'p1', whole_time_read: true}], unrecorded: ['t1', 't2'], parts: [{payment: 'p1', transfers: ['t1', 't2']}]})
  is(matchPayments([pay('p1', 60)], [out('t1', 60)], DAY), {suggested: [{transfer: 't1', payments: ['p1']}]})
})
test('MP6. random lists: everything is in exactly one place, and nothing is suggested that does not add up', () => {
  let s = 7; const rnd = n => (s = s * 48271 % 2147483647) % n
  for (let i = 0; i < 3000; i++) {
    const day = () => `2026-12-${20 + rnd(3)}`, P = Array.from({length: rnd(6)}, (_, k) => pay('p' + k, 1 + rnd(6), rnd(4) ? day() : null)), T = Array.from({length: rnd(6)}, (_, k) => out('t' + k, 1 + rnd(9), `${day()}T1${rnd(9)}:00:00Z`)), r = matchPayments(P, T, DAY)
    const ps = [...r.suggested.flatMap(x => x.payments), ...r.several.flatMap(x => x.payments), ...r.not_found.map(x => x.payment)], ts = [...r.suggested.map(x => x.transfer), ...r.several.flatMap(x => x.transfers), ...r.unrecorded]
    assert.deepEqual([...ps].sort(), P.map(p => p.id).sort()); assert.deepEqual([...ts].sort(), T.map(t => t.id).sort())
    const sum = ids => ids.reduce((a, id) => a + Number(P.find(p => p.id === id).amount), 0)
    for (const x of r.suggested) assert.equal(sum(x.payments), Number(T.find(t => t.id === x.transfer).left))
    for (const x of r.suggested.filter(x => x.payments.length === 1)) assert.equal(P.filter(p => p.amount === T.find(t => t.id === x.transfer).left && r.not_found.some(n => n.payment === p.id) && p.paid_at?.slice(0, 10) === '2026-12-21').length, 0, 'an equal payment of the same time is never left out')
  }
})

// What is true, found by trying every choice.
const choices = (sum, list) => { const hits = []; for (let m = 1; m < 1 << list.length; m++) { const some = list.filter((_, i) => m >> i & 1); if (some.length > 1 && some.reduce((a, x) => a + Number(x.amount), 0) === sum) hits.push(some.map(x => x.id)) } return hits }
test('MP7. one transfer for several of many equal payments: every payment that can be part of it is named, none is called not found', () => {
  for (const n of [3, 4, 6, 12, 13, 40]) is(matchPayments(Array.from({length: n}, (_, i) => pay('p' + i, 25)), [out('t', 50)], DAY), {several: [{transfers: ['t'], payments: Array.from({length: n}, (_, i) => 'p' + i)}]})
  let s = 11; const rnd = n => (s = s * 48271 % 2147483647) % n
  for (let i = 0; i < 600; i++) {
    const P = Array.from({length: 2 + rnd(9)}, (_, k) => pay('p' + k, 1 + rnd(9))), sum = 10 + rnd(20), hits = choices(sum, P), r = matchPayments(P, [out('t', sum)], DAY), named = [...new Set(hits.flat())].sort()
    assert.deepEqual([...r.suggested, ...r.several].flatMap(x => x.payments).sort(), named); assert.equal(r.suggested.length, hits.length === 1 ? 1 : 0); assert.deepEqual(r.not_found.map(x => x.payment).sort(), P.map(p => p.id).filter(p => !named.includes(p)).sort()); assert.equal(r.unrecorded.length, hits.length ? 0 : 1)
  }
})
test('MP8. more than twelve payments are all tried; if that is too much, nothing is said about them', () => {
  // The two that belong together are the ones farthest from the day of the transfer.
  const many = [...Array.from({length: 14}, (_, i) => pay('x' + i, 1000 + i)), pay('a', 40, '2026-12-22'), pay('b', 60, '2026-12-22')]; let r = matchPayments(many, [out('t', 100, '2026-12-21T00:00:00Z')], DAY); assert.deepEqual([r.suggested.map(x => x.payments), r.not_found.length, r.unrecorded], [[['a', 'b']], 14, []])
  const wild = Array.from({length: 40}, (_, i) => pay('w' + i, 10n ** 12n + 3n ** BigInt(i))), began = Date.now(); r = matchPayments([...wild, pay('z', 7)], [out('t', 20n * 10n ** 12n + 5n), out('u', 3)], DAY)
  const [u] = r.undecided; assert.deepEqual([r.undecided.length, u.transfers, r.unrecorded, r.suggested, r.several], [1, ['t'], ['u'], [], []])
  assert.ok(u.payments.length === 29 && u.payments.includes('z') && Date.now() - began < 5000); assert.deepEqual([...u.payments, ...r.not_found.map(x => x.payment)].sort(), [...wild.map(p => p.id), 'z'].sort())
  // The other way round: one payment and too many transfers. Neither side is called missing.
  r = matchPayments([pay('p', 20n * 10n ** 12n + 5n)], Array.from({length: 26}, (_, i) => out('t' + i, 10n ** 12n + 3n ** BigInt(i))), DAY); assert.deepEqual([r.undecided[0].payments, r.not_found, r.parts], [['p'], [], []]); assert.ok(r.unrecorded.every(t => !r.undecided[0].transfers.includes(t)))
})
const sum = (transfer, payments, more = false, might = payments) => ({transfer, payments, more, might: [...might].sort()}), tidy = r => ({...r, sums: r.sums.map(x => ({...x, might: [...x.might].sort()}))})
test('MP9. equal amounts stay paired, and a sum that fits as well is named beside them without changing any list', () => {
  is(tidy(matchPayments([pay('a', 100), pay('b', 50)], [out('t', 150), out('u', 100)], DAY)), {suggested: [{transfer: 'u', payments: ['a']}], not_found: [{payment: 'b', whole_time_read: true}], unrecorded: ['t'], sums: [sum('t', ['a', 'b'])]})
  is(tidy(matchPayments([pay('a', 50), pay('b', 25), pay('c', 25)], [out('t', 50)], DAY)), {suggested: [{transfer: 't', payments: ['a']}], not_found: ['b', 'c'].map(payment => ({payment, whole_time_read: true})), sums: [sum('t', ['c', 'b'])]})
  is(tidy(matchPayments([pay('a', 20), pay('b', 30), pay('c', 50)], [out('t', 20), out('u', 30), out('v', 50)], DAY)), {suggested: [['t', 'a'], ['u', 'b'], ['v', 'c']].map(([transfer, p]) => ({transfer, payments: [p]})), sums: [sum('v', ['b', 'a'])]})
  is(matchPayments([pay('a', 100)], [out('t', 100), out('u', 60), out('v', 40)], DAY), {suggested: [{transfer: 't', payments: ['a']}], unrecorded: ['u', 'v'], parts: [{payment: 'a', transfers: ['u', 'v']}]})
  // A sum of payments without a transfer of their own is suggested, and another way with the paired ones is named, never the same one again.
  is(tidy(matchPayments([pay('a', 10), pay('b', 20), pay('c', 25), pay('d', 5)], [out('t', 30), out('u', 25), out('v', 5)], DAY)), {suggested: [['u', ['c']], ['v', ['d']], ['t', ['b', 'a']]].map(([transfer, payments]) => ({transfer, payments: payments.sort()})), sums: [{...sum('t', ['c', 'd']), might: ['a', 'b', 'c', 'd']}, sum('u', ['b', 'd'])]})
})
test('MP12. compared with every choice there is: what pairs of equal amounts, sums and remarks have to be', () => {
  let s = 5; const rnd = n => (s = s * 48271 % 2147483647) % n, key = ids => [...ids].sort().join()
  for (let i = 0; i < 3000; i++) {
    const P = Array.from({length: rnd(9)}, (_, k) => pay('p' + k, 1 + rnd(12))), T = Array.from({length: rnd(5)}, (_, k) => out('t' + k, 1 + rnd(18))), r = matchPayments(P, T, DAY), some = list => list.map(x => x.id)
    const all = [...r.suggested.map(x => ({...x, transfers: [x.transfer]})), ...r.several]
    // Every equal amount: a pair is suggested, more than a pair is open. Nothing else is in these groups.
    for (const n of new Set(P.map(p => p.amount))) { const ps = P.filter(p => p.amount === n), ts = T.filter(t => t.left === n); if (ts.length) assert.ok((ps.length === 1 && ts.length === 1 ? r.suggested.map(x => ({transfers: [x.transfer], payments: x.payments})) : r.several).some(g => key(g.payments) === key(some(ps)) && key(g.transfers) === key(some(ts)))) }
    // The rest: sums among the payments that have no equal transfer.
    const rest = P.filter(p => !T.some(t => t.left === p.amount)), left = T.filter(t => !P.some(p => p.amount === t.left)), ways = new Map(left.map(t => [t.id, choices(Number(t.left), rest)])), fits = new Set([...ways.values()].flat(2))
    assert.equal(key(r.not_found.map(x => x.payment)), key(some(rest).filter(p => !fits.has(p)))); assert.equal(key(r.unrecorded), key(some(left).filter(t => !ways.get(t).length)))
    assert.equal(key([...all.flatMap(x => x.payments), ...r.not_found.map(x => x.payment)]), key(some(P))); assert.equal(key([...all.flatMap(x => x.transfers), ...r.unrecorded]), key(some(T)))
    // The remarks: there if and only if there is another way, and the way that is named is one of them.
    for (const t of T) {
      const mine = r.suggested.find(x => x.transfer === t.id)?.payments, true_ways = choices(Number(t.left), P), other = true_ways.filter(w => !mine || key(w) !== key(mine)), found = r.sums.find(x => x.transfer === t.id)
      if (!found) { assert.ok(!other.length || ways.get(t.id)?.length && !mine, 'left out only if the transfer is open anyway'); continue }
      assert.ok(other.some(w => key(w) === key(found.payments))); assert.equal(found.more, other.length > 1); assert.equal(key(found.might), key(new Set(true_ways.flat())))
    }
    assert.deepEqual([r.undecided, r.untried], [[], []])
  }
})
test('MP13. many ordinary bills in cents, each with its transfer: all are suggested, and what has no other side is still named', () => {
  const cents = [1249, 399, 2715, 805, 4130, 1999, 575, 6320, 1488, 941, 3307, 2260, 777, 5112, 1834, 295, 4444, 2990, 1111, 3658, 1811, 647, 3820, 1203, 5758, 2839, 888, 8758, 2139, 1389]
  for (const n of [8, 12, 16, 20, 30, 300]) {
    const list = Array.from({length: n}, (_, i) => cents[i % 30] + 10_000 * Math.floor(i / 30)), began = Date.now(), r = matchPayments([...list.map((a, i) => pay('p' + i, a)), pay('x', 4)], [...list.map((a, i) => out('t' + i, a)), out('u', 21055)], DAY)
    assert.deepEqual([r.suggested.length, r.several, r.undecided, r.unrecorded, r.not_found.map(x => x.payment)], [n, [], [], ['u'], ['x']], String(n)); assert.ok(Date.now() - began < 5000); assert.ok(r.untried.includes('u') || (r.sums.find(x => x.transfer === 'u')?.more ?? n < 16), 'the remark, or that not every sum was tried')
  }
})
test('MP10. too many payments to try every sum: an equal amount and a transfer that is not recorded are still named, with that remark', () => {
  const wild = Array.from({length: 40}, (_, i) => pay('w' + i, 10n ** 12n + 3n ** BigInt(i))), sum = 20n * 10n ** 12n + 5n, r = matchPayments([...wild, pay('same', sum), pay('z', 7)], [out('t', sum), out('u', 7)], DAY)
  assert.deepEqual([r.suggested, r.undecided, r.untried], [[{transfer: 't', payments: ['same'], whole_time_read: true}, {transfer: 'u', payments: ['z'], whole_time_read: true}], [], ['t']])
  const q = matchPayments(wild, [...wild.map((p, i) => out('t' + i, p.amount)), out('u', sum)], DAY); assert.deepEqual([q.suggested.length, q.undecided, q.unrecorded, q.untried[0]], [40, [], ['u'], 'u'])
})
test('MP11. a block whose list may have been cut: the day of that block does not count as read', () => {
  const read = {...DAY, gaps: ['2026-12-21T08:00:00Z']}; is(matchPayments([pay('p', 40), pay('q', 5, '2026-12-20')], [], read), {not_found: [{payment: 'p', whole_time_read: false}, {payment: 'q', whole_time_read: true}]})
})
