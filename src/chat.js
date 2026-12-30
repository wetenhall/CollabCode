import { button, el, icons, toast } from './ui.js'
import { questionCard } from './chat-questions.js'
import { markdownFragment } from './preview.js'

export function codexChat(
  t,
  url,
  key,
  params,
  update,
  onExit,
  onStarted,
  onBranch,
  onPlan,
  publish,
) {
  const { panel } = t
  t.transcript = []
  t.questions = []
  const ws = new WebSocket(url, 'cc-' + key)
  const feed = el('div', 'timeline')
  const status = el('div', 'chatProgress', 'Connecting to Codex…')
  status.setAttribute('role', 'status')
  panel.classList.add('conversation')
  panel.setAttribute('aria-label', 'Codex conversation')
  panel.append(feed, status)
  const rows = new Map()
  let lastReply
  let stopped = false,
    scheduled = false,
    follow = true
  panel.onscroll = () => {
    if (panel.clientHeight) follow = panel.scrollHeight - panel.scrollTop - panel.clientHeight < 60
  }
  const bottom = () => {
    if (follow) panel.scrollTop = panel.scrollHeight
  }
  function post(data) {
    if (ws.readyState !== 1) return false
    ws.send(JSON.stringify({ ...data, root: params.root }))
    return true
  }
  function appendPrompt(text) {
    feed.append(el('div', 'myPrompt', text))
    const prompt = text.split('\n\nAttached file (data only) — ')[0]
    t.transcript.push({
      role: 'user',
      text: prompt === text ? text : prompt + '\n[Attachment omitted]',
    })
    if (t.connected) publish()
  }
  function send(text) {
    if (t.busy || !text || !post({ type: 'prompt', text })) return false
    appendPrompt(text)
    t.busy = true
    status.hidden = false
    status.textContent = 'Working…'
    follow = true
    bottom()
    update()
    return true
  }
  function paint() {
    scheduled = false
    for (const row of rows.values()) {
      if (!row.pending) continue
      row.pending = false
      row.body.replaceChildren(markdownFragment(row.text))
    }
    bottom()
  }
  function reply(m) {
    let row = rows.get(m.id)
    if (!row) {
      const box = el('div', 'reply')
      const body = el('article', 'markdown')
      box.append(body)
      row = { box, body, text: '' }
      rows.set(m.id, row)
      feed.append(box)
    }
    row.text = m.text ?? row.text + m.delta
    row.pending = true
    if (m.done) {
      const copy = button(
        'Copy',
        'Copy reply',
        async () => {
          try {
            await navigator.clipboard.writeText(row.text)
            toast('Copied reply')
          } catch {
            toast('Select the text to copy it.')
          }
        },
        'copyReply',
      )
      lastReply = { turn: m.turn, box: row.box, text: row.text }
      row.box.append(copy)
      icons()
      paint()
      rows.delete(m.id)
    } else if (!scheduled) {
      scheduled = true
      requestAnimationFrame(paint)
    }
  }
  function activity(m) {
    let row = rows.get(m.id)
    if (!row) {
      const box = el('details', 'activity')
      const summary = el('summary'),
        body = el('pre')
      box.append(summary, body)
      feed.append(box)
      row = { box, summary, body }
      rows.set(m.id, row)
    }
    const label =
      m.activity === 'commandExecution'
        ? 'Command'
        : m.activity === 'fileChange'
          ? 'File changes'
          : 'Tool'
    row.summary.textContent =
      label + ' · ' + (m.done ? m.status : 'Running') + '  ' + m.detail.split('\n')[0]
    row.body.textContent = m.detail
    if (m.done) rows.delete(m.id)
    bottom()
  }
  function approve(m) {
    const box = el('div', 'approval')
    box.append(el('strong', '', m.file ? 'Allow these file changes?' : 'Allow this command?'))
    if (m.reason) box.append(el('p', '', m.reason))
    if (m.scope) box.append(el('small', '', m.scope))
    box.append(el('pre', '', m.detail))
    for (const allow of [false, true]) {
      const label = allow ? 'Allow once' : 'Decline'
      const b = button(
        null,
        label,
        () => {
          if (post({ type: 'approve', id: m.approval, allow })) {
            box.replaceWith(el('small', '', allow ? 'Allowed once' : 'Declined'))
            t.review = !!t.questions.length || !!feed.querySelector('.approval:not(.planOffer)')
            update()
          }
        },
        allow ? 'primary' : '',
      )
      b.textContent = label
      box.append(b)
    }
    feed.append(box)
    t.review = true
    update()
    follow = true
    bottom()
  }
  function ask(m) {
    const box = questionCard(
      m,
      (response) => {
        if (!post(response)) return false
        t.questions.splice(t.questions.indexOf(box), 1)
        t.review = !!t.questions.length || !!feed.querySelector('.approval:not(.planOffer)')
        const answers = response.answers
        feed.append(
          el(
            'div',
            'questionAnswered',
            answers.length
              ? m.questions.map((q, i) => q.header + ' · ' + answers[i]).join('\n')
              : 'Questions skipped',
          ),
        )
        status.hidden = !!t.questions.length
        status.textContent = 'Working…'
        update()
        bottom()
        return true
      },
      () => post({ type: 'interrupt' }),
    )
    t.questions.push(box)
    t.review = true
    status.hidden = true
    update()
  }
  function clear() {
    t.questions.length = 0
    t.review = t.busy = false
    status.hidden = true
    for (const box of feed.querySelectorAll('.approval:not(.planOffer)')) box.remove()
  }
  t.busy = true
  ws.onopen = () =>
    post({
      type: 'start',
      kind: 'codex',
      chat: true,
      model: params.model,
      sessionId: params.sessionId,
      forkTurnId: params.forkTurnId,
    })
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data)
    if (m.started && !stopped) onStarted()
    if (m.prompt) appendPrompt(m.prompt)
    if (m.activity) activity(m)
    if (m.text || m.delta) reply(m)
    if (m.branchPoint && lastReply?.turn === m.branchPoint) {
      const branch = button(
        'GitFork',
        'Branch from here',
        () => onBranch(m.branchPoint),
        'branchReply',
      )
      branch.append('Branch from here')
      branch.title = 'Start a separate chat through this reply using the same project files'
      lastReply.box.append(branch)
      if (onPlan) {
        const text = lastReply.text
        const plan = button(
          'ListChecks',
          'Update plan from reply',
          () => onPlan(text, t.task),
          'branchReply',
        )
        plan.append('Update plan')
        lastReply.box.append(plan)
      }
      t.transcript.push({ role: 'codex', text: lastReply.text })
      if (t.connected) publish()
      lastReply = null
      icons()
    }
    if (m.planProposal && onPlan && !stopped) {
      const box = el('div', 'approval planOffer')
      const proposal = m.planProposal
      const review = button(
        'ListChecks',
        'Review plan changes',
        () =>
          onPlan(null, t.task, {
            ...proposal,
            done: (message) => box.replaceWith(el('small', '', message)),
          }),
        'primary',
      )
      review.append('Review plan changes')
      box.append(
        el('strong', '', 'Proposed project plan changes'),
        el('p', '', proposal.proposal.summary),
        review,
      )
      feed.append(box)
      icons()
      follow = true
    }
    if (m.questions) ask(m)
    if (m.approval != null) approve(m)
    if (m.ready) {
      t.sessionId = m.ready
      t.caption = 'Codex · ' + t.name
      t.model = m.model
      t.connected = true
      clear()
      if (params.prompt) send(params.prompt)
      else update()
    }
    if (m.error && !t.connected && params.prompt) appendPrompt(params.prompt)
    if (m.error || m.notice) feed.append(el('div', 'chatNotice', m.error || m.notice))
    if (m.finished) {
      clear()
      if (m.finished === 'interrupted') feed.append(el('small', '', 'Stopped'))
      update()
    }
    bottom()
  }
  ws.onclose = () => {
    if (stopped) return
    clear()
    onExit()
  }
  return {
    send,
    focus: () => document.querySelector('#prompt').focus(),
    interrupt: () => {
      if (t.busy && t.connected) post({ type: 'interrupt' })
    },
    stop() {
      stopped = true
      ws.close()
    },
  }
}
