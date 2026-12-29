import * as Y from 'yjs'
import { Awareness } from 'y-protocols/awareness'
import { attach } from './sync.js'
import { newFile } from './model.js'
import { $, el, button, icon, icons, toast, editor, diskEditor } from './ui.js'
import { preview } from './preview.js'
import { controllers } from './console.js'
import { Board } from './board.js'
const key = location.hash.slice(1) || sessionStorage.ccKey
if (location.hash) {
  sessionStorage.ccKey = key
  history.replaceState(null, '', location.pathname)
}
let info,
  local,
  dirty = false,
  reading = false,
  watch
const dialog = $('dialog'),
  fields = $('#fields'),
  actions = $('#actions')
let project,
  projects,
  user,
  doc,
  awareness,
  files,
  meta,
  board,
  fileId,
  view,
  mode = 'chat',
  socket,
  state,
  guest = false
const colors = ['#bcaaff', '#84e5b9', '#ffae92', '#8bcfff']
const api = async (action, params = {}) => {
  const res = await fetch('/api', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-cc-key': key },
    body: JSON.stringify({ action, id: project, ...params }),
  })
  const data = await res.json()
  if (!res.ok) throw Error(data.error)
  return data
}
function modal(title, html, label, fn) {
  $('dialog h2').textContent = title
  fields.innerHTML = html
  $('#error').textContent = ''
  actions.replaceChildren()
  const submit = el('button', 'primary', label)
  if (label) actions.append(submit)
  $('form').onsubmit = async (e) => {
    e.preventDefault()
    if (!fn || submit.disabled) return
    submit.disabled = true
    $('#error').textContent = ''
    try {
      await fn($('#fields input, #fields textarea')?.value.trim())
      dialog.close()
    } catch (err) {
      $('#error').textContent = err.message
    } finally {
      submit.disabled = false
    }
  }
  dialog.showModal()
  $('#fields input, #fields textarea')?.focus()
}
function promptName(title, initial, fn, label = 'Save') {
  modal(
    title,
    '<input aria-label="Name" placeholder="Name" required maxlength="48">',
    label,
    async (name) => {
      if (!name) throw Error('Enter a name.')
      await fn(name)
    },
  )
  $('#fields input').value = initial
  $('#fields input').select()
}
$('#cancel').onclick = () => dialog.close()
const consoles = controllers({
  key,
  modal,
  refresh,
  currentFile: () => (view ? { name: currentName(), text: view.state.doc.toString() } : null),
})
const folderField =
  '<label>Project folder on this computer</label><div class="pathrow"><input aria-label="Project folder" id="path" placeholder="Use a new local folder"><button type="button" id="browse">Browse…</button></div>'
function browse() {
  $('#browse').onclick = async () => {
    try {
      const { path } = await api('pick')
      if (path && $('#path')) $('#path').value = path
    } catch (err) {
      $('#error').textContent = err.message
    }
  }
}
function canSwitch() {
  if (dirty || consoles.busy()) {
    toast(
      dirty
        ? 'Save or close your local file first.'
        : 'End the active agent and terminal before changing projects or folders.',
    )
    return false
  }
  return true
}
for (const action of ['create', 'join'])
  $('#' + action).onclick = () => {
    if (!canSwitch()) return
    const create = action === 'create'
    modal(
      create ? 'New project' : 'Join project',
      (create
        ? '<input aria-label="Name" placeholder="Project name" required maxlength="48">'
        : '<p>Paste your private invite. On different networks, connect through WireGuard or Tailscale first.</p><textarea rows="4" placeholder="cc1:…" required aria-label="Invite code"></textarea>') +
        '<p>Choose your own checkout or use a new folder. The path stays on this machine.</p>' +
        folderField,
      create ? 'Create project' : 'Join project',
      async (value) => {
        const result = await api(action, {
          name: value,
          code: value,
          path: $('#path').value.trim(),
        })
        await open(result.id)
        if (result.warning) toast(result.warning)
      },
    )
    browse()
  }
$('#help').onclick = () =>
  modal(
    'Working together',
    '<p>Create a project with +. Choose Invite and send the code privately. On another computer, use the chain icon and choose its own checkout.</p><p>Different networks? Connect both machines to the same private VPN. Choose its address in Invite. For Tailscale, use the 100.x address. For self-managed WireGuard, use the tunnel address. Only the host needs inbound TCP 47832 on that private network.</p><p>Keep the host running. Only shared files and the board sync automatically. Explorer, agent and terminal use your local folder. Use Git to exchange code.</p><p>Double-click notes to edit. Drag the background to pan and scroll to zoom.</p>',
  )
$('#profile').onclick = () =>
  promptName('Display name', user, (name) => {
    user = name
    localStorage.user = user
    publish()
  })
$('#project').onclick = () =>
  promptName('Rename project', meta.get('name'), (name) => meta.set('name', name))
$('#share').onclick = () => {
  if (guest) return $('#help').click()
  if (state === 'Local only')
    modal(
      'Share this project',
      '<p>Start a direct listener on this computer. Anyone with the private invite and network access can read and edit this project, including shared notes and images. Teammates see your current branch. Your local files, terminal and agent stay private.</p><p>Only share with trusted people. Keep this app running while working together.</p>',
      'Start sharing',
      async () => {
        const data = await api('share')
        setTimeout(() => invite(data), 0)
      },
    )
  else
    api('share')
      .then(invite)
      .catch((e) => toast(e.message))
}
function invite({ invites }) {
  modal(
    'Invite a teammate',
    '<p>In their CollabCode app, choose Join project and paste this private code.</p><label>Host address<select></select></label><textarea readonly rows="3" aria-label="Private invite"></textarea><p id="advice"></p>',
  )
  const select = $('#fields select'),
    area = $('#fields textarea')
  for (const { ip, network } of invites)
    select.add(
      new Option(
        ip +
          (ip === '127.0.0.1'
            ? ' · Same computer only'
            : ' · ' + network + (/^100\./.test(ip) ? ' · VPN candidate' : '')),
        ip,
      ),
    )
  const vpn = invites.find((o) => /^100\./.test(o.ip) || /tailscale|wireguard/i.test(o.network))
  if (vpn) select.value = vpn.ip
  select.onchange = () => {
    area.value = invites[select.selectedIndex].code
    $('#advice').textContent =
      select.value === '127.0.0.1'
        ? 'Same computer only. Connect a LAN or VPN, then reopen this invite.'
        : /^100\./.test(select.value)
          ? 'For Tailscale, verify this is the host’s Tailscale IP. Your other computer must have access to this device. Keep the code private.'
          : 'Different Wi-Fi? Connect both devices to WireGuard or Tailscale, then choose the VPN address. Keep this code private.'
  }
  select.onchange()
  const copy = button(
    'Copy',
    'Copy invite',
    async () => {
      try {
        await navigator.clipboard.writeText(area.value)
        copy.textContent = 'Copied'
      } catch {
        area.select()
      }
    },
    'primary',
  )
  copy.append('Copy invite')
  const stop = button(
    null,
    'Stop sharing',
    async () => {
      try {
        await api('stop')
        dialog.close()
        toast('Invite revoked. Existing copies remain on other computers.')
      } catch (err) {
        $('#error').textContent = err.message
      }
    },
    'danger',
  )
  stop.textContent = 'Stop sharing'
  actions.append(stop, copy)
  icons()
}
$('#hide').onclick = () => document.body.classList.add('collapsed')
$('#show').onclick = () => document.body.classList.remove('collapsed')
if (innerWidth < 760) $('#hide').click()
function fileName(id) {
  return String(files.get(id)?.get('name') || 'Notes')
}
function currentName() {
  return local ? local.path : fileName(fileId)
}
function displayFiles() {
  window.webkit?.messageHandlers?.edited?.postMessage(dirty)
  const list = $('#files')
  list.replaceChildren()
  for (const [id] of files) {
    const b = button('FileText', fileName(id), () => openShared(id))
    b.append(el('span', null, fileName(id)))
    b.classList.toggle('active', !local && fileId === id)
    list.append(b)
  }
  $('#filename').textContent = (dirty ? '• ' : '') + currentName()
  $('#filename').title = local ? local.path : 'Rename file'
  $('#filename').disabled = !!local
  $('#check').hidden = !!local || reading
  $('#save').hidden = !local
  $('#save').disabled = !dirty
  $('#previewToggle').hidden = !/\.(md|markdown)$/i.test(currentName())
  $('#previewToggle').replaceChildren(
    icon(reading ? 'PencilLine' : 'BookOpen'),
    el('span', '', reading ? 'Edit' : 'Preview'),
  )
  $('#previewToggle').setAttribute('aria-label', reading ? 'Edit Markdown' : 'Preview Markdown')
  $('#previewToggle').title = reading ? 'Edit Markdown' : 'Preview Markdown'
  $('#breadcrumb').textContent = mode === 'board' ? 'Whiteboard' : 'Agent chat'
  for (const b of document.querySelectorAll('#tree [data-path]'))
    b.classList.toggle('active', b.dataset.path === local?.path)
  icons()
}
function setReading(on) {
  reading = on
  $('#editor').hidden = on
  $('#preview').hidden = !on
  if (on) preview($('#preview'), view)
  else view?.requestMeasure()
  displayFiles()
}
$('#previewToggle').onclick = () => {
  setReading(!reading)
  if (!reading) view.focus()
}
function closeView() {
  watch?.()
  watch = null
  view?.destroy()
  view = null
  local = null
  fileId = null
  dirty = reading = false
  $('#preview').replaceChildren()
  $('#document').hidden = $('#divider').hidden = true
  awareness?.setLocalStateField('cursor', null)
}
$('#closefile').onclick = () => {
  const close = () => {
    closeView()
    displayFiles()
    publish()
  }
  if (dirty)
    modal(
      'Discard unsaved edits?',
      '<p>The version on disk will remain unchanged.</p>',
      'Discard edits',
      close,
    )
  else close()
}
function openShared(id, editing = false) {
  if (dirty) return toast('Save or close your local file first.')
  closeView()
  fileId = id
  const body = files.get(id).get('body')
  $('#document').hidden = $('#divider').hidden = false
  view = editor($('#editor'), body, awareness)
  const refreshPreview = () =>
    queueMicrotask(() => {
      if (reading && view && fileId === id) preview($('#preview'), view)
    })
  body.observe(refreshPreview)
  watch = () => body.unobserve(refreshPreview)
  setReading(!editing && body.length > 0 && /\.(md|markdown)$/i.test(fileName(id)))
  if (innerWidth < 760) $('#hide').click()
  publish()
}
function addFile(name, text) {
  if (dirty) return toast('Save or close your local file first.')
  const id = crypto.randomUUID()
  files.set(id, newFile(name, text))
  openShared(id, true)
  view.focus()
}
$('#newfile').onclick = () =>
  promptName('New text file', 'Untitled.md', (name) => addFile(name, ''), 'Create file')
$('#filename').onclick = () =>
  promptName('Rename file', fileName(fileId), (name) => {
    files.get(fileId).set('name', name)
    setReading(/\.(md|markdown)$/i.test(name))
  })
$('#import').onclick = () => $('#textinput').click()
$('#textinput').onchange = async (e) => {
  const file = e.target.files[0]
  e.target.value = ''
  if (!file) return
  if (file.size > 1024 * 1024) return toast('Choose a text file under 1 MB.')
  const target = files
  const content = await file.text()
  if (content.includes('\0')) return toast('Use a UTF-8 text file.')
  if (target === files) addFile(file.name, content.replace(/\r\n?/g, '\n'))
}
$('#download').onclick = () => {
  const a = el('a')
  a.href = URL.createObjectURL(new Blob([view.state.doc.toString()], { type: 'text/plain' }))
  a.download = currentName()
    .split('/')
    .pop()
    .replace(/[^a-zA-Z0-9._ -]/g, '_')
  a.click()
  setTimeout(() => URL.revokeObjectURL(a.href), 1500)
}
$('#check').onclick = () => {
  const line = view.state.doc.lineAt(view.state.selection.main.head)
  const match = /^(?:- )?\[([ xX])\] /.exec(line.text)
  const insert = match ? (match[1] === ' ' ? '- [x] ' : '- [ ] ') : '- [ ] '
  view.dispatch({ changes: { from: line.from, to: line.from + (match?.[0].length || 0), insert } })
  view.focus()
}
function show(next) {
  mode = next
  if (next === 'chat') board?.deselect()
  $('#chat').hidden = next !== 'chat'
  $('#canvas').hidden = next !== 'board'
  $('#showagent').classList.toggle('active', next === 'chat')
  $('#showboard').classList.toggle('active', next === 'board')
  if (innerWidth < 760) $('#hide').click()
  displayFiles()
  publish()
}
$('#showboard').onclick = () => show('board')
$('#showagent').onclick = () => {
  show('chat')
  consoles.focus()
}
const divider = $('#divider')
divider.onpointerdown = (e) => divider.setPointerCapture(e.pointerId)
divider.onpointermove = (e) => {
  if (divider.hasPointerCapture(e.pointerId)) {
    const rect = $('#panes').getBoundingClientRect()
    const width = Math.min(65, Math.max(30, (100 * (rect.right - e.clientX)) / rect.width))
    $('#panes').style.setProperty('--right', width + '%')
  }
}
function labelRepo() {
  const shared = String(meta.get('repo') || '')
  const match = /^https:\/\/(github\.com|bitbucket\.org)\/([\w.-]+\/[\w.-]+)$/.exec(shared)
  const remote = info?.repo
  const provider = match ? (match[1] === 'github.com' ? 'GitHub' : 'Bitbucket') : remote?.provider
  const slug = match?.[2] || remote?.slug
  $('#repo span').textContent = slug ? provider + ' · ' + slug : 'Link repository'
  $('#repo').title = slug ? provider + ' / ' + slug : 'Link GitHub or Bitbucket'
  $('#repo').classList.toggle('mismatch', !!(remote && match && remote.url !== shared))
}
$('#repo').onclick = () => {
  modal(
    'Project repository',
    '<p>Share a GitHub or Bitbucket Cloud repository address. Each person chooses their own local checkout. This does not clone or change a Git remote.</p><input placeholder="https://github.com/owner/repo" aria-label="Repository URL"><p id="detected"></p>',
    'Save link',
    (value) => {
      if (!value) {
        meta.delete('repo')
        return
      }
      const m = /^https:\/\/(github\.com|bitbucket\.org)\/([\w.-]+)\/([\w.-]+)\/?$/i.exec(value)
      if (!m || /^\.+$/.test(m[2]) || /^\.+$/.test(m[3]))
        throw Error('Use a clean https repository URL without credentials.')
      meta.set(
        'repo',
        'https://' + m[1].toLowerCase() + '/' + m[2] + '/' + m[3].replace(/\.git$/i, ''),
      )
    },
  )
  $('#fields input').value = meta.get('repo') || info?.repo?.url || ''
  $('#detected').textContent = info?.repo
    ? 'Local origin · ' + info.repo.url
    : 'No GitHub or Bitbucket origin detected here.'
}
$('#folder').onclick = () => {
  if (!canSwitch()) return
  modal(
    'Local project folder',
    folderField +
      '<p>Use an existing folder you trust. This sets your editor, agent and terminal root and saves a project snapshot under .collabcode. Existing source files are not moved.</p>',
    'Use folder',
    async (path) => {
      if (!path) throw Error('Choose a folder.')
      const next = await api('folder', { path })
      if (local) closeView()
      consoles.reset()
      await refresh(next)
      displayFiles()
      publish()
    },
  )
  browse()
  $('#path').value = info?.root || ''
}
async function refresh(data) {
  const id = project
  try {
    const next = data || (await api('workspace'))
    if (id !== project) return
    info = next
    if (info.error) toast(info.error)
    $('#folder span').textContent = info.custom ? info.root.split(/[/\\]/).pop() : 'Choose folder'
    $('#folder').title = info.root
    $('#branch').hidden = !info.branch
    $('#branch span').textContent = info.branch || ''
    $('#branch').title = info.branch || ''
    labelRepo()
    consoles.load(project, next)
    publish()
    await tree($('#tree'), '')
  } catch (e) {
    toast(e.message)
  }
}
$('#refresh').onclick = () => refresh()
setInterval(async () => {
  if (!info || !board || document.hidden || socket?.readyState !== 1) return
  const target = info
  try {
    const next = await api('workspace')
    if (
      target === info &&
      (info.branch !== next.branch ||
        info.repo?.url !== next.repo?.url ||
        info.error !== next.error)
    )
      await refresh(next)
  } catch {}
}, 10000)
async function tree(container, path) {
  const target = info
  const { entries } = await api('tree', { path })
  if (target !== info) return
  container.replaceChildren()
  if (!entries.length)
    container.append(el('small', 'emptytree', path ? 'Empty folder' : 'No local files yet'))
  for (const entry of entries) {
    const full = (path ? path + '/' : '') + entry.name
    const child = el('div', 'children')
    child.hidden = true
    const b = button(entry.dir ? 'Folder' : 'FileCode2', entry.name, async () => {
      try {
        if (entry.dir) {
          if (child.hidden) await tree(child, full)
          child.hidden = !child.hidden
          b.setAttribute('aria-expanded', !child.hidden)
        } else await openDisk(full)
      } catch (e) {
        toast(e.message)
      }
    })
    b.dataset.path = full
    b.classList.toggle('active', full === local?.path)
    b.append(el('span', '', entry.name))
    container.append(b)
    if (entry.dir) container.append(child)
  }
  icons()
}
async function openDisk(path) {
  if (dirty) return toast('Save or close your local file first.')
  const target = info
  const data = await api('read', { path })
  if (target !== info || dirty) return
  closeView()
  local = { path, rev: data.rev }
  $('#document').hidden = $('#divider').hidden = false
  view = diskEditor(data.text, path, () => {
    if (!dirty) {
      dirty = true
      displayFiles()
    }
    if (reading)
      queueMicrotask(() => {
        if (reading && local?.path === path) preview($('#preview'), view)
      })
  })
  setReading(/\.(md|markdown)$/i.test(path))
  publish()
}
$('#save').onclick = async () => {
  if (!local || !dirty) return
  const target = local,
    text = view.state.doc.toString()
  try {
    const data = await api('write', { ...local, text })
    if (target !== local) return
    local.rev = data.rev
    dirty = text !== view.state.doc.toString()
    displayFiles()
    toast('Saved to this computer.')
  } catch (e) {
    toast(e.message)
  }
}
window.addEventListener('keydown', (e) => {
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's' && local) {
    e.preventDefault()
    $('#save').click()
  }
})
window.addEventListener('beforeunload', (e) => {
  if (dirty) {
    e.preventDefault()
    e.returnValue = ''
  }
})
function publish() {
  const color = colors[guest ? 1 : 0]
  awareness.setLocalState({
    ...awareness.getLocalState(),
    user: { name: user, color, colorLight: color + '44' },
    location:
      mode === 'board'
        ? 'Whiteboard'
        : local
          ? 'Local editor'
          : fileId
            ? fileName(fileId)
            : 'Agent chat',
    branch: info?.branch || '',
    point: null,
  })
}
function people() {
  const list = $('#people')
  list.replaceChildren()
  for (const [id, s] of awareness.getStates()) {
    if (!s?.user) continue
    const name = String(s.user.name).slice(0, 48)
    const row = el('div', 'person'),
      words = el('div', 'words')
    const avatar = el('span', 'avatar', name.slice(0, 2).toUpperCase())
    avatar.style.background = colors.includes(s.user.color) ? s.user.color : colors[0]
    words.append(
      el('b', '', name + (id === doc.clientID ? ' (you)' : '')),
      el('small', '', [s.location, s.branch].filter(Boolean).join(' · ')),
    )
    row.append(avatar, words)
    list.append(row)
    if (id === doc.clientID) {
      $('#profile').replaceChildren(
        avatar.cloneNode(true),
        el('span', '', user),
        icon('PencilLine'),
      )
      icons()
    }
  }
  $('#count').textContent = '· ' + list.childElementCount
}
function renderProjects() {
  const rail = $('#projects')
  rail.replaceChildren()
  projects.forEach(({ id, name }, i) => {
    const b = button(['Orbit', 'Layers', 'Box', 'Hexagon'][i % 4], name, () => open(id))
    b.style.background = ['#6755df', '#168479', '#ba5a3b', '#435aa9'][i % 4]
    b.classList.toggle('current', id === project)
    rail.append(b)
  })
  icons()
}
function updateName() {
  const name = String(meta.get('name'))
  projects.find((p) => p.id === project).name = name
  $('#project').replaceChildren(el('span', '', name), icon('ChevronDown'))
  document.title = name + ' · CollabCode'
  renderProjects()
}
function status(s) {
  state = s
  $('#status').textContent = s
  $('#status').className = s.toLowerCase().split(' ')[0]
  $('#share').disabled = ['Connecting…', 'Offline'].includes(s)
  $('#share span').textContent = guest ? 'Joined' : s === 'Sharing' ? 'Sharing' : 'Invite'
  $('#share').title = guest ? 'How sharing works' : 'Manage project sharing'
}
async function open(id) {
  const data = await api('list')
  projects = data.projects
  user = localStorage.user || data.user
  if (!projects.some((p) => p.id === id)) id = projects[0].id
  if (project === id && socket?.readyState === 1) return refresh()
  if (!canSwitch()) return
  consoles.reset()
  info = null
  closeView()
  $('#tree').replaceChildren()
  const prev = socket
  socket = null
  prev?.close()
  view?.destroy()
  view = null
  board?.destroy()
  board = null
  awareness?.destroy()
  doc?.destroy()
  project = localStorage.project = id
  doc = new Y.Doc()
  awareness = new Awareness(doc)
  files = doc.getMap('files')
  meta = doc.getMap('meta')
  guest = false
  status('Connecting…')
  function start() {
    const ws = (socket = new WebSocket('ws://' + location.host + '/sync/' + id, 'cc-' + key))
    ws.onopen = () => {
      if (socket !== ws) return ws.close()
      attach(ws, doc, awareness, {
        onStatus: (s) => {
          if (ws === socket) {
            guest = s.guest
            status(s.state)
          }
        },
        onSync: () => {
          if (socket !== ws || board || !files.size) return
          meta.observe(() => {
            updateName()
            labelRepo()
          })
          updateName()
          files.observeDeep((events) => {
            if (events.some((e) => !(e.target instanceof Y.Text))) {
              if (reading && !local && !/\.(md|markdown)$/i.test(currentName())) setReading(false)
              displayFiles()
              publish()
            }
          })
          awareness.on('change', ({ added, removed, updated }) => {
            const sign = [...awareness.getStates()]
              .map(([i, s]) => [i, s.user?.name, s.location, s.branch])
              .join('|')
            if (sign !== people.sign) {
              people.sign = sign
              people()
            }
          })
          board = new Board(doc, awareness)
          show('chat')
          openShared(files.keys().next().value)
          refresh()
        },
      })
    }
    ws.onclose = () => {
      if (socket === ws) {
        status('Offline')
        setTimeout(() => {
          if (socket === ws) start()
        }, 1500)
      }
    }
  }
  start()
}
icons()
if (!key)
  modal(
    'Open CollabCode',
    '<p>Use the private launch link printed by the local service or restart the desktop app.</p>',
  )
else open(localStorage.project).catch((e) => toast(e.message))
