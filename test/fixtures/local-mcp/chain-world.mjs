// Records with a wallet on a made-up chain. Nothing leaves this computer: a function takes the place of the network.
import { openWallet } from '../../../src/local-mcp/network.ts'
import { WALLET_NETWORKS } from '../../../src/local-mcp/networks.ts'
import { fakeRpc, word } from '../../chain-fixtures.mjs'
import { withLogs } from './logs.mjs'
import { MIN, START, world } from './world.mjs'

export const A = '0x' + '1'.repeat(40), B = '0x' + '2'.repeat(40), KEY = 'k3y-that-nobody-may-see'
const MAIN = WALLET_NETWORKS[0].coins.USDG.contract.toLowerCase()
export function setup({network = 'robinhood', address = A, node, ...options} = {}) {
  const time = options.time ?? {ms: START, up: 1_000_000, boot: 'one'}
  const rpc = node ?? fakeRpc({state: {chainId: network === 'robinhood' ? '0x1237' : '0xb626'}})
  if (!node && network === 'robinhood') rpc.state.perCall = c => c.method === 'eth_call' && c.params[0].to === MAIN ? {result: word(c.params[0].data === '0x313ce567' ? rpc.state.decimals : rpc.state.balances.get('0x' + c.params[0].data.slice(-40))?.usdg ?? 0n)} : undefined
  const token = WALLET_NETWORKS.find(n => n.setting === network).coins.USDG.contract.toLowerCase(); if (!node) withLogs(rpc, {contract: token})
  // The head moves on with the clock of the test, one block a second.
  const fetch = async (...x) => { rpc.state.headTime = Math.floor(time.ms / 1000) - 2; rpc.state.head = 1_000_000n + BigInt(Math.floor((time.ms - START) / 1000)); return rpc.fetch(...x) }
  const wallet = openWallet({TENORLOCK_NETWORK: network, TENORLOCK_RPC_URL: `https://node.example/${KEY}`, TENORLOCK_WALLET: address}, {fetch, sleep: async () => {}, random: () => 0.5, ...(options.deadline_ms ? {deadline_ms: options.deadline_ms} : {})})
  const w = world({...options, time, wallet}), set = (usd, eth = 1) => rpc.state.balances.set(address, {eth: BigInt(Math.round(eth * 1e9)) * 10n ** 9n, usdg: BigInt(Math.round(usd * 1e6))})
  set(1000)
  const read = more => w.ok('read_balance', {unit: 'USDG', ...more}), number = async (unit = 'USDG') => (await w.ok('get_overview', {unit})).positions?.[0]?.balance_number ?? undefined
  const pay = async (amount, more = {}) => w.ok('record_payment', {unit: 'USDG', amount, separate: true, in_balance: 'no', balance_number: await number(), ...more})
  // A transfer out of the wallet, `ago` seconds before now.
  const head = () => 1_000_000 + Math.floor((time.ms - START) / 1000), move = (usd, {ago = 0, to = B, ...more} = {}) => rpc.transfer(head() - ago, address, to, BigInt(Math.round(usd * 1e6)), more)
  return {...w, rpc, set, move, head, compare: (from = '2026-12-23', more = {}) => w.ok('compare_payments', {unit: 'USDG', from, ...more}), read, number, pay, wait: (ms = 2 * MIN) => w.later(ms), sent: () => rpc.requests.length,
    typed: (amount, more = {}) => number().then(n => w.ok('set_balance', {unit: 'USDG', amount, balance_number: n, ...more}))}
}
