// G2a local rehearsal (Q4b): runs the whole G2a probe sequence, with the real binding tool, against the real app
// and checkpoint Workers in workerd behind the G2a Access stand-in (scripts/g2a-local.mjs). Chain reads off.
// Synthetic identities only; nothing leaves 127.0.0.1.
//
//   node scripts/g2a-rehearse.mjs            exit 0 only if every step holds
//
// The probe and the binding tool run as separate processes with their own CLIs, exactly as the owner would run
// them, in local mode; only `wrangler d1 execute --remote` becomes `--local`. Their journal, env file and records
// live in a private temporary folder outside the repository, deleted at the end unless G2A_KEEP=1.
import { execFileSync, spawn } from 'node:child_process'
import { mkdtempSync, chmodSync, writeFileSync, readFileSync, appendFileSync, rmSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { startStack, TEAM } from './g2a-local.mjs'
import { CAP, PER_MINUTE } from './g2a-probe.mjs'
import { SNAPSHOT_SQL } from './g2a-bind.mjs'
import { importDocument } from './g2a-import.mjs'

const ROOT = new URL('..', import.meta.url).pathname
const W = mkdtempSync(join(tmpdir(), 'tlk-g2a-rehearse-')); chmodSync(W, 0o700)
const ENV = join(W, 'g2a.env'), JOURNAL = join(W, 'journal.jsonl')
const results = []
const ok = (name, detail = '') => { results.push({name, ok: true, detail}); console.log(`ok  ${name}${detail ? ': ' + detail : ''}`) }
const fail = msg => { throw new Error(msg) }
// Tools that never touch the network (bind, journal init and status) run synchronously.
const node = (args, input) => {
  try { return {code: 0, out: execFileSync('node', args, {cwd: ROOT, input, stdio: ['pipe', 'pipe', 'pipe']}).toString()} }
  catch (e) { return {code: e.status ?? 1, out: `${e.stdout ?? ''}${e.stderr ?? ''}`} }
}
// The probe runs asynchronously: the Access stand-in lives in this process and must keep answering meanwhile.
const nodeAsync = args => new Promise(res => {
  const c = spawn('node', args, {cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe']})
  let out = ''
  c.stdout.on('data', d => { out += d }); c.stderr.on('data', d => { out += d })
  c.on('close', code => res({code, out}))
})

const stack = await startStack({persist: `${ROOT}.wrangler/g2a-rehearse-${Date.now()}`, portBase: Number(process.env.G2A_PORT_BASE ?? 8820)})
const O = stack.origin
const wrangler = args => execFileSync('npx', ['wrangler', ...args], {cwd: ROOT, env: {...process.env, WRANGLER_SEND_METRICS: 'false'}, stdio: ['ignore', 'pipe', 'pipe']}).toString()
let exitCode = 1
try {
  // ---------- operators, wallets, agents (the operators' browser steps, through the stand-in) ----------
  const cookie = {A: stack.signIn('A'), B: stack.signIn('B')}
  const api = async (x, method, path, body) => {
    const headers = {cookie: cookie[x], ...(body === undefined ? {} : {'content-type': 'application/json', 'x-tenorlock-request': '1', origin: O})}
    const r = await fetch(O + path, {method, headers, body: body === undefined ? undefined : JSON.stringify(body)})
    const json = await r.json().catch(() => null)
    if (r.status >= 300) fail(`${x} ${method} ${path}: ${r.status} ${JSON.stringify(json)}`)
    return json
  }
  const me = {A: await api('A', 'GET', '/api/v1/me'), B: await api('B', 'GET', '/api/v1/me')}
  if (me.A.workspace.id === me.B.workspace.id) fail('the two operators share a workspace')
  ok('operator sign-ins', 'two operators, two workspaces')
  const addr = n => '0x' + n.toString(16).padStart(40, '0')
  const wallet = async (x, n, label) => (await api(x, 'POST', '/api/v1/wallets', {address: addr(n), label})).id
  const W_A = await wallet('A', 0xa1, 'Synthetic A'), W_G = await wallet('A', 0xa2, 'Synthetic G'), W_B = await wallet('B', 0xb1, 'Synthetic B')
  const TOOLS = ['get_balances', 'get_commitments', 'get_available_funds', 'check_affordability', 'get_commitment_schedule', 'get_data_coverage']
  const exp = new Date(Date.now() + 7 * 864e5).toISOString().slice(0, 19) + 'Z'
  const agent = async (x, name, walletId) => {
    const a = await api(x, 'POST', '/api/v1/agents', {name, expires_at: exp})
    await api(x, 'PUT', `/api/v1/agents/item/grants?id=${a.agent.id}`, {grants: [{kind: 'wallet', value: walletId}, ...TOOLS.map(value => ({kind: 'tool', value}))]})
    return {id: a.agent.id, token: a.token}
  }
  const ag = {A: await agent('A', 'agent A', W_A), R: await agent('A', 'agent R', W_A), G: await agent('A', 'agent G', W_G), B: await agent('B', 'agent B', W_B)}
  ok('wallets and agents', 'workspace A: agents A, R, G; workspace B: agent B; six tools each')

  const t = stack.tokens
  writeFileSync(ENV, [`TLK_SVC_A_ID=${t.A.id}`, `TLK_SVC_A_SECRET=${t.A.secret}`, `TLK_SVC_B_ID=${t.B.id}`, `TLK_SVC_B_SECRET=${t.B.secret}`,
    ...Object.entries(ag).map(([k, v]) => `TLK_BEARER_${k}=${v.token}`), `TLK_WALLET_A=${W_A}`, `TLK_WALLET_G=${W_G}`, `TLK_ACCESS_TEAM=${TEAM}`, ''].join('\n'), {mode: 0o600})
  const secretValues = readFileSync(ENV, 'utf8').split('\n').map(l => l.split('=').slice(1).join('=')).filter(v => v.length >= 6)

  // ---------- the probe, as the owner runs it ----------
  if (node(['scripts/g2a-probe.mjs', 'init', '--state', JOURNAL]).code !== 0) fail('journal init failed')
  let runN = 0
  const counts = {}
  const probe = async (group, extra = [], expectPass = true) => {
    const out = join(W, `${++runN}-${group}.json`)
    const r = await nodeAsync(['scripts/g2a-probe.mjs', 'run', '--mode', 'local', '--origin', O, '--state', JOURNAL, '--env-file', ENV, '--out', out, '--group', group, ...extra])
    const leaked = secretValues.filter(v => r.out.includes(v))
    if (leaked.length) fail(`the probe printed ${leaked.length} secret value(s)`)
    if ((r.code === 0) !== expectPass) fail(`probe ${group} ${extra.join(' ')}: expected ${expectPass ? 'pass' : 'stop'}, got:\n${r.out}`)
    const rep = JSON.parse(readFileSync(out, 'utf8'))
    const key = [group, ...extra.filter(a => !a.startsWith('--'))].join(' ')
    counts[key] = rep.counts.attempted
    ok(`probe ${key}`, `${rep.result}, ${rep.counts.attempted} requests${rep.reason ? ' (' + rep.reason + ')' : ''}`)
    return rep
  }

  // ---------- binding, with the real tool against the local ledger ----------
  const d1json = sql => wrangler([...stack.d1Args, '--json', '--command', sql])
  const bind = (x, workspace, {expectBefore = true, expectAfter = true} = {}) => {
    const p = node(['scripts/g2a-bind.mjs', 'prepare', '--workspace', workspace, '--client-id-key', `TLK_SVC_${x}_ID`, '--env-file', ENV])
    if (p.code !== 0) fail(`bind prepare ${x}: ${p.out}`)
    const dir = p.out.trim()
    const b = node(['scripts/g2a-bind.mjs', 'before', '--dir', dir], d1json(SNAPSHOT_SQL))
    if ((b.code === 0) !== expectBefore) { node(['scripts/g2a-bind.mjs', 'cleanup', '--dir', dir]); fail(`bind before ${x}: ${b.out}`) }
    if (!expectBefore) { node(['scripts/g2a-bind.mjs', 'cleanup', '--dir', dir]); return b.out.trim() }
    wrangler([...stack.d1Args, '--file', join(dir, 'bind.sql')])
    const a = node(['scripts/g2a-bind.mjs', 'after', '--dir', dir], d1json(SNAPSHOT_SQL))
    if ((a.code === 0) !== expectAfter) fail(`bind after ${x}: ${a.out}`)
    try { readdirSync(dir); fail('the bind folder was not deleted') } catch (e) { if (e.message.startsWith('the bind')) throw e }
    return a.out.trim()
  }

  await probe('smoke')
  await probe('unbound', ['--pair', 'A'])
  ok('bind A', bind('A', me.A.workspace.id))
  await probe('bound', ['--pair', 'A'])
  await probe('unbound', ['--pair', 'B'])
  // Unsuccessful binding: token B (still unbound) aimed at a workspace that does not exist. The insert selects no
  // row, and the after check refuses ("exactly one new row"); the folder is deleted anyway.
  const missing = bind('B', 'wsp_' + '0'.repeat(32), {expectAfter: false})
  if (!/expected exactly one new binding row, found 0/.test(missing)) fail(`unexpected refusal: ${missing}`)
  ok('binding refused: workspace does not exist', missing)
  ok('bind B', bind('B', me.B.workspace.id))
  await probe('bound', ['--pair', 'B'])
  await probe('crossed')
  await probe('perimeter')
  await probe('mcp')

  await probe('revoke-agent', ['--stage', 'before'])
  await api('A', 'POST', `/api/v1/agents/item/revoke?id=${ag.R.id}`, {})
  await probe('revoke-agent', ['--stage', 'after'])
  await probe('remove-grant', ['--stage', 'before'])
  await api('A', 'PUT', `/api/v1/agents/item/grants?id=${ag.G.id}`, {grants: TOOLS.map(value => ({kind: 'tool', value}))})
  await probe('remove-grant', ['--stage', 'after'])
  await probe('disable-token', ['--stage', 'before'])
  stack.setTokenEnabled('B', false)
  await probe('disable-token', ['--stage', 'after'])
  stack.setTokenEnabled('B', true)
  await probe('disable-token', ['--stage', 'reenabled'])
  // The CPU windows exactly as the package gives them (4.4.1): each run starts at second 00 of a UTC minute, then
  // that minute closes and one whole minute stays empty. Each window's 10 requests must fall inside its minute.
  const nextMinute = () => new Promise(r => setTimeout(r, 60_000 - (Date.now() % 60_000) + 20))
  for (const route of ['get_balances', 'get_available_funds', 'get_data_coverage']) {
    await nextMinute()
    const minute = Math.floor(Date.now() / 60_000)
    await probe('cpu', ['--route', route, '--count', '10'])
    const mine = readFileSync(JOURNAL, 'utf8').trim().split('\n').map(l => JSON.parse(l)).filter(e => e.t === 'reserve' && e.group === 'cpu').slice(-10).map(e => Date.parse(e.at))
    if (mine.length !== 10 || !mine.every(t => Math.floor(t / 60_000) === minute)) fail(`cpu window ${route}: its requests left its minute`)
    ok(`cpu window ${route}`, `10 requests inside one UTC minute, sent over ${mine[9] - mine[0]} ms`)
    await nextMinute(); await nextMinute()
  }
  const canary = await probe('canary')

  // ---------- the operator's 500-row synthetic import (package 4.6 and 7.1), in the browser on staging ----------
  const rawImport = async (method, path, text) => {
    const r = await fetch(O + path, {method, headers: {cookie: cookie.A, 'content-type': 'application/json', 'x-tenorlock-request': '1', origin: O}, body: text})
    const json = await r.json(); if (r.status >= 300) fail(`import ${path}: ${r.status} ${JSON.stringify(json)}`); return json
  }
  const preview = await rawImport('POST', '/api/v1/imports', JSON.stringify(importDocument(addr(0xa1)), null, 1) + '\n')
  const actions = preview.rows.reduce((m, r) => ({...m, [r.action]: (m[r.action] ?? 0) + 1}), {})
  if (preview.rows.length !== 500 || actions.create !== 500) fail(`import preview: ${JSON.stringify(actions)}`)
  const applied = await rawImport('POST', `/api/v1/imports/item/apply?id=${preview.id}`, JSON.stringify({content_sha256: preview.content_sha256, base_ledger_version: preview.base_ledger_version, resolutions: []}))
  if (applied.status !== 'applied') fail(`import apply: ${applied.status}`)
  // The same file again: the app refuses it as already applied (409), so a double upload changes nothing.
  const r2 = await fetch(O + '/api/v1/imports', {method: 'POST', headers: {cookie: cookie.A, 'content-type': 'application/json', 'x-tenorlock-request': '1', origin: O}, body: JSON.stringify(importDocument(addr(0xa1)), null, 1) + '\n'})
  const j2 = await r2.json()
  if (r2.status !== 409 || j2.reason !== 'already_applied') fail(`a second upload of the same file: ${r2.status} ${JSON.stringify(j2)}`)
  ok('500-row synthetic import', 'preview 500 create, applied; the same file again is 409 conflict already_applied')

  // ---------- unsuccessful bindings: each refused, nothing changed ----------
  const snapBefore = d1json(SNAPSHOT_SQL)
  ok('binding refused: token already bound', bind('A', me.A.workspace.id, {expectBefore: false}))
  const p = node(['scripts/g2a-bind.mjs', 'prepare', '--workspace', 'wsp_' + 'x'.repeat(32), '--client-id-key', 'TLK_SVC_A_ID', '--env-file', ENV])
  if (p.code === 0) fail('prepare accepted a malformed workspace')
  ok('binding refused: malformed workspace', p.out.trim())
  ok('binding refused: token B already bound, aimed at workspace A', bind('B', me.A.workspace.id, {expectBefore: false}))
  let dup
  try { wrangler([...stack.d1Args, '--command', `INSERT INTO operator_service_tokens (workspace_id, operator_id, access_service_identity, created_at) SELECT id, operator_id, '${t.A.id}', '2026-12-19T00:00:00Z' FROM workspaces WHERE id = '${me.B.workspace.id}'`]); dup = 'accepted' } catch { dup = 'refused' }
  if (dup !== 'refused') fail('the database accepted a second binding for token A')
  ok('binding refused: a second row for a bound token (database UNIQUE)', 'refused')
  if (d1json(SNAPSHOT_SQL) !== snapBefore) fail('a refused binding changed the bindings')
  ok('refused bindings changed nothing', 'snapshot identical')

  // ---------- the request ceiling ----------
  const s = node(['scripts/g2a-probe.mjs', 'status', '--state', JOURNAL]).out
  const total = Object.values(counts).reduce((a, b) => a + b, 0)
  if (total !== 101) fail(`planned 101 requests, the sequence took ${total}`)
  ok('planned sequence total', `${total} requests (package: 101); ${s.split('\n')[0]}`)
  const entries = readFileSync(JOURNAL, 'utf8').trim().split('\n').map(l => JSON.parse(l)).filter(e => e.t === 'reserve')
  let worst = 0
  for (const e of entries) {
    const at = Date.parse(e.at)
    worst = Math.max(worst, entries.filter(f => Date.parse(f.at) <= at && at - Date.parse(f.at) < 60_000).length)
  }
  if (worst > PER_MINUTE) fail(`the probe sent ${worst} requests in one minute`)
  ok('pace', `at most ${worst} probe requests in any 60 s window, all credentials together (probe limit ${PER_MINUTE}; the app allows 60 per client address); no 429`)
  // A second journal standing at cap - 5: the next group sends exactly 5 requests, then stops; a further run sends none.
  const J2 = join(W, 'journal-cap.jsonl')
  node(['scripts/g2a-probe.mjs', 'init', '--state', J2])
  const old = new Date(Date.now() - 3600_000).toISOString()
  let lines = ''
  for (let n = 1; n <= CAP - 5; n++) lines += JSON.stringify({t: 'reserve', n, group: 'prior', cred: 'prior', at: old}) + '\n' + JSON.stringify({t: 'done', n, status: 200, layer: 'app', client_ms: 1}) + '\n'
  appendFileSync(J2, lines)
  const edgeBefore = {...stack.counts}
  const cap1 = await nodeAsync(['scripts/g2a-probe.mjs', 'run', '--mode', 'local', '--origin', O, '--state', J2, '--env-file', ENV, '--out', join(W, 'cap-1.json'), '--group', 'perimeter'])
  const sent1 = Object.keys(stack.counts).reduce((a, k) => a + stack.counts[k] - edgeBefore[k], 0)
  if (cap1.code === 0 || !/cap \(600\) is reached/.test(cap1.out) || sent1 !== 5) fail(`cap check: exit ${cap1.code}, ${sent1} sent:\n${cap1.out}`)
  const edgeMid = {...stack.counts}
  const cap2 = await nodeAsync(['scripts/g2a-probe.mjs', 'run', '--mode', 'local', '--origin', O, '--state', J2, '--env-file', ENV, '--out', join(W, 'cap-2.json'), '--group', 'perimeter', '--after-review'])
  const sent2 = Object.keys(stack.counts).reduce((a, k) => a + stack.counts[k] - edgeMid[k], 0)
  if (cap2.code === 0 || sent2 !== 0) fail(`cap check 2: exit ${cap2.code}, ${sent2} sent`)
  ok('request ceiling', `at ${CAP - 5} of ${CAP}: 5 requests reached the edge, then the run stopped; the next run sent 0`)

  // ---------- chain off, logs ----------
  const obs = JSON.parse(d1json('SELECT (SELECT count(*) FROM observations) AS observations, (SELECT count(*) FROM rpc_usage) AS rpc_usage, (SELECT count(*) FROM rpc_budget) AS rpc_budget'))[0].results[0]
  if (obs.observations || obs.rpc_usage || obs.rpc_budget) fail(`chain off violated: ${JSON.stringify(obs)}`)
  ok('chain off', 'no observation, no RPC usage, no RPC budget row')
  const canaries = JSON.parse(readFileSync(join(W, readdirSync(W).find(f => f.endsWith('-canary.json.canaries.json'))), 'utf8'))
  // The workerd output holds two kinds of line: the Worker's own (console.log: the app's one allow-listed JSON line
  // per request) and Wrangler's local dev-server lines ("[wrangler:…]", among them an access log with each path).
  // Staging has only the first kind (invocation logs off), so a hit there fails; a hit in Wrangler's own lines is
  // reported by kind only. No value is printed: each hit is named by its kind, and its line is masked.
  const devLog = stack.log()
  if (process.env.G2A_KEEP === '1') writeFileSync(join(W, 'workerd.log'), devLog, {mode: 0o600})
  const watched = [...Object.entries(canaries).map(([k, v]) => [`canary ${k}`, v]), ...secretValues.map(v => ['env value', v]),
    [`operator A email`, me.A.operator.email], [`operator B email`, me.B.operator.email]]
  const logLines = devLog.split("\n")
  // With both Workers in one dev session, each Worker's console output is prefixed with its name.
  const APP_LINE = /^\s*\[tenorlock-app\]\s*(\{.*"request_id".*\})\s*$/
  const appLines = logLines.filter(l => APP_LINE.test(l)).map(l => APP_LINE.exec(l)[1])
  const checkpointLines = logLines.filter(l => /^\s*\[tenorlock-checkpoint\]/.test(l))
  if (checkpointLines.length) fail(`the checkpoint Worker wrote ${checkpointLines.length} line(s); it should write none`)
  const hits = []
  for (const [kind, v] of watched) for (const l of logLines) if (l.includes(v)) {
    const where = /^\s*\[tenorlock-(app|checkpoint)\]/.test(l) ? 'worker' : 'dev-server'
    hits.push({kind, where, line: watched.reduce((m, [, w]) => m.split(w).join('<masked>'), l).slice(0, 160)})
  }
  const workerHits = hits.filter(h => h.where === 'worker')
  for (const h of hits) console.log(`    log hit (${h.where}): ${h.kind}: ${h.line}`)
  if (workerHits.length) fail(`${workerHits.length} canary, secret or email value(s) appear in the Worker's own output`)
  if (!appLines.length) fail('no app log line found: the log check would prove nothing')
  ok('Worker log', `${appLines.length} app lines; none holds a canary, token, bearer, wallet ID or email (canary run: ${canary.result})` +
    (hits.length ? `; ${hits.length} hit(s) only in Wrangler's own output (${[...new Set(hits.map(h => h.kind))].join(', ')}), which staging does not have` : ''))
  const fields = new Set(appLines.flatMap(l => Object.keys(JSON.parse(l))))
  const allowed = ['request_id', 'route', 'status', 'error', 'detail', 'workspace_ref', 'agent_ref', 'duration_ms', 'rpc', 'rpc_requests']
  if ([...fields].some(f => !allowed.includes(f))) fail(`an app log line has a field outside the allow-list: ${[...fields].filter(f => !allowed.includes(f))}`)
  const refs = appLines.flatMap(l => { const o = JSON.parse(l); return [o.workspace_ref, o.agent_ref] }).filter(v => v !== null && v !== undefined)
  if (!refs.every(v => /^p_[0-9a-f]{32}$/.test(v))) fail('a workspace_ref or agent_ref is not a pseudonym (p_ + 32 hex)')
  ok('app log fields', `${[...fields].sort().join(', ')}; all within the allow-list; ${refs.length} refs, all p_ + 32 hex; the checkpoint Worker wrote no line`)
  ok('edge stand-in totals', JSON.stringify(stack.counts))
  exitCode = 0
} catch (e) {
  console.error(`FAILED: ${e.message}`)
} finally {
  await stack.stop()
  if (process.env.G2A_KEEP !== '1') { rmSync(W, {recursive: true, force: true}); rmSync(stack.persist, {recursive: true, force: true}) } else console.log(`kept: ${W} and ${stack.persist}`)
  console.log(`\nRehearsal ${exitCode === 0 ? 'passed' : 'failed'}: ${results.length} checks.`)
  process.exit(exitCode)
}
