// Release check for the holder token pages. Run before any deploy of this site:
//   npm run release:check -- --lab-values <file>
// <file> holds the scenario lab's production settings (LAB_CHAIN_ID, TOKEN_ADDRESS, TOKEN_DECIMALS, LAB_ORIGIN),
// either at the top level, under "vars", or under "env.<name>.vars" with --env <name> (a wrangler-style file).
// It reads files only and makes no network request. It fails closed: anything it cannot read or prove is a failure.
import { readFileSync, readdirSync, statSync, existsSync, realpathSync } from 'node:fs'
import { join, relative, resolve, dirname, isAbsolute } from 'node:path'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { keccak256 } from './keccak.mjs'

const ADDRESS = /^0x[0-9a-fA-F]{40}$/
const POOL_ID = /^0x[0-9a-fA-F]{64}$/
const ALL_ZERO = /^0x0+$/
const realDate = s => { const d = new Date(`${s}T00:00:00Z`); return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s }
const MAINNET_CHAIN_ID = 4663
const HOURLY_CLEANUP = '5 * * * *'
const FACT_KEYS = ['network', 'chainId', 'address', 'decimals', 'poolId', 'page', 'checkedOn']

export function toChecksumAddress (address) {
  if (!ADDRESS.test(address)) throw new Error(`not an address: ${address}`)
  const hex = address.slice(2).toLowerCase()
  const hash = keccak256(new TextEncoder().encode(hex))
  let out = '0x'
  for (let i = 0; i < 40; i++) out += ((hash[i >> 1] >> (i % 2 === 0 ? 4 : 0)) & 0x0f) >= 8 ? hex[i].toUpperCase() : hex[i]
  return out
}

// Draft-only content that must never be served (also used by the test suite on public/).
// Text is checked as written and again flattened: comments dropped, entities decoded, markup, white space and
// invisible characters removed. A marker or an all-zero value then cannot slip through split by a tag or a comment,
// spelled as an entity or broken by an invisible character. Tags and comments are read the way the HTML standard
// reads them, so a ">" inside a quoted attribute or an unusual comment ending does not hide text.
const NAMED = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', shy: '', lsqb: '[', rsqb: ']', lbrack: '[', rbrack: ']',
  hyphen: '-', dash: '-', minus: '-', colon: ':', period: '.', sol: '/', lowbar: '_', num: '#', zwj: '', zwnj: '', mdash: '\u2014', copy: '\u00a9', reg: '\u00ae' }
// Entities a browser decodes without the closing semicolon, even before more letters (the legacy set, the ones that
// matter here). An unknown name such as "&shyding;" is read as its longest legacy prefix plus the rest, as browsers do.
const LEGACY = ['shy', 'nbsp', 'amp', 'lt', 'gt', 'quot', 'copy', 'reg']
// Numeric references are decoded with or without the closing semicolon, as browsers do (128 to 159 as Windows-1252
// for the dash: 151 is an em dash).
export const decode = text => text.replace(/&#(x[0-9a-f]+|[0-9]+);?|&([a-z][a-z0-9]*)(;?)/gi, (e, num, name, semi) => {
  if (num) { const code = num[0] === 'x' || num[0] === 'X' ? parseInt(num.slice(1), 16) : parseInt(num, 10); return code === 0x97 ? '\u2014' : code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : ' ' }
  const key = name.toLowerCase()
  if (semi && key in NAMED) return NAMED[key]
  const prefix = LEGACY.filter(l => key.startsWith(l)).sort((a, b) => b.length - a.length)[0]
  if (prefix) return NAMED[prefix] + name.slice(prefix.length) + semi
  return semi ? ' ' : e
})
// Every default-ignorable code point (format characters, variation selectors, fillers and the rest) and NUL: a browser
// draws none of them, so none may split a word the guard looks for.
const INVISIBLE = /[\p{Default_Ignorable_Code_Point}\u0000]/gu
const HAS_INVISIBLE = /[\p{Default_Ignorable_Code_Point}\u0000]/u
// Comments as the HTML standard ends them: "<!-->" and "<!--->" are whole comments, "--!>" also closes one, an
// unclosed one runs to the end. Bogus comments ("<!x>", "<?x>") end at the first ">".
const COMMENTS = /<!--(?:-?>|[\s\S]*?(?:--!?>|$))|<[!?](?!--)[^>]*>/g
export const stripComments = html => html.replace(COMMENTS, '')

// Start and end tags as the HTML standard tokenizes them: a name, then attributes whose values may be double-quoted,
// single-quoted (so ">" inside does not end the tag) or unquoted (an apostrophe inside is part of the value).
export function tags (html) {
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
        else { while (i < html.length && !/[\s>]/.test(html[i])) value += html[i++] }
      }
      attrs.push({ name: name.toLowerCase(), raw: value, value: decode(value).replace(INVISIBLE, '').trim() })
    }
    out.push({ start: m.index, end: Math.min(i + 1, html.length), close: m[1] === '/', name: m[2].toLowerCase(), attrs })
    re.lastIndex = i
  }
  return { html, tags: out }
}
const attr = (tag, name) => tag.attrs.find(a => a.name === name || a.name.endsWith(`:${name}`))
// Attribute values as a browser reads them, in any quoting; a prefix such as xlink: is allowed before the name.
export function attributeValues (html, names) {
  const out = []
  for (const tag of tags(html).tags) for (const a of tag.attrs) {
    const bare = a.name.replace(/^[a-z-]+:/, '')
    if (names.includes(bare)) out.push({ name: bare, value: a.value, tag: tag.name })
  }
  return out
}
const classTokens = html => attributeValues(html, ['class']).flatMap(a => a.value.split(/\s+/))
// The text with every tag taken out, entities decoded and invisible characters dropped (white space kept).
export const textOf = html => { const t = tags(html); let out = ''; let at = 0; for (const g of t.tags) { out += t.html.slice(at, g.start); at = g.end } return decode(out + t.html.slice(at)).replace(INVISIBLE, '') }

export function flatten (text) {
  return textOf(text).replace(/\s+/g, '')
}

const DRAFT_NOTE = /Draft\s*for\s*review/i
export function draftLeaks (files) {
  const problems = []
  for (const [name, text] of Object.entries(files)) {
    // As written, decoded with markup kept (attributes), and flattened (text split by tags).
    const decoded = decode(text).replace(INVISIBLE, '')
    const forms = [text, decoded, decode(stripComments(text)).replace(INVISIBLE, ''), flatten(text)]
    const any = re => forms.some(f => re.test(f))
    if (any(/pending/i)) problems.push(`${name}: a pending marker`)
    if (any(/LAB_HOST|lab-host\.invalid/i)) problems.push(`${name}: the lab placeholder host`)
    if (classTokens(text).some(c => c === 'mk' || c === 'draft')) problems.push(`${name}: draft styling`)
    if (any(DRAFT_NOTE)) problems.push(`${name}: the draft note`)
    if (any(/0x0+(?![0-9a-z])/i)) problems.push(`${name}: an all-zero address or pool ID`)
    if (/\.(json|webmanifest)$/.test(name) && /\bnull\b/.test(text)) problems.push(`${name}: a null fact`)
  }
  return problems
}

// Production lab settings from a JSON or JSONC file. Throws if any value is missing or malformed.
export function readLabValues (text, env) {
  const parsed = JSON.parse(text.replace(/^\s*\/\/.*$/gm, ''))
  if (!env && parsed.env) throw new Error(`the lab values have environments (${Object.keys(parsed.env).join(', ')}): choose one with --env`)
  for (const key of ['LAB_CHAIN_ID', 'TOKEN_ADDRESS', 'TOKEN_DECIMALS', 'LAB_ORIGIN']) {
    if ((text.match(new RegExp(`"${key}"\\s*:`, 'g')) ?? []).length > (env ? 2 : 1)) throw new Error(`lab value ${key} is given more than once`)
  }
  const vars = env ? parsed?.env?.[env]?.vars : (parsed.vars ?? parsed)
  if (!vars || typeof vars !== 'object') throw new Error(env ? `no env.${env}.vars in the lab values` : 'no lab values')
  const out = {}
  for (const key of ['LAB_CHAIN_ID', 'TOKEN_ADDRESS', 'TOKEN_DECIMALS', 'LAB_ORIGIN']) {
    if (typeof vars[key] !== 'string' || vars[key].trim() === '') throw new Error(`lab value ${key} is missing or empty`)
    out[key] = vars[key]
  }
  if (!/^[1-9][0-9]*$/.test(out.LAB_CHAIN_ID)) throw new Error('LAB_CHAIN_ID is not a positive integer')
  if (!/^(0|[1-9][0-9]?)$/.test(out.TOKEN_DECIMALS)) throw new Error('TOKEN_DECIMALS is not an integer from 0 to 99')
  if (!/^https:\/\/([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$/.test(out.LAB_ORIGIN)) throw new Error('LAB_ORIGIN is not an https origin without a path')
  // The scheduled cleanup the privacy page relies on ("whether or not anyone uses the lab").
  const triggers = (env ? parsed?.env?.[env]?.triggers : undefined) ?? parsed.triggers
  out.crons = Array.isArray(triggers?.crons) ? triggers.crons.filter(c => typeof c === 'string' && c.trim() !== '') : []
  return out
}

// Compares the served token facts and lab links with the lab's production settings. Returns a list of problems.
// Rules on the token facts themselves, needing no lab settings. The test suite runs them whenever token.json is served.
export function factProblems (facts) {
  const problems = []
  const keys = Object.keys(facts)
  if (keys.join() !== FACT_KEYS.join()) problems.push(`token.json fields are ${keys.join(', ')}, expected ${FACT_KEYS.join(', ')}`)
  for (const key of FACT_KEYS) if (facts[key] === null || facts[key] === undefined) problems.push(`token.json ${key} is missing or null`)
  if (facts.network !== 'Robinhood Chain') problems.push('token.json network is not "Robinhood Chain"')
  if (facts.chainId !== MAINNET_CHAIN_ID) problems.push(`token.json chain ID ${facts.chainId} is not the main network, ${MAINNET_CHAIN_ID}`)
  if (!Number.isSafeInteger(facts.decimals) || facts.decimals < 0 || facts.decimals > 36) problems.push('token.json decimals is not an integer from 0 to 36')
  if (typeof facts.address !== 'string' || !ADDRESS.test(facts.address)) problems.push('token.json address is not an address')
  else {
    if (ALL_ZERO.test(facts.address)) problems.push('token.json address is all zeros')
    if (toChecksumAddress(facts.address) !== facts.address) problems.push('token.json address is not in EIP-55 checksum form')
  }
  if (typeof facts.poolId !== 'string' || !POOL_ID.test(facts.poolId) || ALL_ZERO.test(facts.poolId)) problems.push('token.json poolId is not a 32-byte pool ID')
  if (facts.page !== 'https://tenorlock.com/token') problems.push('token.json page is not https://tenorlock.com/token')
  if (typeof facts.checkedOn !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(facts.checkedOn) || !realDate(facts.checkedOn)) problems.push('token.json checkedOn is not a real YYYY-MM-DD date')
  return problems
}

// Every same-origin reference on a served page must reach a served file. References are read in any quoting,
// entity-decoded, from href, src, srcset, action, formaction, data, poster and meta refresh, and resolved against
// the page's own address (index.html is served at /, x.html at /x, d/index.html at /d), so relative paths such as
// "faq", "./faq" and "../x" are checked too. Extensionless paths serve x.html or x/index.html.
// The URL in a meta refresh content value, parsed as the HTML standard does: a delay of digits and dots, then
// optionally ";" or "," and white space, an optional "url=", and the URL, optionally quoted. A bare delay has no URL.
export function refreshUrl (content) {
  const m = /^[\s]*[0-9.]+[\s]*(?:[;,][\s]*)?(.*)$/s.exec(content)
  if (!m) return null
  let url = m[1].replace(/^url[\s]*=[\s]*/i, '')
  if (/^["']/.test(url)) { const q = url[0]; url = url.slice(1); const end = url.indexOf(q); if (end >= 0) url = url.slice(0, end) }
  url = url.trim()
  return url || null
}
const ORIGIN = 'https://tenorlock.com'
const pageUrl = name => `${ORIGIN}/${name.replace(/(^|\/)index\.html?$/, '$1').replace(/\.html?$/, '')}`
// The references a served file makes: links and sources on pages (any quoting, entity-decoded), meta refresh URLs,
// redirect targets in _redirects and the Refresh and Link header values in _headers.
export function references (name, text) {
  const refs = []
  if (name === '_redirects') {
    for (const line of text.split(/\r?\n/)) { const f = line.trim().split(/\s+/); if (f[0] && !f[0].startsWith('#') && f[1]) refs.push(f[1]) }
    return refs
  }
  if (name === '_headers') {
    for (const line of text.split(/\r?\n/)) {
      const m = /^\s+([A-Za-z-]+)\s*:\s*(.*)$/.exec(line)
      if (!m) continue
      if (/^refresh$/i.test(m[1])) { const url = refreshUrl(m[2]); if (url) refs.push(url) }
      if (/^link$/i.test(m[1])) for (const [, url] of m[2].matchAll(/<([^>]*)>/g)) refs.push(url.trim())
    }
    return refs
  }
  if (!/\.html?$/.test(name)) return refs
  const { tags: all } = tags(text)
  for (const tag of all) {
    if (tag.close) continue
    for (const a of tag.attrs) {
      const bare = a.name.replace(/^[a-z-]+:/, '')
      if (bare === 'srcset' || bare === 'imagesrcset') refs.push(...a.value.split(',').map(c => c.trim().split(/\s+/)[0]).filter(Boolean))
      else if (['href', 'src', 'action', 'formaction', 'data', 'poster'].includes(bare)) refs.push(a.value)
    }
    if (tag.name === 'meta' && attr(tag, 'http-equiv')?.value.toLowerCase() === 'refresh') { const url = refreshUrl(attr(tag, 'content')?.value ?? ''); if (url) refs.push(url) }
  }
  return refs
}

export function brokenLocalLinks (files, names = Object.keys(files)) {
  const served = new Set(names)
  const problems = []
  for (const [name, text] of Object.entries(files)) {
    const base = /\.html?$/.test(name) ? pageUrl(name) : `${ORIGIN}/`
    for (const ref of references(name, text)) {
      let url
      try { url = new URL(ref, base) } catch { problems.push(`${name}: reference ${ref} cannot be resolved`); continue }
      if (url.origin !== ORIGIN || ref.startsWith('#')) continue
      let path
      try { path = decodeURIComponent(url.pathname) } catch { problems.push(`${name}: reference ${ref} is malformed`); continue }
      const target = path === '/' ? 'index.html' : path.slice(1).replace(/\/$/, '')
      const candidates = /\.[a-z0-9]+$/i.test(target) ? [target] : [`${target}.html`, `${target}/index.html`]
      if (!candidates.some(c => served.has(c))) problems.push(`${name}: link ${ref} reaches no served file`)
    }
  }
  return problems
}

// Absolute or protocol-relative addresses in any served text file: only the lab origin (when known), this site,
// the SVG namespace and Cloudflare's notices are allowed.
export function foreignLinks (files, labLink = null) {
  const problems = []
  const allowed = url => url === labLink || /^https:\/\/tenorlock\.com\/(og\.png|token)?$/.test(url) || url === 'http://www.w3.org/2000/svg' ||
    /^https:\/\/www\.cloudflare\.com\/[a-z0-9/._-]*$/.test(url)
  for (const [name, text] of Object.entries(files)) {
    for (const [url] of decode(text).matchAll(/\b[a-z][a-z0-9+.-]*:\/\/[^\s"'<>()\\]+|(?<![:\w])\/\/[a-z0-9.-]+\.[a-z]{2,}[^\s"'<>()\\]*/gi)) {
      if (!allowed(url)) problems.push(`${name}: link ${url} is not ${labLink ? `the lab origin ${labLink} or ` : ''}an allowed address`)
    }
  }
  return problems
}

// Publication rules shared with the test suite (one source of truth): the deploy gate refuses what the tests refuse.

// An em dash (or the two- and three-em dashes) as a character, an HTML reference with or without ';' (151 is the
// legacy Windows-1252 code browsers map to it), a CSS escape or a JavaScript escape. Checked in every served text file.
export const EM_DASH = /[\u2014\u2e3a\u2e3b]|&mdash;?|&#0*(?:8212|151|11834|11835)(?![0-9])|&#x0*(?:2014|97|2e3a|2e3b)(?![0-9a-f])|\\0*(?:2014|2e3a|2e3b)(?![0-9a-f])|\\u(?:2014|2e3a|2e3b)|\\u\{0*(?:2014|2e3a|2e3b)\}/i
export function emDashProblems (files) {
  return Object.entries(files).filter(([name, text]) => !BINARY.test(name) && EM_DASH.test(text)).map(([name]) => `${name}: an em dash`)
}

// Home and 404: the footer link list, exactly this one, is there exactly when the holder pages are, just before the
// copyright line. With it cut out, nothing on the page may reach a holder page or the lab, or name the token.
export const FOOTER_LIST = /<ul class="links" aria-label="More">\n<li><a href="(https:\/\/[a-z0-9-]+(?:\.[a-z0-9-]+)+\/)">Scenario lab<\/a><\/li>\n<li><a href="\/token">Holder token<\/a><\/li>\n<li><a href="\/privacy">Privacy<\/a><\/li>\n<li><a href="\/terms">Terms<\/a><\/li>\n<\/ul>\n(?=<p>© 2026 TENORLOCK<\/p>)/
const HOLDER_PATH = /^\/(token|token\.json|privacy|terms|holder)(\/|$)/
const TOKEN_WORDS = /\btokens?\b|\bairdrop|\bpresale|\binvest|waitlist|sign up|connect (your )?wallet/i
const TOKEN_JOINED = /token|airdrop|presale|invest|waitlist|signup|connect(your)?wallet/i
export function homePageProblems (files, released, labOrigin = null) {
  const problems = []
  for (const page of ['index.html', '404.html']) {
    const full = files[page]
    if (full === undefined) continue
    const list = FOOTER_LIST.exec(full)
    const html = list ? full.replace(list[0], '') : full
    if (Boolean(list) !== released) problems.push(`${page}: ${released ? 'the footer link list is missing or not exactly as released' : 'the footer link list is there before the holder pages are'}`)
    if (list && full.indexOf(list[0]) < full.indexOf('<footer')) problems.push(`${page}: the footer link list is not in the footer`)
    if (list && labOrigin && list[1] !== `${labOrigin}/`) problems.push(`${page}: the footer lab link ${list[1]} is not ${labOrigin}/`)
    if (/class\s*=\s*["']?[^"'>]*\blinks\b|Holder token|Scenario lab/i.test(textOf(html)) || classTokens(html).includes('links')) problems.push(`${page}: part of the footer link list outside its one exact place`)
    for (const ref of references(page, html)) {
      let url
      try { url = new URL(ref, pageUrl(page)) } catch { problems.push(`${page}: reference ${ref} cannot be resolved`); continue }
      let path = url.pathname
      try { path = decodeURIComponent(path) } catch {}
      path = path.toLowerCase().replace(/\/+$/, '').replace(/(\/index)?\.html?$/, '')
      if (url.origin === ORIGIN && HOLDER_PATH.test(path)) problems.push(`${page}: holder link ${ref} outside the footer list`)
      if (list && url.origin === new URL(list[1]).origin) problems.push(`${page}: lab link ${ref} outside the footer list`)
    }
    const words = textOf(html).replace(/\s+/g, ' ').replace('© 2026 TENORLOCK', '')
    if (TOKEN_WORDS.test(words) || TOKEN_JOINED.test(flatten(html).replace('©2026TENORLOCK', ''))) problems.push(`${page}: names the token or a sale outside the footer list`)
  }
  return problems
}

// Wherever a paragraph or list item says passes or the holder features end "at once", the open-page qualifier must
// follow, in the same element, after the last such statement.
export const OPEN_PAGE = 'A page you already have open can keep showing the views it has loaded until you reload it.'
const ENDS_AT_ONCE = s => /\bat once\b/i.test(s) && /\b(stop|stops|end|ends|ended|off)\b/i.test(s) && /\b(pass|passes|holder features?|them)\b/i.test(s)
export function qualifierProblems (files) {
  const problems = []
  let statements = 0
  for (const [name, text] of Object.entries(files)) {
    if (!/\.html?$/.test(name)) continue
    const src = stripComments(text)
    for (const m of src.matchAll(/<(p|li)\b(?:[^>"']|"[^"]*"|'[^']*')*>([\s\S]*?)<\/\1>/gi)) {
      const words = textOf(m[2]).replace(/\s+/g, ' ').trim()
      const sentences = words.split(/(?<=[.!?])\s+/)
      let last = -1
      sentences.forEach((sentence, k) => { if (ENDS_AT_ONCE(sentence)) { last = k; statements++ } })
      if (last >= 0 && !sentences.slice(last + 1).join(' ').startsWith(OPEN_PAGE)) problems.push(`${name}: "${sentences[last]}" is not followed by the open-page qualifier`)
    }
  }
  return { problems, statements }
}

// The holder token content. While none is served, the site is the plain holding page and needs no lab settings.
// By name (token, privacy, terms or holder, in any case, as a page, a folder index, token.json or with no extension)
// and by content (any element carrying a data-fact).
const SETTINGS = new Set(['_headers', '_redirects'])
export const holderPages = (names, files = {}) => names.filter(n => !SETTINGS.has(n) && (
  /(^|\/)(token|privacy|terms|holder)(\.[a-z0-9]+|\/index\.[a-z0-9]+)?$/i.test(n) ||
  (files[n] !== undefined && /\.(x?html?|svg|xml)$/i.test(n) && factElements(files[n]).length > 0)))

// The check for a served folder without holder token pages: no draft content, no broken local reference, no foreign address.
export function checkHoldingPage (files, names = Object.keys(files)) {
  const problems = [...draftLeaks(files), ...brokenLocalLinks(files, names), ...foreignLinks(files), ...emDashProblems(files),
    ...homePageProblems(files, false), ...qualifierProblems(files).problems]
  for (const page of holderPages(names, files)) problems.push(`${page} is served, so the lab values are required`)
  return problems
}

// Every element carrying data-fact, in any quoting and attribute order, with its text as shown (markup removed,
// entities decoded, white space collapsed). Nested elements of the same name are matched to the right closing tag.
export function factElements (html) {
  const { html: src, tags: all } = tags(html)
  const out = []
  all.forEach((tag, k) => {
    const key = tag.close ? undefined : attr(tag, 'data-fact')?.value
    if (key === undefined) return
    let depth = 1, end = -1
    for (let n = k + 1; n < all.length && depth > 0; n++) {
      if (all[n].name !== tag.name) continue
      depth += all[n].close ? -1 : 1
      if (depth === 0) end = all[n].start
    }
    const inner = end < 0 ? null : src.slice(tag.end, end)
    let text = null, invisible = false
    if (inner !== null) {
      const t = tags(inner); let raw = ''; let at = 0
      for (const g of t.tags) { raw += t.html.slice(at, g.start); at = g.end }
      raw = decode(raw + t.html.slice(at))
      invisible = HAS_INVISIBLE.test(raw)
      text = raw.replace(/\s+/g, ' ').trim()
    }
    out.push({ key, id: attr(tag, 'id')?.value, text, invisible })
  })
  return out
}
const ids = (html, id) => tags(html).tags.filter(t => !t.close && attr(t, 'id')?.value === id).length

export function checkRelease (files, lab, names = Object.keys(files)) {
  const problems = [...draftLeaks(files), ...brokenLocalLinks(files, names), ...emDashProblems(files),
    ...homePageProblems(files, true, lab.LAB_ORIGIN), ...qualifierProblems(files).problems]
  if (lab.LAB_CHAIN_ID !== String(MAINNET_CHAIN_ID)) problems.push(`LAB_CHAIN_ID ${lab.LAB_CHAIN_ID} is not the main network, ${MAINNET_CHAIN_ID}`)
  const raw = files['token.json']
  if (raw === undefined) return [...problems, 'token.json is not in the served folder']
  let facts
  try { facts = JSON.parse(raw) } catch { return [...problems, 'token.json does not parse'] }
  problems.push(...factProblems(facts))
  if (String(facts.chainId) !== lab.LAB_CHAIN_ID) problems.push(`chain ID ${facts.chainId} differs from LAB_CHAIN_ID ${lab.LAB_CHAIN_ID}`)
  if (String(facts.decimals) !== lab.TOKEN_DECIMALS) problems.push(`decimals ${facts.decimals} differ from TOKEN_DECIMALS ${lab.TOKEN_DECIMALS}`)
  if (facts.address !== lab.TOKEN_ADDRESS) problems.push(`token.json address differs from TOKEN_ADDRESS ${lab.TOKEN_ADDRESS}`)
  const host = lab.LAB_ORIGIN.slice('https://'.length)
  const expected = { ...Object.fromEntries(['network', 'chainId', 'address', 'decimals', 'poolId', 'checkedOn'].map(k => [k, String(facts[k])])), labHost: host }
  const pageName = ['token.html', 'token.htm', 'token/index.html', 'token/index.htm'].find(n => files[n] !== undefined)
  if (pageName === undefined) problems.push('token.html is not in the served folder')
  else {
    const page = files[pageName]
    const shown = factElements(page)
    for (const key of ['network', 'chainId', 'address', 'decimals', 'poolId', 'checkedOn']) if (!shown.some(f => f.key === key)) problems.push(`${pageName} does not show ${key}`)
    if (ids(page, 'addr') !== 1) problems.push(`${pageName} must have exactly one element with id="addr"`)
    if (!shown.some(f => f.key === 'address' && f.id === 'addr')) problems.push(`${pageName}: the id="addr" element the copy button reads is not the data-fact="address" element`)
  }
  if (names.some(n => /(^|\/)privacy(\.html?|\/index\.html?)$/.test(n)) && !(lab.crons ?? []).includes(HOURLY_CLEANUP)) problems.push(`privacy.html promises an hourly cleanup, but the lab settings have no "${HOURLY_CLEANUP}" cron trigger`)
  // Every fact shown on any served page must equal the released value.
  for (const [name, text] of Object.entries(files)) {
    if (!/\.html?$/.test(name)) continue
    for (const f of factElements(text)) {
      if (f.invisible) problems.push(`${name}: ${f.key} contains invisible characters`)
      if (!(f.key in expected)) problems.push(`${name}: unknown fact ${f.key}`)
      else if (f.text !== expected[f.key]) problems.push(`${name}: ${f.key === 'labHost' ? `lab address ${f.text} is not ${host}` : `${f.key} ${f.text} differs from token.json`}`)
    }
  }
  // Any other contract address written anywhere, and any copy button aimed at something but the address.
  for (const [name, text] of Object.entries(files)) {
    const found = new Set([text, flatten(text)].flatMap(f => [...f.matchAll(/(?<![0-9a-z])0x[0-9a-f]{40}(?![0-9a-z])/gi)].map(m => m[0])))
    for (const f of found) if (f !== lab.TOKEN_ADDRESS) problems.push(`${name}: address ${f} is not the token address`)
    if (/\.html?$/.test(name)) for (const v of attributeValues(text, ['data-copy'])) if (v.value !== 'addr') problems.push(`${name}: a copy button copies #${v.value}, not the address`)
  }
  problems.push(...foreignLinks(files, `${lab.LAB_ORIGIN}/`))
  return problems
}

// _headers and _redirects are Cloudflare settings, not assets: not served, but scanned (drafts guard, addresses and
// the references they make). Files wrangler would treat specially are refused outright: .assetsignore (its rules
// differ from any reading here, and this site needs none), _worker.js and _routes.json (served or acted on).
const REFUSED = ['.assetsignore', '_worker.js', '_routes.json']
export function servedFolderProblems (dir) {
  const problems = []
  const walk = d => { for (const f of readdirSync(d)) {
    const p = join(d, f)
    const rel = relative(dir, p).split('\\').join('/')
    if (f === '.wrangler') { problems.push(`${rel} is in the served folder: wrangler's working files (run wrangler from coming-soon/, not from inside the served folder, and delete it)`); continue }
    if (statSync(p).isDirectory()) { if (f === '_worker.js') problems.push(`${rel} is a _worker.js folder, which wrangler deploys as code`); walk(p) } else if (REFUSED.includes(f)) problems.push(`${rel} is in the served folder; this site must not have one`)
  } }
  walk(dir)
  return problems
}
export function servedNames (dir) {
  const out = []
  const walk = d => { for (const f of readdirSync(d)) { const p = join(d, f); if (statSync(p).isDirectory()) walk(p); else out.push(relative(dir, p).split('\\').join('/')) } }
  walk(dir)
  return out.filter(n => !SETTINGS.has(n))
}

// Every served file's content (text as UTF-8, other types as Latin-1, so the drafts guard reads every type), plus
// the settings files _headers and _redirects for scanning.
const BINARY = /\.(png|jpe?g|gif|webp|avif|ico|woff2?|ttf|otf|pdf|zip|gz|br|wasm|mp4|webm|mp3)$/i
export function servedFiles (dir, names = servedNames(dir)) {
  const out = Object.fromEntries(names.map(n => [n, readFileSync(join(dir, n), BINARY.test(n) ? 'latin1' : 'utf8')]))
  for (const n of SETTINGS) if (existsSync(join(dir, n))) out[n] = readFileSync(join(dir, n), 'utf8')
  return out
}

// The wrangler command that started this check (through the build command) must be one of these exact shapes, so
// what is deployed is always the folder checked here, with this config. Anything else is refused: any positional
// argument, grouped short flags, --env or -e, --assets, --site, -c or --config in any form, and every other option.
//   wrangler deploy [--dry-run] [--message <text>]
//   wrangler versions upload [--message <text>]
//   wrangler dev [--local] [--port <n>] [--ip <address>]
export function wranglerCommandProblems (args) {
  const refuse = why => [`wrangler ${args.join(' ')}: ${why}; only "wrangler deploy [--dry-run] [--message <text>]", "wrangler versions upload [--message <text>]" and "wrangler dev [--local] [--port <n>] [--ip <address>]" are allowed`]
  let rest, allowed
  if (args[0] === 'deploy') { rest = args.slice(1); allowed = { '--dry-run': false, '--message': true } }
  else if (args[0] === 'versions' && args[1] === 'upload') { rest = args.slice(2); allowed = { '--message': true } }
  else if (args[0] === 'dev') { rest = args.slice(1); allowed = { '--local': false, '--port': true, '--ip': true } }
  else return refuse(args.length ? `"${args[0]}" is not an allowed command` : 'no command')
  const seen = new Set()
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i]
    const eq = a.startsWith('--') ? a.indexOf('=') : -1
    const flag = eq > 0 ? a.slice(0, eq) : a
    if (!(flag in allowed)) return refuse(a.startsWith('-') ? `option ${flag} is not allowed` : `positional argument "${a}" is not allowed`)
    if (seen.has(flag)) return refuse(`option ${flag} is given twice`)
    seen.add(flag)
    if (allowed[flag]) {
      const value = eq > 0 ? a.slice(eq + 1) : rest[++i]
      if (value === undefined) return refuse(`option ${flag} needs a value`)
      if (flag === '--port' && !/^[0-9]{1,5}$/.test(value)) return refuse('--port takes a number')
      if (flag === '--ip' && !/^[0-9a-f.:]+$|^localhost$/i.test(value)) return refuse('--ip takes an address')
    } else if (eq > 0) return refuse(`option ${flag} takes no value`)
  }
  return []
}
// A wrangler process: its program (argv[0]) is wrangler, or it is node running wrangler's script (the first argument
// after node's own options). Words later on the command line, such as a --message text, never count.
const WRANGLER = /(^|[\\/])(wrangler(\.[cm]?js)?|wrangler-dist[\\/]cli\.js)$/
const NODE = /(^|[\\/])node(\.exe)?$/i
const wranglerStart = argv => {
  if (WRANGLER.test(argv[0] ?? '')) return 1
  if (!NODE.test(argv[0] ?? '')) return -1
  let i = 1
  while (i < argv.length && argv[i].startsWith('-')) i++
  return WRANGLER.test(argv[i] ?? '') ? i + 1 : -1
}
// The command line of each ancestor process, nearest first, from Linux /proc (exact arguments, so a --message with
// spaces reads as one). Throws if it cannot be read.
function ancestors () {
  const out = []
  let pid = process.ppid
  for (let n = 0; n < 32 && pid > 1; n++) {
    let ppid, argv
    if (!existsSync(`/proc/${pid}/cmdline`)) throw new Error('no /proc process information')
    argv = readFileSync(`/proc/${pid}/cmdline`, 'utf8').split('\0').filter(Boolean)
    const stat = readFileSync(`/proc/${pid}/stat`, 'utf8')
    ppid = Number(stat.slice(stat.lastIndexOf(')') + 2).split(' ')[1])
    out.push(argv)
    pid = ppid
  }
  return out
}
// The arguments of the nearest wrangler process above this one, or null when the check was not started by wrangler.
export function wranglerArgs (chain) {
  for (const argv of chain) {
    const i = wranglerStart(argv)
    if (i >= 0) return argv.slice(i)
  }
  return null
}

const CONFIG_PATH = () => fileURLToPath(new URL('../wrangler.jsonc', import.meta.url))
const readConfig = () => JSON.parse(readFileSync(CONFIG_PATH(), 'utf8').replace(/^\s*\/\/.*$/gm, ''))
// The folder this site's wrangler.jsonc deploys, resolved from the config next to this script.
function assetsFolder (config = readConfig()) {
  const dir = config?.assets?.directory
  if (typeof dir !== 'string' || !dir) throw new Error('wrangler.jsonc has no assets.directory')
  return resolve(dirname(CONFIG_PATH()), dir)
}
// Folders from start up to the repository root (the nearest folder holding .git), or the file system root.
const upToRepo = start => { const out = []; let d = resolve(start); for (;;) { out.push(d); if (existsSync(join(d, '.git'))) break; const up = dirname(d); if (up === d) break; d = up } return out }
// Anything that would make wrangler read another config or another environment than this wrangler.jsonc: a
// wrangler.json or wrangler.toml where wrangler looks (this folder and its parents, and the folder wrangler started
// in and its parents, up to the repository root), a .wrangler/deploy/config.json redirect, an "env" block, or
// CLOUDFLARE_ENV.
export function configProblems ({ siteDir = dirname(CONFIG_PATH()), cwd = process.cwd(), config = readConfig(), environment = process.env, assetsDir = null } = {}) {
  const problems = []
  const inside = (child, parent) => { const r = relative(parent, child); return r === '' || (!r.startsWith('..') && !isAbsolute(r)) }
  // Started inside the served folder, wrangler writes its working files (.wrangler/tmp) there before listing the
  // assets, and would upload them.
  const assets = assetsDir ?? (() => { try { return assetsFolder(config) } catch { return null } })()
  if (assets && inside(resolve(cwd), assets)) problems.push('wrangler was started inside the served folder; run wrangler from coming-soon/, not from inside public/')
  // A second config between the start folder and this site would be the one wrangler reads.
  if (inside(resolve(cwd), siteDir)) {
    for (let d = resolve(cwd); d !== resolve(siteDir); d = dirname(d)) {
      // (wrangler.json and wrangler.toml are reported by the walk below)
      if (existsSync(join(d, 'wrangler.jsonc'))) problems.push(`${join(d, 'wrangler.jsonc')} exists; wrangler started in ${resolve(cwd)} would read it instead of coming-soon/wrangler.jsonc`)
    }
  }
  const dirs = new Set([...upToRepo(siteDir), ...(resolve(cwd).startsWith(upToRepo(siteDir).at(-1)) ? upToRepo(cwd) : [])])
  for (const d of dirs) {
    for (const f of ['wrangler.json', 'wrangler.toml']) if (existsSync(join(d, f))) problems.push(`${join(d, f)} exists; wrangler could read it instead of coming-soon/wrangler.jsonc`)
    if (existsSync(join(d, '.wrangler', 'deploy', 'config.json'))) problems.push(`${join(d, '.wrangler', 'deploy', 'config.json')} exists; it redirects wrangler to another config`)
  }
  if (config && Object.prototype.hasOwnProperty.call(config, 'env')) problems.push('wrangler.jsonc has an "env" block; environments could deploy other settings or assets')
  if (environment.CLOUDFLARE_ENV) problems.push(`CLOUDFLARE_ENV is set (${environment.CLOUDFLARE_ENV}); environments are not allowed`)
  return problems
}

// Runs before every deploy (the build command in wrangler.jsonc and the npm deploy scripts). It checks the folder
// wrangler.jsonc deploys. Lab values come from --lab-values <file> or LAB_VALUES_FILE (LAB_VALUES_ENV for --env).
// Without them it passes only while no holder token content is served. Through wrangler, only LAB_VALUES_FILE reaches
// it: wrangler does not pass its own arguments to the build command.
export function main (argv) {
  const arg = name => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : undefined }
  const file = arg('--lab-values') ?? process.env.LAB_VALUES_FILE
  const env = arg('--env') ?? process.env.LAB_VALUES_ENV
  const fail = lines => { for (const l of lines) console.error(`release check: ${l}`); console.error('release check: FAILED, do not deploy'); process.exit(1) }
  // Started by wrangler (its build command sets WRANGLER_COMMAND, or a wrangler process is an ancestor): refuse
  // options that would deploy something other than the folder checked here.
  // Deploys are supported from Linux only: elsewhere the exact wrangler command line cannot be read (ps joins the
  // arguments with spaces), so a run started by wrangler is refused rather than guessed at.
  if (process.platform !== 'linux') {
    let parent = ''
    try { parent = execFileSync('ps', ['-o', 'args=', '-p', String(process.ppid)], { encoding: 'utf8' }) + execFileSync('ps', ['-o', 'args=', '-p', execFileSync('ps', ['-o', 'ppid=', '-p', String(process.ppid)], { encoding: 'utf8' }).trim()], { encoding: 'utf8' }) } catch {}
    if (process.env.WRANGLER_COMMAND || /wrangler/.test(parent)) fail([`unsupported platform (${process.platform}) for a run started by wrangler; deploy from Linux`])
  }
  let args = null
  try { args = wranglerArgs(ancestors()) } catch (e) { if (process.env.WRANGLER_COMMAND) fail([`cannot read the wrangler command line to rule out overrides: ${e.message}`]) }
  if (process.env.WRANGLER_COMMAND && args === null) fail(['started by wrangler, but its command line cannot be found to rule out overrides'])
  if (args) { const bad = wranglerCommandProblems(args); if (bad.length) fail(bad) }
  let config
  try { config = readConfig() } catch (e) { fail([`cannot read wrangler.jsonc: ${e.message}`]) }
  const setup = configProblems({ config })
  if (setup.length) fail(setup)
  let dir, files, names
  try { dir = assetsFolder(config); const refused = servedFolderProblems(dir); if (refused.length) fail(refused); names = servedNames(dir); files = servedFiles(dir, names) } catch (e) { fail([`cannot read the served folder: ${e.message}`]) }
  if (!file) {
    const pages = holderPages(names, files)
    if (pages.length) fail([`no lab values given (--lab-values <file> or LAB_VALUES_FILE), and holder token pages are served: ${pages.join(', ')}`])
    let problems
    try { problems = checkHoldingPage(files, names) } catch (e) { fail([`the check itself failed: ${e.message}`]) }
    if (problems.length) fail(problems)
    console.log('release check: passed (no holder token pages are served, so no lab values are needed)')
    return
  }
  if (!existsSync(file)) fail([`cannot read the lab values at ${file}`])
  let lab
  try { lab = readLabValues(readFileSync(file, 'utf8'), env) } catch (e) { fail([`cannot use the lab values: ${e.message}`]) }
  let problems
  try { problems = checkRelease(files, lab, names) } catch (e) { fail([`the check itself failed: ${e.message}`]) }
  if (problems.length) fail(problems)
  console.log('release check: passed')
}

const isEntry = () => { try { return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)) } catch { return false } }
if (process.argv[1] && isEntry()) main(process.argv.slice(2))
