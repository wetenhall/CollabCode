// Mimic the browser connection in 0.7.0 and request the real signed update.
// This runs only inside a disposable Windows Actions VM after a beta publication.
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { WebSocket } from 'ws'
import pkg from '../package.json' with { type: 'json' }
import { repository, manifestName, readManifest, download } from '../src/update-feed.js'

assert.equal(process.env.GITHUB_ACTIONS, 'true')
assert.equal(process.platform, 'win32')
const work = join(process.env.RUNNER_TEMP, 'test automatic upgrade')
const home = join(work, 'home')
const target = join(work, 'CollabCode-Windows')
const from = '0.7.0'
const response = await fetch(
  'https://github.com/' + repository + '/releases/download/v' + from + '/' + manifestName,
)
assert(response.ok)
const asset = readManifest(await response.json(), from).assets['Windows-x64']
await mkdir(work, { recursive: true })
const zip = join(work, asset.name)
await download(from, asset, zip, () => {})
execFileSync('tar.exe', ['-xf', zip, '-C', work])
const child = spawn(join(target, 'node.exe'), [join(target, 'server.cjs')], {
  cwd: work,
  stdio: ['ignore', 'pipe', 'inherit'],
  env: { ...process.env, CC_HOME: home },
})
const exited = once(child, 'exit')
const timer = setTimeout(() => {
  console.error('Update test timed out')
  process.exit(1)
}, 120000)
try {
  await Promise.race([
    once(child.stdout, 'data'),
    exited.then(() => {
      throw Error('Original app failed to start')
    }),
  ])
  const origin = 'http://127.0.0.1:47831'
  const key = (await readFile(join(home, 'local.key'), 'utf8')).trim()
  async function api(action, fields = {}) {
    const res = await fetch(origin + '/api', {
      method: 'POST',
      headers: { origin, 'x-cc-key': key, 'content-type': 'application/json' },
      body: JSON.stringify({ action, ...fields }),
    })
    const data = await res.json()
    if (!res.ok) throw Error(data.error)
    return data
  }
  const { id } = await api('create', { name: 'Windows upgrade check' })
  const ws = new WebSocket('ws://127.0.0.1:47831/sync/' + id, 'cc-' + key, { origin })
  await once(ws, 'open')
  let status = await api('update', { command: 'preferences', auto: true, channel: 'beta' })
  while (['checking', 'downloading'].includes(status.phase)) {
    await sleep(300)
    status = await api('update', { command: 'status' })
  }
  assert.equal(status.phase, 'ready', status.error)
  assert.equal(status.latest, pkg.version)
  assert.equal(
    (await api('update', { command: 'install', version: pkg.version })).phase,
    'installing',
  )
  assert.deepEqual(await exited, [0, null])
  const report = join(home, 'updates', 'result.json')
  for (let i = 0; i < 100; i++) {
    await sleep(700)
    const result = await readFile(report, 'utf8').catch(() => null)
    if (result) {
      assert.equal(JSON.parse(result).message, 'Updated to ' + pkg.version + '.')
      assert(
        (await api('list')).projects.some((p) => p.id === id && p.name === 'Windows upgrade check'),
      )
      console.log('Verified automatic upgrade from 0.7.0 and project persistence')
      break
    }
    if (i === 99) throw Error('Update did not finish')
  }
} finally {
  clearTimeout(timer)
  if (child.exitCode === null) child.kill()
}
