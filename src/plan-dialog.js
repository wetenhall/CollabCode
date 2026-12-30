import { $, button, el, toast } from './ui.js'
import { questionCard } from './chat-questions.js'
import { planSnapshot, reviewPlan } from './plan-changes.js'

function requestPlan(project, key, root, text, signal, panel) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket('ws://' + location.host + '/console/' + project, 'cc-' + key)
    let result
    const send = (data) => ws.send(JSON.stringify({ ...data, root }))
    const stop = () => {
      ws.close()
      reject(Error('Planning stopped.'))
    }
    const timer = setTimeout(() => {
      reject(Error('Planning timed out. Try a smaller request.'))
      ws.close()
    }, 240000)
    signal.addEventListener('abort', stop)
    ws.onopen = () => send({ type: 'start', kind: 'codex', chat: true, planning: true })
    ws.onmessage = (e) => {
      const m = JSON.parse(e.data)
      if (m.ready) send({ type: 'prompt', text })
      if (signal.aborted) return
      if (m.questions)
        panel.append(
          questionCard(m, (response) => {
            if (ws.readyState !== 1 || signal.aborted) return false
            send(response)
            return true
          }),
        )
      if (m.done && m.text) result = m.text
      if (m.error || m.finished) {
        ws.close()
        if (m.error || m.finished !== 'completed')
          return reject(Error(m.error || m.notice || 'Planning stopped.'))
        try {
          resolve(JSON.parse(result))
        } catch {
          reject(Error('Codex did not return a structured plan. Retry or update Codex.'))
        }
      }
    }
    ws.onclose = () => {
      clearTimeout(timer)
      signal.removeEventListener('abort', stop)
      reject(Error('Codex disconnected. Check your sign-in and try again.'))
    }
  })
}

export function planDialog({ doc, project, modal, planner, members, reply, task, direct, reveal }) {
  const workspace = planner.workspace()
  if (!workspace?.agents.codex) return toast('Install and sign in to Codex to use Plan with AI.')
  const dialog = $('dialog')
  modal('Plan with AI', '<div id="proposal"></div>')
  const panel = $('#proposal'),
    actions = $('#actions')
  let controller, previous
  dialog.addEventListener('close', () => controller?.abort(), { once: true })
  const current = () => dialog.open && panel.isConnected
  const reset = () => {
    panel.replaceChildren()
    actions.replaceChildren()
    $('#error').textContent = ''
  }
  function action(label, fn, cls) {
    const b = button(null, label, fn, cls)
    b.textContent = label
    actions.append(b)
    return b
  }
  function validate() {
    if (
      !current() ||
      !planner.canEdit() ||
      planner.workspace()?.root !== workspace.root ||
      doc.isDestroyed
    )
      throw Error(
        'Check your editor access, connection and project folder, then reopen Plan with AI.',
      )
  }
  function compose(request = '', error = '') {
    reset()
    const hint = el(
      'p',
      '',
      'Codex can read the selected folder, project description, plan and member names. Only approved changes go into the shared plan.',
    )
    const folder = el('small', 'plannerFolder', workspace.root)
    const label = el(
      'label',
      '',
      previous ? 'What should change in the proposal?' : 'What would you like to plan?',
    )
    const input = el('textarea')
    input.id = 'planRequest'
    input.rows = 4
    input.maxLength = 4000
    input.value = request
    input.placeholder = 'Describe the outcome or ask for a change to an existing phase…'
    label.append(input)
    panel.append(hint, folder, label)
    if (reply) {
      const quote = el('details')
      quote.append(el('summary', '', 'Included Codex reply'), el('div', 'planQuote', reply))
      panel.append(quote)
    }
    if (!previous && !reply) {
      const file = el('input')
      file.type = 'file'
      file.hidden = true
      file.accept = '.json,application/json'
      const choose = button(null, 'Review saved proposal', () => file.click(), 'importProposal')
      choose.textContent = 'Review saved proposal…'
      file.onchange = async () => {
        const selected = file.files[0]
        if (!selected) return
        try {
          validate()
          if (selected.size > 128000) throw Error('Choose a smaller plan proposal.')
          const base = planSnapshot(doc)
          const proposal = JSON.parse(await selected.text())
          if (!file.isConnected) return
          validate()
          const review = reviewPlan(base, proposal, members())
          previous = { base, proposal, request: proposal.summary }
          show(review, proposal.summary)
          panel.prepend(
            el(
              'p',
              '',
              'From ' + selected.name + '. Verify each target against your current plan.',
            ),
          )
        } catch (e) {
          if (current())
            $('#error').textContent =
              e instanceof SyntaxError ? 'Choose a valid JSON proposal.' : e.message
          file.value = ''
        }
      }
      panel.append(choose, file)
    }
    if (previous) panel.append(el('p', '', previous.proposal.summary))
    $('#error').textContent = error
    action('Cancel', () => dialog.close())
    action(
      'Generate proposal',
      async () => {
        const userRequest = input.value.trim()
        if (!userRequest) return ($('#error').textContent = 'Describe the changes you want.')
        try {
          validate()
          const base = planSnapshot(doc)
          const team = members()
          const context = {
            request: userRequest,
            ...base.context,
            members: team.map((m) => m.name),
            me: team[0]?.name,
            ...(reply ? { quotedReply: reply, task } : {}),
            ...(previous?.base.current()
              ? { revisionOf: previous.proposal, originalRequest: previous.request }
              : {}),
          }
          const text = JSON.stringify(context)
          if (text.length > 64000)
            throw Error(
              'The planning context is too long. Try a shorter request or start from the sidebar.',
            )
          reset()
          panel.append(el('p', 'planningBusy', 'Preparing a proposal with Codex…'))
          action('Stop', () => controller.abort())
          controller = new AbortController()
          const proposal = await requestPlan(
            project,
            planner.key,
            workspace.root,
            text,
            controller.signal,
            panel,
          )
          validate()
          if (controller.signal.aborted) throw Error('Planning stopped.')
          const review = reviewPlan(base, proposal, team)
          previous = { base, proposal, request: userRequest }
          show(review, userRequest)
        } catch (err) {
          if (current()) compose(userRequest, err.message)
        }
      },
      'primary',
    )
    if (!request && !previous)
      input.value = reply
        ? 'Propose plan updates supported by this reply. Suggest In review for finished work or Blocked for blockers.'
        : doc.getArray('plan').length
          ? 'Review our plan against the project description and code. Propose any missing features and organise the work into phases.'
          : 'Use the project description and code to plan phases, features and subfeatures in build order.'
    input.focus()
    input.select()
  }
  function show(review, request) {
    reset()
    const count = review.rows.length
    panel.append(
      el(
        'strong',
        '',
        count ? count + ' proposed change' + (count === 1 ? '' : 's') : 'No changes proposed',
      ),
      el('p', '', review.summary),
    )
    const list = el('div', 'proposalList')
    for (const row of review.rows) {
      const line = el('div', row.risk ? 'planRisk' : '')
      line.append(el('small', '', row.label), el('strong', '', row.path))
      if (row.detail) line.append(el('div', '', row.detail))
      for (const child of row.children || []) line.append(el('div', '', '− ' + child))
      list.append(line)
    }
    panel.append(list)
    const confirm = el('input')
    if (review.risky) {
      confirm.type = 'checkbox'
      const label = el('label', 'planConfirm')
      label.append(
        confirm,
        'I confirm the highlighted removals, cleared descriptions or completed work.',
      )
      panel.append(label)
    }
    action('Discard', () => {
      direct?.done('Proposal discarded')
      dialog.close()
    })
    action('Revise', () => {
      if (!previous.base.current()) previous = null
      compose(previous ? '' : request)
    })
    if (!count) return
    const approve = action(
      'Approve changes',
      () => {
        try {
          validate()
          const ids = review.apply(confirm.checked)
          approve.disabled = true
          dialog.close()
          direct?.done('Plan updated')
          reveal(ids)
          toast('Project plan updated.')
        } catch (err) {
          $('#error').textContent = err.message
          if (!previous.base.current()) approve.disabled = true
        }
      },
      'primary',
    )
    if (review.risky) {
      approve.disabled = true
      confirm.onchange = () => (approve.disabled = !confirm.checked)
    }
  }
  if (direct) {
    try {
      validate()
      const base = planSnapshot(doc)
      if (direct.baseline !== base.initial)
        throw Error('This plan has changed. Ask Codex to read it again and propose a fresh update.')
      const review = reviewPlan(base, direct.proposal, members())
      const request = direct.proposal.summary
      previous = { base, proposal: direct.proposal, request }
      show(review, request)
    } catch (e) {
      $('#error').textContent = e.message
      action('Close', () => dialog.close())
    }
  } else compose()
}
