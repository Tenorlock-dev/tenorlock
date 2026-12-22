// Checks the values a renderer fills into one block of deploy/lab.production.template.jsonc, before it writes any
// file. Pure: it is given every value and every taken hostname, and reads no file, environment or network. The Worker
// checks its own settings again at run time (a wrong token fact or cap is refused there and the holder routes stay
// closed), but three values never reach the Worker's settings and must be stopped here:
//   the database ID   an empty one would let Wrangler provision a fresh database; only a lowercase UUID is accepted,
//                     never the all-zero one, one another Worker here uses, or the production database for the rehearsal
//   the namespace ID  a rate-limit namespace is a positive integer, never another Worker's or the production one for
//                     the rehearsal
//   the lab host      exactly the one host planned for that environment (LAB_HOSTS). On its own, and still in force
//                     if LAB_HOSTS is edited: a lowercase subdomain of the owner's own (three labels or more), never an
//                     IP address, a workers.dev or pages.dev name, the public site's apex or www host, any host the
//                     caller lists or the other block's lab host
// The renderer (deploy/lab-render.mjs) calls checkLabBlocks with both blocks' values and the public site's hosts, or
// checkLabRehearsal while no production resource exists, before it writes anything.
export const LAB_VALUE_NAMES = {
  production: ['HOLDER_THRESHOLD', 'LAB_DB_ID', 'LAB_HOST', 'RATE_LIMIT_NAMESPACE_ID', 'RPC_DAILY_CAP', 'TOKEN_ADDRESS', 'TOKEN_DECIMALS'],
  rehearsal: ['REHEARSAL_HOLDER_THRESHOLD', 'REHEARSAL_LAB_DB_ID', 'REHEARSAL_LAB_HOST', 'REHEARSAL_RATE_LIMIT_NAMESPACE_ID',
    'REHEARSAL_RPC_DAILY_CAP', 'REHEARSAL_TOKEN_ADDRESS', 'REHEARSAL_TOKEN_DECIMALS']
}
// The one hostname of each environment. A planning choice: to change a host, edit this one line
// (test LWR12 pins the same two names).
export const LAB_HOSTS = Object.freeze({production: 'lab.tenorlock.com', rehearsal: 'lab-rehearsal.tenorlock.com'})
// The public site's apex: it and its www host are never a lab host, whatever the caller passes.
export const PUBLIC_APEX = ['tenorlock.com']
// IDs other Workers of this repository already use (its other Wrangler configurations; a test keeps this list
// complete). The lab must never bind another Worker's database or share its rate-limit namespace.
export const REPOSITORY_IDS = {
  databases: ['00000000-0000-0000-0000-000000000000', '00000000-0000-0000-0000-000000000001', '00000000-0000-0000-0000-000000000002',
    '0147f845-bb9f-4392-9cb4-3120580fad8c', '05a23682-1455-4715-91b5-62d1f8950fe0'],
  namespaces: ['4601']
}
// Platform default domains: a lab host is always the owner's own name.
const PLATFORM_DOMAINS = ['workers.dev', 'pages.dev']
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const NO_DATABASE = '00000000-0000-0000-0000-000000000000'
const NAMESPACE = /^[1-9][0-9]{0,9}$/
// A lowercase DNS name of two or more labels whose last label has a letter, so never an IP address.
// A lab host is a subdomain: three labels or more.
const SUBDOMAIN = /^[^.]+\.[^.]+\.[^.]+/
const HOST = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+(?=[a-z0-9-]*[a-z])[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/
// Every value is plain: letters, digits, dots and hyphens only. No quote, backslash, brace, space or line break can
// reach a rendered file, however the renderer writes it.
const PLAIN = /^[A-Za-z0-9.-]+$/

const publicHost = host => PUBLIC_APEX.some(apex => host === apex || host === `www.${apex}`)
const platformHost = host => PLATFORM_DOMAINS.some(domain => host === domain || host.endsWith(`.${domain}`))
// The second layer: what no lab host may be, whatever LAB_HOSTS says.
const refusedHost = (host, taken) => !HOST.test(host) || !SUBDOMAIN.test(host) || taken.includes(host) || publicHost(host) || platformHost(host)

export class LabValuesError extends Error {
  constructor(field) { super(`lab values: ${field}`); this.field = field }
}

// Throws LabValuesError naming the first value refused. taken: the public site's apex and hosts, and the other lab
// block's host when it is known (checkLabBlocks passes it).
export function checkLabValues(kind, values, {taken}) {
  const names = Object.hasOwn(LAB_VALUE_NAMES, kind) ? LAB_VALUE_NAMES[kind] : null
  if (!names) throw new LabValuesError('kind')
  if (!Array.isArray(taken) || taken.length === 0 || !taken.every(h => typeof h === 'string' && HOST.test(h))) throw new LabValuesError('taken')
  if (!values || typeof values !== 'object') throw new LabValuesError('values')
  for (const key of Object.keys(values)) if (!names.includes(key)) throw new LabValuesError(key)
  for (const name of names) {
    const value = Object.hasOwn(values, name) ? values[name] : undefined
    if (typeof value !== 'string' || !PLAIN.test(value)) throw new LabValuesError(name)
    const role = name.replace(/^REHEARSAL_/, '')
    if (role === 'LAB_DB_ID' && (!UUID.test(value) || value === NO_DATABASE || REPOSITORY_IDS.databases.includes(value))) throw new LabValuesError(name)
    if (role === 'RATE_LIMIT_NAMESPACE_ID' && (!NAMESPACE.test(value) || REPOSITORY_IDS.namespaces.includes(value))) throw new LabValuesError(name)
    if (role === 'LAB_HOST' && (refusedHost(value, taken) || value !== LAB_HOSTS[kind])) throw new LabValuesError(name)
  }
}

// Checks both blocks together, as a renderer must: each one on its own, the lab hosts against each other, and the
// rehearsal never sharing the production database or rate-limit namespace.
export function checkLabBlocks(blocks, {publicHosts}) {
  for (const kind of ['production', 'rehearsal']) if (!blocks || !Object.hasOwn(blocks, kind)) throw new LabValuesError(kind)
  const {production, rehearsal} = blocks
  checkLabValues('production', production, {taken: publicHosts})
  checkLabValues('rehearsal', rehearsal, {taken: [...publicHosts, production.LAB_HOST]})
  if (rehearsal.REHEARSAL_LAB_DB_ID === production.LAB_DB_ID) throw new LabValuesError('REHEARSAL_LAB_DB_ID')
  if (rehearsal.REHEARSAL_RATE_LIMIT_NAMESPACE_ID === production.RATE_LIMIT_NAMESPACE_ID) throw new LabValuesError('REHEARSAL_RATE_LIMIT_NAMESPACE_ID')
}

// The rehearsal on its own, for the stage before any production resource exists. There is no production ID to compare
// with yet; the production host is known already and stays refused.
export function checkLabRehearsal(rehearsal, {publicHosts}) {
  checkLabValues('rehearsal', rehearsal, {taken: [...publicHosts, LAB_HOSTS.production]})
}
