// Shared design tokens in design/tokens/: every required token present and defined once, WCAG contrast for every
// pair the surfaces use, and danger kept apart from a financial shortfall. Reads only design/tokens/, so it runs from
// a clean clone with no website build. The website still carries its own copy of these values until it migrates;
// the last test compares the two when that copy exists in the shared names, and is skipped otherwise.
import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'

const read = p => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8')
const strip = css => css.replace(/\/\*[\s\S]*?\*\//g, '')
const defs = css => [...strip(css).matchAll(/--([a-z][a-z0-9-]*)\s*:\s*([^;]+);/gi)].map(m => [m[1], m[2].trim()])
const core = defs(read('design/tokens/core.css'))
const app = defs(read('design/tokens/app.css'))
const all = [...core, ...app]
const tokens = Object.fromEntries(all)

const lum = hex => {
  const c = [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16) / 255).map(v => v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)
  return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]
}
const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05) }
const hex = name => {
  const v = tokens[name]
  assert.ok(v, `missing token --${name}`)
  assert.match(v, /^#[0-9a-f]{6}$/i, `--${name} is not a six-digit hex colour`)
  return v.toLowerCase()
}

const REQUIRED_CORE = ['tl-ink', 'tl-panel', 'tl-panel-ink', 'tl-panel-line', 'tl-paper', 'tl-surface', 'tl-lime', 'tl-lime-soft',
  'tl-lime-ink', 'tl-lime-line', 'tl-muted', 'tl-rule', 'tl-rule-strong', 'tl-link', 'tl-focus', 'tl-focus-on-dark', 'tl-hot',
  'tl-coral', 'tl-lilac', 'tl-peach', 'tl-unknown-bg', 'tl-unknown-line', 'tl-info-bg', 'tl-sans', 'tl-mono',
  't-xs', 't-sm', 't-base', 't-lg', 't-xl', 't-hero', 's-1', 's-2', 's-3', 's-4', 's-5', 's-6', 's-7', 's-8',
  'radius', 'radius-sm', 'measure']
const REQUIRED_APP = ['tl-control-line', 'tl-fits-bg', 'tl-fits-ink', 'tl-short-bg', 'tl-short-ink', 'tl-unknown-ink',
  'tl-danger', 'tl-danger-bg']

test('every required token is present in its file', () => {
  const inCore = new Set(core.map(([n]) => n)), inApp = new Set(app.map(([n]) => n))
  for (const n of REQUIRED_CORE) assert.ok(inCore.has(n), `design/tokens/core.css lacks --${n}`)
  for (const n of REQUIRED_APP) assert.ok(inApp.has(n), `design/tokens/app.css lacks --${n}`)
})

test('no token is defined twice, within a file or across the two files', () => {
  const seen = new Map()
  for (const [n, v] of all) {
    assert.ok(!seen.has(n), `--${n} is defined twice (${seen.get(n)} and ${v})`)
    seen.set(n, v)
  }
})

test('type: system fonts only, no serif, and the 13 px floor', () => {
  assert.doesNotMatch(tokens['tl-sans'], /serif(?!\s*$)|Georgia|Times/i)
  assert.match(tokens['tl-sans'], /sans-serif\s*$/)
  assert.match(tokens['tl-mono'], /monospace\s*$/)
  assert.doesNotMatch(read('design/tokens/core.css') + read('design/tokens/app.css'), /@import|url\(|Georgia/)
  assert.equal(tokens['t-xs'], '13px')
})

test('contrast: text pairs meet WCAG AA (4.5:1)', () => {
  const pairs = [
    ['tl-ink', 'tl-paper'], ['tl-ink', 'tl-surface'], ['tl-muted', 'tl-paper'], ['tl-muted', 'tl-surface'],
    ['tl-link', 'tl-paper'], ['tl-link', 'tl-surface'], ['tl-hot', 'tl-paper'], ['tl-hot', 'tl-surface'],
    ['tl-lime-ink', 'tl-lime'], ['tl-lime-ink', 'tl-lime-soft'], ['tl-panel-ink', 'tl-panel'], ['tl-paper', 'tl-ink'],
    ['tl-lime-soft', 'tl-panel'], ['tl-lime', 'tl-ink'],
    ['tl-fits-ink', 'tl-fits-bg'], ['tl-short-ink', 'tl-short-bg'], ['tl-unknown-ink', 'tl-unknown-bg'],
    ['tl-unknown-ink', 'tl-surface'], ['tl-ink', 'tl-unknown-bg'], ['tl-ink', 'tl-info-bg'], ['tl-muted', 'tl-info-bg'],
    ['tl-danger', 'tl-paper'], ['tl-danger', 'tl-surface'], ['tl-danger', 'tl-danger-bg'],
  ]
  for (const [fg, bg] of pairs) {
    const r = ratio(hex(fg), hex(bg))
    assert.ok(r >= 4.5, `--${fg} on --${bg} is ${r.toFixed(2)}:1`)
  }
})

test('contrast: focus rings and control borders meet 3:1 (WCAG 1.4.11)', () => {
  const pairs = [
    ['tl-focus', 'tl-paper'], ['tl-focus', 'tl-surface'], ['tl-focus', 'tl-lime-soft'], ['tl-focus', 'tl-lime'],
    ['tl-focus', 'tl-danger-bg'], ['tl-focus-on-dark', 'tl-ink'], ['tl-focus-on-dark', 'tl-panel'],
    ['tl-control-line', 'tl-paper'], ['tl-control-line', 'tl-surface'], ['tl-unknown-line', 'tl-surface'],
  ]
  for (const [fg, bg] of pairs) {
    const r = ratio(hex(fg), hex(bg))
    assert.ok(r >= 3, `--${fg} against --${bg} is ${r.toFixed(2)}:1`)
  }
  // Why a separate ring exists for dark surfaces: blue on ink fails.
  assert.ok(ratio(hex('tl-focus'), hex('tl-ink')) < 3)
})

test('danger is never a financial state: errors, shortfall, fits and unknown stay distinct', () => {
  const fills = ['tl-danger-bg', 'tl-short-bg', 'tl-fits-bg', 'tl-unknown-bg'].map(hex)
  assert.equal(new Set(fills).size, fills.length, `answer and error fills must differ: ${fills.join(', ')}`)
  const inks = ['tl-danger', 'tl-fits-ink', 'tl-short-ink', 'tl-unknown-ink'].map(hex)
  assert.equal(new Set(inks).size, inks.length, `answer and error text colours must differ: ${inks.join(', ')}`)
  // The coral and hot accents are loud-surface emphasis, never a danger or shortfall colour.
  for (const accent of ['tl-hot', 'tl-coral']) for (const state of ['tl-danger', 'tl-short-ink']) assert.notEqual(hex(accent), hex(state))
})

// Temporary: the website keeps its own copy until it migrates to design/tokens/. When that copy is present and uses the
// shared --tl-* names, every value it shares with the canonical files must match. In a clean clone the committed
// website copy predates the shared names, so there is nothing to compare and the test is skipped, never failed.
const sitePaths = ['site/styles/tokens.css', 'site/styles/tokens-app.css']
const siteCopy = sitePaths.filter(p => existsSync(new URL(`../${p}`, import.meta.url))).flatMap(p => defs(read(p)))
const siteShared = siteCopy.filter(([n]) => n.startsWith('tl-'))
test('parity with the website copy, until the website migrates', {skip: siteShared.length ? false : 'no website copy in the shared names'}, () => {
  const site = Object.fromEntries(siteCopy)
  const canonical = Object.fromEntries(all)
  for (const [n, v] of Object.entries(canonical)) {
    assert.ok(n in site, `the website copy lacks --${n}`)
    assert.equal(site[n].toLowerCase(), v.toLowerCase(), `--${n} differs: design/tokens has ${v}, the website copy has ${site[n]}`)
  }
  for (const n of Object.keys(site)) assert.ok(n in canonical, `the website copy defines --${n}, which design/tokens does not`)
})
