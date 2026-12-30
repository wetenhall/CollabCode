import { createInterface } from 'node:readline'
import { randomUUID } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { join } from 'node:path'

let threadId, model, turnId, question, planning, tools
let turns = []
const db = new DatabaseSync(join(process.env.CC_FAKE_CODEX, 'state_5.sqlite'))
db.exec(
  'PRAGMA busy_timeout=2000; CREATE TABLE IF NOT EXISTS threads(id TEXT, cwd TEXT, name TEXT, title TEXT, source TEXT, archived INTEGER, updated_at INTEGER); CREATE TABLE IF NOT EXISTS fake_sessions(id TEXT PRIMARY KEY, turns TEXT)',
)
function save() {
  db.prepare('INSERT OR REPLACE INTO fake_sessions VALUES(?,?)').run(
    threadId,
    JSON.stringify(turns),
  )
  db.prepare('DELETE FROM threads WHERE id=?').run(threadId)
  db.prepare('INSERT INTO threads VALUES(?,?,?,?,?,?,?)').run(
    threadId,
    process.cwd(),
    null,
    turns[0].items[0].content?.[0].text || 'Session',
    'appServer',
    0,
    Date.now(),
  )
}
const write = (obj) => console.log(JSON.stringify(obj))
const notify = (method, params) => write({ method, params: { threadId, turnId, ...params } })
const finish = (status = 'completed') => notify('turn/completed', { turn: { id: turnId, status } })
function answer(text) {
  const id = randomUUID()
  notify('item/agentMessage/delta', { itemId: id, delta: text.slice(0, 10) })
  notify('item/completed', { item: { type: 'agentMessage', id, text } })
  turns.push({
    id: turnId,
    status: 'completed',
    items: [
      { id: randomUUID(), type: 'userMessage', content: [{ type: 'text', text: question }] },
      { type: 'agentMessage', id, text },
    ],
  })
  if (!planning) save()
  finish()
}
createInterface({ input: process.stdin }).on('line', async (line) => {
  const { id, method, params, result } = JSON.parse(line)
  const respond = (result) => write({ id, result })
  if (method === 'initialize') respond({})
  if (method === 'thread/start' || method === 'thread/resume' || method === 'thread/fork') {
    planning = params.ephemeral === true
    tools = params.config?.['mcp_servers.collabcode']
    if (
      params.sandbox !== (planning ? 'read-only' : 'workspace-write') ||
      params.approvalPolicy !== (planning ? 'never' : 'on-request') ||
      (planning && (params.threadId || !params.developerInstructions.includes('human review'))) ||
      params.approvalsReviewer !== 'user' ||
      params.cwd !== process.cwd()
    )
      process.exit(1)
    threadId = params.threadId || randomUUID()
    if (params.threadId) {
      const record = db.prepare('SELECT turns FROM fake_sessions WHERE id=?').get(threadId)
      turns = record
        ? JSON.parse(record.turns)
        : [{ items: [{ id: 'answer', type: 'agentMessage', text: 'Resumed ' + threadId }] }]
      if (method === 'thread/fork') {
        const cutoff = turns.findIndex((turn) => turn.id === params.lastTurnId)
        if (cutoff < 0) process.exit(1)
        turns = turns.slice(0, cutoff + 1)
        threadId = randomUUID()
        save()
      }
    }
    model = params.model || 'gpt-6.3-astra'
    respond({
      thread: {
        id: threadId,
        turns,
      },
      model,
    })
  }
  if (method === 'turn/start') {
    if (params.threadId !== threadId) process.exit(1)
    if (params.input[0].text === 'reject launch')
      return write({ id, error: { code: -32602, message: 'Build was rejected' } })
    turnId = randomUUID()
    respond({ turn: { id: turnId } })
    question = params.input[0].text
    if (planning) {
      if (!params.outputSchema?.properties.changes) process.exit(1)
      const { request, description, items, quotedReply, revisionOf } = JSON.parse(question)
      const change = (action, id, value = '', parent = '', before = '') => ({
        action,
        id,
        value,
        parent,
        before,
      })
      if (request === 'wait') return
      if (request === 'invalid') return answer('invalid')
      if (request === 'remove')
        return answer(
          JSON.stringify({
            summary: 'Remove the phase and its nested tasks.',
            changes: [change('remove', 'i1')],
          }),
        )
      if (quotedReply)
        return answer(
          JSON.stringify({
            summary: 'Review the trail search',
            changes: [change('status', 'i2', 'In review')],
          }),
        )
      if (items.length)
        return answer(
          JSON.stringify({
            summary: 'Organise testing',
            changes: [
              change('rename', 'i2', 'Trail search'),
              change('status', 'i2', 'Blocked'),
              change('assign', 'i2', 'Ben'),
              change('add', 'new1', 'Testing'),
              change('move', 'i3', '', 'new1'),
            ],
          }),
        )
      if (!description.includes('cyclists')) process.exit(1)
      return answer(
        JSON.stringify({
          summary: 'Create a trail discovery milestone',
          changes: [
            change('add', 'new1', revisionOf ? 'Find local trails' : 'Discovery'),
            change('add', 'new2', 'Search nearby', 'new1'),
            change('add', 'new3', 'Filter by surface', 'new2'),
          ],
        }),
      )
    }
    if (question === 'Plan the first release for Orbit')
      return write({
        id: 98,
        method: 'item/tool/requestUserInput',
        params: {
          threadId,
          turnId,
          itemId: 'q1',
          questions: [
            {
              id: 'area',
              header: 'Area',
              question: 'Where should we start?',
              options: [
                { label: 'Nearby', description: 'Use your location' },
                { label: 'Search', description: 'Choose a town' },
              ],
            },
            { id: 'goal', header: 'Goal', question: 'What should the first release cover?' },
          ],
        },
      })
    if (question === 'update project') {
      const call = async (name, args = {}) => {
        const res = await fetch(tools.url, {
          method: 'POST',
          headers: { ...tools.http_headers, 'Content-Type': 'application/json' },
          body: JSON.stringify({
            jsonrpc: '2.0',
            id: 1,
            method: 'tools/call',
            params: { name, arguments: args },
          }),
        })
        const { result } = await res.json()
        if (result.isError) throw Error(result.content[0].text)
        return JSON.parse(result.content[0].text)
      }
      try {
        const { revision, items } = await call('read_project_plan')
        return answer(
          await call('propose_project_plan', {
            revision,
            summary: 'Update phase and remove placeholder',
            changes: [
              {
                action: 'rename',
                id: items[0].id,
                value: 'Trail discovery',
                parent: '',
                before: '',
              },
              { action: 'remove', id: items[1].id, value: '', parent: '', before: '' },
            ],
          }),
        )
      } catch (e) {
        return answer('Problem ' + e.message)
      }
    }
    if (question === 'wait') return
    if (question === 'approve?')
      return write({
        id: 99,
        method: 'item/commandExecution/requestApproval',
        params: { command: 'npm test', cwd: process.cwd(), threadId, turnId },
      })
    if (question === 'Explain the route planner') {
      notify('item/completed', {
        item: {
          id: randomUUID(),
          type: 'commandExecution',
          status: 'completed',
          command: 'Read src/routes.ts',
        },
      })
      return answer(
        '## How the route planner works\n\nOrbit turns a sequence of waypoints into a trail you can save and share.\n\n- **Search** chooses a starting point.\n- **The map** draws each segment as you add a stop.\n- **The summary** updates the distance and elevation.\n\nStart with `src/routes.ts` for distance calculations and `src/map.ts` for markers and the route line.',
      )
    }
    answer(
      'AGENT-PROMPT ' + question + ' ' + process.cwd() + ' LAUNCH ' + model + ' <img src="bad">',
    )
  }
  if (method === 'turn/interrupt') {
    respond({})
    finish('interrupted')
  }
  if (id === 98 && !Object.keys(result.answers).length) return answer('Skipped questions')
  if (id === 98)
    answer(
      'Your choices ' + result.answers.area.answers[0] + ' / ' + result.answers.goal.answers[0],
    )
  if (id === 99) answer('Decision ' + result.decision)
})
