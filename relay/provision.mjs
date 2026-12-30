// Run once on the host after deploying a fresh Worker. The token is passed
// through stdin, never as an argument, and is never included in release files.
import { randomBytes } from 'node:crypto'
import { mkdirSync, writeFileSync, existsSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const url = process.argv[2]
if (!/^wss:\/\/collabcode-relay\.[a-z0-9-]+\.workers\.dev$/.test(url))
  throw Error('Supply the deployed wss:// address.')
const folder = join(homedir(), '.collabcode')
mkdirSync(folder, { recursive: true, mode: 0o700 })
const file = join(folder, 'relay.json')
if (!existsSync(file))
  writeFileSync(file, JSON.stringify({ url, token: randomBytes(32).toString('base64url') }), {
    flag: 'wx',
    mode: 0o600,
  })
const config = JSON.parse(readFileSync(file, 'utf8'))
if (config.url !== url || !/^[\w-]{43}$/.test(config.token))
  throw Error('Existing relay configuration differs. Check the deployment.')
const result = spawnSync(
  process.execPath,
  ['node_modules/wrangler/bin/wrangler.js', 'secret', 'put', 'HOST_TOKEN'],
  {
    cwd: fileURLToPath(new URL('.', import.meta.url)),
    input: config.token,
    stdio: ['pipe', 'inherit', 'inherit'],
    env: { ...process.env, WRANGLER_SEND_METRICS: 'false', WRANGLER_HIDE_BANNER: 'true' },
  },
)
if (result.status !== 0)
  throw Error('Hosting credential upload failed. Retry provisioning before inviting people.')
