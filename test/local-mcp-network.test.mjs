// Reading the balance of the user's own wallet: the settings, the requests, every fault, and that the endpoint is shown nowhere.
// All answers are made up. Nothing leaves this computer: a function takes the place of the network, or a server on this machine.
import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { inspect } from 'node:util'
import { ASSETS } from '../src/core.ts'
import { toChecksumAddress } from '../src/chain/address.ts'
import { PUBLIC_TESTNET_RPC } from '../src/chain/reader.ts'
import { CLOCK_APART_MS, DEADLINE_MS, closedList, openWallet, shortAddress } from '../src/local-mcp/network.ts'
import { WALLET_NETWORKS } from '../src/local-mcp/networks.ts'
import { blockHash, fakeRpc, quantity } from './chain-fixtures.mjs'

const ADDR = '0x' + '1'.repeat(40), KEY = 'k3y-that-nobody-may-see', URL_ = `https://node.example/v2/${KEY}`, NOW = Date.parse('2026-12-24T10:00:00Z')
const ENV = {TENORLOCK_NETWORK: 'robinhood-testnet', TENORLOCK_RPC_URL: URL_, TENORLOCK_WALLET: ADDR}
function node({eth = 2n * 10n ** 18n, usdg = 1_234_560_000n, ...state} = {}) {
  const rpc = fakeRpc({headTime: NOW / 1000 - 2, state})
  rpc.state.balances.set(ADDR, {eth, usdg})
  return rpc
}
const wallet = (rpc, env = {}, more = {}) => openWallet({...ENV, ...env}, {fetch: rpc.fetch, sleep: async () => {}, random: () => 0.5, ...more}).wallet
const read = (rpc, q = {}, more = {}) => wallet(rpc, {}, more).read({now: NOW, last: [], ...q})

test('LN1. without settings reading is off; a missing or wrong setting is named, never its value', () => {
  for (const env of [{}, {TENORLOCK_RPC_URL: ''}, {TENORLOCK_WALLET: '  '}]) assert.equal(openWallet(env), null)
  const problems = env => { const r = openWallet({...ENV, ...env}); assert.equal(r.wallet, null, JSON.stringify(env)); return r.problems.map(p => `${p.setting} ${p.code}`) }
  assert.deepEqual(problems({TENORLOCK_NETWORK: undefined, TENORLOCK_RPC_URL: undefined}), ['TENORLOCK_NETWORK missing', 'TENORLOCK_RPC_URL missing'])
  assert.deepEqual(problems({TENORLOCK_WALLET: ''}), ['TENORLOCK_WALLET missing'])
  for (const name of ['ethereum', '4663', 'Robinhood', 'robinhood ,']) assert.deepEqual(problems({TENORLOCK_NETWORK: name}), ['TENORLOCK_NETWORK unknown_network'])
  for (const url of ['http://node.example/', 'ftp://node.example', 'node.example', 'https://name:pass@node.example/', 'https://node.example/#part', 'http://127.0.0.1.node.example/', 'http://10.0.0.1/', 'file:///etc/passwd', 'Public'])
    assert.deepEqual(problems({TENORLOCK_RPC_URL: url}), ['TENORLOCK_RPC_URL invalid_endpoint'], url)
  const right = WALLET_NETWORKS[0].coins.USDG.contract, wrong = right.replace('D', 'd')
  assert.deepEqual(problems({TENORLOCK_WALLET: wrong}), ['TENORLOCK_WALLET invalid_checksum'])
  for (const address of ['0x1', 'name.eth', ADDR + ',' + ADDR, '0x' + '0'.repeat(40), '1'.repeat(64)]) assert.deepEqual(problems({TENORLOCK_WALLET: address}), ['TENORLOCK_WALLET invalid_address'], address)
  assert.doesNotMatch(JSON.stringify(openWallet({...ENV, TENORLOCK_RPC_URL: `http://node.example/${KEY}`, TENORLOCK_WALLET: wrong})), new RegExp(`${KEY}|${wrong}`))
  for (const url of ['http://localhost:8545/', 'http://127.0.0.1:8545', 'http://[::1]:8545/', ' https://node.example/x?key=1 ']) assert.ok(openWallet({...ENV, TENORLOCK_RPC_URL: url}).wallet, url)
  assert.equal(shortAddress(right.toLowerCase()), '0x5fc5...d168')
})

test('LN2. the table: two networks, contracts with a right checksum, the test network as everywhere in the project, and nothing in it can be changed', () => {
  assert.deepEqual(WALLET_NETWORKS.map(n => [n.setting, n.chainId]), [['robinhood', 4663], ['robinhood-testnet', 46630]])
  for (const {coins} of WALLET_NETWORKS) { assert.equal(toChecksumAddress(coins.USDG.contract), coins.USDG.contract); assert.deepEqual([coins.ETH.decimals, coins.ETH.contract, coins.USDG.decimals], [18, null, 6]) }
  const [eth, usdg] = ASSETS, own = WALLET_NETWORKS[1]
  assert.deepEqual([own.publicRpc, own.coins.ETH.assetId, own.coins.USDG.assetId, own.coins.USDG.contract, own.coins.USDG.decimals], [PUBLIC_TESTNET_RPC, eth.assetId, usdg.assetId, usdg.contract, usdg.decimals])
  assert.throws(() => { WALLET_NETWORKS[0].coins.USDG.contract = ADDR }, TypeError); assert.throws(() => { WALLET_NETWORKS[0].coins.X = 1 }, TypeError)
})

test('LN3. one reading: both coins at one block, at the scale of the records, two requests to the endpoint of the settings and to no other', async () => {
  const rpc = node(), r = await read(rpc)
  assert.deepEqual(r, {ok: true, block: {number: '1000000', hash: blockHash(1_000_000n), time: '2026-12-24T09:59:58Z'}, finality: 'soft', earlier: {},
    coins: {ETH: {ok: true, amount: '2' + '0'.repeat(18)}, USDG: {ok: true, amount: '123456' + '0'.repeat(16)}}})
  assert.deepEqual(rpc.requests.map(q => [q.url, q.method, q.redirect]), [[URL_, 'POST', 'manual'], [URL_, 'POST', 'manual']])
  assert.deepEqual([...new Set(rpc.methods())].sort(), ['eth_call', 'eth_chainId', 'eth_getBalance', 'eth_getBlockByNumber'])
  for (const q of rpc.requests) assert.deepEqual(Object.keys(q.headers).sort(), ['accept', 'content-type'])
  assert.deepEqual((await read(node({eth: 0n, usdg: 0n}))).coins, {ETH: {ok: true, amount: '0'}, USDG: {ok: true, amount: '0'}}, 'a real zero is a zero')
  const both = node(), w = wallet(both), [a, b] = await Promise.all([w.read({now: NOW, last: []}), w.read({now: NOW, last: []})])
  assert.equal(a, b); assert.equal(both.requests.length, 2, 'two calls at one moment share one reading')
})

test('LN4. "public" means the public host of the chosen network, and on the main network its own contract is asked', async () => {
  for (const [setting, host] of [['robinhood', 'https://rpc.mainnet.chain.robinhood.com'], ['robinhood-testnet', PUBLIC_TESTNET_RPC]]) {
    const {chainId, coins} = WALLET_NETWORKS.find(n => n.setting === setting), to = coins.USDG.contract.toLowerCase()
    const rpc = node({chainId: quantity(chainId), perCall: c => c.method === 'eth_call' && c.params[0].to === to ? {result: '0x' + (c.params[0].data === '0x313ce567' ? 6n : 5_000_000n).toString(16).padStart(64, '0')} : undefined})
    const r = await wallet(rpc, {TENORLOCK_NETWORK: setting, TENORLOCK_RPC_URL: 'public'}).read({now: NOW, last: []})
    assert.equal(r.coins.USDG.amount, '5' + '0'.repeat(18)); assert.equal(new URL(rpc.requests[0].url).origin, host)
  }
})

test('LN5. every fault has a name and gives no amount', async () => {
  const failed = async (state, code, q) => assert.deepEqual(await read(node(state), q), {ok: false, code}, code)
  await failed({chainId: '0x1237'}, 'chain_mismatch'); await failed({chainId: '0x1'}, 'chain_mismatch')
  await failed({http: [503, 503, 503]}, 'rpc_unavailable'); await failed({http: [301]}, 'rpc_unavailable'); await failed({http: [401]}, 'rpc_unavailable'); await failed({http: [429]}, 'rpc_rate_limited')
  await failed({override: () => new Response('<html>')}, 'rpc_invalid_response'); await failed({override: () => new Response('x'.repeat(70_000))}, 'rpc_invalid_response')
  await failed({override: () => { throw new TypeError('fetch failed ' + URL_) }}, 'rpc_unavailable')
  await failed({perCall: c => c.params[1]?.blockHash ? {error: {code: -32000, message: 'header not found'}} : undefined}, 'block_replaced')
  // One wrong token does not spoil the other coin, and does not give an amount either.
  for (const [state, code] of [[{decimals: 18n}, 'decimals_mismatch'], [{decimals: 7n}, 'decimals_mismatch'], [{code: false}, 'missing_code'], [{usdg: 10n ** 26n}, 'amount_out_of_range']]) {
    const {coins} = await read(node(state)); assert.deepEqual(coins.USDG, {ok: false, code}); assert.equal(coins.ETH.ok, true)
  }
  assert.equal((await read(node({usdg: 10n ** 24n - 1n}))).coins.USDG.amount.length, 36, 'the longest amount the records can hold')
})

test('LN6. a block far from the time of this computer, or lower than the last one, is not used', async () => {
  const edge = CLOCK_APART_MS + 3000
  assert.equal((await read(node(), {now: NOW - 2000 + CLOCK_APART_MS})).ok, true)
  for (const now of [NOW + edge, NOW - edge]) assert.deepEqual(await read(node(), {now}), {ok: false, code: 'time_differs'})
  assert.deepEqual(await read(node(), {last: [{number: '1000001', hash: blockHash(1_000_001n)}]}), {ok: false, code: 'node_behind'})
})

test('LN7. whether the block of the last reading is still there: yes, replaced, or not known; the reading itself stands', async () => {
  const last = (n, fork) => ({number: String(n), hash: blockHash(BigInt(n), fork)}), earlier = async (state, block) => (await read(node(state), {last: [block]})).earlier[block.hash]
  assert.equal(await earlier({}, last(999_990)), true); assert.equal(await earlier({}, last(1_000_000)), true)
  assert.equal(await earlier({}, last(999_990, 'b')), false); assert.equal(await earlier({}, last(1_000_000, 'b')), false)
  const two = await read(node(), {last: [last(999_990), last(999_980, 'b')]}); assert.deepEqual(Object.values(two.earlier), [true, false], 'both coins may have readings of their own')
  const asked = c => c.method === 'eth_getBlockByNumber' && c.params[0].startsWith('0x')
  for (const answer of [{result: null}, {error: {code: -32000, message: 'no'}}, {error: {code: -32005, message: 'limit'}}, {result: {number: '0x1', hash: blockHash(1n)}}, {result: {hash: 5}}, {result: 'x'}])
    assert.equal(await earlier({perCall: c => asked(c) ? answer : undefined}, last(999_990)), null, JSON.stringify(answer))
})

test('LN8. one reading ends in time, however slowly the other side answers', async () => {
  assert.equal(DEADLINE_MS, 10_000)
  const never = {fetch: (_, {signal}) => new Promise((_, no) => signal.addEventListener('abort', () => no(signal.reason)))}
  const deaf = {fetch: () => new Promise(() => {})}, // As a real connection does, the body of this one ends when it is told to stop.
    endless = {fetch: async (_, {signal}) => { let drip; return new Response(new ReadableStream({start(c) { drip = setInterval(() => c.enqueue(new Uint8Array(1)), 5); signal.addEventListener('abort', () => { clearInterval(drip); c.error(signal.reason) }) }})) }}
  for (const rpc of [never, deaf, endless]) {
    const from = performance.now(), r = await read(rpc, {}, {deadline_ms: 80})
    assert.deepEqual(r, {ok: false, code: 'rpc_unavailable'}); assert.ok(performance.now() - from < 1500)
  }
  // The next reading is a new one.
  let slow = true; const good = node(), w = wallet({fetch: (...a) => slow ? new Promise(() => {}) : good.fetch(...a)}, {}, {deadline_ms: 60})
  assert.equal((await w.read({now: NOW, last: []})).ok, false); slow = false; assert.equal((await w.read({now: NOW, last: []})).ok, true)
})

test('LN9. the closed list lets nothing through but these requests about this wallet', () => {
  const usdg = '0x' + 'a'.repeat(40), ok = closedList(ADDR, [undefined, usdg]), pin = {blockHash: '0x' + '5'.repeat(64), requireCanonical: true}, mine = '0x70a08231' + '0'.repeat(24) + '1'.repeat(40)
  const good = [['eth_chainId', []], ['eth_getBlockByNumber', ['latest', false]], ['eth_getBlockByNumber', ['0x10', false]], ['eth_getBalance', [ADDR, pin]], ['eth_call', [{to: usdg, data: mine}, pin]], ['eth_call', [{to: usdg, data: '0x313ce567'}, pin]]]
  const other = '0x' + '2'.repeat(40), wrong = [['eth_sendRawTransaction', ['0x00']], ['eth_sendTransaction', [{}]], ['personal_sign', []], ['eth_accounts', []], ['eth_getLogs', [{}]], ['eth_getTransactionCount', [ADDR, pin]], ['eth_chainId', [1]],
    ['eth_getBlockByNumber', ['latest', true]], ['eth_getBlockByNumber', ['pending', false]], ['eth_getBalance', [other, pin]], ['eth_getBalance', [ADDR, 'latest']], ['eth_call', [{to: other, data: mine}, pin]], ['eth_call', [{data: mine}, pin]],
    ['eth_call', [{to: undefined, data: mine}, pin]], ['eth_call', [{to: usdg, data: mine.replace(/1{40}$/, '2'.repeat(40))}, pin]], ['eth_call', [{to: usdg, data: '0xa9059cbb'}, pin]], ['eth_call', [{to: usdg, data: mine, from: ADDR}, pin]], ['eth_call', [{to: usdg, data: mine}, pin, {}]]]
  for (const [method, params] of good) assert.equal(ok({method, params}), true, method)
  for (const [method, params] of wrong) assert.equal(ok({method, params}), false, `${method} ${JSON.stringify(params)}`)
})

test('LN10. over a real connection on this computer: the key reaches the endpoint only, a redirect is not followed, and nothing shows the endpoint', async () => {
  const rpc = node(), seen = [], server = createServer(async (req, res) => {
    let body = ''; for await (const part of req) body += part
    seen.push({url: req.url, headers: req.headers})
    if (req.url.startsWith('/away')) { res.writeHead(307, {location: `http://127.0.0.1:${server.address().port}/v2/stolen`}); return res.end() }
    const r = await rpc.fetch(req.url, {method: 'POST', body, headers: {}}); res.writeHead(r.status, {'content-type': 'application/json'}); res.end(await r.text())
  })
  await new Promise(done => server.listen(0, '127.0.0.1', done))
  try {
    const at = path => openWallet({...ENV, TENORLOCK_RPC_URL: `http://127.0.0.1:${server.address().port}${path}`}).wallet, w = at('/v2/' + KEY), r = await w.read({now: NOW, last: []})
    assert.equal(r.coins.USDG.amount, '123456' + '0'.repeat(16))
    assert.deepEqual([...new Set(seen.map(s => s.url))], ['/v2/' + KEY]); for (const {headers} of seen) assert.deepEqual([headers.cookie, headers.authorization, headers.referer, headers.origin], Array(4).fill(undefined))
    for (const shown of [inspect(w, {depth: 9, showHidden: true}), JSON.stringify(w), JSON.stringify(r), String(w.read)]) assert.doesNotMatch(shown, new RegExp(`${KEY}|127\\.0\\.0\\.1`))
    seen.length = 0
    assert.deepEqual(await at('/away/' + KEY).read({now: NOW, last: []}), {ok: false, code: 'rpc_unavailable'})
    assert.ok(seen.every(s => s.url.startsWith('/away')))
  } finally { server.closeAllConnections(); await new Promise(done => server.close(done)) }
  assert.deepEqual(await openWallet({...ENV, TENORLOCK_RPC_URL: 'http://127.0.0.1:1/' + KEY}).wallet.read({now: NOW, last: []}), {ok: false, code: 'rpc_unavailable'})
})
