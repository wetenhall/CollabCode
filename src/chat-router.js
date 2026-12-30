// Live chat traffic uses the authenticated project sockets but never the
// shared document, awareness snapshots or SQLite. Only the host routes it.
import { randomUUID } from 'node:crypto'
import { frame, STATUS } from './sync.js'

function send(ws, chat) {
  if (ws?.readyState === 1) ws.send(frame(STATUS, Buffer.from(JSON.stringify({ chat }))))
}

export function chatRouter(project) {
  const local = new Map()
  const endpoints = new Map()
  function announce() {
    const people = [...endpoints.values()].map(({ id, name }) => ({ id, name }))
    for (const { id, ws, client } of endpoints.values()) {
      send(ws, {
        client,
        type: 'roster',
        self: id,
        people: people.filter((person) => person.id !== id),
      })
    }
  }
  function route(ws, m) {
    if (typeof m.client !== 'string' || m.client.length > 60) return
    const endpoint = [...endpoints.values()].find((e) => e.ws === ws && e.client === m.client)
    if (m.type === 'hello' && typeof m.name === 'string') {
      const name = m.name.trim().slice(0, 48)
      if (!name) return
      if (endpoint) {
        if (endpoint.name === name) return
        endpoint.name = name
      } else {
        if (endpoints.size >= 128) return
        const id = randomUUID()
        endpoints.set(id, { id, ws, client: m.client, name })
      }
      announce()
      return
    }
    if (!endpoint) return
    if (m.type === 'leave') {
      endpoints.delete(endpoint.id)
      announce()
      return
    }
    const target = endpoints.get(m.to)
    if (!target || target === endpoint || typeof m.share !== 'string' || m.share.length !== 36)
      return
    if (!['transcript', 'stop', 'request', 'decision'].includes(m.type)) return
    if (ws.member?.role === 'viewer' && m.type === 'request') return
    send(target.ws, {
      client: target.client,
      type: m.type,
      from: endpoint.id,
      share: m.share,
      data: m.data,
    })
  }
  return {
    attach(ws, browser) {
      const client = randomUUID()
      ws.once('close', () => {
        if (local.delete(client) && project.remote)
          send(project.connection, { type: 'leave', client })
        let changed = false
        for (const [id, e] of endpoints)
          if (e.ws === ws) {
            endpoints.delete(id)
            changed = true
          }
        if (changed) announce()
      })
      return ({ chat: m } = {}) => {
        if (!m || JSON.stringify(m).length > 220000) return
        if (browser) {
          if (m.type === 'hello' && typeof m.name === 'string')
            local.set(client, { ws, name: m.name.slice(0, 48) })
          if (!local.has(client)) return
          m.client = client
        }
        if (!project.remote) route(ws, m)
        else if (browser) send(project.connection, m)
      }
    },
    upstream(ws) {
      for (const [client, { name }] of local) send(ws, { client, type: 'hello', name })
      ws.once('close', () => {
        for (const { ws: browser } of local.values()) send(browser, { type: 'roster', people: [] })
      })
      return ({ chat: m } = {}) => {
        if (m && ws === project.connection) send(local.get(m.client)?.ws, m)
      }
    },
  }
}
