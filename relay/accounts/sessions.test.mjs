import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomBytes, createHash } from 'node:crypto'
import {
  mkdtempSync,
  readFileSync,
  existsSync,
  statSync,
  writeFileSync,
  symlinkSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { testService } from './test-service.mjs'
import { accounts } from '../../src/accounts.js'
import { sessionFile } from '../../src/session-file.js'

const home = () => mkdtempSync(join(tmpdir(), 'cc-remember-'))
const credential = () => randomBytes(32).toString('base64url')
const digest = (value) => createHash('sha256').update(value).digest('base64url')
const read = (dir) => JSON.parse(readFileSync(join(dir, 'auth.json'), 'utf8'))
const action = (client, op, values = {}) => client.handle({ op, ...values })

test('file sessions restore, rotate, recover from interruption and respect device revocation', async (t) => {
  const service = await testService()
  const previous = process.env.CC_ACCOUNTS_URL
  process.env.CC_ACCOUNTS_URL = service.origin
  t.after(async () => {
    if (previous === undefined) delete process.env.CC_ACCOUNTS_URL
    else process.env.CC_ACCOUNTS_URL = previous
    await service.stop()
  })
  const client = (dir) => accounts(dir, 47831)
  async function signin(dir, person, remember = true) {
    const app = client(dir)
    const { url } = await action(app, 'start', { provider: 'github', remember })
    const state = await service.start(url.slice(service.origin.length))
    const ticket = new URL(await service.finish(state, person)).searchParams.get('ticket')
    assert.ok(await app.complete(ticket))
    return app
  }
  const a = home(),
    b = home(),
    c = home()
  const first = await signin(a, 0)
  const user = (await action(first, 'me')).user
  const before = read(a)
  if (process.platform !== 'win32') assert.equal(statSync(join(a, 'auth.json')).mode & 0o777, 0o600)
  assert.deepEqual(Object.keys(before).sort(), ['origin', 'token', 'version'])
  const restored = client(a)
  assert.equal(restored.status().signedIn, false)
  const [status, profile] = await Promise.all([action(restored, 'restore'), action(restored, 'me')])
  assert.ok(status.signedIn)
  assert.deepEqual(profile.user, user)
  assert.ok(!JSON.stringify(profile).includes(read(a).token))
  assert.ok(read(a).token !== before.token)
  assert.equal((await service.call({ action: 'me' }, before.token)).status, 401)
  const session = await service.db
    .prepare('SELECT created, expires FROM sessions WHERE hash=?')
    .bind(digest(read(a).token))
    .first()
  assert.ok(session.expires - Date.now() > 29 * 86400000)
  const old = read(a).token,
    next = credential()
  sessionFile(a, service.origin).save(old, next)
  assert.equal((await service.call({ action: 'renew', nextHash: digest(next) }, old)).status, 200)
  const recovered = client(a)
  assert.ok((await action(recovered, 'restore')).signedIn)
  assert.ok(!read(a).next && read(a).token !== next)
  const second = await signin(b, 0)
  const stranger = await signin(c, 1)
  const devices = (await action(second, 'me')).devices
  const target = devices.find((d) => !d.current)
  assert.equal(devices.length, 2)
  assert.equal(target.created, session.created)
  await assert.rejects(action(stranger, 'revokeDevice', { device: target.id }), /unavailable/)
  await action(second, 'revokeDevice', { device: target.id })
  assert.equal((await action(client(a), 'restore')).signedIn, false)
  assert.ok(!existsSync(join(a, 'auth.json')))
  await action(second, 'logout')
  assert.ok(!existsSync(join(b, 'auth.json')))
  assert.equal(client(b).status().restoring, false)
  await signin(b, 0, false)
  assert.ok(!existsSync(join(b, 'auth.json')))
  await service.db
    .prepare('UPDATE sessions SET expires=0 WHERE hash=?')
    .bind(digest(read(c).token))
    .run()
  assert.equal((await action(client(c), 'restore')).signedIn, false)
  assert.ok(!existsSync(join(c, 'auth.json')))
  await signin(a, 0)
  await action(await signin(b, 0), 'logoutAll')
  assert.equal((await action(client(a), 'restore')).signedIn, false)
  assert.ok(!existsSync(join(a, 'auth.json')))
  await signin(a, 0)
  const offline = client(a)
  const actual = globalThis.fetch
  globalThis.fetch = async () => {
    throw Error('Offline')
  }
  try {
    assert.ok((await action(offline, 'restore')).restoreError)
    assert.ok(existsSync(join(a, 'auth.json')))
  } finally {
    globalThis.fetch = actual
  }
  assert.deepEqual((await action(offline, 'me')).user, user)
})

test('malformed, foreign and symlinked files cannot supply credentials', () => {
  const dir = home(),
    path = join(dir, 'auth.json')
  const file = sessionFile(dir, 'https://one.example')
  writeFileSync(path, '{', { mode: 0o600 })
  assert.ok(!file.load())
  file.save(credential())
  assert.ok(!sessionFile(dir, 'https://two.example').load())
  if (process.platform !== 'win32') {
    const other = home()
    symlinkSync(path, join(other, 'auth.json'))
    const linked = sessionFile(other, 'https://one.example')
    assert.ok(!linked.load())
    assert.throws(() => linked.save(credential()), /private session/)
  }
})
