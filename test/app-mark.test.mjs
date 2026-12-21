// The dashboard's brand mark: the approved lock-T file, used unchanged as the favicon and inline in the header. It is a
// fixed brand asset with its own four colours, exempt from the interface palette, so nothing may restyle it.
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const read = p => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8')
const APPROVED = 'coming-soon/public/favicon.svg'   // the committed copy of the approved mark
const COLOURS = new Set(['#05353b', '#9cc1c3', '#d6f05a', '#ffffff', 'none'])
const norm = v => /^#[0-9a-f]{3}$/i.test(v) ? '#' + [...v.slice(1)].map(c => c + c).join('').toLowerCase() : v.toLowerCase()
const inlineMark = () => {
  const app = read('app/src/App.vue')
  const start = app.indexOf('<span class="mark ')
  const open = app.indexOf('aria-hidden="true">', start) + 'aria-hidden="true">'.length   // the class itself holds a '>'
  return {span: app.slice(start, open), svg: app.slice(open, app.indexOf('</svg>', open) + 6)}
}

test('AM1. the favicon and the header mark are byte-identical copies of the approved file', () => {
  const approved = read(APPROVED)
  assert.equal(read('app/public/favicon.svg'), approved)
  assert.equal(inlineMark().svg, approved)
})

test('AM2. each copy uses exactly the four approved colours plus none, and nothing CSS could restyle', () => {
  for (const svg of [read('app/public/favicon.svg'), inlineMark().svg]) {
    const values = new Set([...svg.matchAll(/\b(?:fill|stroke)="([^"]+)"/g)].map(m => norm(m[1])))
    assert.ok(values.size > 0)
    for (const v of values) assert.ok(COLOURS.has(v), `unexpected colour ${v}`)
    assert.doesNotMatch(svg, /currentColor|var\(|\sclass=|\sstyle=|<style/i)
  }
})

test('AM3. no stylesheet reaches into the mark, and it is never faded, filtered or blended', () => {
  const css = read('app/src/style.css')
  assert.doesNotMatch(css, /svg\s+(?:path|rect|circle)|\.mark\b|mix-blend|filter:/)
  const { span } = inlineMark()
  assert.match(span, /aria-hidden="true"/, 'decorative: the wordmark beside it is the name')
  assert.doesNotMatch(span, /opacity|filter|blend|grayscale|invert|(?:fill|stroke|text)-/)
  // Only the mark's own box is sized; no selector reaches its paths, rect or circle.
  assert.deepEqual([...span.matchAll(/\[&>([^\]]+)\]/g)].map(m => m[1]), ['svg'])
  assert.match(read('app/src/App.vue'), /aria-hidden="true"><svg [^]*?<\/svg><\/span>TENORLOCK<\/p>/, 'the wordmark follows the mark')
})

test('AM4. the page links the favicon and sets the theme colour to the panel token', () => {
  const html = read('app/index.html')
  assert.match(html, /<link rel="icon" type="image\/svg\+xml" href="\/favicon\.svg">/)
  const panel = read('design/tokens/core.css').match(/--tl-panel:\s*(#[0-9a-f]{6})/i)[1]
  assert.equal(html.match(/<meta name="theme-color" content="(#[0-9a-f]{6})">/i)?.[1], panel)
})
