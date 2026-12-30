import { el, button } from './ui.js'

// Keep unfinished answers on this chat, outside the transcript and the prompt draft.
export function questionCard(message, respond, stop) {
  const box = el('section', 'questionCard')
  const fields = message.questions.map((q) => ({
    q,
    choice: null,
    custom: !q.options?.length,
    text: '',
  }))
  const answer = (f) => (f.custom ? f.text.trim() : f.choice?.label)
  let index = 0
  function action(label, fn, cls) {
    const b = button(null, label, fn, cls)
    b.textContent = label
    return b
  }
  function finish(skip) {
    const answers = skip ? [] : fields.map(answer)
    if (respond({ type: 'answer', id: message.questionId, answers })) box.remove()
  }
  function render(focus = false) {
    const field = fields[index],
      { q } = field
    const last = index === fields.length - 1
    const title = el('div', 'questionTitle')
    title.setAttribute('aria-live', 'polite')
    if (fields.length > 1) title.append(el('small', '', index + 1 + ' / ' + fields.length))
    title.append(el('strong', '', q.question))
    const actions = el('div', 'questionActions')
    const next = action(
      last ? 'Send' : 'Next',
      () => {
        if (last) finish(false)
        else {
          index++
          render(true)
        }
      },
      'primary',
    )
    next.disabled = !answer(field)
    if (index)
      actions.append(
        action('Back', () => {
          index--
          render(true)
        }),
      )
    actions.append(
      action(fields.length === 1 ? 'Skip' : 'Skip all', () => finish(true)),
      next,
    )
    if (stop) {
      const interrupt = action('Stop response', stop, 'stopQuestion')
      interrupt.textContent = '■'
      title.append(interrupt)
    }
    box.replaceChildren(title)
    const row = el('div', 'questionRow')
    const choices = el('div', 'questionChoices')
    const detail = el('small', 'questionDetail')
    const selected = () => (field.custom ? '' : field.choice?.description || '')
    const hint = () => {
      detail.textContent = selected()
    }
    function choose(option) {
      field.choice = option
      field.custom = !option
      render(true)
    }
    for (const option of q.options || []) {
      const b = action(option.label, () => choose(option), 'questionOption')
      b.setAttribute('aria-pressed', String(field.choice === option))
      b.setAttribute('aria-description', option.description)
      b.removeAttribute('title')
      b.onfocus = b.onmouseenter = () => {
        detail.textContent = option.description
      }
      b.onblur = b.onmouseleave = hint
      choices.append(b)
    }
    if (choices.childElementCount) {
      const other = action('Write my own', () => choose(null), 'questionOption')
      other.setAttribute('aria-pressed', String(field.custom))
      choices.append(other)
      row.append(choices)
    }
    box.append(row)
    if (field.custom) {
      const input = el('textarea')
      input.rows = 1
      input.maxLength = 4000
      input.value = field.text
      input.placeholder = 'Type your answer…'
      input.setAttribute('aria-label', 'Answer ' + q.header)
      input.oninput = () => {
        field.text = input.value
        next.disabled = !answer(field)
        input.style.height = 'auto'
        input.style.height = Math.min(input.scrollHeight + 2, 100) + 'px'
      }
      input.onkeydown = (e) => {
        if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
          e.preventDefault()
          next.click()
        }
      }
      const line = choices.childElementCount ? el('div', 'questionRow') : row
      if (line !== row) box.append(line)
      line.append(input, actions)
      if (field.text) input.oninput()
      if (focus) input.focus()
    } else {
      row.append(actions)
      hint()
      box.append(detail)
      if (focus) (choices.querySelector('[aria-pressed=true]') || choices.firstChild).focus()
    }
  }
  render()
  return box
}
