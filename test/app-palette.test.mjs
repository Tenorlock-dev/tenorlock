// The dashboard takes every colour and type value from the shared design tokens (design/tokens/), never from
// Tailwind's default palette. The theme switches the defaults off, so a leftover class would silently lose its style:
// these tests find it instead.
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { APP_BUILD, without } from './packages.mjs'

const read = p => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8')
const vueFiles = dir => readdirSync(new URL(`../app/src/${dir}`, import.meta.url)).filter(f => f.endsWith('.vue')).map(f => `app/src/${dir}${f}`)
const SOURCES = ['app/index.html', 'app/src/style.css', ...vueFiles(''), ...vueFiles('components/'), ...vueFiles('views/')]
const PALETTE = 'slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose'
const DEFAULT_CLASS = new RegExp(`(?<![\\w-])(?:[a-z-]+:)*(?:bg|text|border(?:-[trblxy])?|ring|outline|divide|from|via|to|fill|stroke|accent|caret|decoration|placeholder|shadow)-(?:(?:${PALETTE})-\\d{2,3}|white|black)(?:/\\d+)?(?![\\w-])`, 'g')
const TOKEN_FILES = ['design/tokens/core.css', 'design/tokens/app.css']
// Every colour value the tokens define, normalised (lower case, #abc as #aabbcc).
const norm = h => { h = h.toLowerCase(); return h.length === 4 ? '#' + [...h.slice(1)].map(c => c + c).join('') : h }
const tokenColours = new Set(TOKEN_FILES.flatMap(f => [...read(f).matchAll(/#[0-9a-fA-F]{3,6}\b/g)].map(m => norm(m[0]))))

test('AP1. no Tailwind default palette class in the dashboard sources', () => {
  for (const file of SOURCES) assert.deepEqual(read(file).match(DEFAULT_CLASS) ?? [], [], file)
  // Nor a colour or opacity fade written by hand: disabled and busy controls keep readable text.
  for (const file of SOURCES.filter(f => f.endsWith('.vue') || f.endsWith('.html'))) {
    // The inline brand mark is a fixed asset with its own colours (test/app-mark.test.mjs); the theme colour is a token.
    const text = read(file).replace(/<span class="mark [^"]*" aria-hidden="true"><svg [^]*?<\/svg>/, '').replace(/<meta name="theme-color" content="#[0-9a-f]{6}">/, '')
    assert.doesNotMatch(text, /#[0-9a-fA-F]{3,8}\b|rgba?\(|\bopacity-\d/, file)
  }
})

test('AP2. the stylesheet loads exactly the two token files and switches the default palette off', () => {
  const css = read('app/src/style.css')
  assert.deepEqual([...css.matchAll(/@import "([^"]+)";/g)].map(m => m[1]), ['tailwindcss', '../../design/tokens/core.css', '../../design/tokens/app.css'])
  assert.match(css, /@theme inline \{\s*--color-\*: initial;/)
  for (const m of css.matchAll(/--color-[a-z-]+: var\(--(tl-[a-z-]+)\)/g)) assert.ok(read(TOKEN_FILES[0]).includes(`--${m[1]}:`) || read(TOKEN_FILES[1]).includes(`--${m[1]}:`), m[1])
  assert.doesNotMatch(css.replace(/\/\*[^]*?\*\//g, ''), /#[0-9a-fA-F]{3,8}\b|opacity/, 'no colour or fade outside the tokens')
})

// The built stylesheet: Tailwind is run on the real sources, so this needs the installed packages. With nothing
// installed those tests skip (test/packages.mjs).
const viteSkip = without(APP_BUILD)

// The app's stylesheet as Vite and Tailwind build it, once for the tests that read it.
let built = null
async function builtCss() {
  if (built) return built
  const { build } = await import('vite')
  const out = mkdtempSync(join(tmpdir(), 'tenorlock-app-css-'))
  try {
    await build({configFile: new URL('../app/vite.config.ts', import.meta.url).pathname, logLevel: 'silent', build: {outDir: out, emptyOutDir: true}})
    const assets = readdirSync(join(out, 'assets'))
    return (built = assets.filter(f => f.endsWith('.css')).map(f => readFileSync(join(out, 'assets', f), 'utf8')).join('\n'))
  } finally { rmSync(out, {recursive: true, force: true}) }
}

test('AP3. the built CSS has no default palette variable and no colour outside the token values', {skip: viteSkip}, async () => {
  {
    const css = await builtCss()
    assert.ok(css.length > 1000)
    assert.doesNotMatch(css, new RegExp(`--color-(?:${PALETTE}|white|black)\\b`), 'a default palette variable')
    assert.doesNotMatch(css, /oklch\(/, 'a default palette value')
    // Tailwind's own transparent default (#0000) is the only value that is not a token colour.
    const outside = [...new Set([...css.matchAll(/#[0-9a-fA-F]{3,8}\b/g)].map(m => norm(m[0])))].filter(h => h !== '#0000' && !tokenColours.has(h))
    assert.deepEqual(outside, [])
    // Every token reaches the page, and the theme names point at them.
    for (const name of TOKEN_FILES.flatMap(f => [...read(f).matchAll(/^\s*(--tl-[a-z-]+):/gm)].map(m => m[1]))) assert.ok(css.includes(name + ':'), name)
    // The theme is inline, so each utility reads its token directly.
    for (const [cls, prop, token] of [['text-ink', 'color', 'tl-ink'], ['text-muted', 'color', 'tl-muted'], ['bg-paper', 'background-color', 'tl-paper'],
      ['bg-surface', 'background-color', 'tl-surface'], ['text-danger', 'color', 'tl-danger'], ['bg-danger-bg', 'background-color', 'tl-danger-bg'],
      ['bg-unknown-bg', 'background-color', 'tl-unknown-bg'], ['text-unknown-ink', 'color', 'tl-unknown-ink'], ['text-link', 'color', 'tl-link']])
      assert.ok(css.includes(`.${cls}{${prop}:var(--${token})}`), cls)
  }
})

// Contrast of the pairs the dashboard uses that the shared token test does not list yet. The token test stays as it
// is; these pairs move there at the next coordinated token change.
const tokenValue = name => norm(TOKEN_FILES.map(read).join('\n').match(new RegExp(`--${name}:\\s*(#[0-9a-fA-F]{3,6})`))[1])
const luminance = hex => {
  const [r, g, b] = [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16) / 255).map(c => c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}
const ratio = (a, b) => { const [x, y] = [luminance(tokenValue(a)), luminance(tokenValue(b))].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05) }

test('AP4. the dashboard\'s own colour pairs: text at 4.5:1, the bar track edge at 3:1', () => {
  for (const [fg, bg] of [['tl-surface', 'tl-danger'], ['tl-unknown-ink', 'tl-paper'], ['tl-muted', 'tl-unknown-bg']])
    assert.ok(ratio(fg, bg) >= 4.5, `--${fg} on --${bg} is ${ratio(fg, bg).toFixed(2)}:1`)
  // The filled destructive button: white text on the danger fill.
  assert.match(read('app/src/style.css'), /\.btn-danger-confirm \{ @apply border-danger bg-danger text-surface; \}/)
  // The breakdown bar's track shows where the balance ends with a control-line edge, which holds 3:1 on the white
  // card and on paper (the free segment's own fill is too pale to mark it).
  for (const bg of ['tl-surface', 'tl-paper']) assert.ok(ratio('tl-control-line', bg) >= 3, `edge on --${bg}`)
  assert.ok(ratio('tl-fits-bg', 'tl-surface') < 3, 'why the edge is needed')
  assert.match(read('app/src/views/ExplainView.vue'), /<div v-if="bar"[^>]*>\s*<div class="flex h-4 overflow-hidden rounded-\[7px\] border border-control">/)
})

test('AP5. a disabled or busy button keeps its readable look on hover; touch targets and checkboxes are sized', {skip: viteSkip}, async () => {
  const css = await builtCss()
  const hovers = [...css.matchAll(/([^{}]*\.btn[\w-]*:hover[^{]*)\{/g)].map(m => m[1].trim())
  assert.ok(hovers.length >= 4, 'hover rules for the buttons')
  for (const sel of hovers) for (const part of sel.split(/,(?![^(]*\))/))
    assert.match(part, /:not\(:disabled,\s*\[aria-disabled=["']?true["']?\]\)/, `hover rule without the disabled guard: ${part}`)
  assert.match(css, /\.btn:disabled,\s*\.btn-busy\{cursor:not-allowed;border-color:var\(--tl-control-line\);background-color:var\(--tl-surface\);color:var\(--tl-muted\)\}/)
  // Coarse pointers: buttons, fields and the section links are 44 px; checkboxes and radio buttons 20 px in ink.
  const coarse = css.slice(css.indexOf('@media (pointer:coarse)'))
  assert.match(coarse, /^@media \(pointer:coarse\)\{\.btn,\.field,\.nav-link,\.choice\{min-height:calc\(var\(--spacing\) \* 11\)\}\}/)
  // The touch rule sits in the components layer, which every utility overrides (AP5 (sources) checks that none does).
  assert.ok(css.indexOf('@media (pointer:coarse)') < css.indexOf('@layer utilities'), 'touch rule in the components layer')
  // The compact freshness table changes only phone widths: every compact rule is inside the small-screen query, and its
  // text stays at the 13 px pill size.
  const compact = [...css.matchAll(/@media not all and \(width>=40rem\)\{((?:[^{}]*\{[^}]*\})+?)\}/g)].map(m => m[1]).join('')
  for (const sel of ['.table-compact{font-size:var(--t-xs)', '.table-compact th,.table-compact td{padding-right:calc(var(--spacing) * 2)}',
    '.table-compact th:last-child,.table-compact td:last-child{padding-right:0}', '.table-compact .pill{padding-inline:var(--spacing)}',
    '.card.card-compact{padding-inline:calc(var(--spacing) * 2)}']) assert.ok(compact.includes(sel), sel)
  assert.equal(css.split('.table-compact').length - 1, compact.split('.table-compact').length - 1, 'no compact rule outside the phone query')
  // A pill that holds a sentence wraps in the built CSS: the wrap rule follows the pill's no-wrap rule.
  const pill = css.indexOf('.pill{'), wrap = css.indexOf('.pill-wrap{')
  assert.ok(pill >= 0 && wrap > pill, 'pill-wrap after pill')
  assert.match(css.slice(wrap), /^\.pill-wrap\{[^}]*\bmax-width:100%;[^}]*\bwhite-space:normal\}/)
  assert.match(css, /input\[type=checkbox\],\s*input\[type=radio\]\{width:20px;height:20px;accent-color:var\(--tl-ink\)/)
})

test('AP5 (sources). no control overrides the touch size, the section links carry it, and the compact text size is 13 px', () => {
  // The touch rule sits in the components layer, which every utility overrides: no control may also carry a min-height
  // utility, or the touch size would never apply. (A height utility cannot defeat it: min-height wins over height.)
  for (const file of SOURCES.filter(f => f.endsWith('.vue')))
    for (const m of read(file).matchAll(/\bclass="([^"]*)"/g)) {
      const list = m[1].split(/\s+/)
      if (list.some(c => ['btn', 'field', 'nav-link', 'choice'].includes(c))) assert.ok(!list.some(c => /^min-h-/.test(c)), `${file}: ${m[1]}`)
    }
  assert.match(read('app/src/App.vue'), /<a :href="'#' \+ v\.id"[^>]*class="nav-link /)
  assert.match(read('design/tokens/core.css'), /--t-xs: 13px;/)
})
