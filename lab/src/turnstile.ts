// The human check before a challenge. Locally (this page served from localhost or 127.0.0.1) a fixed stub token
// stands in for the widget, because loading the real widget needs the network; the Worker accepts the stub only in
// a local testnet configuration, so the token is worthless anywhere else. Elsewhere the real widget is rendered
// explicitly with the site key given at build time; without one the holder check reports that it is not ready.
export const LOCAL_STUB_TOKEN = 'local-stub-token'
const WIDGET_URL = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit'

type TurnstileApi = {render(el: HTMLElement, options: Record<string, unknown>): string, remove(id: string): void}
declare global { interface Window { turnstile?: TurnstileApi } }

export const isLocalPage = (hostname = location.hostname) => hostname === 'localhost' || hostname === '127.0.0.1'

let loading: Promise<TurnstileApi> | null = null
function loadWidget(): Promise<TurnstileApi> {
  loading ??= new Promise((resolve, reject) => {
    const script = document.createElement('script')
    script.src = WIDGET_URL
    script.async = true
    script.onload = () => window.turnstile ? resolve(window.turnstile) : reject(new Error('turnstile'))
    script.onerror = () => { loading = null; reject(new Error('turnstile')) }
    document.head.append(script)
  })
  return loading
}

// Resolves with a token, or null when no check can run here.
export async function humanCheck(container: HTMLElement): Promise<string | null> {
  if (isLocalPage()) return LOCAL_STUB_TOKEN
  const sitekey = import.meta.env.VITE_TURNSTILE_SITEKEY
  if (!sitekey) return null
  const api = await loadWidget()
  return new Promise(resolve => {
    const id = api.render(container, {sitekey, action: 'lab_challenge', callback: (token: string) => { api.remove(id); resolve(token) },
      'error-callback': () => { api.remove(id); resolve(null) }, 'expired-callback': () => { api.remove(id); resolve(null) }})
  })
}
