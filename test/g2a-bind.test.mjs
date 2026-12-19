// G2a binding tool (scripts/g2a-bind.mjs): append-only, exact association, private SQL folder. Synthetic values,
// a local in-memory D1 stand-in with the real ledger migrations; no network.
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync, readFileSync, statSync, existsSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'
import { bindSql, prepare, snapshotRows, checkBefore, checkAfter, readEnvFile, SNAPSHOT_SQL } from '../scripts/g2a-bind.mjs'
import { DatabaseSync } from 'node:sqlite'

const ROOT = new URL('..', import.meta.url).pathname.replace(/\/$/, '')
const WSP_A = 'wsp_' + 'a'.repeat(32), WSP_B = 'wsp_' + 'b'.repeat(32)
const OPR_A = 'opr_' + '1'.repeat(32), OPR_B = 'opr_' + '2'.repeat(32)
const SVC_A = 'c'.repeat(32) + '.access', SVC_B = 'd'.repeat(32) + '.access'
const NOW = '2026-12-19T12:00:00Z'

// A ledger with two operators and their workspaces, from the real migrations.
function ledger() {
  const db = new DatabaseSync(':memory:')
  db.exec('PRAGMA foreign_keys = ON')
  const dir = join(ROOT, 'migrations-ledger')
  for (const f of readdirSync(dir).filter(f => f.endsWith('.sql')).sort()) db.exec(readFileSync(join(dir, f), 'utf8'))
  for (const [o, w, n] of [[OPR_A, WSP_A, 'a'], [OPR_B, WSP_B, 'b']]) {
    db.prepare('INSERT INTO operators (id, access_sub, email, created_at) VALUES (?, ?, ?, ?)').run(o, `sub-${n}`, `${n}@synthetic.example`, NOW)
    db.prepare('INSERT INTO workspaces (id, operator_id, name, created_at) VALUES (?, ?, ?, ?)').run(w, o, `ws ${n}`, NOW)
  }
  return db
}
// What `wrangler d1 execute --command <snapshot> --json` prints, from the stand-in.
const snapshot = db => JSON.stringify([{results: db.prepare(SNAPSHOT_SQL).all().map(r => ({...r})), success: true, meta: {}}])

test('GB1. the statement is insert-only, takes the operator from the workspace, and refuses odd shapes', () => {
  const sql = bindSql(WSP_A, SVC_A, NOW)
  assert.match(sql, /^INSERT INTO operator_service_tokens .* SELECT id, operator_id, .* FROM workspaces WHERE id = .* AND status = 'active';\n$/)
  assert.doesNotMatch(sql, /UPDATE|DELETE|REPLACE|OR IGNORE|DROP/i)
  for (const [w, c, expected] of [
    ["wsp_a' OR 1=1 --", SVC_A, /--workspace/], [WSP_A.toUpperCase(), SVC_A, /--workspace/], ['opr_' + 'a'.repeat(32), SVC_A, /--workspace/],
    [WSP_A, "c'; DELETE FROM operators; --", /client ID/], [WSP_A, 'c'.repeat(32), /client ID/], [WSP_A, 'C'.repeat(32) + '.access', /client ID/]
  ]) assert.throws(() => bindSql(w, c, NOW), expected)
})

test('GB2. the SQL lives in a private folder: mode 700, files 600, created exclusively', () => {
  const base = mkdtempSync(join(tmpdir(), 'tlk-gb-'))
  const dir = prepare({workspace: WSP_A, clientId: SVC_A, nowIso: NOW, base})
  assert.equal(statSync(dir).mode & 0o777, 0o700)
  for (const f of ['bind.sql', 'expect.json']) assert.equal(statSync(join(dir, f)).mode & 0o777, 0o600, f)
  assert.ok(dir.split('/').at(-1).startsWith('tlk-g2a-bind-'))
  // A second prepare never reuses or overwrites a folder.
  assert.notEqual(prepare({workspace: WSP_A, clientId: SVC_A, nowIso: NOW, base}), dir)
})

test('GB3. a correct binding passes: exactly one new row, the expected workspace, its own operator, earlier rows unchanged', () => {
  const db = ledger()
  db.exec(bindSql(WSP_B, SVC_B, NOW))
  const before = checkBefore(snapshotRows(snapshot(db)), {workspace: WSP_A, clientId: SVC_A})
  db.exec(bindSql(WSP_A, SVC_A, NOW))
  assert.equal(checkAfter(snapshotRows(snapshot(db)), {workspace: WSP_A, clientId: SVC_A}, before), true)
})

test('GB4. append-only: an already bound token is refused before anything runs, and the database refuses a second row', () => {
  const db = ledger()
  db.exec(bindSql(WSP_A, SVC_A, NOW))
  assert.throws(() => checkBefore(snapshotRows(snapshot(db)), {workspace: WSP_B, clientId: SVC_A}), /already bound/)
  assert.throws(() => db.exec(bindSql(WSP_B, SVC_A, NOW)), /UNIQUE/)
})

test('GB5. the after check rejects every wrong outcome, not just a missing identity', () => {
  const expect = {workspace: WSP_A, clientId: SVC_A}
  const run = (setup, mutate) => {
    const db = ledger(); setup?.(db)
    const before = checkBefore(snapshotRows(snapshot(db)), expect)
    mutate(db)
    return () => checkAfter(snapshotRows(snapshot(db)), expect, before)
  }
  const ins = (w, o, c) => db => db.prepare('INSERT INTO operator_service_tokens (workspace_id, operator_id, access_service_identity, created_at) VALUES (?, ?, ?, ?)').run(w, o, c, NOW)
  // Nothing inserted (an inactive workspace makes the INSERT ... SELECT insert zero rows).
  assert.throws(run(db => db.exec(`UPDATE workspaces SET status = 'deleting' WHERE id = '${WSP_A}'`), db => db.exec(bindSql(WSP_A, SVC_A, NOW))), /exactly one new binding row, found 0/)
  // Bound to the other workspace: same identity, right count, wrong association.
  assert.throws(run(null, db => db.exec(bindSql(WSP_B, SVC_A, NOW))), /another workspace/)
  // Right workspace, another workspace's operator (a count by identity alone would pass this).
  assert.throws(run(null, ins(WSP_A, OPR_B, SVC_A)), /workspace's own operator/)
  // Two rows: this token plus another.
  assert.throws(run(null, db => { db.exec(bindSql(WSP_A, SVC_A, NOW)); db.exec(bindSql(WSP_B, SVC_B, NOW)) }), /found 2/)
  // An earlier row changed (revoked) while this one was added.
  assert.throws(run(db => db.exec(bindSql(WSP_B, SVC_B, NOW)), db => { db.exec(bindSql(WSP_A, SVC_A, NOW)); db.exec(`UPDATE operator_service_tokens SET revoked_at = '${NOW}' WHERE access_service_identity = '${SVC_B}'`) }), /earlier binding row changed/)
  // The new row revoked at once.
  assert.throws(run(null, db => { db.exec(bindSql(WSP_A, SVC_A, NOW)); db.exec(`UPDATE operator_service_tokens SET revoked_at = '${NOW}' WHERE access_service_identity = '${SVC_A}'`) }), /already revoked/)
  // An earlier row removed and this one added: count unchanged.
  assert.throws(run(db => db.exec(bindSql(WSP_B, SVC_B, NOW)), db => { db.exec(`DELETE FROM operator_service_tokens`); db.exec(bindSql(WSP_A, SVC_A, NOW)) }), /found 0/)
})

test('GB6. snapshot input must be exactly the snapshot query result', () => {
  for (const [text, expected] of [
    ['not json', /not Wrangler JSON/],
    [JSON.stringify([{results: [], success: false}]), /one successful/],
    [JSON.stringify([{results: [], success: true}, {results: [], success: true}]), /one successful/],
    [JSON.stringify([{results: [{access_service_identity: SVC_A}], success: true}]), /columns/]
  ]) assert.throws(() => snapshotRows(text), expected)
})

test('GB7. the env file: absolute, outside the repository, owner-only; values never printed', () => {
  const dir = mkdtempSync(join(tmpdir(), 'tlk-gb-env-')), file = join(dir, 'g2a.env')
  writeFileSync(file, `TLK_SVC_A_ID=${SVC_A}\nTLK_SVC_A_SECRET=synthetic-secret-value\n`, {mode: 0o600})
  assert.equal(readEnvFile(file).TLK_SVC_A_ID, SVC_A)
  assert.throws(() => readEnvFile('g2a.env'), /absolute/)
  assert.throws(() => readEnvFile(join(ROOT, 'g2a.env')), /inside the repository/)
  writeFileSync(join(dir, 'open.env'), 'X=1\n', {mode: 0o644})
  assert.throws(() => readEnvFile(join(dir, 'open.env')), /mode 600/)

  // The CLI end to end against the stand-in: prepare, before, insert, after; the folder is gone afterwards.
  const cli = (args, input) => execFileSync(process.execPath, [join(ROOT, 'scripts/g2a-bind.mjs'), ...args], {input, encoding: 'utf8', stdio: 'pipe'})
  const work = cli(['prepare', '--workspace', WSP_A, '--client-id-key', 'TLK_SVC_A_ID', '--env-file', file]).trim()
  const db = ledger()
  const printed = [cli(['before', '--dir', work], snapshot(db))]
  db.exec(readFileSync(join(work, 'bind.sql'), 'utf8'))
  printed.push(cli(['after', '--dir', work], snapshot(db)))
  assert.match(printed[1], /after ok/)
  assert.equal(existsSync(work), false, 'the folder is deleted after the check')
  for (const p of printed) for (const v of [SVC_A, WSP_A, OPR_A, 'synthetic-secret-value']) assert.ok(!p.includes(v), 'no identifier printed')
  // A failing after check also deletes the folder.
  const work2 = cli(['prepare', '--workspace', WSP_B, '--client-id-key', 'TLK_SVC_A_ID', '--env-file', file]).trim()
  const db2 = ledger()
  cli(['before', '--dir', work2], snapshot(db2))
  let failed = ''
  try { cli(['after', '--dir', work2], snapshot(db2)) } catch (e) { failed = e.stderr }
  assert.match(failed, /found 0/)
  assert.equal(existsSync(work2), false)
  assert.throws(() => cli(['before', '--dir', dir], '[]'), /made by prepare/)
})
