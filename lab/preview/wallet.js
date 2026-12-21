// tenorlock-preview-wallet: the synthetic test wallet of the local preview (lab/preview.mjs). Never part of the lab
// build or of production. An EIP-6963 / EIP-1193 provider for two synthetic accounts whose keys stay in the preview
// process: signing is a request to /__preview/sign on the same origin. A small panel on the page stands in for a
// wallet's own window: it shows which account is active and asks before sharing the account or signing. Example
// numbers come from the page's own "Try an example" button.
const NAME = 'Synthetic test wallet'
const accounts = await (await fetch('/__preview/accounts', {cache: 'no-store'})).json()
let active = 0
let connected = false
const listeners = new Set()

const el = (tag, attrs = {}, ...children) => {
  const node = document.createElement(tag)
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v)
  node.append(...children)
  return node
}
const rpcError = (code, message) => Object.assign(new Error(message), {code})

// ---- The panel --------------------------------------------------------------------------------------------
const select = el('select', {id: 'preview-account'}, ...accounts.map((a, i) => el('option', {value: String(i)}, a.label)))
const address = el('p', {class: 'pw-mono'})
const prompt = el('div', {class: 'pw-prompt', hidden: ''})
const panel = el('aside', {class: 'pw', 'aria-label': `${NAME} (preview only)`},
  el('p', {class: 'pw-title'}, `${NAME} · preview only, synthetic keys`),
  el('label', {for: 'preview-account'}, 'Active account'), select, address, prompt)
const showAccount = () => { address.textContent = accounts[active].address }
showAccount()
document.body.append(panel)

select.addEventListener('change', () => {
  active = Number(select.value)
  showAccount()
  if (connected) for (const fn of listeners) fn([accounts[active].address])
})

// Asks in the panel; resolves true on Approve, false on Reject.
function ask(title, detail, approve) {
  return new Promise(resolve => {
    const yes = el('button', {type: 'button', class: 'pw-yes'}, approve)
    const no = el('button', {type: 'button'}, 'Reject')
    const done = answer => { prompt.hidden = true; prompt.replaceChildren(); resolve(answer) }
    yes.addEventListener('click', () => done(true))
    no.addEventListener('click', () => done(false))
    prompt.replaceChildren(el('p', {class: 'pw-ask'}, title), ...(detail ? [el('pre', {tabindex: '0', 'aria-label': 'Details'}, detail)] : []), el('p', {class: 'pw-buttons'}, yes, no))
    prompt.hidden = false
    yes.focus()
  })
}

// ---- The provider -----------------------------------------------------------------------------------------
const provider = Object.freeze({
  async request({method, params = []}) {
    if (method === 'eth_chainId') return '0xb626'
    if (method === 'eth_accounts') return connected ? [accounts[active].address] : []
    if (method === 'eth_requestAccounts') {
      if (!await ask('Share your account with this site?', accounts[active].address, 'Share')) throw rpcError(4001, 'User rejected the request.')
      connected = true
      return [accounts[active].address]
    }
    if (method === 'personal_sign') {
      const [data, who] = params
      if (!connected || typeof who !== 'string' || who.toLowerCase() !== accounts[active].address.toLowerCase()) throw rpcError(4100, 'Unauthorized account.')
      const text = new TextDecoder().decode(Uint8Array.from(String(data).slice(2).match(/../g) ?? [], b => parseInt(b, 16)))
      if (!await ask('Sign this message?', text, 'Sign')) throw rpcError(4001, 'User rejected the request.')
      const r = await fetch('/__preview/sign', {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify({address: who, data})})
      if (!r.ok) throw rpcError(-32603, 'Signing failed.')
      return (await r.json()).signature
    }
    throw rpcError(4200, `Unsupported method: ${method}`)
  },
  on(event, fn) { if (event === 'accountsChanged') listeners.add(fn) },
  removeListener(event, fn) { listeners.delete(fn) }
})

const info = Object.freeze({uuid: crypto.randomUUID(), name: NAME, rdns: 'local.preview.synthetic',
  icon: 'data:image/svg+xml,%3Csvg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1 1"/%3E'})
const announce = () => window.dispatchEvent(new CustomEvent('eip6963:announceProvider', {detail: Object.freeze({info, provider})}))
window.addEventListener('eip6963:requestProvider', announce)
announce()

