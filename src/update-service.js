import { fork } from 'node:child_process'
import { basename, dirname, join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { existsSync, readFileSync, statSync, writeFileSync, mkdirSync, renameSync } from 'node:fs'
import { copyFile, mkdtemp, chmod } from 'node:fs/promises'
import { latest, download, readManifest, digest, eligible, manifestName } from './update-feed.js'
import { validateInstall, folderName } from './install-update.js'

function load(path) {
  try {
    return JSON.parse(readFileSync(path, 'utf8'))
  } catch {
    return null
  }
}
function save(path, obj) {
  writeFileSync(path + '.tmp', JSON.stringify(obj), { mode: 0o600 })
  renameSync(path + '.tmp', path)
}
const badMessage = 'Check your internet connection or try again later.'
function message(err) {
  return err?.message === 'fetch failed' || err?.name === 'TimeoutError' ? badMessage : err.message
}
export async function handoff(job, base, canRestart) {
  const temp = await mkdtemp(join(tmpdir(), 'collabcode-helper-'))
  const node = join(temp, basename(process.execPath))
  const helper = join(temp, 'updater.cjs')
  await copyFile(process.execPath, node)
  await chmod(node, 0o700)
  await copyFile(join(base, 'updater.cjs'), helper)
  const child = fork(helper, [], {
    execPath: node,
    execArgv: [],
    detached: true,
    cwd: temp,
    stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
    windowsHide: true,
  })
  try {
    await new Promise((ok, fail) => {
      child.once('error', fail)
      child.once('exit', () => fail(Error('Update helper stopped.')))
      child.once('message', (m) =>
        m === 'prepared' ? ok() : fail(Error(m.error || 'Could not stage this update.')),
      )
      child.send(job)
    })
    canRestart()
    await new Promise((ok, fail) => child.send('install', (err) => (err ? fail(err) : ok())))
    child.unref()
  } catch (err) {
    if (child.connected) child.disconnect()
    throw err
  }
}
export function updateService({
  base,
  home,
  version,
  platform,
  canRestart,
  restart,
  lookup = latest,
  transfer = download,
  apply = handoff,
  automatic = true,
}) {
  const target = platform === 'mac' ? resolve(base, '../..') : base
  const marker = load(join(base, 'installation.json'))
  const supported =
    !!platform &&
    marker?.version === version &&
    marker?.platform === platform &&
    basename(target) === folderName(platform)
  const cache = join(home, 'updates')
  const settings = join(cache, 'settings.json')
  const metadata = join(cache, 'pending.json')
  const report = join(cache, 'result.json')
  const local = join(dirname(target), 'CollabCode-Beta')
  const prefs = load(settings)
  const state = {
    supported,
    version,
    channel: prefs?.channel === 'beta' ? 'beta' : 'stable',
    auto: prefs?.auto !== false,
    checked: prefs?.checked || 0,
    phase: 'idle',
    error: '',
    received: 0,
  }
  let pending = null,
    asset = null
  function config() {
    save(settings, { channel: state.channel, auto: state.auto, checked: state.checked })
  }
  function status() {
    return { ...state, result: supported ? load(report) : null }
  }
  function offer(entry) {
    if (!eligible(entry.version, version, state.channel))
      throw Error('This release is not eligible for your channel.')
    const data = readManifest(entry.envelope, entry.version)
    asset = data.assets[platform]
    pending = entry
    state.latest = data.version
    state.notes = data.notes
    state.size = asset.size
    state.source = entry.preview ? 'Local beta' : 'GitHub Releases'
  }
  function reset() {
    pending = asset = null
    Object.assign(state, {
      phase: 'idle',
      latest: null,
      notes: '',
      size: 0,
      received: 0,
      error: '',
      source: '',
    })
  }
  function handleFailure(e) {
    state.phase = pending ? 'available' : 'idle'
    state.error = message(e)
  }
  async function fetchPackage() {
    state.phase = 'downloading'
    state.received = 0
    state.error = ''
    const file = join(cache, asset.name)
    try {
      if (
        !existsSync(file) ||
        statSync(file).size !== asset.size ||
        (await digest(file)) !== asset.sha256
      )
        await transfer(
          state.latest,
          asset,
          file,
          (n) => (state.received = n),
          pending.preview ? join(local, asset.name) : null,
        )
      save(metadata, pending)
      state.received = asset.size
      state.phase = 'ready'
    } catch (e) {
      handleFailure(e)
    }
  }
  async function check() {
    const wasReady = state.phase === 'ready'
    const previous = state.latest
    state.phase = 'checking'
    state.error = ''
    try {
      let found
      if (state.channel === 'beta' && existsSync(join(local, manifestName))) {
        const envelope = load(join(local, manifestName))
        if (!envelope) throw Error('Check your local beta package.')
        const v = JSON.parse(envelope.payload).version
        readManifest(envelope, v)
        if (eligible(v, version, 'beta')) found = { version: v, envelope, preview: true }
      }
      found ||= await lookup(version, state.channel)
      state.checked = Date.now()
      config()
      if (!found) {
        reset()
        return
      }
      offer(found)
      state.phase = 'available'
      if (state.auto || (wasReady && found.version === previous)) await fetchPackage()
    } catch (err) {
      handleFailure(err)
      if (wasReady && pending) state.phase = 'ready'
    }
  }
  async function install() {
    canRestart()
    const job = {
      version: pending.version,
      envelope: pending.envelope,
      current: version,
      channel: state.channel,
      platform,
      target,
      archive: join(cache, asset.name),
      report,
      pids:
        platform === 'mac' || process.argv.includes('--desktop')
          ? [process.pid, process.ppid]
          : [process.pid],
    }
    state.phase = 'installing'
    state.error = ''
    try {
      await validateInstall(target, platform, version)
      await apply(job, base, canRestart)
      restart()
    } catch (e) {
      state.phase = 'ready'
      state.error = message(e)
      if (state.error.includes('verification failed')) state.phase = 'available'
    }
  }
  const busy = () => ['checking', 'downloading', 'installing'].includes(state.phase)
  if (supported) {
    try {
      mkdirSync(cache, { recursive: true, mode: 0o700 })
    } catch {
      state.supported = false
      state.error = 'Cannot create the updates folder. Check permissions and available disk space.'
      return async () => status()
    }
    const saved = load(metadata)
    if (saved) {
      try {
        offer(saved)
        if (statSync(join(cache, asset.name)).size !== asset.size) throw Error()
        state.phase = 'ready'
        state.received = asset.size
      } catch {
        reset()
      }
    }
    if (automatic) {
      const tick = () => {
        if (!busy()) void check()
      }
      setTimeout(tick, 3500).unref()
      setInterval(tick, 4 * 60 * 60 * 1000).unref()
    }
  }
  return async (req) => {
    if (req.command === 'status') return status()
    if (!supported) throw Error('Install the packaged version to receive automatic updates.')
    if (busy()) throw Error('An update operation is already running.')
    switch (req.command) {
      case 'check':
        void check()
        break
      case 'preferences': {
        if (!['beta', 'stable'].includes(req.channel) || typeof req.auto !== 'boolean')
          throw Error('Invalid update preferences.')
        const changed = state.channel !== req.channel
        if (changed) {
          reset()
          state.checked = 0
        }
        state.channel = req.channel
        state.auto = req.auto
        config()
        if (changed) void check()
        else if (state.auto && state.phase === 'available') void fetchPackage()
        break
      }
      case 'download':
        if (!pending || state.phase !== 'available') throw Error('Check for updates first.')
        void fetchPackage()
        break
      case 'install':
        if (state.phase !== 'ready' || req.version !== state.latest)
          throw Error('Check for a verified update first.')
        await install()
        break
      default:
        throw Error('Unknown update command.')
    }
    return status()
  }
}
