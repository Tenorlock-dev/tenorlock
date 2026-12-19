// G2a binding tool (P8 G2a, not part of the G1 candidate). It binds one Access service token to one workspace in
// tenorlock-ledger-staging, append-only, and proves the result: exactly one new row, with the expected identity,
// workspace and that workspace's own operator, and every earlier row unchanged. It never runs Wrangler and never
// touches the network: the owner runs each Wrangler command it names. It prints no identifier.
//
//   node scripts/g2a-bind.mjs prepare --workspace <wsp_…> --client-id-key TLK_SVC_A_ID --env-file <G2A_ENV>
//       creates a private folder (mode 700) holding bind.sql (mode 600, created exclusively) and the expectation;
//       prints the folder's path
//   node scripts/g2a-bind.mjs snapshot-sql
//       prints the read-only snapshot query (it names no identifier, so it can go on a command line)
//   wrangler d1 execute tenorlock-ledger-staging --remote -c <n> --command "<snapshot>" --json | node scripts/g2a-bind.mjs before --dir <dir>
//   wrangler d1 execute tenorlock-ledger-staging --remote -c <n> --file <dir>/bind.sql
//   wrangler d1 execute tenorlock-ledger-staging --remote -c <n> --command "<snapshot>" --json | node scripts/g2a-bind.mjs after --dir <dir>
//       verifies, then deletes the folder whatever the result
//   node scripts/g2a-bind.mjs cleanup --dir <dir>
//
// Why a snapshot and not the insert's own result: `d1 execute --remote --file` runs through D1's import, which
// reports only totals (rows written include index rows), so "exactly one row" is shown by comparing snapshots.
// Removing a binding narrows access and would bypass the CONTROL narrowing chain and the recovery checkpoint, so this tool never edits or deletes.
import { readFileSync, writeFileSync, mkdtempSync, openSync, closeSync, rmSync, lstatSync, chmodSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve, isAbsolute } from 'node:path'

const ROOT = resolve(new URL('..', import.meta.url).pathname)
export const WORKSPACE = /^wsp_[0-9a-f]{32}$/
export const CLIENT_ID = /^[0-9a-f]{32}\.access$/
export const SNAPSHOT_SQL = 'SELECT s.workspace_id, s.operator_id, s.access_service_identity, s.revoked_at, w.operator_id AS workspace_operator, w.status AS workspace_status ' +
  'FROM operator_service_tokens s LEFT JOIN workspaces w ON w.id = s.workspace_id ORDER BY s.access_service_identity'
const DIR_PREFIX = 'tlk-g2a-bind-'

class Refused extends Error {}
const refuse = message => { throw new Refused(message) }
const outsideRepo = p => { const a = resolve(p); return a !== ROOT && !a.startsWith(ROOT + '/') }

// KEY=VALUE lines from the owner's env file: owner-only, outside the repository. Values are never printed.
export function readEnvFile(path) {
  if (!path || !isAbsolute(path)) refuse('--env-file must be an absolute path')
  if (!outsideRepo(path)) refuse('the env file may not live inside the repository')
  let st
  try { st = lstatSync(path) } catch { refuse('the env file is missing') }
  if (!st.isFile()) refuse('the env file must be a regular file')
  if ((st.mode & 0o077) !== 0) refuse('the env file must be owner-only (mode 600)')
  const out = {}
  for (const line of readFileSync(path, 'utf8').split('\n')) {
    const m = /^([A-Z][A-Z0-9_]*)=(.*)$/.exec(line.trim())
    if (m) out[m[1]] = m[2]
  }
  return out
}

// The one statement: insert only, the operator taken from the workspace itself, only for an active workspace.
// Both values were checked against strict shapes, so the literal SQL cannot carry anything else.
export function bindSql(workspace, clientId, nowIso) {
  if (!WORKSPACE.test(workspace)) refuse('--workspace must be wsp_ followed by 32 lowercase hex characters')
  if (!CLIENT_ID.test(clientId)) refuse('the client ID must be 32 lowercase hex characters followed by .access')
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/.test(nowIso)) refuse('bad timestamp')
  return `INSERT INTO operator_service_tokens (workspace_id, operator_id, access_service_identity, created_at) ` +
    `SELECT id, operator_id, '${clientId}', '${nowIso}' FROM workspaces WHERE id = '${workspace}' AND status = 'active';\n`
}

export function prepare({workspace, clientId, nowIso, base = tmpdir()}) {
  const sql = bindSql(workspace, clientId, nowIso)
  const dir = mkdtempSync(join(base, DIR_PREFIX))
  chmodSync(dir, 0o700)
  const write = (name, text) => { const fd = openSync(join(dir, name), 'wx', 0o600); try { writeFileSync(fd, text) } finally { closeSync(fd) } }
  write('bind.sql', sql)
  write('expect.json', JSON.stringify({workspace, clientId}))
  return dir
}

function privateDir(dir) {
  if (!dir || !isAbsolute(dir) || !resolve(dir).split('/').at(-1).startsWith(DIR_PREFIX)) refuse('--dir must be a folder made by prepare')
  let st
  try { st = lstatSync(dir) } catch { refuse('the folder is missing (already cleaned up?)') }
  if (!st.isDirectory() || (st.mode & 0o077) !== 0) refuse('the folder must be a private directory (mode 700)')
  return dir
}

// The rows from `wrangler d1 execute --json` for the snapshot query: exactly one statement result, successful.
export function snapshotRows(wranglerJson) {
  let parsed
  try { parsed = JSON.parse(wranglerJson) } catch { refuse('the snapshot is not Wrangler JSON output') }
  if (!Array.isArray(parsed) || parsed.length !== 1 || parsed[0]?.success !== true || !Array.isArray(parsed[0].results)) refuse('the snapshot must be one successful statement result')
  const keys = ['access_service_identity', 'operator_id', 'revoked_at', 'workspace_id', 'workspace_operator', 'workspace_status']
  for (const row of parsed[0].results) if (JSON.stringify(Object.keys(row).sort()) !== JSON.stringify(keys)) refuse('the snapshot rows do not have the snapshot query\'s columns')
  return parsed[0].results
}

// Before the insert: the identity is not bound yet (append-only: a second binding is never made).
export function checkBefore(rows, expect) {
  if (rows.some(r => r.access_service_identity === expect.clientId)) refuse('this service token is already bound; bindings are append-only, so nothing is done')
  return {count: rows.length, digest: JSON.stringify(rows)}
}

// After the insert: exactly one new row, the expected identity, workspace and that workspace's operator, not
// revoked, the workspace active; every earlier row unchanged.
export function checkAfter(rows, expect, before) {
  if (rows.length !== before.count + 1) refuse(`expected exactly one new binding row, found ${rows.length - before.count}`)
  const mine = rows.filter(r => r.access_service_identity === expect.clientId)
  if (mine.length !== 1) refuse('the new binding row for this token is missing or duplicated')
  const r = mine[0]
  if (r.workspace_id !== expect.workspace) refuse('the token is bound to another workspace')
  if (!r.workspace_operator || r.operator_id !== r.workspace_operator) refuse('the binding\'s operator is not the workspace\'s own operator')
  if (r.revoked_at !== null) refuse('the new binding is already revoked')
  if (r.workspace_status !== 'active') refuse('the workspace is not active')
  const others = rows.filter(x => x.access_service_identity !== expect.clientId)
  if (JSON.stringify(others) !== before.digest) refuse('an earlier binding row changed')
  return true
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const [cmd, ...args] = process.argv.slice(2)
  const opt = k => args.includes('--' + k) ? args[args.indexOf('--' + k) + 1] : undefined
  let dir
  try {
    if (cmd === 'snapshot-sql') { console.log(SNAPSHOT_SQL) }
    else if (cmd === 'prepare') {
      const key = opt('client-id-key')
      if (!/^TLK_SVC_[AB]_ID$/.test(key ?? '')) refuse('--client-id-key must be TLK_SVC_A_ID or TLK_SVC_B_ID')
      const clientId = readEnvFile(opt('env-file'))[key]
      if (!clientId) refuse(`${key} is not in the env file`)
      console.log(prepare({workspace: opt('workspace'), clientId, nowIso: new Date().toISOString().slice(0, 19) + 'Z'}))
    } else if (cmd === 'before' || cmd === 'after') {
      dir = privateDir(opt('dir'))
      const expect = JSON.parse(readFileSync(join(dir, 'expect.json'), 'utf8'))
      const rows = snapshotRows(readFileSync(0, 'utf8'))
      if (cmd === 'before') {
        const fd = openSync(join(dir, 'before.json'), 'wx', 0o600)
        try { writeFileSync(fd, JSON.stringify(checkBefore(rows, expect))) } finally { closeSync(fd) }
        console.log(`bind: before ok (${rows.length} existing binding rows; this token unbound). Now run the --file step.`)
      } else {
        let before
        try { before = JSON.parse(readFileSync(join(dir, 'before.json'), 'utf8')) } catch { refuse('run the before step first') }
        try { checkAfter(rows, expect, before) } finally { rmSync(dir, {recursive: true, force: true}) }
        console.log('bind: after ok (exactly one new row: the expected token, workspace and operator; earlier rows unchanged). Folder deleted.')
      }
    } else if (cmd === 'cleanup') {
      rmSync(privateDir(opt('dir')), {recursive: true, force: true})
      console.log('bind: folder deleted')
    } else refuse('usage: g2a-bind.mjs prepare|snapshot-sql|before|after|cleanup ...')
  } catch (e) {
    console.error(`bind: refused: ${e instanceof Refused ? e.message : 'unexpected error'}`)
    process.exit(1)
  }
}
