// Bot policy for the dev-only guard (decision D11). Kept apart from dev-guard.ts because a Worker
// entry module may only export handlers.
export const ROBOTS_TXT = 'User-agent: *\nDisallow: /\n'
export const ROBOTS_TAG = 'noindex, nofollow, noarchive, nosnippet, noimageindex, notranslate'

// Search engines, SEO crawlers, AI crawlers, link-preview bots, archivers and common scripted clients.
export const BOT_UA = new RegExp([
  'bot\\b', 'bot/', 'crawl', 'spider', 'slurp', 'scrap', 'archiv', 'fetcher', 'preview', 'validator', 'monitor', 'checker',
  'googlebot', 'google-extended', 'googleother', 'bingbot', 'bingpreview', 'yandex', 'baidu', 'duckduck', 'sogou', 'exabot', 'seznam', 'naver', 'petal', 'qwant', 'mojeek',
  'gptbot', 'chatgpt', 'oai-searchbot', 'openai', 'claudebot', 'claude-user', 'claude-searchbot', 'claude-web', 'anthropic-ai', 'perplexity', 'ccbot', 'cohere', 'bytespider', 'diffbot', 'amazonbot', 'applebot', 'meta-external', 'facebookexternalhit', 'facebot', 'imagesift', 'omgili', 'youbot', 'timpibot', 'ai2bot', 'mistral',
  'semrush', 'ahrefs', 'mj12', 'dotbot', 'rogerbot', 'screaming frog', 'serpstat', 'dataforseo', 'blexbot', 'megaindex',
  'twitterbot', 'linkedinbot', 'slackbot', 'discordbot', 'telegrambot', 'whatsapp', 'skypeuripreview', 'embedly', 'quora link', 'pinterest', 'redditbot', 'ia_archiver',
  'curl', 'wget', 'python', 'go-http-client', 'java/', 'okhttp', 'axios', 'node-fetch', 'undici', 'httpclient', 'libwww', 'scrapy', 'httpx', 'aiohttp', 'postman', 'insomnia', 'headless', 'phantomjs', 'lighthouse', 'pagespeed', 'gtmetrix',
].join('|'), 'i')

export function isBot(userAgent: string | null): boolean {
  return !userAgent || !userAgent.trim() || BOT_UA.test(userAgent)
}

