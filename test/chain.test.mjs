// P6A chain module: Keccak-256, EIP-55, the JSON-RPC client and the testnet reader, on handcrafted
// synthetic fixtures only. No request leaves the process.
import test from 'node:test'
import assert from 'node:assert/strict'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import { readFileSync, readdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { keccak256, sponge256 } from '../src/chain/keccak.ts'
import { checkAddress, toChecksumAddress } from '../src/chain/address.ts'
import { DEFAULT_TIMEOUT_MS, DEFAULT_RETRIES } from '../src/chain/rpc.ts'
import { RpcChainReader, finalityOf, rpcEndpoint, abiString as decodeString, PUBLIC_TESTNET_RPC } from '../src/chain/reader.ts'
import { ASSETS, DomainError } from '../src/core.ts'
import { fakeRpc, word, quantity, abiString, blockHash } from './chain-fixtures.mjs'

const hex = b => Buffer.from(b).toString('hex')
const ADDR = '0x1111111111111111111111111111111111111111'
const ETH = ASSETS[0], USDG = ASSETS[1]
const NOW_S = Date.parse('2026-12-18T12:00:00Z') / 1000
const reader = (rpc, extra = {}) => {
  const delays = []
  let count = 0
  const r = new RpcChainReader({url: 'http://127.0.0.1:8792/', fetch: rpc.fetch, timeoutMs: 25, sleep: async ms => { delays.push(ms) }, random: () => 0.5,
    onRequest: () => { count++ }, ...extra}, 'local_fixture')
  return Object.assign(r, {delays, count: () => count})
}
const chain = (state = {}) => {
  const rpc = fakeRpc({headTime: NOW_S, state})
  rpc.state.balances.set(ADDR, {eth: 2n * 10n ** 18n, usdg: 1_234_560_000n})
  return rpc
}

// ---- Keccak-256 and EIP-55 ---------------------------------------------------------------------------------
test('C1. Keccak-256 matches published vectors; the sponge matches SHA3-256 across block boundaries', () => {
  assert.equal(hex(keccak256(new Uint8Array())), 'c5d2460186f7233c927e7db2dcc703c0e500b653ca82273b7bfad8045d85a470')
  assert.equal(hex(keccak256(new TextEncoder().encode('abc'))), '4e03657aea45a94fc7d47ba826c8d667c0d1e6e33a64a036ec44f58fa12d6c45')
  for (const n of [0, 1, 55, 135, 136, 137, 271, 272, 273, 1000]) {
    const input = Uint8Array.from({length: n}, (_, i) => (i * 31 + 7) & 0xff)
    assert.equal(hex(sponge256(input, 0x06)), createHash('sha3-256').update(input).digest('hex'), `length ${n}`)
  }
})

test('C2. EIP-55: published examples and the USDG testnet address verify; one changed letter case is bad_checksum', () => {
  for (const a of ['0x5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAed', '0xfB6916095ca1df60bB79Ce92cE3Ea74c37c5d359', '0xdbF03B407c01E7cD3CBea99509d93f8DDDC8C6FB',
    '0xD1220A0cf47c7B9Be7A2E6BA89F429762e7b9aDb', USDG.contract]) {
    assert.equal(toChecksumAddress(a.toLowerCase()), a)
    assert.deepEqual(checkAddress(a), {address: a, form: 'checksummed'})
    const i = a.search(/[a-fA-F]/g.exec(a.slice(2)) ? /[a-fA-F]/ : /x/)
    const flipped = a.slice(0, i) + (a[i] === a[i].toUpperCase() ? a[i].toLowerCase() : a[i].toUpperCase()) + a.slice(i + 1)
    assert.throws(() => checkAddress(flipped), e => e instanceof DomainError && e.code === 'bad_checksum', flipped)
  }
  // The rule written in P6: all lower case (or digits only) and all upper case carry no checksum and are accepted as written.
  assert.equal(checkAddress('0x5aaeb6053f3e94c9b9a09f33669435e7ef1beaed').form, 'lowercase')
  assert.equal(checkAddress('0x5AAEB6053F3E94C9B9A09F33669435E7EF1BEAED').form, 'uppercase')
  assert.equal(checkAddress(ADDR).form, 'lowercase')
  for (const bad of ['0x123', ADDR + '0', '5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAed', '0X5aaeb6053f3e94c9b9a09f33669435e7ef1beaed', '0x5aaeb6053f3e94c9b9a09f33669435e7ef1beaeg', null, 7])
    assert.throws(() => checkAddress(bad), e => e instanceof DomainError && e.code === 'bad_address', String(bad))
})

// ---- A normal read ------------------------------------------------------------------------------------------
test('C3. ok: both assets at one pinned block, two requests, and nothing but public parameters sent', async () => {
  const rpc = chain(), r = reader(rpc)
  const read = await r.readBalances(ADDR, ASSETS)
  assert.equal(read.status, 'ok')
  assert.deepEqual(read.block, {number: '1000000', hash: blockHash(1_000_000n), time: '2026-12-18T12:00:00Z'})
  assert.deepEqual(read.assets, [{assetId: ETH.assetId, status: 'ok', amount: '2000000000000000000'}, {assetId: USDG.assetId, status: 'ok', amount: '1234560000'}])
  assert.deepEqual([read.finality, read.safe, read.finalized], ['soft', '999960', '996000'])
  assert.equal(r.count(), 2)
  assert.deepEqual(rpc.requests.map(q => q.calls.map(c => [c.method, c.params])), [
    [['eth_chainId', []], ['eth_getBlockByNumber', ['latest', false]], ['eth_getBlockByNumber', ['safe', false]], ['eth_getBlockByNumber', ['finalized', false]]],
    [['eth_getBlockByNumber', ['0xf4240', false]], ['eth_getBalance', [ADDR, '0xf4240']],
      ['eth_call', [{to: USDG.contract.toLowerCase(), data: '0x70a08231' + '0'.repeat(24) + ADDR.slice(2)}, '0xf4240']]]])
  for (const q of rpc.requests) {
    assert.deepEqual(Object.keys(q.headers).sort(), ['accept', 'content-type'])
    assert.deepEqual([q.method, q.redirect], ['POST', 'manual'])
    assert.deepEqual(Object.keys(q.calls[0]).sort(), ['id', 'jsonrpc', 'method', 'params'])
  }
})

// ---- Failures: never zero, never a substitute ---------------------------------------------------------------
test('C4. timeout: retried twice with jitter, then rpc_unavailable', async () => {
  assert.deepEqual([DEFAULT_TIMEOUT_MS, DEFAULT_RETRIES], [3000, 2], 'the emulated check measures the real 3 s')
  const rpc = chain({hang: 3}), r = reader(rpc)
  assert.deepEqual(await r.readBalances(ADDR, ASSETS), {status: 'unavailable', errorCode: 'rpc_unavailable'})
  assert.deepEqual([r.count(), r.delays], [3, [200, 300]])
  const once = chain({hang: 1}), r2 = reader(once)
  assert.equal((await r2.readBalances(ADDR, ASSETS)).status, 'ok', 'one timeout, then the retry answers')
})

test('C5. HTTP 5xx is retried; 4xx and redirects are not; 429 is rpc_rate_limited and never retried', async () => {
  let rpc = chain({http: [503, 502]}), r = reader(rpc)
  assert.equal((await r.readBalances(ADDR, ASSETS)).status, 'ok')
  assert.equal(r.count(), 4)
  rpc = chain({http: [503, 503, 503]}); r = reader(rpc)
  assert.deepEqual(await r.readBalances(ADDR, ASSETS), {status: 'unavailable', errorCode: 'rpc_unavailable'})
  for (const status of [403, 301]) {
    rpc = chain({http: [status]}); r = reader(rpc)
    assert.deepEqual([await r.readBalances(ADDR, ASSETS), r.count()], [{status: 'unavailable', errorCode: 'rpc_unavailable'}, 1], String(status))
  }
  rpc = chain({http: [429]}); r = reader(rpc)
  assert.deepEqual([await r.readBalances(ADDR, ASSETS), r.count()], [{status: 'unavailable', errorCode: 'rpc_rate_limited'}, 1])
  // A rate limit reported inside a 200 reply, for one call or for the whole batch.
  rpc = chain({perCall: c => c.method === 'eth_getBalance' ? {error: {code: -32005, message: 'limit exceeded'}} : undefined}); r = reader(rpc)
  assert.deepEqual(await r.readBalances(ADDR, ASSETS), {status: 'unavailable', errorCode: 'rpc_rate_limited'})
  rpc = chain({override: () => new Response(JSON.stringify({jsonrpc: '2.0', id: null, error: {code: -32005, message: 'too many'}}))}); r = reader(rpc)
  assert.deepEqual(await r.readBalances(ADDR, ASSETS), {status: 'unavailable', errorCode: 'rpc_rate_limited'})
})

test('C6. wrong chain ID (4663, mainnet) is chain_mismatch and no balance is read', async () => {
  const rpc = chain({chainId: '0x1217'}), r = reader(rpc)
  assert.deepEqual(await r.readBalances(ADDR, ASSETS), {status: 'chain_mismatch', chainId: '0x1217'})
  assert.deepEqual(rpc.methods().filter(m => m === 'eth_getBalance' || m === 'eth_call'), [])
  const v = await reader(chain({chainId: '0x1'})).verifyAssets()
  assert.deepEqual(v, {status: 'chain_mismatch', chainId: '0x1'})
})

test('C7. missing code: balanceOf answering 0x is asset_mismatch, never a zero balance; ETH is unaffected', async () => {
  const read = await reader(chain({code: false})).readBalances(ADDR, ASSETS)
  assert.deepEqual(read.assets, [{assetId: ETH.assetId, status: 'ok', amount: '2000000000000000000'}, {assetId: USDG.assetId, status: 'asset_mismatch', errorCode: 'missing_code'}])
  const reverted = await reader(chain({perCall: c => c.method === 'eth_call' ? {error: {code: 3, message: 'execution reverted'}} : undefined})).readBalances(ADDR, [USDG])
  assert.deepEqual(reverted.assets, [{assetId: USDG.assetId, status: 'asset_mismatch', errorCode: 'call_reverted'}])
  const short = await reader(chain({perCall: c => c.method === 'eth_call' ? {result: '0x01'} : undefined})).readBalances(ADDR, [USDG])
  assert.deepEqual(short.assets, [{assetId: USDG.assetId, status: 'asset_mismatch', errorCode: 'bad_return'}])
})

test('C8. asset verification: code, decimals (18 versus 6) and symbol; each mismatch is named', async () => {
  const ok = await reader(chain()).verifyAssets()
  assert.equal(ok.status, 'ok')
  assert.deepEqual(ok.assets.map(a => [a.outcome, a.codePresent, a.decimals, a.symbol, a.detail]),
    [['verified', null, 18, 'ETH', null], ['verified', true, 6, 'USDG', null]])
  const cases = [[{code: false}, 'missing_code,decimals,symbol'], [{decimals: 18n}, 'decimals'], [{symbol: 'USDC'}, 'symbol'], [{symbol: 'usdg'}, 'symbol'],
    [{perCall: c => c.params[0]?.data === '0x95d89b41' ? {result: word(0x55534447) } : undefined}, 'symbol'],   // bytes32-style, not an ABI string
    [{perCall: c => c.params[0]?.data === '0x313ce567' ? {result: '0x'} : undefined}, 'decimals']]
  for (const [state, detail] of cases) {
    const v = await reader(chain(state)).verifyAssets()
    assert.deepEqual([v.assets[1].outcome, v.assets[1].detail], ['mismatch', detail], JSON.stringify(state, (k, x) => typeof x === 'bigint' ? String(x) : typeof x === 'function' ? 'fn' : x))
  }
  assert.equal(decodeString(abiString('USDG')), 'USDG')
  assert.equal(decodeString(abiString('x'.repeat(65))), null, 'over 64 bytes')
  assert.equal(decodeString(abiString('USDG').slice(0, -2) + '01'), null, 'non-zero padding')
  assert.equal(decodeString('0x' + word(64).slice(2) + word(4).slice(2) + Buffer.from('USDG').toString('hex').padEnd(64, '0')), null, 'wrong offset')
})

test('C9. an oversized or malformed balance is rpc_invalid_response; the largest uint256 is kept exactly', async () => {
  const max = (1n << 256n) - 1n
  let rpc = chain(); rpc.state.balances.set(ADDR, {eth: max, usdg: max})
  const read = await reader(rpc).readBalances(ADDR, ASSETS)
  assert.deepEqual(read.assets.map(a => a.amount), [String(max), String(max)])
  for (const bad of ['0x1' + '0'.repeat(64), '0x01', '0x', '12', 12, null, '-0x1']) {
    rpc = chain({perCall: c => c.method === 'eth_getBalance' ? {result: bad} : undefined})
    assert.deepEqual(await reader(rpc).readBalances(ADDR, ASSETS), {status: 'unavailable', errorCode: 'rpc_invalid_response'}, String(bad))
  }
})

test('C10. a reorg between the two requests is read again once; twice is unavailable', async () => {
  let rpc = chain({pinnedForkOnce: 'b'}), r = reader(rpc)
  const read = await r.readBalances(ADDR, ASSETS)
  assert.deepEqual([read.status, r.count()], ['ok', 4])
  // The pinned request answering for another block number is a broken reply, not a reorg.
  rpc = chain({perCall: c => c.method === 'eth_getBlockByNumber' && /^0x/.test(c.params[0])
    ? {result: {number: '0x1', hash: blockHash(1n), timestamp: quantity(NOW_S)}} : undefined})
  assert.deepEqual(await reader(rpc).readBalances(ADDR, ASSETS), {status: 'unavailable', errorCode: 'rpc_invalid_response'})
  rpc = chain({perCall: c => c.method === 'eth_getBlockByNumber' && /^0x/.test(c.params[0]) && c.params[0] !== 'latest'
    ? {result: {number: c.params[0], hash: blockHash(BigInt(c.params[0]), 'z'), timestamp: quantity(NOW_S)}} : undefined})
  r = reader(rpc)
  assert.deepEqual([await r.readBalances(ADDR, ASSETS), r.count()], [{status: 'unavailable', errorCode: 'rpc_unavailable'}, 4])
})

test('C11. finality: final, posted, soft and unknown; an unsupported tag is never assumed', async () => {
  assert.equal(finalityOf(100n, 120n, 110n), 'final')
  assert.equal(finalityOf(100n, 100n, 100n), 'final', 'N equal to the finalized block is final')
  assert.equal(finalityOf(100n, 100n, 99n), 'posted', 'N equal to the safe block is posted')
  assert.equal(finalityOf(100n, 99n, 99n), 'soft')
  assert.equal(finalityOf(100n, 120n, 90n), 'posted')
  assert.equal(finalityOf(100n, 90n, 50n), 'soft')
  assert.equal(finalityOf(100n, null, null), 'unknown')
  assert.equal(finalityOf(100n, null, 90n), 'unknown', 'no safe tag: soft and posted cannot be told apart')
  assert.equal(finalityOf(100n, 90n, null), 'soft')
  let read = await reader(chain({tags: {safe: false, finalized: false}})).readBalances(ADDR, ASSETS)
  assert.deepEqual([read.status, read.finality, read.safe, read.finalized], ['ok', 'unknown', null, null])
  read = await reader(chain({tags: {safe: true, finalized: false}})).readBalances(ADDR, ASSETS)
  assert.deepEqual([read.finality, read.finalized], ['soft', null])
  read = await reader(chain({perCall: c => c.params[0] === 'finalized' ? {result: null} : undefined})).readBalances(ADDR, ASSETS)
  assert.deepEqual([read.finality, read.finalized], ['soft', null])
})

test('C12. malformed replies are rpc_invalid_response, never a partial read', async () => {
  const bodies = [
    ['not json', 'oops'], ['an object', '{"a":1}'], ['short batch', JSON.stringify([{jsonrpc: '2.0', id: 1, result: '0xb626'}])],
    ['duplicate ids', calls => JSON.stringify(calls.map(() => ({jsonrpc: '2.0', id: 1, result: '0xb626'})))],
    ['no version', calls => JSON.stringify(calls.map(c => ({id: c.id, result: '0xb626'})))],
    ['result and error', calls => JSON.stringify(calls.map(c => ({jsonrpc: '2.0', id: c.id, result: '0x1', error: {code: 1}})))],
    ['bad error', calls => JSON.stringify(calls.map(c => ({jsonrpc: '2.0', id: c.id, error: 'boom'})))],
    ['invalid utf-8', () => new Uint8Array([0x5b, 0xff, 0x5d])],
    ['too large', () => '[' + ' '.repeat(70_000) + ']'],
    ['bad block hash', calls => JSON.stringify(calls.map(c => ({jsonrpc: '2.0', id: c.id, result: c.id === 1 ? '0xb626' : {number: '0x1', hash: '0x12', timestamp: '0x1'}})))],
    ['absurd time', calls => JSON.stringify(calls.map(c => ({jsonrpc: '2.0', id: c.id, result: c.id === 1 ? '0xb626' : {number: '0x1', hash: blockHash(1n), timestamp: '0xffffffffffff'}})))]]
  for (const [name, body] of bodies) {
    const rpc = chain({override: calls => new Response(typeof body === 'function' ? body(calls) : body)})
    assert.deepEqual(await reader(rpc).readBalances(ADDR, ASSETS), {status: 'unavailable', errorCode: 'rpc_invalid_response'}, name)
  }
  const declared = chain({override: () => new Response('[]', {headers: {'content-length': '999999'}})})
  assert.deepEqual(await reader(declared).readBalances(ADDR, ASSETS), {status: 'unavailable', errorCode: 'rpc_invalid_response'})
})

// ---- Configuration: testnet only ----------------------------------------------------------------------------
test('C13. endpoint allowlist: off when unset, the public testnet RPC, loopback fixtures; anything else fails closed', () => {
  assert.equal(rpcEndpoint(undefined), null)
  assert.equal(rpcEndpoint(''), null)
  assert.deepEqual(rpcEndpoint(PUBLIC_TESTNET_RPC), {url: 'https://rpc.testnet.chain.robinhood.com', sourceId: 'public_rpc'})
  assert.deepEqual(rpcEndpoint('http://127.0.0.1:8792/'), {url: 'http://127.0.0.1:8792/', sourceId: 'local_fixture'})
  for (const bad of ['https://rpc.chain.robinhood.com', 'https://rpc.mainnet.chain.robinhood.com', 'https://rpc.testnet.chain.robinhood.com/', 'https://evil.example',
    'http://127.0.0.1.evil.example/', 'http://user:pass@localhost/', 'file:///etc/passwd', 'javascript:alert(1)', 'http://10.0.0.1/', 'not a url'])
    assert.throws(() => rpcEndpoint(bad), /chain_misconfigured/, bad)
})

test('C14. config lint: chain 4663 (decimal, 0x1237 or as a BigInt literal), the mainnet USDG address and any RPC or provider host other than the public testnet appear nowhere in src/ outside src/lab/ and the one table of the local tools, nor in the app config; inside src/lab/ they appear only in src/lab/config.ts', () => {
  const files = []
  const walk = dir => { for (const e of readdirSync(dir, {withFileTypes: true})) e.isDirectory() ? walk(`${dir}/${e.name}`) : files.push(`${dir}/${e.name}`) }
  walk('src')
  const lab = f => f.startsWith('src/lab/'), TABLE = 'src/local-mcp/networks.ts'      // read on a person's own computer, with that person's settings
  const MAINNET = /\b4663n?\b|\b0x1237n?\b/i
  for (const file of [...files.filter(f => !lab(f) && f !== TABLE), 'wrangler.app.jsonc']) {
    const text = readFileSync(file, 'utf8')
    assert.doesNotMatch(text, MAINNET, `${file}: mainnet chain ID`)
    assert.doesNotMatch(text, /https:\/\/rpc\.(?!testnet\.chain\.robinhood\.com)[a-z0-9.-]+/i, `${file}: another RPC host`)
    assert.doesNotMatch(text, /alchemy\.com/i, `${file}: a provider host`)
  }
  for (const file of files.filter(f => lab(f) && f !== 'src/lab/config.ts')) {
    const text = readFileSync(file, 'utf8')
    assert.doesNotMatch(text, MAINNET, `${file}: the chain belongs in src/lab/config.ts`)
    assert.doesNotMatch(text, /alchemy\.com|https:\/\/rpc\./i, `${file}: hosts belong in src/lab/config.ts`)
  }
  for (const file of files.filter(f => f !== TABLE)) assert.doesNotMatch(readFileSync(file, 'utf8'), /0x5fc5360D/i, `${file}: the mainnet USDG address`)
  // What the table holds is written out here, so that nothing can be added to it without a word.
  const table = readFileSync(TABLE, 'utf8'), all = pattern => [...table.matchAll(pattern)].map(m => m[0])
  assert.deepEqual(all(/0x[0-9a-fA-F]{40}/g), ['0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168', '0x7E955252E15c84f5768B83c41a71F9eba181802F'])
  assert.deepEqual(all(/https?:[^'"\s)]+/g), ['https://rpc.mainnet.chain.robinhood.com', 'https://rpc.testnet.chain.robinhood.com'])
  assert.deepEqual(all(/\b\d{4,}\b/g), ['4663', '46630'])
  assert.doesNotMatch(readFileSync('wrangler.app.jsonc', 'utf8'), /CHAIN_RPC_URL/, 'chain reads stay off in the checked-in config')
})

// ---- The P6B script (run labels such as D21 are opaque approval names) ---------------------------------------------------------------------------------
const P6B_ADDR = '0x2222222222222222222222222222222222222222'
async function p6b(argv, env, deps = {}) {
  const realLog = console.log
  const out = []
  console.log = line => out.push(line)
  try { return {result: await (await import('../scripts/p6b-live-check.mjs')).main(argv, env, deps), out} }
  finally { console.log = realLog }
}
const live = rpc => ({fetch: (url, init) => rpc.fetch(url, init), sleep: async () => {}, retrySleep: async () => {}, now: () => NOW_S * 1000,
  authorizedAddress: P6B_ADDR, authorization: 'D25', network: () => () => {}})
const tmpOut = () => mkdtempSync(join(tmpdir(), 'p6b-'))
const AUTH = {TENORLOCK_P6B_AUTHORIZATION: 'D25'}
const writeRecord = (dir, name, record) => writeFileSync(join(dir, name), typeof record === 'string' ? record : JSON.stringify(record))

test('C15. the P6B script is a dry run by default: it lists every call and sends nothing', async () => {
  const {planRequests, BALANCE_SAMPLES, MAX_HTTP_REQUESTS} = await import('../scripts/p6b-live-check.mjs')
  let calls = 0
  const {result, out} = await p6b(['--address', ADDR], {}, {fetch: async () => { calls++; throw new Error('no network') }, outDir: tmpOut()})
  assert.deepEqual(result, {executed: false, requests: 2 + 2 * BALANCE_SAMPLES, calls: 5 + 7 * BALANCE_SAMPLES})
  assert.equal(calls, 0)
  assert.ok(out.some(l => l.includes('DRY RUN')) && out.some(l => l.includes(`Hard cap: ${MAX_HTTP_REQUESTS}`)))
  assert.equal(MAX_HTTP_REQUESTS, 36)
  const methods = new Set(planRequests(ADDR).flatMap(r => r.calls.map(c => c[0])))
  assert.deepEqual([...methods].sort(), ['eth_call', 'eth_chainId', 'eth_getBalance', 'eth_getBlockByNumber', 'eth_getCode'])
  await assert.rejects(p6b(['--address', '0x5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAeD'], {}), /bad_checksum|checksum/i)
})

test('C16. live mode is closed by default; with an open authorization it refuses the wrong decision, another address and a rerun', async () => {
  const rpc = chain()
  const deps = {...live(rpc), outDir: tmpOut()}
  await assert.rejects(p6b(['--execute', '--address', '0xe86477122e38e4f9d6F15faabFB0F2e9fB7962de'], AUTH, {...deps, authorization: undefined, authorizedAddress: undefined}),
    /P6B is closed/)
  const {AUTHORIZATION, OUT_DIR} = await import('../scripts/p6b-live-check.mjs')
  assert.deepEqual([AUTHORIZATION, OUT_DIR], [null, 'docs/evidence/p6b-records'])
  await assert.rejects(p6b(['--execute', '--address', P6B_ADDR], {}, deps), /Refused: set TENORLOCK_P6B_AUTHORIZATION=D25/)
  for (const d of ['D20', 'D21', 'D22', 'D23', 'D24', 'd25', 'D26']) await assert.rejects(p6b(['--execute', '--address', P6B_ADDR], {TENORLOCK_P6B_AUTHORIZATION: d}, deps), /Refused/, d)
  await assert.rejects(p6b(['--execute', '--address', ADDR], AUTH, deps), /not the fixture address/)
  await assert.rejects(p6b(['--execute', '--address', P6B_ADDR], AUTH, {...deps, authorizedAddress: undefined}), /not the fixture address/,
    'by default only the address pinned in the script is accepted')
  await assert.rejects(p6b(['--execute', '--address', P6B_ADDR], AUTH, {...deps, authorizedAddress: '0x' + '0'.repeat(40)}), /not the fixture address/,
    'a zero placeholder never authorizes a run')
  const {AUTHORIZED_ADDRESS} = await import('../scripts/p6b-live-check.mjs')
  assert.equal(AUTHORIZED_ADDRESS, '0xe86477122e38e4f9d6F15faabFB0F2e9fB7962de')
  assert.equal(checkAddress(AUTHORIZED_ADDRESS).form, 'checksummed')
  assert.equal(rpc.requests.length, 0)
  const first = (await p6b(['--execute', '--address', P6B_ADDR], AUTH, deps)).result
  assert.deepEqual([first.executed, first.requests, first.refused, first.stopped], [true, 12, 0, null])
  assert.match(first.path, /p6b-2026-12-18-D25\.json$/)
  await assert.rejects(p6b(['--execute', '--address', P6B_ADDR], AUTH, deps), /already holds a D25 run record/)
  assert.equal(rpc.requests.length, 12, 'a second run sends nothing')
})

test('C17. the absolute cap: never more than 36 HTTP requests, whatever retries and reorgs ask for', async () => {
  // Every request fails twice with a 5xx before it answers, and every read meets a reorg once: unbounded, the
  // run would need 6 + 5 x 12 = 66 requests.
  const rpc = chain()
  const realFetch = rpc.fetch
  let n = 0, latest = 0
  const flaky = (url, init) => (++n % 3 ? Promise.resolve(new Response('{}', {status: 503})) : realFetch(url, init))
  rpc.state.perCall = c => {   // the first attempt of every read sees its pinned block on another branch
    if (c.method === 'eth_getBlockByNumber' && c.params[0] === 'latest' && ++latest % 2 === 0) rpc.state.pinnedForkOnce = 'b'
    return undefined
  }
  const deps = {...live(rpc), fetch: flaky, outDir: tmpOut()}
  const {result} = await p6b(['--execute', '--address', P6B_ADDR], AUTH, deps)
  assert.equal(n, 36, 'exactly the cap reached the network')
  assert.equal(result.requests, 36)
  assert.ok(result.refused > 0)
  assert.equal(result.stopped, 'request_cap')
  const record = JSON.parse(readFileSync(result.path, 'utf8'))
  assert.deepEqual([record.http_requests_sent, record.max_http_requests, record.exchanges.length], [36, 36, 36])
})

test('C17b. the budget is shared with earlier runs: after run D21\'s 3 requests, at most 33 more', async () => {
  const rpc = chain()
  const realFetch = rpc.fetch
  let n = 0
  const flaky = (url, init) => (++n % 3 ? Promise.resolve(new Response('{}', {status: 503})) : realFetch(url, init))
  let latest = 0
  rpc.state.perCall = c => {
    if (c.method === 'eth_getBlockByNumber' && c.params[0] === 'latest' && ++latest % 2 === 0) rpc.state.pinnedForkOnce = 'b'
    return undefined
  }
  const outDir = tmpOut()
  writeRecord(outDir, 'p6b-2026-12-18.json', {authorization: 'D21', http_requests_sent: 3, stopped: 'verification_unavailable_rpc_unavailable'})
  const {result, out} = await p6b(['--execute', '--address', P6B_ADDR], AUTH, {...live(rpc), fetch: flaky, outDir})
  assert.deepEqual([n, result.requests, result.stopped], [33, 33, 'request_cap'])
  assert.ok(out.some(l => l.includes('Request budget for this run: 33')))
  assert.equal(JSON.parse(readFileSync(result.path, 'utf8')).budget_this_run, 33)
  // The dry run reports what is left; a damaged record counts as the whole budget and frees nothing.
  const dry = await p6b(['--address', P6B_ADDR], {}, {outDir})
  assert.ok(dry.out.some(l => l.endsWith('0 left.')), dry.out.at(-1))
  const damaged = tmpOut()
  writeRecord(damaged, 'p6b-2026-12-18.json', '{not json')
  let calls = 0
  await assert.rejects(p6b(['--execute', '--address', P6B_ADDR], AUTH, {...live(rpc), fetch: async () => { calls++ }, outDir: damaged}), /only 0 of the 36/)
  assert.equal(calls, 0)
})

test('C18. stop conditions: a 429 stops at once with no retry; a wrong chain stops before any balance call', async () => {
  let rpc = chain({http: [429]})
  let r = (await p6b(['--execute', '--address', P6B_ADDR], AUTH, {...live(rpc), outDir: tmpOut()})).result
  assert.deepEqual([r.requests, r.stopped], [1, 'verification_unavailable_rpc_rate_limited'])
  rpc = chain()
  rpc.state.balances.set(P6B_ADDR, {eth: 1n, usdg: 2n})
  let reads = 0
  rpc.state.perCall = c => { if (c.method === 'eth_getBalance' && ++reads === 2) rpc.state.http.push(429); return undefined }
  r = (await p6b(['--execute', '--address', P6B_ADDR], AUTH, {...live(rpc), outDir: tmpOut()})).result
  assert.deepEqual([r.requests, r.stopped], [2 + 2 + 2 + 1, 'read_unavailable_rpc_rate_limited'], 'the third read\'s first request is the 429')
  rpc = chain({chainId: '0x1217'})
  r = (await p6b(['--execute', '--address', P6B_ADDR], AUTH, {...live(rpc), outDir: tmpOut()})).result
  assert.deepEqual([r.requests, r.stopped], [1, 'verification_chain_mismatch'])
  assert.ok(!rpc.methods().includes('eth_getBalance'))
  rpc = chain({decimals: 18n})
  r = (await p6b(['--execute', '--address', P6B_ADDR], AUTH, {...live(rpc), outDir: tmpOut()})).result
  assert.deepEqual([r.requests, r.stopped], [2, 'verification_mismatch'])
})

test('C19. the kept record holds minimal public data: block headers trimmed, bytecode replaced by size and hash', async () => {
  const rpc = chain()
  rpc.state.balances.set(P6B_ADDR, {eth: 5n, usdg: 7n})
  const blockAt = rpc.state
  rpc.state.perCall = c => c.method === 'eth_getBlockByNumber' && c.params[0] === 'latest'
    ? {result: {number: quantity(blockAt.head), hash: blockHash(blockAt.head), parentHash: blockHash(blockAt.head - 1n), timestamp: quantity(NOW_S),
      transactions: ['0x' + 'ab'.repeat(32)], logsBloom: '0x' + '00'.repeat(256), miner: '0x' + '33'.repeat(20), extraData: '0x1234'}} : undefined
  const spacing = []
  const deps = {...live(rpc), sleep: async ms => { spacing.push(ms) }, outDir: tmpOut()}
  const {result} = await p6b(['--execute', '--address', P6B_ADDR], AUTH, deps)
  assert.equal(result.stopped, null)
  assert.deepEqual(spacing, [15_000, 15_000, 15_000, 15_000], '15 s between samples only; the two requests of a read are back to back')
  const text = readFileSync(result.path, 'utf8')
  for (const gone of ['transactions', 'logsBloom', 'miner', 'extraData', '0x6080604052', 'content-type', 'user-agent']) assert.ok(!text.includes(gone), gone)
  const record = JSON.parse(text)
  const code = record.exchanges[1].response.find(x => x.code_bytes !== undefined)
  assert.deepEqual([code.code_bytes, code.code_keccak256.length, 'result' in code], [5, 66, false])
  assert.deepEqual(Object.keys(record.exchanges[0].response[1].result).sort(), ['hash', 'number', 'parentHash', 'timestamp'])
  assert.equal(record.results.reads.length, 5)
  assert.deepEqual(record.results.reads.map(r => r.block_time_minus_local_s), [0, 0, 0, 0, 0])
  assert.deepEqual(record.results.reads[0].read.assets.map(a => a.amount), ['5', '7'])
})

test('C20. the diagnostic (run D24): dry run sends nothing; live mode needs its label and budget, sends exactly two requests, no retry', async () => {
  const {main} = await import('../scripts/p6b-diagnose.mjs')
  const quiet = async f => { const l = console.log; console.log = () => {}; try { return await f() } finally { console.log = l } }
  let calls = 0
  const dry = await quiet(() => main([], {}, {fetch: async () => { calls++ }, outDir: tmpOut()}))
  assert.deepEqual([dry.executed, dry.requests, calls], [false, 2, 0])
  await assert.rejects(main(['--execute'], {TENORLOCK_P6B_AUTHORIZATION: 'D24'}, {outDir: tmpOut()}), /P6B is closed/)
  await assert.rejects(main(['--execute'], {TENORLOCK_P6B_AUTHORIZATION: 'D23'}, {outDir: tmpOut(), authorization: 'D24'}), /Refused/)
  const full = tmpOut()
  writeRecord(full, 'p6b-x.json', {authorization: 'D21', http_requests_sent: 35})
  await assert.rejects(main(['--execute'], {TENORLOCK_P6B_AUTHORIZATION: 'D24'}, {fetch: async () => { calls++ }, outDir: full, authorization: 'D24'}), /only 1 of the 36/)
  assert.equal(calls, 0)
  // R1 hangs (no answer before the limit), R2 answers: both are recorded, R1 is not retried.
  const rpc = chain()
  const sent = []
  const fetch = (url, init) => {
    sent.push(JSON.parse(init.body).length)
    if (sent.length === 1) return new Promise((_, reject) => init.signal.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError'))))
    return rpc.fetch(url, init)
  }
  const outDir = tmpOut()
  writeRecord(outDir, 'p6b-2026-12-18.json', {authorization: 'D21', http_requests_sent: 3})
  const r = await quiet(() => main(['--execute'], {TENORLOCK_P6B_AUTHORIZATION: 'D24'}, {fetch, outDir, limitMs: 30, now: Date.now, authorization: 'D24'}))
  assert.deepEqual(sent, [2, 1])
  assert.equal(r.results[0].failed_phase, 'before headers')
  assert.deepEqual([r.results[1].status, r.results[1].response[0].result], [200, '0xb626'])
  const {priorRuns} = await import('../scripts/p6b-live-check.mjs')
  assert.equal(priorRuns(outDir).reduce((n, x) => n + x.sent, 0), 5, 'the diagnostic counts against the shared budget')
  await assert.rejects(main(['--execute'], {TENORLOCK_P6B_AUTHORIZATION: 'D24'}, {fetch, outDir, authorization: 'D24'}), /already exists/)
})

test('C21. live mode connects over IPv4 only, restores the settings, and records why a request failed', async () => {
  const net = await import('node:net'), dns = await import('node:dns')
  const {connectViaIpv4, failureOf} = await import('../scripts/p6b-live-check.mjs')
  const before = [net.getDefaultAutoSelectFamily(), dns.getDefaultResultOrder()]
  const restore = connectViaIpv4()
  assert.deepEqual([net.getDefaultAutoSelectFamily(), dns.getDefaultResultOrder()], [false, 'ipv4first'])
  restore()
  assert.deepEqual([net.getDefaultAutoSelectFamily(), dns.getDefaultResultOrder()], before)
  // main() switches the network setting on in live mode only, and switches it back when the run ends.
  let on = 0, off = 0
  const rpc = chain()
  await p6b(['--address', P6B_ADDR], {}, {...live(rpc), network: () => { on++; return () => { off++ } }, outDir: tmpOut()})
  assert.deepEqual([on, off], [0, 0], 'a dry run changes nothing')
  await p6b(['--execute', '--address', P6B_ADDR], AUTH, {...live(rpc), network: () => { on++; return () => { off++ } }, outDir: tmpOut()})
  assert.deepEqual([on, off], [1, 1])
  // The failure names Node's error code, so a connect timeout is no longer just "network".
  const connectTimeout = Object.assign(new TypeError('fetch failed'), {cause: {code: 'UND_ERR_CONNECT_TIMEOUT'}})
  assert.equal(failureOf(connectTimeout), 'network: UND_ERR_CONNECT_TIMEOUT')
  assert.equal(failureOf(new DOMException('aborted', 'AbortError')), 'timeout')
  assert.equal(failureOf(new TypeError('fetch failed')), 'network')
  const failing = chain()
  const outDir = tmpOut()
  const r = (await p6b(['--execute', '--address', P6B_ADDR], AUTH, {...live(failing), fetch: async () => { throw connectTimeout }, outDir})).result
  assert.deepEqual([r.requests, r.stopped], [3, 'verification_unavailable_rpc_unavailable'])
  assert.ok(JSON.parse(readFileSync(r.path, 'utf8')).exchanges.every(e => e.failed === 'network: UND_ERR_CONNECT_TIMEOUT'))
})

test('C22. run D25\'s budget: after runs D21 and D22 and diagnostics D23 and D24, at most 27 requests', async () => {
  const outDir = tmpOut()
  writeRecord(outDir, 'p6b-2026-12-18.json', {authorization: 'D21', http_requests_sent: 3})
  writeRecord(outDir, 'p6b-2026-12-18-D22.json', {authorization: 'D22', http_requests_sent: 3})
  writeRecord(outDir, 'p6b-2026-12-18-D23-diagnostic.json', {authorization: 'D23', http_requests_sent: 1})
  writeRecord(outDir, 'p6b-2026-12-18-D24-diagnostic.json', {authorization: 'D24', http_requests_sent: 2})
  const rpc = chain()
  let n = 0
  const realFetch = rpc.fetch
  // A run whose every request fails would stop at the first step; force the worst case with reorgs instead.
  let latest = 0
  rpc.state.perCall = c => { if (c.method === 'eth_getBlockByNumber' && c.params[0] === 'latest' && ++latest % 2 === 0) rpc.state.pinnedForkOnce = 'b'; return undefined }
  const flaky = (url, init) => (++n % 3 ? Promise.resolve(new Response('{}', {status: 503})) : realFetch(url, init))
  const {result, out} = await p6b(['--execute', '--address', P6B_ADDR], AUTH, {...live(rpc), fetch: flaky, outDir})
  assert.ok(out.some(l => l.includes('Request budget for this run: 27 (36 in all, 9 sent by earlier runs)')))
  assert.deepEqual([n, result.requests, result.stopped], [27, 27, 'request_cap'])
})

test('C23. clock skew comes from the successful attempt: a timeout before it adds nothing', async () => {
  // A fake clock that the slow attempt moves forward by 3 s, as a real timeout would. Before the fix the figure was
  // taken before the read and came out 3 s too high.
  let clock = NOW_S * 1000
  let heads = 0
  const rpc = chain()
  rpc.state.balances.set(P6B_ADDR, {eth: 1n, usdg: 2n})
  const fetch = (url, init) => {
    const calls = JSON.parse(init.body)
    if (calls.length === 4 && ++heads === 2) {   // read 1's first attempt (head 1 was the verification's A1, 2 calls)
      clock += 3000
      return new Promise((_, reject) => init.signal.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError'))))
    }
    rpc.state.headTime = Math.floor(clock / 1000)
    return rpc.fetch(url, init)
  }
  const deps = {...live(rpc), fetch, now: () => clock, timeoutMs: 20, outDir: tmpOut()}
  heads = 1
  const {result} = await p6b(['--execute', '--address', P6B_ADDR], AUTH, deps)
  assert.deepEqual([result.stopped, result.requests], [null, 13], 'one retry after the timeout')
  const record = JSON.parse(readFileSync(result.path, 'utf8'))
  assert.equal(record.exchanges[2].failed, 'timeout')
  assert.deepEqual(record.results.reads.map(r => r.block_time_minus_local_s), [0, 0, 0, 0, 0])
  assert.equal(record.results.reads[0].head_request_sent, record.exchanges[3].local_sent_at, 'the successful attempt, not the timed-out one')
})

// ---- The minimized run D25 fixture --------------------------------------------------------------------------------
test('C24. the run D25 fixture replays offline to exactly the recorded verification and five readings', async () => {
  const {loadFixture, replayReader} = await import('../scripts/p6b-replay.mjs')
  const fixture = loadFixture()
  assert.equal(fixture.exchanges.length, 12)
  const text = JSON.stringify(fixture)
  for (const gone of ['local_', '"ms"', 'failed', 'budget', 'transactions', 'logsBloom', 'miner']) assert.ok(!text.includes(gone), gone)
  const {reader, used} = replayReader(fixture)
  const verification = await reader.verifyAssets()
  assert.deepEqual(verification, fixture.expected.verification)
  assert.deepEqual([verification.block.number, verification.assets[1].decimals, verification.assets[1].symbol], ['166415417', 6, 'USDG'])
  for (const expected of fixture.expected.reads) assert.deepEqual(await reader.readBalances(fixture.fixture_address, ASSETS), expected)
  assert.equal(used(), 12, 'every recorded exchange was used, in order')
  const last = fixture.expected.reads.at(-1)
  assert.deepEqual([last.finality, last.safe, last.finalized, last.assets.map(a => a.amount)],
    ['soft', '166411640', '166409765', ['46586686170000001', '8589471000000']])
  await assert.rejects(reader.readBalances(fixture.fixture_address, ASSETS).then(r => { if (r.status !== 'ok') throw new Error(r.errorCode); return r }),
    /rpc_unavailable|rpc_invalid_response/, 'nothing beyond the record is answered')
})

test('C25. the replay refuses any request that differs from the record', async () => {
  const {loadFixture, replayFetch} = await import('../scripts/p6b-replay.mjs')
  const replay = replayFetch(loadFixture())
  await assert.rejects(replay.fetch(PUBLIC_TESTNET_RPC, {body: '[]'}), /differs from the record/)
  await assert.rejects(replay.fetch('https://elsewhere.example/', {body: '[]'}), /unexpected URL/)
})
