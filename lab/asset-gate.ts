// The lab's guard against real asset metadata in its public files (the page, the gated modules and everything copied
// from public/). The markers come from the engine's registry itself, so a new asset is covered without an edit here.
import { readdirSync, readFileSync, renameSync, rmSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { ASSETS, type Asset } from '../src/assets.ts'

const literal = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

// Builds the check for a registry, all in any letter case: each asset id and each contract without its 0x; the CAIP
// namespaces, also spelled out (EIP-155, SLIP-44); the chain id as a number in any JavaScript form (decimal or hex,
// with numeric separators, as a BigInt), never inside a longer number or name; each symbol of four or more characters
// anywhere, even inside an identifier; and a shorter symbol as a whole word only.
export function markersFor(assets: readonly Asset[]): (text: string) => string | null {
  const markers = [...new Set(assets.flatMap(a => [a.assetId.toLowerCase(), ...(a.contract ? [a.contract.slice(2).toLowerCase()] : [])]))]
  const standards = [/eip[-_ ]?155/i, /slip[-_ ]?44/i]
  const separated = (digits: string) => [...digits].map(literal).join('_?')
  const chains = [...new Set(assets.map(a => a.chainId))].map(id => new RegExp(
    `(?<![0-9a-z_$])(?:${separated(String(id))}|0x${separated(id.toString(16))})n?(?![0-9a-z_$])`, 'i'))
  const symbols = assets.map(a => a.symbol.length >= 4 ? new RegExp(literal(a.symbol), 'i')
    : new RegExp(`(?<![0-9A-Za-z_])${literal(a.symbol)}(?![0-9A-Za-z_])`, 'i'))
  return text => {
    const lower = text.toLowerCase()
    for (const m of markers) if (lower.includes(m)) return 'asset metadata'
    for (const r of standards) if (r.test(text)) return 'asset metadata'
    for (const r of chains) if (r.test(text)) return 'a chain id'
    for (const r of symbols) if (r.test(text)) return 'an asset symbol'
    return null
  }
}

// Names the kind of the first real asset marker in a text, or null when there is none.
export const realAssetMarker = markersFor(ASSETS)

// Refuses a text before it is written anywhere (the build checks the rendered sample this way).
export function assertNoAssetMarker(name: string, text: string): void {
  const hit = realAssetMarker(text)
  if (hit) throw new Error(`lab build: ${name} carries ${hit}`)
}

// Removes the staging folders (.lab-build-<pid>) in a folder whose build no longer runs: one killed hard leaves its
// folder behind. A folder of a build that is still running is kept.
export function removeStaleStaging(parent: string): void {
  let names: string[] = []
  try { names = readdirSync(parent) } catch { return }
  for (const name of names) {
    const m = /^\.lab-build-([0-9]+)$/.exec(name)
    if (!m) continue
    let running = false
    try { process.kill(Number(m[1]), 0); running = true } catch (error) { running = (error as NodeJS.ErrnoException).code === 'EPERM' }
    if (!running) rmSync(join(parent, name), {recursive: true, force: true})
  }
}

const filesUnder = (dir: string): string[] =>
  readdirSync(dir, {withFileTypes: true}).flatMap(e => e.isDirectory() ? filesUnder(join(dir, e.name)) : [join(dir, e.name)])

// The last step of a lab build. Scans every file of the staged output; on any marker the staged output is deleted and
// the build fails, so the served folder keeps its previous contents. Only a clean output replaces it, and the previous
// one is moved aside first and put back if the new one cannot be moved in, so no failure leaves the folder missing.
export function gateOutput(staging: string, out: string, {rename = renameSync}: {rename?: (from: string, to: string) => void} = {}): void {
  for (const file of filesUnder(staging)) {
    const hit = realAssetMarker(readFileSync(file, 'latin1'))
    if (hit) {
      rmSync(staging, {recursive: true, force: true})
      throw new Error(`lab build: ${relative(staging, file)} carries ${hit}`)
    }
  }
  const aside = join(dirname(staging), 'replaced')
  let moved = false
  try { rename(out, aside); moved = true } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error }
  try {
    rename(staging, out)
  } catch (error) {
    if (moved) rename(aside, out)
    throw error
  }
  if (moved) rmSync(aside, {recursive: true, force: true})
}
