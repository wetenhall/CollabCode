import { $, el, button } from './ui.js'

// This view never uses the project document, project sockets or shared presence.
export function conversation({ friend, me, modal, call, seen }) {
  modal(
    friend.name,
    '<small id="recipient"></small><div id="messages" role="log" aria-label="Direct messages"></div><textarea id="message" rows="2" maxlength="1000" placeholder="Write a message…" aria-label="Direct message"></textarea>',
  )
  $('#recipient').textContent = 'Direct messages · ' + friend.id
  const list = $('#messages'),
    input = $('#message'),
    dialog = $('dialog')
  const current = () => dialog.open && list.isConnected
  const peer = friend.id
  const history = new Map()
  let loading = false,
    more = false,
    pending = false
  const older = button(null, 'Load earlier messages', () => load(true))
  older.textContent = 'Load earlier messages'
  async function load(back = false) {
    if (loading) {
      pending = true
      return
    }
    loading = true
    try {
      let before = back ? Math.min(...history.keys()) : undefined
      const page = await call('messages', { peer, before })
      if (!current()) return
      if (!history.size || back) more = page.more
      if (!back && history.size && page.more && !history.has(page.messages[0].id)) {
        history.clear()
        more = true
      }
      const previous = list.scrollHeight
      const bottom = previous - list.scrollTop - list.clientHeight < 45
      const size = history.size
      for (const message of page.messages) history.set(message.id, message)
      if (size === history.size && list.childElementCount && !back) return
      list.replaceChildren()
      if (more) list.append(older)
      if (!history.size) list.append(el('p', '', 'Start a conversation with ' + friend.name + '.'))
      let received = 0
      for (const m of [...history.values()].sort((a, b) => a.id - b.id)) {
        const row = el('div', m.sender === me ? 'outgoing' : 'incoming')
        row.append(
          el('div', '', m.body),
          el(
            'small',
            '',
            new Date(m.sent).toLocaleString([], {
              month: 'short',
              day: 'numeric',
              hour: '2-digit',
              minute: '2-digit',
            }),
          ),
        )
        list.append(row)
        if (m.sender === peer) received = m.id
      }
      if (received) seen(received)
      if (back) list.scrollTop += list.scrollHeight - previous
      else if (bottom) list.scrollTop = list.scrollHeight
    } catch (err) {
      if (current()) {
        $('#error').textContent = err.message
        if (/accepted friends|sign in again|account changed/.test(err.message)) {
          list.replaceChildren()
          history.clear()
          input.disabled = send.disabled = true
          clearInterval(timer)
        }
      }
    } finally {
      loading = false
      if (pending && current()) {
        pending = false
        load()
      }
    }
  }
  const send = button(
    null,
    'Send message',
    async () => {
      const text = input.value.trim()
      if (!text || send.disabled) return
      send.disabled = true
      input.readOnly = true
      $('#error').textContent = ''
      try {
        await call('message', { peer, text })
        if (!current()) return
        input.value = ''
        list.scrollTop = list.scrollHeight
        await load()
      } catch (err) {
        if (current()) $('#error').textContent = err.message
      } finally {
        send.disabled = false
        input.readOnly = false
        if (current()) input.focus()
      }
    },
    'primary',
  )
  send.textContent = 'Send'
  $('#actions').append(send)
  input.onkeydown = (e) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
      e.preventDefault()
      send.click()
    }
  }
  load()
  const timer = setInterval(() => {
    if (!current()) return clearInterval(timer)
    if (!document.hidden) load()
  }, 5000)
  dialog.addEventListener(
    'close',
    () => {
      clearInterval(timer)
      list.replaceChildren()
      input.value = ''
    },
    { once: true },
  )
}
