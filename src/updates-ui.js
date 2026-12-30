import { $, button } from './ui.js'

export function updateControls({ api, modal, version, blocked }) {
  const banner = $('#updateBanner'),
    dialog = $('dialog')
  let state,
    timer,
    installing = false,
    requesting = false,
    notice = ''
  const label = (text, fn, cls = '') => {
    const b = button(null, text, fn, cls)
    b.textContent = text
    return b
  }
  const mb = (n) => (n / 1048576).toFixed(1) + ' MB'
  function render() {
    if (!state) return
    const {
      phase,
      latest,
      notes,
      size,
      received,
      channel,
      auto,
      checked,
      error,
      result,
      supported,
      source,
    } = state
    const ready = phase === 'ready'
    const working = ['checking', 'downloading', 'installing'].includes(phase)
    banner.hidden = !supported || !latest || installing || sessionStorage.deferUpdate === latest
    banner.textContent =
      (ready ? 'Restart to update' : phase === 'downloading' ? 'Downloading' : 'Update available') +
      ' · ' +
      latest
    if (!$('#updatePanel') || !dialog.open) return
    $('#updateChannel').value = channel
    $('#autoDownload').checked = auto
    for (const c of [$('#updateChannel'), $('#autoDownload'), $('#checkUpdates')])
      c.disabled = !supported || working || installing
    $('#updateMessage').textContent = installing
      ? 'Preparing to restart…'
      : !supported
        ? 'Install the packaged Mac or Windows app to receive updates.'
        : phase === 'checking'
          ? 'Checking for updates…'
          : phase === 'downloading'
            ? 'Downloading ' + mb(received) + ' of ' + mb(size)
            : ready
              ? 'Version ' + latest + ' is ready to install.'
              : latest
                ? 'Version ' + latest + ' available · ' + mb(size)
                : error
                  ? 'Unable to check for updates.'
                  : checked
                    ? 'You’re up to date.'
                    : 'No update check yet.'
    $('#updateChecked').textContent = checked
      ? 'Last checked ' + new Date(checked).toLocaleString()
      : ''
    const progress = $('#updateProgress')
    progress.hidden = phase !== 'downloading'
    progress.max = size || 1
    progress.value = received
    $('#updateNotes').hidden = !latest
    $('#updateNotes strong').textContent = (source || '') + ' · ' + (latest || '')
    $('#releaseText').textContent = notes || ''
    $('#updateResult').textContent = result?.message || ''
    $('#updateResult').title = result?.backup || ''
    $('#updateWarning').hidden = !ready
    $('#error').textContent = notice || error || ''
    const next = $('#applyUpdate')
    next.hidden = !latest || working
    next.disabled = installing
    next.textContent = ready ? 'Restart to update' : 'Download update'
    $('#laterUpdate').textContent = latest ? 'Later' : 'Close'
    $('#laterUpdate').disabled = $('#cancel').disabled = installing
  }
  function poll() {
    clearTimeout(timer)
    if (!state?.supported || installing) return
    timer = setTimeout(
      () => command('status'),
      ['checking', 'downloading'].includes(state.phase)
        ? 650
        : dialog.open && $('#updatePanel')
          ? 4000
          : 30000,
    )
  }
  async function command(cmd, params = {}) {
    if (requesting || installing) return
    requesting = true
    if (cmd !== 'status') notice = ''
    try {
      state = await api('update', { command: cmd, ...params })
      render()
    } catch (err) {
      if ($('#updatePanel')) $('#error').textContent = notice = err.message
    } finally {
      requesting = false
      poll()
    }
  }
  async function install() {
    if (installing || requesting || !state) return
    if (state.phase !== 'ready') return command('download')
    const reason = blocked()
    notice = reason || ''
    if (reason) {
      $('#error').textContent = notice
      return
    }
    installing = true
    clearTimeout(timer)
    render()
    try {
      const response = await api('update', { command: 'install', version: state.latest })
      state = response
      if (response.phase !== 'installing') throw Error(response.error || 'Update could not start.')
      $('#updateMessage').textContent = 'Restarting CollabCode…'
      // The Windows launcher runs in a browser. Reuse the original tab and
      // session after the replacement service or rollback becomes available.
      for (let attempt = 0; attempt < 120; attempt++) {
        await new Promise((r) => setTimeout(r, 1000))
        try {
          const r = await fetch('/version.json', {
            cache: 'no-store',
            signal: AbortSignal.timeout(1500),
          })
          const info = await r.json()
          if (info.version === state.latest || (attempt > 5 && info.version === version)) {
            location.reload()
            return
          }
        } catch {}
      }
      throw Error('Reopen CollabCode to finish restarting.')
    } catch (err) {
      installing = false
      render()
      $('#error').textContent = notice = err.message
      poll()
    }
  }
  dialog.addEventListener('cancel', (e) => {
    if (installing) e.preventDefault()
  })
  function show() {
    notice = ''
    modal(
      'Updates',
      '<div id="updatePanel"><div id="updateMessage" role="status">Checking installation…</div><small>Installed · ' +
        version +
        '</small><small id="updateChecked"></small><progress id="updateProgress" hidden></progress><div id="updateNotes" hidden><strong></strong><div id="releaseText"></div></div><label>Update channel<select id="updateChannel"><option value="stable">Stable</option><option value="beta">Beta · includes stable releases</option></select></label><label id="autoRow"><input type="checkbox" id="autoDownload">Download updates automatically</label><small>Checks at startup and every four hours. You choose when to restart.</small><small id="updateResult"></small><p id="updateWarning" hidden>Restarting closes chats and briefly disconnects collaborators. Save your work first.</p></div>',
    )
    const prefs = () =>
      command('preferences', {
        channel: $('#updateChannel').value,
        auto: $('#autoDownload').checked,
      })
    $('#updateChannel').onchange = $('#autoDownload').onchange = prefs
    const check = label('Check for updates', () => {
      delete sessionStorage.deferUpdate
      command('check')
    })
    check.id = 'checkUpdates'
    const later = label('Later', () => {
      if (state?.latest) sessionStorage.deferUpdate = state.latest
      dialog.close()
      render()
    })
    later.id = 'laterUpdate'
    const next = label('Restart to update', install, 'primary')
    next.id = 'applyUpdate'
    next.hidden = true
    $('#actions').append(check, later, next)
    render()
    command('status')
  }
  banner.onclick = show
  return {
    start: () => command('status'),
    restarting: () => installing,
    help() {
      const updates = label('Updates', show, 'primary')
      updates.id = 'openUpdates'
      $('#actions').append(updates)
    },
  }
}
