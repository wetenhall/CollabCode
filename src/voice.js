import { $, button } from './ui.js'

// One capture at a time. Results replace only the original selection, never submit.
export function dictation() {
  const mic = $('#mic'),
    field = $('#prompt'),
    status = $('#speechStatus')
  const native = window.webkit?.messageHandlers?.dictation
  const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition
  let current
  function notice(text) {
    status.hidden = !text
    status.textContent = text
  }
  function state(active) {
    mic.setAttribute('aria-pressed', String(active))
    mic.title = active ? 'Stop dictation' : 'Dictate prompt'
    mic.setAttribute('aria-label', mic.title)
    field.readOnly = active
    $('#send').disabled = active
    for (const b of document.querySelectorAll('#ideas button')) b.disabled = active
  }
  function finish(s, message) {
    if (s !== current) return
    current = null
    clearTimeout(s.timer)
    state(false)
    notice(message || (s.text ? '' : 'No speech detected. Try again.'))
    if (!document.hidden && !document.querySelector('dialog[open]')) field.focus()
  }
  function result(s, value) {
    if (current !== s || !value?.trim()) return
    const text = value.trim()
    s.text = text
    const prefix = s.before && !/\s$/.test(s.before) && !/^[.,!?]/.test(text) ? ' ' : ''
    const suffix = s.after && !/^[\s.,!?]/.test(s.after) ? ' ' : ''
    const left = s.before + prefix + text
    field.value = left + suffix + s.after
    field.setSelectionRange(left.length, left.length)
    field.scrollTop = field.scrollHeight
  }
  function cancel() {
    const s = current
    if (s) {
      finish(s)
      s.recognition?.abort()
      native?.postMessage({ action: 'cancel', id: s.id })
    }
    notice('')
  }
  function stop() {
    const s = current
    if (!s || s.stopping) return
    if (!s.started) return cancel()
    s.stopping = true
    notice('Finishing dictation…')
    clearTimeout(s.timer)
    s.timer = setTimeout(cancel, native ? 40000 : 3000)
    if (native) native.postMessage({ action: 'stop', id: s.id })
    else s.recognition.stop()
  }
  function listening(s) {
    if (s !== current || s.stopping) return
    s.started = true
    notice('Listening on this device · Click stop when finished')
    s.timer = setTimeout(stop, 55000)
  }

  if (native)
    window.collabSpeech = ({ id, event, text }) => {
      const s = current
      if (!s || s.id !== id) return
      if (event === 'listening') listening(s)
      if (event === 'processing') {
        clearTimeout(s.timer)
        s.stopping = true
        notice('Transcribing on this Mac…')
        mic.title = 'Cancel transcription'
        mic.setAttribute('aria-label', mic.title)
        s.timer = setTimeout(cancel, 40000)
      }
      if (event === 'result') result(s, text)
      if (event === 'end') finish(s, text)
    }

  async function start() {
    const s = {
      id: crypto.randomUUID(),
      before: field.value.slice(0, field.selectionStart),
      after: field.value.slice(field.selectionEnd),
    }
    current = s
    state(true)
    notice('Preparing microphone…')
    const fallback = /Win/.test(navigator.platform)
      ? 'Use a browser with on-device speech or press Win + H in the prompt. Windows voice typing may use cloud services.'
      : 'Use the Mac app or a browser with on-device speech recognition.'
    try {
      if (native) return native.postMessage({ action: 'start', id: s.id })
      if (!Recognition || !('processLocally' in Recognition.prototype)) return finish(s, fallback)
      const lang = navigator.language || 'en-US'
      const options = { langs: [lang], processLocally: true }
      if (Recognition.available) {
        const available = await Recognition.available(options)
        if (s !== current) return
        if (available === 'downloadable' && Recognition.install) {
          finish(s, 'Local speech needs a language pack. ')
          const install = button(null, 'Download language pack', async () => {
            install.disabled = true
            install.textContent = 'Downloading…'
            try {
              const ok = await Recognition.install(options)
              if (install.isConnected) notice(ok ? 'Ready. Tap the mic to speak.' : fallback)
            } catch {
              if (install.isConnected) notice(fallback)
            }
          })
          install.textContent = 'Download ' + lang
          status.append(install)
          return
        }
        if (available !== 'available')
          return finish(
            s,
            available === 'downloading'
              ? 'Language pack downloading. Try again shortly.'
              : fallback,
          )
      }
      const r = (s.recognition = new Recognition())
      r.lang = lang
      r.processLocally = true
      if (r.processLocally !== true) return finish(s, fallback)
      r.interimResults = true
      r.continuous = true
      r.onstart = () => listening(s)
      r.onresult = (e) =>
        result(s, Array.from(e.results, (item) => item[0].transcript.trim()).join(' '))
      r.onerror = (e) =>
        finish(
          s,
          e.error === 'not-allowed'
            ? 'Allow microphone access in your browser settings.'
            : 'Dictation stopped (' + e.error + '). ' + fallback,
        )
      r.onend = () => finish(s)
      r.start()
    } catch {
      finish(s, fallback)
    }
  }
  mic.onclick = () => (current?.stopping ? cancel() : current ? stop() : start())
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) cancel()
  })
  window.addEventListener('pagehide', cancel)
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && current) stop()
  })
  return { cancel, active: () => !!current }
}
