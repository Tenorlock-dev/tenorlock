// Dependency-free checks for the coming soon page:
// - the brand and claims rules for the public site, and the approved homepage narration
// - the owner's no-contact-capture instruction and the owner's no-em-dash copy rule
// - exact arithmetic in the illustrative wallet example, and the demo script's behaviour
// - CSP, response headers and Worker config
// Run: node --test test/*.test.mjs (from coming-soon/)
import { test } from 'node:test'
import assert from 'node:assert/strict'
// An em dash (or the two- and three-em dashes) as a character, an HTML reference with or without ';' (151 is the
// legacy Windows-1252 code browsers map to it), a CSS escape or a JavaScript escape.
const EM_DASH = /[\u2014\u2e3a\u2e3b]|&mdash;?|&#0*(?:8212|151|11834|11835)(?![0-9])|&#x0*(?:2014|97|2e3a|2e3b)(?![0-9a-f])|\\0*(?:2014|2e3a|2e3b)(?![0-9a-f])|\\u(?:2014|2e3a|2e3b)|\\u\{0*(?:2014|2e3a|2e3b)\}/i
import { readFileSync, existsSync, readdirSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = new URL('../', import.meta.url)
const read = path => readFileSync(new URL(path, root), 'utf8')
// Comments, tags and entities read the way a browser reads them: "<!-->" and "--!>" end comments, quoted attribute
// values may hold ">", unquoted ones may hold an apostrophe, and entities decode with or without ';'.
const stripComments = html => html.replace(/<!--(?:-?>|[\s\S]*?(?:--!?>|$))|<[!?](?!--)[^>]*>/g, '')
const NAMED = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', shy: '', sol: '/', period: '.', colon: ':', num: '#' }
const decodeText = t => t.replace(/&#(x[0-9a-f]+|[0-9]+);?|&([a-z][a-z0-9]*)(;?)/gi, (e, num, name, semi) => {
  if (num) { const c = /^x/i.test(num) ? parseInt(num.slice(1), 16) : parseInt(num, 10); return c > 0 && c <= 0x10ffff ? String.fromCodePoint(c) : ' ' }
  const key = name.toLowerCase()
  if (semi && key in NAMED) return NAMED[key]
  const prefix = ['nbsp', 'shy', 'amp', 'quot', 'lt', 'gt'].find(l => key.startsWith(l))
  return prefix ? NAMED[prefix] + name.slice(prefix.length) + semi : (semi ? ' ' : e)
}).replace(/[\p{Default_Ignorable_Code_Point}\u0000]/gu, '')
function parseTags (html) {
  html = stripComments(html)
  const out = []
  const re = /<(\/?)([a-z][^\s/>]*)/gi
  let m
  while ((m = re.exec(html))) {
    let i = m.index + m[0].length
    const attrs = []
    while (i < html.length) {
      while (i < html.length && /[\s/]/.test(html[i])) i++
      if (i >= html.length || html[i] === '>') break
      let name = html[i++]
      while (i < html.length && !/[\s/>=]/.test(html[i])) name += html[i++]
      while (i < html.length && /\s/.test(html[i])) i++
      let value = ''
      if (html[i] === '=') {
        i++
        while (i < html.length && /\s/.test(html[i])) i++
        if (html[i] === '"' || html[i] === "'") { const q = html[i++]; const end = html.indexOf(q, i); value = html.slice(i, end < 0 ? html.length : end); i = end < 0 ? html.length : end + 1 }
        else while (i < html.length && !/[\s>]/.test(html[i])) value += html[i++]
      }
      attrs.push([name.toLowerCase(), decodeText(value).trim()])
    }
    out.push({ start: m.index, end: Math.min(i + 1, html.length), name: m[2].toLowerCase(), attrs })
    re.lastIndex = i
  }
  return { html, tags: out }
}
// Every reference a page makes, in any quoting, entity-decoded.
const references = html => parseTags(html).tags.flatMap(t => [
  ...t.attrs.filter(([n]) => ['href', 'src', 'action', 'formaction', 'data', 'poster'].includes(n.replace(/^[a-z-]+:/, ''))).map(([, v]) => v),
  ...t.attrs.filter(([n]) => n === 'srcset' || n === 'imagesrcset').flatMap(([, v]) => v.split(',').map(c => c.trim().split(/\s+/)[0]).filter(Boolean)),
  ...(t.name === 'meta' && t.attrs.some(([n, v]) => n === 'http-equiv' && v.toLowerCase() === 'refresh')
    ? t.attrs.filter(([n]) => n === 'content').map(([, v]) => (/^[\s0-9.]+[;,\s]*(?:url\s*=\s*)?['"]?([^'"]*)/i.exec(v) ?? [])[1] ?? '') : [])
])
// The text with every tag removed and entities decoded, joined with no white space, so a word split by tags reads whole.
const flatText = html => { const t = parseTags(html); let out = ''; let at = 0; for (const g of t.tags) { out += t.html.slice(at, g.start); at = g.end } return decodeText(out + t.html.slice(at)).replace(/\s+/g, '') }
const pages = ['public/index.html', 'public/404.html']
// The lock-shaped T from tenorlock.com (owner-approved asset reuse, 2026-12-18).
const TENORLOCK_MARK = 'M34.5 37.5V30a13.5 13.5 0 0 1 27 0v7.5'
const DISCLAIMER = 'TENORLOCK is independent and not affiliated with or endorsed by Robinhood.'
const text = html => html.replace(/<(style|script)[\s\S]*?<\/\1>/g, '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ')
const cents = s => {
  const m = /^(−)?\$([0-9,]+)(?:\.([0-9]{2}))?$/.exec(s.trim())
  assert.ok(m, `not a money amount: ${s}`)
  const v = BigInt(m[2].replaceAll(',', '')) * 100n + BigInt(m[3] ?? 0)
  return m[1] ? -v : v
}

// Released: the holder token page is served. Home and 404 then carry the footer link list, exactly this one, and
// only there may the lab link and "Holder token" appear. Before the release neither page has it.
// The build step: node runs the release check directly, found from whichever folder inside the site wrangler starts in.
const RELEASE_CHECK_BUILD = `node -e "const f=require('fs'),p=require('path');let d=process.cwd();for(;;){if(f.existsSync(p.join(d,'wrangler.jsonc'))&&f.existsSync(p.join(d,'scripts','release-check.mjs')))break;const u=p.dirname(d);if(u===d){console.error('release check: no scripts/release-check.mjs above '+process.cwd()+', FAILED, do not deploy');process.exit(1)}d=u}import(require('url').pathToFileURL(p.join(d,'scripts','release-check.mjs'))).then(m=>m.main([]),e=>{console.error(e);process.exit(1)})"`
const RELEASED = ['public/token.html', 'public/token/index.html'].some(p => existsSync(new URL(p, root)))
const FOOTER_LIST = /<ul class="links" aria-label="More">\n<li><a href="(https:\/\/[a-z0-9-]+(?:\.[a-z0-9-]+)+\/)">Scenario lab<\/a><\/li>\n<li><a href="\/token">Holder token<\/a><\/li>\n<li><a href="\/privacy">Privacy<\/a><\/li>\n<li><a href="\/terms">Terms<\/a><\/li>\n<\/ul>\n(?=<p>© 2026 TENORLOCK<\/p>)/
// A served file for a local path; an extensionless path serves x.html or x/index.html.
const served = url => {
  const file = url === '/' ? 'public/index.html' : `public${url}`
  if (existsSync(new URL(file, root))) return true
  return !/\.[a-z0-9]+$/i.test(url) && [`${file}.html`, `${file}/index.html`].some(f => existsSync(new URL(f, root)))
}

for (const page of pages) {
  const full = read(page)
  const list = FOOTER_LIST.exec(full)
  // The page with the footer list taken out: every rule below applies to it unchanged.
  const html = list ? full.replace(list[0], '') : full
  const words = text(html)

  test(`${page}: no holder link outside the footer list`, () => {
    for (const ref of references(html)) {
      let url
      try { url = new URL(ref, `https://tenorlock.com/${page === 'public/index.html' ? '' : '404'}`) } catch { assert.fail(`unreadable reference ${ref}`) }
      let path = url.pathname
      try { path = decodeURIComponent(path) } catch {}
      path = path.toLowerCase().replace(/\/+$/, '').replace(/(\/index)?\.html?$/, '')
      if (url.origin === 'https://tenorlock.com') assert.doesNotMatch(path, /^\/(token|token\.json|privacy|terms|holder)(\/|$)/, `holder link ${ref}`)
      if (list) assert.notEqual(url.origin, new URL(list[1]).origin, `lab link ${ref} outside the list`)
    }
  })

  test(`${page}: the footer link list is there exactly when the holder pages are`, () => {
    assert.equal(Boolean(list), RELEASED, RELEASED ? 'the release adds the list just before the copyright line' : 'no list before the release')
    assert.doesNotMatch(html, /class="links"|Holder token|Scenario lab/, 'nothing of the list outside its one exact place')
    if (list) {
      assert.ok(full.indexOf(list[0]) > full.indexOf('<footer class="site-footer">'), 'the list is in the footer')
      assert.doesNotMatch(list[1], /\.invalid\/$|tenorlock\.com\/$/, 'the lab link is the real lab, not a placeholder or this site')
      for (const path of ['/token', '/privacy', '/terms']) assert.ok(served(path), `${path} is served`)
    }
  })

  test(`${page}: basic document structure`, () => {
    assert.match(html, /^<!doctype html>/i)
    assert.match(html, /<html lang="en">/)
    assert.match(html, /<meta name="viewport" content="width=device-width,initial-scale=1">/)
    assert.match(html, /<title>[^<]*TENORLOCK[^<]*<\/title>/)
    assert.match(html, /<link rel="stylesheet" href="\/assets\/site.css">/)
    assert.equal((html.match(/<h1[ >]/g) ?? []).length, 1, 'exactly one h1')
    assert.match(html, /<main>/)
  })

  test(`${page}: footer carries the disclaimer verbatim and no no-token line (owner, 2026-12-19)`, () => {
    const footer = html.match(/<footer[^>]*>([\s\S]*?)<\/footer>/)[1]
    assert.ok(footer.includes(DISCLAIMER))
    assert.doesNotMatch(footer, /no token|token sale|not ours/i, 'the owner plans a token: the no-token line is gone')
  })

  test(`${page}: no inline code, forms, contact capture or third-party requests`, () => {
    for (const banned of [/<style/i, /<script(?![^>]*\bsrc="\/assets\/(demo|motion)\.js")/i, /<form/i, /<textarea/i, /<select/i, /<iframe/i, /mailto:/i, /\bon[a-z]+=/i, /turnstile/i, /<(input|button)[^>]*\bname="/i, /type="email"/i]) {
      assert.doesNotMatch(html, banned)
    }
    for (const url of references(html)) {
      assert.match(url, /^(\/(?!\/)|#[a-z][\w-]*$)/, `non-local URL: ${url}`)
    }
    // Link previews need absolute URLs; they may point only at tenorlock.com, and only from these meta tags.
    const withoutPreview = html.replace(/<meta property="og:(url|image)" content="https:\/\/tenorlock\.com\/(og\.png)?">/g, '')
    assert.doesNotMatch(withoutPreview, /https?:\/\//, 'no other absolute URLs')
  })

  test(`${page}: no em dashes or emoji in copy`, () => {
    for (const probe of ['\u2014', '&mdash;', '&mdash', '&#8212;', '&#8212', '&#x2014;', '&#x2014', '&#X2014', '&#151;', '&#x97;']) assert.match(probe, EM_DASH, probe)
    assert.doesNotMatch('&#82120; &#x20140', EM_DASH)
    assert.doesNotMatch(html, EM_DASH)
    assert.doesNotMatch(words.replaceAll('©', ''), /\p{Extended_Pictographic}/u)
  })

  test(`${page}: local links and anchors resolve`, () => {
    for (const url of references(html)) {
      if (url.startsWith('#')) { assert.match(html, new RegExp(`id="${url.slice(1)}"`), `missing anchor ${url}`); continue }
      assert.ok(served(url), `missing target for ${url}`)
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
    // Every inline SVG is the TENORLOCK mark or one of our own decorative drawings: hidden from assistive
    // technology, in the page palette only, with no text, images or third-party marks inside.
    const palette = new Set(['#0c2b28', '#c6f36b', '#ff6a4d', '#dcd5ff', '#ffdcd2', '#ffffff', 'none'])
    for (const [svg] of html.matchAll(/<svg[\s\S]*?<\/svg>/g)) {
      assert.doesNotMatch(svg, /robinhood|feather|<text|<image|<use|href=/i)
      if (svg.includes(TENORLOCK_MARK)) continue
      assert.match(svg, /^<svg class="pic" viewBox="[^"]+" aria-hidden="true" focusable="false"/, 'a non-mark SVG is a hidden decorative drawing')
      for (const [, colour] of svg.matchAll(/(?:fill|stroke)="([^"]+)"/g)) assert.ok(palette.has(colour.toLowerCase()), `off-palette colour ${colour}`)
    }
  })

  test(`${page}: no claims beyond the prototype`, () => {
    const body = words.replace('© 2026 TENORLOCK', '')
    assert.doesNotMatch(body, /solven|guarantee|verified|audited|trusted by|customers|\busers\b|launch(es|ing)? (on|in)|live on|mainnet|countdown|\b20\d\d\b|\bQ[1-4]\b/i)
    assert.doesNotMatch(body, /\btokens?\b|\bairdrop|\bpresale|\binvest|waitlist|sign up|connect (your )?wallet/i)
    // Also on the text read whole: entities decoded and words split by tags joined.
    assert.doesNotMatch(flatText(html).replace('©2026TENORLOCK', ''), /token|airdrop|presale|invest|waitlist|signup|connect(your)?wallet/i)
  })
}

test('every served text file: no em dash in any spelling', () => {
  for (const probe of ['\u2014', '\u2e3a', '&#x2E3A;', '&#11834', '\\2014', '\\002014 ', '\\u2014', '\\u{2014}', '&#151', '&mdash']) assert.match(probe, EM_DASH, probe)
  assert.doesNotMatch('&#82120; \\20140 \\u2013', EM_DASH)
  const dir = fileURLToPath(new URL('public/', root))
  const walk = d => readdirSync(d).flatMap(f => statSync(join(d, f)).isDirectory() ? walk(join(d, f)) : [join(d, f)])
  const files = walk(dir).filter(f => /\.(html?|css|m?js|json|webmanifest|txt|svg|xml)$|\/_(headers|redirects)$/.test(f))
  assert.ok(files.some(f => f.endsWith('.css')) && files.some(f => f.endsWith('.js')))
  for (const f of files) assert.doesNotMatch(readFileSync(f, 'utf8'), EM_DASH, relative(dir, f))
})

test('index.html: approved narration and network line', () => {
  const words = text(read('public/index.html'))
  assert.ok(words.includes('A wallet balance only tells half the story.'))
  assert.ok(words.includes('The commitment layer for the agent economy'))
  assert.ok(words.includes('TENORLOCK will combine wallet balances with commitments recorded by operators.'), 'operators are named, the product described as being built (future tense)')
  assert.ok(words.includes('Built for agents. Visible to operators.'))
  assert.doesNotMatch(words, /autonomous economy|\b(helps|protects|ensures)\b|agents (sign|enter|are party)|this agreement/i)
  assert.ok(words.includes('Built for Robinhood Chain.'))
  assert.doesNotMatch(words, /Building for Robinhood Chain/)
})

test('index.html: the example is labelled synthetic and works without JavaScript', () => {
  const html = read('public/index.html')
  const words = text(html)
  assert.ok(words.includes('$1,000 in the wallet. Can it afford $200?'))
  assert.ok(words.includes('Simulated figures. No real funds involved.'))
  assert.ok(words.includes('Simulated conversation. TENORLOCK does not answer agents publicly yet.'))
  assert.ok(words.includes('This preview uses synthetic data only.'))
  assert.match(html, /<div class="controls" data-controls hidden>/, 'interactive controls stay hidden until the script runs')
  assert.match(html, /<p class="verdict" data-verdict><b>\$50 short\.<\/b> The balance says yes\. The commitments say no\.<\/p>/, 'static fallback shows the $200 result')
  assert.equal((html.match(/<input/g) ?? []).length, 1, 'one amount field, nothing else to fill in')
  assert.match(html, /aria-live="polite"/)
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
  assert.ok(words.includes("Can I hire another agent for $200? TENORLOCK You're $50 short. Only $150 is available."))
  assert.ok(words.includes("How about $100? TENORLOCK That fits. You'll have $50 left."))
  // the hero wallet: $700 committed (250 + 300 + 150), $150 reserve, $150 available
  for (const s of ['<s>$1,000</s>', '$700 committed', 'Committed $700', 'Reserve $150', 'Available $150', '<mark>$150</mark>']) assert.ok(html.includes(s), s)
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
  assert.deepEqual(d.state(), { state: 'short', proposed: 'Proposed: $200', verdict: '$50 short. The balance says yes. The commitments say no.' })
  assert.equal(d.buttons[3].attrs['aria-pressed'], 'true')
  assert.equal(d.buttons[0].attrs['aria-pressed'], 'false')
})

test('assets/demo.js: exact results for the review table and edge cases', () => {
  const d = runDemo()
  const cases = [
    ['50', 'fits', 'Fits. $100 left to commit.'],
    ['100', 'fits', 'Fits. $50 left to commit.'],
    ['150', 'exact', 'Fits exactly. Nothing left to commit.'],
    ['150.00', 'exact', 'Fits exactly. Nothing left to commit.'],
    ['150.01', 'short', '$0.01 short. The balance says yes. The commitments say no.'],
    ['200', 'short', '$50 short. The balance says yes. The commitments say no.'],
    ['500', 'short', '$350 short. The balance says yes. The commitments say no.'],
    ['$1,000', 'short', '$850 short. The balance says yes. The commitments say no.'],
    ['1000.01', 'over', '$850.01 short. That is more than the whole balance.'],
    ['1,200', 'over', '$1,050 short. That is more than the whole balance.'],
    ['75.5', 'fits', 'Fits. $74.50 left to commit.'],
    ['149.99', 'fits', 'Fits. $0.01 left to commit.'],
    ['999999999.99', 'over', '$999,999,849.99 short. That is more than the whole balance.'],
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
  assert.ok(Buffer.byteLength(css) < 20_000)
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

test('no other wrangler config where wrangler would look', () => {
  // wrangler.json and wrangler.toml take precedence over wrangler.jsonc, a second wrangler.jsonc in a subfolder wins
  // when wrangler starts there, and .wrangler/deploy/config.json redirects to another config. With either, wrangler would never run this config's release check, so the suite refuses them
  // anywhere in this folder tree and in its parents up to the repository root.
  const site = fileURLToPath(root)
  const found = []
  const walk = d => { for (const f of readdirSync(d)) { const p = join(d, f); if (f === 'node_modules') continue; if (statSync(p).isDirectory()) { if (f === '.wrangler' && existsSync(join(p, 'deploy', 'config.json'))) found.push(join(p, 'deploy', 'config.json')); walk(p) } else if (f === 'wrangler.json' || f === 'wrangler.toml' || (f === 'wrangler.jsonc' && p !== join(site, 'wrangler.jsonc'))) found.push(p) } }
  walk(site)
  for (let d = join(site, '..'); ; d = join(d, '..')) {
    for (const f of ['wrangler.json', 'wrangler.toml', join('.wrangler', 'deploy', 'config.json')]) if (existsSync(join(d, f))) found.push(join(d, f))
    if (existsSync(join(d, '.git')) || join(d, '..') === d) break
  }
  assert.deepEqual(found, [])
})

test('wrangler.jsonc: static assets only, no bindings, no public preview URLs', () => {
  const config = JSON.parse(read('wrangler.jsonc').replace(/^\s*\/\/.*$/gm, ''))
  assert.equal(config.name, 'tenorlock-soon')
  assert.deepEqual(config.routes, [{ pattern: 'tenorlock.com', custom_domain: true }])
  assert.equal(config.main, undefined, 'no Worker script')
  assert.equal(config.workers_dev, false)
  assert.equal(config.preview_urls, false)
  assert.equal(config.assets.directory, './public')
  assert.equal(config.assets.not_found_handling, '404-page')
  // The one build step is the release check, which runs before every deploy and stops it on failure.
  if ('build' in config) assert.deepEqual(config.build, { command: RELEASE_CHECK_BUILD })
  const allowed = new Set(['name', 'compatibility_date', 'workers_dev', 'preview_urls', 'assets', 'routes', 'build'])
  for (const key of Object.keys(config)) assert.ok(allowed.has(key), `unexpected config key ${key}`)
})

// Homepage theme (site/pages/index.astro, body.home), applied 2026-12-19 at the owner's request.
const THEME = { lime: '#c6f36b', ink: '#0c2b28', hot: '#b8341a', coral: '#ff6a4d', lilac: '#dcd5ff', peach: '#ffdcd2' }
const luminance = hex => {
  const [r, g, b] = [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16) / 255).map(c => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4))
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}
const contrast = (a, b) => { const [x, y] = [luminance(a), luminance(b)].sort((m, n) => n - m); return (x + 0.05) / (y + 0.05) }

test('theme: palette tokens match the homepage', () => {
  const css = read('public/assets/site.css')
  for (const [name, hex] of Object.entries(THEME)) assert.match(css, new RegExp(`--${name}: ${hex};`), name)
  assert.match(css, /--line: 2\.5px solid var\(--ink\);/)
  assert.match(css, /--shadow: 6px 6px 0 var\(--ink\);/)
  assert.match(css, /--sans: system-ui,/)
})

test('theme: text colour pairs meet WCAG 2.2 AA (4.5:1)', () => {
  const css = read('public/assets/site.css')
  const v = name => css.match(new RegExp(`--${name}: (#[0-9a-f]{6});`))[1]
  const pairs = [
    ['ink', 'lime'], ['hot', 'lime'], ['ink', 'coral'], ['ink', 'peach'], ['ink', 'lilac'], ['ink', 'paper'],
    ['muted', 'paper'], ['hot', 'paper'], ['lime', 'ink'], ['on-ink', 'ink'],
  ]
  for (const [fg, bg] of pairs) assert.ok(contrast(v(fg), v(bg)) >= 4.5, `${fg} on ${bg}: ${contrast(v(fg), v(bg)).toFixed(2)}`)
  for (const fg of ['#ffffff', '#a9c2bb']) assert.ok(contrast(fg, v('ink')) >= 4.5, `${fg} on ink`)
  for (const fg of ['ink', 'muted']) assert.ok(contrast(v(fg), '#ffffff') >= 4.5, `${fg} on white`)
  assert.ok(contrast(THEME.coral, THEME.lime) < 4.5, 'coral on lime fails AA, which is why it is a fill only')
})

test('theme: coral is a fill only, never a text colour', () => {
  const css = read('public/assets/site.css')
  assert.doesNotMatch(css, /(^|[;{\s])color: var\(--coral\)/)
})

test('theme: no looping motion, no web fonts, motion off under reduced motion', () => {
  const css = read('public/assets/site.css')
  assert.doesNotMatch(css, /infinite|animation-iteration-count|@font-face/)
  const reduced = css.slice(css.indexOf('@media (prefers-reduced-motion: reduce)'))
  assert.match(reduced, /animation: none !important/)
  assert.match(reduced, /\.pill:hover, \.pill:active, \.presets button:active, \.pill-dark:is\(:hover, :focus-visible\)::after \{ transform: none; \}/)
  assert.match(reduced, /\.pill, \.pill-dark::after, \.presets button \{ transition: none; \}/)
})

test('theme: sticker cards, pill buttons, type scale and layout grid', () => {
  const css = read('public/assets/site.css')
  assert.match(css, /\.card \{[^}]*border: var\(--line\);[^}]*border-radius: 28px;[^}]*box-shadow: var\(--shadow\);/)
  assert.match(css, /\.sticker \{[^}]*box-shadow: 10px 10px 0 var\(--ink\);/)
  assert.match(css, /\.pill \{[^}]*border-radius: 999px;[^}]*box-shadow: 4px 4px 0 var\(--ink\);/)
  assert.match(css, /h1 \{ font: 800 clamp\(52px, 8\.6vw, 112px\)\/0\.92 var\(--sans\); letter-spacing: -0\.045em;/)
  assert.match(css, /\.w \{ max-width: 1160px; margin: 0 auto; padding: 0 min\(5%, 40px\); \}/)
  assert.match(css, /\.site-header \{ background: var\(--lime\); border-bottom: var\(--line\); \}/)
  const breakpoints = [...css.matchAll(/@media \(max-width: (\d+)px\)/g)].map(m => m[1])
  assert.deepEqual(breakpoints, ['900', '560'])
})

test('theme: every page uses the lime header, band layout and themed footer', () => {
  for (const page of pages) {
    const html = read(page)
    assert.match(html, /<header class="site-header">\n<div class="w">/, page)
    assert.match(html, /<section class="hero">\n<div class="w hero-grid">/, page)
    assert.match(html, /<footer class="site-footer">/, page)
    assert.match(html, /<meta name="theme-color" content="#c6f36b">/, page)
  }
})

test('theme: grid columns cannot grow past the viewport (the ledger table once widened the page at 390px)', () => {
  const css = read('public/assets/site.css')
  assert.match(css, /\.example \{ display: grid; grid-template-columns: minmax\(0, 1fr\) minmax\(0, 1fr\);/)
  assert.match(css, /\.hero-grid, \.example, \.chain-grid, \.agents-grid \{ grid-template-columns: minmax\(0, 1fr\);/)
})

test('theme: the one-word h1 and the header fit a 320px screen', () => {
  const css = read('public/assets/site.css')
  const small = css.slice(css.indexOf('@media (max-width: 560px)'))
  assert.match(small, /\.site-header \.w \{ flex-wrap: wrap; \}/)
  assert.match(small, /h1 \{ font-size: min\(52px, 15\.5vw\); \}/, '"TENORLOCK" at 52px is wider than a 320px screen allows')
})

test('index.html: no status chips or "prototype" wording (owner, 2026-12-19); still no public MCP claim', () => {
  const html = read('public/index.html')
  assert.doesNotMatch(html, /class="chips"|Development status/)
  assert.doesNotMatch(text(html), /prototype|in development/i)
  assert.doesNotMatch(text(html), /MCP (server|tools) (is|are) (live|available|public)|connect your agent/i)
})

test('labels: "Coming soon" instead of "In development" or "Prototype" in the header and hero', () => {
  for (const page of pages) {
    const html = read(page)
    assert.match(html, /<span class="status"><i aria-hidden="true"><\/i>Coming soon<\/span>/, page)
    assert.doesNotMatch(html, /In development/i, page)
    assert.doesNotMatch(html, /class="label stamp">Prototype</, page)
  }
  assert.match(read('public/index.html'), /<figcaption class="label stamp">Demo<\/figcaption>/)
})

test('motion: every animation sits behind prefers-reduced-motion: no-preference and plays once', () => {
  const css = read('public/assets/site.css')
  // Strip the no-preference blocks (one level of nesting) and the @keyframes; nothing animated may remain.
  const outside = css
    .replace(/@media \(prefers-reduced-motion: no-preference\)[^{]*\{(?:[^{}]*\{[^{}]*\})*[^{}]*\}/g, '')
    .replace(/@keyframes [\w-]+ \{(?:[^{}]*\{[^{}]*\})*[^{}]*\}/g, '')
  const animations = [...outside.matchAll(/animation(?:-[a-z-]+)?: ([^;]+);/g)].map(m => m[1])
  assert.deepEqual(animations, ['none !important'], 'only the reduced-motion reset animates outside the block')
  assert.doesNotMatch(css, /infinite|alternate/)
  for (const name of ['drop', 'lock', 'pop', 'stamp', 'deal', 'grow', 'fill', 'show', 'sweep']) assert.match(css, new RegExp(`@keyframes ${name} \\{`), name)
  assert.match(css, /\.wait, \.wait \*, \.wait ::after \{ animation-play-state: paused; \}/)
})

test('motion.js: same-origin, small, no network, storage or dynamic code', () => {
  const js = read('public/assets/motion.js')
  assert.doesNotMatch(js, /fetch\s*\(|XMLHttpRequest|WebSocket|EventSource|sendBeacon|localStorage|sessionStorage|indexedDB|document\.cookie|\beval\s*\(|new Function|import\s*\(|innerHTML|https?:\/\//)
  assert.ok(Buffer.byteLength(js) < 3_000)
  for (const page of pages) assert.match(read(page), /<script src="\/assets\/motion\.js" defer><\/script>/, page)
})

// Runs motion.js against a fake page: one section above the fold, one below.
function runMotion ({ io = true } = {}) {
  const observers = []; const scroll = []
  const el = top => {
    const classes = new Set()
    return { top, classes, classList: { add: c => classes.add(c), remove: c => classes.delete(c) }, finished: 0,
      getBoundingClientRect () { return { top: this.top, bottom: this.top + 300 } },
      getAnimations () { return [{ finish: () => { this.finished++ } }] } }
  }
  const above = el(100); const below = el(2000)
  const window = { innerHeight: 800, addEventListener: (t, fn) => scroll.push(fn), removeEventListener: (t, fn) => scroll.splice(scroll.indexOf(fn), 1) }
  if (io) window.IntersectionObserver = function (cb) { const o = { cb, observed: [], disconnected: false, observe: e => o.observed.push(e), disconnect: () => { o.disconnected = true } }; observers.push(o); return o }
  const document = { querySelectorAll: s => (s === '.wallet, .example, .tiles li, .pics li, .chat' ? [above, below] : []) }
  new Function('window', 'document', read('public/assets/motion.js'))(window, document)
  return { above, below, observers, scroll }
}

test('motion.js: holds only what starts below the fold, then releases it in view or when jumped past', () => {
  const m = runMotion()
  assert.equal(m.above.classes.has('wait'), false, 'what is on screen plays at once')
  assert.equal(m.below.classes.has('wait'), true)
  assert.equal(m.observers.length, 1)
  m.observers[0].cb([{ isIntersecting: true }])
  assert.equal(m.below.classes.has('wait'), false)
  assert.equal(m.observers[0].disconnected, true)
  assert.equal(m.scroll.length, 0, 'scroll listener removed, it plays once')

  const j = runMotion()
  j.below.top = -400
  j.scroll[0]()
  assert.equal(j.below.classes.has('wait'), false)
  assert.equal(j.below.finished, 1, 'jumped past: shown in its end state')

  const n = runMotion({ io: false })
  assert.equal(n.below.classes.has('wait'), false, 'without IntersectionObserver nothing is held')
})

test('index.html: hero copied from the homepage, with one button to the example (owner, 2026-12-19)', () => {
  const html = read('public/index.html')
  const hero = html.slice(html.indexOf('<section class="hero">'), html.indexOf('</section>'))
  assert.match(hero, /<h1><span>Your agent<\/span> <span>looks rich\.<\/span> <span class="twist">It isn't\.<\/span><\/h1>/)
  assert.match(hero, /<p class="label tagline">The commitment layer for the agent economy<\/p>/)
  assert.deepEqual([...hero.matchAll(/<a [^>]*>[^<]*<\/a>/g)].map(m => m[0]), ['<a class="pill pill-dark" href="#example">Try the example</a>'], 'one in-page button, nothing that leaves the page')
  // the wallet agrees with the ledger below: $1,000 balance, $700 promised (250 + 300 + 150), $150 reserve, $150 left
  assert.match(hero, /<p class="lede"><span>A wallet knows what your agent holds\.<\/span> <span>It doesn't know what your agent owes\.<\/span><\/p>/)
  const css = read('public/assets/site.css')
  const w = name => Number(css.match(new RegExp(`\\.seg-${name} \\{ width: (\\d+)%;`))[1])
  assert.deepEqual([w('owed'), w('reserve'), w('free')], [70, 15, 15])
  assert.match(css, /@keyframes fill \{ 0% \{ width: 0; \} 33% \{ width: 25%; \} 66% \{ width: 55%; \} \}/, 'one jump per commitment: $250, $550, then $700')
})


test('theme: tiles stack to one column on phones, so long words cannot widen the page', () => {
  const css = read('public/assets/site.css')
  assert.match(css, /\.tiles \{ display: grid; grid-template-columns: repeat\(4, minmax\(0, 1fr\)\);/)
  assert.match(css.slice(css.indexOf('@media (max-width: 900px)')), /\.tiles \{ grid-template-columns: repeat\(2, minmax\(0, 1fr\)\); \}/)
  assert.match(css.slice(css.indexOf('@media (max-width: 560px)')), /\.tiles \{ grid-template-columns: minmax\(0, 1fr\); \}/)
})

test('index.html: the short page (second review, 2026-12-19) reads as its headings alone', () => {
  const html = read('public/index.html')
  const headings = [...html.matchAll(/<h[12][^>]*>([\s\S]*?)<\/h[12]>/g)].map(m => text(m[1]).trim())
  assert.deepEqual(headings, [
    "Your agent looks rich. It isn't.",
    '$1,000 in the wallet. Can it afford $200?',
    'Agents make promises, too.',
    'A memory for financial commitments.',
    'Built for agents. Visible to operators.',
    'Built for Robinhood Chain.',
    'Every agent will need to know what it owes.',
  ])
  const words = text(html)
  assert.match(html, /<p class="punch big"><span>The money hasn't moved\.<\/span> <span class="hot">The commitment already exists\.<\/span><\/p>/)
  assert.equal((html.match(/<svg class="pic"/g) ?? []).length, 4, 'four drawings on the promises cards')
  for (const s of [ 'On-chain balances. Off-chain commitments.', 'Answers depend on the commitments recorded.']) assert.ok(words.includes(s), s)
  // a teaser, not an article: the visible text of <main> stays near the 200 to 250 words the review asked for
  const main = text(html.slice(html.indexOf('<main>'), html.indexOf('</main>'))).trim().split(' ').filter(w => /[A-Za-z0-9]/.test(w)).length
  assert.ok(main <= 255, `main has ${main} words`)
  // the product is being built; operators, not agents, make the agreements; no links to accounts that do not exist
  assert.doesNotMatch(words, /TENORLOCK (combines|tracks|calculates|knows|records|helps)\b|agent contracts?|agrees to pay|in development/i)
  assert.doesNotMatch(html.slice(html.indexOf('<body')), /Follow (us|on X|TENORLOCK|the build)|x\.com|twitter/i)
  // whole-dollar figures carry no cents anywhere a visitor reads them
  assert.doesNotMatch(words, /\$[0-9,]+\.00\b/)
})

test('index.html: link preview (Open Graph and X card) with a same-site 1200x630 image', () => {
  const html = read('public/index.html')
  const meta = name => html.match(new RegExp(`<meta (?:property|name)="${name}" content="([^"]*)">`))?.[1]
  assert.equal(meta('og:url'), 'https://tenorlock.com/')
  assert.equal(meta('og:image'), 'https://tenorlock.com/og.png')
  assert.equal(meta('twitter:card'), 'summary_large_image')
  assert.equal(meta('og:title'), "TENORLOCK: Your agent looks rich. It isn't.")
  assert.equal(meta('og:description'), meta('description'))
  assert.match(meta('og:description'), /is building the commitment layer for the agent economy\.$/)
  assert.ok(meta('og:image:alt').length > 20)
  const png = readFileSync(new URL('public/og.png', root))
  assert.equal(png.subarray(1, 4).toString(), 'PNG')
  assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20)], [1200, 630])
  assert.ok(png.length < 100_000, `og.png is ${png.length} bytes`)
  for (const v of [meta('og:title'), meta('og:description'), meta('og:image:alt')]) assert.doesNotMatch(v, /\u2014|token|Robinhood|partner|official|guarantee/i)
})
