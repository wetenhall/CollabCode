import { $, el, icon, button, icons } from './ui.js'

export const names = { codex: 'Codex', claude: 'Claude Code', ollama: 'Ollama' }
const marks = { codex: 'SquareTerminal', claude: 'Sparkles', ollama: 'Layers' }

function label(id) {
  if (id.startsWith('gpt-'))
    return id
      .replace(/^gpt-([\d.]+)-?/, 'GPT-$1 ')
      .replace(/\b[a-z]/g, (s) => s.toUpperCase())
      .trim()
  return ['sonnet', 'opus', 'haiku'].includes(id) ? id[0].toUpperCase() + id.slice(1) : id
}

export function picker(onChange, setup) {
  const agent = $('#provider'),
    model = $('#model'),
    menu = $('#agentMenu')
  let project,
    data,
    kind = 'codex',
    trigger,
    draftModel
  const modelKey = () => 'model:' + project + ':' + kind
  const selected = () => draftModel ?? localStorage.getItem(modelKey()) ?? ''
  const config = () => data?.models?.[kind] || { configured: '', choices: [] }
  const modelName = () =>
    label(selected() || config().configured) || (kind === 'ollama' ? 'Set model' : 'CLI default')
  function render() {
    $('#agentName').textContent = names[kind]
    $('#agentMark').replaceChildren(icon(marks[kind]))
    $('#agentMark').className = kind
    agent.title = 'Change agent'
    agent.setAttribute('aria-label', 'Agent, ' + names[kind])
    $('#model span').textContent = modelName()
    model.title =
      selected() ||
      (config().configured ? 'From local settings · ' + config().configured : 'Choose a model')
    model.setAttribute('aria-label', 'Model, ' + modelName())
    icons()
  }
  function close(focus = false) {
    if (!trigger) return
    menu.hidden = true
    trigger.setAttribute('aria-expanded', 'false')
    if (focus) trigger.focus()
    trigger = null
  }
  function choose(value) {
    close(true)
    draftModel = undefined
    kind = value
    localStorage.setItem('agent:' + project, kind)
    render()
    onChange()
  }
  function useModel(value) {
    draftModel = undefined
    localStorage.setItem(modelKey(), value)
    close(true)
    render()
  }
  function row(mark, text, note, active, action) {
    const b = button(mark, text, action, active ? 'active' : '')
    b.append(el('span', '', text))
    if (note) b.append(el('small', '', note))
    if (active) b.append(icon('Check'))
    menu.append(b)
    return b
  }
  function open(control) {
    if (trigger === control) return close(true)
    close()
    trigger = control
    control.setAttribute('aria-expanded', 'true')
    const heading = control === agent ? 'Choose agent' : names[kind] + ' model'
    menu.setAttribute('aria-label', heading)
    menu.replaceChildren(el('div', 'menuHeading', heading))
    if (control === agent) {
      for (const [key, name] of Object.entries(names)) {
        row(marks[key], name, data.agents[key] ? 'Installed' : 'Set up', kind === key, () =>
          choose(key),
        ).classList.add(key)
      }
      row('Settings2', 'Agent settings', '', false, () => {
        close()
        setup()
      }).className = 'menuFooter'
    } else {
      const { configured, choices } = config()
      if (kind !== 'ollama')
        row(null, 'CLI default', configured ? label(configured) : '', !selected(), () =>
          useModel(''),
        )
      for (const id of new Set([selected(), configured, ...choices])) {
        if (!id) continue
        row(null, label(id), '', selected() === id, () => useModel(id)).title = id
      }
      const form = el('form', 'menuFooter')
      const input = el('input')
      input.placeholder = kind === 'ollama' ? 'Model from ollama list' : 'Custom model ID'
      input.setAttribute('aria-label', input.placeholder)
      input.maxLength = 160
      input.required = true
      input.autocomplete = 'off'
      input.spellcheck = false
      input.value = selected()
      const save = el('button', 'primary', 'Use')
      form.append(input, save)
      form.onsubmit = (e) => {
        e.preventDefault()
        const id = input.value.trim()
        if (/^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,159}$/.test(id)) useModel(id)
        else {
          input.setCustomValidity('Enter a model ID without spaces or flags.')
          input.reportValidity()
        }
      }
      input.oninput = () => input.setCustomValidity('')
      menu.append(form)
    }
    icons()
    menu.hidden = false
    const rect = control.getBoundingClientRect()
    const above = rect.top >= Math.min(340, innerHeight - rect.bottom)
    menu.style.maxHeight = Math.min(370, (above ? rect.top : innerHeight - rect.bottom) - 18) + 'px'
    menu.style.left = Math.max(8, Math.min(rect.left, innerWidth - menu.offsetWidth - 8)) + 'px'
    menu.style.top = (above ? rect.top - menu.offsetHeight - 7 : rect.bottom + 7) + 'px'
    const focus = menu.querySelector('.active') || menu.querySelector('input,button')
    focus.focus({ preventScroll: true })
    focus.scrollIntoView({ block: 'nearest' })
  }
  for (const control of [agent, model]) control.onclick = () => open(control)
  menu.onkeydown = (e) => {
    if (e.key === 'Escape') return close(true)
    if (!['ArrowDown', 'ArrowUp'].includes(e.key)) return
    e.preventDefault()
    const items = [...menu.querySelectorAll('button,input')]
    items[
      (items.indexOf(document.activeElement) + (e.key === 'ArrowDown' ? 1 : -1) + items.length) %
        items.length
    ].focus()
  }
  const outside = (e) => {
    if (!menu.contains(e.target) && !$('#agentPicker').contains(e.target)) close()
  }
  document.addEventListener('pointerdown', outside)
  document.addEventListener('focusin', outside)
  window.addEventListener('resize', () => close())
  $('#welcome').addEventListener('scroll', () => close())
  return {
    close,
    choose,
    selected,
    modelName,
    get kind() {
      return kind
    },
    restore(selection) {
      kind = selection.kind
      draftModel = selection.model
      render()
    },
    load(id, info) {
      data = info
      if (id === project) return render()
      draftModel = undefined
      project = id
      const saved = localStorage.getItem('agent:' + project)
      kind = Object.hasOwn(names, saved)
        ? saved
        : Object.keys(names).find((k) => data.agents[k]) || 'codex'
      render()
    },
  }
}
