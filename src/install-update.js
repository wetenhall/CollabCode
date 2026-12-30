import { execFile, spawn } from 'node:child_process'
import { promisify } from 'node:util'
import { once } from 'node:events'
import { setTimeout as delay } from 'node:timers/promises'
import { join, basename, dirname } from 'node:path'
import { mkdir, readFile, rename, lstat, mkdtemp, stat, rm, copyFile } from 'node:fs/promises'
import { readManifest, digest, eligible } from './update-feed.js'
const run = promisify(execFile)
export const folderName = (platform) =>
  platform === 'mac' ? 'CollabCode.app' : 'CollabCode-Windows'
export const resources = (dir, platform) =>
  platform === 'mac' ? join(dir, 'Contents', 'Resources') : dir
export async function validateInstall(dir, platform, version) {
  if (basename(dir) !== folderName(platform) || (await lstat(dir)).isSymbolicLink() || !version)
    throw Error('Put the app in its own writable folder and keep the original name.')
  const base = resources(dir, platform)
  const installed = JSON.parse(await readFile(join(base, 'installation.json'), 'utf8'))
  if (installed.version !== version || installed.platform !== platform)
    throw Error('Installation does not match the expected version.')
  const files = [
    'app.js',
    'server.cjs',
    'index.html',
    'updater.cjs',
    'style.css',
    ...(platform === 'mac'
      ? ['../MacOS/node', '../MacOS/CollabCode']
      : ['node.exe', 'Start CollabCode.cmd']),
  ]
  for (const f of files)
    if (!(await lstat(join(base, f))).isFile()) throw Error('Incomplete application package.')
}
export async function prepare(job) {
  const { platform, current, version, channel, envelope, target, archive } = job
  if (!eligible(version, current, channel)) throw Error('This update is no longer eligible.')
  const asset = readManifest(envelope, version).assets[platform]
  if (
    !asset ||
    (await stat(archive)).size !== asset.size ||
    (await digest(archive)) !== asset.sha256
  )
    throw Error('Update verification failed. Download again.')
  if (target.includes('/AppTranslocation/'))
    throw Error('Move CollabCode to a writable Applications folder before updating.')
  await validateInstall(target, platform, current)
  const parent = dirname(target)
  const stage = await mkdtemp(join(parent, '.collabcode-install-'))
  try {
    if (platform === 'mac')
      await run('/usr/bin/ditto', ['-x', '-k', archive, stage], { timeout: 120000 })
    else
      await run(
        join(process.env.SystemRoot, 'System32', 'tar.exe'),
        ['-xf', archive, '-C', stage],
        { windowsHide: true, timeout: 120000 },
      )
    const incoming = join(stage, folderName(platform))
    await validateInstall(incoming, platform, version)
    if (platform === 'mac')
      await run('/usr/bin/codesign', ['--verify', '--strict', '--deep', incoming], {
        timeout: 60000,
      })
    return stage
  } catch (err) {
    await rm(stage, { recursive: true, force: true })
    throw Error(
      'Could not validate the extracted app. Check available space and folder permissions.',
      { cause: err },
    )
  }
}
async function move(from, to) {
  for (let i = 0; ; i++) {
    try {
      return await rename(from, to)
    } catch (e) {
      if (i >= 24 || !['EPERM', 'EBUSY', 'EACCES'].includes(e.code)) throw e
      await delay(250)
    }
  }
}
export async function launch(target, platform) {
  if (platform === 'mac') await run('/usr/bin/open', ['-n', target], { timeout: 15000 })
  else {
    // Restore the visible Windows console. The existing browser tab reloads
    // itself, so do not start another tab or put a private URL on the command line.
    const child = spawn(
      join(process.env.SystemRoot, 'System32', 'cmd.exe'),
      [
        '/d',
        '/c',
        'title CollabCode & echo Keep this window open while using CollabCode. & .\\node.exe server.cjs --updated',
      ],
      { cwd: target, stdio: 'ignore', detached: true, windowsVerbatimArguments: true },
    )
    await once(child, 'spawn')
    child.unref()
  }
}
async function healthy(version) {
  for (let i = 0; i < 90; i++) {
    try {
      const res = await fetch('http://127.0.0.1:47831/version.json', {
        signal: AbortSignal.timeout(1000),
        redirect: 'error',
      })
      const data = await res.json()
      if (data.version === version) return true
    } catch {}
    await delay(500)
  }
  return false
}
// Both renames stay on one volume. No project directory or database is copied
// or removed. Preserve the previous app even after successful startup.
export async function replace(job, stage, start = launch, check = healthy) {
  const { target, version, platform, current } = job
  const next = join(stage, folderName(platform))
  const backup = join(stage, 'previous', basename(target))
  await mkdir(dirname(backup))
  await validateInstall(target, platform, current)
  await move(target, backup)
  let installed = false
  try {
    await move(next, target)
    installed = true
    if (platform === 'Windows-x64') {
      const shortcut = 'CollabCode.lnk'
      await copyFile(join(backup, shortcut), join(target, shortcut)).catch(() => {})
    }
    await start(target, platform)
    if (!(await check(version))) throw Error('The new app did not start.')
    return backup
  } catch (error) {
    if (installed) await move(target, next)
    await move(backup, target)
    await start(target, platform)
    throw Error('Update failed. The previous version was restored.', { cause: error })
  }
}
function alive(pid) {
  try {
    process.kill(pid, 0)
    return true
  } catch (err) {
    return err.code !== 'ESRCH'
  }
}
export async function waitForExit(pids) {
  for (let i = 0; i < 180; i++) {
    if (!pids.some(alive)) return
    await delay(250)
  }
  throw Error('CollabCode did not quit. The current installation was left in place.')
}
