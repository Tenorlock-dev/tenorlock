// Dev-only entry point for tenorlock-public-dev (owner instruction, decision D11).
// Wraps the public Worker so that no search engine or bot gets any content from the dev site:
// - /robots.txt disallows everything,
// - known crawlers, AI bots, scripted clients and requests without a user agent get 403,
// - every response, pages and API alike, carries a strict X-Robots-Tag.
// This stops well-behaved and self-identified bots. Only a sign-in (Cloudflare Access) stops a
// disguised scraper, so Access stays the recommended final layer. main never uses this file.
import site from '../../src/worker.ts'
import { ROBOTS_TXT, ROBOTS_TAG, isBot } from './bot-policy.ts'

type Env = { ASSETS: { fetch(request: Request): Promise<Response> }, DB: unknown }

const plain = (body: string, status: number) => new Response(body, {
  status, headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' },
})

function tagged(response: Response): Response {
  const r = new Response(response.body, response)
  r.headers.set('X-Robots-Tag', ROBOTS_TAG)
  return r
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url)
    if (url.pathname === '/robots.txt') return tagged(plain(ROBOTS_TXT, 200))
    if (isBot(request.headers.get('user-agent'))) return tagged(plain('Not available.', 403))
    // Same split as run_worker_first in the shared config: dynamic routes go to the public Worker.
    const dynamic = url.pathname === '/health' || url.pathname.startsWith('/api/')
    return tagged(dynamic ? await site.fetch(request, env as never) : await env.ASSETS.fetch(request))
  },
}
