import { $ } from './ui.js'

export function setupFileBrowser() {
  const panes = $('#sidebarPanes')
  const handle = $('#browserResize')
  const browser = $('#fileBrowser')
  const key = 'fileBrowserHeight'
  let preferred = Number(localStorage.getItem(key)) || null
  let min, max, height, drag

  function resize(value) {
    height = Math.min(max, Math.max(min, Math.round(value)))
    browser.style.height = height + 'px'
    handle.setAttribute('aria-valuenow', height)
    handle.setAttribute('aria-valuetext', height + ' pixels')
  }
  function layout() {
    const available = panes.clientHeight - handle.offsetHeight
    if (available <= 0) return // The whole sidebar is hidden.
    // Leave room for navigation even on a short window. Keep the user's
    // preferred height intact so it returns when the window grows again.
    min = Math.min(148, Math.floor(available / 2))
    max = available - Math.min(136, Math.floor(available / 2))
    handle.setAttribute('aria-valuemin', min)
    handle.setAttribute('aria-valuemax', max)
    resize(preferred ?? Math.min(320, available * 0.32))
  }
  function save() {
    preferred = height
    localStorage.setItem(key, height)
  }
  function reset() {
    preferred = null
    localStorage.removeItem(key)
    layout()
  }
  handle.onpointerdown = (e) => {
    if (e.button !== 0 || drag) return
    drag = { id: e.pointerId, y: e.clientY, height }
    handle.setPointerCapture(e.pointerId)
    handle.classList.add('dragging')
  }
  handle.onpointermove = (e) => {
    if (drag?.id === e.pointerId) resize(drag.height + drag.y - e.clientY)
  }
  handle.onpointerup = (e) => {
    if (drag?.id === e.pointerId && height !== drag.height) save()
  }
  handle.onlostpointercapture = (e) => {
    if (drag?.id !== e.pointerId) return
    drag = null
    handle.classList.remove('dragging')
    layout()
  }
  handle.ondblclick = reset
  handle.onkeydown = (e) => {
    const step = e.shiftKey ? 48 : 16
    if (e.key === 'ArrowUp') resize(height + step)
    else if (e.key === 'ArrowDown') resize(height - step)
    else if (e.key === 'Home') resize(min)
    else if (e.key === 'End') resize(max)
    else if (e.key === 'Enter') return reset()
    else return
    e.preventDefault()
    save()
  }
  new ResizeObserver(layout).observe(panes)
  layout()
}
