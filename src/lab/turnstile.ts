// Cloudflare Turnstile siteverify for the challenge route. Fails closed: any network failure, timeout, malformed
// reply, unsuccessful result, or a hostname or action other than this lab's refuses. No retry. The visitor's IP
// is not sent.
import { TURNSTILE_ACTION } from './config.ts'

// The token the local stub accepts (config.ts, turnstileMode). Worthless anywhere else: a configuration that is not
// local and testnet refuses the stub mode itself.
export const LOCAL_STUB_TOKEN = 'local-stub-token'

export const SITEVERIFY_URL = 'https://challenges.cloudflare.com/turnstile/v0/siteverify'

export async function turnstileOk(fetcher: typeof fetch, input: {secret: string, token: unknown, hostname: string},
  timeoutMs = 3000): Promise<boolean> {
  if (typeof input.token !== 'string' || input.token.length < 1 || input.token.length > 2048) return false
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const body = new FormData()
    body.set('secret', input.secret)
    body.set('response', input.token)
    const response = await fetcher(SITEVERIFY_URL, {method: 'POST', body, redirect: 'manual', signal: controller.signal})
    if (response.status !== 200) return false
    const text = await response.text()
    if (text.length > 8192) return false
    const data = JSON.parse(text) as {success?: unknown, hostname?: unknown, action?: unknown}
    return data !== null && typeof data === 'object' && data.success === true && data.hostname === input.hostname && data.action === TURNSTILE_ACTION
  } catch {
    return false
  } finally {
    clearTimeout(timer)
  }
}
