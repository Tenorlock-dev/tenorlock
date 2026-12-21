// The release check and the drafts guard: the served folder never holds draft content, and token facts
// are compared with the scenario lab's production settings, failing closed.
// Run: node --test test/*.test.mjs (from coming-soon/)
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, writeFileSync, readFileSync, symlinkSync, cpSync, mkdirSync, rmSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { toChecksumAddress, draftLeaks, readLabValues, checkRelease, servedFiles, emDashProblems, homePageProblems, qualifierProblems, EM_DASH, OPEN_PAGE, servedNames, factProblems, brokenLocalLinks, refreshUrl, factElements, wranglerCommandProblems, wranglerArgs, decode, configProblems, servedFolderProblems, holderPages, references, checkHoldingPage, foreignLinks } from '../scripts/release-check.mjs'

const root = new URL('../', import.meta.url)
const jsonc = text => JSON.parse(text.replace(/^\s*\/\/.*$/gm, ''))
const script = fileURLToPath(new URL('scripts/release-check.mjs', root))
// Synthetic values only: published EIP-55 test vectors, not real token contracts.
const ADDRESS = '0x5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAed'
const POOL = '0x' + '1f'.repeat(32)
const LAB = { LAB_CHAIN_ID: '4663', TOKEN_ADDRESS: ADDRESS, TOKEN_DECIMALS: '18', LAB_ORIGIN: 'https://lab.example.test', crons: ['5 * * * *'] }
const VARS = { LAB_CHAIN_ID: '4663', TOKEN_ADDRESS: ADDRESS, TOKEN_DECIMALS: '18', LAB_ORIGIN: 'https://lab.example.test' }
const FACTS = { network: 'Robinhood Chain', chainId: 4663, address: ADDRESS, decimals: 18, poolId: POOL, page: 'https://tenorlock.com/token', checkedOn: '2027-01-15' }
const fact = (k, v) => `<span data-fact="${k}">${v}</span>`
const PAGE = `<p>${fact('network', 'Robinhood Chain')}, chain ID ${fact('chainId', 4663)}</p><span class="full" id="addr" data-fact="address">${ADDRESS}</span>` +
  `${fact('decimals', 18)}${fact('poolId', POOL)}${fact('checkedOn', '2027-01-15')}<a href="https://lab.example.test/">Open the scenario lab</a>`
// Released: the holder token page is served. Tests that read the real folders follow this, so the release change
// needs no test edits.
const RELEASED = ['public/token.html', 'public/token/index.html'].some(p => existsSync(new URL(p, root)))
// A copy of the site's check and config with a plain holding page as its served folder.
const holdingSite = dir => {
  const site = join(dir, 'site')
  cpSync(fileURLToPath(new URL('scripts/', root)), join(site, 'scripts'), { recursive: true })
  cpSync(fileURLToPath(new URL('wrangler.jsonc', root)), join(site, 'wrangler.jsonc'))
  mkdirSync(join(site, 'public', 'assets'), { recursive: true })
  writeFileSync(join(site, 'public', 'index.html'), '<!doctype html><title>TENORLOCK</title><link rel="stylesheet" href="/assets/site.css"><a href="/">Home</a>')
  writeFileSync(join(site, 'public', 'assets', 'site.css'), 'body { margin: 0 }')
  return { site, copy: join(site, 'scripts', 'release-check.mjs') }
}
const LIST = '<ul class="links" aria-label="More">\n<li><a href="https://lab.example.test/">Scenario lab</a></li>\n<li><a href="/token">Holder token</a></li>\n<li><a href="/privacy">Privacy</a></li>\n<li><a href="/terms">Terms</a></li>\n</ul>\n'
const HOME = `<!doctype html><title>TENORLOCK</title><main><h1>Plan</h1></main><footer class="site-footer">\n<div class="w">\n${LIST}<p>© 2026 TENORLOCK</p>\n</div></footer>`
const good = (over = {}) => ({ 'token.json': JSON.stringify({ ...FACTS, ...over }), 'token.html': PAGE, 'index.html': HOME, 'privacy.html': '<p>Privacy.</p>', 'terms.html': '<p>Terms.</p>' })

test('EIP-55: published vectors, and lower case is not the checksum form', () => {
  for (const a of ['0x5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAed', '0xfB6916095ca1df60bB79Ce92cE3Ea74c37c5d359',
    '0xdbF03B407c01E7cD3CBea99509d93f8DDDC8C6FB', '0xD1220A0cf47c7B9Be7A2E6BA89F429762e7b9aDb']) {
    assert.equal(toChecksumAddress(a.toLowerCase()), a)
  }
  assert.throws(() => toChecksumAddress('0x123'))
})

test('drafts guard: the served folder holds no draft content', () => {
  assert.deepEqual(draftLeaks(servedFiles(fileURLToPath(new URL('public/', root)))), [])
})

test('drafts guard: trips on each kind of draft content', () => {
  const cases = {
    'a.html': '<p>[legal review pending]</p>',
    'b.html': '<p>[fact pending: notice period]</p>',
    'c.html': '<p>[wording approval pending]</p>',
    'd.html': '<a href="https://lab-host.invalid/">lab</a>',
    'e.html': '<p class="draft">Draft</p>',
    'f.html': `<span>0x${'0'.repeat(40)}</span>`,
    'g.json': `{"poolId": "0x${'0'.repeat(64)}"}`,
    'h.json': '{"checkedOn": null}'
  }
  Object.assign(cases, {
    'i.html': '<p>&#91;fact pending&#93;</p>',
    'j.html': '<p>[fact\npending: x]</p>',
    'k.html': `<span>0x${'0'.repeat(20)}<wbr>${'0'.repeat(20)}</span>`,
    'l.html': `<span>0X${'0'.repeat(40)}</span>`,
    'm.json': '{"a": [null]}',
    'favicon.svg': '<svg><title>[legal review pending]</title></svg>',
    'n.webmanifest': '{"name": null}',
    'o.html': '<p>[legal review p&#101;nding]</p>',
    'p.html': '<p>[legal review p&#x65;nding]</p>',
    'q.html': '<a href="https://lab&#45;host.invalid/">lab</a>',
    'r.html': '<a href="https://lab&hyphen;host.invalid/">lab</a>',
    's.html': '<p>[legal review pen\u200bding]</p>',
    't.html': '<p>[legal review pen\u00adding]</p>',
    'u.html': '<p>[legal review pen\u2060ding]</p>',
    'v.html': '<p>[legal review pen\ufeffding]</p>',
    'w.html': '<p>[legal review pen&shy;ding]</p>',
    'x.html': `<span>0x${'0'.repeat(39)}&#48;</span>`,
    'y.json': '{"poolId": "0x0"}',
    'z.html': '<span>0x00</span>',
    'aa.html': '<p>[legal review p&#101nding]</p>',
    'ab.html': '<p>[legal review p&#x65nding]</p>',
    'ac.html': '<p>[legal review pen\u2061ding]</p>',
    'ad.html': '<p>[legal review pen\u200eding]</p>',
    'ae.html': '<p>[legal review pen\u034fding]</p>',
    'af.html': '<p>[legal review pen\u180eding]</p>',
    'ag.html': '<p>[legal review pen\u3164ding]</p>',
    'ah.html': '<p>[legal review pen\u{e0001}ding]</p>',
    'ai.html': '<p class="note  mk">x</p>',
    'aj.html': "<p class='draft'>x</p>",
    'ak.html': '<p class=mk>x</p>',
    'al.html': '<p class="\tlede\ndraft\t">x</p>',
    'am.html': '<p CLASS = "x mk">x</p>',
    // Every default-ignorable character, legacy entities without ';' and comments splitting a word.
    'an.html': '<p>[legal review pen&shyding]</p>',
    'ao.html': '<p>[legal review pen\ufe0fding]</p>',
    'ap.html': '<p>[legal review pen\u{e0100}ding]</p>',
    'aq.html': '<p>[legal review pen\u180bding]</p>',
    'ar.html': '<p>[legal review pen\u115fding]</p>',
    'as.html': '<p>[legal review pen\u1160ding]</p>',
    'at.html': '<p>[legal review pen\uffa0ding]</p>',
    'au.html': '<p>[legal review pen\u17b4ding]</p>',
    'av.html': '<p>[legal review pen\u17b5ding]</p>',
    'aw.html': '<p>[legal review pen<!-- > -->ding]</p>',
    'ax.html': '<p>[legal review pen<!-- x -->ding]</p>',
    'ay.html': '<p>[legal review pen&nbspding]</p>'.replace('&nbsp', '&shy'),
    'az.html': '<p class="x <!-- -->mk">x</p>'.replace('<!-- -->', ''),
    'ba.png': 'binary\u0000[legal review pending]',
    'bb.html': '<p>[legal review pen\u0000ding]</p>',
    'bc.html': '<p>[legal review pen<!-->ding]</p>',
    'bd.html': '<p>[legal review pen<!--->ding]</p>',
    'be.html': '<p>[legal review pen<!-- x --!>ding]</p>',
    'bf.html': '<p>[legal review pen<b title=">">ding]</p>',
    'bg.html': '<p>lab-<i title=">"></i>host.invalid</p>',
    'bh.html': '<span>0x0000000000000000000<b title=">"></b>000000000000000000000</span>',
    'bi.html': '<p>[legal review pen&shyding;]</p>',
    'bj.html': '<p>Draft for review. Nothing on this page can be published until its wording is approved.</p>',
    'bk.html': '<p>Draft <b>for</b> review.</p>',
    'bl.html': '<p>[legal review pen<?x>ding]</p>',
    'bm.html': '<p title=it\'s class=mk>x</p>'
  })
  for (const [name, text] of Object.entries(cases)) assert.equal(draftLeaks({ [name]: text }).length > 0, true, name)
  assert.deepEqual(draftLeaks({ 'ok.html': '<p>Ready.</p>', 'ok.json': '{"a": "0x0abc", "b": 4663}' }), [])
  assert.deepEqual(draftLeaks({ 'ok2.html': '<p class="mkt drafts">x</p><p data-mk="1">x</p>' }), [], 'only whole class tokens count')
})

// The drafts folder is kept out of the public repository: without it there is nothing to check here.
const HAS_DRAFTS = existsSync(new URL('drafts/', root))
test('drafts guard: the current drafts would be refused if copied into the served folder', { skip: HAS_DRAFTS ? false : 'no drafts/ folder in this copy' }, () => {
  // Before the release every draft is there; after it, whatever is left in drafts/ must still be refused.
  for (const name of ['token.html', 'terms.html', 'privacy.html', 'token.json', 'footer.html']) {
    const url = new URL(`drafts/${name}`, root)
    if (!existsSync(url)) { assert.ok(RELEASED, `drafts/${name} is missing before the release`); continue }
    assert.ok(draftLeaks({ [name]: readFileSync(url, 'utf8') }).length > 0, name)
  }
})

test('lab values: read from the top level, "vars" or an env block; anything missing fails', () => {
  const triggers = { crons: ['5 * * * *'] }
  assert.deepEqual(readLabValues(JSON.stringify({ ...VARS, triggers })), LAB)
  assert.deepEqual(readLabValues(JSON.stringify({ vars: VARS, triggers })), LAB)
  assert.deepEqual(readLabValues(`// comment\n${JSON.stringify({ triggers, env: { production: { vars: VARS } } })}`, 'production'), LAB)
  assert.deepEqual(readLabValues(JSON.stringify({ vars: VARS })).crons, [], 'no triggers read as no cleanup')
  assert.throws(() => readLabValues(JSON.stringify({ vars: VARS }), 'production'))
  for (const key of Object.keys(VARS)) {
    assert.throws(() => readLabValues(JSON.stringify({ ...VARS, [key]: '' })), key)
    const { [key]: _, ...rest } = VARS
    assert.throws(() => readLabValues(JSON.stringify(rest)), key)
  }
  assert.throws(() => readLabValues(JSON.stringify({ ...VARS, LAB_CHAIN_ID: '4663.0' })))
  assert.throws(() => readLabValues(JSON.stringify({ ...VARS, LAB_ORIGIN: 'https://lab.example.test/' })))
  assert.throws(() => readLabValues(JSON.stringify({ ...VARS, LAB_ORIGIN: 'http://lab.example.test' })))
  assert.throws(() => readLabValues('not json'))
  assert.throws(() => readLabValues(JSON.stringify({ vars: { ...VARS, LAB_CHAIN_ID: '46630' }, env: { production: { vars: VARS } } })), /choose one with --env/)
  assert.throws(() => readLabValues(`{"LAB_CHAIN_ID": "1", ${JSON.stringify(VARS).slice(1)}`), /more than once/)
  for (const origin of ['https://-.-', 'https://lab.example.test:8443', 'https://Lab.example.test', 'https://lab']) {
    assert.throws(() => readLabValues(JSON.stringify({ ...VARS, LAB_ORIGIN: origin })), origin)
  }
})

test('release check: passes when the served facts and links match the lab', () => {
  assert.deepEqual(checkRelease(good(), LAB), [])
})

test('release check: fails on each mismatch or missing fact', () => {
  const fails = (files, lab = LAB) => assert.ok(checkRelease(files, lab).length > 0, JSON.stringify(files).slice(0, 80))
  fails(good({ chainId: 46630 }))
  fails(good({ decimals: 6 }))
  fails(good({ chainId: '4663' }))
  fails(good({ address: ADDRESS.toLowerCase() }))
  fails(good({ address: '0x' + '0'.repeat(40) }))
  fails(good({ address: '0xfB6916095ca1df60bB79Ce92cE3Ea74c37c5d359' }))
  fails(good({ poolId: '0x' + '0'.repeat(64) }))
  fails(good({ poolId: null }))
  fails(good({ checkedOn: null }))
  fails(good({ page: 'https://tenorlock.com/token/' }))
  fails({ ...good(), 'token.json': JSON.stringify({ ...FACTS, auditEvidence: 'x' }) })
  fails({ ...good(), 'token.json': '{' })
  const { 'token.json': _, ...noFacts } = good()
  fails(noFacts)
  const { 'token.html': __, ...noPage } = good()
  fails(noPage)
  fails({ ...good(), 'token.html': PAGE.replace('data-fact="decimals">18', 'data-fact="decimals">6') })
  fails({ ...good(), 'index.html': '<a href="https://lab.other.test/">Scenario lab</a>' })
  fails(good(), { ...LAB, TOKEN_ADDRESS: '0xfB6916095ca1df60bB79Ce92cE3Ea74c37c5d359' })
  fails(good(), { ...LAB, LAB_CHAIN_ID: '46630' })
  fails({ ...good(), 'token.html': PAGE + '<span data-fact="labHost">lab.other.test</span>' })
  fails({ ...good(), 'token.html': PAGE + `<span data-fact="decimals">6</span>` })
  fails(good({ checkedOn: '2026-99-99' }))
  fails(good({ checkedOn: '2027-02-30' }))
  for (const link of ["<a href='https://lab.other.test/'>x</a>", '<a href=https://lab.other.test/>x</a>', '<a href="HTTPS://lab.other.test/">x</a>',
    '<a href="//lab.other.test/">x</a>', '<link rel="preconnect" href="https://cdn.other.test">', '<img srcset="https://img.other.test/a.png 1x">',
    '<a href="https://lab.example.test/path">x</a>', '<a href="http://lab.example.test/">x</a>']) fails({ ...good(), 'index.html': link })
  fails({ ...good(), 'assets/x.js': "fetch('https://api.other.test/')" })
})

test('release check: a served page may link only to served files', () => {
  const files = { ...good(), 'terms.html': '<a href="/">Home</a><a href="/token#risks">Risks</a><img src="/og.png" alt="">' }
  assert.deepEqual(checkRelease(files, LAB, [...Object.keys(files), 'og.png']), [])
  assert.ok(checkRelease({ ...files, 'token.html': PAGE + '<a href="/faq">FAQ</a>' }, LAB, [...Object.keys(files), 'og.png']).some(p => /\/faq reaches no served file/.test(p)))
  assert.ok(checkRelease(files, LAB).some(p => /og\.png reaches no served file/.test(p)), 'binary files count only when listed')
  assert.deepEqual(brokenLocalLinks({ 'a.html': "<a href='/b'>b</a><a href=/c/>c</a>" }, ['a.html', 'b.html', 'c/index.html']), [])
  assert.equal(brokenLocalLinks({ 'a.html': '<a href="/d?x=1#y">d</a>' }, ['a.html']).length, 1)
})

test('local references: relative, unquoted, entity-spelled and other attributes are all resolved', () => {
  const served = ['index.html', 'token.html', 'faq.html', 'legal/terms.html', 'og.png']
  const broken = html => brokenLocalLinks({ 'token.html': html }, served)
  const brokenIn = (page, html) => brokenLocalLinks({ [page]: html }, served)
  // Reaching served files: none reported.
  for (const ok of ["<a href='faq'>", '<a href=faq>', '<a href="./faq">', '<a href="/faq#top">', '<a href="&#47;faq">', '<a href="&#x2F;faq">',
    '<a href="&#47faq">', '<a href = "faq" >', '<img srcset="/og.png 1x, og.png 2x">', '<a href="#risks">', '<a href="https://lab.example.test/">',
    '<a href="?x=1">', '<a href="legal/terms">', '<a HREF="/">']) assert.deepEqual(broken(ok), [], ok)
  assert.deepEqual(brokenIn('legal/terms.html', '<a href="../faq">'), [])
  // Reaching nothing served: each one reported.
  for (const bad of ["<a href='privacy'>", '<a href=privacy>', '<a href="./privacy">', '<a href="&#47;privacy">', '<a href="&#x2F;privacy">',
    '<a href="&#47privacy">', '<img srcset="og.png 1x, /missing.png 2x">', '<form action="/send">', '<button formaction="send">',
    '<object data="x.pdf">', '<video poster="p.png">', '<meta http-equiv="refresh" content="0; url=/gone">', '<a href="//tenorlock.com/gone">',
    '<a href="https://tenorlock.com/gone">', '<a href="../privacy">', '<a href="/fa%71x">',
    '<meta http-equiv="refresh" content="0; /gone">', '<meta http-equiv=refresh content="0.5; url=/gone">', '<meta content="0 url=/gone" http-equiv="Refresh">',
    "<meta http-equiv='refresh' content=\"0;URL='/gone'\">", '<svg><use xlink:href="/gone.svg#i"/></svg>', '<link rel="preload" as="image" imagesrcset="/og.png 1x, /gone.png 2x">'
  ]) assert.equal(broken(bad).length, 1, bad)
  assert.deepEqual(broken('<meta name="description" content="3 ways to plan"><meta http-equiv="refresh" content="30"><!-- <a href="/gone"> -->'), [], 'only refresh URLs count; comments are not links')
  assert.equal(broken('<meta content="0;url=/gone>" http-equiv="refresh">').length, 1, 'a quoted ">" does not end the tag')
  assert.equal(broken('<meta http-equiv="refresh" content="0;url=/gone?a>b">').length, 1)
  assert.equal(refreshUrl('5'), null)
  assert.equal(refreshUrl('0; /gone'), '/gone')
  assert.equal(refreshUrl('0.5; url=/gone'), '/gone')
  assert.equal(refreshUrl('0 url=/gone'), '/gone')
  assert.equal(brokenIn('legal/terms.html', '<a href="faq">').length, 1, 'resolves against /legal/terms, so faq means /legal/faq')
})

test('release check: every shown fact, in any quoting or order, must match, and the copy button reads the address', () => {
  const fails = (files, re) => assert.ok(checkRelease(files, LAB).some(p => re.test(p)), JSON.stringify(checkRelease(files, LAB)))
  assert.deepEqual(checkRelease(good(), LAB), [])
  // Other quoting and attribute order are still compared.
  fails({ ...good(), 'token.html': PAGE + "<b class='x' data-fact='decimals'>6</b>" }, /decimals 6 differs/)
  fails({ ...good(), 'token.html': PAGE + '<span data-fact=decimals>6</span>' }, /decimals 6 differs/)
  fails({ ...good(), 'token.html': PAGE + '<span\ndata-fact = "chainId" class="x"><b>46630</b></span>' }, /chainId 46630 differs/)
  fails({ ...good(), 'token.html': PAGE + '<span data-fact="ticker">X</span>' }, /unknown fact ticker/)
  fails({ ...good(), 'token.html': PAGE + `<span title=it's data-fact="decimals">6</span>` }, /decimals 6 differs/)
  fails({ ...good(), 'token.html': PAGE.replace(ADDRESS, ADDRESS.slice(0, 10) + '\u200b' + ADDRESS.slice(10)) }, /address contains invisible characters/)
  fails({ ...good(), 'token.html': PAGE + '<p>Contract: 0xfB6916095ca1df60bB79Ce92cE3Ea74c37c5d359</p>' }, /0xfB6916095ca1df60bB79Ce92cE3Ea74c37c5d359 is not the token address/)
  fails({ ...good(), 'token.html': PAGE + '<button data-copy="x">Copy address</button>' }, /copies #x, not the address/)
  fails({ ...good(), 'token.html': PAGE + '<span data-fact="decimals" title=">">6</span>' }, /decimals 6 differs/)
  // A decoy #addr ahead of the real one, or an address element without the id.
  fails({ ...good(), 'token.html': `<span id="addr" hidden>0x${'1'.repeat(40)}</span>` + PAGE }, /exactly one element with id="addr"/)
  fails({ ...good(), 'token.html': PAGE.replace('id="addr" ', '') + '<i id=addr>x</i>' }, /not the data-fact="address" element/)
  fails({ ...good(), 'token.html': PAGE.replace('id="addr" ', '') }, /exactly one element with id="addr"/)
  // The page may be served as token/index.html; the lab address is checked in .htm pages too.
  const nested = good(); nested['token/index.html'] = nested['token.html']; delete nested['token.html']
  assert.deepEqual(checkRelease(nested, LAB), [])
  fails({ ...good(), 'about.htm': '<span data-fact="labHost">lab.other.test</span>' }, /about\.htm: lab address lab\.other\.test/)
  assert.deepEqual(factElements('<span data-fact="a"><span>x</span> y</span><!-- <span data-fact="b">z</span> -->'), [{ key: 'a', id: undefined, text: 'x y', invisible: false }])
})

test('served files: _headers and _redirects are scanned but not served; .assetsignore, _worker.js and _routes.json are refused; every type is scanned', () => {
  const dir = mkdtempSync(join(tmpdir(), 'served-'))
  const put = (n, t) => { mkdirSync(dirname(join(dir, n)), { recursive: true }); writeFileSync(join(dir, n), t) }
  for (const [n, t] of Object.entries({ 'index.html': '<p>Hi</p>', _headers: '/*\n  X-Robots-Tag: noindex', _redirects: '/old / 301', 'og.png': 'png\u0000bytes' })) put(n, t)
  assert.deepEqual(servedNames(dir).sort(), ['index.html', 'og.png'])
  assert.deepEqual(Object.keys(servedFiles(dir)).sort(), ['_headers', '_redirects', 'index.html', 'og.png'])
  assert.deepEqual(servedFolderProblems(dir), [])
  assert.deepEqual(checkHoldingPage(servedFiles(dir), servedNames(dir)), [])
  for (const n of ['.assetsignore', '_worker.js', '_routes.json', 'sub/.assetsignore', '.wrangler/tmp/dev-x/no-op-worker.js', 'deep/.wrangler/x.pid']) {
    put(n, 'x'); assert.equal(servedFolderProblems(dir).length, 1, n); rmSync(join(dir, n)); rmSync(join(dir, '.wrangler'), { recursive: true, force: true }); rmSync(join(dir, 'deep'), { recursive: true, force: true })
  }
  mkdirSync(join(dir, '_worker.js')); assert.equal(servedFolderProblems(dir).length, 1, '_worker.js folder'); rmSync(join(dir, '_worker.js'), { recursive: true })
  // Settings contents: draft content, foreign addresses and the references they make.
  const scan = (n, t) => { put(n, t); const r = checkHoldingPage(servedFiles(dir), servedNames(dir)); put(n, n === '_headers' ? '/*\n  X-Robots-Tag: noindex' : '/old / 301'); return r }
  assert.ok(scan('_headers', '/*\n  X-Note: [legal review pending]').some(p => /_headers: a pending marker/.test(p)))
  assert.ok(scan('_redirects', '/a https://evil.example/ 302').some(p => /_redirects: link https:\/\/evil\.example\//.test(p)))
  assert.ok(scan('_redirects', '/a /gone 301').some(p => /_redirects: link \/gone reaches no served file/.test(p)))
  assert.ok(scan('_headers', '/*\n  Refresh: 0; url=/gone').some(p => /_headers: link \/gone reaches no served file/.test(p)))
  assert.ok(scan('_headers', '/*\n  Link: </gone.css>; rel=preload; as=style').some(p => /_headers: link \/gone\.css reaches no served file/.test(p)))
  assert.deepEqual(references('_redirects', '# note\n/a /index.html 301\n'), ['/index.html'])
  writeFileSync(join(dir, 'og.png'), Buffer.from('\u0089PNG [legal review pending]', 'latin1'))
  assert.ok(draftLeaks(servedFiles(dir)).some(p => /og\.png: a pending marker/.test(p)))
  // Holder content by name, in any case or form, and by content.
  assert.deepEqual(holderPages(['holder.html', 'TOKEN.html', 'token', 'token.xhtml', 'legal/terms.htm', 'Privacy/index.html', 'tokens.html', 'about.html', '_headers']),
    ['holder.html', 'TOKEN.html', 'token', 'token.xhtml', 'legal/terms.htm', 'Privacy/index.html'])
  assert.deepEqual(holderPages(['facts.html', 'about.html'], { 'facts.html': "<b data-fact='address'>x</b>", 'about.html': '<p>Hi</p>' }), ['facts.html'])
})

test('publication rules: the release check refuses what the tests refuse (em dash, holder links, footer list, qualifier)', () => {
  const fails = (files, re) => { const p = checkRelease(files, LAB); assert.ok(p.some(x => re.test(x)), JSON.stringify(p)) }
  assert.deepEqual(checkRelease(good(), LAB), [])
  // Em dash in any served text file, in any spelling.
  for (const [name, text] of [['index.html', HOME.replace('Plan', 'Plan \u2014 now')], ['token.html', PAGE + '<p>a &#8212 b</p>'], ['assets/doc.css', 'a::after { content: "\\2014" }'], ['assets/x.js', 'const d = "\\u2014"'], ['token.json', JSON.stringify({ ...FACTS }).replace('}', ',"n":"\u2e3a"}')]]) {
    fails({ ...good(), [name]: text }, new RegExp(`${name.replace('.', '\\.')}: an em dash`))
  }
  // Holder and lab links, and the token named, outside the footer list.
  for (const extra of ['<a href="/token">x</a>', "<a href='/privacy'>x</a>", '<a href=/Terms/>x</a>', '<a href="&#47;token.json">x</a>', '<a href="https://lab.example.test/x">x</a>', '<p>to<b>ken</b></p>', '<p>Holder token</p>']) {
    fails({ ...good(), 'index.html': HOME.replace('<h1>Plan</h1>', `<h1>Plan</h1>${extra}`) }, /index\.html: (holder link|lab link|names the token|part of the footer link list)/)
  }
  fails({ ...good(), 'index.html': HOME.replace(LIST, '') }, /index\.html: the footer link list is missing/)
  fails({ ...good(), 'index.html': HOME.replaceAll('lab.example.test', 'other-lab.example.test') }, /footer lab link/)
  // A missing qualifier.
  fails({ ...good(), 'terms.html': '<li>When they are switched off, existing passes stop working at once.</li>' }, /terms\.html: .* is not followed by the open-page qualifier/)
  assert.deepEqual(checkRelease({ ...good(), 'terms.html': `<li>When they are switched off, existing passes stop working at once. ${OPEN_PAGE}</li>` }, LAB), [])
  // Before the release the holding page has no list, and the same rules apply.
  assert.deepEqual(homePageProblems({ 'index.html': HOME.replace(LIST, '') }, false), [])
  assert.ok(homePageProblems({ 'index.html': HOME }, false).length > 0, 'no list before the release')
  assert.ok(checkHoldingPage({ 'index.html': HOME.replace(LIST, '').replace('Plan', 'Plan \u2014') }).some(p => /em dash/.test(p)))
})

test('publication rules: today\'s served folder passes them, and page.test.mjs uses the same em dash pattern', () => {
  const dir = fileURLToPath(new URL('public/', root))
  const files = servedFiles(dir)
  assert.deepEqual(emDashProblems(files), [])
  assert.deepEqual(homePageProblems(files, RELEASED), [])
  assert.deepEqual(qualifierProblems(files).problems, [])
  // page.test.mjs ships with the public site before this check does, so it keeps its own copy: it must stay identical.
  const pageTest = readFileSync(new URL('test/page.test.mjs', root), 'utf8')
  assert.ok(pageTest.includes(`const EM_DASH = ${EM_DASH}\n`), 'page.test.mjs EM_DASH equals the release check')
})

test('release check: only the main network, 4663', () => {
  assert.ok(checkRelease(good({ chainId: 46630 }), { ...LAB, LAB_CHAIN_ID: '46630' }).some(p => /not the main network/.test(p)))
  assert.ok(checkRelease(good(), { ...LAB, LAB_CHAIN_ID: '46630' }).some(p => /not the main network/.test(p)))
  assert.ok(factProblems({ ...FACTS, chainId: 46630 }).some(p => /not the main network/.test(p)))
})

test('token facts: the rules that need no lab settings', () => {
  assert.deepEqual(factProblems(FACTS), [])
  for (const over of [{ address: ADDRESS.toLowerCase() }, { address: '0x' + '0'.repeat(40) }, { poolId: '0x0' }, { poolId: '0x' + '0'.repeat(64) },
    { decimals: -1 }, { decimals: 1.5 }, { checkedOn: '2027-13-01' }, { network: 'Robinhood' }]) assert.ok(factProblems({ ...FACTS, ...over }).length > 0, JSON.stringify(over))
})

test('release check: the privacy page needs the hourly cleanup in the lab settings', () => {
  const withPrivacy = { ...good(), 'privacy.html': '<p>An automatic cleanup that runs every hour.</p>' }
  assert.deepEqual(checkRelease(withPrivacy, LAB), [])
  assert.ok(checkRelease(withPrivacy, { ...LAB, crons: [] }).some(p => /cron trigger/.test(p)))
  assert.ok(checkRelease(withPrivacy, { ...LAB, crons: ['0 0 * * *'] }).some(p => /cron trigger/.test(p)))
  const noPrivacy = good(); delete noPrivacy['privacy.html']
  assert.ok(!checkRelease(noPrivacy, { ...LAB, crons: [] }).some(p => /cron trigger/.test(p)), 'no privacy page, no cleanup needed')
  for (const name of ['legal/privacy.html', 'privacy/index.html', 'privacy.htm']) {
    assert.ok(checkRelease({ ...noPrivacy, [name]: '<p>Cleanup.</p>' }, { ...LAB, crons: [] }).some(p => /cron trigger/.test(p)), name)
  }
})

test('release check command: today\'s holding page passes without lab values; holder pages without them fail closed', () => {
  const run = (args, env = {}, file = script) => spawnSync(process.execPath, [file, ...args], { encoding: 'utf8', env: { PATH: process.env.PATH, ...env } })
  const today = run([])
  if (RELEASED) {
    // Released: without lab values the real folder is refused.
    assert.equal(today.status, 1)
    assert.match(today.stderr, /holder token pages are served/)
  } else {
    assert.equal(today.status, 0, today.stderr)
    assert.match(today.stdout, /passed \(no holder token pages are served/)
  }
  const missing = run(['--lab-values', join(tmpdir(), 'no-such-lab-values.json')])
  assert.notEqual(missing.status, 0)
  assert.match(missing.stderr, /cannot read the lab values/)
  const dir = mkdtempSync(join(tmpdir(), 'release-check-'))
  const bad = join(dir, 'bad.json')
  writeFileSync(bad, JSON.stringify({ ...VARS, TOKEN_ADDRESS: '' }))
  assert.notEqual(run(['--lab-values', bad]).status, 0)
  // Lab values for a lab no release links to: with them the real folder fails either way (before the release
  // token.json is not served; after it the footer links a different lab).
  const ok = join(dir, 'lab.json')
  writeFileSync(ok, JSON.stringify({ vars: { ...VARS, LAB_ORIGIN: 'https://unlinked-lab.example.test' }, triggers: { crons: ['5 * * * *'] } }))
  const withLab = run(['--lab-values', ok])
  assert.notEqual(withLab.status, 0)
  if (!RELEASED) assert.match(withLab.stderr, /token\.json is not in the served folder/)
  assert.equal(run([], { LAB_VALUES_FILE: ok }).status, 1)
  // A copy of the site with a plain holding page: with a holder page added, the check refuses without lab values,
  // also through a symlinked path.
  const { site, copy } = holdingSite(dir)
  assert.equal(run([], {}, copy).status, 0, run([], {}, copy).stderr)
  for (const page of ['token.html', 'token.json', 'token/index.html', 'token.htm', 'privacy.html', 'terms/index.html']) {
    const target = join(site, 'public', page)
    mkdirSync(dirname(target), { recursive: true })
    writeFileSync(target, '<p>Holder page.</p>')
    const held = run([], {}, copy)
    assert.equal(held.status, 1, page)
    assert.match(held.stderr, /holder token pages are served/, page)
    rmSync(target)
  }
  writeFileSync(join(site, 'public', 'stray.html'), '<a href="/gone">x</a>')
  assert.equal(run([], {}, copy).status, 1, 'the holding page check still runs the link and draft rules')
  rmSync(join(site, 'public', 'stray.html'))
  // The check reads the folder wrangler.jsonc deploys, not a fixed ./public.
  mkdirSync(join(site, 'other'))
  writeFileSync(join(site, 'other', 'index.html'), '<p>[legal review pending]</p>')
  writeFileSync(join(site, 'wrangler.jsonc'), readFileSync(join(site, 'wrangler.jsonc'), 'utf8').replace('"./public"', '"./other"'))
  assert.match(run([], {}, copy).stderr, /index\.html: a pending marker/)
  writeFileSync(join(site, 'wrangler.jsonc'), readFileSync(join(site, 'wrangler.jsonc'), 'utf8').replace('"./other"', '"./public"'))
  writeFileSync(join(site, 'public', 'token.html'), '<p>Holder page.</p>')
  const link = join(dir, 'link')
  symlinkSync(site, link)
  const viaLink = run([], {}, join(link, 'scripts', 'release-check.mjs'))
  assert.equal(viaLink.status, 1, 'through a symlink the script runs instead of exiting 0 silently')
  assert.match(viaLink.stderr, /holder token pages are served/)
})

test('wrangler: only the allowed command shapes pass; everything else is refused', () => {
  for (const args of [['deploy'], ['deploy', '--dry-run'], ['deploy', '--message', 'fix home/404'], ['deploy', '--dry-run', '--message=Release 1/2'], ['deploy', '--message', '--odd text'],
    ['versions', 'upload'], ['versions', 'upload', '--message', 'a/b'], ['dev'], ['dev', '--local', '--port', '8791'], ['dev', '--port=8791', '--ip', '127.0.0.1']]) {
    assert.deepEqual(wranglerCommandProblems(args), [], args.join(' '))
  }
  for (const args of [[], ['deploy', 'drafts'], ['deploy', '.'], ['deploy', './drafts'], ['deploy', '-ec', 'x'], ['deploy', '-e', 'production'], ['deploy', '--env', 'production'],
    ['deploy', '--env=production'], ['deploy', '--assets', './drafts'], ['deploy', '--assets=./drafts'], ['deploy', '--site', 'drafts'], ['deploy', '-c', 'x.jsonc'],
    ['deploy', '-cx.jsonc'], ['deploy', '--config', 'x.jsonc'], ['deploy', '--config=x.jsonc'], ['deploy', '--dry-run', '--outdir', 'x'], ['deploy', '--dry-run', '--dry-run'],
    ['deploy', '--message'], ['deploy', '--dry-run=false'], ['versions', 'deploy'], ['versions', 'upload', 'x'], ['dev', '--remote'], ['dev', '--port', 'x'], ['dev', 'worker.js'],
    ['publish'], ['pages', 'deploy', 'public'], ['secret', 'put', 'X']]) {
    assert.ok(wranglerCommandProblems(args).length > 0, args.join(' '))
  }
  assert.deepEqual(wranglerArgs([['sh', '-c', 'x'], ['node', '/x/node_modules/wrangler/bin/wrangler.js', 'deploy', '--assets', 'd'], ['bash']]), ['deploy', '--assets', 'd'])
  assert.deepEqual(wranglerArgs([['node', '/x/node_modules/wrangler/wrangler-dist/cli.js', 'dev']]), ['dev'])
  assert.equal(wranglerArgs([['sh'], ['node', 'npm-cli.js', 'run', 'release:check']]), null)
  // Only the program, or node's script, counts: a message naming wrangler does not.
  assert.equal(wranglerArgs([['sh', '-c', 'node scripts/release-check.mjs && wrangler deploy --dry-run --message ci/wrangler'], ['node', '/x/npm-cli.js', 'run', 'check:deploy', '--', '--message', 'ci/wrangler']]), null)
  assert.deepEqual(wranglerArgs([['/usr/bin/node', '--no-warnings', '--experimental-vm-modules', '/x/node_modules/wrangler/wrangler-dist/cli.js', 'deploy', '--message', 'ci/wrangler']]), ['deploy', '--message', 'ci/wrangler'])
  assert.deepEqual(wranglerArgs([['/x/node_modules/.bin/wrangler', 'dev']]), ['dev'])
  assert.deepEqual(wranglerCommandProblems(['deploy', '--message', 'ci/wrangler']), [])
  // End to end through a stand-in wrangler that runs the build command the way wrangler does (a shell, WRANGLER_COMMAND set).
  const dir = mkdtempSync(join(tmpdir(), 'fake-wrangler-'))
  const { copy } = holdingSite(dir)
  const fake = join(dir, 'wrangler.mjs')
  writeFileSync(fake, `import { spawnSync } from 'node:child_process'\nconst r = spawnSync('node ' + JSON.stringify(${JSON.stringify(copy)}), { shell: true, stdio: 'inherit', env: { ...process.env, WRANGLER_COMMAND: process.argv[2] } })\nprocess.exit(r.status ?? 1)\n`)
  const viaWrangler = (args, env = {}) => spawnSync(process.execPath, [fake, ...args], { encoding: 'utf8', env: { PATH: process.env.PATH, ...env } })
  assert.equal(viaWrangler(['deploy']).status, 0)
  assert.equal(viaWrangler(['deploy', '--message', 'fix home/404']).status, 0, 'a message with a slash passes')
  for (const args of [['deploy', 'drafts'], ['deploy', '.'], ['deploy', '-ec', 'x'], ['deploy', '--env', 'production'], ['deploy', '--assets', './drafts'], ['deploy', '-c', '../wrangler.jsonc']]) {
    const r = viaWrangler(args)
    assert.equal(r.status, 1, args.join(' '))
    assert.match(r.stderr, /only "wrangler deploy/, args.join(' '))
  }
  const envSel = viaWrangler(['deploy'], { CLOUDFLARE_ENV: 'production' })
  assert.equal(envSel.status, 1)
  assert.match(envSel.stderr, /CLOUDFLARE_ENV is set/)
  // Under wrangler but with no wrangler process to inspect: refused, not passed.
  const orphan = spawnSync(process.execPath, [copy], { encoding: 'utf8', env: { PATH: process.env.PATH, WRANGLER_COMMAND: 'deploy' } })
  assert.equal(orphan.status, 1)
})

test('wrangler: another config, a config redirect or an environment block is refused', () => {
  const dir = mkdtempSync(join(tmpdir(), 'config-'))
  const site = join(dir, 'repo', 'coming-soon')
  mkdirSync(join(site, 'public'), { recursive: true })
  mkdirSync(join(dir, 'repo', '.git'))
  const base = { siteDir: site, cwd: site, config: { name: 'x' }, environment: {} }
  assert.deepEqual(configProblems(base), [])
  for (const f of ['coming-soon/wrangler.json', 'coming-soon/wrangler.toml', 'wrangler.json', 'wrangler.toml', 'coming-soon/.wrangler/deploy/config.json', '.wrangler/deploy/config.json', 'coming-soon/public/wrangler.json']) {
    const p = join(dir, 'repo', f)
    mkdirSync(dirname(p), { recursive: true }); writeFileSync(p, '{}')
    assert.equal(configProblems({ ...base, cwd: join(site, 'public') }).length, 1, f)
    rmSync(p)
  }
  writeFileSync(join(dir, 'wrangler.json'), '{}')
  assert.deepEqual(configProblems(base), [], 'only up to the repository root')
  assert.equal(configProblems({ ...base, config: { name: 'x', env: { production: {} } } }).length, 1)
  assert.equal(configProblems({ ...base, environment: { CLOUDFLARE_ENV: 'production' } }).length, 1)
  // Started inside the served folder, or below a second config between the start folder and the site.
  assert.equal(configProblems({ ...base, assetsDir: join(site, 'public'), cwd: join(site, 'public') }).length, 1)
  mkdirSync(join(site, 'public', 'deep'), { recursive: true })
  assert.equal(configProblems({ ...base, assetsDir: join(site, 'public'), cwd: join(site, 'public', 'deep') }).length, 1)
  assert.deepEqual(configProblems({ ...base, assetsDir: join(site, 'public'), cwd: site }), [])
  mkdirSync(join(site, 'drafts', 'x'), { recursive: true })
  for (const f of ['drafts/wrangler.jsonc', 'drafts/wrangler.json', 'drafts/wrangler.toml']) {
    writeFileSync(join(site, f), '{"assets":{"directory":"."}}')
    assert.equal(configProblems({ ...base, assetsDir: join(site, 'public'), cwd: join(site, 'drafts', 'x') }).length, 1, f)
    assert.deepEqual(configProblems({ ...base, assetsDir: join(site, 'public'), cwd: site }), [], `${f}: not on the way from the site folder`)
    rmSync(join(site, f))
  }
  // The real config today, from coming-soon/.
  assert.deepEqual(configProblems({ environment: {}, cwd: fileURLToPath(root) }), [])
})

test('every deploy path runs the release check first', () => {
  const pkg = JSON.parse(readFileSync(new URL('package.json', root), 'utf8'))
  const config = jsonc(readFileSync(new URL('wrangler.jsonc', root), 'utf8'))
  const CHECK = 'node scripts/release-check.mjs'
  // A bare `wrangler deploy` (and `wrangler dev`, `wrangler deploy --dry-run`) runs the custom build first and stops on failure.
  assert.deepEqual(Object.keys(config.build), ['command'])
  assert.match(config.build.command, /^node -e "/, 'node directly, no npm hop')
  assert.match(config.build.command, /'release-check\.mjs'\)\)\)\.then\(m=>m\.main\(\[\]\)/)
  // From the site folder and folders inside it that are not served: passes. From inside the served folder: refused,
  // since wrangler would write its working files there and upload them. Outside the site: refused.
  const { site } = holdingSite(mkdtempSync(join(tmpdir(), 'build-')))
  mkdirSync(join(site, 'public', 'deep'), { recursive: true })
  mkdirSync(join(site, 'drafts'), { recursive: true })
  for (const cwd of [site, join(site, 'scripts'), join(site, 'drafts')]) {
    const r = spawnSync(config.build.command, { shell: true, cwd, encoding: 'utf8', env: { PATH: process.env.PATH } })
    assert.equal(r.status, 0, `${cwd}: ${r.stderr}`)
    assert.match(r.stdout, /release check: passed/)
  }
  for (const cwd of [join(site, 'public'), join(site, 'public', 'deep')]) {
    const r = spawnSync(config.build.command, { shell: true, cwd, encoding: 'utf8', env: { PATH: process.env.PATH } })
    assert.equal(r.status, 1, cwd)
    assert.match(r.stderr, /run wrangler from coming-soon\/, not from inside public\//)
  }
  const outside = spawnSync(config.build.command, { shell: true, cwd: tmpdir(), encoding: 'utf8', env: { PATH: process.env.PATH } })
  assert.equal(outside.status, 1)
  assert.match(outside.stderr, /FAILED, do not deploy/)
  assert.equal(pkg.scripts['release:check'], CHECK)
  for (const [name, cmd] of Object.entries(pkg.scripts)) {
    if (/\bwrangler\s+(deploy|versions\s+upload)\b/.test(cmd)) assert.ok(cmd.startsWith(`${CHECK} && `), `${name} runs the check first`)
  }
  assert.equal(pkg.scripts.deploy, `${CHECK} && wrangler deploy`)
  assert.equal(pkg.scripts['check:deploy'], `${CHECK} && wrangler deploy --dry-run`)
  assert.equal(pkg.scripts.predeploy, undefined, 'one explicit chain, no hidden hook')
})

test('package.json: the release check is a script, and the Worker config serves public/ only', () => {
  const pkg = JSON.parse(readFileSync(new URL('package.json', root), 'utf8'))
  assert.equal(pkg.scripts['release:check'], 'node scripts/release-check.mjs')
  assert.deepEqual(Object.keys(pkg.devDependencies), ['wrangler'])
  const config = jsonc(readFileSync(new URL('wrangler.jsonc', root), 'utf8'))
  assert.equal(config.assets.directory, './public', 'drafts/ and scripts/ are never served')
})
