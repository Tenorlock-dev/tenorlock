// The workspace file on this computer: where it lies, opening, one transaction for one call, and changing its format.
// The only file that touches SQLite. SQLite is loaded with the first call that needs the workspace, never before.
import { networkOfChain } from './networks.ts'
import { randomBytes } from 'node:crypto'
import { existsSync, linkSync, lstatSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { homedir, platform, uptime } from 'node:os'
import { basename, dirname, isAbsolute, join } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import { holdsNow, type Book, type Uptime } from '../claims.ts'
import { labelProblem } from '../records.ts'
import { STEPS as RHYTHMS, entryOf, hasMonth, isMonth, monthIn, ruleOf, sameRhythm, seriesOf, startFits, withRepeats, type Entry, type Filled, type Repeat } from '../repeats.ts'
import { APPLICATION_ID, FORMAT, FORMAT_1, FORMAT_2, REPEATS_FORMAT } from './format.ts'

export type Row = Record<string, any>
export type StoreCode = 'busy' | 'foreign_file' | 'newer_format' | 'damaged' | 'cannot_open' | 'cannot_save' | 'invalid_folder' | 'invalid_agent' | 'old_node'
export class StoreError extends Error {
  code: StoreCode
  say: string                                      // names a more exact text than the code does
  constructor(code: StoreCode, cause?: unknown, say: string = code) { super(code, {cause}); this.code = code; this.say = say }
}

export const FILE = 'workspace.db', VARIABLE = 'TENORLOCK_DATA_DIR', AGENT_VARIABLE = 'TENORLOCK_AGENT'
export const NO_HASH = '0'.repeat(64), SERIES = 24            // the characters of an ID that all rules and entries of a repeat share
const KEPT_BACKUPS = 2, WAIT_MS = 5000

// The usual place for the data of a program on each system. The variable names another folder.
export function workspaceFile(env: Record<string, string | undefined>, system = platform(), home = homedir()): string {
  const own = env[VARIABLE]
  if (own) { if (!isAbsolute(own)) throw new StoreError('invalid_folder'); return join(own, FILE) }
  if (system === 'darwin') return join(home, 'Library/Application Support/tenorlock', FILE)
  if (system === 'win32') return join(env.LOCALAPPDATA || join(home, 'AppData/Local'), 'tenorlock', FILE)
  return join(env.XDG_DATA_HOME && isAbsolute(env.XDG_DATA_HOME) ? env.XDG_DATA_HOME : join(home, '.local/share'), 'tenorlock', FILE)
}

export type Clock = {now(): number, up(): Uptime}
let boot: string | null | undefined
// A name for the agent, from the settings of the AI app: it stands beside what this program saves. The same rule as for labels.
export function agentName(env: Record<string, string | undefined>): string | null {
  const name = env[AGENT_VARIABLE]
  if (!name) return null
  if (labelProblem(name)) throw new StoreError('invalid_agent')
  return name
}

// Linux names the running system. Elsewhere there is no such name, and a smaller uptime is the only sign of a restart.
function bootId(): string | null {
  if (boot === undefined) try { boot = readFileSync('/proc/sys/kernel/random/boot_id', 'utf8').trim() || null } catch { boot = null }
  return boot
}
export const systemClock: Clock = {now: Date.now, up: () => ({boot_id: bootId(), up_ms: Math.floor(uptime() * 1000)})}
export const utc = (ms: number) => new Date(ms).toISOString().slice(0, 19) + 'Z'
export const newId = (prefix: string) => `${prefix}_${randomBytes(16).toString('hex')}`

const errcode = (e: unknown) => { const n = (e as {errcode?: unknown} | null)?.errcode; return typeof n === 'number' ? n & 0xff : null }
const isBusy = (e: unknown) => errcode(e) === 5 || errcode(e) === 6
// What SQLite or the file system said, as one of a few names. Anything else is a fault in this program and passes through.
function named(e: unknown, saving: boolean): unknown {
  if (isBusy(e)) return new StoreError('busy', e)
  const n = errcode(e), io = (e as {code?: unknown} | null)?.code
  if (n === 11) return new StoreError('damaged', e)
  if (n === 26) return new StoreError('foreign_file', e)
  if ((e as {code?: unknown} | null)?.code === 'ERR_OUT_OF_RANGE') return new StoreError('damaged', e)      // a whole number that is too large to be read exactly
  if (n === 8 || n === 10 || n === 13 || n === 14) return new StoreError(saving ? 'cannot_save' : 'cannot_open', e)
  if (typeof io === 'string' && /^E(ACCES|PERM|ROFS|NOSPC|DQUOT|IO|NOTDIR|ISDIR|NOENT|EXIST|LOOP|NAMETOOLONG|MFILE|NFILE|FBIG)$/.test(io)) return new StoreError(saving ? 'cannot_save' : 'cannot_open', e)
  return e
}
// Only a file that is truly missing means that nothing is saved. A folder that cannot be entered, a link that leads nowhere
// or something else in the place of the file is an error: the figures may be there and only out of reach.
function isThere(file: string): boolean {
  const missing = (e: unknown) => (e as {code?: string}).code === 'ENOENT'
  try { if (statSync(file).isFile()) return true; throw new StoreError('cannot_open') } catch (e) { if (!missing(e)) throw e }
  for (let at = file; ; at = dirname(at)) {
    try { lstatSync(at) } catch (e) { if (missing(e) && dirname(at) !== at) continue; throw e }
    statSync(at)                                   // the nearest thing that exists: fails for a link that leads nowhere
    return at === file
  }
}
// Gives a finished file its real name, unless that name is taken. So nobody ever finds half a file under it.
export function giveName(temporary: string, name: string, link = linkSync): boolean {
  const taken = (e: unknown) => { if ((e as {code?: string}).code === 'EEXIST') return true; throw e }
  try { link(temporary, name) } catch {
    // The name is taken, or this drive cannot give a file a second name. Then the name is taken first and the file is moved over it.
    try { writeFileSync(name, '', {flag: 'wx', mode: 0o600}) } catch (x) { return !taken(x) }
    try { renameSync(temporary, name) } catch (x) { rmSync(name, {force: true}); throw x }
    return true
  }
  rmSync(temporary, {force: true})
  return true
}
const sleep = (ms: number) => new Promise(done => setTimeout(done, ms))
const value = (db: DatabaseSync, sql: string) => Object.values(db.prepare(sql).get() as Row)[0]
const configure = (db: DatabaseSync) => db.exec('PRAGMA foreign_keys = ON; PRAGMA recursive_triggers = ON; PRAGMA secure_delete = ON; PRAGMA trusted_schema = OFF')

// One transaction. The time was read after the lock was held, so nobody decides with a time from before somebody else's change.
export type Tx = {
  now: string, ms: number, up: Uptime, run_id: string, agent: string | null, created: boolean,
  noticed: boolean,                                                 // while reading: a hold is no longer as it is stored
  all(sql: string, ...values: any[]): Row[], get(sql: string, ...values: any[]): Row | undefined, run(sql: string, ...values: any[]): number,
  revision: {changed: boolean, set: number | null, rules: boolean},                 // set: the number an opened records file brings with it
  insert(table: Table, row: Row, kind?: string): Row, change(table: Table, id: string, patch: Row, kind: string): Row,
  // stored: the rows as they are. For everything that changes one of them. repeats: the rules that are running.
  // filled: the same with the entries of repeats that count now, and those to come. For every question and every figure. include: entries
  // that the question is about. book: the rows of filled. commitment: a stored one, or an entry as its rule says it.
  stored(): Book, repeats(): Repeat[], filled(include?: readonly (string | null)[]): Filled, book(include?: readonly (string | null)[]): Book, commitment(id: string): Row | undefined
}
// Thrown when something is to be saved that the format of the file has no place for yet. The call is then undone, the file is changed, and
// the call is made again.
class FormatNeeded extends Error { to: number; constructor(to: number) { super('another format is needed'); this.to = to } }
// In the field for the transaction of a payment: it was not paid from the wallet of its account, so there is none to look for.
export const ELSEWHERE = 'elsewhere'
// Only of a payment that counts, and only with "yes". A program before 0.5.0 leaves the mark on a payment that it takes back or answers
// anew; there it says nothing any more.
export const paidElsewhere = (p: Row): boolean => p.status === 'recorded' && p.in_balance === 'yes' && p.external_ref === ELSEWHERE
type Table = 'accounts' | 'balances' | 'reserves' | 'budgets' | 'commitments' | 'holds' | 'payments' | 'repeats'
// The tables that name the agent which wrote a row, from the settings of the AI app. It is a name, not a proof.
const SIGNED: readonly Table[] = ['balances', 'reserves', 'holds', 'payments']
const ENTITY: Record<Table, string> = {accounts: 'account', balances: 'balance', reserves: 'reserve', budgets: 'budget', commitments: 'commitment', holds: 'hold', payments: 'payment', repeats: 'repeat'}

// A label is a text of the user. Only the fact that there is one, or that it changed, goes into the history.
const forHistory = ({label, ...row}: Row) => ({...row, ...(label === undefined ? {} : {label: label === null ? null : 'set'})})

function transaction(db: DatabaseSync, clock: Clock, run_id: string, agent: string | null, created: boolean): Tx {
  const ms = clock.now(), now = utc(ms), up = clock.up()
  const all = (sql: string, ...values: any[]) => db.prepare(sql).all(...values) as Row[]
  const get = (sql: string, ...values: any[]) => db.prepare(sql).get(...values) as Row | undefined
  const run = (sql: string, ...values: any[]) => { const r = db.prepare(sql).run(...values); return Number(r.changes) }
  const revision: Tx['revision'] = {changed: false, set: null, rules: false}
  const log = (table: Table, id: string, row_revision: number, kind: string, row: Row) => {
    revision.changed = true
    run('INSERT INTO changes (entity, entity_id, revision, kind, state, agent, run_id, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)', ENTITY[table], id, row_revision, kind, JSON.stringify(forHistory(row)), agent, run_id, now)
  }
  const knows_repeats = () => Number(value(db, 'PRAGMA user_version')) >= REPEATS_FORMAT
  // Asked after every change of a rule, in the same transaction: see format.ts.
  const admit = (table: Table) => { if (table !== 'repeats') return; revision.rules = true; run(`UPDATE meta SET min_reader = n, min_writer = n FROM (SELECT CASE WHEN EXISTS (SELECT 1 FROM repeats WHERE status = 'running') THEN ${REPEATS_FORMAT} ELSE 1 END AS n)`) }
  const tx: Tx = {
    now, ms, up, run_id, agent, created, noticed: false, all, get, run, revision,
    insert(table, given, kind = 'create') {
      if (table === 'repeats' && !knows_repeats()) throw new FormatNeeded(REPEATS_FORMAT)
      const row: Row = SIGNED.includes(table) ? {agent, ...given} : given
      const names = Object.keys(row)
      const {lastInsertRowid} = db.prepare(`INSERT INTO ${table} (${names.join(', ')}) VALUES (${names.map(() => '?').join(', ')})`).run(...names.map(n => row[n]))
      const saved = row.id === undefined ? {seq: Number(lastInsertRowid), ...row} : row
      log(table, String((saved as Row).id ?? (saved as Row).seq), row.revision ?? 1, kind, saved)
      admit(table)
      return saved
    },
    // Guarded by the revision read in this same transaction, and always with one line of history. Only a rule of a repeat brings its new
    // revision with it: that one is above those of all rules of the repeat.
    change(table, id, {revision: given, ...patch}, kind) {
      const before = get(`SELECT * FROM ${table} WHERE id = ?`, id)!, names = Object.keys(patch), revision = given ?? before.revision + 1
      if (revision <= before.revision) throw new Error('a revision went back')
      if (run(`UPDATE ${table} SET ${names.map(n => n + ' = ?').join(', ')}, revision = ? WHERE id = ? AND revision = ?`, ...names.map(n => patch[n]), revision, id, before.revision) !== 1)
        throw new Error('a row changed inside a transaction')
      const after = get(`SELECT * FROM ${table} WHERE id = ?`, id)!
      log(table, id, revision, kind, after)
      admit(table)
      return after
    },
    repeats: () => knows_repeats() ? all(`SELECT * FROM repeats WHERE status = 'running' ORDER BY rowid`).map(({status, ...r}) => r as Repeat) : [],
    filled(include = []) {
      const book = tx.stored(), rules = tx.repeats()
      return rules.length ? withRepeats(book, rules, now, include.filter(x => x !== null)) : {book, counted: book.commitments as Entry[], calculated: new Set(), coming: [], incomplete: []}
    },
    book: include => tx.filled(include).book,
    commitment(id) {
      const row = get('SELECT * FROM commitments WHERE id = ?', id), rule = row ? null : ruleOf(tx.repeats(), id)
      return row ?? (rule ? {...entryOf(rule, monthIn(id)!, all('SELECT id, period FROM budgets') as {id: string, period: string}[]), calculated: true} : undefined)
    },
    // The rows the rules need: the newest usable balance and any later failed one, the newest reserve, everything else.
    // Holds are shown as they are at this moment, also while only reading.
    stored() {
      const seen = get('SELECT boot_id, up_ms FROM meta') as Uptime
      const holds = holdsNow(all('SELECT * FROM holds ORDER BY rowid') as Book['holds'][number][], seen, up)
      if (holds.changed.length) tx.noticed = true
      return {
        accounts: all('SELECT id, unit, chain_id FROM accounts').map(({chain_id, ...a}) => ({...a, network: networkOfChain(chain_id)})),
        balances: all(`SELECT * FROM balances WHERE seq IN (SELECT max(seq) FROM balances GROUP BY account_id UNION SELECT max(seq) FROM balances WHERE status = 'ok' GROUP BY account_id)`),
        reserves: all('SELECT * FROM reserves WHERE seq IN (SELECT max(seq) FROM reserves GROUP BY account_id)'),
        budgets: all('SELECT * FROM budgets'), commitments: all('SELECT * FROM commitments ORDER BY rowid'), payments: all('SELECT * FROM payments ORDER BY rowid').map(p => paidElsewhere(p) ? {...p, paid_elsewhere: true} : p),
        holds: holds.holds
      } as unknown as Book
    }
  }
  return tx
}

// Whether a repeat is running in this file. As long as one is, older programs refuse the file.
const repeating = (db: DatabaseSync) => Number(value(db, 'PRAGMA user_version')) >= REPEATS_FORMAT && db.prepare(`SELECT 1 FROM repeats WHERE status = 'running' LIMIT 1`).get() !== undefined
// A rule with an impossible month would give no due dates, and the money for it would be missing from every figure without a word. So the
// rules in the file are asked for the same as those of a records file, see records.ts. What the columns allow is already checked by SQLite.
function checkRules(tx: Tx, bad: () => never = () => { throw new StoreError('damaged') }): void {
  const day = (v: unknown) => typeof v === 'string' && /^\d{4}-\d\d-\d\d$/.test(v) && Number.isFinite(Date.parse(v)) && new Date(v).toISOString().slice(0, 10) === v
  const rules = tx.all(`SELECT r.*, a.unit, b.unit AS budget_unit, b.account_id AS budget_account FROM repeats r JOIN accounts a ON a.id = r.account_id LEFT JOIN budgets b ON b.id = r.budget_id ORDER BY r.rowid`), series = new Map<string, Row[]>()
  for (const x of rules) {
    const r = x as Repeat & Row, others = series.get(seriesOf(r.id)) ?? []
    if (!isMonth(r.first) || monthIn(r.id) !== r.first || !RHYTHMS.includes(r.every_months) || r.last !== null && !isMonth(r.last)) bad()
    if (r.counts_from !== null && !day(r.counts_from) || !startFits(r)) bad()
    if (r.budget_id && (r.budget_unit !== r.unit || r.budget_account !== null && r.budget_account !== r.account_id)) bad()
    if (others.some(o => o.account_id !== r.account_id || !sameRhythm(o as Repeat, r))) bad()
    // Rules that have ended may lie over each other: they only wait for the user to go on with them.
    if (r.status === 'running') {
      if (r.last !== null && !hasMonth({...r, last: null}, r.last)) bad()
      if (others.some(o => o.status === 'running' && (o.last === null || r.first <= o.last) && (r.last === null || o.first <= r.last))) bad()
    }
    series.set(seriesOf(r.id), [...others, r])
  }
  if (rules.some(r => r.status === 'running')) for (const c of tx.all('SELECT id, account_id FROM commitments')) {
    const of = series.get(seriesOf(c.id))
    if (of && (monthIn(c.id) === null || of[0].account_id !== c.account_id)) bad()
  }
}

// What has expired is stored before anything else is decided, in every account, and with it the uptime of this moment.
function beginWrite(tx: Tx): void {
  const seen = tx.get('SELECT boot_id, up_ms FROM meta') as Uptime
  for (const h of holdsNow(tx.all(`SELECT * FROM holds WHERE state = 'active'`) as Book['holds'][number][], seen, tx.up).changed)
    tx.change('holds', h.id, {state: h.state, left_ms: h.left_ms, boot_id: h.boot_id, up_ms: h.up_ms}, h.state === 'expired' ? 'expire' : 'amend')
  tx.run('UPDATE meta SET boot_id = ?, up_ms = ?', tx.up.boot_id, tx.up.up_ms)
}

// ---- Changing the format of a file that is in use.
// `apply` may rebuild tables. Every trigger is taken off before and put back after it, together with the indexes that a
// rebuilt table lost, and the result is compared with the list from before: a rebuild loses them without a word.
// on_demand: not made when the file is opened, but when something is saved that needs it. Whoever does not use it keeps the file as it is.
export type Step = {to: number, min_reader: number, min_writer: number, on_demand?: boolean, apply(db: DatabaseSync): void}
export const STEPS: readonly Step[] = [{to: REPEATS_FORMAT, min_reader: 1, min_writer: 1, on_demand: true, apply: db => db.exec(FORMAT_2)}]
export function rebuildTable(db: DatabaseSync, table: string, change: (sql: string) => string, columns = '*'): void {
  const sql = (db.prepare(`SELECT sql FROM sqlite_schema WHERE type = 'table' AND name = ?`).get(table) as Row).sql as string
  db.exec(change(sql.replace(`CREATE TABLE ${table}`, `CREATE TABLE ${table}_new`)))
  db.exec(`INSERT INTO ${table}_new SELECT ${columns} FROM ${table}; DROP TABLE ${table}; ALTER TABLE ${table}_new RENAME TO ${table}`)
}
// Answers with the copy that was made before. A file in which nothing was ever saved gets none.
function upgrade(db: DatabaseSync, file: string, steps: readonly Step[], needed = 0): string | null {
  const version = Number(value(db, 'PRAGMA user_version')), todo = steps.filter(s => s.to > version)
  if (needed > Math.max(version, ...todo.map(s => s.to))) throw new Error('there is no step to this format')
  if (!needed && todo.every(s => s.on_demand)) return null
  const copy = db.prepare('SELECT 1 FROM changes LIMIT 1').get() ? backup(db, file, version) : null, drop = () => { if (copy) rmSync(copy, {force: true}) }
  const objects = () => db.prepare(`SELECT type, name, tbl_name, sql FROM sqlite_schema WHERE sql IS NOT NULL AND type IN ('index', 'trigger') ORDER BY name`).all() as Row[]
  db.exec('PRAGMA foreign_keys = OFF; PRAGMA legacy_alter_table = ON')      // has no effect inside a transaction, so before it
  try {
    db.exec('BEGIN IMMEDIATE')
    if (Number(value(db, 'PRAGMA user_version')) !== version) { db.exec('ROLLBACK'); drop(); return null }   // another process was first
    for (const step of todo) {
      const before = objects()
      for (const o of before) if (o.type === 'trigger') db.exec(`DROP TRIGGER ${o.name}`)
      step.apply(db)
      const left = new Set(objects().map(o => o.name))
      for (const o of before) if (!left.has(o.name)) db.exec(o.sql)
      const after = new Map(objects().map(o => [o.name, o.sql]))
      if (before.some(o => after.get(o.name) !== o.sql)) throw new Error('an index or trigger was lost')
      db.prepare('UPDATE meta SET min_reader = ?, min_writer = ?').run(step.min_reader, step.min_writer)
      db.exec(`PRAGMA user_version = ${step.to}`)
    }
    if (db.prepare('PRAGMA foreign_key_check').all().length) throw new Error('a link between two rows was lost')
    db.exec('COMMIT')
    // Only now, and only older ones: another process may have made a copy at the same moment, and takes it away itself.
    if (copy) keepNewest(file, copy)
    return copy
  } catch (e) { if (db.isTransaction) db.exec('ROLLBACK'); drop(); throw e } finally { db.exec('PRAGMA legacy_alter_table = OFF; PRAGMA foreign_keys = ON') }
}
const time = (name: string) => name.replace(/^.*\.format-\d+\./, '')
export const backups = (file: string): string[] => existsSync(dirname(file))
  ? readdirSync(dirname(file)).filter(n => n.startsWith(basename(file) + '.format-') && n.endsWith('.bak')).sort((a, b) => time(a) < time(b) ? -1 : 1).map(n => join(dirname(file), n)) : []
function backup(db: DatabaseSync, file: string, version: number): string {
  const copy = `${file}.format-${version}.${new Date().toISOString().replace(/[:.]/g, '-')}.${randomBytes(3).toString('hex')}.bak`
  // Written under another name first, so that a file with the name of a backup is always complete, also if the program is stopped meanwhile.
  const temporary = copy + UNFINISHED
  try {
    writeFileSync(temporary, '', {flag: 'wx', mode: 0o600})        // SQLite would create it readable for others
    db.prepare('VACUUM INTO ?').run(temporary)
    if (!giveName(temporary, copy)) throw new Error('the name of a new backup is taken')
  } finally { for (const f of [temporary, temporary + '-journal']) rmSync(f, {force: true}) }     // busy: no empty copy stays behind
  return copy
}
// What a program left behind that was stopped while it made a backup. Another one may be at work on it now, so only an old one is taken away.
const UNFINISHED = '.part', LEFT_AFTER_MS = 10 * 60_000
function clearUnfinished(file: string): string[] {
  const all = readdirSync(dirname(file)).filter(n => n.startsWith(basename(file) + '.format-') && (n.endsWith('.bak' + UNFINISHED) || n.endsWith('.bak' + UNFINISHED + '-journal'))).map(n => join(dirname(file), n))
  return all.filter(f => { try { if (Date.now() - statSync(f).mtimeMs < LEFT_AFTER_MS) return true; rmSync(f, {force: true}); return false } catch { return existsSync(f) } })
}
// Takes the older backups away. A newer one than this is of another process, which does the same itself. The newest one that older programs
// can read stays as well: it is the one for going back.
function keepNewest(file: string, copy: string): void {
  const all = backups(file), way_back = all.filter(f => Number(/\.format-(\d+)\.[^/\\]*$/.exec(f)?.[1]) < REPEATS_FORMAT).at(-1)
  for (const old of all.slice(0, Math.max(0, all.indexOf(copy) + 1 - KEPT_BACKUPS))) if (old !== way_back) rmSync(old, {force: true})
  clearUnfinished(file)
}

export type Options = {file: string, clock?: Clock, run_id?: string, steps?: readonly Step[], format?: number, wait_ms?: number, agent?: string | null}
export type Store = ReturnType<typeof openStore>
// One of these per process. The file is opened with the first call that needs it and then stays open: opening and closing
// it a second time would drop the locks this process holds on it.
export function openStore({file, clock = systemClock, run_id = newId('run'), steps = STEPS, format = FORMAT, wait_ms = WAIT_MS, agent = null}: Options) {
  let db: DatabaseSync | null = null, place = '', Database: typeof DatabaseSync | null = null, line: Promise<unknown> = Promise.resolve(), copied: string | null = null

  // Which file the path leads to at this moment. A deleted file could still be read and would answer with figures that are gone.
  const placeNow = () => { try { const s = statSync(file, {bigint: true}); return `${s.dev} ${s.ino}` } catch { return '' } }

  const found = (create: boolean) => { try { return isThere(file) } catch (e) { throw named(e, create) } }
  // A new file is finished under another name first. If the program is stopped meanwhile, nothing stands in the way of the next one.
  function make(Database: typeof DatabaseSync) {
    mkdirSync(dirname(file), {recursive: true, mode: 0o700})
    const temporary = `${file}.new-${randomBytes(6).toString('hex')}`, up = clock.up()
    try {
      writeFileSync(temporary, '', {flag: 'wx', mode: 0o600})              // SQLite would create it readable for others
      const fresh = new Database(temporary)
      try {
        configure(fresh)
        fresh.exec('BEGIN IMMEDIATE')
        fresh.exec(FORMAT_1)
        fresh.prepare('INSERT INTO meta (id, workspace_id, scale, min_reader, min_writer, boot_id, up_ms, created_at) VALUES (1, ?, 18, 1, 1, ?, ?, ?)').run(newId('wsp'), up.boot_id, up.up_ms, utc(clock.now()))
        fresh.exec(`PRAGMA application_id = ${APPLICATION_ID}; PRAGMA user_version = 1; COMMIT`)
      } finally { fresh.close() }
      giveName(temporary, file)                                            // false: another program was first, and its file is used
    } finally { rmSync(temporary, {force: true}); rmSync(temporary + '-journal', {force: true}) }
  }

  async function open(create: boolean): Promise<DatabaseSync | null> {
    if (db && place === placeNow()) return db
    db?.close(); db = null
    // A journal without its file is left from a program that was stopped while it saved, and a file that was then taken away.
    // SQLite would play it into a new file of that name. Looked for first: a running program makes the file before the journal.
    const journal = existsSync(file + '-journal'), there = found(create)
    if (!there && journal) throw new StoreError('cannot_open', undefined, 'journal_left')
    if (!there && !create) return null
    // Before anything is made on the disk. Missing in old versions of Node, and called DatabaseSync before it was Database.
    if (!Database) try { const sqlite = await import('node:sqlite') as any; Database = (sqlite.Database ?? sqlite.DatabaseSync) as typeof DatabaseSync } catch (e) { throw new StoreError('old_node', e) }
    if (!there) make(Database)
    if (statSync(file).size === 0) throw new StoreError('damaged')         // SQLite would take it for a new one
    const opened = new Database(file, {timeout: 10})
    try {
      configure(opened)
      if (Number(value(opened, 'PRAGMA application_id')) !== APPLICATION_ID) throw new StoreError('foreign_file')
      if (value(opened, 'PRAGMA integrity_check(1)') !== 'ok' || opened.prepare('PRAGMA foreign_key_check').get()) throw new StoreError('damaged')
      if (Number(value(opened, 'PRAGMA user_version')) < format) upgrade(opened, file, steps)
      place = placeNow()
      return db = opened
    } catch (e) { opened.close(); throw e }
  }

  // The records as they were before the transaction that is open on the other connection. It holds the lock, so nobody else has changed them since.
  function backupBeside(): string {
    const beside = new Database!(file, {timeout: 10, readOnly: true})
    try { return backup(beside, file, Number(value(beside, 'PRAGMA user_version'))) } finally { beside.close() }
  }

  // Asked in every transaction, because a newer program may change the file while this one is running.
  function admitted(on: DatabaseSync, writing: boolean) {
    if (Number(value(on, 'PRAGMA application_id')) !== APPLICATION_ID) throw new StoreError('damaged')       // emptied or overwritten since it was opened
    if (Number(value(on, 'PRAGMA user_version')) <= format) return
    if (Number(value(on, `SELECT ${writing ? 'min_writer' : 'min_reader'} FROM meta`)) > format) throw new StoreError('newer_format')
  }

  // Calls of this process run one after the other. Waiting for another process never blocks the program: it sleeps between tries.
  function call<T>(writing: boolean, create: boolean, work: (tx: Tx) => T, wait = wait_ms): Promise<T | null> {
    const next = line.then(async () => {
      const until = performance.now() + wait
      const again = async (e: unknown) => { if (!isBusy(e) || performance.now() > until) throw e; await sleep(5 + Math.random() * 40) }
      let failed: unknown, created = false, copy: string | null = null, upgraded = false
      for (;;) {
        try {
          created ||= !db && !found(create)
          const on = await open(create)
          if (!on) return null
          on.exec(writing ? 'BEGIN IMMEDIATE' : 'BEGIN')
          admitted(on, writing)                    // in a reading transaction this takes the lock
          const tx = transaction(on, clock, run_id, agent, created), at_rest = !repeating(on)
          if (Number(value(on, 'PRAGMA user_version')) >= REPEATS_FORMAT) checkRules(tx)
          let result: T | undefined, refusal: unknown = null
          if (!writing) result = work(tx)
          else {
            const filled = at_rest && on.prepare('SELECT 1 FROM changes LIMIT 1').get() !== undefined
            beginWrite(tx)
            on.exec('SAVEPOINT work')
            // A refusal undoes the work, but not the expiries above: what has expired stays expired.
            tx.revision.changed = false              // a hold that ran out is no change of the records
            try {
              result = work(tx)
              // What this program would not read again is never saved: one call that was accepted could lock all records.
              if (tx.revision.rules) checkRules(tx, () => { throw new Error('a rule that could not be read again') })
              if (tx.revision.set !== null) tx.run('UPDATE meta SET revision = ?', tx.revision.set)
              else if (tx.revision.changed) tx.run('UPDATE meta SET revision = revision + 1')
            } catch (e) {
              if (!on.isTransaction) throw e
              if (e instanceof FormatNeeded) { on.exec('ROLLBACK'); const before = upgrade(on, file, steps, e.to); if (before) { copied = before; upgraded = true }; continue }
              on.exec('ROLLBACK TO work'); refusal = e
            }
            // The first repeat that runs keeps older programs out, also if there was one before. The user was told that a backup is made.
            if (!refusal && filled && !upgraded && repeating(on)) copy = backupBeside()
          }
          on.exec('COMMIT')                        // busy while others still read: then all of it is done again
          if (copy) { copied = copy; copy = null; try { keepNewest(file, copied) } catch { /* it is saved, and one backup more does no harm */ } }
          if (refusal) { failed = refusal; break }
          return result as T
        } catch (e) {
          if (db?.isTransaction) db.exec('ROLLBACK')
          if (copy) { rmSync(copy, {force: true}); copy = null }
          if (errcode(e) === 8 || errcode(e) === 10) { db?.close(); db = null }              // the file was moved or deleted: open what is there now
          try { await again(e) } catch (final) { failed = final; break }
        }
      }
      throw named(failed, writing)
    })
    line = next.catch(() => {})
    return next
  }
  return {
    file, run_id,
    // What an answer has called expired stays expired, also after a restart. So a hold found to have ended, or a restart found
    // by reading, is stored at once, by a write that does nothing else. If that is not possible now, the next write does it.
    async read<T>(work: (tx: Tx) => T): Promise<T | null> {
      let noticed = false
      try { return await call(false, false, tx => { try { return work(tx) } finally { noticed = tx.noticed } }) }
      finally { if (noticed) await call(true, false, () => null, Math.min(wait_ms, 500)).catch(() => {}) }
    },
    write: async <T>(work: (tx: Tx) => T) => (await call(true, true, work)) as T,
    // Writes only into a workspace that exists. Null: there is none.
    writeIfThere: <T>(work: (tx: Tx) => T) => call(true, false, work),
    // The copy that was made before the format of the file was changed, told once.
    newCopy() { const copy = copied; copied = null; return copy },
    // Takes a label out of the backups as well. A backup that cannot be cleaned is deleted, because the user asked for the text to go.
    // Answers with the places where it may still be, and never fails: what was asked for is already saved.
    // Of a repeat, the ID is the part that its rules and its entries have in common: the label goes from all of them.
    async forget(id: string, table: 'commitments' | 'budgets' | 'holds' | 'repeats' = 'commitments'): Promise<string[]> {
      const left: string[] = []
      let copies: string[]
      try { copies = backups(file); left.push(...clearUnfinished(file)) } catch { return [dirname(file)] }
      for (const copy of copies) {
        let old: DatabaseSync | null = null
        try { old = new Database!(copy, {timeout: 1000}); configure(old)
          if (table === 'repeats') {
            const kept = old.prepare(`SELECT name FROM sqlite_schema WHERE type = 'table' AND name IN ('repeats', 'commitments')`).all() as Row[]      // a copy from before has no repeats
            for (const {name} of kept) old.prepare(`UPDATE ${name} SET label = NULL WHERE substr(id, 5, ${SERIES}) = ?`).run(id)
            old.prepare(`UPDATE requests SET body_sha256 = ? WHERE substr(entity_id, 5, ${SERIES}) = ?`).run(NO_HASH, id)
          } else {
            old.prepare(`UPDATE ${table} SET label = NULL WHERE id = ?`).run(id)
            old.prepare(`UPDATE requests SET body_sha256 = ? WHERE entity_id = ?`).run(NO_HASH, id)
          }
          old.close() }
        catch { try { old?.close() } catch { /* already closed */ } try { rmSync(copy, {force: true}) } catch { left.push(copy) } }
      }
      return left
    },
    close() { db?.close(); db = null }
  }
}
