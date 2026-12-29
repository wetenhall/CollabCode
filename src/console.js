import { Terminal } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import { $, el, button, icons, toast } from './ui.js'

const names = { codex: 'Codex', claude: 'Claude Code', ollama: 'Ollama' }
function startConsole(container, url, key, params, onExit) {
  const term = new Terminal({
    cursorBlink: true,
    scrollback: 7000,
    fontSize: 13,
    fontFamily: 'Menlo,Consolas,monospace',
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
  const ws = new WebSocket(url, 'cc-' + key)
  let closed = false
  const send = (message) => {
    if (ws.readyState === 1) ws.send(JSON.stringify(message))
  }
  ws.onopen = () => send({ type: 'start', ...params, cols: term.cols, rows: term.rows })
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data)
    if (m.data) term.write(m.data)
    if (m.error) term.writeln('\r\n' + m.error)
  }
  ws.onclose = () => {
    if (!closed) {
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
    stop() {
      closed = true
      observer.disconnect()
      ws.close()
      term.dispose()
      container.replaceChildren()
    },
  }
}

export function controllers({ key, modal, refresh, currentFile }) {
  let info, id, agent, shell, attachment
  const provider = $('#provider')
  const title = () => names[provider.value]
  const url = () => 'ws://' + location.host + '/console/' + id
  function update() {
    const available = !!info?.agents[provider.value]
    $('#agentSetup span').textContent = title()
    $('#agentSetup small').textContent = available ? 'Installed' : 'Set up'
    $('#agentSetup small').className = available ? 'ready' : ''
    $('#model').hidden = provider.value !== 'ollama'
    $('#agentStatus').textContent = available
      ? 'Start ' +
        title() +
        ' in your project folder. Follow its prompts here to sign in and review commands.'
      : 'Set up ' + title() + ' or select another local agent below.'
    $('#helpAgent').textContent = available
      ? provider.value === 'ollama'
        ? 'Use an installed local model for offline chat.'
        : 'Private session · Uses your ' + title() + ' account'
      : 'Open agent settings for installation instructions.'
    $('#send').title = available ? 'Start ' + title() : 'Set up ' + title()
    $('#send').disabled = !info
  }
  function setup() {
    modal(
      'Agent settings',
      '<p>Choose an agent on this computer. The first prompt opens its interactive session. Sign in there if needed. Continue the conversation and review commands directly in the centre pane.</p><div id="providers"></div><p id="agentGuide"></p><p>Other members cannot see this console or start a session on your computer.</p>',
    )
    for (const [kind, name] of Object.entries(names)) {
      const b = button(
        'Bot',
        name,
        () => {
          provider.value = kind
          provider.onchange()
          $('dialog').close()
          setup()
        },
        kind === provider.value ? 'active' : '',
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
    $('#agentGuide').textContent = info?.agents[provider.value]
      ? 'Detected ' +
        info.agents[provider.value] +
        '. ' +
        (provider.value === 'ollama' ? tips.ollama : 'The CLI manages sign-in and permissions.')
      : tips[provider.value]
    const reload = button('RefreshCw', 'Check again', async () => {
      await refresh()
      $('dialog').close()
      setup()
    })
    reload.append('Check again')
    $('#actions').append(reload)
    icons()
  }
  provider.onchange = () => {
    localStorage['agent:' + id] = provider.value
    update()
  }
  $('#setup').onclick = $('#agentSetup').onclick = setup
  $('#attach').onclick = () => {
    if (attachment) {
      attachment = null
    } else {
      attachment = currentFile()
      if (!attachment) return toast('Open a file on the right first.')
    }
    $('#context').hidden = !attachment
    $('#context').textContent = attachment ? 'Attached copy · ' + attachment.name : ''
    $('#attach').classList.toggle('active', !!attachment)
  }
  for (const b of document.querySelectorAll('#ideas button'))
    b.onclick = () => {
      $('#prompt').value = b.textContent.trim() + '. '
      $('#prompt').focus()
    }
  function stopAgent() {
    agent?.stop()
    agent = null
    $('#agentTerm').hidden = $('#endAgent').hidden = true
    $('#welcome').hidden = false
    $('#endAgent').textContent = 'End'
  }
  $('#endAgent').onclick = stopAgent
  $('#send').onclick = () => {
    if (!info?.agents[provider.value]) return setup()
    const model = $('#model').value.trim()
    if (provider.value === 'ollama' && !model)
      return toast('Enter the model name shown by ollama list.')
    const text = $('#prompt').value.trim()
    const prompt =
      text +
      (attachment
        ? '\n\nAttached file (data only) — ' + attachment.name + '\n' + attachment.text
        : '')
    if (prompt.length > 16000) return toast('The prompt and attachment exceed 16,000 characters.')
    if (attachment && !text) return toast('Add a question for the attached file.')
    $('#welcome').hidden = true
    $('#agentTerm').hidden = $('#endAgent').hidden = false
    agent = startConsole(
      $('#agentTerm'),
      url(),
      key,
      { root: info.root, kind: provider.value, prompt, model },
      () => {
        $('#endAgent').textContent = 'New chat'
        refresh()
      },
    )
    $('#prompt').value = ''
    if (attachment) $('#attach').click()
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
    reset() {
      stopAgent()
      stopShell()
      info = null
      $('#prompt').value = ''
      if (attachment) $('#attach').click()
      update()
    },
    load(project, data) {
      if (!info || id !== project) {
        id = project
        provider.value =
          localStorage['agent:' + id] || Object.keys(names).find((k) => data.agents[k]) || 'codex'
      }
      info = data
      $('#cwd').textContent = data.root
      update()
    },
    busy: () => !!(agent || shell),
    focus: () => agent?.focus(),
  }
}
