// Replays the minimized P6B fixture (test/fixtures/p6b-d25.json, from run D25) as a fetch, with no network. Every request
// must match the next recorded request exactly, in order; anything else is refused. The recorded USDG bytecode
// was replaced by its size and hash, so the replay answers eth_getCode with a stand-in of the same size: the
// reader only checks that code is present.
import { readFileSync } from 'node:fs'
import { PUBLIC_TESTNET_RPC, RpcChainReader } from '../src/chain/reader.ts'

export const FIXTURE_PATH = new URL('../test/fixtures/p6b-d25.json', import.meta.url)
export const REPLAY_SOURCE = 'p6b_d25_record'   // the source_id recorded for checks that come from the fixture

export const loadFixture = (path = FIXTURE_PATH) => JSON.parse(readFileSync(path, 'utf8'))

export function replayFetch(fixture, {count = fixture.exchanges.length} = {}) {
  const queue = fixture.exchanges.slice(0, count)
  let next = 0
  const fetch = async (url, init) => {
    if (url !== PUBLIC_TESTNET_RPC) throw new Error(`replay: unexpected URL ${url}`)
    const exchange = queue[next]
    if (!exchange) throw new Error('replay: no recorded exchange left')
    if (init.body !== JSON.stringify(exchange.request)) throw new Error(`replay: request ${next + 1} differs from the record`)
    next++
    const reply = exchange.response.map(item => item.code_bytes === undefined ? item
      : {jsonrpc: item.jsonrpc, id: item.id, result: '0x' + 'fe'.repeat(item.code_bytes)})
    return new Response(JSON.stringify(reply), {headers: {'content-type': 'application/json'}})
  }
  return {fetch, used: () => next}
}

// A reader over the replay. Verification needs only the first two exchanges (A1, A2).
export function replayReader(fixture, options) {
  const replay = replayFetch(fixture, options)
  const reader = new RpcChainReader({url: PUBLIC_TESTNET_RPC, fetch: replay.fetch, retries: 0}, REPLAY_SOURCE)
  return {reader, used: replay.used}
}
