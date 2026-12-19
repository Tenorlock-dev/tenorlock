// C0, the restricted fallback (D32 item 1). The first artifact ever deployed as tenorlock-app, and the rollback
// target that can never reach data: it has no bindings, variables, secrets, assets, schedules or routes of its own
// (wrangler.c0.jsonc), imports nothing, and answers every request, on every path and method, with the same 503.
// The first build that can reach data is version N (wrangler.app.jsonc), deployed only after C0.
const HEADERS: Record<string, string> = {
  'content-type': 'application/json; charset=utf-8',
  'cache-control': 'no-store',
  'x-content-type-options': 'nosniff',
  'x-frame-options': 'DENY',
  'referrer-policy': 'no-referrer',
  'x-robots-tag': 'noindex, nofollow',
  'content-security-policy': "default-src 'none'; frame-ancestors 'none'"
}
const C0_BODY = '{"error":"unavailable"}'

export default {
  fetch(request: Request): Response {
    return new Response(request.method === 'HEAD' ? null : C0_BODY, {status: 503, headers: HEADERS})
  }
}
