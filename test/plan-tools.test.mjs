import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { once } from 'node:events'
import * as Y from 'yjs'
import { registerPlanTools, planToolRequest } from '../src/plan-tools.js'

test('plan tools stage only fresh proposals for the requesting session and cannot apply them', async (t) => {
  const server = createServer(planToolRequest)
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => server.close())
  const doc = new Y.Doc()
  t.after(() => doc.destroy())
  const project = { doc, root: 'active', awareness: { getStates: () => new Map() } }
  const messages = []
  function session() {
    const api = registerPlanTools('http://127.0.0.1:' + server.address().port, project, (m) =>
      messages.push(m),
    )
    t.after(api.dispose)
    const { url, http_headers } = api.settings.config['mcp_servers.collabcode']
    async function call(name, args = {}, headers = http_headers) {
      const res = await fetch(url, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'tools/call',
          params: { name, arguments: args },
        }),
      })
      if (!res.ok) return res.status
      const { result } = await res.json()
      if (result.isError) return 'refused'
      return JSON.parse(result.content[0].text)
    }
    return { call, headers: http_headers, dispose: api.dispose }
  }
  const a = session(),
    b = session()
  const read = 'read_project_plan',
    propose = 'propose_project_plan'
  assert.equal(await a.call(read, {}, {}), 403)
  assert.equal(await a.call(read, {}, { ...a.headers, origin: 'https://example.com' }), 403)
  const proposal = {
    revision: (await a.call(read)).revision,
    summary: 'Add phase',
    changes: [{ action: 'add', id: 'n', value: 'First', parent: '', before: '' }],
  }
  await b.call(read)
  assert.equal(await b.call(propose, proposal), 'refused')
  doc.getMap('meta').set('description', 'Changed')
  assert.equal(await a.call(propose, proposal), 'refused')
  proposal.revision = (await a.call(read)).revision
  assert.equal(await a.call('apply_project_plan', proposal), 'refused')
  assert.deepEqual(messages, [])
  assert.match(await a.call(propose, proposal), /review/)
  assert.equal(await a.call(propose, proposal), 'refused')
  assert.equal(messages.length, 1)
  assert.deepEqual(messages[0].planProposal.proposal.changes, proposal.changes)
  assert.equal(doc.getArray('plan').length, 0)
  project.remote = { role: 'viewer' }
  assert.equal(await b.call(read), 'refused')
  project.remote = null
  project.root = 'another'
  assert.equal(await a.call(read), 'refused')
  a.dispose()
  assert.equal(await a.call(read), 403)
})
