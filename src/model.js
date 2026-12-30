import * as Y from 'yjs'
export const isMarkdown = (name) => /\.(md|markdown)$/i.test(name)

// Keep existing shared document IDs and text intact, even when an older
// client stored a filename. Local checkout paths never go through this.
export function documentTitle(name) {
  return String(name)
    .trim()
    .replace(/(?:\.(?:md|markdown|txt|text|csv|json|[cm]?[jt]sx?|css|html?))+$/i, '')
    .trim()
}
export function markdownName(name) {
  const title = documentTitle(name)
  if (!title || /^\.+$/.test(title)) throw Error('Enter a document title.')
  return title + '.md'
}
export function record(fields) {
  const item = new Y.Map()
  for (const [k, v] of Object.entries(fields)) item.set(k, v)
  return item
}
export function newFile(name, content = '') {
  return record({ name, body: new Y.Text(content) })
}
export function seed(doc, name, sample) {
  doc.getMap('meta').set('name', name)
  if (!sample) return
  const board = doc.getMap('board')
  const put = (id, kind, x, y, w, h, other) => board.set(id, record({ kind, x, y, w, h, ...other }))
  put('photo', 'summit', 85, 120, 330, 222, { angle: -3 })
  put('a', 'note', 530, 80, 222, 178, {
    angle: 4,
    tone: 0,
    body: new Y.Text('What if we could find a new trail in just two taps?'),
  })
  put('b', 'note', 175, 402, 217, 164, {
    angle: 2,
    tone: 1,
    body: new Y.Text('Offline first.\n\nThe best trails have no signal.'),
  })
  put('palette', 'palette', 474, 359, 301, 119, { angle: -2 })
  put('arrow', 'ink', 414, 212, 104, 53, {
    path: 'M 2 16 Q 55 70 101 7 M 79 12 L 101 7 L 99 30',
    ink: 0,
  })
  put('underline', 'ink', 545, 510, 142, 29, { path: 'M 1 13 Q 48 -1 137 6 Q 65 12 34 25', ink: 2 })
}

export const sampleFiles = {
  'Project notes.md': `# Orbit

A field guide for finding your next trail.

## The idea
Build a calm place to collect routes and plan hikes together. Start with one great trail and an offline map.

## To do
- [x] Pick a colour palette
- [ ] Sketch the route screen
- [ ] Test the map without reception

## Questions
What should the first view show?
`,
  'To-do.md':
    '# To-do\n\n## Trail planning\n\n- [x] Collect references\n- [ ] Agree on the first route\n- [ ] Test the offline map\n',
}
