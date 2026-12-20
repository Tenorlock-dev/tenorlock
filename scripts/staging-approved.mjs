// The approved staging mapping (P8 G1): the owner's record of the intended account, the approved staging hostname
// and the two staging databases. It lives outside Git, in a private file named by TLK_APPROVED, and holds no
// secret, only identifiers. The deploy lint and scripts/staging-verify.mjs check every rendered config and every
// write against it, so an expected value never comes from the thing being checked.
//
//   {"version": 1, "account_id": "<32 hex>", "staging_host": "<approved hostname>",
//    "d1": {"LEDGER": {"name": "tenorlock-ledger-staging", "id": null},
//           "CONTROL": {"name": "tenorlock-control-staging", "id": null}}}
//
// IDs stay null until each database is created; `staging-verify.mjs capture` then records the ID straight from the
// creation output. An ID, once recorded, is never overwritten by these scripts.
import { readFileSync, writeFileSync, renameSync, lstatSync, openSync, closeSync, unlinkSync } from 'node:fs'
import { dirname, isAbsolute, join, resolve, basename } from 'node:path'
import { publicResources, validateApproved, validateRehearsal } from './deploy-lint.mjs'

const ROOT = resolve(new URL('..', import.meta.url).pathname)

// A path for the mapping: absolute, outside the repository (or under its untracked .wrangler/), a regular file
// that only its owner can read or write.
export function approvedPath(path) {
  if (typeof path !== 'string' || !isAbsolute(path)) throw new Error('TLK_APPROVED must be an absolute path')
  const abs = resolve(path)
  const inRepo = abs === ROOT || abs.startsWith(ROOT + '/')
  if (inRepo && !abs.startsWith(join(ROOT, '.wrangler') + '/')) throw new Error('the approved mapping may not live inside the repository outside .wrangler/')
  return abs
}

export function loadApproved(path, {publicBase = ROOT} = {}) {
  const abs = approvedPath(path)
  let st
  try { st = lstatSync(abs) } catch { throw new Error('the approved mapping is missing or unreadable') }
  if (!st.isFile()) throw new Error('the approved mapping must be a regular file (not a link or folder)')
  if ((st.mode & 0o077) !== 0) throw new Error('the approved mapping must be readable and writable by its owner only (mode 600)')
  let mapping
  try { mapping = JSON.parse(readFileSync(abs, 'utf8')) } catch { throw new Error('the approved mapping is malformed') }
  const problems = validateApproved(mapping, publicResources(publicBase))
  if (problems.length) throw new Error(problems.join('; '))
  return mapping
}

// The approved rehearsal mapping (G2c), named by TLK_REHEARSAL: the same file rules, checked against the staging
// mapping so the two share nothing but the account.
//   {"version": 1, "account_id": "<staging account>", "rehearsal_host": "<hostname>", "access_aud": "<64 hex>",
//    "d1": {"LEDGER": {"name": "tenorlock-ledger-rehearsal", "id": null}, "CONTROL": {"name": "tenorlock-control-rehearsal", "id": null}}}
export function loadRehearsal(path, staging, {publicBase = ROOT} = {}) {
  const abs = approvedPath(path)
  let st
  try { st = lstatSync(abs) } catch { throw new Error('the rehearsal mapping is missing or unreadable') }
  if (!st.isFile()) throw new Error('the rehearsal mapping must be a regular file (not a link or folder)')
  if ((st.mode & 0o077) !== 0) throw new Error('the rehearsal mapping must be readable and writable by its owner only (mode 600)')
  let mapping
  try { mapping = JSON.parse(readFileSync(abs, 'utf8')) } catch { throw new Error('the rehearsal mapping is malformed') }
  const problems = validateRehearsal(mapping, staging, publicResources(publicBase))
  if (problems.length) throw new Error(problems.join('; '))
  return mapping
}
export function saveRehearsal(path, mapping, staging, {publicBase = ROOT} = {}) {
  const problems = validateRehearsal(mapping, staging, publicResources(publicBase))
  if (problems.length) throw new Error(problems.join('; '))
  writeOwnerOnly(approvedPath(path), mapping)
}

// Replaces the file in one step: a new file created exclusively with mode 600, then renamed over the old one.
export function saveApproved(path, mapping, {publicBase = ROOT} = {}) {
  const abs = approvedPath(path)
  const problems = validateApproved(mapping, publicResources(publicBase))
  if (problems.length) throw new Error(problems.join('; '))
  writeOwnerOnly(abs, mapping)
}
function writeOwnerOnly(abs, mapping) {
  const tmp = join(dirname(abs), `.${basename(abs)}.${process.pid}.tmp`)
  const fd = openSync(tmp, 'wx', 0o600)
  try { writeFileSync(fd, JSON.stringify(mapping, null, 2) + '\n') } finally { closeSync(fd) }
  try { renameSync(tmp, abs) } catch (e) { try { unlinkSync(tmp) } catch {} throw e }
}
