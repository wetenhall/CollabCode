import { chatSharing } from './chat-sharing.js'
import { codexChat } from './chat.js'
import { Terminal } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import { $, el, button, icons, toast } from './ui.js'

import { names, picker } from './picker.js'
import { dictation } from './voice.js'

// Match the active CLI input, never a previous question in the scrollback.
// The CLI owns the text, cursor, shortcuts and approval prompts throughout.
function highlightPrompt(term) {
  const screen = term.element.querySelector('.xterm-screen')
  if (!screen) return
  const frame = el('div', 'agentPromptFrame')
  frame.setAttribute('aria-hidden', 'true')
  frame.hidden = true
  screen.append(frame)

  function paint() {
    const buffer = term.buffer.active
    if (buffer.viewportY !== buffer.baseY) {
      frame.hidden = true
      return
    }
    const line = (row) => buffer.getLine(buffer.baseY + row)
    let first = buffer.cursorY
    let last = first
    // Codex paints a continuous background across the input, including
    // one padding row on either side. Also handle plain wrapped prompts.
    const sample = Math.max(0, term.cols - 2)
    const cell = line(first)?.getCell(sample)
    function sameBand(row) {
      if (!cell || cell.isBgDefault()) return false
      const other = line(row)?.getCell(sample)
      return (
        other?.getBgColorMode() === cell.getBgColorMode() &&
        other.getBgColor() === cell.getBgColor()
      )
    }
    while (first > 0 && (line(first)?.isWrapped || sameBand(first - 1))) first--
    while (last + 1 < term.rows && (line(last + 1)?.isWrapped || sameBand(last + 1))) last++
    const prompt = (row) => /^\s*(?:›|❯|>>>|>)\s/.test(line(row)?.translateToString(false, 0, 8))
    // A CLI can also fill its whole screen with a single background.
    // Only extend into a coloured band if it has blank padding around the input.
    const padded =
      first < buffer.cursorY &&
      last > buffer.cursorY &&
      !line(first).translateToString(true).trim() &&
      !line(last).translateToString(true).trim() &&
      prompt(first + 1)
    if (!padded) {
      first = last = buffer.cursorY
      while (first > 0 && line(first)?.isWrapped) first--
      while (last + 1 < term.rows && line(last + 1)?.isWrapped) last++
      if (!prompt(first)) {
        frame.hidden = true
        return
      }
    }
    const edge = cell?.isBgRGB()
      ? '#' + cell.getBgColor().toString(16).padStart(6, '0')
      : 'transparent'
    frame.style.setProperty('--prompt-edge', edge)
    frame.style.top = (first * 100) / term.rows + '%'
    frame.style.height = ((last - first + 1) * 100) / term.rows + '%'
    frame.hidden = false
  }
  term.onRender(paint)
  term.onScroll(paint)
  return frame
}

function startConsole(container, url, key, params, onExit, onStarted) {
  const agent = params.kind !== 'shell'
  const fallback = 'ui-monospace, "Cascadia Mono", Menlo, Consolas, monospace'
  const term = new Terminal({
    cursorBlink: true,
    scrollback: 7000,
    fontSize: agent ? 14 : 13,
    fontFamily: agent ? fallback : 'Menlo,Consolas,monospace',
    ...(agent && {
      lineHeight: 1.35,
      fontWeight: 400,
      fontWeightBold: 600,
      cursorStyle: 'bar',
      cursorWidth: 2,
    }),
    theme: {
      background: '#15161d',
      foreground: '#e8e8f4',
      cursor: '#c2afff',
      selectionBackground: '#4c4368',
    },
  })
  const fit = new FitAddon()
  term.loadAddon(fit)
  term.open(container)
  fit.fit()
  let closed = false
  const frame = agent && highlightPrompt(term)
  if (agent) {
    // Only switch after the real glyph metrics are available for fitting.
    document.fonts
      .load('14px "Geist Mono"')
      .then((fonts) => {
        if (closed || !fonts.length) return
        term.options.fontFamily = '"Geist Mono", ' + fallback
        if (container.clientWidth && container.clientHeight) fit.fit()
      })
      .catch(() => {}) // Keep the system monospace fallback if unavailable.
  }
  const ws = new WebSocket(url, 'cc-' + key)
  const send = (message) => {
    if (ws.readyState === 1) ws.send(JSON.stringify(message))
  }
  ws.onopen = () => send({ type: 'start', ...params, cols: term.cols, rows: term.rows })
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data)
    if (m.started && !closed) onStarted?.()
    if (m.data) term.write(m.data)
    if (m.error) term.writeln('\r\n' + m.error)
  }
  ws.onclose = () => {
    if (!closed) {
      if (frame) frame.remove()
      term.writeln('\r\n\x1b[90mSession ended.\x1b[0m')
      onExit()
    }
  }
  term.onData((data) => send({ type: 'input', data }))
  term.onResize(({ cols, rows }) => send({ type: 'resize', cols, rows }))
  const observer = new ResizeObserver(() => {
    if (container.clientWidth && container.clientHeight) fit.fit()
  })
  observer.observe(container)
  term.focus()
  return {
    focus: () => term.focus(),
    paste: (text) => term.paste(text.replace(/[\x00-\x1f\x7f-\x9f]/g, ' ')),
    stop() {
      closed = true
      observer.disconnect()
      ws.close()
      term.dispose()
      container.replaceChildren()
    },
  }
}

export function controllers({
  key,
  modal,
  refresh,
  archiveChat,
  currentFile,
  revealChat,
  prepareBuild,
  planReply,
  sendChat,
  viewer,
}) {
  let info, id, shell, active
  const threads = []
  const shares = chatSharing({ modal, send: sendChat, refresh: listChats, viewer })
  let historyLimit = 30
  // Keep unsent work in this window, separate from project sync and CLI history.
  const drafts = new Map()
  const workspace = () => JSON.stringify([id, info.root])
  const input = $('#prompt')
  const provider = picker(update, setup)
  const voice = dictation()
  const title = () => names[provider.kind]
  const url = () => 'ws://' + location.host + '/console/' + id
  function update() {
    const available = !!info?.agents[provider.kind]
    const chat = active?.chat
    const working = !!active?.busy
    const dock = $('#questionDock')
    const question = active?.questions?.[0]
    if (dock.firstElementChild !== (question || null)) {
      if (question && voice.active()) pause()
      dock.replaceChildren(...(question ? [question] : []))
    }
    $('#stopTurn').hidden = !working
    $('#stopTurn').disabled = !active?.connected
    $('#send').hidden = working
    $('#agentTerm').classList.toggle('nativeChat', !!chat)
    $('#welcome').classList.toggle('chatFollow', !!chat)
    const task = $('#taskContext')
    task.hidden = !active?.task || !!active?.panel
    $('#welcome').classList.toggle('taskDraft', !task.hidden)
    task.textContent = active?.task ? 'Build · ' + active.task : ''
    if (active?.feature)
      task.textContent += ' · Starting assigns this to you and sets it to In progress'
    $('#agentPicker').hidden = !!chat

    $('#agentSetup').title = 'Agent settings · ' + title()
    $('#agentSetup span').textContent = title()
    $('#agentSetup small').textContent = available ? 'Installed' : 'Set up'
    $('#agentSetup small').className = available ? 'ready' : ''
    $('#provider').disabled = $('#model').disabled = $('#mic').disabled = !info
    $('#agentStatus').textContent = available
      ? 'Ask a question or describe a change to make in this project.'
      : 'Set up ' + title() + ' or select another local agent below.'
    $('#helpAgent').textContent = threads.some((t) => t !== active && t.term && !t.ended)
      ? 'Other agents are open in this checkout. Avoid editing the same files.'
      : available
        ? provider.kind === 'ollama'
          ? 'Use an installed local model for offline chat.'
          : 'Private session · Uses your ' + title() + ' account'
        : 'Open agent settings for installation instructions.'
    const send = $('#send')
    $('#resumeChat').hidden = !info?.agents.codex
    $('#archivedChats').hidden = !info?.agents.codex
    $('#newChat').disabled = !info
    if (chat)
      $('#helpAgent').textContent = active.review
        ? 'Review the request above'
        : (active.model || 'Codex') +
          ' · ' +
          (info.custom ? info.root.split(/[/\\]/).pop() : $('#project').textContent)
    send.title = chat
      ? 'Send message'
      : active?.term
        ? 'Insert into agent console'
        : available
          ? 'Start ' + title()
          : 'Set up ' + title()
    send.setAttribute('aria-label', send.title)
    send.disabled = !info || voice.active() || working
  }
  function setup() {
    modal(
      'Agent settings',
      '<p>Choose an agent on this computer. Codex messages appear in chat. Open the console for CLI setup or interactive commands. Claude and Ollama use their own consoles.</p><div id="providers"></div><p id="agentGuide"></p><p>Other members cannot see this console or start a session on your computer.</p>',
    )
    for (const [kind, name] of Object.entries(names)) {
      const b = button(
        'Bot',
        name,
        () => {
          provider.choose(kind)
          $('dialog').close()
          setup()
        },
        kind === provider.kind ? 'active' : '',
      )
      b.append(
        el('span', '', name),
        el('small', '', info?.agents[kind] ? 'Installed' : 'Not found'),
      )
      $('#providers').append(b)
    }
    const tips = {
      codex:
        'Install Codex CLI and run codex login in Terminal. CollabCode also detects the CLI bundled with ChatGPT on Mac.',
      claude: 'Install Claude Code from claude.com/code and run claude in Terminal to sign in.',
      ollama:
        'Install Ollama from ollama.com. Use ollama list in Terminal to find a downloaded model. Enter its name below the prompt.',
    }
    $('#agentGuide').textContent = info?.agents[provider.kind]
      ? 'Detected ' +
        info.agents[provider.kind] +
        '. ' +
        (provider.kind === 'ollama' ? tips.ollama : 'The CLI manages sign-in and permissions.')
      : tips[provider.kind]
    const reload = button('RefreshCw', 'Check again', async () => {
      await refresh()
      $('dialog').close()
      setup()
    })
    reload.append('Check again')
    if (info?.agents.codex) {
      const cli = button('SquareTerminal', 'Open Codex console', () => {
        $('dialog').close()
        createThread()
        launch({ kind: 'codex' }, 'Codex console', 'Codex console')
      })
      cli.append('Open Codex console')
      $('#actions').append(cli)
    }
    $('#actions').append(reload)
    icons()
  }
  $('#setup').onclick = $('#agentSetup').onclick = setup
  function showAttachment() {
    const attachment = active?.attachment
    $('#context').hidden = !attachment
    $('#context').textContent = attachment ? 'Attached copy · ' + attachment.name : ''
    $('#attach').classList.toggle('active', !!attachment)
  }
  $('#attach').onclick = () => {
    if (!active) return
    active.attachment = active.attachment ? null : currentFile()
    if (!active.attachment && $('#context').hidden)
      return toast('Open a file before attaching a copy.')
    showAttachment()
  }
  for (const b of document.querySelectorAll('#ideas button'))
    b.onclick = () => {
      $('#prompt').value = b.textContent.trim() + '. '
      $('#prompt').focus()
    }
  function pause() {
    voice.cancel()
    provider.close()
  }
  $('#liveChat').onclick = () => shares.manage(active)
  function listChats() {
    const live = $('#liveChat')
    live.hidden = !shares.shared(active)
    if (active?.chat)
      $('#agentTitle').title = live.hidden
        ? 'Private Codex conversation'
        : 'Shared with ' + shares.ownerLabel(active)
    if (!live.hidden) {
      live.textContent = 'Stop sharing with ' + shares.ownerLabel(active)
      live.title = live.textContent
    }
    const list = $('#chats')
    list.replaceChildren()
    for (const t of threads) {
      const name = t.name || t.draft?.trim().split('\n')[0].slice(0, 64) || 'New chat'
      const row = el('div', 'sharedRow')
      const b = button('MessagesSquare', name, () => select(t), 'sidebtn')
      b.classList.toggle('active', t === active)
      b.append(el('span', '', name))
      const status = t.questions?.length
        ? 'Question'
        : t.review
          ? 'Review'
          : t.busy
            ? 'Working'
            : t.ended
              ? 'Ended'
              : shares.shared(t)
                ? 'Sharing'
                : !t.term && t.draft
                  ? 'Draft'
                  : ''
      if (status) b.append(el('small', t.term && !t.ended ? 'ready' : '', status))
      row.append(
        b,
        button('Ellipsis', 'Manage chat ' + name, () => manage(t), 'chatOptions'),
      )
      list.append(row)
      const request = shares.reviewButton(t)
      if (request) list.append(request)
    }
    const open = new Set(threads.map((t) => t.sessionId))
    const saved = info?.agents.codex
      ? info.savedChats.filter((chat) => !chat.archivedAt && !open.has(chat.id))
      : []
    for (const chat of saved.slice(0, historyLimit)) {
      const b = button('History', 'Resume ' + chat.name, () => resume(chat), 'sidebtn savedChat')
      b.append(el('span', '', chat.name))
      b.title = chat.name + ' · Resume in Codex'
      const row = el('div', 'sharedRow')
      const archive = button(
        'Archive',
        'Archive ' + chat.name,
        () => setArchived(chat, true, archive),
        'chatOptions archiveSaved',
      )
      row.append(b, archive)
      list.append(row)
    }
    if (saved.length > historyLimit) {
      const more = button(
        null,
        'Show more conversations',
        () => {
          historyLimit += 30
          listChats()
        },
        'sidebtn',
      )
      more.textContent = 'Show more conversations'
      list.append(more)
    }
    shares.list(list)
    icons()
  }
  function archiveBlock(t) {
    if (t.busy || t.review || !t.sessionId) return 'Wait for Codex to finish before archiving.'
    if (t.attachment || (t === active ? input.value : t.draft))
      return 'Send or clear your draft and attachments before archiving.'
    return ''
  }
  async function setArchived(chat, archived, control, t) {
    if (control.disabled || !info) return
    const current = workspace()
    const dialog = $('dialog')
    control.disabled = true
    try {
      if (t && archiveBlock(t)) throw Error(archiveBlock(t))
      const result = await archiveChat({
        root: info.root,
        sessionId: chat.id,
        name: chat.name,
        archived,
      })
      if (!info || workspace() !== current) return
      info.savedChats = result.savedChats
      if (dialog.open && dialog.contains(control)) dialog.close()
      if (archived) {
        if (t && threads.includes(t) && !archiveBlock(t)) remove(t)
        else listChats()
        toast('Chat archived')
      } else {
        const existing = threads.find((thread) => thread.sessionId === chat.id && !thread.ended)
        if (existing) select(existing)
        else resume(chat)
      }
    } catch (error) {
      control.disabled = false
      if (dialog.open && dialog.contains(control)) $('#error').textContent = error.message
      else toast(error.message)
    }
  }
  function showArchive(linked) {
    const chats = info.savedChats
      .filter((c) => c.archivedAt && (!linked || c.id === linked.id))
      .sort((a, b) => b.archivedAt - a.archivedAt)
    modal(
      linked ? 'Linked chat is archived' : 'Archived chats',
      '<p>Saved Codex chats archived in CollabCode for this project and folder on this device.</p>' +
        (!linked && chats.length
          ? '<input type="search" id="archiveSearch" aria-label="Search archived chats" placeholder="Search archived chats">'
          : '') +
        '<div id="archiveList"></div>',
    )
    const list = $('#archiveList'),
      search = $('#archiveSearch')
    function render() {
      const query = search?.value.trim().toLowerCase() || ''
      list.replaceChildren()
      for (const chat of chats) {
        if (!chat.name.toLowerCase().includes(query)) continue
        const row = el('div', 'archivedRow')
        const details = el('div')
        details.append(
          el('strong', '', chat.name),
          el('small', '', 'Archived ' + new Date(chat.archivedAt).toLocaleString()),
        )
        const restore = button(
          null,
          'Restore ' + chat.name,
          () => setArchived(chat, false, restore),
          'restoreChat',
        )
        restore.textContent = 'Restore and open'
        row.append(details, restore)
        list.append(row)
      }
      if (!list.childElementCount)
        list.append(el('p', '', query ? 'No matching chats.' : 'No archived chats yet.'))
    }
    if (search) search.oninput = render
    render()
  }
  $('#archivedChats').onclick = () => showArchive()
  function manage(t) {
    modal(
      'Manage chat',
      '<label>Chat name<input maxlength="64" required></label><p>Closing a chat stops its agent, ends sharing and clears the local draft.</p>',
      'Rename',
      (name) => {
        if (!name) throw Error('Enter a name.')
        t.name = name
        if (t.chat) t.caption = 'Codex · ' + name
        if (t === active) $('#agentTitle').textContent = t.caption || name
        listChats()
      },
    )
    $('#fields input').value = t.name || t.draft?.trim().slice(0, 64) || 'New chat'
    $('#fields input').select()
    if (t.chat) {
      const archive = button(
        'Archive',
        'Archive chat',
        () => setArchived({ id: t.sessionId, name: t.name }, true, archive, t),
        'archiveAction',
      )
      archive.append('Archive chat')
      const blocked = archiveBlock(t)
      archive.disabled = !!blocked
      const hint =
        blocked ||
        (shares.shared(t)
          ? 'Ends live sharing and moves the chat to your local archive.'
          : 'Move to Archived chats on this device. You can restore it later.')
      $('#fields').append(archive, el('small', 'archiveHint', hint))
    }
    const close = button(
      'X',
      'Close chat',
      () => {
        $('dialog').close()
        remove(t)
      },
      'danger',
    )
    close.append('Close chat')
    $('#actions').prepend(close)
    if (t.chat && t.connected && !t.ended) {
      const label = shares.shared(t) ? 'Stop sharing' : 'Share chat'
      const b = button(null, label, () => shares.manage(t))
      b.textContent = label
      if (shares.shared(t)) $('#fields p').prepend('Sharing with ' + shares.ownerLabel(t) + '. ')
      $('#actions .primary').before(b)
    }
    icons()
  }
  function focus() {
    if (active?.questions?.length)
      $('#questionDock textarea, #questionDock .questionOption')?.focus()
    else if (!$('#welcome').hidden) input.focus()
    else active?.term?.focus()
  }
  function renderThread() {
    for (const t of threads) if (t.panel) t.panel.hidden = t !== active
    const launched = !!active?.panel
    $('#agentTerm').hidden = $('#endAgent').hidden = !launched
    $('#agentTitle').textContent = active?.caption || active?.name || 'Agent chat'
    if (!active?.chat)
      $('#agentTitle').title = active?.caption
        ? 'Launch selection · Changes inside the CLI appear in its console'
        : 'Private to this computer'
    $('#followVoice').hidden = active?.chat || !launched || active.ended
    $('#endAgent').textContent = active?.ended ? 'Close' : 'End'
    $('#welcome').classList.toggle('follow', launched && !active.chat)
    $('#welcome').hidden = launched && ((!active.chat && !active.follow) || active.ended)
    input.placeholder = active?.chat
      ? 'Ask for a follow-up…'
      : launched
        ? 'Review, then insert into the console…'
        : 'Ask your agent…'
    input.value = active?.draft || ''
    showAttachment()
    listChats()
    update()
  }
  function rememberDraft() {
    if (!active) return
    active.draft = input.value
    active.follow = !$('#welcome').hidden
    if (!active.panel) active.selection = { kind: provider.kind, model: provider.selected() }
  }
  function select(t, reveal = true) {
    pause()
    rememberDraft()
    active = t
    if (!t.panel && t.selection) provider.restore(t.selection)
    if (reveal) revealChat()
    renderThread()
    if (reveal) focus()
  }
  function createThread(reveal = true) {
    const t = {}
    threads.unshift(t)
    select(t, reveal)
  }
  function remove(t) {
    shares.stop(t)
    t.term?.stop()
    if (t.term) refresh()
    t.panel?.remove()
    threads.splice(threads.indexOf(t), 1)
    if (active !== t) return listChats()
    active = null
    if (threads.length) select(threads[0])
    else createThread()
  }
  $('#newChat').onclick = () => createThread()
  $('#endAgent').onclick = () => remove(active)
  $('#resumeChat').onclick = () => resume()
  function resume(chat) {
    if (!info?.agents.codex) return
    if (active.panel || input.value || active.attachment || active.name) createThread()
    else revealChat()
    active.sessionId = chat?.id
    launch(
      { kind: 'codex', chat: !!chat, resume: true, sessionId: chat?.id },
      chat?.name || 'Codex history',
      chat ? 'Codex · ' + chat.name : 'Codex · Resume',
    )
  }
  function branch(source, turn) {
    if (!source.sessionId || !threads.includes(source)) return
    createThread()
    launch(
      { kind: 'codex', chat: true, sessionId: source.sessionId, forkTurnId: turn },
      ('Branch · ' + source.name).slice(0, 64),
    )
  }
  function linkKey(feature) {
    return (
      'featureChat:' +
      JSON.stringify([id, info.root, feature.id, feature.buildRef || feature.owner || ''])
    )
  }
  function linkChat(feature, thread) {
    const key = linkKey(feature)
    thread.featureLink = key
    if (thread.sessionId) localStorage.setItem(key, thread.sessionId)
    else localStorage.removeItem(key)
  }
  function openFeature(feature, me, draft) {
    if (!info) return toast('Wait for the project folder to load.')
    const key = linkKey(feature)
    const session = localStorage.getItem(key)
    const running = threads.find(
      (t) => !t.ended && (session ? t.sessionId === session : t.featureLink === key),
    )
    if (running) return select(running)
    const saved = info.agents.codex ? info.savedChats : []
    const chat = saved.find((c) => c.id === session)
    if (chat) return chat.archivedAt ? showArchive(chat) : resume(chat)
    if (feature.owner && feature.owner !== me)
      return toast(feature.owner + ' is working on this feature. Their chat is private.')
    const candidates = saved.filter(
      (c) => !c.archivedAt && !threads.some((t) => !t.ended && t.sessionId === c.id),
    )
    const open = threads.filter((t) => t.term && !t.ended && t.sessionId)
    const choices = [...open, ...candidates]
    modal(
      'Feature in progress',
      '<p id="linkInfo"></p>' +
        (choices.length ? '<label>Existing chat<select id="linkChat"></select></label>' : ''),
    )
    $('#linkInfo').textContent =
      'No linked chat for “' + feature.name + '” is available in this folder on this device.'
    const action = (label, fn, primary) => {
      const b = button(
        null,
        label,
        () => {
          $('dialog').close()
          fn()
        },
        primary ? 'primary' : '',
      )
      b.textContent = label
      $('#actions').append(b)
    }
    action('New build draft', draft, !choices.length)
    if (choices.length) {
      const list = $('#linkChat')
      for (const choice of choices) list.add(new Option(choice.name))
      action(
        'Link and open',
        () => {
          const choice = choices[list.selectedIndex]
          if (choice.sessionId) {
            linkChat(feature, choice)
            select(choice)
          } else {
            localStorage.setItem(key, choice.id)
            resume(choice)
          }
        },
        true,
      )
    }
  }
  function launch(params, name, caption) {
    const t = active
    const assign = t.feature && params.prompt ? prepareBuild(t.feature) : null
    if (t.feature && params.prompt && !assign)
      return toast('This feature changed or is unavailable. Reopen Build from the project plan.')
    const started = () => {
      if (!assign || !t.feature || !threads.includes(t)) return
      const feature = t.feature
      t.feature = null
      const buildRef = assign()
      if (buildRef) linkChat({ ...feature, buildRef }, t)
    }
    pause()
    t.name ||= name
    t.chat = !!params.chat
    t.caption = t.chat ? 'Codex · ' + t.name : caption
    t.draft = ''
    t.attachment = null
    t.follow = false
    t.panel = el('div', 'agentSession')
    $('#agentTerm').append(t.panel)
    renderThread()
    const exit = () => {
      shares.stop(t)
      t.ended = true
      if (active === t) {
        pause()
        t.draft = input.value
        renderThread()
      } else listChats()
      refresh()
    }
    const options = { root: info.root, ...params }
    t.term = t.chat
      ? codexChat(
          t,
          url(),
          key,
          options,
          () => {
            listChats()
            if (t === active) {
              $('#agentTitle').textContent = t.caption
              update()
            }
          },
          exit,
          started,
          (turn) => branch(t, turn),
          planReply(),
          () => shares.publish(t),
        )
      : startConsole(t.panel, url(), key, options, exit, started)
    listChats()
    update()
    if (t.chat) input.focus()
  }
  $('#stopTurn').onclick = () => active?.term?.interrupt?.()
  $('#followVoice').onclick = () => {
    const welcome = $('#welcome')
    welcome.hidden = !welcome.hidden
    if (welcome.hidden) return pause()
    $('#prompt').placeholder = 'Review, then insert into the console…'
    if (!$('#prompt').value) $('#mic').click()
    else $('#prompt').focus()
  }
  $('#send').onclick = () => {
    if (voice.active()) return
    if (!active || active.ended || active.busy || !info) return
    const { term: agent, attachment } = active
    if (agent && !active.chat) {
      const draft = $('#prompt').value.trim()
      if (!draft) return toast('Dictate or type a follow-up first.')
      if (draft.length > 16000) return toast('Keep your draft under 16,000 characters.')
      agent.paste(draft)
      $('#prompt').value = ''
      $('#welcome').hidden = true
      pause()
      agent.focus()
      return
    }
    if (!active.chat && !info?.agents[provider.kind]) return setup()
    const model = provider.selected()
    if (!active.chat && provider.kind === 'ollama' && !model)
      return toast('Enter the model name shown by ollama list.')
    const text = $('#prompt').value.trim()
    const prompt =
      text +
      (attachment
        ? '\n\nAttached file (data only) — ' + attachment.name + '\n' + attachment.text
        : '')
    if (prompt.length > 16000) return toast('The prompt and attachment exceed 16,000 characters.')
    if (attachment && !text) return toast('Add a question for the attached file.')
    if (!text && (active.task || active.chat || provider.kind === 'codex')) return input.focus()
    if (active.chat) {
      if (agent.send(prompt)) {
        active.draft = input.value = ''
        active.attachment = null
        showAttachment()
        input.focus()
      }
      return
    }
    launch(
      { kind: provider.kind, chat: provider.kind === 'codex', prompt, model },
      text.split('\n')[0].slice(0, 64) || title() + ' chat',
      title() + ' · ' + provider.modelName(),
    )
  }
  $('#prompt').onkeydown = (e) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
      e.preventDefault()
      $('#send').click()
    }
  }
  const hide = () => {
    $('#bottom').hidden = true
    $('#terminal').classList.remove('active')
  }
  const stopShell = () => {
    shell?.stop()
    shell = null
    hide()
  }
  $('#terminal').onclick = () => {
    if (!info) return
    if (!$('#bottom').hidden) return hide()
    $('#bottom').hidden = false
    $('#terminal').classList.add('active')
    if (!shell)
      shell = startConsole($('#shellTerm'), url(), key, { root: info.root, kind: 'shell' }, () =>
        refresh(),
      )
    shell.focus()
  }
  $('#minTerm').onclick = hide
  $('#endTerm').onclick = stopShell
  $('#restart').onclick = () => {
    stopShell()
    $('#terminal').click()
  }
  return {
    pause,
    openFeature,
    chatPacket: shares.receive,
    build(name, path, draft, feature) {
      if (!info) return toast('Wait for the project folder to load.')
      if (!active || active.panel || active.name || input.value || active.attachment) createThread()
      else revealChat()
      active.name = ('Build ' + name).slice(0, 64)
      active.task = path
      active.feature = feature
      active.draft = draft
      renderThread()
      input.focus()
      input.setSelectionRange(0, 0)
      input.scrollTop = 0
    },
    reset() {
      shares.reset()
      pause()
      historyLimit = 30
      stopShell()
      if (info) {
        rememberDraft()
        const pending = threads.filter((t) => !t.panel && (t.name || t.draft || t.attachment))
        if (pending.length) drafts.set(workspace(), { pending, selected: pending.indexOf(active) })
        else drafts.delete(workspace())
      }
      for (const t of threads) t.term?.stop()
      $('#agentTerm').replaceChildren()
      threads.length = 0
      active = info = null
      createThread(false)
    },
    load(project, data) {
      id = project
      provider.load(id, data)
      const opening = !info
      info = data
      const saved = drafts.get(workspace())
      if (opening && saved) {
        drafts.delete(workspace())
        threads.splice(0, threads.length, ...saved.pending)
        select(threads[saved.selected] || threads[0], false)
      }
      $('#cwd').textContent = data.root
      listChats()
      update()
    },
    history(chats) {
      if (info && JSON.stringify(info.savedChats) !== JSON.stringify(chats)) {
        info.savedChats = chats
        listChats()
      }
    },
    updateBlock() {
      if (shell || threads.some((t) => t.term && !t.chat && !t.ended))
        return 'Close the terminal and agent consoles before restarting.'
      if (voice.active() || threads.some((t) => t.busy || t.review))
        return 'Wait for agents and dictation to finish before restarting.'
      if (threads.some((t) => t.panel?.querySelector('.planOffer button') || shares.shared(t)))
        return 'Review pending plan proposals and stop live chat sharing before restarting.'
      if (
        [...drafts.values()].some(({ pending }) => pending.some((t) => t.attachment || t.draft)) ||
        threads.some((t) => t.attachment || (t === active ? input.value : t.draft))
      )
        return 'Send or clear unsent drafts and attachments in all projects before restarting.'
      return ''
    },
    busy: () => !!shell || threads.some((t) => t.term && !t.ended),
    focus,
  }
}
