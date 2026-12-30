import test from 'node:test'
import assert from 'node:assert/strict'
import { generateKeyPairSync, sign, createHash } from 'node:crypto'
import { mkdtempSync, existsSync, writeFileSync, mkdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import {
  latest,
  eligible,
  manifestName,
  assetName,
  platforms,
  repository,
  readManifest,
  download,
} from '../src/update-feed.js'
import { updateService } from '../src/update-service.js'
import {
  replace,
  folderName,
  resources,
  windowsFiles,
  validateInstall,
} from '../src/install-update.js'

const current = '0.7.0',
  beta = '0.7.1-beta.2'
const { privateKey, publicKey } = generateKeyPairSync('ed25519')
function signed(version = beta) {
  const assets = {}
  for (const platform of platforms) {
    const name = assetName(version, platform)
    assets[platform] = {
      name,
      sha256: createHash('sha256').update(name).digest('hex'),
      size: name.length,
    }
  }
  const payload = JSON.stringify({
    product: repository,
    format: 1,
    version,
    assets,
    notes: 'New features',
  })
  return { payload, signature: sign(null, Buffer.from(payload), privateKey).toString('base64') }
}
function temp(t) {
  const dir = mkdtempSync(join(tmpdir(), 'cc-update-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}
function structure(target, platform, version) {
  const base = resources(target, platform)
  mkdirSync(base, { recursive: true })
  if (platform === 'Windows-x64')
    mkdirSync(join(base, 'runtimes/win-x64/native'), { recursive: true })
  if (platform === 'mac') mkdirSync(join(target, 'Contents', 'MacOS'), { recursive: true })
  for (const name of [
    'app.js',
    'server.cjs',
    'index.html',
    'updater.cjs',
    'style.css',
    ...(platform === 'mac'
      ? ['../MacOS/node', '../MacOS/CollabCode']
      : ['node.exe', 'Start CollabCode.cmd', ...windowsFiles]),
  ])
    writeFileSync(join(base, name), version)
  writeFileSync(join(base, 'installation.json'), JSON.stringify({ version, platform }))
  return base
}
test('release selection orders versions, ignores drafts and unreleased commits, and never downgrades', async () => {
  const entries = [
    'v0.6.99',
    'v0.7.10-beta.12',
    'v0.7.10-beta.2',
    'v0.7.2',
    'v0.7.1',
    'v8.0.0',
    'main',
    'v8.1.0',
  ].map((tag_name, index) => ({
    tag_name,
    prerelease: tag_name.includes('beta'),
    draft: index === 5,
    assets: index === 7 ? [] : [{ name: manifestName }],
  }))
  const request = async (url) =>
    Response.json(
      url.hostname === 'api.github.com' ? entries : signed(url.pathname.split('/').at(-2).slice(1)),
    )
  assert.equal((await latest(current, 'beta', request)).version, '0.7.10-beta.12')
  assert.equal((await latest(current, 'stable', request)).version, '0.7.2')
  assert.equal(await latest('1.0.0', 'beta', request), null)
  assert(eligible('0.7.1', beta, 'stable'))
  for (const v of [current, '0.7.0-beta.1', '0.7.1-beta.1', '0.7.01', '../0.7.2', '1.2.3/bad'])
    assert(!eligible(v, current, 'stable'))
  await assert.rejects(
    latest(current, 'beta', async () => Response.redirect('https://example.org/file')),
    /Unexpected update host/,
  )
})
test('updates are pinned to the publisher, tag and platform, with no partial or modified downloads', async (t) => {
  const envelope = signed()
  const manifest = readManifest(envelope, beta, publicKey)
  assert.throws(() => readManifest(envelope, beta), /signature/)
  assert.throws(() => readManifest(envelope, '0.7.2', publicKey), /Unexpected/)
  assert.throws(
    () => readManifest({ ...envelope, payload: envelope.payload + ' ' }, beta, publicKey),
    /signature/,
  )
  const dir = temp(t)
  for (const platform of platforms) {
    const asset = manifest.assets[platform]
    const file = join(dir, asset.name)
    for (const body of [asset.name.slice(1), asset.name + '?', asset.name.toUpperCase()]) {
      await assert.rejects(
        download(
          beta,
          asset,
          file,
          () => {},
          null,
          async () => new Response(body),
        ),
      )
      assert(!existsSync(file) && !existsSync(file + '.part'))
    }
    await download(
      beta,
      asset,
      file,
      () => {},
      null,
      async () => new Response(asset.name),
    )
    assert.equal(readFileSync(file, 'utf8'), asset.name)
  }
})
for (const platform of platforms) {
  test(
    platform + ' installation preserves the old app and restores it on startup failure',
    async (t) => {
      for (const success of [true, false]) {
        const dir = temp(t)
        const target = join(dir, folderName(platform)),
          stage = join(dir, 'stage')
        structure(target, platform, current)
        structure(join(stage, folderName(platform)), platform, beta)
        writeFileSync(join(dir, 'project.txt'), 'my work')
        const started = []
        const op = replace(
          { platform, current, version: beta, target },
          stage,
          async (path) =>
            started.push(readFileSync(join(resources(path, platform), 'server.cjs'), 'utf8')),
          async () => success,
        )
        if (success)
          assert.equal(readFileSync(join(resources(await op, platform), 'app.js'), 'utf8'), current)
        else await assert.rejects(op, /restored/)
        assert.deepEqual(started, success ? [beta] : [beta, current])
        assert.equal(readFileSync(join(dir, 'project.txt'), 'utf8'), 'my work')
      }
    },
  )
}
test('source and mismatched installations cannot trigger updates or arbitrary commands', async (t) => {
  const home = temp(t)
  const api = updateService({
    home,
    base: home,
    version: current,
    platform: 'mac',
    automatic: false,
  })
  assert.equal((await api({ command: 'status' })).supported, false)
  await assert.rejects(api({ command: 'install', version: beta }))
})
test('preferences persist, background failures leave the app usable, and unknown keys are refused', async (t) => {
  const home = temp(t)
  const base = structure(join(home, folderName('mac')), 'mac', current)
  const opts = {
    home,
    base,
    version: current,
    platform: 'mac',
    automatic: false,
    lookup: async () => ({ version: beta, envelope: signed() }),
  }
  const api = updateService(opts)
  await api({ command: 'preferences', auto: false, channel: 'beta' })
  await delay(10)
  assert.match((await api({ command: 'status' })).error, /signature/)
  const status = await updateService(opts)({ command: 'status' })
  assert.equal(status.channel, 'beta')
  assert(!status.auto)
  await assert.rejects(api({ command: 'install', version: beta }))
  await assert.rejects(api({ command: 'preferences', channel: 'external', auto: true }))
})

test('Windows update validation rejects a missing desktop host or WebView2 loader', async (t) => {
  const dir = temp(t)
  for (const missing of ['CollabCode.exe', 'runtimes/win-x64/native/WebView2Loader.dll']) {
    const target = structure(join(dir, folderName('Windows-x64')), 'Windows-x64', beta)
    await validateInstall(target, 'Windows-x64', beta)
    rmSync(join(target, missing))
    await assert.rejects(validateInstall(target, 'Windows-x64', beta))
  }
})
