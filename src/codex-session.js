import { planSchema, planningInstructions } from './plan-changes.js'
import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'

// A private app-server per open conversation. Only the local console transport can
// start one. The webview cannot proxy arbitrary RPCs or set a sandbox policy.
export function codexSession(command, env, options, send, close, planTools) {
  const { root, model, sessionId, forkTurnId } = options
  const planning = options.planning === true
  const child = spawn(command.path, [...command.args, 'app-server'], {
    cwd: root,
    env,
    windowsHide: true,
    stdio: ['pipe', 'pipe', 'ignore'],
  })
  const requests = new Map(),
    approvals = new Map(),
    questions = new Map(),
    changes = new Map()
  let sequence = 0,
    threadId,
    turnId,
    stopping = false,
    starting = false,
    closed = false
  function stop() {
    if (closed) return
    closed = true
    clearTimeout(timer)
    planTools?.dispose()
    child.stdin.end()
    child.kill()
  }
  function fail(message) {
    if (closed) return
    send({ error: message })
    stop()
    close()
  }
  const timer = setTimeout(
    () => fail('Codex took too long to start. Check your CLI version and sign-in.'),
    30000,
  )
  function write(obj) {
    if (!closed) child.stdin.write(JSON.stringify(obj) + '\n')
  }
  function request(method, params, done) {
    const id = ++sequence
    requests.set(id, done)
    write({ id, method, params })
  }
  function openThread() {
    write({ method: 'initialized' })
    request(
      forkTurnId ? 'thread/fork' : sessionId ? 'thread/resume' : 'thread/start',
      {
        cwd: root,
        config: { 'features.default_mode_request_user_input': true, ...planTools?.settings.config },
        ...(planTools ? { developerInstructions: planTools.settings.developerInstructions } : {}),
        sandbox: planning ? 'read-only' : 'workspace-write',
        approvalPolicy: planning ? 'never' : 'on-request',
        ...(planning ? { ephemeral: true, developerInstructions: planningInstructions } : {}),
        approvalsReviewer: 'user',
        ...(sessionId ? { threadId: sessionId } : {}),
        ...(forkTurnId ? { lastTurnId: forkTurnId } : {}),
        ...(model ? { model } : {}),
      },
      ({ thread, model }) => {
        clearTimeout(timer)
        if (forkTurnId && (thread.id === sessionId || thread.turns?.at(-1)?.id !== forkTurnId))
          return fail('Codex could not branch at that reply. Check your Codex version.')
        threadId = thread.id
        for (const turn of thread.turns || []) {
          for (const it of turn.items || []) item(it, true, turn.id)
          if (turn.status === 'completed') send({ branchPoint: turn.id })
        }
        send({ ready: threadId, model })
      },
    )
  }
  function item(it, done, turn) {
    const { type } = it
    const id = turn + '-' + it.id
    if (type === 'agentMessage' || type === 'plan') {
      if (it.text) send({ id, text: it.text, done, turn })
    } else if (type === 'userMessage' && done) {
      const prompt = it.content
        .filter((c) => c.type === 'text')
        .map((c) => c.text)
        .join('\n')
      if (prompt) send({ prompt })
    } else if (type === 'commandExecution' || type === 'fileChange' || type === 'mcpToolCall') {
      const detail =
        type === 'commandExecution'
          ? [it.command, it.aggregatedOutput].filter(Boolean).join('\n')
          : type === 'fileChange'
            ? it.changes.map((c) => c.path + '\n' + c.diff).join('\n')
            : [it.server, it.tool].join(' · ')
      if (type === 'fileChange' && !done) changes.set(it.id, detail)
      if (done) changes.delete(it.id)
      send({ id, activity: type, detail: detail.slice(0, 16000), status: it.status, done })
    }
  }
  function approval({ method, id, params: p }) {
    if (method === 'item/tool/requestUserInput') {
      const list = p.questions
      if (
        p.threadId !== threadId ||
        p.turnId !== turnId ||
        !Array.isArray(list) ||
        !list.length ||
        list.length > 10 ||
        new Set(list.map((q) => q?.id)).size !== list.length ||
        list.some(
          (q) =>
            !q ||
            q.isSecret ||
            typeof q.id !== 'string' ||
            !q.id ||
            typeof q.header !== 'string' ||
            typeof q.question !== 'string' ||
            (q.options != null &&
              (!Array.isArray(q.options) ||
                q.options.some(
                  (o) =>
                    typeof o?.label !== 'string' ||
                    !o.label.trim() ||
                    o.label.length > 4000 ||
                    typeof o.description !== 'string',
                ))),
        )
      ) {
        write({ id, result: { answers: {} } })
        send({
          notice: 'Skipped a private or unsupported question. Never paste credentials into chat.',
        })
        return
      }
      questions.set(String(id), { id, list })
      send({ questionId: String(id), questions: list })
      return
    }
    if (planning) {
      write({ id, error: { code: -32601, message: 'Planning is read-only.' } })
      return
    }
    const file = method === 'item/fileChange/requestApproval'
    if (file || method === 'item/commandExecution/requestApproval') {
      const detail = file ? changes.get(p.itemId) : p.command
      if (!detail || p.threadId !== threadId || p.turnId !== turnId || detail.length > 32000) {
        write({ id, result: { decision: 'decline' } })
        send({ notice: 'Declined an action without a complete, displayable request.' })
        return
      }
      approvals.set(String(id), id)
      send({ approval: String(id), detail, reason: p.reason, scope: p.grantRoot || p.cwd, file })
    } else {
      write({ id, error: { code: -32601, message: 'Not supported by CollabCode' } })
      send({
        notice:
          'Codex needs an interactive tool that is unavailable here. Use the Codex console in agent settings.',
      })
    }
  }
  function interrupt() {
    if (!turnId) return
    request('turn/interrupt', { threadId, turnId }, () => {})
  }
  function receive(m) {
    if (m.type === 'answer' && questions.has(m.id)) {
      const { id, list } = questions.get(m.id)
      if (
        !Array.isArray(m.answers) ||
        (m.answers.length !== 0 && m.answers.length !== list.length) ||
        m.answers.some((a) => typeof a !== 'string' || !a.trim() || a.length > 4000)
      )
        return
      const answers = Object.fromEntries(m.answers.map((a, i) => [list[i].id, { answers: [a] }]))
      questions.delete(m.id)
      write({ id, result: { answers } })
    } else if (m.type === 'approve' && approvals.has(m.id)) {
      write({
        id: approvals.get(m.id),
        result: { decision: m.allow === true ? 'accept' : 'decline' },
      })
      approvals.delete(m.id)
    } else if (m.type === 'interrupt') {
      stopping = true
      interrupt()
    } else if (m.type === 'prompt' && threadId && !turnId && !starting) {
      if (
        typeof m.text !== 'string' ||
        !m.text.trim() ||
        m.text.length > (planning ? 64000 : 16000)
      )
        return fail('Invalid prompt.')
      stopping = false
      starting = true
      request(
        'turn/start',
        {
          threadId,
          input: [{ type: 'text', text: m.text, text_elements: [] }],
          ...(planning ? { outputSchema: planSchema } : {}),
        },
        ({ turn }) => {
          starting = false
          turnId = turn.id
          if (turn.status !== 'failed' && turn.status !== 'interrupted') send({ started: true })
          if (stopping) interrupt()
        },
      )
    }
  }
  function handle(m) {
    if (m.method && m.id != null) return approval(m)
    if (m.id != null) {
      const done = requests.get(m.id)
      requests.delete(m.id)
      if (m.error) return fail(m.error.message || 'Codex request failed.')
      return done?.(m.result)
    }
    const p = m.params
    if (!threadId || p?.threadId !== threadId) return
    if (m.method === 'item/agentMessage/delta')
      send({ id: p.turnId + '-' + p.itemId, delta: p.delta })
    if (m.method === 'item/started' && p.item.type !== 'userMessage') item(p.item, false, p.turnId)
    if (m.method === 'item/completed' && p.item.type !== 'userMessage') item(p.item, true, p.turnId)
    if (m.method === 'turn/completed') {
      turnId = null
      changes.clear()
      approvals.clear()
      questions.clear()
      if (p.turn.status === 'completed') send({ branchPoint: p.turn.id })
      send({ finished: p.turn.status, notice: p.turn.error?.message })
    }
    if (m.method === 'error' && !p.willRetry) send({ notice: p.error?.message })
  }
  child.on('error', (e) => fail(e.message))
  child.stdin.on('error', () => fail('Codex disconnected.'))
  child.on('close', () =>
    fail(
      'Codex stopped. Check your CLI installation and sign-in, or open the console from agent settings.',
    ),
  )
  createInterface({ input: child.stdout }).on('line', (line) => {
    if (closed) return
    try {
      handle(JSON.parse(line))
    } catch {
      fail('Unexpected response from Codex. Check your CLI version.')
    }
  })
  request(
    'initialize',
    { clientInfo: { name: 'collabcode', title: 'CollabCode', version: '1' } },
    openThread,
  )
  return { kill: stop, receive }
}
