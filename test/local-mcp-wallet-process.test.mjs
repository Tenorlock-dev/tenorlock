// The wallet reading in real programs: over a real connection to a made-up endpoint on this computer, several at the same moment.
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { join } from 'node:path'
import { A, KEY, endpoint, program } from './fixtures/local-mcp/programs.mjs'
import { TEMP } from './fixtures/local-mcp/world.mjs'
import { MCP_ROUTE, without } from './packages.mjs'

const skip = without(['vite', ...MCP_ROUTE])

test('LQ1. four programs ask at the same moment: one of them reads, the others say when to try again, and no output shows the endpoint', {skip}, async () => {
  const {file} = await (await import('../packages/mcp/build.mjs')).buildPackage(mkdtempSync(join(TEMP, 'built-')))
  const e = await endpoint(), dir = mkdtempSync(join(TEMP, 'wallet-')), env = {TENORLOCK_NETWORK: 'robinhood', TENORLOCK_RPC_URL: e.url, TENORLOCK_WALLET: A}
  const all = await Promise.all([0, 1, 2, 3].map(() => program([file], dir, env)))
  try {
    assert.ok((await all[0].tools()).includes('read_balance')); assert.equal(e.seen.length, 0, 'starting and listing sends nothing')
    await all[0].call('set_reserve', {unit: 'USDG', amount: '100'}); await all[0].call('get_overview'); assert.equal(e.seen.length, 0, 'no other tool sends anything')
    const r = await Promise.all(all.map(p => p.call('read_balance', {unit: 'USDG'}))), good = r.filter(x => !x.isError)
    assert.equal(e.seen.filter(m => m.includes('eth_getBalance')).length, 1, 'one reading in all')
    assert.ok(good.length >= 1); assert.ok(good.every(x => x.structuredContent.now.available === '900'))
    for (const x of r.filter(x => x.isError)) assert.equal(x.structuredContent.error, 'read_too_soon')
    assert.ok(e.seen.flat().every(m => ['eth_chainId', 'eth_getBlockByNumber', 'eth_getBalance', 'eth_call'].includes(m)))
    assert.equal((await all[3].call('check_with_records', {unit: 'USDG', amount: '900'})).structuredContent.fits, true)
    for (const p of all) assert.doesNotMatch(p.text(), new RegExp(`${KEY}|127\\.0\\.0\\.1|${A}`))
  } finally { await Promise.all(all.map(p => p.close())); await e.close() }
  // The endpoint is gone: a name for the fault and no figure.
  const late = mkdtempSync(join(TEMP, 'wallet-')), p = await program([file], late, env), r = await p.call('read_balance', {unit: 'ETH'}); await p.close()
  assert.deepEqual([r.structuredContent.error, r.structuredContent.now], ['rpc_unavailable', undefined]); assert.doesNotMatch(p.text(), new RegExp(`${KEY}|127\\.0\\.0\\.1|ECONNREFUSED`))
})
