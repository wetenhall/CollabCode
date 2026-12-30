import { updateService } from './update-service.js'
import { planToolRequest } from './plan-tools.js'
import { chatRouter } from './chat-router.js'
import { guestStream, relayConfig, serveLink, validRelay } from './relay.js'
import http from 'node:http'
import https from 'node:https'
import { randomBytes, X509Certificate, createHmac } from 'node:crypto'
import { networkInterfaces, homedir, userInfo } from 'node:os'
import { mkdirSync, readFileSync, writeFileSync, existsSync, unlinkSync, statSync } from 'node:fs'
import { join, sep, relative, resolve, isAbsolute } from 'node:path'
import { isIPv4 } from 'node:net'
import { DatabaseSync } from 'node:sqlite'
import { WebSocketServer, WebSocket } from 'ws'
import { generate } from 'selfsigned'
import * as Y from 'yjs'
import { Awareness } from 'y-protocols/awareness'
import { attach, frame, STATUS } from './sync.js'
import { seed, sampleFiles } from './model.js'
import { consoleSession, initFolder, workspaceAction, setFolder, cloneGithub } from './workspace.js'
import { accounts } from './accounts.js'
import { execFile, spawn } from 'node:child_process'

process.umask(0o077)
const port = Number(process.env.CC_PORT || 47831),
  peerPort = Number(process.env.CC_PEER_PORT || 47832)
const origin = 'http://127.0.0.1:' + port
const home = process.env.CC_HOME || join(homedir(), '.collabcode')
const token = (len = 32) => randomBytes(len).toString('base64url')
const maxPayload = 64 * 1024 * 1024
const projects = new Map()
mkdirSync(home, { recursive: true })
const keyFile = join(home, 'local.key')
if (!existsSync(keyFile)) writeFileSync(keyFile, token(), { flag: 'wx', mode: 0o600 })
const key = readFileSync(keyFile, 'utf8').trim()
const relay = relayConfig(home)
const directory = accounts(home, port)
const desktop = process.argv.includes('--desktop')
const windowsDesktop = process.platform === 'win32' && desktop
const localUrl = origin + (windowsDesktop ? '/desktop#' : '/#') + key
let db, peerServer, starting, cert
const wss = new WebSocketServer({ noServer: true, maxPayload })
wss.on('error', console.warn)
const validIP = (ip) =>
  isIPv4(ip) &&
  /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|127\.0\.0\.1$|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.)/.test(
    ip,
  )
function addresses() {
  return [
    ...new Set(
      Object.values(networkInterfaces())
        .flat()
        .map((i) => i.address)
        .filter((ip) => validIP(ip) && ip !== '127.0.0.1'),
    ),
    '127.0.0.1',
  ]
}
function save(p) {
  db.prepare('INSERT OR REPLACE INTO projects VALUES(?,?)').run(
    p.id,
    JSON.stringify({ secret: p.secret, remote: p.remote, room: p.room, members: p.members }),
  )
}
function status(p) {
  return p.remote
    ? p.up
      ? 'Connected'
      : 'Reconnecting'
    : p.peers.size
      ? 'Connected'
      : p.members.some((m) => m.internet && !p.links.get(m.channel)?.online)
        ? 'Reconnecting'
        : p.secret || p.members.length
          ? 'Sharing'
          : 'Local only'
}
function notify(p) {
  const packet = frame(
    STATUS,
    Buffer.from(
      JSON.stringify({
        state: status(p),
        guest: !!p.remote,
        role: p.remote?.role || (p.remote ? 'editor' : 'owner'),
        color: p.remote?.color || (p.remote ? 1 : 0),
        relay: !!relay,
      }),
    ),
  )
  for (const ws of p.browsers) if (ws.readyState === 1) ws.send(packet)
}
function load(id, config) {
  const doc = new Y.Doc(),
    awareness = new Awareness(doc)
  awareness.setLocalState(null)
  const p = {
    id,
    doc,
    awareness,
    members: [],
    links: new Map(),
    peers: new Set(),
    browsers: new Set(),
    ...config,
  }
  p.chatRouter = chatRouter(p)
  const rows = db.prepare('SELECT data FROM edits WHERE project=? ORDER BY rowid').all(id)
  for (const row of rows) Y.applyUpdate(doc, row.data)
  const insert = db.prepare('INSERT INTO edits (project,data) VALUES(?,?)')
  // Compact in one transaction. A crash must leave either the old log or the full snapshot.
  function compact() {
    const data = Y.encodeStateAsUpdate(doc)
    db.exec('BEGIN IMMEDIATE')
    try {
      db.prepare('DELETE FROM edits WHERE project=?').run(id)
      insert.run(id, data)
      db.exec('COMMIT')
    } catch (e) {
      db.exec('ROLLBACK')
      throw e
    }
  }
  if (rows.length > 1) compact()
  let count = 0
  doc.on('update', (bytes) => {
    insert.run(id, bytes)
    if (++count === 500) {
      compact()
      count = 0
    }
  })
  // Refresh inactive project icons on any local project rail.
  doc.getMap('meta').observe((event) => {
    if (!event.keysChanged.has('name') && !event.keysChanged.has('image')) return
    for (const other of projects.values()) {
      if (other === p) continue
      for (const browser of other.browsers)
        if (browser.readyState === 1)
          browser.send(frame(STATUS, Buffer.from('{"refreshProjects":true}')))
    }
  })
  projects.set(id, p)
  initFolder(p, home, db)
  if (p.remote) connect(p)
  return p
}
function create(name, sample = false) {
  const p = load(token(12), {})
  p.doc.transact(() => seed(p.doc, name, sample))
  // Only populate the new demo's private folder, never a selected checkout.
  if (sample && !p.custom)
    for (const [file, text] of Object.entries(sampleFiles))
      writeFileSync(join(p.root, file), text, { flag: 'wx' })
  save(p)
  return p
}
function openStore() {
  mkdirSync(home, { recursive: true })
  db = new DatabaseSync(join(home, 'projects.sqlite'))
  db.exec(
    'PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; CREATE TABLE IF NOT EXISTS projects(id TEXT PRIMARY KEY,config TEXT); CREATE TABLE IF NOT EXISTS edits(project TEXT,data BLOB); CREATE TABLE IF NOT EXISTS identity(cert TEXT,key TEXT); CREATE TABLE IF NOT EXISTS folders(id TEXT PRIMARY KEY,path TEXT)',
  )
  db.exec(`CREATE TABLE IF NOT EXISTS chat_archive(
    project TEXT, root TEXT, session TEXT, name TEXT, archivedAt INTEGER,
    PRIMARY KEY(project,root,session)
  )`)
  cert = db.prepare('SELECT * FROM identity').get()
  for (const row of db.prepare('SELECT * FROM projects').all()) load(row.id, JSON.parse(row.config))
  if (!projects.size) create('Orbit', true)
  for (const p of projects.values()) {
    expire(p)
    for (const member of p.members) if (member.internet && relay && cert) startLink(p, member)
  }
  if ([...projects.values()].some(hasDirect))
    startPeer().catch((e) => console.error('Sharing unavailable:', e.message))
}
wss.on('headers', (headers, req) => {
  if (req.member) headers.push('CC-Role: ' + req.member.role, 'CC-Color: ' + req.member.color)
})
function accept(req, socket, head, p, local) {
  if (!p) return socket.destroy()
  wss.handleUpgrade(req, socket, head, (ws) => {
    ws.on('error', () => {})
    const group = local ? p.browsers : p.peers
    if (req.member) {
      ws.member = req.member
      for (const other of p.peers) if (other.member === ws.member) other.terminate()
    }
    group.add(ws)
    ws.once('close', () => {
      group.delete(ws)
      notify(p)
    })
    notify(p)
    attach(ws, p.doc, p.awareness, {
      onStatus: p.chatRouter.attach(ws, local),
      readOnly: (local ? p.remote : ws.member)?.role === 'viewer',
    })
  })
}
let generating
async function identity() {
  if (!cert) {
    const pem = await generate([{ name: 'commonName', value: 'collabcode.local' }], {
      keyType: 'ec',
      curve: 'P-256',
      algorithm: 'sha256',
      notAfterDate: new Date(Date.now() + 5 * 365 * 86400000),
      extensions: [
        { name: 'basicConstraints', cA: true },
        { name: 'subjectAltName', altNames: [{ type: 2, value: 'collabcode.local' }] },
      ],
    })
    cert = { cert: pem.cert, key: pem.private }
    db.prepare('INSERT INTO identity VALUES(?,?)').run(cert.cert, cert.key)
  }
}
function ensureIdentity() {
  return (generating ??= identity().finally(() => (generating = null)))
}
function hasDirect(p) {
  return p.secret || p.members.some((m) => !m.internet)
}
function peerEndpoint(bound) {
  const peer = https.createServer(
    { ...cert, minVersion: 'TLSv1.3', handshakeTimeout: 12000 },
    (_, res) => {
      res.writeHead(404)
      res.end()
    },
  )
  peer.on('upgrade', (req, socket, head) => {
    const p = projects.get(req.url.slice(1))
    if (!p || p.remote || req.headers.origin) return socket.destroy()
    const auth = req.headers.authorization
    if (!bound && p.secret && auth === 'Bearer ' + p.secret)
      return accept(req, socket, head, p, false)
    const member = p.members.find(
      (m) => (bound ? m === bound : !m.internet) && auth === 'Bearer ' + m.secret,
    )
    const device = req.headers['cc-device']
    if (
      !member ||
      !device ||
      !/^[\w-]{43}$/.test(device) ||
      (member.device ? member.device !== device : member.expires <= Date.now())
    )
      return socket.destroy()
    if (!member.device) {
      member.device = device
      member.name =
        Buffer.from(req.headers['cc-name'] || '', 'base64url')
          .toString()
          .trim()
          .slice(0, 48) || 'Guest'
      save(p)
    }
    req.member = member
    accept(req, socket, head, p, false)
  })
  return peer
}
function startLink(p, m) {
  const route = { room: p.room, channel: m.channel, url: relay.url }
  const link = serveLink(route, relay.token, peerEndpoint(m), () => notify(p))
  p.links.set(m.channel, link)
}
function revoke(p, member) {
  p.members = p.members.filter((m) => m !== member)
  p.links.get(member.channel)?.stop()
  p.links.delete(member.channel)
  for (const ws of p.peers) if (ws.member === member) ws.terminate()
}
function updateSharing(p) {
  if (![...projects.values()].some(hasDirect)) {
    peerServer?.close()
    peerServer = null
  }
  save(p)
  notify(p)
}
function expire(p) {
  const stale = p.members.filter((m) => !m.device && m.expires <= Date.now())
  if (!stale.length) return
  for (const m of stale) revoke(p, m)
  updateSharing(p)
}
setInterval(() => {
  for (const p of projects.values()) expire(p)
}, 30000).unref()
async function listenPeer() {
  await ensureIdentity()
  const peer = peerEndpoint()
  await new Promise((resolve, reject) => {
    peer.once('error', reject)
    peer.listen(peerPort, '0.0.0.0', resolve)
  })
  peerServer = peer
}
function startPeer() {
  if (peerServer) return Promise.resolve()
  return (starting ??= listenPeer().finally(() => {
    starting = null
  }))
}
const prefix = 'collabcode://join/#'
function parseInvite(input) {
  if (typeof input !== 'string' || input.length > 8000) throw Error('Invalid invite.')
  input = input.trim()
  if (input.startsWith(prefix)) {
    try {
      const { url, room, channel, id, secret, der } = JSON.parse(
        Buffer.from(input.slice(prefix.length), 'base64url').toString(),
      )
      if (
        !validRelay(url) ||
        ![room, channel].every((x) => typeof x === 'string' && /^[\w-]{22}$/.test(x)) ||
        typeof id !== 'string' ||
        !/^[\w-]{16}$/.test(id) ||
        typeof secret !== 'string' ||
        !/^[\w-]{43}$/.test(secret) ||
        typeof der !== 'string'
      )
        throw Error()
      const ca = new X509Certificate(Buffer.from(der, 'base64url')).toString()
      return { url, room, channel, id, secret, ca }
    } catch {
      throw Error('Invalid link. Ask the owner for a new invitation.')
    }
  }
  const [version, ip, port, id, secret, der, extra] = String(input).trim().split(':')
  if (
    version !== 'cc1' ||
    !validIP(ip) ||
    !/^\d{4,5}$/.test(port) ||
    +port < 1024 ||
    +port > 65535 ||
    !/^[\w-]{16}$/.test(id) ||
    !/^[\w-]{43}$/.test(secret) ||
    !der ||
    extra !== undefined
  )
    throw Error('Invalid invite. Paste the full code from your teammate.')
  let ca
  try {
    ca = new X509Certificate(Buffer.from(der, 'base64url')).toString()
  } catch {
    throw Error('Incomplete invite certificate. Copy the code again.')
  }
  return { ip, port, id, secret, ca }
}
function dial(remote) {
  const { ip, port, id, secret, ca } = remote
  const address = remote.url ? 'collabcode.local' : ip + ':' + port
  const ws = new WebSocket('wss://' + address + '/' + id, {
    ...(remote.url ? { socket: guestStream(remote) } : {}),
    ca,
    servername: 'collabcode.local',
    rejectUnauthorized: true,
    minVersion: 'TLSv1.3',
    headers: {
      Authorization: 'Bearer ' + secret,
      'CC-Device': createHmac('sha256', key).update(secret).digest('base64url'),
      'CC-Name': Buffer.from(remote.name || 'Guest').toString('base64url'),
    },
    handshakeTimeout: 12000,
    maxPayload,
  })
  ws.on('upgrade', (res) => {
    remote.role = res.headers['cc-role'] === 'viewer' ? 'viewer' : 'editor'
    remote.color = Number(res.headers['cc-color']) || 1
  })
  ws.on('error', () => {})
  return ws
}
function connect(p, ready) {
  clearTimeout(p.timer)
  const old = p.connection
  const ws = (p.connection = ready || dial(p.remote))
  old?.terminate()
  function open() {
    attach(ws, p.doc, p.awareness, {
      onStatus: p.chatRouter.upstream(ws),
      receiveOnly: p.remote.role === 'viewer',
      onSync: () => {
        if (!p.up) {
          p.up = true
          p.retries = 0
          notify(p)
        }
      },
    })
  }
  if (ready) open()
  else ws.once('open', open)
  ws.once('close', () => {
    if (p.connection !== ws) return
    p.up = false
    notify(p)
    p.retries = (p.retries || 0) + 1
    p.timer = setTimeout(
      () => connect(p),
      Math.min(30000, 1200 * 2 ** Math.min(p.retries - 1, 5)) + Math.random() * 500,
    )
  })
}
const joining = new Set()
async function joinProject(code, name) {
  const remote = parseInvite(code)
  remote.name = String(name || 'Guest')
    .trim()
    .slice(0, 48)
  const { id } = remote
  if (projects.has(id) && !projects.get(id).remote)
    throw Error('You are already hosting this project.')
  if (projects.get(id)?.remote?.ca && projects.get(id).remote.ca !== remote.ca)
    throw Error('This project already has a different host certificate.')
  if (joining.has(id)) throw Error('Already connecting.')
  joining.add(id)
  try {
    const ws = dial(remote)
    return await new Promise((resolve, reject) => {
      const timer = setTimeout(() => ws.terminate(), 12000)
      ws.once('close', () => {
        clearTimeout(timer)
        reject(
          Error(
            remote.url
              ? 'Cannot reach the host. Check that the owner is online and the link is unused and still valid.'
              : 'Cannot reach the host. Check the invitation, host app and private network.',
          ),
        )
      })
      ws.once('open', () => {
        const p = projects.get(id) || load(id, {})
        const changeRole = p.remote && p.remote.role !== remote.role
        p.remote = remote
        if (changeRole) for (const browser of p.browsers) browser.close(4003, 'Role changed')
        p.up = false
        save(p)
        connect(p, ws)
        const done = () => {
          if (p.up) {
            clearTimeout(timer)
            ws.off('message', done)
            resolve({ id })
          }
        }
        ws.on('message', done)
      })
    })
  } finally {
    joining.delete(id)
  }
}
setInterval(() => {
  for (const ws of [...wss.clients, ...[...projects.values()].map((p) => p.connection)])
    if (ws?.readyState === 1) {
      if (ws.waiting) {
        ws.terminate()
        continue
      }
      ws.waiting = true
      ws.once('pong', () => (ws.waiting = false))
      ws.ping()
    }
}, 10000).unref()

let updates,
  restarting = false
const sessions = new Set()
function canRestart() {
  if ([...projects.values()].reduce((n, p) => n + p.browsers.size, 0) !== 1)
    throw Error('Keep one connected CollabCode window open before restarting.')
  if ([...sessions].some((ws) => ws.updateBusy))
    throw Error('Wait for agents and close active terminals before restarting.')
  const appFolder = process.platform === 'darwin' ? resolve(__dirname, '../..') : __dirname
  for (const p of projects.values()) {
    if (!p.root) continue
    const path = relative(appFolder, p.root)
    if (!isAbsolute(path) && path !== '..' && !path.startsWith('..' + sep))
      throw Error('Move your project out of the app folder before updating.')
  }
}
async function api(req) {
  const { action, id, name, code } = req
  if (action === 'update') return updates(req)
  if (action === 'account') return directory.handle(req)
  if (action === 'checkout') {
    const data = await directory.handle({ op: 'me' })
    const saved = data.projects?.find((item) => item.owner === req.owner && item.repo === req.repo)
    if (!saved) throw Error('This project link is no longer available.')
    const root = await cloneGithub(saved.repo, req.path)
    const p = create(saved.name)
    setFolder(p, root, db)
    p.doc.getMap('meta').set('repo', saved.repo)
    return { id: p.id }
  }
  if (action === 'pending' && process.platform === 'win32') {
    const path = join(home, 'pending-invite')
    if (!existsSync(path)) return {}
    const valid = Date.now() - statSync(path).mtimeMs < 300000
    const link = readFileSync(path, 'utf8')
    unlinkSync(path)
    return valid ? { link } : {}
  }
  if (action === 'pick') return workspaceAction(null, req, db)
  if (
    [
      'workspace',
      'folder',
      'tree',
      'findFiles',
      'read',
      'write',
      'createMarkdown',
      'archiveChat',
    ].includes(action)
  ) {
    if (!projects.has(id)) throw Error('Select a project.')
    return workspaceAction(projects.get(id), req, db)
  }
  if (action === 'list')
    return {
      windows: process.platform === 'win32',
      account: directory.status(),
      user: userInfo().username,
      projects: [...projects.values()].map((p) => ({
        id: p.id,
        name: p.doc.getMap('meta').get('name') || 'Connecting…',
        image: p.doc.getMap('meta').get('image'),
      })),
    }
  if (action === 'create' || action === 'join') {
    if (action === 'create' && !(typeof name === 'string' && name.trim()))
      throw Error('Enter a project name.')
    const result =
      action === 'join'
        ? await joinProject(code, req.displayName)
        : { id: create(name.trim().slice(0, 48)).id }
    if (req.path) {
      try {
        setFolder(projects.get(result.id), req.path, db)
      } catch (e) {
        result.warning = 'Project opened in its current folder. ' + e.message
      }
    }
    return result
  }
  const p = projects.get(id)
  if (!p || p.remote) throw Error('Only the project host can manage invites.')
  expire(p)
  const roster = () => ({
    legacy: !!p.secret,
    members: p.members.map((m) => ({
      channel: m.channel,
      name: m.name,
      role: m.role,
      color: m.color,
      expires: m.device ? null : m.expires,
      internet: m.internet,
      online: [...p.peers].some((ws) => ws.member === m),
      ready: !m.internet || !!p.links.get(m.channel)?.online,
    })),
  })
  if (action === 'members') return roster()
  if (action === 'revoke') {
    const member = p.members.find((m) => m.channel === req.channel)
    if (!member) throw Error('This invitation has already ended.')
    revoke(p, member)
    updateSharing(p)
    return roster()
  }
  if (action === 'share') {
    const internet = req.internet === true
    if (internet && !relay) throw Error('Internet hosting is not configured on this computer.')
    if (internet) await ensureIdentity()
    else await startPeer()
    if (p.members.length >= 32) throw Error('Remove an existing invite before creating another.')
    const member = {
      secret: token(),
      channel: token(16),
      internet,
      role: req.role === 'viewer' ? 'viewer' : 'editor',
      expires: Date.now() + 86400000,
      color: 1,
    }
    while (p.members.some((m) => m.color === member.color)) member.color++
    p.members.push(member)
    const der = new X509Certificate(cert.cert).raw.toString('base64url')
    const invites = []
    if (internet) {
      p.room ??= token(16)
      startLink(p, member)
      const payload = {
        url: relay.url,
        room: p.room,
        channel: member.channel,
        id: p.id,
        secret: member.secret,
        der,
      }
      invites.push({ code: prefix + Buffer.from(JSON.stringify(payload)).toString('base64url') })
    } else {
      for (const ip of addresses())
        invites.push({
          ip,
          network:
            Object.entries(networkInterfaces()).find(([, list]) =>
              list?.some((i) => i.address === ip),
            )?.[0] || '',
          code: ['cc1', ip, peerPort, id, member.secret, der].join(':'),
        })
    }
    save(p)
    notify(p)
    return { invites, channel: member.channel, ...roster() }
  }
  if (action === 'stop') {
    delete p.secret
    for (const member of p.members) revoke(p, member)
    delete p.room
    for (const ws of p.peers) ws.terminate()
    updateSharing(p)
    return {}
  }
  throw Error('Invalid request.')
}
const assets = {
  '/': ['index.html', 'text/html'],
  '/app.js': ['app.js', 'text/javascript'],
  '/xterm.css': ['xterm.css', 'text/css'],
  '/geist-mono.woff2': ['geist-mono.woff2', 'font/woff2'],
  '/style.css': ['style.css', 'text/css'],
  '/summit.svg': ['summit.svg', 'image/svg+xml'],
  '/collabcode.svg': ['collabcode.svg', 'image/svg+xml'],
  '/collabcode.png': ['collabcode.png', 'image/png'],
  '/favicon.png': ['favicon.png', 'image/png'],
}
const server = http.createServer(async (req, res) => {
  res.setHeader(
    'Content-Security-Policy',
    "default-src 'self'; connect-src 'self' ws://127.0.0.1:" +
      port +
      "; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; frame-ancestors 'none'; object-src 'none'; base-uri 'none'",
  )
  res.setHeader('Cache-Control', 'no-store')
  res.setHeader('X-Content-Type-Options', 'nosniff')
  if ('http://' + req.headers.host !== origin) {
    res.writeHead(403)
    return res.end()
  }
  if (req.method === 'GET' && req.url === '/version.json') {
    res.setHeader('Content-Type', 'application/json')
    return res.end(JSON.stringify({ version: __CC_VERSION__ }))
  }
  if (req.url === '/plan-tools') return planToolRequest(req, res)
  if (req.method === 'GET' && req.url.startsWith('/account/complete?')) {
    const ok = await directory.complete(new URL(req.url, origin).searchParams.get('ticket'))
    res.setHeader('Referrer-Policy', 'no-referrer')
    res.setHeader('Content-Type', 'text/plain; charset=utf-8')
    res.statusCode = ok ? 200 : 400
    return res.end(
      ok
        ? 'Signed in. Return to CollabCode. You can close this tab.'
        : 'Sign-in expired or invalid. Return to CollabCode and try again.',
    )
  }
  if (windowsDesktop && req.method === 'GET' && req.url === '/') {
    // A browser left over from the 0.7.0 updater will reload after the swap.
    // Don't let it reconnect as a second client or interfere with future updates.
    res.setHeader('Content-Type', 'text/html; charset=utf-8')
    return res.end(
      '<!doctype html><title>CollabCode</title><body style="background:#191a21;color:#eee;font:16px system-ui;padding:8vw"><h1>CollabCode now has its own window</h1><p>You can close this tab. Next time, open CollabCode.exe in the extracted folder.</p></body>',
    )
  }
  if (windowsDesktop && req.url === '/desktop') req.url = '/'
  if (req.method === 'GET' && Object.hasOwn(assets, req.url)) {
    const [file, mime] = assets[req.url]
    res.setHeader('Content-Type', mime.startsWith('text/') ? mime + '; charset=UTF-8' : mime)
    return res.end(readFileSync(join(__dirname, file)))
  }
  if (
    req.method !== 'POST' ||
    req.url !== '/api' ||
    req.headers.origin !== origin ||
    req.headers['x-cc-key'] !== key ||
    req.headers['content-type'] !== 'application/json'
  ) {
    res.writeHead(403)
    return res.end()
  }
  res.setHeader('Content-Type', 'application/json')
  try {
    let raw = ''
    req.setEncoding('utf8')
    for await (const chunk of req) {
      raw += chunk
      if (raw.length > 6500000) throw Error('Request too large')
    }
    res.end(JSON.stringify(await api(JSON.parse(raw))))
  } catch (err) {
    res.statusCode = 400
    res.end(JSON.stringify({ error: err.message }))
  }
})
server.on('upgrade', (req, socket, head) => {
  if (
    req.headers.origin !== origin ||
    'http://' + req.headers.host !== origin ||
    req.headers['sec-websocket-protocol'] !== 'cc-' + key
  )
    return socket.destroy()
  if (req.url.startsWith('/console/')) {
    const p = projects.get(req.url.slice(9))
    if (!p) return socket.destroy()
    return wss.handleUpgrade(req, socket, head, (ws) => {
      ws.on('error', () => {})
      if (restarting) return ws.close()
      sessions.add(ws)
      ws.updateBusy = true
      ws.once('close', () => sessions.delete(ws))
      consoleSession(ws, p, origin)
    })
  }
  if (!req.url.startsWith('/sync/')) return socket.destroy()
  accept(req, socket, head, projects.get(req.url.slice(6)), true)
})
// Only one process may open the project store. Allow time to flush edits.
function bindLocal(retries) {
  function failed(err) {
    server.off('listening', ready)
    if (err.code !== 'EADDRINUSE' || !process.argv.includes('--desktop')) throw err
    if (retries > 0) return setTimeout(() => bindLocal(retries - 1), 150)
    process.exit(48) // Dedicated port-busy status for the Mac launcher.
  }
  function ready() {
    server.off('error', failed)
    startLocal()
  }
  server.once('error', failed)
  server.listen(port, '127.0.0.1', ready)
}
function startLocal() {
  openStore()
  updates = updateService({
    base: __dirname,
    home,
    version: __CC_VERSION__,
    platform:
      process.platform === 'darwin' && process.argv.includes('--desktop')
        ? 'mac'
        : process.platform === 'win32'
          ? 'Windows-x64'
          : null,
    automatic: !process.env.CC_HOME && port === 47831,
    canRestart,
    restart: () => {
      restarting = true
      setTimeout(() => {
        process.exitCode = desktop ? 42 : 0
        shutdown()
      }, 450)
    },
  })
  console.log('CollabCode • ' + localUrl)
  if (process.argv.includes('--open') && process.platform === 'win32')
    execFile(join(process.env.SystemRoot, 'System32', 'rundll32.exe'), [
      'url.dll,FileProtocolHandler',
      localUrl,
    ])
}
// The updater bundled with 0.7.0 and beta.1 launches the replacement
// server directly. Hand over before binding the port or opening the database.
if (
  process.platform === 'win32' &&
  !desktop &&
  (process.argv.includes('--updated') || process.argv.includes('--open')) &&
  existsSync(join(__dirname, 'CollabCode.exe'))
) {
  const app = spawn(join(__dirname, 'CollabCode.exe'), [], {
    cwd: __dirname,
    detached: true,
    stdio: 'ignore',
  })
  app.once('spawn', () => {
    app.unref()
    process.exit(0)
  })
  app.once('error', () => process.exit(1))
} else bindLocal(20)

function shutdown() {
  for (const p of projects.values()) if (p.debounce) p.flush()
  db?.close()
  process.exit()
}
for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, shutdown)

// Both desktop hosts own the write end of this pipe. EOF also covers a host crash.
if (desktop) {
  process.stdin.once('end', shutdown)
  process.stdin.once('error', shutdown)
  process.stdin.resume()
}
