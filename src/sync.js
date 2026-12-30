// The browser, the local replica and the other computer use the same wire format.
import * as Y from 'yjs'
import {
  encodeAwarenessUpdate,
  applyAwarenessUpdate,
  removeAwarenessStates,
} from 'y-protocols/awareness'

export const VECTOR = 0,
  UPDATE = 1,
  PRESENCE = 2,
  STATUS = 3
export function frame(kind, data) {
  const out = new Uint8Array(1 + data.length)
  out[0] = kind
  out.set(data, 1)
  return out
}
export function attach(
  ws,
  doc,
  awareness,
  { onSync = () => {}, onStatus = () => {}, readOnly = false, receiveOnly = false } = {},
) {
  const owned = new Set()
  const send = (type, data) => {
    if (ws.readyState === 1) ws.send(frame(type, data))
  }
  const edit = (data, origin) => {
    if (!receiveOnly && origin !== ws) send(UPDATE, data)
  }
  const presence = ({ added, updated, removed }, origin) => {
    if (origin === ws) {
      added.forEach((id) => owned.add(id))
      removed.forEach((id) => owned.delete(id))
    } else send(PRESENCE, encodeAwarenessUpdate(awareness, [...added, ...updated, ...removed]))
  }
  ws.binaryType = 'arraybuffer'
  ws.addEventListener('message', ({ data }) => {
    try {
      if (!(data instanceof ArrayBuffer)) throw Error()
      const kind = new Uint8Array(data)[0],
        bytes = new Uint8Array(data, 1)
      if (kind === VECTOR) {
        if (!receiveOnly) send(UPDATE, Y.encodeStateAsUpdate(doc, bytes))
      } else if (kind === UPDATE) {
        if (readOnly) return
        Y.applyUpdate(doc, bytes, ws)
        onSync()
      } else if (kind === PRESENCE) applyAwarenessUpdate(awareness, bytes, ws)
      else if (kind === STATUS) onStatus(JSON.parse(new TextDecoder().decode(bytes)))
      else throw Error()
    } catch {
      ws.close(4000, 'Invalid update')
    }
  })
  ws.addEventListener('close', () => {
    doc.off('update', edit)
    awareness.off('update', presence)
    removeAwarenessStates(awareness, [...owned], ws)
  })
  doc.on('update', edit)
  awareness.on('update', presence)
  send(VECTOR, Y.encodeStateVector(doc))
  send(PRESENCE, encodeAwarenessUpdate(awareness, [...awareness.getStates().keys()]))
}
