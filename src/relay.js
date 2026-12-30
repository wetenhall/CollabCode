import { WebSocket } from 'ws'
import { Duplex } from 'node:stream'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

// Only the operator needs a hosting credential. It never enters the browser,
// project metadata, invite or distribution. Local workerd is opt-in for tests.
export function validRelay(url) {
  return (
    typeof url === 'string' &&
    url.length < 300 &&
    (/^wss:\/\/[a-z0-9][a-z0-9.-]*\.[a-z]{2,}$/.test(url) ||
      (url === process.env.CC_RELAY_URL &&
        /^ws:\/\/127\.0\.0\.1:[1-9]\d{3,4}$/.test(url) &&
        Number(new URL(url).port) <= 65535))
  )
}
export function relayConfig(home) {
  try {
    const { url, token } = process.env.CC_RELAY_URL
      ? { url: process.env.CC_RELAY_URL, token: process.env.CC_RELAY_TOKEN }
      : JSON.parse(readFileSync(join(home, 'relay.json'), 'utf8'))
    if (validRelay(url) && /^[\w-]{43}$/.test(token)) return { url, token }
  } catch {}
  return null
}

function tunnel({ url, room, channel }, token) {
  const ws = new WebSocket(url + '/v1', {
    headers: {
      'User-Agent': 'CollabCode/0.6',
      'CC-Room': room,
      'CC-Channel': channel,
      'CC-Side': token ? 'host' : 'guest',
      ...(token ? { Authorization: 'Bearer ' + token } : {}),
    },
    handshakeTimeout: 10000,
    perMessageDeflate: false,
    maxPayload: 1024 * 1024,
  })
  ws.on('error', () => {})
  const ping = setInterval(() => {
    if (ws.waiting) return ws.terminate()
    if (ws.readyState !== 1) return
    ws.waiting = true
    ws.once('pong', () => (ws.waiting = false))
    ws.ping()
  }, 20000)
  ws.once('close', () => clearInterval(ping))
  return ws
}

function stream(ws) {
  // TLS can write a whole snapshot at once. Fragment the encrypted byte
  // stream below relay frame limits and wait for each send before continuing.
  const pipe = new Duplex({
    read() {
      ws.resume()
    },
    write(chunk, encoding, done) {
      let offset = 0
      function next(error) {
        if (error || offset >= chunk.length) return done(error)
        if (ws.readyState !== 1) return done(Error('Disconnected'))
        const part = chunk.subarray(offset, offset + 256 * 1024)
        offset += part.length
        ws.send(part, next)
      }
      if (ws.readyState === 0) ws.once('open', () => next())
      else next()
    },
    final(done) {
      ws.close()
      done()
    },
    destroy(err, done) {
      ws.terminate()
      done(err)
    },
  })
  pipe.on('error', () => {})
  ws.on('message', (chunk, binary) => {
    if (!binary) return pipe.destroy()
    if (!pipe.push(chunk)) ws.pause()
  })
  ws.once('error', (err) => pipe.destroy(err))
  ws.once('close', () => {
    pipe.push(null)
    pipe.destroy()
  })
  return pipe
}
export function guestStream(remote) {
  return stream(tunnel(remote))
}

export function serveLink(route, token, server, changed) {
  let active = true,
    timer,
    socket,
    failures = 0
  const link = {
    online: false,
    stop() {
      active = false
      clearTimeout(timer)
      socket?.terminate()
    },
  }
  function listen() {
    socket = tunnel(route, token)
    socket.once('open', () => {
      failures = 0
      link.online = true
      socket.once('message', (data, binary) => {
        if (binary || data.toString() !== 'ready') return socket.terminate()
        server.emit('connection', stream(socket))
      })
      changed()
    })
    socket.once('close', () => {
      link.online = false
      if (!active) return
      changed()
      timer = setTimeout(listen, Math.min(30000, 500 * 2 ** failures++) + Math.random() * 300)
    })
  }
  listen()
  return link
}
