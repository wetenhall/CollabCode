import { Miniflare, Response, convertV4MiniflareOptions } from 'miniflare'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
export { Response }
export async function runtime(bindings, outboundService) {
  const mf = new Miniflare(
    convertV4MiniflareOptions({
      host: '127.0.0.1',
      port: 0,
      workers: [
        {
          name: 'accounts',
          modules: true,
          scriptPath: fileURLToPath(new URL('./worker.js', import.meta.url)),
          compatibilityDate: '2026-12-17',
          d1Databases: { DB: 'accounts' },
          ratelimits: { LIMIT: { namespace_id: '2071', simple: { limit: 500, period: 60 } } },
          bindings,
          outboundService,
        },
      ],
    }),
  )
  const db = await mf.getD1Database('DB')
  const schema = ['0001_accounts.sql', '0002_remembered_devices.sql', '0003_messages.sql']
    .map((name) => readFileSync(new URL('./migrations/' + name, import.meta.url), 'utf8'))
    .join('\n')
  const sql = schema
    .split(/;\s*\n(?=CREATE|$)/)
    .map((s) => s.trim())
    .filter(Boolean)
  await db.batch(sql.map((s) => db.prepare(s)))
  return { mf, db }
}
