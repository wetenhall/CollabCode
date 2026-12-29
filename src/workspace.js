import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { createHash, randomBytes } from 'node:crypto'
import {
  existsSync,
  statSync,
  realpathSync,
  mkdirSync,
  writeFileSync,
  renameSync,
  lstatSync,
} from 'node:fs'
import { open, readdir, realpath, lstat } from 'node:fs/promises'
import { join, relative, isAbsolute, delimiter, sep } from 'node:path'
import { homedir, userInfo } from 'node:os'
import * as Y from 'yjs'

const run = promisify(execFile)
const win = process.platform === 'win32'
const mac = process.platform === 'darwin'
const hash = (bytes) => createHash('sha256').update(bytes).digest('hex')
const ignored = new Set([
  '.git',
  '.collabcode',
  'node_modules',
  '.DS_Store',
  '.venv',
  '__pycache__',
])
const localBin = join(homedir(), '.local', 'bin')
const paths = [
  ...(process.env.PATH || '').split(delimiter),
  localBin,
  join(homedir(), '.npm-global', 'bin'),
  ...(win
    ? [
        join(process.env.APPDATA || homedir(), 'npm'),
        join(process.env.LOCALAPPDATA || homedir(), 'Programs', 'Ollama'),
      ]
    : ['/usr/local/bin', '/opt/homebrew/bin', '/usr/bin', '/bin']),
].filter(isAbsolute)
if (mac)
  paths.push('/Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS')
const commandEnv = { ...process.env, PATH: [...new Set(paths)].join(delimiter) }
if (win) delete commandEnv.Path
function find(name) {
  for (const dir of paths) {
    const path = join(dir, name + (win ? '.exe' : ''))
    if (existsSync(path) && statSync(path).isFile()) return { path, args: [] }
    if (win && ['codex', 'claude'].includes(name)) {
      const main = join(
        dir,
        'node_modules',
        name === 'codex' ? '@openai/codex/bin/codex.js' : '@anthropic-ai/claude-code/cli.js',
      )
      if (existsSync(main)) return { path: process.execPath, args: [main] }
    }
  }
}
function agents() {
  const tools = {}
  for (const key of ['codex', 'claude', 'ollama']) tools[key] = find(key)?.path || null
  return tools
}
async function pick() {
  let out
  if (mac)
    out = await run('/usr/bin/osascript', [
      '-e',
      'POSIX path of (choose folder with prompt "Choose a local project root")',
    ])
  else if (win)
    out = await run(
      join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe'),
      [
        '-NoProfile',
        '-STA',
        '-Command',
        `[Console]::OutputEncoding = [System.Text.Encoding]::UTF8; Add-Type -AssemblyName System.Windows.Forms; $d = New-Object System.Windows.Forms.FolderBrowserDialog; $d.Description = "Choose a local project root"; if ($d.ShowDialog() -eq "OK") { $d.SelectedPath }`,
      ],
      { windowsHide: true },
    )
  else out = await run('zenity', ['--file-selection', '--directory'])
  return out.stdout.trim()
}
export function repoId(value) {
  const m =
    /^(?:https:\/\/(?:[^/\s@]+@)?|git@|ssh:\/\/git@)(github\.com|bitbucket\.org)[:/]([\w.-]+)\/([\w.-]+)\/?$/i.exec(
      String(value).trim(),
    )
  if (!m) return null
  const repo = m[3].replace(/\.git$/i, '')
  if (!repo || /^\.+$/.test(m[2]) || /^\.+$/.test(repo)) return null
  return {
    provider: m[1].toLowerCase() === 'github.com' ? 'GitHub' : 'Bitbucket',
    slug: m[2] + '/' + repo,
    url: 'https://' + m[1].toLowerCase() + '/' + m[2] + '/' + repo,
  }
}
async function gitInfo(root) {
  const git = find('git')
  if (!git || !existsSync(join(root, '.git'))) return {}
  const call = async (args) => {
    try {
      return (
        await run(git.path, ['-C', root, ...args], { timeout: 3000, windowsHide: true })
      ).stdout.trim()
    } catch {
      return ''
    }
  }
  const [url, ref] = await Promise.all([
    call(['config', '--local', '--get', 'remote.origin.url']),
    call(['symbolic-ref', '--short', 'HEAD']),
  ])
  return { repo: repoId(url), branch: ref || (await call(['rev-parse', '--short', 'HEAD'])) }
}
function cleanRoot(value) {
  if (typeof value !== 'string' || !isAbsolute(value) || value.includes('\0'))
    throw Error('Enter an absolute path to an existing folder.')
  const root = realpathSync(value)
  if (!statSync(root).isDirectory()) throw Error('Choose a directory.')
  return root
}
function privateDir(root) {
  const dir = join(root, '.collabcode')
  if (!existsSync(dir)) mkdirSync(dir)
  if (lstatSync(dir).isSymbolicLink() || !lstatSync(dir).isDirectory())
    throw Error('Invalid .collabcode directory.')
  const ignore = join(dir, '.gitignore')
  if (!existsSync(ignore)) writeFileSync(ignore, '*\n', { flag: 'wx' })
  return dir
}
function writeSnapshot(p, root) {
  const dir = privateDir(root)
  const dest = join(dir, p.id + '.yjs')
  const tmp = dest + '.' + randomBytes(6).toString('hex') + '.tmp'
  writeFileSync(tmp, Y.encodeStateAsUpdate(p.doc), { flag: 'wx' })
  renameSync(tmp, dest)
}
export function initFolder(p, home, db) {
  const custom = db.prepare('SELECT path FROM folders WHERE id=?').get(p.id)
  p.root = custom?.path || join(home, 'projects', p.id)
  p.custom = !!custom
  if (!custom) {
    mkdirSync(p.root, { recursive: true })
    p.root = realpathSync(p.root)
  }
  p.flush = () => {
    clearTimeout(p.debounce)
    try {
      writeSnapshot(p, p.root)
      p.saveError = null
    } catch {
      p.saveError = 'Folder unavailable. Changes are still saved in your local database.'
    }
  }
  p.doc.on('update', () => {
    clearTimeout(p.debounce)
    p.debounce = setTimeout(p.flush, 350)
  })
  p.flush()
}
export function setFolder(p, path, db) {
  const root = cleanRoot(path)
  writeSnapshot(p, root)
  db.prepare('INSERT OR REPLACE INTO folders VALUES(?,?)').run(p.id, root)
  p.root = root
  p.custom = true
  p.saveError = null
}
async function safePath(root, name) {
  if (
    typeof name !== 'string' ||
    isAbsolute(name) ||
    name.includes('\0') ||
    name.includes(':') ||
    name.includes('\\')
  )
    throw Error('Invalid project path.')
  let dest = root
  for (const part of name ? name.split('/') : []) {
    if (
      !part ||
      part === '..' ||
      part === '.' ||
      ignored.has(part) ||
      ['.git', '.collabcode'].includes(part.toLowerCase())
    )
      throw Error('Restricted path.')
    dest = join(dest, part)
    if ((await lstat(dest)).isSymbolicLink())
      throw Error('Links outside the checkout are not supported.')
  }
  const path = await realpath(dest),
    rel = relative(root, path)
  if (rel === '..' || rel.startsWith('..' + sep) || isAbsolute(rel))
    throw Error('Outside project root.')
  return path
}
export async function workspaceAction(p, req, db) {
  if (req.action === 'pick') return { path: await pick().catch(() => '') }
  if (req.action === 'folder') setFolder(p, req.path, db)
  if (['workspace', 'folder'].includes(req.action))
    return {
      root: p.root,
      custom: p.custom,
      agents: agents(),
      error: p.saveError,
      ...(await gitInfo(p.root)),
    }
  const path = await safePath(p.root, req.path)
  if (req.action === 'tree') {
    const entries = await readdir(path, { withFileTypes: true })
    return {
      entries: entries
        .filter((e) => !ignored.has(e.name) && (e.isFile() || e.isDirectory()))
        .map((e) => ({ name: e.name, dir: e.isDirectory() }))
        .sort((a, b) => Number(b.dir) - Number(a.dir) || a.name.localeCompare(b.name)),
    }
  }
  const writing = req.action === 'write'
  const file = await open(path, writing ? 'r+' : 'r')
  try {
    const info = await file.stat()
    if (!info.isFile() || info.size > 1024 * 1024)
      throw Error('Only text files up to 1 MB can be edited.')
    const raw = await file.readFile()
    if (raw.includes(0)) throw Error('This appears to be a binary file.')
    const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(raw)
    if (!writing) return { text, rev: hash(raw) }
    if (req.rev !== hash(raw))
      throw Error('The file changed on disk. Copy your edits before reloading.')
    if (typeof req.text !== 'string' || info.nlink !== 1) throw Error('Cannot edit this file.')
    const next = Buffer.from(req.text.replace(/\r?\n/g, text.includes('\r\n') ? '\r\n' : '\n'))
    if (next.length > 1024 * 1024) throw Error('File exceeds 1 MB.')
    let offset = 0
    while (offset < next.length)
      offset += (await file.write(next, offset, next.length - offset, offset)).bytesWritten
    await file.truncate(next.length)
    await file.sync()
    return { rev: hash(next) }
  } finally {
    await file.close()
  }
}

// Only authenticated loopback connections reach here. Project peers exchange Yjs updates only.
export function consoleSession(ws, p) {
  let child
  const send = (data) => {
    if (ws.readyState === 1) ws.send(JSON.stringify(data))
  }
  const size = (n, fallback) => (Number.isInteger(n) ? Math.min(500, Math.max(2, n)) : fallback)
  ws.on('error', () => {})
  ws.once('close', () => {
    try {
      child?.kill()
    } catch {}
  })
  ws.on('message', (raw) => {
    try {
      const m = JSON.parse(raw.toString())
      if (m.type === 'start' && !child) {
        if (m.root !== p.root) throw Error('Project folder changed. Refresh before launching.')
        if (!['shell', 'codex', 'claude', 'ollama'].includes(m.kind))
          throw Error('Choose a supported agent.')
        let command
        if (m.kind === 'shell')
          command = {
            path: win
              ? join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe')
              : userInfo().shell || '/bin/sh',
            args: win ? ['-NoLogo'] : ['-l'],
          }
        else {
          command = find(m.kind)
          if (!command) throw Error('Agent unavailable. Install it locally and refresh.')
          if (m.kind === 'ollama') {
            if (!/^[a-zA-Z0-9][a-zA-Z0-9._:/-]*$/.test(m.model || ''))
              throw Error('Choose an installed Ollama model.')
            command.args.push('run', m.model)
          }
          if (m.prompt) {
            if (typeof m.prompt !== 'string' || m.prompt.length > 16000)
              throw Error('Keep your first prompt under 16,000 characters.')
            if (m.kind !== 'ollama') command.args.push('--')
            command.args.push(m.kind === 'ollama' ? 'Question: ' + m.prompt : m.prompt)
          }
        }
        const pty = require('node-pty')
        child = pty.spawn(command.path, command.args, {
          name: 'xterm-256color',
          cwd: p.root,
          env: { ...commandEnv, TERM: 'xterm-256color', COLORTERM: 'truecolor' },
          cols: size(m.cols, 80),
          rows: size(m.rows, 24),
        })
        child.onData((data) => send({ data }))
        child.onExit(({ exitCode }) => {
          send({ exitCode })
          ws.close()
        })
      } else if (m.type === 'input' && typeof m.data === 'string') child?.write(m.data)
      else if (m.type === 'resize') child?.resize(size(m.cols, 80), size(m.rows, 24))
    } catch (err) {
      send({ error: err.message })
      ws.close()
    }
  })
}
