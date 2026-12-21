// The lab page's wallet flow: EIP-6963 discovery, the account request, the challenge, personal_sign and
// verify, against the real lab Worker in process. Mock EIP-1193 providers only: they sign with the synthetic test
// keys of test/lab-fixtures.mjs. No real wallet, no network. Every flow that signs runs twice: with the fixtures' fake
// signatures, which need no package, and with real signatures and recovery, which skip when nothing is installed.
import test from 'node:test'
import assert from 'node:assert/strict'
import { personalMessageDigest } from '../src/siwe.ts'
import { discoverWallets, requestAccount, holderCheck, signOut, watchAccount, cleanInfo, checkFlow, labStatus } from '../lab/src/wallet.ts'
import { STATE_TEXT } from '../lab/src/copy.ts'
import { KEYS, world, THRESHOLD, ORIGIN, fakeVerifier } from './lab-fixtures.mjs'
import { without, CURVES } from './packages.mjs'

const noCurves = without(CURVES)
const noble = noCurves ? null : await import('@noble/curves/secp256k1.js')
const signature = noCurves ? null : await import('../src/lab/signature.ts')

const hex = b => Buffer.from(b).toString('hex')
function ethSign(key, text) {
  const rec = noble.secp256k1.sign(personalMessageDigest(text), Buffer.from(key.scalar.toString(16).padStart(64, '0'), 'hex'), {prehash: false, format: 'recovered'})
  return '0x' + hex(rec.slice(1)) + (27 + rec[0]).toString(16)
}
const realVerifier = () => ({sign: ethSign, recoverPersonalSigner: signature.nobleVerifier.recoverPersonalSigner})

// A mock EIP-1193 wallet. `behaviour` decides refusals and account switches; every method asked is recorded.
const walletFor = sign => function mockWallet(key, behaviour = {}) {
  const methods = [], listeners = new Map()
  let current = key
  const provider = {
    async request({method, params}) {
      methods.push(method)
      if (method === 'eth_requestAccounts') {
        if (behaviour.rejectAccounts) throw Object.assign(new Error('User rejected'), {code: 4001})
        return behaviour.noAccounts ? [] : [current.address]
      }
      if (method === 'eth_accounts') return [current.address]
      if (method === 'personal_sign') {
        if (behaviour.rejectSign) throw Object.assign(new Error('User rejected'), {code: 4001})
        const text = Buffer.from(params[0].slice(2), 'hex').toString('utf8')
        assert.equal(params[1].toLowerCase(), key.address.toLowerCase(), 'signs for the account it was asked about')
        if (behaviour.switchBeforeSign) current = behaviour.switchBeforeSign
        const sig = sign(behaviour.signWith ?? current, text)
        if (behaviour.switchAfterSign) current = behaviour.switchAfterSign
        return sig
      }
      throw Object.assign(new Error('Unsupported'), {code: 4200})
    },
    on(event, fn) { listeners.set(fn, event) },
    removeListener(event, fn) { listeners.delete(fn) },
    emit(event, ...args) { for (const [fn, e] of listeners) if (e === event) fn(...args) }
  }
  return {provider, methods, listeners}
}
// For the tests that must never reach a signature.
const mockWallet = walletFor(() => { throw new Error('nothing signs in this test') })
// A flow that signs, once per kind of signature. The check gets the verifier the Worker uses and wallets signing for it.
function flow(name, check) {
  const run = verifier => check({verifier, mockWallet: walletFor((key, text) => verifier.sign(key, text))})
  test(`${name} (fake signatures)`, () => run(fakeVerifier()))
  test(name, {skip: noCurves}, () => run(realVerifier()))
}
const fetcherFor = w => (path, init) => w.worker.fetch(new Request(ORIGIN + path, {...init, headers: {...init.headers, origin: ORIGIN, 'cf-connecting-ip': '203.0.113.9'}}), w.env)
const announce = (target, info, provider) => target.addEventListener('eip6963:requestProvider', () =>
  target.dispatchEvent(Object.assign(new Event('eip6963:announceProvider'), {detail: {info, provider}})))

test('LT1. discovery: none, one, several (user picks), duplicates once; names are bounded text, icons ignored, malformed announcements dropped', async () => {
  const none = new EventTarget()
  assert.deepEqual(await discoverWallets(none, 0, async () => {}), [])
  const t = new EventTarget(), a = mockWallet(KEYS[0]).provider, b = mockWallet(KEYS[1]).provider
  announce(t, {uuid: '11111111-1111-4111-8111-111111111111', name: 'Wallet A', rdns: 'test.a', icon: 'data:image/svg+xml,<svg onload=alert(1)>'}, a)
  announce(t, {uuid: '11111111-1111-4111-8111-111111111111', name: 'Wallet A again', rdns: 'test.a'}, a)
  announce(t, {uuid: '22222222-2222-4222-8222-222222222222', name: '  Wallet‮ B\u0000' + 'x'.repeat(80), rdns: 'test.b'}, b)
  announce(t, {uuid: 'not a uuid', name: 'Bad'}, a)
  announce(t, {uuid: '33333333-3333-4333-8333-333333333333', name: 'No provider'}, {})
  announce(t, {uuid: '44444444-4444-4444-8444-444444444444', name: ''}, a)
  const found = await discoverWallets(t, 0, async () => {})
  assert.deepEqual(found.map(f => f.info.name), ['Wallet A', 'Wallet B' + 'x'.repeat(32)])
  assert.ok(found.every(f => !('icon' in f.info)))
  assert.equal(found[1].provider, b)
  assert.equal(cleanInfo({uuid: '55555555-5555-4555-8555-555555555555', name: 7}), null)
})

flow('LT2. full flow with a mock wallet: account, challenge, personal_sign of the exact message, verify, pass; no chain switch, transaction or eth_sign', async ({verifier, mockWallet}) => {
  const w = world({verifier})
  w.rpc.hold(KEYS[0].address, THRESHOLD)
  const {provider, methods} = mockWallet(KEYS[0])
  const account = await requestAccount(provider)
  assert.equal(account, KEYS[0].address)
  const fetcher = fetcherFor(w)
  let lastCookie = null
  const spy = async (path, init) => { const r = await fetcher(path, init); lastCookie = r.headers.get('set-cookie') ?? lastCookie; return r }
  assert.equal(await holderCheck({provider, account, turnstile: 't', fetcher: spy}), 'holder')
  assert.match(lastCookie, /^__Host-lab_pass=v1\./)
  assert.deepEqual(methods, ['eth_requestAccounts', 'eth_accounts', 'personal_sign', 'eth_accounts'])
  for (const m of methods) assert.doesNotMatch(m, /switch|addEthereumChain|sendTransaction|eth_sign$|signTypedData/)
  assert.equal(await signOut(fetcher), true)
})

flow('LT3. the user rejects the account request ("rejected") or the signature ("rejected_signature"), and no verify call is made', async ({verifier, mockWallet}) => {
  await assert.rejects(requestAccount(mockWallet(KEYS[0], {rejectAccounts: true}).provider), e => e.state === 'rejected')
  await assert.rejects(requestAccount(mockWallet(KEYS[0], {noAccounts: true}).provider), e => e.state === 'no_account')
  const w = world({verifier})
  w.rpc.hold(KEYS[0].address, THRESHOLD)
  const paths = []
  const fetcher = (path, init) => { paths.push(path); return fetcherFor(w)(path, init) }
  const {provider} = mockWallet(KEYS[0], {rejectSign: true})
  assert.equal(await holderCheck({provider, account: KEYS[0].address, turnstile: 't', fetcher}), 'rejected_signature')
  assert.deepEqual(paths, ['/api/lab/challenge'])
  // The texts match how far the flow got: an account refusal shared nothing; a signature refusal came after the address was sent.
  assert.match(STATE_TEXT.rejected, /Nothing was signed or shared/)
  assert.doesNotMatch(STATE_TEXT.rejected_signature, /shared/)
  assert.match(STATE_TEXT.rejected_signature, /address was already sent/)
  assert.equal(w.db.raw.prepare('SELECT count(*) AS n FROM lab_challenge WHERE used_at IS NOT NULL').get().n, 0)
})

flow('LT4. a wrong or changed account: switching during signing stops the flow; a signature by another key is refused by the Worker', async ({verifier, mockWallet}) => {
  const w = world({verifier})
  for (const k of KEYS) w.rpc.hold(k.address, THRESHOLD)
  const switched = mockWallet(KEYS[0], {switchAfterSign: KEYS[1]})
  const paths = []
  const recording = (path, init) => { paths.push(path); return fetcherFor(w)(path, init) }
  assert.equal(await holderCheck({provider: switched.provider, account: KEYS[0].address, turnstile: 't', fetcher: recording}), 'account_changed')
  assert.deepEqual(paths, ['/api/lab/challenge'], 'no verify call after a switch')
  assert.equal(w.db.raw.prepare('SELECT count(*) AS n FROM lab_issue').get().n, 0, 'no pass slot used')
  const other = mockWallet(KEYS[0], {signWith: KEYS[1]})
  assert.equal(await holderCheck({provider: other.provider, account: KEYS[0].address, turnstile: 't', fetcher: fetcherFor(w)}), 'invalid_signature')
  // The wallet reports another account before signing: nothing is signed.
  const moved = mockWallet(KEYS[0])
  moved.provider.request = (orig => async args => args.method === 'eth_accounts' ? [KEYS[2].address] : orig(args))(moved.provider.request)
  assert.equal(await holderCheck({provider: moved.provider, account: KEYS[0].address, turnstile: 't', fetcher: fetcherFor(w)}), 'account_changed')
  // accountsChanged events
  const watched = mockWallet(KEYS[0])
  let changes = 0
  const stop = watchAccount(watched.provider, KEYS[0].address, () => changes++)
  watched.provider.emit('accountsChanged', [KEYS[0].address])
  watched.provider.emit('accountsChanged', [KEYS[1].address])
  watched.provider.emit('accountsChanged', [])
  stop()
  watched.provider.emit('accountsChanged', [KEYS[2].address])
  assert.equal(changes, 2)
})

flow('LT5. could_not_check, below_threshold, limit and unlock_off come back as distinct states', async ({verifier, mockWallet}) => {
  const run = async (w, key = KEYS[0]) => holderCheck({provider: mockWallet(key).provider, account: key.address, turnstile: 't', fetcher: fetcherFor(w)})
  const low = world({verifier}); low.rpc.hold(KEYS[0].address, THRESHOLD - 1n)
  assert.equal(await run(low), 'below_threshold')
  const down = world({verifier}); down.rpc.lab.finality = 'null'
  assert.equal(await run(down), 'could_not_check')
  const capped = world({verifier, settings: {FANOUT_PER_DAY: '1'}}); capped.rpc.hold(KEYS[0].address, THRESHOLD)
  assert.equal(await run(capped), 'holder')
  assert.equal(await run(capped), 'limit')
  // The per-IP limit is its own state, worded apart from the daily pass limit.
  const busy = world({verifier, ipLimit: 0}); busy.rpc.hold(KEYS[0].address, THRESHOLD)
  assert.equal(await run(busy), 'rate_limited')
  const { STATE_TEXT } = await import('../lab/src/copy.ts')
  assert.equal(STATE_TEXT.limit, 'Too many passes for this account today (UTC). Please try again tomorrow.')
  assert.match(STATE_TEXT.rate_limited, /^Too many checks from this connection in the last minute\. Nothing was unlocked\./)
  assert.doesNotMatch(STATE_TEXT.rate_limited, /account|today|tomorrow/)
  const off = world({verifier, settings: {HOLDER_UNLOCK: 'off'}})
  assert.equal(await run(off), 'unlock_off')
  const turnstile = world({verifier}); turnstile.turnstile.reply = {success: false}
  assert.equal(await run(turnstile), 'turnstile_failed')
})

test('LT6. untrusted replies: a challenge for another address, a network failure, a non-JSON or unknown outcome never lead to signing', async () => {
  const {provider, methods} = mockWallet(KEYS[0])
  const reply = body => async () => new Response(typeof body === 'string' ? body : JSON.stringify(body), {status: 200})
  const otherMessage = `lab.tenorlock.test wants you to sign in with your Ethereum account:\n${KEYS[1].address}\n\nx`
  assert.equal(await holderCheck({provider, account: KEYS[0].address, turnstile: 't', fetcher: reply({outcome: 'challenge', message: otherMessage})}), 'bad_reply')
  assert.equal(await holderCheck({provider, account: KEYS[0].address, turnstile: 't', fetcher: async () => { throw new TypeError('offline') }}), 'network_error')
  assert.equal(await holderCheck({provider, account: KEYS[0].address, turnstile: 't', fetcher: reply('<html>')}), 'bad_reply')
  assert.equal(await holderCheck({provider, account: KEYS[0].address, turnstile: 't', fetcher: async () => new Response('{"outcome":"something"}', {status: 500})}), 'bad_reply')
  assert.equal(await holderCheck({provider, account: 'not-an-address', turnstile: 't', fetcher: reply({})}), 'no_account')
  assert.ok(!methods.includes('personal_sign'))
  assert.equal(await signOut(async () => { throw new Error('offline') }), false)
  assert.equal(await signOut(async () => new Response('{"outcome":"forbidden_origin"}', {status: 403})), false)
  assert.equal(await signOut(async () => new Response('{"outcome":"signed_out"}', {status: 200})), true)
})

// A scripted lab reply for each path, and a record of every path asked.
const scripted = replies => {
  const paths = []
  const fetcher = async (path) => { paths.push(path); const [status, body] = replies[path] ?? [404, {outcome: 'not_found'}]
    return new Response(typeof body === 'string' ? body : JSON.stringify(body), {status}) }
  return {paths, fetcher}
}
const CHALLENGE = key => [200, {outcome: 'challenge', message: `localhost wants you to sign in with your Ethereum account:\n${key.address}\n\nsynthetic`}]

test('LT7. the flow asks the lab first: with holder features off, unavailable or offline, no human check runs and no wallet is asked anything', async () => {
  for (const [status, expected] of [[[200, {outcome: 'unlock_off'}], 'unlock_off'], [[503, {outcome: 'unavailable'}], 'unavailable'],
    [[200, {outcome: 'something'}], 'unavailable'], [[200, '<html>'], 'unavailable']]) {
    const wallet = mockWallet(KEYS[0])
    let human = 0, discovered = 0
    const {paths, fetcher} = scripted({'/api/lab/status': status})
    const state = await checkFlow({fetcher, human: async () => { human++; return 't' }, discover: async () => { discovered++; return [{info: {uuid: 'a', name: 'w', rdns: ''}, provider: wallet.provider}] },
      choose: async ws => ws[0]})
    assert.equal(state, expected)
    assert.deepEqual(wallet.methods, [], 'provider.request never called')
    assert.deepEqual([human, discovered], [0, 0])
    assert.deepEqual(paths, ['/api/lab/status'])
  }
  assert.equal(await labStatus(async () => { throw new TypeError('offline') }), 'network_error')
  // No human check possible here: still no wallet.
  const wallet = mockWallet(KEYS[0])
  const {fetcher} = scripted({'/api/lab/status': [200, {outcome: 'available'}]})
  assert.equal(await checkFlow({fetcher, human: async () => null, discover: async () => { throw new Error('not reached') }, choose: async ws => ws[0]}), 'not_ready')
  assert.deepEqual(wallet.methods, [])
})

flow('LT8. the order is status, human check, discovery, account request, challenge, signature, verify; several wallets wait for the pick', async ({verifier, mockWallet}) => {
  const w = world({verifier})
  w.rpc.hold(KEYS[0].address, THRESHOLD)
  const order = []
  const a = mockWallet(KEYS[1]), b = mockWallet(KEYS[0])
  const wrap = (m, name) => { const orig = m.provider.request; m.provider.request = async args => { order.push(`${name}:${args.method}`); return orig(args) } }
  wrap(a, 'a'); wrap(b, 'b')
  const fetcher = (path, init) => { order.push(path); return path === '/api/lab/status' ? Promise.resolve(new Response('{"outcome":"available"}')) : fetcherFor(w)(path, init) }
  const phases = []
  let account = ''
  const state = await checkFlow({fetcher,
    human: async () => { order.push('human'); return 'synthetic-token' },
    discover: async () => { order.push('discover'); return [{info: {uuid: 'a', name: 'A', rdns: ''}, provider: a.provider}, {info: {uuid: 'b', name: 'B', rdns: ''}, provider: b.provider}] },
    choose: async ws => { order.push('pick'); return ws[1] },
    onPhase: p => phases.push(p), onAccount: (_, address) => { account = address }})
  assert.equal(state, 'holder')
  assert.equal(account, KEYS[0].address)
  assert.deepEqual(phases, ['checking', 'human', 'looking', 'pick', 'connecting', 'signing'])
  assert.deepEqual(order, ['/api/lab/status', 'human', 'discover', 'pick', 'b:eth_requestAccounts', '/api/lab/challenge',
    'b:eth_accounts', 'b:personal_sign', 'b:eth_accounts', '/api/lab/verify'])
  assert.deepEqual(a.methods, [], 'the wallet not picked is never asked')
})

flow('LT9. after a signature, an unexpected or refused verify reply is "not_accepted" or the Worker state, never "nothing was signed"; invalid_message is known', async ({mockWallet}) => {
  const key = KEYS[0]
  const run = async verify => holderCheck({provider: mockWallet(key).provider, account: key.address, turnstile: 't',
    fetcher: scripted({'/api/lab/challenge': CHALLENGE(key), '/api/lab/verify': verify}).fetcher})
  assert.equal(await run([400, {outcome: 'invalid_message'}]), 'invalid_message')
  assert.equal(await run([400, {outcome: 'bad_request'}]), 'not_accepted')
  assert.equal(await run([403, {outcome: 'forbidden_origin'}]), 'not_accepted')
  assert.equal(await run([200, '<html>']), 'not_accepted')
  assert.equal(await run([500, {outcome: 'something'}]), 'not_accepted')
  for (const state of ['not_accepted', 'invalid_message', 'wallet_error', 'network_error', 'expired', 'replayed', 'invalid_signature', 'account_changed'])
    assert.doesNotMatch(STATE_TEXT[state], /nothing was signed/i, state)
  assert.match(STATE_TEXT.bad_reply, /before anything was signed/)
  // Every state the flow can return has its own text.
  for (const [state, text] of Object.entries(STATE_TEXT)) assert.ok(typeof text === 'string' && text.length > 10, state)
})

