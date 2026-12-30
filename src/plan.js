import * as Y from 'yjs'
import { record } from './model.js'
import { $, button, el, icons, initials, toast } from './ui.js'
import { colors } from './sharing.js'

import { stages } from './plan-changes.js'
import { planDialog } from './plan-dialog.js'

function progress(items) {
  let total = 0,
    done = 0
  for (const item of items) {
    const sub = progress(item.get('children'))
    total += 1 + sub.total
    done += Number(item.get('status') === 'Completed') + sub.done
  }
  return { total, done }
}
// Nested Y.Arrays preserve sibling order and give concurrent additions independent identities.
function badge(name, color) {
  const tag = el('span', 'avatar planAssignee', initials(name))
  tag.style.background = colors.includes(color) ? color : colors[0]
  tag.title = 'Assigned to ' + name
  tag.setAttribute('role', 'img')
  tag.setAttribute('aria-label', tag.title)
  return tag
}

export function projectPlan({
  doc,
  project,
  viewer,
  modal,
  expand,
  removeAction,
  build,
  openFeature,
  planner,
  members,
}) {
  const root = doc.getArray('plan')
  const area = $('#plan')
  const page = $('#fullPlan')
  const collapsed = new Set()
  let pageVisible = false
  let pageScroll = 0
  const descriptionOf = (item) => String(item?.get('description') || '').slice(0, 4000)
  $('#fullBrief').onclick = editDescription
  $('#fullPlanAI').hidden = $('#fullAddPhase').hidden = viewer
  const meta = doc.getMap('meta')
  const description = () => String(meta.get('description') || '').slice(0, 4000)
  function editDescription() {
    const initial = description()
    modal(
      'Project description',
      '<p>Describe what you’re building, who it’s for and what it needs to do. Everyone in this project can read it. New Build drafts include it for review.</p>' +
        '<textarea id="projectDescription" aria-label="Project description" rows="9" maxlength="4000" placeholder="What should the app do for its users?"></textarea>' +
        '<div id="descriptionConflict" hidden><p>Latest saved description</p><div></div></div>',
      viewer ? 'Close' : 'Save',
      (value) => {
        if (viewer || value === initial || value === description()) return
        if (description() !== initial) {
          $('#descriptionConflict').hidden = false
          $('#descriptionConflict div').textContent = description() || 'Description cleared'
          throw Error(
            'A teammate edited the description. Copy your changes and reopen it to merge them.',
          )
        }
        if (value) meta.set('description', value)
        else meta.delete('description')
      },
    )
    const field = $('#projectDescription')
    field.readOnly = viewer
    field.value = initial
  }
  const summary = button('FileText', 'Project description', editDescription, 'planDescription')
  const heading = el('span')
  summary.append(heading)
  function showDescription() {
    const hasDescription = !!description()
    summary.hidden = $('#fullBrief').hidden = viewer && !hasDescription
    $('#fullBrief strong').textContent = hasDescription
      ? 'Project description'
      : 'Add project description'
    heading.textContent = hasDescription ? 'Project description' : 'Add project description'
  }
  showDescription()
  meta.observe(showDescription)
  const key = (id) => 'plan:' + project + ':' + id
  function edit(list, depth, item, parent) {
    const phase = depth === 0
    const kind = phase ? 'phase' : depth === 1 ? 'feature' : 'subfeature'
    const name = item?.get('name') || ''
    const initialDetail = descriptionOf(item)
    const prevStatus = item?.get('status') || stages[0][0]
    const prevOwner = item?.get('owner') || ''
    const choices = members()
    let suggested = false
    modal(
      (item ? 'Edit ' : 'Add ') + kind,
      '<label>Title<input aria-label="Title" required maxlength="96" placeholder="Short title for the sidebar"></label>' +
        '<label>Description<textarea id="itemDescription" rows="4" maxlength="4000" placeholder="What needs to happen? Include requirements and acceptance criteria."></textarea></label>' +
        (phase
          ? ''
          : '<label>Status<select id="planStatus"></select></label><label>Assigned to<input id="planOwner" placeholder="Optional name" maxlength="48"></label><div id="planMembers"></div>'),
      item ? 'Save' : 'Add ' + kind,
      (value) => {
        if (!value) throw Error('Enter a title.')
        if (
          (parent && !parent.list.toArray().includes(parent.item)) ||
          (item && !list.toArray().includes(item))
        )
          throw Error('This item was removed.')
        const detail = $('#itemDescription').value.trim()
        if (
          item &&
          ((value !== name && item.get('name') !== name && value !== item.get('name')) ||
            (detail !== initialDetail &&
              descriptionOf(item) !== initialDetail &&
              detail !== descriptionOf(item)))
        )
          throw Error(
            'A teammate changed this title or description. Copy your edits and reopen the item to merge the changes.',
          )
        const values = { name: value, description: detail }
        if (!phase) {
          values.status = $('#planStatus').value
          values.owner = $('#planOwner').value.trim()
          values.ownerColor = choices.find((member) => member.name === values.owner)?.color || ''
        }
        if (!item) {
          expand()
          if (parent) {
            localStorage.removeItem(key(parent.item.get('id')))
            collapsed.delete(parent.item.get('id'))
          }
          const id = crypto.randomUUID()
          list.push([record({ ...values, id, children: new Y.Array() })])
          requestAnimationFrame(() =>
            (pageVisible ? page : area)
              .querySelector('[data-plan-id="' + id + '"]')
              ?.scrollIntoView({ block: 'nearest' }),
          )
        } else {
          // Preserve a teammate's concurrent change to an untouched field.
          doc.transact(() => {
            if (value !== name) item.set('name', value)
            if (detail !== initialDetail) item.set('description', detail)
            if (!phase && values.status !== prevStatus) {
              item.set('status', values.status)
              item.set('buildRef', crypto.randomUUID())
            }
            if (!phase && values.owner !== prevOwner && !(suggested && item.get('owner'))) {
              item.set('buildRef', crypto.randomUUID())
              item.set('owner', values.owner)
              item.set('ownerColor', values.ownerColor)
            }
          })
        }
      },
    )
    $('#itemDescription').value = initialDetail
    const input = $('#fields input')
    input.value = item
      ? name
      : (phase ? 'Phase ' : depth === 1 ? 'Feature ' : 'Subfeature ') + (list.length + 1)
    input.select()
    if (!phase) {
      for (const [stage] of stages) $('#planStatus').add(new Option(stage, stage))
      $('#planStatus').value = prevStatus
      const owner = $('#planOwner')
      owner.value = prevOwner
      owner.oninput = () => {
        suggested = false
      }
      $('#planStatus').onchange = () => {
        if ($('#planStatus').value === 'In progress' && !owner.value.trim() && choices.length) {
          owner.value = choices[0].name
          suggested = true
        } else if (suggested) {
          owner.value = ''
          suggested = false
        }
      }
      for (const [index, member] of choices.entries()) {
        const pick = button(null, 'Assign to ' + member.name, () => {
          suggested = false
          owner.value = member.name
        })
        pick.append(badge(member.name, member.color), el('span', '', index ? member.name : 'Me'))
        $('#planMembers').append(pick)
      }
    }
    if (item)
      removeAction(
        kind,
        name,
        () => {
          const index = list.toArray().indexOf(item)
          if (index >= 0) list.delete(index)
        },
        'All nested items will also be removed.',
      )
  }
  // Drafts can outlive a project switch. Resolve the shared ID against the current
  // document, never against a title (which can repeat across phases).
  function findFeature(items, id) {
    for (const item of items) {
      if (item.get('id') === id && items !== root) return item
      const child = findFeature(item.get('children'), id)
      if (child) return child
    }
  }
  function prepareBuild(target) {
    const item = findFeature(root, target.id)
    const me = members()[0]
    const unchanged = () =>
      item &&
      item.get('name') === target.name &&
      descriptionOf(item) === target.description &&
      item.get('status') === target.status &&
      item.get('owner') === target.owner &&
      item.get('buildRef') === target.buildRef
    if (viewer || !me || !unchanged()) return
    return () => {
      // A teammate may have reassigned or removed the feature during agent startup.
      if (!unchanged() || findFeature(root, target.id) !== item)
        return toast('Build started. The feature changed, so its assignment was left alone.')
      // Only this opaque identifier syncs. The session ID stays on the builder's machine.
      const buildRef = crypto.randomUUID()
      doc.transact(() => {
        item.set('buildRef', buildRef)
        item.set('status', 'In progress')
        item.set('owner', me.name)
        item.set('ownerColor', me.color)
      })
      return buildRef
    }
  }
  function start(item, ancestors) {
    const path = [...ancestors.map((a) => a.get('name')), item.get('name')].join(' › ')
    const feature = ancestors.length
      ? {
          id: item.get('id'),
          name: item.get('name'),
          description: descriptionOf(item),
          status: item.get('status'),
          owner: item.get('owner'),
          buildRef: item.get('buildRef'),
        }
      : null
    const outline = []
    function add(task, depth) {
      const status = task === item && feature ? 'In progress' : task.get('status')
      outline.push(
        '  '.repeat(depth) + '- ' + task.get('name') + (status ? ' (' + status + ')' : ''),
      )
      if (descriptionOf(task))
        outline.push(
          ...descriptionOf(task)
            .split('\n')
            .map((line) => '  '.repeat(depth + 1) + line),
        )
      for (const child of task.get('children')) add(child, depth + 1)
    }
    add(item, 0)
    const draft = () =>
      build(
        item.get('name'),
        path,
        [
          'Build ' + path + '.',
          '',
          ...(description() ? ['Project description', description(), ''] : []),
          ...ancestors
            .filter((a) => descriptionOf(a))
            .map((a) => 'Context for ' + a.get('name') + ' — ' + descriptionOf(a)),
          'Project plan',
          ...outline,
          '',
          'Check the existing implementation first. Ignore hidden .collabcode snapshots and demo notes when determining requirements. Work only on the selected scope. Skip work that is blocked, in review, awaiting merge or completed. If requirements are unclear, ask before editing. Run relevant tests and summarise changes.',
        ].join('\n'),
        feature,
      )
    if (feature?.status === 'In progress') openFeature(feature, members()[0]?.name, draft)
    else draft()
  }
  function draw(list, container, depth = 0, ancestors = [], full = false) {
    for (const item of list) {
      const children = item.get('children')
      const id = item.get('id')
      const name = String(item.get('name'))
      const row = el('div', 'planRow' + (depth === 0 ? ' phase' : ''))
      row.dataset.planId = id
      const branch = el('div', 'planBranch')
      const toggle = button(
        'ChevronRight',
        'Toggle ' + name,
        () => {
          const collapse = !branch.hidden
          if (full) {
            if (collapse) collapsed.add(id)
            else collapsed.delete(id)
          } else localStorage[key(id)] = collapse ? '1' : '0'
          branch.hidden = collapse
          toggle.setAttribute('aria-expanded', String(!collapse))
        },
        'planToggle',
      )
      branch.hidden = full ? collapsed.has(id) : localStorage[key(id)] === '1'
      toggle.setAttribute('aria-expanded', String(!branch.hidden))
      if (!children.length) toggle.hidden = true
      const inProgress = depth > 0 && item.get('status') === 'In progress'
      const details = button(
        null,
        viewer ? name : (inProgress ? 'Open chat for ' : 'Edit ') + name,
        () =>
          viewer ? toggle.click() : inProgress ? start(item, ancestors) : edit(list, depth, item),
        'planTitle',
      )
      details.append(el('span', 'itemTitle', name))
      details.title = name
      if (full && descriptionOf(item)) details.append(el('span', 'itemDetail', descriptionOf(item)))
      if (depth === 0) {
        const { done, total } = progress(children)
        if (total) details.append(el('small', 'planCount', done + '/' + total))
      } else {
        const [stage, color] = stages.find(([s]) => s === item.get('status')) || stages[0]
        const status = el('small', 'planTag', stage)
        status.style.color = color
        details.append(status)
        details.title = [inProgress && !viewer ? 'Open chat' : '', name, stage, item.get('owner')]
          .filter(Boolean)
          .join(' · ')
      }
      row.append(toggle, details)
      if (full && viewer && !children.length) details.disabled = true
      if (depth && item.get('owner')) {
        row.append(badge(String(item.get('owner')), item.get('ownerColor')))
      }
      if (!viewer)
        row.append(
          inProgress
            ? button('PencilLine', 'Edit ' + name, () => edit(list, depth, item), 'planAdd')
            : button('Play', 'Build ' + name, () => start(item, ancestors), 'planBuild'),
          button(
            'Plus',
            (depth ? 'Add subfeature to ' : 'Add feature to ') + name,
            () => edit(children, depth + 1, null, { item, list }),
            'planAdd',
          ),
        )
      if (full && !viewer) {
        const launch = row.querySelector('.planBuild')
        if (launch) launch.append('Build')
        if (inProgress) {
          const resume = button(
            'MessagesSquare',
            'Go to active chat for ' + name,
            () => start(item, ancestors),
            'openBuildChat',
          )
          resume.append('Chat')
          row.insertBefore(resume, row.querySelector('.planAdd'))
        }
      }
      container.append(row)
      if (children.length) {
        container.append(branch)
        draw(children, branch, depth + 1, [...ancestors, item], full)
      }
    }
  }
  const add = () => edit(root, 0)
  $('#fullAddPhase').onclick = $('#addphase').onclick = add
  const ai = $('#planAI')
  ai.disabled = viewer
  const propose = (reply, task, direct) => {
    if (viewer) return
    planDialog({
      doc,
      project,
      modal,
      planner,
      members,
      reply,
      task,
      direct,
      reveal(ids) {
        expand()
        for (const id of ids) {
          localStorage.removeItem(key(id))
          collapsed.delete(id)
        }
        render()
      },
    })
  }
  $('#fullPlanAI').onclick = ai.onclick = () => propose()
  function renderPage() {
    const sheet = document.createDocumentFragment()
    const { done, total } = progress(root)
    $('#planProgress').textContent =
      total - root.length ? done + ' of ' + (total - root.length) + ' features complete' : ''
    draw(root, sheet, 0, [], true)
    if (!root.length)
      sheet.append(
        el(
          'p',
          'emptytree',
          viewer ? 'No phases yet' : 'Add a phase or use Plan with AI to get started.',
        ),
      )
    page.replaceChildren(sheet)
  }
  function displayPage(visible) {
    if (pageVisible === visible) return
    pageVisible = visible
    if (visible) {
      renderPage()
      icons()
      $('#planScroll').scrollTop = pageScroll
    } else {
      pageScroll = $('#planScroll').scrollTop
      page.replaceChildren()
    }
  }
  function render() {
    const scroll = area.scrollTop
    area.replaceChildren(summary)
    draw(root, area)
    area.scrollTop = scroll
    if (pageVisible) renderPage()
    if (!root.length) {
      if (viewer) area.append(el('small', 'emptytree', 'No phases yet'))
      else {
        const b = button('Plus', 'Create first phase', add, 'sidebtn emptyPlan')
        b.append('Add first phase')
        area.append(b)
      }
    }
    icons()
  }
  root.observeDeep(render)
  render()
  return {
    prepareBuild,
    displayPage,
    propose,
    dispose: () => {
      ai.disabled = true
      ai.onclick =
        $('#fullPlanAI').onclick =
        $('#fullAddPhase').onclick =
        $('#fullBrief').onclick =
          null
      page.replaceChildren()
      root.unobserveDeep(render)
      meta.unobserve(showDescription)
    },
  }
}
