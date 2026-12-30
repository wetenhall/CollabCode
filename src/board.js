import * as Y from 'yjs'
import { $, button, el, icons, toast, editor } from './ui.js'
import { record } from './model.js'
const tones = ['#ffe6a0', '#c5bdff', '#a8e7d1', '#ffbfae', '#b9dcff']
const ink = ['#f0effe', '#f5c965', '#b5a0ff', '#7ce0cb', '#f6939d']
const palette = ['#302561', '#7162d4', '#b3a2fc', '#ffa480', '#ffe7ae']
const area = $('#canvas'),
  world = $('#world'),
  cursors = $('#cursors')
const ns = 'http://www.w3.org/2000/svg'
const clamp = (x, a, b) => Math.max(a, Math.min(b, x))
const px = (n) => n + 'px'
function line(path, color) {
  const svg = document.createElementNS(ns, 'svg'),
    p = document.createElementNS(ns, 'path')
  p.setAttribute('fill', 'none')
  p.setAttribute('stroke', color)
  p.setAttribute('stroke-linecap', 'round')
  p.setAttribute('stroke-linejoin', 'round')
  p.setAttribute('stroke-width', '3.5')
  p.setAttribute('d', path)
  svg.append(p)
  return svg
}
export class Board {
  constructor(doc, awareness, viewer, id, items) {
    this.viewer = viewer
    this.id = id
    this.map = items
    this.doc = doc
    this.awareness = awareness
    this.undo = new Y.UndoManager(this.map)
    this.nodes = new Map()
    this.tone = 0
    this.ink = 0
    this.ctrl = new AbortController()
    const listen = (target, name, handler, options = {}) =>
      target.addEventListener(name, handler, { ...options, signal: this.ctrl.signal })
    for (const b of document.querySelectorAll('[data-tool]'))
      b.onclick = () => this.tool(b.dataset.tool)
    $('#image').onclick = () => $('#imageinput').click()
    $('#imageinput').onchange = (e) => {
      this.upload(e.target.files[0])
      e.target.value = ''
    }
    $('#undo').onclick = () => {
      this.deselect()
      this.undo.undo()
    }
    $('#redo').onclick = () => {
      this.deselect()
      this.undo.redo()
    }
    $('#minus').onclick = () => this.zoom(0.8)
    $('#plus').onclick = () => this.zoom(1.25)
    $('#fit').onclick = $('#scale').onclick = () => this.fit()
    listen(area, 'pointerdown', (e) => this.down(e))
    listen(area, 'pointermove', (e) => this.move(e))
    listen(area, 'pointerleave', () => this.awareness.setLocalStateField('point', null))
    for (const type of ['pointerup', 'pointercancel']) listen(area, type, (e) => this.up(e))
    listen(
      area,
      'wheel',
      (e) => {
        if (e.target.closest('.cm-editor')) return
        e.preventDefault()
        const rect = area.getBoundingClientRect()
        this.zoom(Math.exp(-e.deltaY * 0.0015), e.clientX - rect.left, e.clientY - rect.top)
      },
      { passive: false },
    )
    listen(window, 'keydown', (e) => {
      if (
        this.viewer ||
        area.hidden ||
        $('dialog').open ||
        e.target.closest('input,textarea,.cm-editor')
      )
        return
      if (e.key === 'Escape') return this.tool('select')
      if (e.ctrlKey || e.metaKey) {
        if (e.key.toLowerCase() === 'z') {
          e.preventDefault()
          this.deselect()
          e.shiftKey ? this.undo.redo() : this.undo.undo()
        }
        return
      }
      if (['Delete', 'Backspace'].includes(e.key) && this.selected) this.remove()
      const t = { n: 'note', p: 'pen', v: 'select', h: 'pan' }[e.key]
      if (t) this.tool(t)
    })
    listen(area, 'dragover', (e) => e.preventDefault())
    listen(area, 'drop', (e) => {
      e.preventDefault()
      this.upload(e.dataTransfer.files[0], this.coords(e))
    })
    listen(window, 'paste', (e) => {
      if (!area.hidden && !$('dialog').open && e.clipboardData.files.length)
        this.upload(e.clipboardData.files[0])
    })
    this.size = new ResizeObserver(() => {
      if (area.clientWidth) this.fit()
    })
    this.size.observe(area)
    this.refresh = () => this.render()
    this.map.observeDeep(this.refresh)
    this.live = () => this.drawCursors()
    awareness.on('change', this.live)
    this.tool('select')
    this.render()
    this.fit()
  }
  destroy() {
    this.ctrl.abort()
    this.deselect()
    this.size.disconnect()
    this.map.unobserveDeep(this.refresh)
    this.awareness.off('change', this.live)
    this.undo.destroy()
    world.replaceChildren()
    cursors.replaceChildren()
  }
  tool(t) {
    this.deselect()
    if (this.viewer) t = 'pan'
    this.active = t
    area.dataset.tool = t
    for (const b of document.querySelectorAll('[data-tool]'))
      b.classList.toggle('active', b.dataset.tool === t)
    this.options()
  }
  options() {
    const node = $('#colors'),
      item = this.map.get(this.selected)
    node.replaceChildren()
    const isPen = this.active === 'pen' || item?.get('kind') === 'ink'
    const isNote = this.active === 'note' || item?.get('kind') === 'note'
    if (isNote || isPen) {
      const field = isPen ? 'ink' : 'tone'
      ;(isPen ? ink : tones).forEach((c, i) => {
        const b = button(
          null,
          'Colour ' + (i + 1),
          () => {
            this[field] = i
            item?.set(field, i)
            this.options()
          },
          'swatch',
        )
        b.style.background = c
        b.classList.toggle('chosen', i === (item?.get(field) ?? this[field]))
        node.append(b)
      })
    }
    if (item) {
      if (isNote) node.append(button('PencilLine', 'Edit note', () => this.edit(this.selected)))
      node.append(button('Trash2', 'Delete item', () => this.remove()))
    }
    node.hidden = !node.childElementCount
    icons()
  }
  deselect() {
    if (this.editing) {
      this.editing.destroy()
      this.editing = null
      this.awareness.setLocalStateField('cursor', null)
    }
    this.nodes.get(this.selected)?.classList.remove('selected', 'editing')
    this.selected = null
    this.options()
  }
  select(id) {
    if (id === this.selected) return
    this.deselect()
    this.selected = id
    this.nodes.get(id).classList.add('selected')
    this.options()
  }
  edit(id) {
    if (this.viewer) return
    if (this.editing) return this.editing.focus()
    this.select(id)
    const node = this.nodes.get(id)
    node.classList.add('editing')
    this.editing = editor(node, this.map.get(id).get('body'), this.awareness, true)
    this.editing.focus()
    this.editing.dispatch({ selection: { anchor: this.editing.state.doc.length } })
    this.editing.dom.onkeydown = (e) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        e.stopPropagation()
        this.deselect()
      }
    }
  }
  remove() {
    const id = this.selected
    this.deselect()
    this.map.delete(id)
  }
  render() {
    for (const [id, node] of this.nodes)
      if (!this.map.has(id)) {
        if (id === this.selected) this.deselect()
        node.remove()
        this.nodes.delete(id)
      }
    for (const [id, item] of this.map) {
      const kind = item.get('kind')
      let node = this.nodes.get(id)
      if (!node) {
        node = el('div', 'object')
        node.dataset.id = id
        node.dataset.kind = kind
        if (kind === 'note') {
          node.append(el('div', 'body'))
          node.ondblclick = () => this.edit(id)
        } else if (kind === 'summit' || kind === 'image') {
          const img = el('img')
          img.draggable = false
          img.alt = kind === 'summit' ? 'Mountain trail at sunset' : 'Shared image'
          const src = item.get('src')
          if (kind === 'summit') img.src = '/summit.svg'
          else if (/^data:image\/(jpeg|png|webp);base64,/.test(src)) img.src = src
          node.append(img)
        } else if (kind === 'palette') {
          const row = el('div', 'palette')
          palette.forEach((c) => {
            const swatch = el('div')
            swatch.style.background = c
            row.append(swatch)
          })
          node.append(
            row,
            el('div', 'palette-label', 'Trail colours'),
            el('small', '', '01 — Dusk'),
          )
        } else if (kind === 'ink') node.append(line(item.get('path'), ink[item.get('ink')]))
        if (kind === 'note' || kind === 'image') node.append(el('div', 'resize'))
        this.nodes.set(id, node)
        world.append(node)
      }
      if (kind === 'note') {
        node.style.background = tones[item.get('tone')]
        const text = item.get('body').toString()
        if (node.firstChild.textContent !== text) node.firstChild.textContent = text
      }
      if (kind === 'ink') node.querySelector('path').setAttribute('stroke', ink[item.get('ink')])
      Object.assign(node.style, {
        left: px(item.get('x')),
        top: px(item.get('y')),
        width: px(item.get('w')),
        height: px(item.get('h')),
        transform: 'rotate(' + (item.get('angle') || 0) + 'deg)',
      })
    }
    $('#empty').hidden = this.map.size > 0
    $('#undo').disabled = !this.undo.canUndo()
    $('#redo').disabled = !this.undo.canRedo()
  }
  fit() {
    const items = [...this.map.values()]
    const W = area.clientWidth,
      H = area.clientHeight
    const bound = (axis, dim) => [
      Math.min(...items.map((i) => i.get(axis))),
      Math.max(...items.map((i) => i.get(axis) + i.get(dim))),
    ]
    const [l, r] = items.length ? bound('x', 'w') : [0, W],
      [t, b] = items.length ? bound('y', 'h') : [0, H]
    this.z = items.length ? clamp(Math.min((W - 78) / (r - l), (H - 193) / (b - t)), 0.06, 1.32) : 1
    this.x = (W - (l + r) * this.z) / 2
    this.y = (H - (t + b) * this.z) / 2 + 13
    this.transform()
  }
  zoom(f, x = area.clientWidth / 2, y = area.clientHeight / 2) {
    const z = clamp(this.z * f, 0.06, 4)
    this.x = x - ((x - this.x) * z) / this.z
    this.y = y - ((y - this.y) * z) / this.z
    this.z = z
    this.transform()
  }
  transform() {
    world.style.transform = 'translate(' + px(this.x) + ',' + px(this.y) + ') scale(' + this.z + ')'
    area.style.backgroundPosition = px(this.x) + ' ' + px(this.y)
    area.style.backgroundSize =
      px(clamp(22 * this.z, 12, 42)) + ' ' + px(clamp(22 * this.z, 12, 42))
    $('#scale').textContent = Math.round(this.z * 100) + '%'
    this.drawCursors()
  }
  drawCursors() {
    cursors.replaceChildren()
    for (const [id, s] of this.awareness.getStates()) {
      if (s.boardId !== this.id || !s.point || !s.user || id === this.doc.clientID) continue
      const c = el('div', 'cursor', String(s.user.name).slice(0, 28))
      c.style.left = px(s.point.x * this.z + this.x)
      c.style.top = px(s.point.y * this.z + this.y)
      if (/^#[0-9a-f]{6}$/i.test(s.user.color))
        c.style.backgroundColor = c.style.borderColor = s.user.color
      cursors.append(c)
    }
  }
  coords(e) {
    const r = area.getBoundingClientRect()
    return {
      x: Math.round((e.clientX - r.left - this.x) / this.z),
      y: Math.round((e.clientY - r.top - this.y) / this.z),
    }
  }
  down(e) {
    if (this.drag || e.target.closest('.float,.cm-editor') || e.button === 2) return
    const pos = this.coords(e)
    if (this.active === 'note') {
      e.preventDefault()
      const id = crypto.randomUUID()
      this.map.set(
        id,
        record({
          kind: 'note',
          x: pos.x - 110,
          y: pos.y - 84,
          w: 220,
          h: 168,
          tone: this.tone,
          body: new Y.Text(),
        }),
      )
      this.tool('select')
      this.edit(id)
      return
    }
    const node = e.target.closest('.object')
    const d = (this.drag = { ...pos, pointer: e.pointerId, cx: e.clientX, cy: e.clientY })
    if (this.active === 'pen') {
      d.path = 'M0 0 l.1 .1'
      d.points = [pos]
      d.svg = line(d.path, ink[this.ink])
      d.svg.style.left = px(pos.x)
      d.svg.style.top = px(pos.y)
      world.append(d.svg)
    } else if (this.active === 'select' && node && e.button === 0) {
      const id = node.dataset.id
      this.select(id)
      const item = (d.item = this.map.get(id))
      d.resize = e.target.classList.contains('resize')
      d.left = item.get('x')
      d.top = item.get('y')
      d.w = item.get('w')
      d.h = item.get('h')
      this.undo.stopCapturing()
    } else {
      this.deselect()
      d.left = this.x
      d.top = this.y
    }
    e.target.setPointerCapture(e.pointerId)
  }
  move(e) {
    const pt = this.coords(e),
      d = this.drag
    if (!this.last || Date.now() - this.last > 47) {
      this.last = Date.now()
      this.awareness.setLocalStateField('point', pt)
    }
    if (!d || d.pointer !== e.pointerId) return
    const dx = pt.x - d.x,
      dy = pt.y - d.y
    if (d.svg) {
      d.points.push(pt)
      d.path += ' L' + dx + ' ' + dy
      d.svg.firstChild.setAttribute('d', d.path)
    } else if (d.item) {
      if (!this.map.has(this.selected)) return
      this.doc.transact(() => {
        if (d.resize) {
          d.item.set('w', Math.max(125, d.w + dx))
          d.item.set(
            'h',
            d.item.get('kind') === 'note'
              ? Math.max(92, d.h + dy)
              : Math.round((d.h * d.item.get('w')) / d.w),
          )
        } else {
          d.item.set('x', d.left + dx)
          d.item.set('y', d.top + dy)
        }
      })
    } else {
      this.x = d.left + e.clientX - d.cx
      this.y = d.top + e.clientY - d.cy
      this.transform()
    }
  }
  up(e) {
    const d = this.drag
    if (!d || d.pointer !== e.pointerId) return
    this.drag = null
    if (d.svg) {
      d.svg.remove()
      const xs = d.points.map((p) => p.x),
        ys = d.points.map((p) => p.y)
      const x = Math.min(...xs) - 4,
        y = Math.min(...ys) - 4,
        w = Math.max(...xs) - x + 4,
        h = Math.max(...ys) - y + 4
      const path =
        d.points.map((p, i) => (i ? 'L' : 'M') + (p.x - x) + ' ' + (p.y - y)).join(' ') + ' l.1 .1'
      this.undo.stopCapturing()
      this.map.set(crypto.randomUUID(), record({ kind: 'ink', x, y, w, h, path, ink: this.ink }))
    }
  }
  async upload(file, pt) {
    if (this.viewer) return
    if (!file) return
    if (!/^image\/(jpeg|png|webp|gif)$/.test(file.type) || file.size > 12000000)
      return toast('Choose a JPG, PNG, GIF or WebP under 12 MB.')
    try {
      const image = await createImageBitmap(file)
      if (this.ctrl.signal.aborted) return
      const factor = Math.min(1, 1280 / Math.max(image.width, image.height))
      const canvas = el('canvas')
      canvas.width = Math.max(1, Math.round(image.width * factor))
      canvas.height = Math.max(1, Math.round(image.height * factor))
      canvas.getContext('2d').drawImage(image, 0, 0, canvas.width, canvas.height)
      image.close()
      const src = canvas.toDataURL('image/webp', 0.82)
      const w = Math.min(320, (320 * canvas.width) / canvas.height),
        h = Math.round((w * canvas.height) / canvas.width)
      const x = (pt?.x ?? (area.clientWidth / 2 - this.x) / this.z) - w / 2,
        y = (pt?.y ?? (area.clientHeight / 2 - this.y) / this.z) - h / 2
      const id = crypto.randomUUID()
      this.map.set(id, record({ kind: 'image', x, y, w, h, src }))
      this.tool('select')
      this.select(id)
    } catch {
      toast('Could not open this image.')
    }
  }
}
