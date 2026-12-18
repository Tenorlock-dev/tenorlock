import { DatabaseSync } from 'node:sqlite'
import { readFileSync, readdirSync } from 'node:fs'
export function database() {
  const db = new DatabaseSync(':memory:')
  for (const file of readdirSync('migrations').filter(f => f.endsWith('.sql')).sort())
    db.exec(readFileSync('migrations/'+file,'utf8'))
  return {
    db, env: { DB: { prepare(sql) {
      return { async all() { return {results:db.prepare(sql).all()} } }
    } } }
  }
}
