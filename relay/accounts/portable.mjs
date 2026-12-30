// Small, disposable SQLite adapter for the standalone two-window demo only.
// The Worker itself and the provider simulation are shared with the D1 tests.
import { DatabaseSync } from 'node:sqlite'
import schema from './migrations/0001_accounts.sql'
import messages from './migrations/0003_messages.sql'
import devices from './migrations/0002_remembered_devices.sql'
import worker from './worker.js'
export const Response = globalThis.Response
export async function runtime(bindings, outbound) {
  const sql = new DatabaseSync(':memory:')
  sql.exec(schema)
  sql.exec(devices)
  sql.exec(messages)
  const db = {
    prepare(query) {
      const stmt = sql.prepare(query)
      return {
        bind(...values) {
          return {
            first: () => stmt.get(...values),
            run: () => ({ meta: stmt.run(...values) }),
            all: () => ({ results: stmt.all(...values) }),
          }
        },
      }
    },
    batch(statements) {
      sql.exec('BEGIN')
      try {
        const result = statements.map((s) => s.all())
        sql.exec('COMMIT')
        return result
      } catch (e) {
        sql.exec('ROLLBACK')
        throw e
      }
    },
  }
  const env = { ...bindings, DB: db, LIMIT: { limit: () => ({ success: true }) } }
  // esbuild routes only this bundled Worker’s fetch calls to this test handler.
  globalThis.collabDemoOutbound = (url, init) => outbound(new Request(url, init))
  return {
    db,
    mf: {
      dispatchFetch: (url, init) => worker.fetch(new Request(url, init), env),
      dispose: () => sql.close(),
    },
  }
}
