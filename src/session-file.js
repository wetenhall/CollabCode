// Only the local service touches this file. Do not include it in project
// snapshots, IPC responses, command arguments or browser storage.
import { randomBytes } from 'node:crypto'
import {
  closeSync,
  constants,
  fstatSync,
  fsyncSync,
  lstatSync,
  openSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { execFileSync } from 'node:child_process'
import { join } from 'node:path'

const win = process.platform === 'win32'
const valid = (token) => typeof token === 'string' && /^[\w-]{43}$/.test(token)

function restrictWindows(path) {
  // Node's mode bits don't create a private Windows ACL. Limit the still
  // empty file to the current Windows security identifier before writing.
  const run = (name, args) =>
    execFileSync(join(process.env.SystemRoot, 'System32', name), args, {
      windowsHide: true,
      encoding: 'utf8',
      timeout: 5000,
    })
  const sid = run('whoami.exe', ['/user', '/fo', 'csv', '/nh']).match(/S-1-[0-9-]+/i)?.[0]
  if (!sid) throw Error('Missing Windows user ID.')
  run('icacls.exe', [path, '/inheritance:r', '/grant:r', '*' + sid + ':F'])
}

export function sessionFile(home, origin) {
  const path = join(home, 'auth.json')
  const check = () => {
    const dir = lstatSync(home)
    if (!dir.isDirectory() || (!win && (dir.uid !== process.getuid() || dir.mode & 0o022)))
      throw Error('Unsafe session directory.')
    const stat = lstatSync(path, { throwIfNoEntry: false })
    if (
      stat &&
      (!stat.isFile() ||
        stat.nlink !== 1 ||
        (!win && (stat.uid !== process.getuid() || stat.mode & 0o077)))
    )
      throw Error('Unsafe session file.')
    return stat
  }
  function load() {
    try {
      if (!origin || !check()) return
      const fd = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW || 0))
      try {
        const info = fstatSync(fd)
        if (!info.isFile() || info.size > 2048) return
        const data = JSON.parse(readFileSync(fd, 'utf8'))
        if (
          data.version === 1 &&
          data.origin === origin &&
          valid(data.token) &&
          (data.next === undefined || valid(data.next))
        )
          return data
      } finally {
        closeSync(fd)
      }
    } catch {
      // Missing, malformed or unsafe credentials must never block local work.
    }
  }
  function save(token, next) {
    const tmp = path + '.' + randomBytes(12).toString('hex') + '.tmp'
    let created = false
    try {
      check()
      if (!valid(token) || (next !== undefined && !valid(next))) throw Error()
      const fd = openSync(tmp, 'wx', 0o600)
      created = true
      try {
        if (win) restrictWindows(tmp)
        writeFileSync(fd, JSON.stringify({ version: 1, origin, token, next }))
        fsyncSync(fd)
      } finally {
        closeSync(fd)
      }
      renameSync(tmp, path)
    } catch {
      if (created) {
        try {
          unlinkSync(tmp)
        } catch {}
      }
      throw Error(
        'Cannot save a private session. Check your .collabcode folder or turn off Remember me.',
      )
    }
  }
  function clear() {
    try {
      if (check()) unlinkSync(path)
    } catch {
      throw Error('Could not remove the saved sign-in. Check permissions on .collabcode/auth.json.')
    }
  }
  return { load, save, clear }
}
