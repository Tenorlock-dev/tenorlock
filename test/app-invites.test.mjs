// D32 item 4: INVITED_OPERATORS is a required Worker secret. A missing, empty or malformed value denies every
// request (503 auth_unavailable) without disclosing any address; removal from the list refuses the operator, and
// a deleted operator comes back only through an explicit re-invitation. Synthetic fixtures only.
import test from 'node:test'
import assert from 'node:assert/strict'
import { ALICE, BOB, world, setup, newAgent, commitmentsPath, full } from './app-world.mjs'
import { invitations, MAX_INVITED } from '../src/app/auth.ts'
import { reinviteOperator } from '../src/app/recovery.ts'

const BAD = {
  missing: undefined,
  empty: '',
  'only whitespace': '   ',
  'a trailing comma': `${ALICE.email},`,
  'an empty entry': `${ALICE.email},,${BOB.email}`,
  'not an address': 'alice',
  'two addresses without a comma': `${ALICE.email} ${BOB.email}`,
  'two at signs': 'alice@@synthetic.example',
  'no domain dot': 'alice@synthetic',
  'too many entries': Array.from({length: MAX_INVITED + 1}, (_, i) => `op${i}@synthetic.example`).join(','),
  'not a string': 42
}

test('IV1. a missing, empty or malformed invite list denies every request, and no address leaks', async () => {
  for (const [name, value] of Object.entries(BAD)) {
    const w = world()
    const a = await setup(w, ALICE, 'svc-a.access')
    const {token} = await newAgent(w, ALICE, full(a.wallet))
    if (value === undefined) delete w.env.INVITED_OPERATORS; else w.env.INVITED_OPERATORS = value
    w.logs.length = 0
    const operator = await w.as(ALICE, 'GET', '/api/v1/me')
    const agent = await w.agent('svc-a.access', token, commitmentsPath(a.wallet))
    for (const [who, r] of [['operator', operator], ['agent', agent]]) {
      assert.deepEqual([r.status, r.body], [503, {error: 'auth_unavailable'}], `${name}: ${who}`)
      const seen = JSON.stringify(r.body) + w.logs.join('\n')
      for (const secret of [ALICE.email, BOB.email, 'synthetic.example', String(value)].filter(v => v && v.length > 3))
        assert.ok(!seen.includes(secret), `${name}: ${who} disclosed ${secret}`)
    }
  }
})

test('IV2. a valid list is case- and space-insensitive and holds exactly its entries', () => {
  assert.deepEqual([...invitations(` Alice@Synthetic.Example ,bob@synthetic.example`)], ['alice@synthetic.example', 'bob@synthetic.example'])
  assert.equal(invitations(Array.from({length: MAX_INVITED}, (_, i) => `op${i}@synthetic.example`).join(','))?.size, MAX_INVITED)
  for (const value of Object.values(BAD)) assert.equal(invitations(value), null, String(value))
})

test('IV3. removal refuses the operator at once; adding back an operator who was never deleted restores access', async () => {
  const w = world()
  const a = await setup(w, ALICE, 'svc-a.access')
  await setup(w, BOB, 'svc-b.access')
  w.env.INVITED_OPERATORS = BOB.email
  assert.deepEqual([(await w.as(ALICE, 'GET', '/api/v1/me')).status], [401])
  assert.equal((await w.as(BOB, 'GET', '/api/v1/me')).status, 200, 'others unaffected')
  w.env.INVITED_OPERATORS = `${BOB.email},${ALICE.email}`
  const back = await w.as(ALICE, 'GET', '/api/v1/me')
  assert.deepEqual([back.status, back.body.workspace.id], [200, a.workspace], 'the same workspace: nothing was deleted')
})

test('IV4. a deleted operator who is still invited stays refused until an explicit re-invitation, which gives an empty workspace', async () => {
  const w = world()
  const a = await setup(w, ALICE, 'svc-a.access')
  assert.equal((await w.as(ALICE, 'POST', '/api/v1/workspace/delete', {workspace_id: a.workspace})).status, 200)
  assert.equal((await w.as(ALICE, 'GET', '/api/v1/me')).status, 401, 'still on the list, still refused')
  await reinviteOperator(w.env.CONTROL, ALICE.sub, w.now)
  const again = await w.as(ALICE, 'GET', '/api/v1/me')
  assert.equal(again.status, 200)
  assert.notEqual(again.body.workspace.id, a.workspace)
  assert.equal((await w.as(ALICE, 'GET', '/api/v1/wallets')).body.wallets?.length ?? 0, 0, 'old data stays deleted')
})
