import { EditorState } from '@codemirror/state'
import {
  createIcons,
  Search,
  History,
  Archive,
  Plus,
  Link2,
  CircleHelp,
  PanelLeft,
  FileUp,
  FilePlus2,
  Ellipsis,
  UserPlus,
  LayoutDashboard,
  MousePointer2,
  Hand,
  StickyNote,
  Pencil,
  ImagePlus,
  Undo2,
  Redo2,
  Minus,
  Scan,
  FileText,
  ListChecks,
  Download,
  Columns2,
  Maximize2,
  ArrowLeftRight,
  X,
  Orbit,
  Layers,
  Box,
  Hexagon,
  ChevronDown,
  Check,
  Trash2,
  Copy,
  PencilLine,
  BookOpen,
  GitFork,
  FolderOpen,
  Bot,
  MessagesSquare,
  RefreshCw,
  GitBranch,
  SquareTerminal,
  Settings2,
  Square,
  Map as MapIcon,
  GitPullRequest,
  Mic,
  Sparkles,
  Paperclip,
  Play,
  ArrowUp,
  Save,
  FileCode2,
  Folder,
  ChevronRight,
} from 'lucide'
import {
  EditorView,
  keymap,
  drawSelection,
  lineNumbers,
  highlightActiveLine,
} from '@codemirror/view'
import { history, historyKeymap, defaultKeymap } from '@codemirror/commands'
import { yCollab, yUndoManagerKeymap } from 'y-codemirror.next'
import { oneDark } from '@codemirror/theme-one-dark'
import { markdown } from '@codemirror/lang-markdown'
export const $ = (s) => document.querySelector(s)
export function initials(name) {
  const words = String(name).trim().split(/\s+/)
  const letters = words.length > 1 ? [...words[0]][0] + [...words.at(-1)][0] : words[0]
  return [...letters.toUpperCase()].slice(0, 2).join('')
}
export function el(tag, cls, text) {
  const e = document.createElement(tag)
  if (cls) e.className = cls
  if (text !== undefined) e.textContent = text
  return e
}
export function icons() {
  createIcons({
    icons: {
      Search,
      History,
      Archive,
      Plus,
      Link2,
      CircleHelp,
      PanelLeft,
      FileUp,
      FilePlus2,
      Ellipsis,
      UserPlus,
      LayoutDashboard,
      MousePointer2,
      Hand,
      StickyNote,
      Pencil,
      ImagePlus,
      Undo2,
      Redo2,
      Minus,
      Scan,
      FileText,
      ListChecks,
      Download,
      Columns2,
      Maximize2,
      ArrowLeftRight,
      X,
      Orbit,
      Layers,
      Box,
      Hexagon,
      ChevronDown,
      Check,
      Trash2,
      Copy,
      PencilLine,
      BookOpen,
      GitFork,
      FolderOpen,
      Bot,
      MessagesSquare,
      RefreshCw,
      GitBranch,
      SquareTerminal,
      Settings2,
      Square,
      Map: MapIcon,
      GitPullRequest,
      Mic,
      Sparkles,
      Paperclip,
      Play,
      ArrowUp,
      Save,
      FileCode2,
      Folder,
      ChevronRight,
    },
    nameAttr: 'data-icon',
  })
}
export function icon(name) {
  const i = el('i')
  i.dataset.icon = name
  return i
}
export function button(name, title, fn, cls = '') {
  const b = el('button', cls)
  b.type = 'button'
  b.title = title
  b.setAttribute('aria-label', title)
  b.onclick = fn
  if (name) b.append(icon(name))
  return b
}
let timeout
export function toast(message) {
  $('#toast').hidden = false
  $('#toast').textContent = message
  clearTimeout(timeout)
  timeout = setTimeout(() => ($('#toast').hidden = true), 3400)
}
export function editor(parent, body, awareness, note = false, viewer = false) {
  return new EditorView({
    parent,
    doc: body.toString(),
    extensions: [
      note ? [] : [lineNumbers(), highlightActiveLine(), markdown(), oneDark],
      drawSelection(),
      EditorView.lineWrapping,
      EditorView.contentAttributes.of({
        'aria-label': note ? 'Note text' : 'Shared Markdown document',
        spellcheck: 'true',
      }),
      EditorView.editable.of(!viewer),
      EditorState.readOnly.of(viewer),
      viewer ? [] : keymap.of([...yUndoManagerKeymap, ...defaultKeymap]),
      yCollab(body, awareness),
    ],
  })
}

import { javascript } from '@codemirror/lang-javascript'
import { html } from '@codemirror/lang-html'
import { css } from '@codemirror/lang-css'
import { json } from '@codemirror/lang-json'
function languageFor(name) {
  const ext = name.split('.').pop().toLowerCase()
  const languages = new Map(Object.entries({ css, html, json, md: markdown, markdown }))
  return /^[cm]?[jt]sx?$/.test(ext)
    ? javascript({ jsx: ext.endsWith('x'), typescript: ext.includes('ts') })
    : languages.get(ext)?.() || []
}
export function diskEditor(text, name, changed) {
  return new EditorView({
    parent: $('#editor'),
    doc: text,
    extensions: [
      lineNumbers(),
      drawSelection(),
      highlightActiveLine(),
      oneDark,
      languageFor(name),
      history(),
      keymap.of([...defaultKeymap, ...historyKeymap]),
      EditorView.contentAttributes.of({ 'aria-label': 'Local file editor' }),
      EditorView.updateListener.of((u) => {
        if (u.docChanged) changed()
      }),
    ],
  })
}
