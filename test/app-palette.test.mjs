// The dashboard takes every colour and type value from the shared design tokens (design/tokens/), never from
// Tailwind's default palette. The theme switches the defaults off, so a leftover class would silently lose its style:
// these tests find it instead.
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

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

// The built stylesheet: Tailwind is run on the real sources, so this needs the installed packages.
let viteSkip = false
try { await import('vite'); await import('@tailwindcss/vite') } catch { viteSkip = 'Vite not installed (run npm ci)' }

test('AP3. the built CSS has no default palette variable and no colour outside the token values', {skip: viteSkip}, async () => {
  const { build } = await import('vite')
  const out = mkdtempSync(join(tmpdir(), 'tenorlock-app-css-'))
  try {
    await build({configFile: new URL('../app/vite.config.ts', import.meta.url).pathname, logLevel: 'silent', build: {outDir: out, emptyOutDir: true}})
    const assets = readdirSync(join(out, 'assets'))
    const css = assets.filter(f => f.endsWith('.css')).map(f => readFileSync(join(out, 'assets', f), 'utf8')).join('\n')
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
  } finally { rmSync(out, {recursive: true, force: true}) }
})
