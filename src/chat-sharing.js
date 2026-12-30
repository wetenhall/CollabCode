import { markdownFragment } from './preview.js'
import { $, button, el, toast } from './ui.js'

const validPrompt = (text) =>
  typeof text === 'string' &&
  text.trim() &&
  text.length <= 4000 &&
  !/[\x00-\x08\x0b-\x1f\x7f\u202a-\u202e\u2066-\u2069]/.test(text)
const validTranscript = (data) =>
  typeof data?.title === 'string' &&
  data.title.length <= 120 &&
  Array.isArray(data.messages) &&
  data.messages.length <= 100 &&
  data.messages.every((m) => typeof m?.text === 'string' && ['user', 'codex'].includes(m.role))

// Explicit, per-window sharing. Network events can only offer a prompt for
// review. The local click handler below is the sole path to the owning agent.
export function chatSharing({ modal, send, refresh, viewer }) {
  let peers = new Map(),
    viewed,
    reviewing
  const shared = new Map(),
    incoming = new Map()
  const dialog = $('dialog')
  dialog.addEventListener('close', () => {
    if (dialog.open) return
    if (viewed || reviewing || $('#chatRecipient')) $('#fields').replaceChildren()
    viewed = reviewing = null
  })
  const label = (id) =>
    [...peers.values()].filter((n) => n === peers.get(id)).length > 1
      ? peers.get(id) + ' · ' + id.slice(0, 5)
      : peers.get(id)
  const deliver = (s, type, data) => send({ type, to: s.peer, share: s.id, data })
  function transcript(t) {
    let remaining = 60000
    const messages = []
    for (const m of t.transcript.slice(-100).reverse()) {
      if (m.text.length > remaining) {
        if (!messages.length) messages.push({ role: m.role, text: '[Message too long to share]' })
        break
      }
      messages.unshift(m)
      remaining -= m.text.length
    }
    return { title: t.name.slice(0, 120), messages }
  }
  function paint(container, data) {
    const atEnd = container.scrollHeight - container.scrollTop - container.clientHeight < 50
    container.replaceChildren()
    for (const m of data.messages) {
      const body = el('div')
      if (m.role === 'codex') {
        body.className = 'markdown'
        body.append(markdownFragment(m.text))
      } else body.textContent = m.text
      container.append(el('strong', '', m.role === 'user' ? 'Prompt' : 'Codex'), body)
    }
    if (!data.messages.length) container.append(el('p', '', 'Waiting for messages…'))
    if (atEnd) container.scrollTop = container.scrollHeight
  }
  function stop(t, notify = true) {
    const s = shared.get(t)
    if (!s) return
    shared.delete(t)
    if (notify) deliver(s, 'stop')
    if (reviewing === s && $('#promptReview')) dialog.close()
  }
  function publish(t) {
    const s = shared.get(t)
    if (!s) return
    if (!deliver(s, 'transcript', transcript(t))) stop(t, false)
    refresh()
  }
  function manage(t) {
    const existing = shared.get(t)
    if (existing) {
      stop(t)
      dialog.close()
      refresh()
      return
    }
    modal(
      'Share Codex chat',
      '<label>Share with<select id="chatRecipient"></select></label><p>The project host relays recent prompts, final replies and future messages to this teammate. Only share with people you trust, including the host. Messages may contain private paths or code. Attached file bodies and tool logs are excluded. Names are self-reported.</p><details><summary>Preview recent messages</summary><div class="chatTranscript"></div></details><p>Editors can suggest prompts. Each one needs your approval. Sharing ends on disconnect or when you close this chat. They can keep copies.</p>',
      'Start sharing',
      () => {
        const peer = $('#chatRecipient').value
        if (!peers.has(peer) || t.ended || !t.connected)
          throw Error('That person or chat is no longer online.')
        shared.set(t, { peer, id: crypto.randomUUID() })
        publish(t)
      },
    )
    const select = $('#chatRecipient')
    select.add(new Option(peers.size ? 'Choose a teammate' : 'No teammates online', '', true, true))
    for (const id of peers.keys()) select.add(new Option(label(id), id))
    paint($('.chatTranscript'), transcript(t))
  }
  function show(s) {
    viewed = s
    modal(
      'Shared by ' + label(s.peer),
      '<div id="viewChat"><strong></strong><div class="chatTranscript"></div><p role="status"></p></div>' +
        (viewer()
          ? ''
          : '<label>Suggest a prompt<textarea id="suggestPrompt" rows="3" maxlength="4000" placeholder="The owner must approve before Codex receives this."></textarea></label>'),
    )
    $('#viewChat strong').textContent = s.data.title
    paint($('.chatTranscript'), s.data)
    if (!viewer()) {
      const suggest = button(
        null,
        'Request approval',
        () => {
          const text = $('#suggestPrompt').value
          if (!validPrompt(text))
            return ($('#error').textContent =
              'Enter a plain text prompt of up to 4,000 characters.')
          if (s.pending || viewer() || !incoming.has(s.key)) return
          const request = crypto.randomUUID()
          if (!deliver(s, 'request', { request, text })) return
          s.pending = request
          $('#suggestPrompt').value = ''
          $('#error').textContent = ''
          updateRequest(s)
        },
        'primary',
      )
      suggest.textContent = 'Request approval'
      $('#actions').append(suggest)
    }
    updateRequest(s)
  }
  function updateRequest(s) {
    if (viewed !== s || !$('#viewChat')) return
    $('#viewChat > p[role=status]').textContent = s.pending
      ? 'Waiting for approval…'
      : s.result || 'Read only · Only the owner controls Codex.'
    if ($('#suggestPrompt'))
      $('#suggestPrompt').disabled = $('#actions .primary').disabled = !!s.pending
  }
  function review(t, s) {
    const pending = s.pending
    if (!pending) return
    reviewing = s
    modal(
      'Review prompt',
      '<p id="requestOwner"></p><div id="promptReview"></div><p>Approval sends this prompt once to Codex on your machine. It may ask Codex to change files. Tool approvals remain yours.</p>',
    )
    $('#requestOwner').textContent = label(s.peer) + ' wants to send this to “' + t.name + '”'
    $('#promptReview').textContent = pending.text
    for (const approve of [false, true]) {
      const title = approve ? 'Approve and send' : 'Decline'
      const b = button(
        null,
        title,
        () => {
          if (shared.get(t) !== s || s.pending !== pending || !peers.has(s.peer)) return
          if (approve && (t.busy || t.ended || !t.connected || !t.term.send(pending.text))) {
            $('#error').textContent = 'Wait for Codex to finish before approving.'
            return
          }
          s.pending = null
          deliver(s, 'decision', { request: pending.request, approved: approve })
          dialog.close()
          refresh()
        },
        approve ? 'primary' : '',
      )
      b.textContent = title
      $('#actions').append(b)
    }
  }
  function remove(s) {
    incoming.delete(s.key)
    if (viewed === s && $('#viewChat')) dialog.close()
  }
  function receive(m) {
    if (m.type === 'roster') {
      if (!Array.isArray(m.people)) return
      peers = new Map(m.people.map((p) => [p.id, p.name]))
      for (const [t, s] of shared) if (!peers.has(s.peer)) stop(t, false)
      for (const s of incoming.values()) if (!peers.has(s.peer)) remove(s)
      refresh()
      return
    }
    if (!peers.has(m.from) || typeof m.share !== 'string' || m.share.length !== 36) return
    const key = m.from + '/' + m.share
    const data = m.data
    if (m.type === 'transcript' && validTranscript(data)) {
      if (!incoming.has(key) && incoming.size >= 32) return
      const s = incoming.get(key) || { peer: m.from, id: m.share, key }
      s.data = data
      incoming.set(key, s)
      if (viewed === s && $('#viewChat')) paint($('.chatTranscript'), data)
      refresh()
    } else if (m.type === 'stop' && incoming.has(key)) {
      remove(incoming.get(key))
      refresh()
    } else if (
      m.type === 'request' &&
      validPrompt(data?.text) &&
      typeof data.request === 'string' &&
      data.request.length === 36
    ) {
      for (const [t, s] of shared) {
        if (s.id !== m.share || s.peer !== m.from || s.pending) continue
        s.pending = { text: data.text, request: data.request }
        toast('Prompt request from ' + label(s.peer) + ' · Review in Agent chats')
        refresh()
      }
    } else if (m.type === 'decision') {
      const s = incoming.get(key)
      if (!s?.pending || s.pending !== data?.request) return
      s.pending = null
      s.result = data.approved === true ? 'Prompt approved and sent.' : 'Prompt declined.'
      updateRequest(s)
      if (viewed !== s) toast(s.result)
    }
  }
  function list(container) {
    for (const id of peers.keys()) {
      const chats = [...incoming.values()].filter((s) => s.peer === id)
      if (!chats.length) continue
      container.append(el('small', 'sharedChatGroup', 'Shared by ' + label(id)))
      for (const s of chats) {
        const b = button(
          'MessagesSquare',
          'View ' + s.data.title,
          () => show(s),
          'sidebtn sharedChat',
        )
        b.append(el('span', '', s.data.title))
        container.append(b)
      }
    }
  }
  return {
    receive,
    list,
    publish,
    stop,
    manage,
    reset() {
      for (const t of shared.keys()) stop(t)
      for (const s of incoming.values()) remove(s)
      peers.clear()
    },
    shared: (t) => shared.has(t),
    reviewButton(t) {
      const s = shared.get(t)
      if (!s?.pending) return
      const b = button(
        'UserPlus',
        'Review proposed prompt for ' + t.name,
        () => review(t, s),
        'sidebtn promptRequest',
      )
      b.append('Review prompt')
      return b
    },
    ownerLabel: (t) => (shared.has(t) ? label(shared.get(t).peer) : ''),
  }
}
