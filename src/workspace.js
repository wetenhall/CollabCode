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
import { agentModels, validModel } from './agent-models.js'
import { isMarkdown } from './model.js'
import { codexSession } from './codex-session.js'
import { registerPlanTools } from './plan-tools.js'
import { chatHistory, savedChats } from './saved-chats.js'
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
  if (!existsSync(join(root, '.git'))) return { noCheckout: true }
  if (!git) return {}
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
  if (isSettingsFolder(root))
    throw Error('Choose a project outside the CollabCode settings folder.')
  if (!statSync(root).isDirectory()) throw Error('Choose a directory.')
  return root
}
function isSettingsFolder(root) {
  const settings = process.env.CC_HOME || join(homedir(), '.collabcode')
  return existsSync(settings) && relative(realpathSync(settings), root) === ''
}
export async function cloneGithub(repo, parent) {
  const match = /^https:\/\/github\.com\/[a-z0-9][a-z0-9-]{0,38}\/([a-z0-9_.-]{1,100})$/i.exec(repo)
  if (!match || /^\.+$/.test(match[1]) || /^(?:\.git|\.collabcode)$/i.test(match[1]))
    throw Error('Invalid GitHub repository.')
  const git = find('git')
  if (!git) throw Error('Install Git before cloning.')
  const base = cleanRoot(parent)
  const dest = join(base, match[1])
  if (existsSync(dest))
    throw Error('That folder already exists. Choose another location or open the existing folder.')
  // Use the device’s Git credentials. Never put a provider token in a URL or process argument.
  try {
    await run(
      git.path,
      [
        '-c',
        'protocol.allow=never',
        '-c',
        'protocol.https.allow=always',
        'clone',
        '--',
        repo,
        dest,
      ],
      {
        cwd: base,
        timeout: 300000,
        windowsHide: true,
        env: { ...commandEnv, GIT_TERMINAL_PROMPT: '0' },
      },
    )
  } catch {
    throw Error('Clone failed. Check your GitHub access, Git credentials and destination folder.')
  }
  return cleanRoot(dest)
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
  p.custom = !!custom && !isSettingsFolder(custom.path)
  p.root = p.custom ? custom.path : join(home, 'projects', p.id)
  if (!p.custom) {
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
// Return only local names. Apply the same exclusions and link checks as the explorer.
async function findFiles(root, query) {
  const term = String(query || '')
    .trim()
    .toLowerCase()
    .slice(0, 160)
  const matches = []
  if (!term) return { matches }
  const dirs = ['']
  for (let i = 0; i < dirs.length; i++) {
    if (i >= 3000) return { matches, truncated: true }
    const dir = dirs[i]
    let entries
    try {
      entries = await readdir(await safePath(root, dir), { withFileTypes: true })
    } catch {
      continue
    }
    for (const entry of entries) {
      if (ignored.has(entry.name) || entry.isSymbolicLink()) continue
      const name = dir ? dir + '/' + entry.name : entry.name
      if (entry.isDirectory()) dirs.push(name)
      else if (entry.isFile() && name.toLowerCase().includes(term)) {
        matches.push(name)
        if (matches.length === 100) return { matches, truncated: true }
      }
    }
  }
  return { matches }
}
// Creation is a local user action. Never use a remote document name as a
// write instruction, follow a link or replace a file already on disk.
async function createMarkdown(p, { root, path, text }) {
  if (typeof path !== 'string' || !isMarkdown(path) || path.length > 240)
    throw Error('Enter a Markdown filename ending in .md or .markdown.')
  const parts = path.split('/')
  if (
    parts.some(
      (part) =>
        !part ||
        /[<>:"\\|?*\x00-\x1f]|[. ]$/.test(part) ||
        /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i.test(part),
    )
  )
    throw Error('Enter a valid path inside your project folder.')
  const name = parts.pop()
  if (!name.replace(/\.(md|markdown)$/i, '').trim())
    throw Error('Enter a filename before the extension.')
  if (typeof text !== 'string' || text.includes('\0') || Buffer.byteLength(text) > 1024 * 1024)
    throw Error('Choose a text file up to 1 MB.')
  try {
    const parent = await safePath(root, parts.join('/'))
    if (root !== p.root) throw Error('Project folder changed. Try again.')
    writeFileSync(join(parent, name), text, { flag: 'wx' })
    return { text, rev: hash(text) }
  } catch (err) {
    if (err.code === 'EEXIST') throw Error('This file already exists. Choose another name.')
    if (err.code === 'ENOENT' || err.code === 'ENOTDIR')
      throw Error('Choose an existing folder in this project.')
    throw err
  }
}
export async function workspaceAction(p, req, db) {
  if (req.action === 'pick') return { path: await pick().catch(() => '') }
  if (req.action === 'folder') setFolder(p, req.path, db)
  if (req.action === 'archiveChat') return { savedChats: chatHistory(p, db, req) }
  if (req.action === 'findFiles') return findFiles(p.root, req.query)
  if (['workspace', 'folder'].includes(req.action))
    return {
      root: p.root,
      custom: p.custom,
      agents: agents(),
      savedChats: chatHistory(p, db),
      models: agentModels(),
      error: p.saveError,
      ...(await gitInfo(p.root)),
    }
  if (['write', 'createMarkdown'].includes(req.action) && req.root !== p.root)
    throw Error('Project folder changed. Reopen the file before saving.')
  if (req.action === 'createMarkdown') return createMarkdown(p, req)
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

// macOS can attribute a long-lived Codex daemon's folder access to the
// CollabCode build which launched it, even after that build has quit.
// Probe only on explicit launch. Older CLIs may not support --no-daemon.
async function codexSupportsStandalone(path) {
  try {
    const { stdout } = await run(path, ['--help'], {
      env: commandEnv,
      cwd: homedir(),
      timeout: 2000,
    })
    return /^\s*--no-daemon(?:\s|$)/m.test(stdout)
  } catch {
    return false
  }
}

// Only authenticated loopback connections reach here. Project peers exchange Yjs updates only.
export function consoleSession(ws, p, origin) {
  let child,
    starting = false
  const send = (data) => {
    if (data.ready || data.finished) ws.updateBusy = false
    if (data.started || data.questions || data.approval != null) ws.updateBusy = true
    if (ws.readyState === 1) ws.send(JSON.stringify(data))
  }
  const size = (n, fallback) => (Number.isInteger(n) ? Math.min(500, Math.max(2, n)) : fallback)
  ws.on('error', () => {})
  ws.once('close', () => {
    try {
      child?.kill()
    } catch {}
  })
  ws.on('message', async (raw) => {
    try {
      const m = JSON.parse(raw.toString())
      if (m.type === 'start' && !child && !starting) {
        starting = true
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
          if (m.kind === 'codex' && m.chat === true) {
            if (
              m.planning === true &&
              (p.remote?.role === 'viewer' ||
                m.sessionId !== undefined ||
                m.forkTurnId !== undefined)
            )
              throw Error('Planning requires editor access and a new session.')
            if (m.model && !validModel(m.model)) throw Error('Choose a valid model ID.')
            if (
              m.forkTurnId !== undefined &&
              (!m.sessionId ||
                typeof m.forkTurnId !== 'string' ||
                !/^[\w-]{1,128}$/.test(m.forkTurnId))
            )
              throw Error('Choose a completed reply to branch from.')
            if (m.sessionId !== undefined && !savedChats(p.root).some((c) => c.id === m.sessionId))
              throw Error('This conversation is no longer available in this folder.')
            const tools =
              m.planning === true || p.remote?.role === 'viewer'
                ? null
                : registerPlanTools(origin, p, send)
            if (tools) ws.once('close', tools.dispose)
            child = codexSession(command, commandEnv, m, send, () => ws.close(), tools)
            return
          }
          if (mac && m.kind === 'codex') {
            ws.pause()
            const standalone = await codexSupportsStandalone(command.path)
            ws.resume()
            if (ws.readyState !== 1) return
            if (m.root !== p.root) throw Error('Project folder changed. Refresh before launching.')
            if (standalone) command.args.push('--no-daemon')
          }
          if (m.kind === 'codex' && m.resume === true) {
            command.args.push('resume')
            if (m.sessionId !== undefined) {
              if (!savedChats(p.root).some((chat) => chat.id === m.sessionId))
                throw Error('This conversation is no longer available in this folder.')
              command.args.push(m.sessionId)
            }
          }
          if (m.kind === 'ollama' || m.model) {
            if (!validModel(m.model)) throw Error('Choose a valid model ID.')
            command.args.push(m.kind === 'ollama' ? 'run' : '--model', m.model)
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
        if (m.prompt) send({ started: true })
        child.onData((data) => send({ data }))
        child.onExit(({ exitCode }) => {
          send({ exitCode })
          ws.close()
        })
      } else if (child?.receive) {
        if (p.root !== m.root) throw Error('Project folder changed. Reopen the chat.')
        if (m.type === 'prompt') ws.updateBusy = true
        child.receive(m)
      } else if (m.type === 'input' && typeof m.data === 'string') child?.write(m.data)
      else if (m.type === 'resize') child?.resize(size(m.cols, 80), size(m.rows, 24))
    } catch (err) {
      send({ error: err.message })
      ws.close()
    }
  })
}
