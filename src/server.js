import http from 'node:http'
import https from 'node:https'
import { randomBytes, X509Certificate } from 'node:crypto'
import { networkInterfaces, homedir, userInfo } from 'node:os'
import { mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { isIPv4 } from 'node:net'
import { DatabaseSync } from 'node:sqlite'
import { WebSocketServer, WebSocket } from 'ws'
import { generate } from 'selfsigned'
import * as Y from 'yjs'
import { Awareness } from 'y-protocols/awareness'
import { attach, frame, STATUS } from './sync.js'
import { seed, upgradeSample } from './model.js'
import { consoleSession, initFolder, workspaceAction, setFolder } from './workspace.js'
import { execFile } from 'node:child_process'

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
const localUrl = origin + '/#' + key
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
    JSON.stringify({ secret: p.secret, remote: p.remote }),
  )
}
function status(p) {
  return p.remote
    ? p.up
      ? 'Connected'
      : 'Reconnecting'
    : p.peers.size
      ? 'Connected'
      : p.secret
        ? 'Sharing'
        : 'Local only'
}
function notify(p) {
  const packet = frame(STATUS, Buffer.from(JSON.stringify({ state: status(p), guest: !!p.remote })))
  for (const ws of p.browsers) if (ws.readyState === 1) ws.send(packet)
}
function load(id, config) {
  const doc = new Y.Doc(),
    awareness = new Awareness(doc)
  awareness.setLocalState(null)
  const p = { id, doc, awareness, peers: new Set(), browsers: new Set(), ...config }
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
  projects.set(id, p)
  initFolder(p, home, db)
  if (!p.remote) upgradeSample(doc)
  if (p.remote) connect(p)
  return p
}
function create(name, sample = false) {
  const p = load(token(12), {})
  p.doc.transact(() => seed(p.doc, name, sample))
  save(p)
  return p
}
function openStore() {
  mkdirSync(home, { recursive: true })
  db = new DatabaseSync(join(home, 'projects.sqlite'))
  db.exec(
    'PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; CREATE TABLE IF NOT EXISTS projects(id TEXT PRIMARY KEY,config TEXT); CREATE TABLE IF NOT EXISTS edits(project TEXT,data BLOB); CREATE TABLE IF NOT EXISTS identity(cert TEXT,key TEXT); CREATE TABLE IF NOT EXISTS folders(id TEXT PRIMARY KEY,path TEXT)',
  )
  cert = db.prepare('SELECT * FROM identity').get()
  for (const row of db.prepare('SELECT * FROM projects').all()) load(row.id, JSON.parse(row.config))
  if (!projects.size) create('Orbit', true)
  if ([...projects.values()].some((p) => p.secret))
    startPeer().catch((e) => console.error('Sharing unavailable:', e.message))
}
function accept(req, socket, head, p, local) {
  if (!p) return socket.destroy()
  wss.handleUpgrade(req, socket, head, (ws) => {
    ws.on('error', () => {})
    const group = local ? p.browsers : p.peers
    group.add(ws)
    ws.once('close', () => {
      group.delete(ws)
      notify(p)
    })
    attach(ws, p.doc, p.awareness)
    notify(p)
  })
}
async function listenPeer() {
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
  const peer = https.createServer({ ...cert, minVersion: 'TLSv1.3' }, (_, res) => {
    res.writeHead(404)
    res.end()
  })
  peer.on('upgrade', (req, socket, head) => {
    const p = projects.get(req.url.slice(1))
    if (req.headers.origin || !p?.secret || req.headers.authorization !== 'Bearer ' + p.secret)
      return socket.destroy()
    accept(req, socket, head, p, false)
  })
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
function parseInvite(input) {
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
  const ws = new WebSocket('wss://' + ip + ':' + port + '/' + id, {
    ca,
    servername: 'collabcode.local',
    rejectUnauthorized: true,
    minVersion: 'TLSv1.3',
    headers: { Authorization: 'Bearer ' + secret },
    handshakeTimeout: 5000,
    maxPayload,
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
      onSync: () => {
        if (!p.up) {
          p.up = true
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
    p.timer = setTimeout(() => connect(p), 2400)
  })
}
const joining = new Set()
async function joinProject(code) {
  const remote = parseInvite(code)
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
            'Cannot reach the host. Check the invite, host app, VPN connection and private firewall rules.',
          ),
        )
      })
      ws.once('open', () => {
        const p = projects.get(id) || load(id, {})
        p.remote = remote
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

async function api(req) {
  const { action, id, name, code } = req
  if (action === 'pick') return workspaceAction(null, req, db)
  if (['workspace', 'folder', 'tree', 'read', 'write'].includes(action)) {
    if (!projects.has(id)) throw Error('Select a project.')
    return workspaceAction(projects.get(id), req, db)
  }
  if (action === 'list')
    return {
      user: userInfo().username,
      projects: [...projects.values()].map((p) => ({
        id: p.id,
        name: p.doc.getMap('meta').get('name') || 'Connecting…',
      })),
    }
  if (action === 'create' || action === 'join') {
    if (action === 'create' && !(typeof name === 'string' && name.trim()))
      throw Error('Enter a project name.')
    const result =
      action === 'join' ? await joinProject(code) : { id: create(name.trim().slice(0, 48)).id }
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
  if (action === 'share') {
    await startPeer()
    p.secret ??= token()
    save(p)
    notify(p)
    const der = new X509Certificate(cert.cert).raw.toString('base64url')
    return {
      invites: addresses().map((ip) => ({
        ip,
        network:
          Object.entries(networkInterfaces()).find(([, list]) =>
            list?.some((i) => i.address === ip),
          )?.[0] || '',
        code: ['cc1', ip, peerPort, id, p.secret, der].join(':'),
      })),
    }
  }
  if (action === 'stop') {
    delete p.secret
    save(p)
    for (const ws of p.peers) ws.terminate()
    if (![...projects.values()].some((other) => other.secret)) {
      peerServer?.close()
      peerServer = null
    }
    notify(p)
    return {}
  }
  throw Error('Invalid request.')
}
const assets = {
  '/': ['index.html', 'text/html'],
  '/app.js': ['app.js', 'text/javascript'],
  '/xterm.css': ['xterm.css', 'text/css'],
  '/style.css': ['style.css', 'text/css'],
  '/summit.svg': ['summit.svg', 'image/svg+xml'],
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
  if (req.method === 'GET' && Object.hasOwn(assets, req.url)) {
    const [file, mime] = assets[req.url]
    res.setHeader('Content-Type', mime + '; charset=UTF-8')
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
      consoleSession(ws, p)
    })
  }
  if (!req.url.startsWith('/sync/')) return socket.destroy()
  accept(req, socket, head, projects.get(req.url.slice(6)), true)
})
server.listen(port, '127.0.0.1', () => {
  openStore()
  console.log('CollabCode • ' + localUrl)
  if (process.argv.includes('--open') && process.platform === 'win32')
    execFile(join(process.env.SystemRoot, 'System32', 'rundll32.exe'), [
      'url.dll,FileProtocolHandler',
      localUrl,
    ])
})

for (const signal of ['SIGINT', 'SIGTERM'])
  process.once(signal, () => {
    for (const p of projects.values()) if (p.debounce) p.flush()
    db?.close()
    process.exit()
  })
