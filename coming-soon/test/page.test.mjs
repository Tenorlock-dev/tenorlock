// Dependency-free checks for the coming soon page:
// - content rules from docs/WEBSITE-PLAN.md "Brand and claims" and the approved narration (DECISIONS.md D4)
// - the owner's no-contact-capture instruction and the owner's no-em-dash copy rule
// - exact arithmetic in the illustrative wallet example, and the demo script's behaviour
// - CSP, response headers and Worker config
// Run: node --test test/*.test.mjs (from coming-soon/)
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, existsSync } from 'node:fs'

const root = new URL('../', import.meta.url)
const read = path => readFileSync(new URL(path, root), 'utf8')
const pages = ['public/index.html', 'public/404.html']
// The lock-shaped T from tenorlock.com (owner-approved asset reuse, 2026-12-18).
const TENORLOCK_MARK = 'M34.5 37.5V30a13.5 13.5 0 0 1 27 0v7.5'
const DISCLAIMER = 'TENORLOCK is independent and not affiliated with or endorsed by Robinhood.'
const TOKEN_LINE = 'TENORLOCK has no token and no token sale. Any token using the TENORLOCK name is not ours.'
const text = html => html.replace(/<(style|script)[\s\S]*?<\/\1>/g, '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ')
const cents = s => {
  const m = /^(−)?\$([0-9,]+)\.([0-9]{2})$/.exec(s.trim())
  assert.ok(m, `not a money amount: ${s}`)
  const v = BigInt(m[2].replaceAll(',', '')) * 100n + BigInt(m[3])
  return m[1] ? -v : v
}

for (const page of pages) {
  const html = read(page)
  const words = text(html)

  test(`${page}: basic document structure`, () => {
    assert.match(html, /^<!doctype html>/i)
    assert.match(html, /<html lang="en">/)
    assert.match(html, /<meta name="viewport" content="width=device-width,initial-scale=1">/)
    assert.match(html, /<title>[^<]*TENORLOCK[^<]*<\/title>/)
    assert.match(html, /<link rel="stylesheet" href="\/assets\/site.css">/)
    assert.equal((html.match(/<h1[ >]/g) ?? []).length, 1, 'exactly one h1')
    assert.match(html, /<main>/)
  })

  test(`${page}: footer carries the disclaimer and the token line verbatim`, () => {
    const footer = html.match(/<footer>([\s\S]*?)<\/footer>/)[1]
    assert.ok(footer.includes(DISCLAIMER))
    assert.ok(footer.includes(TOKEN_LINE))
  })

  test(`${page}: no inline code, forms, contact capture or third-party requests`, () => {
    for (const banned of [/<style/i, /<script(?![^>]*\bsrc="\/assets\/demo\.js")/i, /<form/i, /<textarea/i, /<select/i, /<iframe/i, /mailto:/i, /\bon[a-z]+=/i, /turnstile/i, /<(input|button)[^>]*\bname="/i, /type="email"/i]) {
      assert.doesNotMatch(html, banned)
    }
    for (const [, url] of html.matchAll(/(?:href|src)="([^"]*)"/g)) {
      assert.match(url, /^(\/(?!\/)|#[a-z][\w-]*$)/, `non-local URL: ${url}`)
    }
    assert.doesNotMatch(html, /https?:\/\//, 'no absolute URLs')
  })

  test(`${page}: no em dashes or emoji in copy`, () => {
    assert.doesNotMatch(html, /—|&mdash;|&#8212;|&#x2014;/i)
    assert.doesNotMatch(words.replaceAll('©', ''), /\p{Extended_Pictographic}/u)
  })

  test(`${page}: local links and anchors resolve`, () => {
    for (const [, url] of html.matchAll(/(?:href|src)="([^"]*)"/g)) {
      if (url.startsWith('#')) { assert.match(html, new RegExp(`id="${url.slice(1)}"`), `missing anchor ${url}`); continue }
      const file = url === '/' ? 'public/index.html' : `public${url}`
      assert.ok(existsSync(new URL(file, root)), `missing target for ${url}`)
    }
  })

  test(`${page}: Robinhood brand rules`, () => {
    const withoutDisclaimer = words.replaceAll(DISCLAIMER, '')
    assert.doesNotMatch(withoutDisclaimer, /Robinhood(?! Chain\b)/, '"Robinhood" only as "Robinhood Chain" outside the disclaimer')
    assert.doesNotMatch(words, /(?<!Robin)hood chain/i, 'never "Hood Chain"')
    assert.doesNotMatch(words, /\$?\bHOOD\b/, 'never "$HOOD" or "HOOD"')
    assert.doesNotMatch(words, /tokeni[sz]ed (stocks?|equit)/i)
    assert.doesNotMatch(words, /\bpartner|\bofficial|powered by|in collaboration|backed by|endorsed by(?! Robinhood\.)/i)
    assert.doesNotMatch(html, /<img|<picture|<object|<embed/i, 'no image files or embedded logos')
    for (const [svg] of html.matchAll(/<svg[\s\S]*?<\/svg>/g)) {
      assert.ok(svg.includes(TENORLOCK_MARK), 'every inline SVG is the TENORLOCK mark')
      assert.doesNotMatch(svg, /robinhood|feather|<text|<image/i)
    }
  })

  test(`${page}: no claims beyond the prototype`, () => {
    const body = words.replace('© 2026 TENORLOCK', '').replace(TOKEN_LINE, '')
    assert.doesNotMatch(body, /solven|guarantee|verified|audited|trusted by|customers|\busers\b|launch(es|ing)? (on|in)|live on|mainnet|countdown|\b20\d\d\b|\bQ[1-4]\b/i)
    assert.doesNotMatch(body, /\btokens?\b|\bairdrop|\bpresale|\binvest|waitlist|sign up|connect (your )?wallet/i)
  })
}

test('index.html: approved narration (D4) and network line', () => {
  const words = text(read('public/index.html'))
  assert.ok(words.includes('A wallet balance only tells half the story.'))
  assert.ok(words.includes('The commitment layer for the agent economy'))
  assert.match(words, /agents, and their operators,/, 'operators are named alongside agents')
  assert.match(words, /is building/)
  assert.doesNotMatch(words, /autonomous economy|\b(helps|protects|ensures)\b|agents (sign|enter|are party)|this agreement/i)
  assert.ok(words.includes('Built for Robinhood Chain.'))
  assert.doesNotMatch(words, /Building for Robinhood Chain/)
})

test('index.html: the example is labelled synthetic and works without JavaScript', () => {
  const html = read('public/index.html')
  const words = text(html)
  assert.ok(words.includes('Your agent has $1,000. Can it spend $200?'))
  assert.ok(words.includes('Illustrative example with synthetic figures.'))
  assert.ok(words.includes('Illustrative exchange with synthetic figures.'))
  assert.match(html, /<div class="controls" data-controls hidden>/, 'interactive controls stay hidden until the script runs')
  assert.match(html, /<p class="verdict" data-verdict><b>Short by \$50\.00\.<\/b>/, 'static fallback shows the $200 result')
  assert.equal((html.match(/<input/g) ?? []).length, 1, 'one amount field, nothing else to fill in')
  assert.match(html, /aria-live="polite"/)
  for (const s of ['MCP tools <b>· Planned</b>', 'REST API <b>· Prototype</b>', 'Commitment lab <b>· Prototype</b>']) assert.ok(html.includes(s), s)
})

test('index.html: the illustrative ledger adds up exactly, everywhere it appears', () => {
  const html = read('public/index.html')
  const rows = [...html.matchAll(/<tr(?: class="(\w+)")?><th scope="row">(?:<span[^>]*><\/span>)?([^<]+)<\/th><td>([^<]+)<\/td><\/tr>/g)]
    .map(([, cls, label, amount]) => ({ cls, label, v: cents(amount) }))
  const balance = rows.find(r => r.cls === 'balance').v
  const available = rows.find(r => r.cls === 'available').v
  const deductions = rows.filter(r => !r.cls).map(r => r.v)
  assert.equal(deductions.length, 4)
  assert.ok(deductions.every(v => v < 0n))
  assert.equal(balance + deductions.reduce((a, b) => a + b, 0n), available)
  assert.equal(balance, 100000n)
  assert.equal(available, 15000n)
  // data attributes the script reads
  assert.match(html, /data-balance="\$1,000\.00" data-available="\$150\.00" data-deductions="250\.00 300\.00 150\.00 150\.00"/)
  // the bar's proportions in CSS: owed 250, promised 300 + 150, reserve 150, available 150
  const css = read('public/assets/site.css')
  const flex = name => BigInt(css.match(new RegExp(`\\.bar \\.${name} \\{ flex: (\\d+);`))[1]) * 100n
  assert.equal(flex('owes'), -deductions[0])
  assert.equal(flex('promised'), -(deductions[1] + deductions[2]))
  assert.equal(flex('reserve'), -deductions[3])
  assert.equal(flex('available'), available)
  // the agent exchange quotes the same figures
  const words = text(html)
  assert.ok(words.includes('already take $850.00, so $150.00 is free'))
  assert.ok(words.includes('Hiring for $200.00 would leave you $50.00 short.'))
})

test('assets/demo.js: no network, storage or dynamic code', () => {
  const js = read('public/assets/demo.js')
  assert.doesNotMatch(js, /fetch\s*\(|XMLHttpRequest|WebSocket|EventSource|sendBeacon|localStorage|sessionStorage|indexedDB|document\.cookie|\beval\s*\(|new Function|import\s*\(|innerHTML|https?:\/\//)
  assert.ok(Buffer.byteLength(js) < 6_000)
})

// Runs demo.js against a minimal fake DOM, the way the browser would.
function runDemo () {
  const listeners = {}
  const el = (attrs = {}) => ({
    attrs, textContent: '', hidden: true, value: '',
    getAttribute (k) { return this.attrs[k] ?? null },
    setAttribute (k, v) { this.attrs[k] = String(v) },
    addEventListener (type, fn) { (listeners[type] ??= []).push({ el: this, fn }) },
    append (...nodes) { this.textContent += nodes.map(n => typeof n === 'string' ? n : n.textContent).join('') },
  })
  const input = el(); input.value = '200'
  const result = el(); const proposed = el(); const verdict = el(); const controls = el()
  const buttons = ['50', '100', '150', '200', '500'].map(a => el({ 'data-amount': a }))
  const check = el({ 'data-balance': '$1,000.00', 'data-available': '$150.00', 'data-deductions': '250.00 300.00 150.00 150.00' })
  check.querySelector = s => ({ '#amount': input, '[data-result]': result, '[data-proposed]': proposed, '[data-verdict]': verdict, '[data-controls]': controls })[s]
  check.querySelectorAll = s => (s === '[data-amount]' ? buttons : [])
  const document = { getElementById: id => (id === 'check' ? check : null), createElement: () => ({ textContent: '' }) }
  new Function('document', read('public/assets/demo.js'))(document)
  const type = value => { input.value = value; for (const l of listeners.input) l.fn({ currentTarget: l.el }) }
  const click = amount => { const l = listeners.click.find(x => x.el.attrs['data-amount'] === amount); l.fn({ currentTarget: l.el }) }
  const state = () => ({ state: result.attrs['data-state'], proposed: proposed.textContent, verdict: verdict.textContent })
  return { type, click, state, controls, buttons }
}

test('assets/demo.js: reveals the controls and starts on the $200 case', () => {
  const d = runDemo()
  assert.equal(d.controls.hidden, false)
  assert.deepEqual(d.state(), { state: 'short', proposed: 'Proposed expense: $200.00', verdict: 'Short by $50.00. The balance says yes. The commitments say no.' })
  assert.equal(d.buttons[3].attrs['aria-pressed'], 'true')
  assert.equal(d.buttons[0].attrs['aria-pressed'], 'false')
})

test('assets/demo.js: exact results for the review table and edge cases', () => {
  const d = runDemo()
  const cases = [
    ['50', 'fits', 'Fits. $100.00 left to commit after this.'],
    ['100', 'fits', 'Fits. $50.00 left to commit after this.'],
    ['150', 'exact', 'Fits exactly. Nothing left to commit after this.'],
    ['150.00', 'exact', 'Fits exactly. Nothing left to commit after this.'],
    ['150.01', 'short', 'Short by $0.01. The balance says yes. The commitments say no.'],
    ['200', 'short', 'Short by $50.00. The balance says yes. The commitments say no.'],
    ['500', 'short', 'Short by $350.00. The balance says yes. The commitments say no.'],
    ['$1,000', 'short', 'Short by $850.00. The balance says yes. The commitments say no.'],
    ['75.5', 'fits', 'Fits. $74.50 left to commit after this.'],
    ['999999999.99', 'short', 'Short by $999,999,849.99. The balance says yes. The commitments say no.'],
  ]
  for (const [value, state, verdict] of cases) {
    d.type(value)
    assert.equal(d.state().state, state, value)
    assert.equal(d.state().verdict, verdict, value)
  }
  for (const bad of ['', ' ', '150.001', '-5', '1e3', 'abc', '1,00', '12345678901', '0x10']) {
    d.type(bad)
    assert.equal(d.state().state, 'invalid', JSON.stringify(bad))
  }
  d.type('0')
  assert.equal(d.state().verdict, 'Enter an amount above zero. ')
  d.click('150')
  assert.equal(d.state().state, 'exact')
  assert.equal(d.buttons[2].attrs['aria-pressed'], 'true')
})

test('assets/site.css: same-origin only, respects reduced motion', () => {
  const css = read('public/assets/site.css')
  assert.doesNotMatch(css, /@import|url\(|https?:\/\//)
  assert.match(css, /prefers-reduced-motion: reduce/)
  assert.ok(Buffer.byteLength(css) < 16_000)
})

test('pages stay small', () => {
  assert.ok(Buffer.byteLength(read('public/index.html')) < 14_000)
  assert.ok(Buffer.byteLength(read('public/404.html')) < 4_000)
})

test('_headers: strict CSP with same-origin CSS and script only', () => {
  const headers = read('public/_headers')
  const csp = headers.match(/Content-Security-Policy: (.+)/)[1]
  assert.equal(csp, "default-src 'none'; style-src 'self'; script-src 'self'; img-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'")
  assert.match(headers, /Cache-Control: [^\n]*\bno-transform\b/, 'no-transform blocks edge beacon injection')
  for (const name of ['X-Content-Type-Options: nosniff', 'Referrer-Policy: no-referrer', 'Permissions-Policy:', 'X-Frame-Options: DENY', 'Strict-Transport-Security:', 'X-Robots-Tag: noindex']) {
    assert.ok(headers.includes(name), name)
  }
})

test('wrangler.jsonc: static assets only, no bindings, no public preview URLs', () => {
  const config = JSON.parse(read('wrangler.jsonc'))
  assert.equal(config.name, 'tenorlock-soon')
  assert.deepEqual(config.routes, [{ pattern: 'tenorlock.com', custom_domain: true }])
  assert.equal(config.main, undefined, 'no Worker script')
  assert.equal(config.workers_dev, false)
  assert.equal(config.preview_urls, false)
  assert.equal(config.assets.directory, './public')
  assert.equal(config.assets.not_found_handling, '404-page')
  const allowed = new Set(['name', 'compatibility_date', 'workers_dev', 'preview_urls', 'assets', 'routes'])
  for (const key of Object.keys(config)) assert.ok(allowed.has(key), `unexpected config key ${key}`)
})
