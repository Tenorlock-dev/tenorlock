// Checks the Astro build output in dist/. Run with `npm run test:site`, which builds first.
// Uses only Node built-ins plus the dependency-free Worker and SQLite adapter, read-only.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, existsSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import worker from '../../src/worker.ts'
import { database } from '../../scripts/database.mjs'

const read = p => readFileSync(join('dist', p), 'utf8')
const files = (dir = 'dist') => readdirSync(dir, { withFileTypes: true })
  .flatMap(d => d.isDirectory() ? files(join(dir, d.name)) : [join(dir, d.name).slice('dist/'.length)])
const sitePages = ['index.html', 'developers.html', 'status.html', 'legal/privacy.html', 'legal/terms.html', '404.html']
const allHtml = () => files().filter(f => f.endsWith('.html'))
const workerRoutes = [/^\/health$/, /^\/api\/v1\/demo$/]

/** Resolve a site-relative URL path to a dist file, the way Static Assets with drop-trailing-slash does. */
function resolve(path) {
  if (path === '/') return 'index.html'
  const p = path.replace(/^\//, '')
  for (const c of [p, p + '.html', p + '/index.html']) if (existsSync(join('dist', c)) && statSync(join('dist', c)).isFile()) return c
  return null
}

const handler = async (proposal = '200000000') => {
  const { env } = database()
  const r = await worker.fetch(new Request('http://localhost/api/v1/demo?proposal=' + proposal), env)
  return r.json()
}

test('build exists', () => assert.ok(existsSync('dist'), 'run `npm run build` first'))

test('lab is copied byte for byte', () => {
  assert.deepEqual(readFileSync('dist/lab/index.html'), readFileSync('site/public/lab/index.html'))
})

test('lab links back to the site and carries the disclaimer', () => {
  const html = read('lab/index.html')
  assert.match(html, /<nav aria-label="Main">/)
  for (const href of ['/', '/developers', '/status', '/legal/privacy', '/legal/terms']) assert.ok(html.includes(`href="${href}"`), href)
  assert.match(html, /<footer>[\s\S]*TENORLOCK is independent and not affiliated with or endorsed by Robinhood\.[\s\S]*<\/footer>/)
  assert.match(html, /<meta name="robots" content="noindex">/)
  // At 320 px the three nav links only fit on one line with the narrower gap (measured: 177 of 182 px).
  assert.ok(html.includes('@media(max-width:400px){nav{column-gap:12px}}'), 'narrow-screen nav gap')
})

test('every planned W1 page is built, in file format', () => {
  for (const p of sitePages) assert.ok(existsSync(join('dist', p)), 'missing ' + p)
  assert.ok(existsSync('dist/llms.txt') && existsSync('dist/favicon.svg'))
  const dirs = readdirSync('dist', { withFileTypes: true }).filter(d => d.isDirectory()).map(d => d.name)
  for (const d of dirs) assert.ok(['lab', 'legal', '_astro'].includes(d), 'unexpected directory dist/' + d)
})

test('every site page has the shell: lang, title, description, one h1, skip link, main, marker, disclaimer', () => {
  for (const page of sitePages) {
    const html = read(page)
    assert.match(html, /<html lang="en">/, page)
    assert.match(html, /<title>[^<]+<\/title>/, page)
    assert.match(html, /<meta name="description" content="[^"]{20,}">/, page)
    assert.equal((html.match(/<h1[\s>]/g) || []).length, 1, page + ' must have exactly one h1')
    assert.match(html, /<a class="skip" href="#content">/, page)
    assert.match(html, /<main id="content"/, page)
    assert.match(html, /Prototype · synthetic data/, page)
    assert.match(html, /TENORLOCK is independent and not affiliated with or endorsed by Robinhood\./, page)
    assert.match(html, /<meta name="robots" content="noindex">/, page)
  }
})

test('no broken internal links or anchors', () => {
  const ids = page => new Set([...read(page).matchAll(/\sid="([^"]+)"/g)].map(m => m[1]))
  const check = (from, url) => {
    if (/^(https?:|mailto:)/.test(url)) return
    const [pathAndQuery, hash] = url.split('#')
    const path = pathAndQuery.split('?')[0]
    if (path === '' && hash) return assert.ok(ids(from).has(hash), `${from}: missing #${hash}`)
    if (workerRoutes.some(r => r.test(path))) return
    const target = resolve(path)
    assert.ok(target, `${from}: broken link ${url}`)
    if (hash) assert.ok(ids(target).has(hash), `${from}: ${url} has no #${hash}`)
  }
  for (const page of allHtml())
    for (const [, url] of read(page).matchAll(/\s(?:href|src)="([^"]+)"/g)) check(page, url)
  for (const [, url] of read('llms.txt').matchAll(/\]\(([^)]+)\)/g)) check('llms.txt', url)
})

test('no page uses forbidden brand terms or overclaims', () => {
  for (const page of [...allHtml(), 'llms.txt']) {
    const text = read(page)
    assert.doesNotMatch(text, /\bHood Chain|tokenized (stocks|equities)|powered by Robinhood/i, page)
    assert.doesNotMatch(text, /\$HOOD|\bHOOD\b/, page) // case-sensitive: "Robinhood" itself is allowed
    assert.doesNotMatch(text, /\bguaranteed\b|\bsolven(t|cy)\b|\bpartner(s|ship|ed)?\b|\bofficial\b|\bendorsed by Robinhood\b(?<!not affiliated with or endorsed by Robinhood)/i, page)
  }
})

test('Robinhood Chain is always named in full in site copy', () => {
  for (const page of [...sitePages, 'llms.txt']) {
    const text = read(page).replace(/<[^>]+>/g, ' ')
    for (const m of text.matchAll(/Robinhood(?!\s+Chain)(.{0,40})/g)) {
      const allowed = /^\.|^’s privacy|^ Chain/.test(m[1]) || /not affiliated with or endorsed by Robinhood/.test(text.slice(m.index - 50, m.index + 10))
      assert.ok(allowed, `${page}: "Robinhood" used alone near: ${m[0]}`)
    }
  }
})

test('performance budget: JavaScript only on Home (the lab card), under 10 KB; CSS under 20 KB', () => {
  const scriptsOf = page => [...read(page).matchAll(/<script\b[^>]*>/g)].map(m => m[0])
  for (const page of sitePages.filter(p => p !== 'index.html')) assert.deepEqual(scriptsOf(page), [], page + ' ships JavaScript')
  const js = files().filter(f => f.endsWith('.js')).reduce((n, f) => n + statSync(join('dist', f)).size, 0)
  const inline = [...read('index.html').matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/g)].reduce((n, m) => n + m[1].length, 0)
  assert.ok(js + inline < 10_000, 'Home JavaScript is ' + (js + inline) + ' bytes')
  const css = files().filter(f => f.endsWith('.css')).reduce((n, f) => n + statSync(join('dist', f)).size, 0)
  assert.ok(css < 20_000, 'CSS is ' + css + ' bytes')
  for (const page of sitePages) assert.ok(statSync(join('dist', page)).size < 50_000, page + ' over 50 KB')
})

test('Home works without JavaScript: static figures, hidden form, link to the full lab', () => {
  const html = read('index.html')
  assert.match(html, /<form class="check[^"]*"[^>]*hidden/)
  assert.match(html, /<output[^>]*aria-live="polite"[^>]*>A new expense of 200\.00 DEMO would leave this wallet short by 50\.00 DEMO/)
  for (const f of ['balance', 'committed', 'reserve', 'available']) assert.match(html, new RegExp('data-field="' + f + '"'))
  assert.match(html, /<label for="card-amount"[\s>]/)
})

test('copy follows the approved narration (D4)', () => {
  assert.match(read('index.html'), /The commitment layer for the agent economy/)
  assert.match(read('llms.txt'), /The commitment layer for the agent economy/)
  for (const page of [...sitePages, 'llms.txt']) {
    const text = read(page).replace(/<[^>]+>/g, ' ')
    assert.doesNotMatch(text, /autonomous economy/i, page)
    assert.doesNotMatch(text, /agent-to-agent agreements|agents? (sign|signs|enter|enters) (into )?(an |the )?(agreement|contract)|agents? (is|are) (a )?part(y|ies) to/i, page)
    assert.doesNotMatch(text, /TENORLOCK (helps|protects|ensures|guarantees|verifies)/i, page)
  }
})

test('status lists phases P0 to P8 and claims only what has been demonstrated (MVP-PLAN §19)', () => {
  const html = read('status.html')
  const state = id => (html.match(new RegExp(`<li data-state="([^"]+)"[^>]*>\\s*<h3[^>]*>${id} `)) || [])[1]
  assert.equal(state('P0'), 'Works locally')
  for (const p of ['P1', 'P2', 'P3', 'P4', 'P5', 'P6', 'P7', 'P8']) assert.equal(state(p), 'Planned', p)
  const text = html.replace(/<[^>]+>/g, ' ')
  assert.doesNotMatch(text, /\b(live on|now live|in production|deployed to|available now|mainnet support)\b/i)
  assert.doesNotMatch(text, /\b(escrow|settles|settlement|confidential inference)\b/i)
  assert.doesNotMatch(text, /Robinhood Testnet/)
})

test('only the approved testnet USDG address may appear, never the mainnet one (D6 Q4)', () => {
  const testnetUsdg = '0x7E955252E15c84f5768B83c41a71F9eba181802F'.toLowerCase()
  for (const f of files().filter(f => /\.(html|txt|js)$/.test(f))) {
    const text = read(f)
    assert.doesNotMatch(text, /0x5fc5/i, f + ' mentions the mainnet USDG address')
    for (const [a] of text.matchAll(/0x[0-9a-fA-F]{40}\b/g)) assert.equal(a.toLowerCase(), testnetUsdg, f + ': unexpected address ' + a)
  }
})

test('no em dashes anywhere in the built site (owner copy rule)', () => {
  for (const f of files().filter(f => /\.(html|txt|css|js|svg)$/.test(f)))
    assert.ok(!read(f).includes('—') && !read(f).includes('&mdash;') && !read(f).includes('&#8212;'), f + ' contains an em dash')
})

test('home example figures match the real handler', async () => {
  const d = await handler()
  const { example } = await import('../data/example.ts')
  for (const k of ['balance', 'committed', 'reserve', 'available', 'proposal', 'shortfall', 'asset', 'decimals'])
    assert.equal(example[k], d[k], k)
  assert.equal(example.obligations, d.obligations.length)
  const html = read('index.html')
  for (const s of ['1,000.00', '700.00', '150.00', '200.00', '50.00']) assert.ok(html.includes(s), 'home shows ' + s)
})

test('developer sample response matches the real handler', async () => {
  assert.deepEqual(JSON.parse(readFileSync('site/data/sample-response.json', 'utf8')), await handler())
})

test('developer page shows every Robinhood Chain identifier', async () => {
  const { networks } = await import('../data/network.ts')
  const html = read('developers.html')
  for (const n of networks) assert.ok(html.includes(n.chainId) && html.includes(n.rpc))
})

// docs/ is local only and never committed, so a fresh clone skips this cross-check.
const decisionsFile = 'docs/DECISIONS.md'
test('Robinhood Chain identifiers match owner decision D1', {
  skip: !existsSync(decisionsFile) && 'docs/DECISIONS.md is local only, not in this checkout',
}, async () => {
  const decisions = readFileSync(decisionsFile, 'utf8')
  const { networks } = await import('../data/network.ts')
  for (const n of networks) for (const v of [n.chainId, n.rpc, n.explorer]) assert.ok(decisions.includes(v), v)
})

test('formatUnits is exact', async () => {
  const { formatUnits } = await import('../lib/format.ts')
  assert.equal(formatUnits('0', 6), '0.00')
  assert.equal(formatUnits('1', 6), '0.000001')
  assert.equal(formatUnits('-50000000', 6), '−50.00')
  assert.equal(formatUnits('123456789012345678901234567890', 18), '123,456,789,012.34567890123456789')
  assert.equal(formatUnits('5', 0), '5')
  assert.throws(() => formatUnits('1.5', 6))
  assert.throws(() => formatUnits('007', 6))
})

test('security headers file is shipped', () => {
  const headers = read('_headers')
  for (const h of ['Content-Security-Policy', 'X-Content-Type-Options: nosniff', 'Referrer-Policy', 'Permissions-Policy', "frame-ancestors 'none'"])
    assert.ok(headers.includes(h), 'missing ' + h)
})

test('no server output or adapter files', () => {
  assert.ok(!existsSync('dist/server'))
  assert.ok(!existsSync('dist/_worker.js'))
})

test('the Astro dev server proxies every Worker route to wrangler dev', () => {
  const cfg = readFileSync('astro.config.mjs', 'utf8')
  for (const route of ['/api', '/health', '/mcp']) assert.ok(cfg.includes(`'${route}': 'http://127.0.0.1:8787'`), route)
})
