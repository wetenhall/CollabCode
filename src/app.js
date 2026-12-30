import * as Y from 'yjs'
import { updateControls } from './updates-ui.js'
const version = __CC_VERSION__
import { Awareness } from 'y-protocols/awareness'
import { attach, frame, STATUS } from './sync.js'
import { projectPlan } from './plan.js'
import { projectSettings, previewImage } from './project-image.js'
import { documentTitle, isMarkdown, markdownName, newFile, record } from './model.js'
import { $, el, button, icon, icons, toast, editor, diskEditor, initials } from './ui.js'
import { preview } from './preview.js'
import { setupFileBrowser } from './file-browser.js'
import { friends } from './friends.js'
import { controllers } from './console.js'
import { Board } from './board.js'
import { sharing, colors } from './sharing.js'
const key = location.hash.slice(1) || sessionStorage.ccKey
if (location.hash) {
  sessionStorage.removeItem('ccWelcomeShown')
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
  boards,
  plan,
  fileId,
  view,
  mode = 'chat',
  split = false,
  fileRequest = 0,
  socket,
  state,
  guest = false
let relay = false,
  viewer = false,
  colorIndex = 0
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
  consoles.pause()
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
function sendChat(chat) {
  if (socket?.readyState !== 1) return false
  socket.send(frame(STATUS, new TextEncoder().encode(JSON.stringify({ chat }))))
  return true
}
const consoles = controllers({
  archiveChat: (params) => api('archiveChat', params),
  sendChat,
  viewer: () => viewer,
  key,
  modal,
  refresh,
  planReply: () => (viewer || !plan ? null : plan.propose),
  prepareBuild: (target) => !viewer && plan?.prepareBuild(target),
  revealChat: () => {
    fold($('.fold[aria-controls="chats"]'), false)
    show(
      'chat',
      split || (mode === 'plan' && planReturn?.mode === 'chat' && planReturn.split && !!view),
    )
  },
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
const accountPanel = friends({
  api,
  modal,
  open,
  canSwitch,
  browse,
  folderField,
  onChange: () => {
    if (awareness && user && meta?.has('name')) {
      publish()
      people()
    }
  },
  project: () => ({
    name: String(meta.get('name')),
    repo: meta.get('repo') || info?.repo?.url,
  }),
})
function canSwitch() {
  if (dirty || consoles.busy()) {
    toast(
      dirty
        ? 'Save or close your local file first.'
        : 'End all open agent sessions and the terminal before changing projects or folders.',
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
        : '<p>Paste a link or direct code from someone you trust. Joining shares your name, activity, branch and, when signed in, your friend code.</p><textarea rows="3" placeholder="Private invitation" required spellcheck="false" aria-label="Invite code"></textarea><label>Display name<input id="joinName" required maxlength="48"></label>') +
        '<p>Choose your own checkout or use a new folder. The path stays on this machine.</p>' +
        folderField,
      create ? 'Create project' : 'Join project',
      async (value) => {
        const displayName = create ? user : $('#joinName').value.trim()
        if (!displayName) throw Error('Enter your display name.')
        const result = await api(action, {
          displayName,
          name: value,
          code: value,
          path: $('#path').value.trim(),
        })
        user = localStorage.user = displayName
        await open(result.id)
        if (result.warning) toast(result.warning)
      },
    )
    if (!create) $('#joinName').value = user
    browse()
  }
window.receiveInvite = (link) => {
  if (!user) {
    setTimeout(() => window.receiveInvite(link), 250)
    return
  }
  if (!/^collabcode:\/\/join\/#[-\w]{60,7900}$/.test(link)) return
  if (dialog.open && $('#accountWelcome')) dialog.close()
  if (dialog.open || !canSwitch())
    return toast('Finish your current work, then open the invite again.')
  $('#join').click()
  $('#fields textarea').value = link
  $('#joinName').select()
}
const updater = updateControls({
  api,
  modal,
  version,
  blocked: () => (dirty ? 'Save your local edits before restarting.' : consoles.updateBlock()),
})
$('#help').onclick = () => {
  modal(
    'CollabCode ' + version,
    '<p>Create a project once. Choose Invite, select an access level and send a private link to each teammate. Use Join project to paste a link and choose your own folder.</p><p>The owner must stay online for live changes. Editors can work offline and sync when the owner returns. Viewers can follow along. File browser shows the files on this computer. Use Git to exchange repository changes. Drag the top edge to resize the browser.</p><p>Use Shared space for whiteboards and Markdown documents that everyone can edit together. Import makes a separate copy of a text file. Edits to that copy stay in Shared space.</p><p>Choose the project name to change its image. In Project plan, use + to add phases and features, or Plan with AI to review proposed changes. To share a Codex chat, open its menu and choose Share chat. Each suggested prompt requires your approval. Choose a feature to update its status or assignee. Click its play button to draft a build request. Review the prompt before sending it. Signed-in members share friend codes. Use Friends above your account to manage requests and messages.</p><p>Direct sharing requires a LAN or private VPN. Never forward ports or send the private app launch address.</p>',
  )
  updater.help()
}
$('#profile').onclick = () =>
  promptName('Display name', user, (name) => {
    user = name
    localStorage.user = user
    sendChat({ type: 'hello', name: user })
    publish()
  })
$('#project').onclick = () => projectSettings(meta, modal)
$('#share').onclick = () => {
  if (guest) return $('#help').click()
  sharing({ api, modal, relay, active: state !== 'Local only' })
}
$('#hide').onclick = () => {
  $('#projectTools').before($('#project'))
  document.body.classList.add('collapsed')
}
$('#show').onclick = () => {
  $('#hide').before($('#project'))
  document.body.classList.remove('collapsed')
}
if (innerWidth < 760) $('#hide').click()
function removeAction(kind, name, remove, extra = '') {
  const b = button(
    'Trash2',
    'Remove ' + kind,
    () => {
      modal('Remove ' + kind + '?', '<p id="removeMessage"></p>', 'Remove', remove)
      $('#removeMessage').textContent =
        'Remove “' + name + '” for everyone in this project? ' + extra + ' This cannot be undone.'
      $('#actions .primary').classList.add('destructive')
    },
    'danger',
  )
  b.append('Remove')
  actions.prepend(b)
  icons()
}
function manageItem(kind, name, rename, remove) {
  promptName('Rename ' + kind, name, rename)
  removeAction(kind, name, remove)
}
function sharedRow(list, b, name, edit) {
  const row = el('div', 'sharedRow')
  b.append(el('span', '', name))
  row.append(b)
  if (!viewer) row.append(button('Ellipsis', 'Manage ' + name, edit, 'itemOptions'))
  list.append(row)
}
// The original whiteboard already lives in a root Y.Map. Keep it there
// so that offline edits made before the upgrade merge into the same board.
const original = 'original'
function boardName(id) {
  return id === original
    ? String(meta.get('boardName') || 'Whiteboard')
    : String(boards.get(id)?.get('name') || 'Whiteboard')
}
function hasBoard(id) {
  return id === original ? !meta.get('boardRemoved') : boards.has(id)
}
function openBoard(id) {
  if (!hasBoard(id)) return
  if (board?.id !== id) {
    board?.destroy()
    board = new Board(
      doc,
      awareness,
      viewer,
      id,
      id === original ? doc.getMap('board') : boards.get(id).get('items'),
    )
  }
  show('board')
}
function displayBoards() {
  const list = $('#boards')
  list.replaceChildren()
  const ids = Array.from(boards.keys())
  if (hasBoard(original)) ids.unshift(original)
  for (const id of ids) {
    const name = boardName(id)
    const b = button('LayoutDashboard', name, () => openBoard(id), 'sidebtn')
    if (id === original) b.id = 'showboard'
    b.classList.toggle('active', mode === 'board' && board?.id === id)
    sharedRow(list, b, name, () =>
      manageItem(
        'whiteboard',
        name,
        (value) => {
          if (!hasBoard(id)) throw Error('This whiteboard has been removed.')
          if (id === original) meta.set('boardName', value)
          else boards.get(id).set('name', value)
        },
        () => {
          if (id === original)
            doc.transact(() => {
              meta.set('boardRemoved', true)
              doc.getMap('board').clear()
            })
          else boards.delete(id)
        },
      ),
    )
  }
}
function boardsChanged() {
  if (board && !hasBoard(board.id)) {
    board.destroy()
    board = null
    if (mode === 'board') show('chat')
  }
  displayFiles()
  publish()
}
$('#newboard').onclick = () =>
  promptName(
    'New whiteboard',
    'Untitled board',
    (name) => {
      const id = crypto.randomUUID()
      fold($('.fold[aria-controls="spaceTools"]'), false)
      boards.set(id, record({ name, items: new Y.Map() }))
      openBoard(id)
    },
    'Create board',
  )
function shareable(path) {
  return (
    path &&
    !/[\\:\x00-\x1f\x7f]/.test(path) &&
    path
      .split('/')
      .every(
        (part) =>
          part &&
          !/^(?:\.{1,2}|\.git|\.collabcode|\.env(?:\..*)?|\.(?:npmrc|netrc|pypirc|ssh|aws|gnupg)|id_(?:rsa|ed25519|dsa|ecdsa)|.*\.(?:key|pem|p12|pfx))$/i.test(
            part,
          ),
      )
  )
}
function sharedTitle(id) {
  const item = files.get(id)
  // Old shared copies can have a checkout path. It is a display name only.
  return documentTitle(item?.get('name') || item?.get('checkoutPath') || '') || 'Untitled'
}
function manageDocument(id) {
  manageItem(
    'document',
    sharedTitle(id),
    (name) => {
      const item = files.get(id)
      if (!item) throw Error('This document has been removed.')
      const filename = markdownName(name)
      doc.transact(() => {
        item.set('name', filename)
        item.delete('checkoutPath')
      })
    },
    () => files.delete(id),
  )
  $('#fields input').maxLength = 237
}
function currentName() {
  return local ? local.path : sharedTitle(fileId)
}
function displayFiles() {
  window.webkit?.messageHandlers?.edited?.postMessage(dirty)
  window.chrome?.webview?.postMessage(dirty ? 'edited' : 'saved')
  displayBoards()
  const list = $('#files')
  list.replaceChildren()
  for (const id of files.keys()) {
    const name = sharedTitle(id)
    const b = button('FileText', name, () => openShared(id), 'sidebtn')
    b.classList.toggle('active', id === fileId && (mode === 'file' || split))
    sharedRow(list, b, name, () => manageDocument(id))
  }
  $('#emptySpace').hidden = !!(list.childElementCount || $('#boards').childElementCount)
  $('#fileScope').textContent = local ? 'Local' : viewer ? 'View only' : 'Shared'
  $('#fileScope').classList.toggle('shared', !local)
  $('#copyMarkdown').hidden = !fileId
  $('#showfile').classList.toggle('unsaved', dirty)
  $('#showfile').title = view ? (dirty ? 'Unsaved · ' : '') + currentName() : 'Browse project files'
  $('#filename').textContent = (dirty ? '• ' : '') + currentName()
  $('#filename').title = local || viewer ? currentName() : 'Rename document'
  $('#filename').disabled = !!local || viewer
  $('#check').hidden = !!local || reading || viewer
  $('#save').hidden = !local
  $('#save').disabled = !dirty
  $('#previewToggle').hidden = !fileId && !isMarkdown(local?.path)
  const toggleLabel = reading ? (viewer && !local ? 'Source' : 'Edit') : 'Preview'
  $('#previewToggle').replaceChildren(
    icon(reading ? 'PencilLine' : 'BookOpen'),
    el('span', '', toggleLabel),
  )
  $('#previewToggle').title =
    toggleLabel === 'Source' ? 'View Markdown source' : toggleLabel + ' Markdown'
  $('#previewToggle').setAttribute('aria-label', $('#previewToggle').title)
  $('#showfile').hidden = !view || split
  $('#showfile span').textContent = currentName()
  $('#breadcrumb').hidden = mode !== 'board' || !board
  $('#breadcrumb').textContent = board ? boardName(board.id) : ''
  $('#showagent').hidden = mode === 'chat'
  $('#showsplit').hidden = !view || (split && mode === 'chat')
  $('#swapPanes').hidden = !split
  $('#expandFile').hidden = $('#expandChat').hidden = !split || mode !== 'chat'
  markCheckout()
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
  fileRequest++
  watch?.()
  watch = null
  view?.destroy()
  view = null
  local = null
  fileId = null
  dirty = reading = false
  window.chrome?.webview?.postMessage('saved')
  $('#preview').replaceChildren()
  $('#document').hidden = $('#divider').hidden = true
  awareness?.setLocalStateField('cursor', null)
}
$('#closefile').onclick = () => {
  const close = () => {
    closeView()
    show(mode === 'file' ? 'chat' : mode)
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
function revealFile() {
  // A checkout file is a reference alongside the current conversation.
  if (local && (mode === 'chat' || mode === 'plan')) show('chat', true)
  else show(split ? mode : 'file', split)
}
function openShared(id, editing = false) {
  if (fileId === id) return revealFile()
  if (dirty) return toast('Save or close your local file first.')
  closeView()
  fileId = id
  const body = files.get(id).get('body')
  view = editor($('#editor'), body, awareness, false, viewer)
  const refreshPreview = () =>
    queueMicrotask(() => {
      if (reading && view && fileId === id) preview($('#preview'), view)
    })
  body.observe(refreshPreview)
  watch = () => body.unobserve(refreshPreview)
  setReading(!editing && body.length > 0)
  revealFile()
}
setupFileBrowser()
const folds = document.querySelectorAll('.fold')
function fold(control, collapsed, persist = true) {
  const target = control.getAttribute('aria-controls')
  document.getElementById(target).hidden = collapsed
  control.setAttribute('aria-expanded', String(!collapsed))
  if (persist) localStorage['fold:' + project + ':' + target] = collapsed ? '1' : '0'
}
for (const control of folds) {
  control.onclick = () => fold(control, control.getAttribute('aria-expanded') === 'true')
  control.onkeydown = (e) => {
    if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
      e.preventDefault()
      fold(control, e.key === 'ArrowLeft')
    }
  }
}
function sharedDocument(initial, importedText) {
  if (dirty) return toast('Save or close your local file first.')
  if (viewer) return
  const target = files
  const importing = importedText !== undefined
  modal(
    importing ? 'Import as Markdown' : 'New Markdown document',
    '<label>Document title<input aria-label="Name" maxlength="237" required></label>' +
      (importing
        ? '<p>Everyone in the project will see this Markdown copy. Check for secrets before sharing. The original file stays separate.</p><pre class="reviewText"></pre>'
        : '<p>Everyone in the project can read this document. Editors can write together in Shared space.</p>'),
    importing ? 'Share copy' : 'Create document',
    (name) => {
      if (target !== files || dirty || viewer) throw Error('Project or access changed. Try again.')
      const filename = markdownName(name)
      const id = crypto.randomUUID()
      fold($('.fold[aria-controls="spaceTools"]'), false)
      files.set(id, newFile(filename, importedText ?? ''))
      openShared(id, !importing)
      $('#files .active')?.scrollIntoView({ block: 'nearest' })
      if (!reading)
        dialog.addEventListener(
          'close',
          () => {
            if (fileId === id && !reading) view?.focus()
          },
          { once: true },
        )
    },
  )
  const input = $('#fields input')
  input.value = documentTitle(initial) || 'Untitled'
  input.select()
  if (importing) $('.reviewText').textContent = importedText
}

function newMarkdown(initial, source = null) {
  if (dirty) return toast('Save or close your local file first.')
  const text = source?.state.doc.toString() ?? ''
  const root = info?.root
  const target = files
  modal(
    source ? 'Save a local copy' : 'New Markdown file',
    '<label>File name<input aria-label="Name" maxlength="240" required></label><p>' +
      (source
        ? 'This creates a separate file in your project folder. Future edits in Shared space stay there.'
        : 'Save in your project folder or an existing subfolder such as docs/Plan.md.') +
      '</p><small id="fileRoot"></small>' +
      (source ? '<pre class="reviewText"></pre>' : ''),
    'Create local file',
    async (name) => {
      if (files !== target || dirty) throw Error('Project changed. Reopen this dialog.')
      if (!name) throw Error('Enter a name.')
      if (!isMarkdown(name) && !name.split('/').pop().includes('.')) name += '.md'
      if (!root || root !== info?.root) throw Error('Reopen this dialog after the folder loads.')
      if (source && (view !== source || source.state.doc.toString() !== text))
        throw Error('The shared document changed. Review it again.')
      const data = await api('createMarkdown', { root, path: name, text })
      if (files !== target || root !== info?.root || dirty) return
      toggleSearch(false)
      toggleRoot(true)
      const parts = name.split('/')
      for (let i = 1; i < parts.length; i++) expanded.add(parts.slice(0, i).join('/'))
      editLocal(name, data)
      await tree($('#checkout'), '', name).catch((e) => toast(e.message))
    },
  )
  const input = $('#fields input')
  input.value = initial
  input.setSelectionRange(
    0,
    initial.lastIndexOf('.') > 0 ? initial.lastIndexOf('.') : initial.length,
  )
  if (source) $('.reviewText').textContent = text
  $('#fileRoot').textContent = root || ''
}
$('#newfile').onclick = () => sharedDocument('Untitled')
$('#newMarkdown').onclick = () => newMarkdown('Untitled.md')
$('#copyMarkdown').onclick = () =>
  newMarkdown((currentName().split('/').pop() || 'Untitled') + '.md', view)
$('#filename').onclick = () => {
  const id = fileId
  if (id && !local && !viewer) manageDocument(id)
}
$('#import').onclick = () => $('#textinput').click()
$('#textinput').onchange = async (e) => {
  const file = e.target.files[0]
  e.target.value = ''
  if (!file || viewer) return
  if (!shareable(file.name.trim())) return toast('This file type is private.')
  if (file.size > 1024 * 1024) return toast('Choose a text file under 1 MB.')
  const target = files
  const content = await file.text()
  if (content.includes('\0')) return toast('Use a UTF-8 text file.')
  if (target !== files || viewer) return
  sharedDocument(file.name.trim(), content.replace(/\r\n?/g, '\n'))
}
$('#download').onclick = () => {
  const a = el('a')
  a.href = URL.createObjectURL(
    new Blob([view.state.doc.toString()], { type: local ? 'text/plain' : 'text/markdown' }),
  )
  a.download = (local ? local.path : currentName() + '.md')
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
let planReturn
function togglePlan() {
  if (!plan) return
  if (mode === 'plan') {
    const prior = planReturn
    const available =
      prior && !(prior.mode === 'file' && !view) && !(prior.mode === 'board' && !board)
    show(available ? prior.mode : 'chat', !!(available && prior.split && view))
    return
  }
  planReturn = { mode, split }
  show('plan')
}
$('#openPlan').onclick = $('#closePlan').onclick = togglePlan
function show(next, both = false) {
  if (next !== 'chat') consoles.pause()
  mode = next
  split = !!(both && view && next !== 'plan' && next !== 'file')
  if (next !== 'plan') plan?.displayPage(false)
  $('#planPage').hidden = next !== 'plan'
  $('#openPlan').setAttribute('aria-pressed', String(next === 'plan'))
  if (next === 'plan') plan?.displayPage(true)
  if (next !== 'plan') planReturn = null
  const fileVisible = next === 'file' || split
  if (next !== 'board') board?.deselect()
  $('#chat').hidden = next !== 'chat'
  $('#canvas').hidden = next !== 'board'
  $('#document').hidden = !fileVisible || !view
  $('#emptyFile').hidden = !fileVisible || !!view
  $('#divider').hidden = !split
  $('#panes').classList.toggle('fileOnly', next === 'file')
  $('#showsplit').setAttribute('aria-pressed', String(split))
  const splitTitle = split
    ? 'Close side by side'
    : next === 'board'
      ? 'Whiteboard and file'
      : 'Chat and file'
  $('#showsplit').title = splitTitle
  $('#showsplit').setAttribute('aria-label', splitTitle)
  if (fileVisible) view?.requestMeasure()
  if (innerWidth < 760) $('#hide').click()
  displayFiles()
  publish()
}
$('#showagent').onclick = $('#expandChat').onclick = () => {
  show('chat')
  consoles.focus()
}
function browseFiles() {
  $('#show').click()
  if (!fileQuery.hidden) fileQuery.focus()
  else {
    $('#tree').scrollTop = 0
    $('#rootLabel').focus({ preventScroll: true })
  }
}
$('#browseFiles').onclick = browseFiles
$('#expandFile').onclick = $('#showfile').onclick = () => {
  show('file')
  if (!view) browseFiles()
  else if (!reading) view.focus()
}
$('#showsplit').onclick = () => show(mode === 'board' ? 'board' : 'chat', !split)
const divider = $('#divider')
const panes = $('#panes')
const stacked = matchMedia('(max-width: 880px)')
let fileFirst = localStorage.fileFirst === '1'
let fileSize = 0
function layoutPanes(size) {
  fileSize = Math.min(65, Math.max(30, size))
  panes.classList.toggle('fileFirst', fileFirst)
  panes.style.setProperty('--fileSize', fileSize + '%')
  divider.setAttribute('aria-orientation', stacked.matches ? 'horizontal' : 'vertical')
  divider.setAttribute('aria-valuemin', '30')
  divider.setAttribute('aria-valuemax', '65')
  divider.setAttribute('aria-valuenow', String(fileSize))
  const position = stacked.matches ? (fileFirst ? 'below' : 'above') : fileFirst ? 'right' : 'left'
  const swap = $('#swapPanes')
  swap.title = 'Move file ' + position
  swap.setAttribute('aria-label', swap.title)
}
function saveSize() {
  localStorage[stacked.matches ? 'fileHeightPercent' : 'fileWidthPercent'] = String(fileSize)
}
function loadSize() {
  layoutPanes(
    Number(localStorage[stacked.matches ? 'fileHeightPercent' : 'fileWidthPercent']) ||
      (stacked.matches ? 45 : 42),
  )
}
loadSize()
stacked.addEventListener('change', loadSize)
$('#swapPanes').onclick = () => {
  fileFirst = !fileFirst
  localStorage.fileFirst = fileFirst ? '1' : '0'
  layoutPanes(fileSize)
}
divider.onpointerdown = (e) => {
  if (e.button === 0) divider.setPointerCapture(e.pointerId)
}
divider.onpointermove = (e) => {
  if (!divider.hasPointerCapture(e.pointerId)) return
  const rect = panes.getBoundingClientRect()
  const fraction = stacked.matches
    ? (e.clientY - rect.top) / rect.height
    : (e.clientX - rect.left) / rect.width
  layoutPanes(Math.round(100 * (fileFirst ? fraction : 1 - fraction)))
}
divider.onlostpointercapture = saveSize
divider.ondblclick = () => {
  layoutPanes(stacked.matches ? 45 : 42)
  saveSize()
}
divider.onkeydown = (e) => {
  const keys = stacked.matches ? ['ArrowUp', 'ArrowDown'] : ['ArrowLeft', 'ArrowRight']
  if (!keys.includes(e.key)) return
  e.preventDefault()
  layoutPanes(fileSize + (e.key === keys[1] ? 1 : -1) * (fileFirst ? 1 : -1) * 2)
  saveSize()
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
  const branch = $('#branch')
  branch.hidden = !info || (!info.branch && !match)
  $('#branch span').textContent =
    info?.branch || (info?.noCheckout ? 'No checkout' : 'Git unavailable')
  branch.title = info?.branch
    ? 'Local Git · ' + info.branch
    : info?.noCheckout
      ? 'Choose a local Git checkout with the folder button.'
      : 'Unable to read local Git information.'
  $('#checkoutHint').hidden = !match || !!remote || !!info?.branch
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
$('#checkoutHint').onclick = () => $('#folder').click()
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
      if (local) {
        closeView()
        show(mode === 'file' ? 'chat' : mode)
      }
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
    if (info?.root !== next.root) {
      $('#tree').scrollTop = 0
      expanded.clear()
      toggleSearch(false)
      toggleRoot(true)
      $('#checkout').replaceChildren()
    }
    info = next
    if (info.error) toast(info.error)
    $('#folder span').textContent = info.custom ? info.root.split(/[/\\]/).pop() : 'Choose folder'
    $('#folder').title = info.root
    labelRepo()
    consoles.load(project, next)
    publish()
    $('#rootLabel span').textContent = info.custom
      ? $('#folder span').textContent
      : 'Project folder'
    $('#rootLabel').title = info.custom ? info.root : 'Choose project folder'
    await tree($('#checkout'), '')
    if (info === next && !$('#fileQuery').hidden) searchFiles()
  } catch (e) {
    toast(e.message)
  }
}
$('#refresh').onclick = () => refresh()
function toggleRoot(open) {
  $('#checkout').hidden = !open
  $('#rootLabel').setAttribute('aria-expanded', String(open))
}
$('#rootLabel').onclick = () => {
  if (!info?.custom) return $('#folder').click()
  toggleRoot($('#checkout').hidden)
}
const fileQuery = $('#fileQuery'),
  results = $('#fileResults')
let searchTimer,
  searchId = 0
function toggleSearch(open) {
  fileQuery.hidden = !open
  $('#findFile').setAttribute('aria-expanded', String(open))
  if (open) {
    browseFiles()
  } else {
    fileQuery.value = ''
    searchFiles()
  }
}
function searchFiles() {
  const query = fileQuery.value.trim()
  const request = ++searchId
  clearTimeout(searchTimer)
  if (query || !results.hidden) $('#tree').scrollTop = 0
  results.replaceChildren()
  results.hidden = !query
  $('#rootLabel').hidden = !!query
  $('#checkout').hidden = !!query || $('#rootLabel').getAttribute('aria-expanded') === 'false'
  if (!query) return
  results.append(el('small', 'emptytree', 'Searching…'))
  searchTimer = setTimeout(async () => {
    try {
      const { matches, truncated } = await api('findFiles', { query })
      if (request !== searchId) return
      results.replaceChildren()
      for (const path of matches) {
        const b = button(isMarkdown(path) ? 'FileText' : 'FileCode2', path, () =>
          openDisk(path).catch((e) => toast(e.message)),
        )
        b.dataset.path = path
        const parts = path.split('/')
        const name = el('span', '', parts.pop())
        if (parts.length) name.append(el('small', '', parts.join('/')))
        b.append(name)
        results.append(b)
      }
      if (!matches.length || truncated)
        results.append(
          el(
            'small',
            'emptytree',
            truncated ? 'Partial results · refine your search' : 'No matching files',
          ),
        )
      markCheckout()
      icons()
    } catch (e) {
      if (request === searchId) results.textContent = e.message
    }
  }, 200)
}
$('#findFile').onclick = () => toggleSearch(fileQuery.hidden)
fileQuery.oninput = searchFiles
fileQuery.onkeydown = (e) => {
  if (e.key === 'Escape') {
    e.preventDefault()
    toggleSearch(false)
    $('#findFile').focus()
  } else if (e.key === 'Enter') results.querySelector('button')?.click()
  else if (e.key === 'ArrowDown') results.querySelector('button')?.focus()
}
$('#tree').onkeydown = (e) => {
  const b = e.target.closest('button[data-path]')
  if (!b) return
  const entries = [...$('#tree').querySelectorAll('button[data-path]')].filter(
    (row) => !row.closest('[hidden]'),
  )
  const index = entries.indexOf(b)
  if (e.key === 'ArrowDown') entries[index + 1]?.focus()
  else if (e.key === 'ArrowUp') entries[index - 1]?.focus()
  else if (e.key === 'ArrowRight' && b.hasAttribute('aria-expanded')) {
    if (b.getAttribute('aria-expanded') === 'false') b.click()
    else b.nextElementSibling?.querySelector('button')?.focus()
  } else if (e.key === 'ArrowLeft') {
    if (b.getAttribute('aria-expanded') === 'true') b.click()
    else b.closest('.children')?.previousElementSibling?.focus()
  } else return
  e.preventDefault()
}
async function checkWorkspace() {
  if (!info || !plan || document.hidden || socket?.readyState !== 1) return
  const target = info
  try {
    const next = await api('workspace')
    if (
      target === info &&
      (info.branch !== next.branch ||
        info.noCheckout !== next.noCheckout ||
        info.repo?.url !== next.repo?.url ||
        info.error !== next.error ||
        JSON.stringify(info.models) !== JSON.stringify(next.models))
    )
      await refresh(next)
    else if (target === info && next.root === info.root) consoles.history(next.savedChats)
  } catch {}
}
window.addEventListener('focus', checkWorkspace)
setInterval(checkWorkspace, 10000)
const expanded = new Set()
function markCheckout() {
  for (const b of document.querySelectorAll('#tree [data-path]')) {
    b.classList.toggle('active', b.dataset.path === local?.path)
  }
}
async function tree(container, path, reveal) {
  const target = info
  const { entries } = await api('tree', { path })
  if (target !== info) return
  container.replaceChildren()
  if (!entries.length) container.append(el('small', 'emptytree', 'Empty folder'))
  for (const entry of entries) {
    const full = (path ? path + '/' : '') + entry.name
    const child = el('div', 'children')
    child.hidden = true
    const b = button(
      entry.dir ? 'Folder' : isMarkdown(full) ? 'FileText' : 'FileCode2',
      entry.name,
      async () => {
        try {
          if (entry.dir) {
            child.hidden = !child.hidden
            b.setAttribute('aria-expanded', String(!child.hidden))
            if (child.hidden) expanded.delete(full)
            else {
              expanded.add(full)
              await tree(child, full)
            }
          } else await openDisk(full)
        } catch (e) {
          toast(e.message)
        }
      },
    )
    b.dataset.path = full
    b.title = full
    b.classList.toggle('active', full === local?.path)
    b.append(el('span', '', entry.name))
    container.append(b)
    if (entry.dir) {
      child.hidden = !expanded.has(full)
      b.setAttribute('aria-expanded', String(!child.hidden))
      container.append(child)
      if (!child.hidden) tree(child, full, reveal).catch((e) => toast(e.message))
    }
  }
  markCheckout()
  icons()
  if (reveal && reveal === local?.path)
    container.querySelector('button.active')?.scrollIntoView({ block: 'nearest' })
}
async function openDisk(path) {
  if (local?.path === path) return revealFile()
  if (dirty) return toast('Save or close your local file first.')
  const target = info,
    request = ++fileRequest
  const data = await api('read', { path })
  if (target !== info || dirty || request !== fileRequest) return
  editLocal(path, data)
}
function editLocal(path, data) {
  closeView()
  local = { path, rev: data.rev }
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
  setReading(data.text.length > 0 && isMarkdown(path))
  revealFile()
}
$('#save').onclick = async () => {
  if (!local || !dirty) return
  const target = local,
    text = view.state.doc.toString()
  try {
    const data = await api('write', { ...local, root: info.root, text })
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
  const color = colors[colorIndex] || colors[0]
  awareness.setLocalState({
    ...awareness.getLocalState(),
    user: {
      name: user,
      device: (localStorage['member:' + project] ||= crypto.randomUUID()),
      friendCode: accountPanel.code(),
      role: viewer ? 'Viewer' : guest ? 'Editor' : 'Owner',
      color,
      colorLight: color + '44',
    },
    boardId: mode === 'board' ? board?.id : null,
    location:
      mode === 'board' && board
        ? boardName(board.id)
        : mode === 'plan'
          ? 'Project plan'
          : mode === 'chat' && !split
            ? 'Agent chat'
            : local
              ? 'Local editor'
              : fileId
                ? sharedTitle(fileId)
                : 'Agent chat',
    branch: info?.branch || '',
    point: null,
  })
}
let planMembers = []
function people() {
  const list = $('#people')
  list.replaceChildren()
  planMembers = [{ name: user, color: colors[colorIndex] || colors[0] }]
  // Presence is self-reported. Never grant access based on this device cache.
  const key = 'teammates:' + project
  const known = new Map(JSON.parse(localStorage.getItem(key) || '[]'))
  const online = new Map()
  const own = localStorage['member:' + project]
  for (const [id, s] of awareness.getStates()) {
    if (!s?.user) continue
    const name = String(s.user.name).slice(0, 48)
    const color = colors.includes(s.user.color) ? s.user.color : colors[0]
    if (id === doc.clientID) {
      const avatar = el('span', 'avatar', initials(name))
      avatar.style.background = color
      $('#profile').replaceChildren(avatar, el('span', '', user), icon('PencilLine'))
      continue
    }
    const device = String(s.user.device || 'legacy:' + id).slice(0, 60)
    const code =
      typeof s.user.friendCode === 'string' && /^[\w-]{16}$/.test(s.user.friendCode)
        ? s.user.friendCode
        : ''
    if (device === own || (code && code === accountPanel.code())) continue
    known.delete(device)
    known.set(device, { name, code, color })
    online.set(device, [s.user.role, s.location, s.branch].filter(Boolean).join(' · '))
  }
  localStorage.setItem(key, JSON.stringify([...known].slice(-100)))
  const seen = new Set()
  for (const [device, { name, code, color }] of [...known]
    .reverse()
    .sort(([a], [b]) => Number(online.has(b)) - Number(online.has(a)))) {
    if (device === own || (code && (seen.has(code) || code === accountPanel.code()))) continue
    if (code) seen.add(code)
    const live = online.has(device)
    const row = el('div', live ? 'person' : 'person offline')
    planMembers.push({ name, color })
    const avatar = el('span', 'avatar', initials(name))
    avatar.style.background = color
    const words = el('div', 'words')
    words.append(el('b', '', name), el('small', '', live ? 'Online' : 'Offline'))
    row.title = live ? online.get(device) : 'Last seen in this project'
    row.append(avatar, words)
    accountPanel.actions(row, code, name)
    list.append(row)
  }
  icons()
}
function renderProjects() {
  const rail = $('#projects')
  rail.replaceChildren()
  projects.forEach(({ id, name, image }, i) => {
    const b = button(['Orbit', 'Layers', 'Box', 'Hexagon'][i % 4], name, () => open(id))
    b.style.background = ['#6755df', '#168479', '#ba5a3b', '#435aa9'][i % 4]
    const img = previewImage(image)
    if (img) b.replaceChildren(img)
    if (id === project && !viewer) {
      b.title = name + ' · Project settings'
      b.onclick = () => projectSettings(meta, modal)
    }
    b.classList.toggle('current', id === project)
    rail.append(b)
  })
  icons()
}
function updateName() {
  const name = String(meta.get('name'))
  Object.assign(
    projects.find((p) => p.id === project),
    { name, image: meta.get('image') },
  )
  $('#project').replaceChildren(el('span', '', name), icon('ChevronDown'))
  $('#project').title = viewer ? name : name + ' · Project settings'
  document.title = name + ' · CollabCode'
  renderProjects()
}
function status(s) {
  state = s
  $('#status').textContent = s
  $('#status').className = s.toLowerCase().split(' ')[0]
  $('#share').disabled = ['Connecting…', 'Offline'].includes(s)
  $('#share span').textContent = viewer
    ? 'Viewer'
    : guest
      ? 'Joined'
      : s === 'Sharing'
        ? 'Sharing'
        : 'Invite'
  $('#share').title = guest ? 'How sharing works' : 'Manage project sharing'
}
async function open(id) {
  const data = await api('list')
  if (!projects) accountPanel.start(data.account)
  if (data.windows && !projects) {
    setInterval(async () => {
      if ((dialog.open && !$('#accountWelcome')) || !user || dirty || consoles.busy()) return
      const next = await api('pending').catch(() => null)
      if (next?.link) window.receiveInvite(next.link)
    }, 2000)
  }
  projects = data.projects
  user = localStorage.user || data.user
  if (!projects.some((p) => p.id === id)) id = projects[0].id
  if (project === id && socket?.readyState === 1) return refresh()
  if (!canSwitch()) return
  consoles.reset()
  info = null
  closeView()
  $('#people').replaceChildren()
  planMembers = []
  $('#checkout').replaceChildren()
  toggleSearch(false)
  $('#files').replaceChildren()
  $('#boards').replaceChildren()
  const prev = socket
  socket = null
  prev?.close()
  view?.destroy()
  view = null
  planReturn = null
  plan?.dispose()
  plan = null
  board?.destroy()
  board = null
  awareness?.destroy()
  doc?.destroy()
  project = localStorage.project = id
  for (const control of folds)
    fold(
      control,
      localStorage['fold:' + project + ':' + control.getAttribute('aria-controls')] === '1',
      false,
    )
  doc = new Y.Doc()
  awareness = new Awareness(doc)
  files = doc.getMap('files')
  boards = doc.getMap('boards')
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
            if (s.chat) return consoles.chatPacket(s.chat)
            if (s.refreshProjects) {
              api('list')
                .then((data) => {
                  if (ws === socket) {
                    projects = data.projects
                    renderProjects()
                  }
                })
                .catch(() => {})
              return
            }
            guest = s.guest
            colorIndex = s.color
            relay = s.relay
            viewer = s.role === 'viewer'
            for (const id of [
              'project',
              'repo',
              'newboard',
              'addphase',
              'planAI',
              'newfile',
              'import',
              'image',
              'undo',
              'redo',
            ])
              $('#' + id).disabled = viewer
            for (const b of document.querySelectorAll('[data-tool]:not([data-tool="pan"])'))
              b.disabled = viewer
            status(s.state)
            sendChat({ type: 'hello', name: user })
          }
        },
        onSync: () => {
          if (socket !== ws || plan || !meta.has('name')) return
          plan = projectPlan({
            doc,
            project,
            viewer,
            modal,
            planner: {
              key,
              workspace: () => info,
              canEdit: () =>
                project === id &&
                socket?.readyState === 1 &&
                !viewer &&
                (!guest || state === 'Connected'),
            },
            build: consoles.build,
            openFeature: consoles.openFeature,
            members: () => planMembers,
            expand: () => fold($('.fold[aria-controls="plan"]'), false),
            removeAction,
          })
          boards.observeDeep((events) => {
            if (
              events.some(
                (e) => e.target === boards || (e.path.length === 1 && e.keysChanged?.has('name')),
              )
            )
              boardsChanged()
          })
          meta.observe((event) => {
            if (event.keysChanged.has('boardRemoved') || event.keysChanged.has('boardName'))
              boardsChanged()
            updateName()
            labelRepo()
          })
          updateName()
          files.observeDeep((events) => {
            if (events.some((e) => !(e.target instanceof Y.Text))) {
              if (fileId && !local && !files.has(fileId)) {
                closeView()
                show(mode === 'file' ? 'chat' : mode)
                toast('This shared document was removed.')
              }
              displayFiles()
              publish()
            }
          })
          awareness.on('change', ({ added, removed, updated }) => {
            const sign = [...awareness.getStates()]
              .map(([i, s]) => [
                i,
                s.user?.name,
                s.user?.device,
                s.user?.friendCode,
                s.location,
                s.branch,
              ])
              .join('|')
            if (sign !== people.sign) {
              people.sign = sign
              people()
            }
          })

          show('chat')
          window.chrome?.webview?.postMessage('ready')
          refresh()
        },
      })
    }
    ws.onclose = (event) => {
      if (socket === ws) {
        if (event.code === 4003) {
          socket = null
          return open(id)
        }
        consoles.chatPacket({ type: 'roster', people: [] })
        status('Offline')
        setTimeout(() => {
          if (socket === ws && !updater.restarting()) start()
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
else {
  open(localStorage.project).catch((e) => toast(e.message))
  updater.start()
}
