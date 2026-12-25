// Real programs and a made-up endpoint on this computer, for the tests of the wallet reading.
import { spawn } from 'node:child_process'
import { createServer } from 'node:http'
import { createInterface } from 'node:readline'
import { WALLET_NETWORKS } from '../../../src/local-mcp/networks.ts'
import { fakeRpc, word } from '../../chain-fixtures.mjs'

const MAIN = WALLET_NETWORKS[0].coins.USDG.contract.toLowerCase()
export const A = '0x' + '1'.repeat(40), KEY = 'k3y-that-nobody-may-see'
export async function endpoint() {
  const rpc = fakeRpc({state: {chainId: '0x1237'}}), seen = []
  rpc.state.perCall = c => c.method === 'eth_call' && c.params[0].to === MAIN ? {result: word(c.params[0].data === '0x313ce567' ? 6n : rpc.state.balances.get(A).usdg)} : undefined
  rpc.state.balances.set(A, {eth: 10n ** 18n, usdg: 1_000_000_000n})
  const server = createServer(async (q, a) => {
    let body = ''; for await (const part of q) body += part
    seen.push(JSON.parse(body).map(c => c.method)); rpc.state.headTime = Math.floor(Date.now() / 1000) - 1
    const r = await rpc.fetch('http://x/', {method: 'POST', body, headers: {}}); a.writeHead(r.status, {'content-type': 'application/json'}); a.end(await r.text())
  })
  await new Promise(done => server.listen(0, '127.0.0.1', done))
  return {rpc, seen, url: `http://127.0.0.1:${server.address().port}/${KEY}`, close: () => new Promise(done => { server.closeAllConnections(); server.close(done) })}
}
export async function program(args, dir, env = {}) {
  const child = spawn(process.execPath, ['--no-warnings', ...args], {env: {PATH: process.env.PATH, HOME: dir, TENORLOCK_DATA_DIR: dir, ...env}, stdio: ['pipe', 'pipe', 'pipe']}), waiting = new Map(); let n = 0, all = ''
  child.stderr.on('data', d => { all += d })
  // A program that ends must not leave its caller waiting.
  child.on('close', () => { for (const end of waiting.values()) end({result: null}) }); child.stdin.on('error', () => {})
  createInterface({input: child.stdout}).on('line', l => { all += l; const m = JSON.parse(l); waiting.get(m.id)?.(m) })
  const send = (method, params) => new Promise(done => { waiting.set(++n, done); child.stdin.write(JSON.stringify({jsonrpc: '2.0', id: n, method, params}) + '\n') })
  await send('initialize', {protocolVersion: '2025-06-18', capabilities: {}, clientInfo: {name: 'test', version: '1'}}); child.stdin.write('{"jsonrpc":"2.0","method":"notifications/initialized"}\n')
  return {call: async (name, a = {}) => (await send('tools/call', {name, arguments: a})).result, tools: async () => (await send('tools/list', {})).result.tools.map(t => t.name), text: () => all,
    close: () => new Promise(done => { child.on('exit', done); child.stdin.end() })}
}
