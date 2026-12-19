// G2a synthetic import (P8 G2a, not part of the G1 commit): writes one tenorlock.obligations/v1 document with 500
// synthetic rows for one watched wallet, for the operator's import preview and apply in the browser (package 4.6
// and 7.1). Every row is synthetic: no real counterparty, invoice or amount. It reads nothing and sends nothing.
//
//   node scripts/g2a-import.mjs --address 0x… --out <absolute path outside the repository>
//
// The rows: unfunded debts of 1 to 500 USDG due on spread dates, a few escrow-funded ones, all open; source IDs
// g2a-0001 … g2a-0500 in namespace g2a-synthetic, so a second apply of the same file changes nothing.
import { openSync, writeFileSync, closeSync } from 'node:fs'
import { resolve, isAbsolute } from 'node:path'

const ROOT = resolve(new URL('..', import.meta.url).pathname)
export const ROWS = 500
export const NAMESPACE = 'g2a-synthetic'

export function importDocument(address, {rows = ROWS, generatedAt = '2026-12-19T00:00:00Z', start = Date.UTC(2027, 0, 1)} = {}) {
  if (!/^0x[0-9a-fA-F]{40}$/.test(address ?? '')) throw new Error('--address must be a 0x address of 40 hex characters')
  const day = 864e5
  const obligations = Array.from({length: rows}, (_, i) => {
    const n = i + 1
    const escrow = n % 50 === 0
    return {source_id: `g2a-${String(n).padStart(4, '0')}`, wallet: address, asset: 'USDG', category: 'debt',
      funding: escrow ? 'escrow_funded' : 'unfunded', ...(escrow ? {escrow_funded_amount: String(n)} : {}), status: 'open',
      outstanding: escrow ? '0' : String(n), due_at: new Date(start + (i % 120) * day).toISOString().slice(0, 10),
      label: `Synthetic invoice ${n}`}
  })
  return {schema: 'tenorlock.obligations/v1', source: {namespace: NAMESPACE, generated_at: generatedAt}, chain_id: 46630, obligations}
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const args = process.argv.slice(2)
  const opt = k => args.includes('--' + k) ? args[args.indexOf('--' + k) + 1] : undefined
  try {
    const out = opt('out')
    if (!out || !isAbsolute(out)) throw new Error('--out must be an absolute path')
    const a = resolve(out)
    if (a === ROOT || a.startsWith(ROOT + '/')) throw new Error('--out may not be inside the repository')
    const text = JSON.stringify(importDocument(opt('address')), null, 1) + '\n'
    const fd = openSync(out, 'wx', 0o600)
    try { writeFileSync(fd, text) } finally { closeSync(fd) }
    console.log(`import: ${ROWS} synthetic rows written (${Buffer.byteLength(text)} bytes)`)
  } catch (e) {
    console.error(`import: refused: ${e.message}`)
    process.exit(1)
  }
}
