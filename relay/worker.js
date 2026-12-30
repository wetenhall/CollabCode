import { DurableObject } from 'cloudflare:workers'

// Each invitation has its own two-ended pipe inside a project room. The
// application runs TLS *inside* the pipe. Never log headers or payloads.
const fail = (status) => new Response(null, { status })
export default {
  async fetch(request, env) {
    if (
      request.method !== 'GET' ||
      new URL(request.url).pathname !== '/v1' ||
      request.headers.get('Upgrade')?.toLowerCase() !== 'websocket' ||
      request.headers.has('Origin')
    )
      return fail(404)
    const room = request.headers.get('CC-Room')
    const channel = request.headers.get('CC-Channel')
    const side = request.headers.get('CC-Side')
    if (
      ![room, channel].every((x) => x && /^[\w-]{22}$/.test(x)) ||
      !['host', 'guest'].includes(side)
    )
      return fail(400)
    if (
      side === 'host' &&
      (!env.HOST_TOKEN || request.headers.get('Authorization') !== 'Bearer ' + env.HOST_TOKEN)
    )
      return fail(403)
    const stub = env.ROOMS.get(env.ROOMS.idFromName(room))
    return stub.fetch(request.url, {
      headers: { Upgrade: 'websocket', 'CC-Channel': channel, 'CC-Side': side },
    })
  },
}

export class Room extends DurableObject {
  socket(tag) {
    return this.ctx.getWebSockets(tag).find((ws) => ws.readyState === WebSocket.OPEN)
  }
  fetch(request) {
    const channel = request.headers.get('CC-Channel')
    const host = request.headers.get('CC-Side') === 'host'
    const own = channel + (host ? '/h' : '/g')
    const other = channel + (host ? '/g' : '/h')
    const existing = this.socket(own)
    if (!host && (existing || !this.socket(other))) return fail(409)
    if (host) {
      existing?.close(4001, 'Replaced')
      this.socket(other)?.close(4001, 'Replaced')
    }
    const pair = new WebSocketPair()
    const socket = pair[1]
    this.ctx.acceptWebSocket(socket, [own])
    const session = crypto.randomUUID()
    socket.serializeAttachment({ own, other, session })
    if (!host) {
      const owner = this.socket(other)
      owner.serializeAttachment({ own: other, other: own, session })
      owner.send('ready')
    }
    return new Response(null, { status: 101, webSocket: pair[0] })
  }
  partner(ws) {
    const { other, session } = ws.deserializeAttachment()
    const peer = this.socket(other)
    return peer?.deserializeAttachment().session === session ? peer : null
  }
  webSocketMessage(ws, data) {
    const peer = this.partner(ws)
    if (!peer || typeof data === 'string' || data.byteLength > 1024 * 1024)
      return ws.close(4002, 'Invalid stream')
    peer.send(data)
  }
  webSocketClose(ws) {
    this.partner(ws)?.close(4000, 'Disconnected')
    if (ws.readyState !== WebSocket.CLOSED) ws.close()
  }
  webSocketError(ws) {
    this.webSocketClose(ws)
  }
}
