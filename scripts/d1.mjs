// A small D1-compatible adapter over node:sqlite for the dependency-free tests of the private app.
// prepare().bind().first()/all()/run(), batch() as one transaction, and foreign keys switched on.
import { DatabaseSync } from 'node:sqlite'
import { readFileSync, readdirSync } from 'node:fs'

export function d1(path = ':memory:', migrationsDir = null) {
  const db = new DatabaseSync(path)
  db.exec('PRAGMA foreign_keys = ON')
  if (migrationsDir) for (const file of readdirSync(migrationsDir).filter(f => f.endsWith('.sql')).sort())
    db.exec(readFileSync(`${migrationsDir}/${file}`, 'utf8'))
  const plain = rows => rows.map(r => ({...r}))
  const statement = (sql, params = []) => ({
    sql, params,
    bind: (...values) => statement(sql, values.map(v => v === undefined ? null : v)),
    async first(column) { const row = db.prepare(sql).get(...params); return row === undefined ? null : column ? row[column] : {...row} },
    async all() { return {results: plain(db.prepare(sql).all(...params)), success: true, meta: {}} },
    async run() { const r = db.prepare(sql).run(...params); return {success: true, results: [], meta: {changes: Number(r.changes)}} },
    exec: () => statement
  })
  return {
    raw: db,
    prepare: sql => statement(sql),
    async batch(list) {
      if (!list.length) throw new Error('D1_ERROR: batch needs at least one statement')   // as real D1
      db.exec('BEGIN')
      try {
        // Like D1: one transaction, and a SELECT in a batch returns its rows.
        const out = list.map(s => {
          const st = db.prepare(s.sql)
          if (st.columns().length) return {success: true, results: plain(st.all(...s.params)), meta: {changes: 0}}
          const r = st.run(...s.params)
          return {success: true, results: [], meta: {changes: Number(r.changes)}}
        })
        db.exec('COMMIT')
        return out
      } catch (error) { db.exec('ROLLBACK'); throw error }
    },
    async exec(sql) { db.exec(sql); return {count: 1, duration: 0} },
    close: () => db.close()
  }
}
export const ledger = (path) => d1(path, 'migrations-ledger')
export const control = (path) => d1(path, 'migrations-control')
