// The dev-only bot guard for tenorlock-public-dev, against the real public Worker and SQLite adapter.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import guard from '../worker/dev-guard.ts'
import { isBot, ROBOTS_TXT, ROBOTS_TAG } from '../worker/bot-policy.ts'
import { database } from '../../scripts/database.mjs'

const { env: dbEnv } = database()
const assets = { fetch: async req => new Response('<html>asset ' + new URL(req.url).pathname + '</html>', { headers: { 'content-type': 'text/html' } }) }
const env = { ...dbEnv, ASSETS: assets }
const CHROME = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36'
const SAFARI = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1'
const FIREFOX = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:140.0) Gecko/20100101 Firefox/140.0'
const CLAUDE_APP = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Claude/19.9903.1 Chrome/156.0.8078.129 Safari/537.36'
const EDGE = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36 Edg/141.0.0.0'
const call = (path, ua) => guard.fetch(new Request('https://dev.example' + path, { headers: ua === undefined ? {} : { 'user-agent': ua } }), env)

test('robots.txt disallows everything, for everyone', async () => {
  for (const ua of [CHROME, 'Googlebot/2.1', undefined]) {
    const r = await call('/robots.txt', ua)
    assert.equal(r.status, 200)
    assert.equal(await r.text(), ROBOTS_TXT)
    assert.equal(r.headers.get('x-robots-tag'), ROBOTS_TAG)
  }
})

test('search engines, AI crawlers, preview bots and scripted clients get 403 on pages and API', async () => {
  const bots = [
    'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)',
    'Mozilla/5.0 (compatible; bingbot/2.0; +http://www.bing.com/bingbot.htm)',
    'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; GPTBot/1.2; +https://openai.com/gptbot)',
    'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; ClaudeBot/1.0; +claudebot@anthropic.com)',
    'Mozilla/5.0 (compatible; PerplexityBot/1.0)', 'Claude-User/1.0', 'Claude-SearchBot/1.0', 'anthropic-ai', 'CCBot/2.0 (https://commoncrawl.org/faq/)', 'Bytespider',
    'Mozilla/5.0 (compatible; YandexBot/3.0)', 'Mozilla/5.0 (compatible; AhrefsBot/7.0)', 'Mozilla/5.0 (compatible; SemrushBot/7~bl)',
    'facebookexternalhit/1.1', 'Twitterbot/1.0', 'Slackbot-LinkExpanding 1.0', 'Discordbot/2.0', 'WhatsApp/2.23',
    'Mozilla/5.0 (compatible; Applebot/0.1)', 'Amazonbot/0.1', 'ia_archiver', 'DuckDuckBot/1.1',
    'curl/8.5.0', 'Wget/1.21', 'python-requests/2.32', 'Go-http-client/2.0', 'axios/1.7', 'node-fetch/1.0', 'Scrapy/2.11',
    'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) HeadlessChrome/141.0.0.0 Safari/537.36',
    '', '   ', undefined,
  ]
  for (const ua of bots) for (const path of ['/', '/lab', '/api/v1/demo', '/health', '/llms.txt']) {
    const r = await call(path, ua)
    assert.equal(r.status, 403, `${ua} ${path}`)
    assert.equal(r.headers.get('x-robots-tag'), ROBOTS_TAG)
    assert.equal(await r.text(), 'Not available.')
  }
})

test('real browsers get pages and the API, always tagged noindex', async () => {
  for (const ua of [CHROME, SAFARI, FIREFOX, EDGE, CLAUDE_APP]) {
    assert.equal(isBot(ua), false, ua)
    const page = await call('/lab', ua)
    assert.equal(page.status, 200)
    assert.equal(await page.text(), '<html>asset /lab</html>')
    assert.equal(page.headers.get('x-robots-tag'), ROBOTS_TAG)
    const api = await call('/api/v1/demo?proposal=150000000', ua)
    assert.equal(api.status, 200)
    assert.equal((await api.json()).fits, true)
    assert.equal(api.headers.get('x-robots-tag'), ROBOTS_TAG)
    assert.equal(api.headers.get('cache-control'), 'no-store')
    const health = await call('/health', ua)
    assert.deepEqual(await health.json(), { ok: true, mode: 'demo' })
  }
})

test('API errors pass through unchanged apart from the tag', async () => {
  const r = await call('/api/v1/demo?proposal=abc', CHROME)
  assert.equal(r.status, 400)
  assert.deepEqual(await r.json(), { error: 'invalid_proposal' })
  assert.equal(r.headers.get('x-robots-tag'), ROBOTS_TAG)
})

test('only env.dev uses the guard; main and local stay unguarded', () => {
  const cfg = readFileSync('wrangler.jsonc', 'utf8')
  const strip = cfg.replace(/^\s*\/\/.*$/gm, '')
  const json = JSON.parse(strip)
  assert.equal(json.main, 'src/worker.ts')
  assert.equal(json.env.dev.main, 'site/worker/dev-guard.ts')
  assert.equal(json.env.dev.assets.run_worker_first, true)
  assert.equal(json.env.dev.assets.binding, 'ASSETS')
  assert.equal(json.env.main.main, undefined)
  assert.equal(json.env.main.assets, undefined)
})
