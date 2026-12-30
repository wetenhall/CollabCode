import { test } from 'node:test'
import assert from 'node:assert/strict'
import * as Y from 'yjs'
import { planSnapshot, reviewPlan } from '../src/plan-changes.js'

const change = (action, id, value = '', parent = '', before = '') => ({
  action,
  id,
  value,
  parent,
  before,
})
function sample() {
  const doc = new Y.Doc()
  const review = (...changes) =>
    reviewPlan(planSnapshot(doc), { summary: 'Example', changes }, [
      { name: 'Ben', color: '#abcdef' },
    ])
  review(
    change('add', 'a', 'First'),
    change('add', 'b', 'Maps', 'a'),
    change('add', 'c', 'Filter', 'b'),
    change('add', 'd', 'Second'),
  ).apply()
  const root = doc.getArray('plan')
  return { root, doc, review }
}
test('a late invalid operation, cycle, invalid assignment or invalid status leaves the entire plan unchanged', () => {
  const { root, review } = sample()
  const original = root.toJSON()
  for (const c of [
    change('move', 'i2', '', 'i3'),
    change('move', 'i2'),
    change('assign', 'i2', 'Unknown'),
    change('status', 'i2', 'Shipped'),
    change('remove', 'i7'),
    change('rename', 'i2', ' '),
    change('add', 'i3', 'duplicate'),
    change('move', 'i2', '', 'i4', 'i3'),
  ]) {
    assert.throws(() => review(change('rename', 'i1', 'Should never appear'), c))
    assert.deepEqual(root.toJSON(), original)
  }
})
test('approved ordering and nested moves preserve build links, descendants and IDs in one shared update', () => {
  const { doc, root, review } = sample()
  const feature = root.get(0).get('children').get(0)
  feature.set('buildRef', 'active')
  const original = feature.toJSON()
  const preview = review(
    change('move', 'i4', '', '', 'i1'),
    change('move', 'i2', '', 'i4'),
    change('rename', 'i3', 'Surface'),
  )
  let updates = 0
  doc.on('update', () => updates++)
  preview.apply()
  assert.equal(updates, 1)
  const copy = root.get(0).get('children').get(0).toJSON()
  original.children[0].name = 'Surface'
  assert.deepEqual(copy, original)
  assert.throws(() => preview.apply())
})
test('completed work, deletion and stale proposals are protected', () => {
  const { doc, root, review } = sample()
  const proposal = review(change('status', 'i2', 'Completed'), change('remove', 'i4'))
  assert.throws(() => proposal.apply())
  assert.equal(root.length, 2)
  proposal.apply(true)
  assert.equal(root.length, 1)
  assert.equal(root.get(0).get('children').get(0).get('status'), 'Completed')
  const stale = review(change('remove', 'i1'))
  assert.deepEqual(stale.rows[0].children, ['Maps', 'Maps › Filter'])
  doc.getMap('meta').set('description', 'Different goals')
  assert.throws(() => stale.apply(true), /changed/)
  assert.equal(root.length, 1)
})

test('description changes preview separately and preserve scope, assignments and chat links', () => {
  const { root, doc, review } = sample()
  const item = root.get(0).get('children').get(0)
  item.set('owner', 'Ben')
  item.set('buildRef', 'linked')
  const detail = 'Show the start point.\nKeep stats visible offline.'
  const proposal = review(
    change('describe', 'i1', 'Pilot'),
    change('rename', 'i2', 'Trail details'),
    change('describe', 'i2', detail),
    change('add', 'n1', 'Mobile', 'i2'),
    change('describe', 'n1', 'Test on a phone.'),
  )
  assert.equal(item.get('description'), undefined)
  assert.equal(proposal.rows[2].detail, detail)
  proposal.apply()
  assert.equal(item.get('owner'), 'Ben')
  assert.equal(item.get('buildRef'), 'linked')
  assert.equal(item.get('children').get(1).get('description'), 'Test on a phone.')
  assert.equal(planSnapshot(doc).context.items[1].description, detail)
  assert.throws(() => review(change('describe', 'i2', 'x'.repeat(4001))))
  assert.throws(() => review(change('describe', 'i2', '')).apply())
  const pending = review(change('describe', 'i2', 'New scope'))
  item.set('description', 'Changed by someone else')
  assert.throws(() => pending.apply(), /changed/)
})

test('saved proposals with positional IDs reject an intervening reorder before import', () => {
  const { doc, review } = sample()
  const base = planSnapshot(doc)
  const proposal = {
    summary: 'Shorten title',
    expectedOutline: base.context.items,
    changes: [change('rename', 'i2', 'New title')],
  }
  assert.equal(reviewPlan(base, proposal, []).rows.length, 1)
  review(change('move', 'i4', '', '', 'i1')).apply()
  assert.throws(() => reviewPlan(planSnapshot(doc), proposal, []), /different outline/)
})
