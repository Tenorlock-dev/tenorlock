// Shared by lab/dev.mjs and lab/preview.mjs.
import { createServer as createHttp } from 'node:http'

// A fake chain node on 127.0.0.1 inside the namespace: testnet chain ID, a finalized block, and the token's
// decimals() and balanceOf(). Every address holds exactly the threshold, except those in options.below (comma list),
// which hold one base unit less. Synthetic only; it listens on 127.0.0.1 inside the isolated namespace.
export function fakeNode(options) {
  const {token: TOKEN, threshold: THRESHOLD, port: RPC_PORT} = options
  const below = new Set(options.below.toLowerCase().split(',').filter(Boolean))
  const word = n => '0x' + n.toString(16).padStart(64, '0')
  const hash = '0x' + 'ab'.repeat(32)
  const answer = c => {
    if (c.method === 'eth_chainId') return '0xb626'
    if (c.method === 'eth_getBlockByNumber') return options.finality === 'null' ? null : {number: '0xf3e58', hash, timestamp: '0x6767a000'}
    if (c.method === 'eth_call') {
      const [tx, at] = c.params
      if (!at || at.blockHash !== hash || tx.to !== TOKEN) return '0x'
      if (tx.data === '0x313ce567') return word(18n)
      if (tx.data.startsWith('0x70a08231')) return word(below.has('0x' + tx.data.slice(-40)) ? THRESHOLD - 1n : THRESHOLD)
    }
    return undefined
  }
  createHttp((req, res) => {
    let body = ''
    req.on('data', d => { body += d })
    req.on('end', () => {
      let calls
      try { calls = JSON.parse(body) } catch { res.writeHead(400).end(); return }
      const reply = (Array.isArray(calls) ? calls : [calls]).map(c => {
        const result = answer(c)
        return result === undefined ? {jsonrpc: '2.0', id: c.id, error: {code: -32601, message: 'unsupported'}} : {jsonrpc: '2.0', id: c.id, result}
      })
      res.writeHead(200, {'content-type': 'application/json'}).end(JSON.stringify(Array.isArray(calls) ? reply : reply[0]))
    })
  }).listen(RPC_PORT, '127.0.0.1')
}
