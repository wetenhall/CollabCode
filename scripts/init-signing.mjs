import { generateKeyPairSync } from 'node:crypto'
import { mkdirSync, writeFileSync, existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

const folder = join(homedir(), '.collabcode-signing')
const path = join(folder, 'release.pem')
const pin = 'src/update-key.json'
if (existsSync(path) || existsSync(pin))
  throw Error('Signing key already initialized. Never replace an existing release key.')
mkdirSync(folder, { recursive: true, mode: 0o700 })
const pair = generateKeyPairSync('ed25519')
writeFileSync(path, pair.privateKey.export({ type: 'pkcs8', format: 'pem' }), {
  flag: 'wx',
  mode: 0o600,
})
writeFileSync(
  pin,
  JSON.stringify({ publicKey: pair.publicKey.export({ type: 'spki', format: 'pem' }) }, null, 2) +
    '\n',
  { flag: 'wx' },
)
console.log('Saved public verification key and private signing key in separate locations.')
