// The guarded sender for the rehearsal recovery Workflow. The rules under test: the owner's token reaches Cloudflare
// only in a request body; every refusal happens before any credential is read or any request is made; one request
// per run with no retry; an ambiguous outcome blocks further sends until a read-only reconcile; and neither the
// token nor the credential appears in any printed line or error. The transport is a mock; synthetic values only.
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync, rmSync, symlinkSync, existsSync, readFileSync, chmodSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { spawnSync } from 'node:child_process'
import { run, plan, classify, summarize, redactor, Refused, API, WORKFLOW, EVENT_TYPES } from '../scripts/workflow-send.mjs'

const ROOT = new URL('..', import.meta.url).pathname.replace(/\/$/, '')
const ACCOUNT = '0123456789abcdef0123456789abcdef'
const APPROVED = Object.freeze({version: 1, account_id: ACCOUNT, staging_host: 'staging.synthetic.example',
  d1: {LEDGER: {name: 'tenorlock-ledger-staging', id: '11111111-2222-4333-8444-555555555555'}, CONTROL: {name: 'tenorlock-control-staging', id: '66666666-7777-4888-9999-aaaaaaaaaaaa'}}})
const REH = Object.freeze({version: 1, account_id: ACCOUNT, rehearsal_host: 'rehearsal.synthetic.example', access_aud: 'b'.repeat(64),
  d1: {LEDGER: {name: 'tenorlock-ledger-rehearsal', id: '22222222-3333-4444-8555-666666666666'}, CONTROL: {name: 'tenorlock-control-rehearsal', id: '77777777-8888-4999-8aaa-bbbbbbbbbbbb'}}})
const ENV = {CLOUDFLARE_ACCOUNT_ID: ACCOUNT}
const NOW = 1_800_000_000_000
const CREDENTIAL = 'synthetic-credential-' + 'Q'.repeat(30)
const HASH_A = 'a'.repeat(64), HASH_B = 'b'.repeat(64)

// A synthetic signed token: real shape, fake signature. The checkpoint, not the sender, verifies signatures.
function token(over = {}) {
  const claims = {v: 1, env: 'rehearsal', checkpoint: 'tenorlock-checkpoint-rehearsal', action: 'suspend', args: {epoch: 2, reason: 'rehearsal'},
    expect: {state: 'open', epoch: 1, seq: 0, head: '0'.repeat(64), pending: null}, issued_at: NOW - 1000, not_after: NOW + 600_000, nonce: 'c'.repeat(32), ...over}
  return Buffer.from(JSON.stringify(claims)).toString('base64url') + '.' + 'S'.repeat(86)
}
const TOK = token()
const SIG = 'S'.repeat(86)

const dir = mkdtempSync(join(tmpdir(), 'wsend-'))
test.after(() => rmSync(dir, {recursive: true, force: true}))
let n = 0
const journal = () => join(dir, `journal-${n++}.json`)
function tokenFile(value = TOK, mode = 0o600) { const p = join(dir, `tok-${n++}`); writeFileSync(p, value + '\n', {mode}); chmodSync(p, mode); return p }

// The mock transport: records each request; answers from a script of responses.
function transport(...answers) {
  const calls = []
  const fetchFn = async (url, init) => {
    calls.push({url, method: init.method, headers: init.headers, body: init.body})
    const a = answers.shift() ?? {status: 200, json: {success: true, errors: [], result: {id: 'x', status: 'queued'}}}
    if (a.throw) throw a.throw
    if (a.hang) return new Promise((_, reject) => init.signal.addEventListener('abort', () => reject(new Error('aborted ' + TOK))))
    return {status: a.status, text: async () => a.text ?? JSON.stringify(a.json)}
  }
  return {fetchFn, calls}
}
function deps(t, over = {}) {
  const lines = []
  let credentialReads = 0
  return {lines, get credentialReads() { return credentialReads },
    d: {approved: APPROVED, rehearsal: REH, env: ENV, fetchFn: t.fetchFn, credential: () => { credentialReads++; return CREDENTIAL },
      now: NOW, journalPath: journal(), print: l => lines.push(l), timeoutMs: 50, ...over}}
}
const W = {workflow: WORKFLOW}
const recoverOpts = (o = {}) => ({...W, instance: 'recover-e2', op: 'recover', epoch: '2', reason: 'rehearsal', 'ledger-current': 'true', 'token-file': tokenFile(), run: true, ...o})
function clean(texts, label) {
  for (const t of texts) {
    assert.ok(!t.includes(TOK), `${label}: no token in "${t}"`)
    assert.ok(!t.includes(SIG), `${label}: no signature in "${t}"`)
    assert.ok(!t.includes(CREDENTIAL), `${label}: no credential in "${t}"`)
  }
}

test('WS1. create recover: one POST whose body is exactly the instance and parameters, token in the body only', async () => {
  const t = transport()
  const x = deps(t)
  // The journal says "pending" while the request is in flight, so a crash mid-send cannot look like "never sent".
  const inner = t.fetchFn
  let during = null
  x.d.fetchFn = async (u, i) => { during = JSON.parse(readFileSync(x.d.journalPath, 'utf8'))[`${WORKFLOW}/recover-e2/create`]?.state; return inner(u, i) }
  assert.equal(await run('create', recoverOpts(), x.d), 0)
  assert.equal(t.calls.length, 1)
  const c = t.calls[0]
  assert.equal(c.method, 'POST')
  assert.equal(c.url, `${API}/accounts/${ACCOUNT}/workflows/${WORKFLOW}/instances`)
  assert.equal(c.headers.Authorization, `Bearer ${CREDENTIAL}`)
  assert.equal(c.headers['Content-Type'], 'application/json')
  assert.equal(c.body, JSON.stringify({instance_id: 'recover-e2', params: {op: 'recover', epoch: '2', reason: 'rehearsal', ledger_current: true, auth: TOK}}))
  assert.ok(!c.url.includes(TOK), 'the token is not in the URL')
  assert.equal(during, 'pending')
  assert.equal(JSON.parse(readFileSync(x.d.journalPath, 'utf8'))[`${WORKFLOW}/recover-e2/create`].state, 'sent')
  clean(x.lines, 'WS1')
})

test('WS2. stdin, status, resolve and both events carry exactly their payloads', async () => {
  const cases = [
    ['create', {...W, instance: 'recover-e3', op: 'recover', epoch: '3', reason: 'restore', 'ledger-current': 'false', 'token-stdin': true, run: true},
      {readStdin: () => token({args: {epoch: 3, reason: 'restore'}}) + '\n'}, '/instances',
      {instance_id: 'recover-e3', params: {op: 'recover', epoch: '3', reason: 'restore', ledger_current: false, auth: token({args: {epoch: 3, reason: 'restore'}})}}],
    ['create', {...W, instance: 'status-r2', op: 'status', run: true}, {}, '/instances', {instance_id: 'status-r2', params: {op: 'status'}}],
    ['create', {...W, instance: 'resolve-12345678-1234-1234-1234-123456789abc', op: 'resolve', 'no-restore-since': 'true', 'token-file': tokenFile(token({action: 'resolve', args: {}})), run: true},
      {}, '/instances', {instance_id: 'resolve-12345678-1234-1234-1234-123456789abc', params: {op: 'resolve', no_restore_since: true, auth: token({action: 'resolve', args: {}})}}],
    ['event', {...W, instance: 'recover-e2', type: 'restored', run: true}, {}, '/instances/recover-e2/events/restored', {}],
    ['event', {...W, instance: 'recover-e2', type: 'confirm-reopen', release: `${HASH_A},${HASH_B}`, 'token-file': tokenFile(token({action: 'reopen'})), run: true},
      {}, '/instances/recover-e2/events/confirm-reopen', {auth: token({action: 'reopen'}), release: [HASH_A, HASH_B]}],
    ['event', {...W, instance: 'recover-e2', type: 'confirm-reopen', 'release-none': true, 'token-stdin': true, run: true},
      {readStdin: () => token({action: 'reopen'})}, '/instances/recover-e2/events/confirm-reopen', {auth: token({action: 'reopen'}), release: []}],
  ]
  for (const [cmd, opts, over, suffix, body] of cases) {
    const t = transport()
    const x = deps(t, over)
    assert.equal(await run(cmd, opts, x.d), 0, `${cmd} ${opts.instance}`)
    assert.equal(t.calls.length, 1)
    assert.equal(t.calls[0].url, `${API}/accounts/${ACCOUNT}/workflows/${WORKFLOW}${suffix}`)
    assert.equal(t.calls[0].body, JSON.stringify(body))
    clean(x.lines, `WS2 ${opts.instance} ${opts.type ?? ''}`)
  }
})

test('WS3. without --run: nothing sent, no credential read, nothing journaled; the token shows as its claims', async () => {
  const t = transport()
  const x = deps(t)
  assert.equal(await run('create', recoverOpts({run: undefined}), x.d), 0)
  assert.equal(t.calls.length, 0); assert.equal(x.credentialReads, 0)
  assert.equal(existsSync(x.d.journalPath), false)
  assert.ok(x.lines.some(l => l.includes('<token: suspend env=rehearsal checkpoint=tenorlock-checkpoint-rehearsal')))
  assert.ok(x.lines.some(l => l.includes('<account>')) && !x.lines.some(l => l.includes(ACCOUNT)))
  clean(x.lines, 'WS3')
})

test('WS4. refusals: staging, unknown and malformed targets, wrong tokens and unsafe token sources; no credential, no request', async () => {
  const link = join(dir, 'tok-link'); symlinkSync(tokenFile(), link)
  const inRepo = join(ROOT, 'package.json')
  const cases = [
    ['create', recoverOpts({workflow: 'tenorlock-recovery'}), {}, /staging recovery Workflow is refused/],
    ['create', recoverOpts({workflow: 'something-else'}), {}, /--workflow must be/],
    ['create', recoverOpts({workflow: undefined}), {}, /--workflow must be/],
    ['create', recoverOpts(), {env: {CLOUDFLARE_ACCOUNT_ID: 'f'.repeat(32)}}, /not the approved account/],
    ['create', recoverOpts(), {env: {}}, /CLOUDFLARE_ACCOUNT_ID is not set/],
    ['create', recoverOpts(), {rehearsal: undefined}, /rehearsal mapping is required/],
    ['create', recoverOpts(), {rehearsal: {...REH, account_id: 'e'.repeat(32)}}, /not for the approved account/],
    ['create', recoverOpts(), {approved: undefined}, /approved staging mapping is required/],
    ['create', recoverOpts({instance: 'recover-2'}), {}, /recover-e<epoch>/],
    ['create', recoverOpts({instance: 'recover-e3'}), {}, /equal to the instance's epoch/],
    ['create', recoverOpts({epoch: '0', instance: 'recover-e0'}), {}, /recover-e<epoch>/],
    ['create', recoverOpts({reason: 'whim'}), {}, /--reason/],
    ['create', recoverOpts({'ledger-current': 'yes'}), {}, /--ledger-current must be true or false/],
    ['create', recoverOpts({'token-file': tokenFile(token({env: 'staging'}))}), {}, /not for the rehearsal$/],
    ['create', recoverOpts({'token-file': tokenFile(token({checkpoint: 'tenorlock-checkpoint'}))}), {}, /not for the rehearsal checkpoint/],
    ['create', recoverOpts({'token-file': tokenFile(token({action: 'reopen'}))}), {}, /authorizes reopen, not suspend or recreate/],
    ['create', recoverOpts({'token-file': tokenFile(token({not_after: NOW - 1}))}), {}, /expired/],
    ['create', recoverOpts({'token-file': tokenFile(token({args: {epoch: 5}}))}), {}, /another epoch/],
    ['create', recoverOpts({'token-file': tokenFile('not-a-token')}), {}, /not a signed recovery token/],
    ['create', recoverOpts({'token-file': tokenFile(TOK, 0o644)}), {}, /mode 600/],
    ['create', recoverOpts({'token-file': link}), {}, /regular file/],
    ['create', recoverOpts({'token-file': inRepo}), {}, /outside the repository/],
    ['create', recoverOpts({'token-file': 'relative/tok'}), {}, /absolute path/],
    ['create', recoverOpts({'token-file': join(dir, 'missing')}), {}, /missing or unreadable/],
    ['create', recoverOpts({'token-file': undefined}), {}, /needs the owner's token/],
    ['create', recoverOpts({'token-stdin': true}), {}, /not both/],
    ['create', recoverOpts({token: TOK}), {}, /--token is not an option/],
    ['create', recoverOpts({params: '{}'}), {}, /--params is not an option/],
    ['create', {...W, instance: 'status-x', op: 'status', 'token-file': tokenFile(), run: true}, {}, /status run takes no token/],
    ['create', {...W, instance: 'recover-e2', op: 'status', run: true}, {}, /status-<label>/],
    ['create', {...W, instance: 'status-x', op: 'wipe', run: true}, {}, /--op must be/],
    ['create', {...W, instance: 'resolve-x', op: 'resolve', 'no-restore-since': 'true', 'token-file': tokenFile(token({action: 'resolve'})), run: true}, {}, /resolve-<pending change id>/],
    ['event', {...W, instance: 'status-x', type: 'restored', run: true}, {}, /recovery instance only/],
    ['event', {...W, instance: 'recover-e2', type: 'delete-all', run: true}, {}, /--type must be/],
    ['event', {...W, instance: 'recover-e2', type: 'restored', 'token-file': tokenFile(), run: true}, {}, /restored event takes no token/],
    ['event', {...W, instance: 'recover-e2', type: 'restored', 'release-none': true, run: true}, {}, /takes no release list/],
    ['event', {...W, instance: 'recover-e2', type: 'confirm-reopen', 'token-file': tokenFile(token({action: 'reopen'})), run: true}, {}, /--release <hash,...> or --release-none/],
    ['event', {...W, instance: 'recover-e2', type: 'confirm-reopen', release: 'abc', 'token-file': tokenFile(token({action: 'reopen'})), run: true}, {}, /64 hex/],
    ['event', {...W, instance: 'recover-e2', type: 'confirm-reopen', release: `${HASH_A},${HASH_A}`, 'token-file': tokenFile(token({action: 'reopen'})), run: true}, {}, /twice/],
    ['event', {...W, instance: 'recover-e2', type: 'confirm-reopen', release: HASH_A, 'release-none': true, 'token-file': tokenFile(token({action: 'reopen'})), run: true}, {}, /not both/],
    ['event', {...W, instance: 'recover-e2', type: 'confirm-reopen', 'release-none': true, 'token-file': tokenFile(), run: true}, {}, /authorizes suspend, not reopen/],
    ['event', {...W, instance: 'recover-e2', type: 'confirm-reopen', 'release-none': true, 'token-file': tokenFile(token({action: 'reopen', args: {epoch: 4}})), run: true}, {}, /another epoch/],
    ['event', {...W, instance: 'recover-e2', type: 'restored', payload: '{}', run: true}, {}, /--payload is not an option/],
    ['reconcile', {...W, instance: 'recover-e2', 'token-file': tokenFile()}, {}, /not an option of reconcile/],
    ['reconcile', {...W, instance: 'recover-e2', key: 'event:wipe'}, {}, /--key must be/],
    ['reconcile', {...W, instance: '../x'}, {}, /not a recovery Workflow instance ID/],
    ['toString', {}, {}, /usage/],
    ['delete', {...W, instance: 'recover-e2'}, {}, /usage/],
  ]
  for (const [cmd, opts, over, re] of cases) {
    const t = transport()
    const x = deps(t, over)
    await assert.rejects(run(cmd, opts, x.d), e => e instanceof Refused && re.test(e.message), `${cmd} ${JSON.stringify(Object.keys(opts))} ${re}`)
    assert.equal(t.calls.length, 0, `${re}: no request`)
    assert.equal(x.credentialReads, 0, `${re}: no credential read`)
    assert.equal(existsSync(x.d.journalPath), false, `${re}: nothing journaled`)
  }
})

test('WS5. timeout, network failure, 5xx, unreadable and duplicate-ID answers are unknown, and then block every send', async () => {
  const ambiguous = [
    {hang: true},
    {throw: new Error('socket closed while sending ' + TOK + ' with ' + CREDENTIAL)},
    {status: 502, text: '<html>bad gateway</html>'},
    {status: 500, json: {success: false, errors: [{code: 1000}]}},
    {status: 200, text: 'not json'},
    {status: 200, json: {success: false, errors: []}},
    {status: 409, json: {success: false, errors: [{code: 10405, message: 'already exists'}]}},
  ]
  for (const a of ambiguous) {
    const t = transport(a)
    const x = deps(t)
    assert.equal(await run('create', recoverOpts(), x.d), 2, JSON.stringify(a).slice(0, 40))
    assert.equal(t.calls.length, 1, 'exactly one attempt, no retry')
    assert.equal(JSON.parse(readFileSync(x.d.journalPath, 'utf8'))[`${WORKFLOW}/recover-e2/create`].state, 'unknown')
    clean(x.lines, 'WS5')
    // Anything further for that instance is refused until reconciled: the same create, and an event.
    for (const [cmd, opts] of [['create', recoverOpts()], ['event', {...W, instance: 'recover-e2', type: 'restored', run: true}]]) {
      const t2 = transport()
      await assert.rejects(run(cmd, opts, {...x.d, fetchFn: t2.fetchFn}), /unknown outcome: run reconcile first/)
      assert.equal(t2.calls.length, 0)
    }
  }
})

test('WS6. a 4xx refusal is final and may be attempted again by hand; an accepted request is never sent twice', async () => {
  const t = transport({status: 400, json: {success: false, errors: [{code: 10001, message: 'bad'}]}})
  const x = deps(t)
  assert.equal(await run('create', recoverOpts(), x.d), 1)
  assert.equal(JSON.parse(readFileSync(x.d.journalPath, 'utf8'))[`${WORKFLOW}/recover-e2/create`].state, 'rejected')
  const t2 = transport()
  assert.equal(await run('create', recoverOpts(), {...x.d, fetchFn: t2.fetchFn}), 0)
  assert.equal(t2.calls.length, 1)
  const t3 = transport()
  await assert.rejects(run('create', recoverOpts(), {...x.d, fetchFn: t3.fetchFn}), /already accepted .* never sent twice/)
  assert.equal(t3.calls.length, 0)
  // A crash between journaling and sending leaves "pending", which blocks like "unknown".
  const j = journal(); writeFileSync(j, JSON.stringify({[`${WORKFLOW}/recover-e9/create`]: {state: 'pending'}}), {mode: 0o600})
  const t4 = transport()
  await assert.rejects(run('event', {...W, instance: 'recover-e9', type: 'restored', run: true}, {...deps(t4).d, journalPath: j}), /run reconcile first/)
  assert.equal(t4.calls.length, 0)
  // A journal others can read is refused before anything else.
  const open = journal(); writeFileSync(open, '{}', {mode: 0o644}); chmodSync(open, 0o644)
  const t5 = transport()
  await assert.rejects(run('create', recoverOpts(), {...deps(t5).d, journalPath: open}), /mode 600/)
  assert.equal(t5.calls.length, 0)
})

test('WS7. reconcile is one GET; it settles the journal from what it reads and never prints parameters or outputs', async () => {
  const secretParams = {op: 'recover', auth: TOK}
  const found = (steps, status = 'waiting') => ({status: 200, json: {success: true, errors: [], result: {status, params: secretParams, output: 'OUT-' + TOK,
    steps: steps.map(s => ({...s, output: 'STEP-OUT-' + TOK}))}}})
  const unknownAt = (key) => { const j = journal(); writeFileSync(j, JSON.stringify({[`${WORKFLOW}/recover-e2/${key}`]: {state: 'unknown'}}), {mode: 0o600}); return j }

  // create: the instance exists, so the create was accepted.
  let t = transport(found([{name: 'check', type: 'step', success: true}]))
  let x = deps(t, {journalPath: unknownAt('create')})
  assert.equal(await run('reconcile', {...W, instance: 'recover-e2'}, x.d), 0)
  assert.equal(t.calls.length, 1); assert.equal(t.calls[0].method, 'GET'); assert.equal(t.calls[0].body, undefined)
  assert.equal(t.calls[0].url, `${API}/accounts/${ACCOUNT}/workflows/${WORKFLOW}/instances/recover-e2`)
  assert.equal(JSON.parse(readFileSync(x.d.journalPath, 'utf8'))[`${WORKFLOW}/recover-e2/create`].state, 'sent')
  clean(x.lines, 'WS7 create'); assert.ok(!x.lines.some(l => l.includes('OUT-')))

  // create: no such instance, so a new create is allowed.
  t = transport({status: 404, json: {success: false, errors: [{code: 10404}]}})
  x = deps(t, {journalPath: unknownAt('create')})
  assert.equal(await run('reconcile', {...W, instance: 'recover-e2'}, x.d), 0)
  assert.equal(JSON.parse(readFileSync(x.d.journalPath, 'utf8'))[`${WORKFLOW}/recover-e2/create`].state, 'absent')
  const again = transport()
  assert.equal(await run('create', recoverOpts(), {...x.d, fetchFn: again.fetchFn}), 0)

  // event: the wait for it has finished, so it was delivered.
  t = transport(found([{name: 'restored', type: 'waitForEvent', event_type: 'restored', finished: true}]))
  x = deps(t, {journalPath: unknownAt('event:restored')})
  assert.equal(await run('reconcile', {...W, instance: 'recover-e2', key: 'event:restored'}, x.d), 0)
  assert.equal(JSON.parse(readFileSync(x.d.journalPath, 'utf8'))[`${WORKFLOW}/recover-e2/event:restored`].state, 'sent')

  // event: still waiting (events may be buffered), so the outcome stays unknown and sends stay blocked.
  t = transport(found([{name: 'restored', type: 'waitForEvent', event_type: 'restored', finished: false}]))
  x = deps(t, {journalPath: unknownAt('event:restored')})
  assert.equal(await run('reconcile', {...W, instance: 'recover-e2', key: 'event:restored'}, x.d), 2)
  assert.equal(JSON.parse(readFileSync(x.d.journalPath, 'utf8'))[`${WORKFLOW}/recover-e2/event:restored`].state, 'unknown')
  await assert.rejects(run('event', {...W, instance: 'recover-e2', type: 'restored', run: true}, {...x.d, fetchFn: transport().fetchFn}), /reconcile first/)

  // reconcile itself never answers in the dark: a failed read changes nothing.
  for (const a of [{hang: true}, {throw: new Error('x')}, {status: 503, text: 'busy'}]) {
    t = transport(a)
    x = deps(t, {journalPath: unknownAt('create')})
    assert.equal(await run('reconcile', {...W, instance: 'recover-e2'}, x.d), 2)
    assert.equal(JSON.parse(readFileSync(x.d.journalPath, 'utf8'))[`${WORKFLOW}/recover-e2/create`].state, 'unknown')
  }
  assert.deepEqual(summarize({status: 'complete', params: secretParams, output: TOK, steps: [{name: 'a', type: 'step', output: TOK, success: true}]}),
    {status: 'complete', error: null, steps: [{name: 'a', type: 'step', event_type: undefined, finished: null, success: true}]})
})

test('WS8. classification and redaction', () => {
  assert.equal(classify(200, JSON.stringify({success: true, errors: [], result: {}})).outcome, 'sent')
  assert.equal(classify(429, JSON.stringify({success: false, errors: [{code: 10429}]})).outcome, 'rejected')
  assert.equal(classify(404, 'nope').outcome, 'unknown')
  assert.equal(classify(204, '').outcome, 'unknown')
  const red = redactor([TOK, CREDENTIAL, 'short'])
  assert.equal(red(`a ${TOK} b ${CREDENTIAL} short`), 'a <redacted> b <redacted> short')
  assert.deepEqual(EVENT_TYPES, ['restored', 'confirm-reopen'])
  const p = plan({cmd: 'create', opts: {...W, instance: 'status-a', op: 'status'}, approved: APPROVED, rehearsal: REH, env: ENV, now: NOW})
  assert.deepEqual({method: p.method, body: p.body, secrets: p.secrets}, {method: 'POST', body: {instance_id: 'status-a', params: {op: 'status'}}, secrets: []})
})

test('WS9. the command line: no token option, refusals print fixed text, a dry run prints claims and never the token', () => {
  const pdir = mkdtempSync(join(tmpdir(), 'wsend-cli-'))
  try {
    const a = join(pdir, 'approved.json'), r = join(pdir, 'rehearsal.json')
    writeFileSync(a, JSON.stringify(APPROVED), {mode: 0o600}); writeFileSync(r, JSON.stringify(REH), {mode: 0o600})
    const cli = (args, input, env = {}) => spawnSync(process.execPath, [join(ROOT, 'scripts/workflow-send.mjs'), ...args],
      {input, encoding: 'utf8', env: {PATH: process.env.PATH, TLK_APPROVED: a, TLK_REHEARSAL: r, CLOUDFLARE_ACCOUNT_ID: ACCOUNT, ...env}})
    const base = ['create', '--workflow', WORKFLOW, '--instance', 'recover-e2', '--op', 'recover', '--epoch', '2', '--reason', 'rehearsal', '--ledger-current', 'true']
    const dry = cli([...base, '--token-stdin'], TOK + '\n')
    assert.equal(dry.status, 0, dry.stdout + dry.stderr)
    assert.match(dry.stdout, /would send: POST \/accounts\/<account>\/workflows\/tenorlock-recovery-rehearsal\/instances/)
    assert.match(dry.stdout, /<token: suspend env=rehearsal/)
    clean([dry.stdout, dry.stderr], 'WS9 dry')
    for (const bad of [[...base, '--token', TOK], [...base, TOK], [...base, '--auth', TOK]]) {
      const res = cli(bad, '')
      assert.equal(res.status, 1)
      assert.match(res.stdout, /send: refused: /)
      clean([res.stdout, res.stderr], 'WS9 refused')
    }
    const staging = cli(['create', '--workflow', 'tenorlock-recovery', '--instance', 'status-a', '--op', 'status'], '')
    assert.match(staging.stdout, /staging recovery Workflow is refused/)
    assert.equal(existsSync(join(pdir, 'workflow-send-journal.json')), false, 'refusals and dry runs journal nothing')
  } finally { rmSync(pdir, {recursive: true, force: true}) }
})
