import { Marked } from 'marked'
import DOMPurify from 'dompurify'

const renderer = new Marked({
  gfm: true,
  renderer: {
    html() {
      return ''
    },
    image({ text }) {
      return text.replaceAll('&', '&amp;').replaceAll('<', '&lt;')
    },
    link({ tokens }) {
      return '<span class="link">' + this.parser.parseInline(tokens) + '</span>'
    },
  },
})
// Keep the preview inert. Only enable checkboxes when their source locations are unambiguous.
export function markdownFragment(source) {
  const fragment = DOMPurify.sanitize(renderer.parse(source), {
    RETURN_DOM_FRAGMENT: true,
    ALLOWED_TAGS: [
      'h1',
      'h2',
      'h3',
      'h4',
      'h5',
      'h6',
      'p',
      'hr',
      'br',
      'code',
      'pre',
      'em',
      'del',
      'strong',
      'ul',
      'ol',
      'li',
      'input',
      'blockquote',
      'table',
      'thead',
      'tbody',
      'tr',
      'td',
      'th',
      'span',
    ],
    ALLOWED_ATTR: ['type', 'checked', 'disabled', 'class', 'start'],
    ALLOW_DATA_ATTR: false,
  })
  return fragment
}
export function preview(container, view) {
  const source = view.state.doc.toString()
  const fragment = markdownFragment(source)
  const boxes = [...fragment.querySelectorAll('input[type=checkbox]')]
  const lines = [...source.matchAll(/^\s*(?:[-*+]|\d+[.)])\s+\[[ xX]\](?=\s|$)/gm)]
  if (!view.state.readOnly && lines.length === boxes.length)
    boxes.forEach((box, i) => {
      const at = lines[i].index + lines[i][0].length - 2
      box.disabled = false
      box.setAttribute('aria-label', box.parentElement.textContent.trim().slice(0, 120) || 'Task')
      box.closest('li')?.classList.add('task')
      box.onchange = () => {
        if (view.state.doc.toString() !== source) return
        view.dispatch({ changes: { from: at, to: at + 1, insert: box.checked ? 'x' : ' ' } })
      }
    })
  const y = container.scrollTop
  container.replaceChildren(fragment)
  container.scrollTop = y
}
