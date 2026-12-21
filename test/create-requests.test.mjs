// Repeat-safe creates. A browser may send the same POST again on its own when a connection drops after the server
// received it, and an operator may submit a form again after an uncertain outcome. A create that carries an
// Idempotency-Key is applied at most once per workspace and key; requests without the header behave as before.
import test from 'node:test'
import assert from 'node:assert/strict'
import { ALICE, BOB, jittered, world } from './app-world.mjs'
import { WORKSPACE_TABLES } from '../src/app/store.ts'

const KEY = '6f1d2c3b-4a59-4e7f-8a1b-2c3d4e5f6a7b'
const OTHER_KEY = '0a1b2c3d-4e5f-4a6b-8c7d-8e9f0a1b2c3d'
const count = (w, sql, ...args) => w.env.LEDGER.raw.prepare(sql).get(...args).n

async function signIn(w, who = ALICE, address = '0x1111111111111111111111111111111111111111') {
  const me = await w.as(who, 'GET', '/api/v1/me')
  const wallet = await w.as(who, 'POST', '/api/v1/wallets', {address, label: 'Treasury'})
  assert.equal(wallet.status, 200, JSON.stringify(wallet.body))
  return {workspace: me.body.workspace.id, wallet: wallet.body.id}
}
const obligation = (wallet, extra = {}) => ({wallet_id: wallet, asset_id: 'USDG', category: 'debt', funding: 'unfunded',
  outstanding: '1000000000', due_at: '2026-12-31', label: 'Supplier invoice', ...extra})
// The dashboard's request: JSON, the app's own origin, and the key header when one is given.
async function send(w, path, body, key, who = ALICE) {
  return w.call('POST', path, {token: await w.operatorJwt(who), body, headers: key === undefined ? {} : {'idempotency-key': key}})
}
const obligationsOf = (w, s) => count(w, 'SELECT count(*) n FROM obligations WHERE workspace_id = ?', s.workspace)
const versionOf = (w, s) => w.env.LEDGER.raw.prepare('SELECT ledger_version v FROM workspaces WHERE id = ?').get(s.workspace).v

test('IK1. the same key and body three times: one obligation, 201 then 200 replays of the same record', async () => {
  const w = world()
  const s = await signIn(w)
  const before = versionOf(w, s)
  const answers = []
  for (let i = 0; i < 3; i++) answers.push(await send(w, '/api/v1/obligations', obligation(s.wallet), KEY))
  assert.deepEqual(answers.map(a => a.status), [201, 200, 200])
  assert.deepEqual(answers.map(a => a.headers.get('idempotent-replay')), [null, 'true', 'true'])
  assert.deepEqual(answers.map(a => a.body.id), Array(3).fill(answers[0].body.id))
  assert.deepEqual(answers[1].body, answers[0].body, 'the replay is the record the first request made')
  assert.equal(obligationsOf(w, s), 1)
  assert.equal(count(w, 'SELECT count(*) n FROM obligation_revisions WHERE workspace_id = ?', s.workspace), 1)
  assert.equal(count(w, "SELECT count(*) n FROM audit_events WHERE workspace_id = ? AND action = 'obligation.create'", s.workspace), 1)
  assert.equal(versionOf(w, s), before + 1, 'the register moved once')
})

test('IK2. the same key with a different body is 409 request_key_reused and writes nothing', async () => {
  const w = world()
  const s = await signIn(w)
  assert.equal((await send(w, '/api/v1/obligations', obligation(s.wallet), KEY)).status, 201)
  const version = versionOf(w, s)
  const changed = await send(w, '/api/v1/obligations', obligation(s.wallet, {outstanding: '2000000000'}), KEY)
  assert.deepEqual([changed.status, changed.body], [409, {error: 'conflict', reason: 'request_key_reused'}])
  assert.equal(obligationsOf(w, s), 1)
  assert.equal(versionOf(w, s), version)
  // The same values in another key order are the same body.
  const reordered = Object.fromEntries(Object.entries(obligation(s.wallet)).reverse())
  assert.equal((await send(w, '/api/v1/obligations', reordered, KEY)).status, 200)
})

test('IK3. only a keyed create is deduplicated: two unkeyed requests still make two rows, as before', async () => {
  const w = world()
  const s = await signIn(w)
  for (let i = 0; i < 2; i++) assert.equal((await send(w, '/api/v1/obligations', obligation(s.wallet))).status, 201)
  assert.equal(obligationsOf(w, s), 2, 'no header: unchanged behaviour')
  assert.equal(count(w, 'SELECT count(*) n FROM create_requests WHERE workspace_id = ?', s.workspace), 0, 'nothing is recorded without a key')
  for (let i = 0; i < 2; i++) await send(w, '/api/v1/obligations', obligation(s.wallet), KEY)
  assert.equal(obligationsOf(w, s), 3)
})

test('IK4. a key belongs to one workspace: the same key in two workspaces makes one row in each', async () => {
  const w = world()
  const a = await signIn(w, ALICE)
  const b = await signIn(w, BOB)
  const first = await send(w, '/api/v1/obligations', obligation(a.wallet), KEY, ALICE)
  const second = await send(w, '/api/v1/obligations', obligation(b.wallet), KEY, BOB)
  assert.deepEqual([first.status, second.status], [201, 201])
  assert.notEqual(first.body.id, second.body.id)
  assert.deepEqual([obligationsOf(w, a), obligationsOf(w, b)], [1, 1])
  // Bob's repeat is answered with Bob's record, never Alice's.
  const again = await send(w, '/api/v1/obligations', obligation(b.wallet), KEY, BOB)
  assert.deepEqual([again.status, again.body.id, again.body.wallet_id], [200, second.body.id, b.wallet])
})

test('IK5. a malformed key is 400 before anything is written; a refused create keeps no key', async () => {
  const w = world()
  const s = await signIn(w)
  for (const bad of ['short', 'x'.repeat(129), 'has space in it 0123', 'semi;colon-0123456789'])
    assert.deepEqual(await send(w, '/api/v1/obligations', obligation(s.wallet), bad).then(r => [r.status, r.body]),
      [400, {error: 'invalid_request', field: 'idempotency-key'}], bad)
  // A refused body records nothing, so the corrected form can be sent with the same key.
  assert.equal((await send(w, '/api/v1/obligations', obligation(s.wallet, {due_at: 'not a date'}), KEY)).status, 400)
  assert.equal(count(w, 'SELECT count(*) n FROM create_requests'), 0)
  assert.equal((await send(w, '/api/v1/obligations', obligation(s.wallet), KEY)).status, 201)
  assert.equal(obligationsOf(w, s), 1)
})

test('IK6. concurrent copies with one key: exactly one row, one 201 and replays of it, under every interleaving', async () => {
  for (const seed of [1, 2, 3, 5, 8, 13, 21, 34]) {
    const w = world()
    const s = await signIn(w)
    w.env.LEDGER = jittered(w.env.LEDGER, seed)
    const answers = await Promise.all(Array.from({length: 4}, () => send(w, '/api/v1/obligations', obligation(s.wallet), KEY)))
    assert.deepEqual(answers.map(a => a.status).sort(), [200, 200, 200, 201], `seed ${seed}: ${JSON.stringify(answers.map(a => a.body))}`)
    assert.equal(new Set(answers.map(a => a.body.id)).size, 1, `seed ${seed}`)
    assert.equal(obligationsOf(w, s), 1, `seed ${seed}`)
    assert.equal(count(w, 'SELECT count(*) n FROM obligation_revisions WHERE workspace_id = ?', s.workspace), 1, `seed ${seed}`)
  }
})

test('IK7. agents: a repeat is 409 duplicate_request naming the first agent, never a second agent or the token', async () => {
  const w = world()
  const s = await signIn(w)
  const body = {name: 'Payroll bot', expires_at: '2027-01-15T00:00:00Z'}
  const first = await send(w, '/api/v1/agents', body, KEY)
  assert.equal(first.status, 201)
  assert.match(first.body.token, /./)
  const again = await send(w, '/api/v1/agents', body, KEY)
  assert.deepEqual([again.status, again.body], [409, {error: 'conflict', reason: 'duplicate_request', agent_id: first.body.agent.id}])
  assert.doesNotMatch(JSON.stringify(again.body), new RegExp(first.body.token))
  const changed = await send(w, '/api/v1/agents', {...body, name: 'Other bot'}, KEY)
  assert.deepEqual([changed.status, changed.body], [409, {error: 'conflict', reason: 'request_key_reused'}])
  assert.equal(count(w, 'SELECT count(*) n FROM agents WHERE workspace_id = ?', s.workspace), 1)
  // Without a key, agent creation is as before.
  assert.equal((await send(w, '/api/v1/agents', body)).status, 201)
  assert.equal(count(w, 'SELECT count(*) n FROM agents WHERE workspace_id = ?', s.workspace), 2)
})

test('IK8. concurrent agent copies with one key: one agent, one token, the rest 409 duplicate_request', async () => {
  for (const seed of [1, 4, 9, 16]) {
    const w = world()
    const s = await signIn(w)
    w.env.LEDGER = jittered(w.env.LEDGER, seed)
    const body = {name: 'Payroll bot', expires_at: '2027-01-15T00:00:00Z'}
    const answers = await Promise.all(Array.from({length: 3}, () => send(w, '/api/v1/agents', body, KEY)))
    const made = answers.filter(a => a.status === 201)
    assert.equal(made.length, 1, `seed ${seed}: ${answers.map(a => a.status)}`)
    for (const a of answers.filter(a => a.status !== 201))
      assert.deepEqual([a.status, a.body], [409, {error: 'conflict', reason: 'duplicate_request', agent_id: made[0].body.agent.id}], `seed ${seed}`)
    assert.equal(count(w, 'SELECT count(*) n FROM agents WHERE workspace_id = ?', s.workspace), 1, `seed ${seed}`)
  }
})

test('IK9. a key is for one kind of create: an obligation key sent to agent creation is request_key_reused', async () => {
  const w = world()
  const s = await signIn(w)
  assert.equal((await send(w, '/api/v1/obligations', obligation(s.wallet), KEY)).status, 201)
  const agent = await send(w, '/api/v1/agents', {name: 'Payroll bot'}, KEY)
  assert.deepEqual([agent.status, agent.body], [409, {error: 'conflict', reason: 'request_key_reused'}])
  assert.equal(count(w, 'SELECT count(*) n FROM agents WHERE workspace_id = ?', s.workspace), 0)
  assert.equal((await send(w, '/api/v1/agents', {name: 'Payroll bot'}, OTHER_KEY)).status, 201)
})

test('IK10. workspace deletion removes its keys', async () => {
  const w = world()
  const s = await signIn(w)
  await send(w, '/api/v1/obligations', obligation(s.wallet), KEY)
  await send(w, '/api/v1/agents', {name: 'Payroll bot'}, OTHER_KEY)
  assert.equal(count(w, 'SELECT count(*) n FROM create_requests WHERE workspace_id = ?', s.workspace), 2)
  assert.ok(WORKSPACE_TABLES.includes('create_requests'), 'the purge covers the table')
  assert.equal((await w.as(ALICE, 'POST', '/api/v1/workspace/delete', {workspace_id: s.workspace})).status, 200)
  assert.equal(count(w, 'SELECT count(*) n FROM create_requests'), 0)
  for (const t of WORKSPACE_TABLES) assert.equal(count(w, `SELECT count(*) n FROM ${t} WHERE workspace_id = ?`, s.workspace), 0, t)
})

// The ledger commits a batch and the answer is lost on the way back (D1 reports an error after the write). The retry
// path then finds the request's own key: that is this request's create, not a repeat of another one.
function failAfterCommit(w) {
  const real = w.env.LEDGER
  let armed = true
  w.env.LEDGER = {...real, raw: real.raw, prepare: sql => real.prepare(sql), batch: async list => {
    const result = await real.batch(list)
    if (armed && list.some(st => /INSERT INTO create_requests/.test(st.sql))) { armed = false; throw new Error('D1_ERROR: Network connection lost.') }
    return result
  }}
}
test('IK11. a batch that committed before its answer failed is the request\'s own create: 201, with the agent token', async () => {
  const w = world()
  const s = await signIn(w)
  failAfterCommit(w)
  const made = await send(w, '/api/v1/obligations', obligation(s.wallet), KEY)
  assert.deepEqual([made.status, made.headers.get('idempotent-replay')], [201, null], JSON.stringify(made.body))
  assert.equal(obligationsOf(w, s), 1)
  failAfterCommit(w)
  const agent = await send(w, '/api/v1/agents', {name: 'Payroll bot'}, OTHER_KEY)
  assert.equal(agent.status, 201, JSON.stringify(agent.body))
  assert.match(agent.body.token, /./, 'the only copy of the token is returned, not dropped')
  assert.equal(count(w, 'SELECT count(*) n FROM agents WHERE workspace_id = ? AND id = ?', s.workspace, agent.body.agent.id), 1)
  // A true repeat is still answered as one.
  assert.equal((await send(w, '/api/v1/agents', {name: 'Payroll bot'}, OTHER_KEY)).body.reason, 'duplicate_request')
})
