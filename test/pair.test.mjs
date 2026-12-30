import { test } from 'node:test'
import * as Y from 'yjs'
import { newFile, sampleFiles } from '../src/model.js'
import { DatabaseSync } from 'node:sqlite'
import { randomUUID } from 'node:crypto'
import {
  mkdtempSync,
  readFileSync,
  writeFileSync,
  mkdirSync,
  realpathSync,
  readdirSync,
  symlinkSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawn, spawnSync, execFileSync } from 'node:child_process'
import { once } from 'node:events'
import { chromium, expect } from '@playwright/test'

const home = mkdtempSync(join(tmpdir(), 'cc-test-'))
const bin = join(home, 'tools')
mkdirSync(bin)
writeFileSync(join(home, 'config.toml'), 'model = "gpt-6.3-astra"\n[profile.test]\nmodel="ignored"')
writeFileSync(
  join(home, 'models_cache.json'),
  JSON.stringify({
    models: [
      { slug: 'gpt-6.3-astra', visibility: 'list' },
      { slug: 'gpt-6.2-sol', visibility: 'list' },
      { slug: 'hidden-test', visibility: 'hide' },
    ],
  }),
)
writeFileSync(
  join(bin, 'codex'),
  `#!/bin/sh
if [ "$1" = "app-server" ]; then exec "${process.execPath}" "${join(process.cwd(), 'test/fake-codex.mjs')}"; fi
if [ "$1" = "--help" ]; then echo "  --no-daemon    Run without the shared background server"; exit 0; fi
if [ "$(uname -s)" = "Darwin" ]; then
  if [ "$1" != "--no-daemon" ]; then echo "Missing standalone mode"; exit 1; fi
  shift
fi
if [ "$1" = "resume" ]; then echo "PICK SAVED CHAT"; fi
if [ "$1" = "--model" ]; then echo "LAUNCH $2"; shift 2; fi
echo "Codex console"
read reply
`,
  { mode: 0o755 },
)
const origin = (p) => 'http://127.0.0.1:' + p
function spawnService(p, desktop) {
  const pkg = process.env.CC_TEST_PACKAGE
  return spawn(
    pkg ? join(pkg, 'MacOS/node') : process.execPath,
    [
      pkg ? join(pkg, 'Resources/server.cjs') : 'dist/server.cjs',
      ...(desktop ? ['--desktop'] : []),
    ],
    {
      env: {
        ...process.env,
        PATH: bin + ':' + process.env.PATH,
        CODEX_HOME: home,
        CC_FAKE_CODEX: home,
        CLAUDE_CONFIG_DIR: home,
        CC_PORT: String(p),
        CC_PEER_PORT: String(p + 10),
        CC_HOME: join(home, String(p)),
      },
      stdio: [desktop ? 'pipe' : 'ignore', 'pipe', 'inherit'],
    },
  )
}
async function launch(p, desktop = false) {
  const child = spawnService(p, desktop)
  const [message] = await Promise.race([
    once(child.stdout, 'data'),
    once(child, 'exit').then(([code, signal]) => {
      throw Error('server exited (' + (signal || code) + ')')
    }),
  ])
  child.url = message.toString().trim().split(' ').pop()
  return child
}
async function stop(child) {
  if (child && child.exitCode === null && !child.signalCode) {
    child.kill()
    await once(child, 'exit')
  }
}

test('Codex conversation streams formatted replies, supports follow-ups and waits for permission', async (t) => {
  const host = await launch(49766)
  t.after(() => stop(host))
  const browser = await chromium.launch({ executablePath: process.env.CC_CHROME })
  t.after(() => browser.close())
  const p = await browser.newPage({ viewport: { width: 1340, height: 815 } })
  p.on('pageerror', (e) => console.error(e.message))
  p.setDefaultTimeout(5500)
  await p.goto(host.url)
  await p.getByRole('button', { name: 'Use locally' }).click()
  await p.focus('#prompt')
  await expect(p.locator('#prompt')).toHaveCSS('font-size', '16px')
  if (process.env.CC_SHOTS) await p.screenshot({ path: join(process.env.CC_SHOTS, 'compose.png') })
  const send = async (text) => {
    await p.fill('#prompt', text)
    await p.press('#prompt', 'Enter')
  }
  await send('Explain the route planner')
  await expect(p.locator('.reply h2')).toHaveText('How the route planner works')
  await expect(p.locator('.reply code')).toHaveCount(2)
  await expect(p.locator('.activity')).toHaveCount(1)
  await expect(p.locator('#prompt')).toBeFocused()
  if (process.env.CC_SHOTS) await p.screenshot({ path: join(process.env.CC_SHOTS, 'chat.png') })
  await p.fill('#prompt', 'Next')
  await p.press('#prompt', 'Shift+Enter')
  await p.keyboard.insertText('step')
  await p.click('#newChat')
  await p.click('#chats [aria-label="Explain the route planner"]')
  await expect(p.locator('#prompt')).toHaveValue('Next\nstep')
  await p.press('#prompt', 'Enter')
  await expect(p.locator('.myPrompt')).toHaveCount(2)
  await expect(p.locator('.reply')).toHaveCount(2)
  await expect(p.locator('.reply img')).toHaveCount(0)
  await expect(p.getByRole('button', { name: 'Branch from here', exact: true })).toHaveCount(2)
  await p.fill('#prompt', 'Unsent original')
  await p.getByRole('button', { name: 'Branch from here', exact: true }).first().click()
  await expect(p.locator('#chats .active')).toContainText('Branch · Explain')
  await expect(p.locator('.reply:visible h2')).toHaveText('How the route planner works')
  await expect(p.locator('.myPrompt:visible')).toHaveCount(1)
  await expect(p.locator('#prompt')).toHaveValue('')
  await send('Branch follow-up')
  await expect(p.locator('.timeline:visible')).toContainText('AGENT-PROMPT Branch follow-up')
  await p.click('#chats [aria-label="Explain the route planner"]')
  await expect(p.locator('#prompt')).toHaveValue('Unsent original')
  await expect(p.locator('.timeline:visible')).not.toContainText('Branch follow-up')
  await expect(p.locator('.myPrompt:visible')).toHaveCount(2)
  await p.click('#chats .sidebtn[aria-label^="Branch ·"]')
  await p.click('#endAgent')
  await p.click('#chats [aria-label="Explain the route planner"]')
  await send('approve?')
  await expect(p.locator('.approval')).toContainText('npm test')
  await p.click('.approval [aria-label="Decline"]')
  await expect(p.locator('.timeline')).toContainText('Decision decline')
  await send('approve?')
  await p.click('.approval [aria-label="Allow once"]')
  await expect(p.locator('.timeline')).toContainText('Decision accept')
  await send('wait')
  await p.click('#stopTurn')
  await expect(p.locator('.timeline')).toContainText('Stopped')
  await p.click('#endAgent')
  await p.click('#setup')
  await p.click('[aria-label="Open Codex console"]')
  await expect(p.locator('#agentTerm')).toContainText('Codex console')
  await p.click('#endAgent')
})
test(
  'Mac helper recognises synthetic speech offline and rejects silence',
  {
    skip: !process.env.CC_TEST_PACKAGE || process.platform !== 'darwin',
    timeout: 30000,
  },
  () => {
    const helper = join(process.env.CC_TEST_PACKAGE, 'MacOS/VoiceWorker')
    const sample = join(home, 'test.wav')
    execFileSync('/usr/bin/say', [
      '--file-format=WAVE',
      '--data-format=LEF32@16000',
      '-o',
      sample,
      'Please review the code and explain how the project works.',
    ])
    const wave = readFileSync(sample)
    let offset = 12
    while (offset + 8 <= wave.length && wave.toString('ascii', offset, offset + 4) !== 'data') {
      const size = wave.readUInt32LE(offset + 4)
      offset += 8 + size + (size % 2)
    }
    expect(offset + 8).toBeLessThan(wave.length)
    const pcm = wave.subarray(offset + 8, offset + 8 + wave.readUInt32LE(offset + 4))
    const events = execFileSync(helper, ['--pcm'], {
      input: pcm,
      encoding: 'utf8',
      stdio: ['pipe', 'pipe', 'ignore'],
    })
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line))
    expect(events.map((x) => x.event)).toEqual(['result', 'end'])
    expect(events[0].text.toLowerCase()).toContain('review the code')
    const silence = spawnSync(helper, ['--pcm'], {
      input: Buffer.alloc(64000),
      encoding: 'utf8',
    })
    expect(silence.status).toBe(1)
    expect(JSON.parse(silence.stdout)).toMatchObject({
      event: 'end',
      text: expect.stringContaining('No speech'),
    })
  },
)

test(
  'duplicate Mac service exits without exposing a launch URL or interrupting the first',
  { timeout: 10000 },
  async (t) => {
    const port = 49764
    const first = await launch(port, true)
    t.after(() => stop(first))
    const duplicate = spawnService(port, true)
    t.after(() => stop(duplicate))
    let output = ''
    duplicate.stdout.on('data', (chunk) => {
      output += chunk
    })
    expect(await once(duplicate, 'close')).toEqual([48, null])
    expect(output).toBe('')
    expect((await fetch(origin(port))).status).toBe(200)
  },
)

test('a quick Mac relaunch waits for the old listener to close', { timeout: 10000 }, async (t) => {
  const port = 49765
  const first = await launch(port, true)
  t.after(() => stop(first))
  const next = launch(port, true)
  const timer = setTimeout(() => first.stdin.end(), 950)
  t.after(() => clearTimeout(timer))
  const second = await next
  t.after(() => stop(second))
  expect(first.exitCode).toBe(0)
  expect((await fetch(origin(port))).status).toBe(200)
})

test(
  'desktop service releases the project port after losing its parent',
  { timeout: 10000 },
  async (t) => {
    const port = 49763
    const first = await launch(port, true)
    t.after(() => stop(first))
    const exit = once(first, 'exit')
    first.stdin.end()
    expect(await exit).toEqual([0, null])
    const second = await launch(port, true)
    t.after(() => stop(second))
    expect((await fetch(origin(port))).status).toBe(200)
  },
)

test(
  'independent replicas survive concurrent edits, offline edits and shutdown',
  { timeout: 90000 },
  async (t) => {
    const errors = []
    const a = 49761,
      b = 49762
    let host, guest, browser
    t.after(async () => {
      await browser?.close()
      await stop(host)
      await stop(guest)
    })
    host = await launch(a)
    guest = await launch(b)
    const denied = await fetch(origin(a) + '/api', {
      method: 'POST',
      headers: {
        origin: 'https://example.org',
        'content-type': 'application/json',
      },
      body: '{"action":"list"}',
    })
    expect(denied.status).toBe(403)
    const unauthorized = await fetch(origin(a) + '/api', {
      method: 'POST',
      headers: { origin: origin(a), 'content-type': 'application/json' },
      body: '{"action":"list"}',
    })
    expect(unauthorized.status).toBe(403)
    browser = await chromium.launch({ executablePath: process.env.CC_CHROME })
    const [p, q] = await Promise.all(
      [a, b].map(async (port) => {
        const page = await browser.newPage({
          viewport: { width: 1190, height: 760 },
        })
        page.setDefaultTimeout(5000)
        page.on('pageerror', (e) => {
          console.error(e)
          errors.push(e)
        })
        page.on('console', (m) => {
          if (m.type() === 'error') console.error(m.text())
        })
        await page.addInitScript((native) => {
          if (native) {
            window.webkit = {
              messageHandlers: {
                dictation: {
                  postMessage({ action, id }) {
                    if (action === 'start') {
                      if (window.simulateAudioError) {
                        window.collabSpeech({
                          id,
                          event: 'end',
                          text: 'No microphone available.',
                        })
                        window.collabSpeech({
                          id,
                          event: 'result',
                          text: 'late callback',
                        })
                        return
                      }
                      window.collabSpeech({ id, event: 'listening' })
                      window.collabSpeech({
                        id,
                        event: 'result',
                        text: 'test',
                      })
                      window.collabSpeech({
                        id,
                        event: 'result',
                        text: 'test agent',
                      })
                    } else window.collabSpeech({ id, event: 'end' })
                  },
                },
              },
            }
          } else {
            window.SpeechRecognition = class {
              get processLocally() {
                return this.local
              }
              set processLocally(x) {
                this.local = x
              }
              start() {
                if (!this.processLocally) throw Error('Must require local dictation')
                this.onstart()
                this.onresult({ results: [[{ transcript: 'hello world' }]] })
              }
              stop() {
                this.onend()
              }
              abort() {
                this.onend()
              }
            }
          }
        }, port === a)
        await page.goto(port === a ? host.url : guest.url)
        await page.getByRole('button', { name: 'Use locally' }).click()
        await expect(page.locator('#status')).toHaveText('Local only')
        await expect(page.locator('#rail .logo img')).toHaveJSProperty('naturalWidth', 1280)
        await expect(page.locator('.agent-logo')).toHaveJSProperty('naturalWidth', 192)
        const favicon = await page.request.get(new URL('/favicon.png', page.url()).href)
        expect(favicon.headers()['content-type']).toBe('image/png')
        return page
      }),
    )
    const screenshot = async (page, key) => {
      if (process.env.CC_SHOTS)
        await page.screenshot({
          path: join(process.env.CC_SHOTS, key + '.png'),
        })
    }
    await expect(
      p.locator('.sidebody > section > h3 > :is(#openPlan,.fold:not([aria-controls=plan]))'),
    ).toHaveText(['Project plan', 'Agent chats', 'Shared space'])
    const panel = p.getByRole('region', { name: 'File browser' })
    const handle = p.getByRole('separator', { name: 'File browser height' })
    await expect(panel).toBeInViewport({ ratio: 1 })
    await expect(panel.locator('.fold')).toHaveCount(0)
    await expect(p.locator('#checkout')).toContainText('Project notes.md')
    await expect(p.locator('#checkout')).toContainText('To-do.md')
    await expect(p.locator('#liveFiles, #publishFile, #applyFile')).toHaveCount(0)
    await expect(p.locator('#spaceTools')).not.toContainText('.md')
    await expect(p.locator('.fold[aria-controls="files"]')).toHaveCount(0)
    await screenshot(p, 'initial')
    await expect(p.locator('main header #projectTools')).toBeVisible()
    await expect(p.locator('#views')).toHaveCount(0)
    await expect(p.locator('#people')).toBeEmpty()
    await expect(p.locator('aside header #project')).toHaveText('Orbit')
    await expect(p.locator('aside header')).not.toContainText('CollabCode')
    await p.click('#hide')
    await expect(p.locator('main header #project')).toHaveText('Orbit')
    await p.click('#show')
    await expect(p.locator('aside header #project')).toBeVisible()
    const before = await panel.boundingBox()
    const grip = await handle.boundingBox()
    const x = grip.x + grip.width / 2
    await p.mouse.move(x, grip.y + 6)
    await p.mouse.down()
    await p.mouse.move(x, grip.y - 74, { steps: 5 })
    await p.mouse.up()
    const after = await panel.boundingBox()
    expect(after.height).toBe(before.height + 80)
    expect(after.y + after.height).toBe(before.y + before.height)
    await p.locator('.sidebody').evaluate((list) => {
      list.scrollTop = list.scrollHeight
    })
    expect(await panel.boundingBox()).toEqual(after)
    await p.reload()
    await expect(handle).toHaveAttribute('aria-valuenow', String(after.height))
    await handle.press('ArrowDown')
    await expect(handle).toHaveAttribute('aria-valuenow', String(after.height - 16))
    await handle.press('End')
    await p.setViewportSize({ width: 805, height: 570 })
    await expect(panel).toBeInViewport({ ratio: 1 })
    await expect(p.locator('#identity')).toBeInViewport({ ratio: 1 })
    expect((await p.locator('.sidebody').boundingBox()).height).toBeGreaterThanOrEqual(130)
    await handle.dblclick()
    await p.click('#model')
    await expect(p.locator('#agentMenu')).toBeInViewport()
    await screenshot(p, 'compact')
    await p.keyboard.press('Escape')
    await expect(p.locator('#agentMenu')).toBeHidden()
    await p.setViewportSize({ width: 1190, height: 760 })
    await expect(p.locator('#model')).toHaveText('GPT-6.3 Astra')
    await p.click('#provider')
    await screenshot(p, 'agent-picker')
    await p.click('#agentMenu .claude')
    await expect(p.locator('#provider')).toHaveText('Claude Code')
    await p.click('#model')
    await p.fill('#agentMenu input', 'sonnet')
    await p.click('#agentMenu button.primary')
    await expect(p.locator('#model')).toHaveText('Sonnet')
    await p.click('#provider')
    await p.click('#agentMenu .codex')
    await p.click('#model')
    await screenshot(p, 'model-picker')
    await expect(p.locator('#agentMenu')).not.toContainText('hidden-test')
    await p.locator('#agentMenu button').filter({ hasText: 'GPT-6.2 Sol' }).click()
    for (const target of ['spaceTools', 'plan']) {
      await p.click('.fold[aria-controls="' + target + '"]')
      await expect(p.locator('#' + target)).toBeHidden()
    }
    await p.reload()
    await expect(p.locator('#model')).toHaveText('GPT-6.2 Sol')
    await screenshot(p, 'collapsed')
    await expect(panel).toBeInViewport({ ratio: 1 })
    expect((await panel.boundingBox()).height).toBe(before.height)
    for (const target of ['spaceTools', 'plan']) {
      await expect(p.locator('#' + target)).toBeHidden()
      await p.locator('.fold[aria-controls="' + target + '"]').press('ArrowRight')
      await expect(p.locator('#' + target)).toBeVisible()
    }
    await q.fill('#prompt', 'Before example after')
    await q.locator('#prompt').evaluate((el) => el.setSelectionRange(7, 14))
    await q.click('#mic')
    await expect(q.locator('#prompt')).toHaveValue('Before hello world after')
    await q.click('#mic')
    await q.fill('#prompt', '')
    const root = realpathSync(mkdtempSync(join(home, 'my checkout ')))
    const localPath = join(root, 'example.ts')
    execFileSync('git', ['init', '-q', '-b', 'topic', root])
    execFileSync('git', ['-C', root, 'remote', 'add', 'origin', 'git@github.com:team/demo.git'])
    writeFileSync(localPath, 'const old = 1')
    writeFileSync(join(root, 'To-do.md'), sampleFiles['To-do.md'])
    symlinkSync(join(home, 'tools'), join(root, 'outside'))
    await p.click('#folder')
    await p.fill('#path', root)
    await p.click('#actions .primary')
    await expect(p.locator('#repo')).toContainText('GitHub · team/demo')
    await expect(p.locator('#branch')).toHaveText('topic')
    execFileSync('git', ['-C', root, 'switch', '-c', 'feature-1'])
    await p.evaluate(() => window.dispatchEvent(new Event('focus')))
    await expect(p.locator('#branch')).toHaveText('feature-1')
    await expect(p.locator('#branch')).toBeVisible()
    await expect(p.locator('#repo')).toContainText('GitHub · team/demo')
    await expect(p.locator('#tree')).not.toContainText('outside')
    await p.click('#repo')
    await p.fill('#fields input', 'https://bitbucket.org/team/test.git')
    await p.click('#actions .primary')
    await expect(p.locator('#repo')).toContainText('Bitbucket · team/test')
    await p.click('#checkout [data-path="example.ts"]')
    await p.click('#editor .cm-content')
    await p.keyboard.press('End')
    await p.keyboard.insertText(';')
    await expect(p.locator('#chat')).toBeVisible()
    await expect(p.locator('#publishFile')).toHaveCount(0)
    await p.click('#expandChat')
    await expect(p.locator('#prompt')).toBeFocused()
    await p.fill('#prompt', 'Draft one')
    await p.click('#attach')
    await p.click('#newChat')
    await expect(p.locator('#context')).toBeHidden()
    await p.click('#provider')
    await p.click('#agentMenu .claude')
    await p.fill('#prompt', 'Draft two')
    await p.click('#chats [aria-label="Draft one"]')
    await expect(p.locator('#provider')).toContainText('Codex')
    await expect(p.locator('#prompt')).toHaveValue('Draft one')
    await expect(p.locator('#context')).toContainText('example.ts')
    await p.click('#attach')
    await p.click('#showfile')
    await expect(p.locator('#editor')).toContainText('const old = 1;')
    await p.click('#save')
    await expect.poll(() => readFileSync(localPath, 'utf8')).toBe('const old = 1;')
    await p.keyboard.insertText('new edits')
    writeFileSync(localPath, 'const updatedExternally = true;')
    await p.click('#save')
    await expect(p.locator('#toast')).toContainText('changed on disk')
    expect(readFileSync(localPath, 'utf8')).toBe('const updatedExternally = true;')
    await p.click('#closefile')
    await p.click('#actions .primary')
    await p.click('#checkout [data-path="example.ts"]')
    await expect(p.locator('#divider')).toBeVisible()
    await p.click('#terminal')
    await expect(p.locator('#shellTerm .xterm')).toHaveCount(1)
    await p.keyboard.type('pwd')
    await p.keyboard.press('Enter')
    await expect(p.locator('#shellTerm')).toContainText('my checkout')
    await expect(p.locator('#send')).toBeInViewport()
    await screenshot(p, 'terminal')
    await p.click('#endTerm')
    await p.evaluate(() => {
      window.simulateAudioError = true
    })
    await p.fill('#prompt', 'keep this draft')
    await p.click('#mic')
    await expect(p.locator('#speechStatus')).toHaveText('No microphone available.')
    await expect(p.locator('#prompt')).toHaveValue('keep this draft')
    await expect(p.locator('#prompt')).toBeEditable()
    await expect(p.locator('#send')).toBeEnabled()
    await p.evaluate(() => {
      window.simulateAudioError = false
    })
    await p.fill('#prompt', '')
    await p.click('#mic')
    await expect(p.locator('#prompt')).toHaveValue('test agent')
    await expect(p.locator('#send')).toBeDisabled()
    await screenshot(p, 'voice')
    await p.click('#mic')
    await expect(p.locator('#send')).toBeEnabled()
    await p.click('#send')
    await expect(p.locator('#agentTerm')).toContainText('AGENT-PROMPT test agent')
    await expect(p.locator('#agentTerm')).toContainText('my checkout')
    await expect(p.locator('#agentTitle')).toHaveText('Codex · test agent')
    await expect(p.locator('#agentTerm')).toContainText('LAUNCH gpt-6.2-sol')
    await p.click('#chats [aria-label="Draft two"]')
    await expect(p.locator('#prompt')).toHaveValue('Draft two')
    await expect(p.locator('#provider')).toContainText('Claude')
    await p.click('#provider')
    await p.click('#agentMenu .codex')
    await p.fill('#prompt', 'Review navigation')
    await p.click('#send')
    const visibleTerm = p.locator('.agentSession:visible')
    await expect(visibleTerm).toContainText('Review navigation')
    await expect(p.locator('.agentSession')).toHaveCount(2)
    await p.click('#chats .chatOptions >> nth=0')
    await p.fill('#fields input', 'Navigation')
    await p.click('#actions .primary')
    await p.click('#chats .sidebtn >> nth=1')
    await expect(visibleTerm).toContainText('test agent')
    await expect(visibleTerm).not.toContainText('Review navigation')
    await p.click('#expandFile')
    await expect(visibleTerm).toHaveCount(0)
    await p.click('#chats [aria-label="Navigation"]')
    await expect(visibleTerm).toContainText('Review navigation')
    await p.click('#endAgent')
    await expect(visibleTerm).toContainText('test agent')
    await p.click('#mic')
    await p.click('#mic')
    await p.fill('#prompt', 'follow up')
    await p.click('#send')
    await expect(p.locator('#agentTerm')).toContainText('follow up')
    await expect(p.locator('#endAgent')).toHaveText('End')
    await p.click('#endAgent')
    await p.click('#resumeChat')
    await expect(visibleTerm).toContainText('PICK SAVED CHAT')
    await p.click('#endAgent')
    await p.click('#checkout [data-path="To-do.md"]')
    await expect(p.locator('#fileScope')).toHaveText('Local')
    await expect(p.locator('#files')).toBeEmpty()
    await p.setInputFiles('#textinput', join(root, 'To-do.md'))
    await expect(p.locator('#actions .primary')).toHaveText('Share copy')
    await p.click('#actions .primary')
    await expect(p.locator('#fileScope')).toHaveText('Shared')
    await expect(p.locator('#preview h1')).toHaveText('To-do')
    await expect
      .poll(() => readdirSync(join(root, '.collabcode')).some((n) => n.endsWith('.yjs')))
      .toBe(true)

    await p.click('#share')
    await p.click('#actions .primary')
    await p.selectOption('#fields select', '127.0.0.1')
    const code = await p.locator('#fields textarea').inputValue()
    await p.click('#cancel')
    await q.click('#join')
    const parts = code.split(':')
    parts[4] = (parts[4][0] === 'a' ? 'b' : 'a') + parts[4].slice(1)
    await q.fill('#fields textarea', parts.join(':'))
    await q.click('#actions .primary')
    await expect(q.locator('#error')).toContainText('Cannot reach')
    await q.fill('#fields textarea', code)
    await q.click('#actions .primary')
    await expect(q.locator('#status'))
      .toHaveText('Connected', { timeout: 8000 })
      .catch(async (e) => {
        console.error(await q.locator('#error').innerText())
        throw e
      })
    await expect(p.locator('#people .person')).toHaveCount(1)
    await expect(q.locator('#people .person')).toHaveCount(1)
    await q.click('#profile')
    await q.fill('#fields input', 'Mia')
    await q.click('#actions .primary')
    await expect(p.locator('#people')).toContainText('Mia')
    await expect(q.locator('#tree')).not.toContainText('example.ts')
    await expect(q.locator('#repo')).toContainText('Bitbucket · team/test')
    await expect(q.locator('#branch')).toHaveText('No checkout')
    await q.locator('#spaceTools #files button').filter({ hasText: 'To-do' }).click()
    await expect(q.locator('#checkout')).not.toContainText('To-do.md')
    await q.click('#copyMarkdown')
    await expect(q.locator('dialog h2')).toHaveText('Save a local copy')
    await q.click('#cancel')
    await expect(q.locator('#checkout')).not.toContainText('To-do.md')
    await p.locator('#preview input').nth(1).check()
    await expect(q.locator('#preview input').nth(1)).toBeChecked()
    expect(readFileSync(join(root, 'To-do.md'), 'utf8')).toBe(sampleFiles['To-do.md'])
    await expect(q.locator('#people .person')).toHaveAttribute('title', /feature-1/)
    await screenshot(p, 'together')
    for (const page of [p, q]) {
      await page.click('#closefile')
      await page.click('#showboard')
    }
    await p.click('[data-tool=note]')
    await p.locator('#canvas').click({ position: { x: 370, y: 360 } })
    await expect(p.locator('.editing .cm-content')).toBeFocused()
    await p.keyboard.type('Yellow idea')
    await screenshot(p, 'note')
    await expect(p.locator('#world')).toContainText('Yellow idea')
    await expect(q.locator('#world')).toContainText('Yellow idea')
    await p.keyboard.press('Escape')
    await q.locator('.object[data-kind=note]').filter({ hasText: 'Yellow idea' }).dblclick()
    await q.keyboard.type(' from Mia')
    await expect(p.locator('#world')).toContainText('Yellow idea from Mia')
    await q.keyboard.press('Escape')
    await p.click('[data-tool=pen]')
    await p.mouse.move(430, 210)
    await p.mouse.down()
    await p.mouse.move(480, 234, { steps: 8 })
    await p.mouse.up()
    await expect(q.locator('[data-kind=ink]')).toHaveCount(3)
    await q.setInputFiles('#imageinput', {
      name: 'test.png',
      mimeType: 'image/png',
      buffer: await p.screenshot({
        clip: { x: 0, y: 0, width: 120, height: 100 },
      }),
    })
    await expect(p.locator('[data-kind=image]')).toHaveCount(1)
    await p.click('#newfile')
    await p.fill('#fields input', 'Shared.txt')
    await p.click('#actions .primary')
    await q.locator('#files button').filter({ hasText: 'Shared' }).click()
    const text = (page) => page.locator('#editor .cm-content')
    await Promise.all(
      [p, q].map(async (page, i) => {
        await text(page).click()
        await page.keyboard.insertText(i ? 'beta ' : 'alpha ')
      }),
    )
    for (const page of [p, q]) {
      await expect(text(page)).toContainText('alpha')
      await expect(text(page)).toContainText('beta')
    }
    await p.click('#check')
    await expect(text(q)).toContainText('- [ ]')
    await p.click('#check')
    await expect(text(q)).toContainText('- [x]')
    await screenshot(q, 'editor')
    await q.click('#showagent')
    await q.click('#showsplit')
    await screenshot(q, 'split')
    await stop(host)
    await expect(q.locator('#status')).toHaveText('Reconnecting')
    await expect(q.locator('#people')).toContainText('Offline')
    await text(q).click()
    await q.keyboard.insertText('guest offline ')
    await expect(text(q)).toContainText('guest offline')
    await stop(guest)
    host = await launch(a)
    await expect(p.locator('#status')).toHaveText('Sharing')
    await text(p).click()
    await p.keyboard.insertText('host offline ')
    guest = await launch(b)
    await expect(q.locator('#status')).toHaveText('Connected')
    for (const page of [p, q]) {
      await expect(text(page)).toContainText('guest offline')
      await expect(text(page)).toContainText('host offline')
    }
    const exported = async (page) => {
      const ready = page.waitForEvent('download')
      await page.click('#download')
      const download = await ready
      expect(download.suggestedFilename()).toBe('Shared.md')
      return readFileSync(await download.path(), 'utf8')
    }
    const final = await exported(p)
    expect(final).toEqual(await exported(q))
    expect(final).not.toContain('Mia')
    await q.reload()
    await q.locator('#files button').filter({ hasText: 'Shared' }).click()
    await expect(text(q)).toContainText('guest offline')
    await p.click('#share')
    await p.click('.danger')
    await expect(q.locator('#status')).toHaveText('Reconnecting')
    await expect(p.locator('#status')).toHaveText('Local only')
    await p.click('#share')
    await p.click('#actions .primary')
    await expect(p.locator('#fields textarea')).toBeVisible()
    await p.click('#cancel')
    await q.click('#join')
    await q.fill('#fields textarea', code)
    await q.click('#actions .primary')
    await expect(q.locator('#error')).toContainText('Cannot reach')
    await q.click('#cancel')
    await p.click('#share')
    await p.click('.danger')
    await p.click('.fold[aria-controls="spaceTools"]')
    await p.click('#create')
    await p.fill('#fields input[aria-label=Name]', 'New project')
    await p.click('#actions .primary')
    await expect(p.locator('aside header #project')).toHaveText('New project')
    await expect(p.locator('#spaceTools')).toBeVisible()
    await expect(p.locator('#model')).toHaveText('GPT-6.3 Astra')
    await expect(p.locator('.object')).toHaveCount(0)
    await expect(p.locator('#chat')).toBeVisible()
    await expect(p.locator('#files')).toBeEmpty()
    await p.click('#newMarkdown')
    await p.fill('#fields input', 'Project notes.md')
    await p.click('#actions .primary')
    await expect(p.locator('#checkout [data-path="Project notes.md"]')).toBeVisible()
    await expect(text(p)).toHaveText('')
    await text(p).click()
    await p.keyboard.insertText(
      '# Whiteboard notes\n\n<script>alert(1)</script>\n\n<img src="https://example.com/foo.png">\n\n- [ ] Plan',
    )
    await p.click('#previewToggle')
    await expect(p.locator('#preview h1')).toHaveText('Whiteboard notes')
    await expect(p.locator('#preview script,#preview img')).toHaveCount(0)
    await p.click('#previewToggle')
    await expect(text(p)).toContainText('Plan')
    expect(errors).toEqual([])
  },
)

test(
  'teams share project images, nested plans, independent boards and removable files',
  { timeout: 60000 },
  async (t) => {
    const h = await launch(49820),
      g = await launch(49821)
    const browser = await chromium.launch({
      executablePath: process.env.CC_CHROME,
    })
    t.after(async () => {
      await browser.close()
      await stop(h)
      await stop(g)
    })
    const errors = []
    const [p, q] = await Promise.all(
      [h, g].map(async (service) => {
        const page = await browser.newPage({
          viewport: { width: 1340, height: 815 },
        })
        page.setDefaultTimeout(6000)
        page.on('pageerror', (err) => {
          console.error(err)
          errors.push(err.message)
        })
        await page.goto(service.url)
        await page.getByRole('button', { name: 'Use locally' }).click()
        await expect(page.locator('#status')).toHaveText('Local only')
        return page
      }),
    )
    const save = (page) => page.click('#actions .primary')
    const named = async (page, selector, name) => {
      await page.click(selector)
      await page.fill('#fields input[aria-label=Name], #fields input[aria-label=Title]', name)
      await save(page)
    }
    const remove = async (page, name) => {
      await page.click('[aria-label="Manage ' + name + '"]')
      await page.click('#actions .danger')
      await page.click('#actions .destructive')
    }
    await p.click('#share')
    await save(p)
    await p.selectOption('#address', '127.0.0.1')
    const code = await p.locator('#fields textarea').inputValue()
    await p.click('#cancel')
    await q.click('#join')
    await q.fill('#fields textarea', code)
    await save(q)
    await expect(q.locator('#status')).toHaveText('Connected')
    await p.click('#project')
    await p.fill('#fields input[aria-label=Name]', 'Orbit planning')
    await p.setInputFiles('#projectPicture', 'public/collabcode.png')
    await expect(p.locator('#picturePreview img')).toBeVisible()
    await save(p)
    await expect(q.locator('#projects .current img')).toHaveJSProperty('naturalWidth', 192)
    await expect(q.locator('aside header #project')).toHaveText('Orbit planning')
    const brief = 'Help small teams collaborate across devices.\nSupport invites and shared plans.'
    await p.click('.planDescription')
    await expect(p.locator('#projectDescription')).toHaveValue('')
    await q.click('.planDescription')
    await q.fill('#projectDescription', 'Concurrent text')
    await p.fill('#projectDescription', brief)
    await save(p)
    await expect(q.locator('.planDescription')).toHaveText('Project description')
    await save(q)
    await expect(q.locator('#descriptionConflict')).toContainText('small teams')
    await expect(q.locator('#projectDescription')).toHaveValue('Concurrent text')
    await q.click('#cancel')
    await q.click('.planDescription')
    await expect(q.locator('#projectDescription')).toHaveValue(brief)
    await q.fill('#projectDescription', brief + ' Allow guest access.')
    await save(q)
    await expect(q.locator('.planDescription')).toHaveText('Project description')
    await p.click('#openPlan')
    await p.click('#fullAddPhase')
    await p.fill('[aria-label=Title]', 'Phase 1')
    await p.fill('#itemDescription', 'Give teammates secure access.')
    await save(p)
    await named(q, '[aria-label="Add feature to Phase 1"]', 'Invitations')
    await expect(p.locator('#fullPlan')).toContainText('Give teammates secure access.')
    await expect(q.locator('#plan')).not.toContainText('Give teammates secure access.')
    await p.click('#fullPlan [aria-label="Edit Invitations"]')
    await q.click('#openPlan')
    await q.click('#fullPlan [aria-label="Edit Invitations"]')
    await q.fill('#itemDescription', 'My concurrent change')
    await p.fill('#itemDescription', 'Allow one device per invitation.')
    await save(p)
    await expect(q.locator('#fullPlan')).toContainText('Allow one device per invitation.')
    await save(q)
    await expect(q.locator('#error')).toContainText('teammate')
    await expect(q.locator('#itemDescription')).toHaveValue('My concurrent change')
    await q.click('#cancel')
    await q.click('#closePlan')
    await p.click('#closePlan')
    await expect(p.locator('#plan')).toContainText('Not started')
    await expect(p.locator('.planDescription')).toHaveText('Project description')
    await p.click('.planDescription')
    await expect(p.locator('#projectDescription')).toHaveValue(brief + ' Allow guest access.')
    await p.click('#cancel')
    await p.click('[aria-label="Add subfeature to Invitations"]')
    await p.fill('#fields input[aria-label=Title]', 'Windows links')
    await p.fill('#itemDescription', 'Register the Windows URL handler.')
    await p.fill('#planOwner', 'Ben')
    await p.selectOption('#planStatus', 'Waiting for merge into master')
    await save(p)
    await expect(q.locator('#plan')).toContainText('Waiting for merge into master')
    await named(q, '#addphase', 'Phase 2')
    await q.click('#profile')
    await q.fill('#fields input', 'Ben')
    await save(q)
    await expect(p.locator('#people')).toContainText('Ben')
    await p.click('#profile')
    await p.fill('#fields input', 'Alex Green')
    await save(p)
    await p.click('[aria-label="Edit Invitations"]')
    await p.selectOption('#planStatus', 'In progress')
    await expect(p.locator('#planOwner')).toHaveValue('Alex Green')
    await save(p)
    const assigned = (page) =>
      page
        .locator('.planRow')
        .filter({ has: page.locator('[aria-label="Edit Invitations"]') })
        .locator('.planAssignee')
    await expect(assigned(q)).toHaveText('AG')
    await expect(assigned(q)).toHaveAttribute('title', 'Assigned to Alex Green')
    await expect(q.locator('#plan .planAssignee')).toHaveText(['AG', 'BE'])
    await p.click('[aria-label="Edit Invitations"]')
    await p.click('#planMembers [aria-label="Assign to Ben"]')
    await save(p)
    await expect(assigned(q)).toHaveText('BE')
    await expect(assigned(p)).toHaveCSS(
      'background-color',
      await p.locator('#people .avatar').evaluate((e) => getComputedStyle(e).backgroundColor),
    )
    await q.click('[aria-label="Edit Invitations"]')
    await q.fill('#planOwner', '')
    await save(q)
    await expect(assigned(p)).toHaveCount(0)
    await p.click('[aria-label="Edit Invitations"]')
    await p.click('#planMembers [aria-label="Assign to Alex Green"]')
    await save(p)
    await expect(assigned(q)).toHaveText('AG')
    if (process.env.CC_SHOTS)
      await p.locator('#plan').screenshot({ path: join(process.env.CC_SHOTS, 'assignees.png') })
    await p.fill('#prompt', 'Original draft')
    await p.click('#openPlan')
    await expect(p.locator('#fullPlan')).toContainText('Register the Windows URL handler.')
    await p.click('#fullPlan [aria-label="Toggle Phase 1"]')
    await expect(p.locator('#fullPlan .planBranch').first()).toBeHidden()
    await expect(p.locator('#plan .planBranch').first()).toBeVisible()
    await p.click('#fullPlan [aria-label="Build Phase 1"]')
    await expect(p.locator('#prompt')).toHaveValue(
      /Give teammates secure access.*Allow one device per invitation.*Register the Windows URL handler/s,
    )
    await expect(p.locator('#prompt')).toHaveValue(
      /Project description.*Allow guest access.*Project plan/s,
    )
    await expect(p.locator('#prompt')).toHaveValue(/Invitations.*Windows links/s)
    await expect(p.locator('#prompt')).not.toHaveValue(/Phase 2/)
    await expect(p.locator('.agentSession')).toHaveCount(0)
    if (process.env.CC_SHOTS) await p.screenshot({ path: join(process.env.CC_SHOTS, 'build.png') })
    await p.click('[aria-label="Open chat for Invitations"]')
    await expect(p.locator('#linkInfo')).toContainText('No linked chat')
    await p.click('[aria-label="New build draft"]')
    await expect(p.locator('#prompt')).toHaveValue(/Phase 1 › Invitations/)
    await p.click('[aria-label="Build Windows links"]')
    await expect(p.locator('#prompt')).toHaveValue(/Invitations › Windows links/)
    await expect(p.locator('#prompt')).toHaveValue(
      /Give teammates secure access.*Allow one device per invitation.*Register the Windows URL handler/s,
    )
    await p.click('[aria-label="Original draft"]')
    await expect(p.locator('#prompt')).toHaveValue('Original draft')
    await expect(q.locator('#chats')).not.toContainText('Build')

    await p.click('[aria-label="Toggle Phase 1"]')
    await expect(p.locator('[aria-label="Edit Windows links"]')).toBeHidden()
    await expect(q.locator('[aria-label="Edit Windows links"]')).toBeVisible()
    await p.reload()
    await expect(p.locator('[aria-label="Toggle Phase 1"]')).toHaveAttribute(
      'aria-expanded',
      'false',
    )
    await p.click('[aria-label="Toggle Phase 1"]')
    await expect(assigned(p)).toHaveText('AG')
    await named(p, '#newboard', 'Architecture')
    await expect(p.locator('#world .object')).toHaveCount(0)
    await q.click('#showboard')
    await expect(q.locator('#world .object')).toHaveCount(6)
    await p.click('[data-tool=note]')
    await p.locator('#canvas').click({ position: { x: 175, y: 139 } })
    await p.keyboard.type('Invite flow')
    await p.keyboard.press('Escape')
    await expect(q.locator('#world')).not.toContainText('Invite flow')
    await q.click('[aria-label="Architecture"]')
    await expect(q.locator('#world')).toContainText('Invite flow')
    await named(p, '[aria-label="Manage Architecture"]', 'Diagram')
    await expect(q.locator('#breadcrumb')).toHaveText('Diagram')
    await q.locator('#plan').scrollIntoViewIfNeeded()
    if (process.env.CC_SHOTS) await q.screenshot({ path: join(process.env.CC_SHOTS, 'plan.png') })
    await q.click('[aria-label="Edit Windows links"]')
    await q.selectOption('#planStatus', 'Completed')
    await save(q)
    await expect(p.locator('#plan')).toContainText('1/2')
    await remove(p, 'Diagram')
    await expect(q.locator('#chat')).toBeVisible()
    await q.click('#showboard')
    await expect(q.locator('#world .object')).toHaveCount(6)
    await remove(q, 'Whiteboard')
    await expect(p.locator('#emptySpace')).toBeVisible()
    await named(q, '#newfile', 'Roadmap.txt')
    await named(p, '[aria-label="Manage Roadmap"]', 'Release.txt')
    await expect(q.locator('#filename')).toHaveText('Release')
    await remove(p, 'Release')
    await expect(q.locator('#document')).toBeHidden()
    await q.reload()
    await expect(q.locator('#emptySpace')).toBeVisible()
    await expect(q.locator('#plan')).toContainText('Completed')
    await named(q, '#newboard', 'Wireframes')
    await expect(p.locator('#boards')).toContainText('Wireframes')
    await named(p, '#newfile', 'Meeting notes.txt')
    await expect(q.locator('#files')).toContainText('Meeting notes')
    if (process.env.CC_SHOTS) {
      await p.setViewportSize({ width: 1340, height: 1020 })
      await p.locator('#spaceTools').scrollIntoViewIfNeeded()
      await p.locator('aside').screenshot({ path: join(process.env.CC_SHOTS, 'shared-space.png') })
    }
    await q.click('[aria-label="Edit Phase 1"]')
    await q.click('#actions .danger')
    await save(q)
    await expect(p.locator('#plan')).not.toContainText('Invitations')
    await expect(p.locator('#plan')).toContainText('Phase 2')
    await named(p, '[aria-label="Add feature to Phase 2"]', 'Map')
    await named(p, '[aria-label="Add subfeature to Map"]', 'Markers')
    const task = (page, name) =>
      page.locator('.planRow').filter({ has: page.locator('[aria-label="Edit ' + name + '"]') })
    const map = task(q, 'Map'),
      markers = task(q, 'Markers')
    await p.click('[aria-label="Build Phase 2"]')
    await p.click('#send')
    await expect(p.locator('.reply')).toHaveCount(1)
    await p.click('#endAgent')
    await expect(map).toContainText('Not started')
    await p.click('[aria-label="Build Map"]')
    await expect(map.locator('.planAssignee')).toHaveCount(0)
    await p.fill('#prompt', 'reject launch')
    await p.click('#send')
    await expect(p.locator('.chatNotice')).toContainText('Build was rejected')
    await p.click('#endAgent')
    await expect(map).toContainText('Not started')
    await p.click('[aria-label="Build Map"]')
    await p.click('#send')
    await expect(map).toContainText('In progress')
    await expect(map.locator('.planAssignee')).toHaveAttribute('title', 'Assigned to Alex Green')
    await expect(markers).toContainText('Not started')
    await expect(markers.locator('.planAssignee')).toHaveCount(0)
    await q.click('[aria-label="Open chat for Map"]')
    await expect(q.locator('#toast')).toContainText('chat is private')
    await expect(q.locator('.agentSession')).toHaveCount(0)
    await p.fill('#prompt', 'Only on original')
    await p.getByRole('button', { name: 'Branch from here', exact: true }).click()
    await expect(p.locator('.reply:visible')).toHaveCount(1)
    await expect(p.locator('#chats .active')).toContainText('Branch · Build Map')
    await p.click('[aria-label="Open chat for Map"]')
    await expect(p.locator('#prompt')).toHaveValue('Only on original')
    await expect(p.locator('.agentSession')).toHaveCount(2)
    await p.reload()
    await p.click('[aria-label="Open chat for Map"]')
    await expect(p.locator('.myPrompt')).toHaveCount(1)
    await expect(p.locator('.reply')).toContainText('Build Phase 2')
    await expect(p.locator('.myPrompt')).toContainText('Allow guest access.')
    await named(p, '[aria-label="Add feature to Phase 2"]', 'Invitations')
    await p.click('[aria-label="Edit Invitations"]')
    await p.selectOption('#planStatus', 'In progress')
    await save(p)
    await p.click('[aria-label="Open chat for Invitations"]')
    await expect(p.locator('#linkChat')).toBeVisible()
    await p.click('[aria-label="Link and open"]')
    await expect(p.locator('.agentSession')).toHaveCount(1)
    await p.click('#newChat')
    await p.click('[aria-label="Open chat for Invitations"]')
    await expect(p.locator('.myPrompt:visible')).toHaveCount(1)
    await p.click('[aria-label="Open chat for Map"]')
    await expect(p.locator('.agentSession')).toHaveCount(1)
    await q.click('[aria-label="Edit Map"]')
    await q.selectOption('#planStatus', 'In review')
    await save(q)
    await expect(task(p, 'Map')).toContainText('In review')
    await p.fill('#prompt', 'Continue the conversation')
    await p.click('#send')
    await expect(p.locator('.reply')).toHaveCount(2)
    await expect(task(p, 'Map')).toContainText('In review')
    await p.click('#endAgent')
    await p.click('[aria-label="Build Markers"]')
    await q.click('[aria-label="Build Markers"]')
    await q.click('#send')
    await expect(task(p, 'Markers')).toContainText('In progress')
    await expect(task(p, 'Markers').locator('.planAssignee')).toHaveAttribute(
      'title',
      'Assigned to Ben',
    )
    await p.click('#send')
    await expect(p.locator('#toast')).toContainText('feature changed')
    await expect(p.locator('.agentSession')).toHaveCount(0)
    await q.click('#endAgent')
    await p.reload()
    await expect(task(p, 'Map')).toContainText('In review')
    await expect(task(p, 'Markers').locator('.planAssignee')).toHaveText('BE')
    if (process.env.CC_SHOTS)
      await p.locator('#plan').screenshot({ path: join(process.env.CC_SHOTS, 'started.png') })
    await q.click('#project')
    await q.click('#removePicture')
    await save(q)
    await expect(p.locator('#projects .current img')).toHaveCount(0)
    expect(errors).toEqual([])
  },
)

test('legacy Markdown and formerly linked copies open in Shared space, independent of checkout files', async (t) => {
  const port = 49840
  await stop(await launch(port))
  const db = new DatabaseSync(join(home, String(port), 'projects.sqlite'))
  const { id } = db.prepare('SELECT id FROM projects').get()
  const old = new Y.Doc()
  old.getMap('files').set('notes', newFile('Project notes.md', sampleFiles['Project notes.md']))
  const linked = newFile('To-do.txt', '# Priorities')
  linked.set('checkoutPath', 'To-do.md')
  old.getMap('files').set('previousCopy', linked)
  db.prepare('INSERT INTO edits VALUES(?, ?)').run(id, Y.encodeStateAsUpdate(old))
  db.close()
  const host = await launch(port)
  t.after(() => stop(host))
  const browser = await chromium.launch({ executablePath: process.env.CC_CHROME })
  t.after(() => browser.close())
  const p = await browser.newPage({ viewport: { width: 1340, height: 900 } })
  p.setDefaultTimeout(5000)
  await p.goto(host.url)
  await p.getByRole('button', { name: 'Use locally' }).click()
  const root = join(realpathSync(mkdtempSync(join(home, 'markdown '))), 'Orbit')
  mkdirSync(root)
  await p.click('#folder')
  await p.fill('#path', root)
  await p.click('#actions .primary')
  await expect(p.locator('#checkout')).toHaveText('Empty folder')
  await expect(p.locator('#files .sidebtn')).toHaveText(['Project notes', 'To-do'])
  await p.click('#files [aria-label="Project notes"]')
  await expect(p.locator('#preview h1')).toHaveText('Orbit')
  await expect(p.locator('#filename')).toHaveText('Project notes')
  if (process.env.CC_SHOTS)
    await p.screenshot({ path: join(process.env.CC_SHOTS, 'markdown-preview.png') })
  if (process.env.CC_SHOTS) {
    await p.locator('#spaceTools').scrollIntoViewIfNeeded()
    const section = await p.locator('#spaceTools').locator('..').boundingBox()
    const browserBox = await p.locator('#fileBrowser').boundingBox()
    await p.screenshot({
      path: join(process.env.CC_SHOTS, 'orbit-sidebar.png'),
      clip: {
        x: browserBox.x,
        y: section.y,
        width: browserBox.width,
        height: browserBox.y + 140 - section.y,
      },
    })
  }
  await p.click('#findFile')
  await p.fill('#fileQuery', 'To-do')
  await expect(p.locator('#fileResults')).toHaveText('No matching files')
  await p.press('#fileQuery', 'Escape')
  mkdirSync(join(root, 'docs'))
  writeFileSync(join(root, 'Project notes.md'), 'My version')
  symlinkSync(home, join(root, 'outside'))
  await p.click('#refresh')
  await expect(p.locator('#checkout')).toContainText('Project notes.md')
  await expect(p.locator('#spaceTools')).toContainText('Project notes')
  await expect(p.locator('#fileBrowser')).not.toContainText('To-do.md')
  await expect(p.locator('#fileBrowser')).not.toContainText('Live with team')
  await p.click('#files [aria-label="To-do"]')
  await expect(p.locator('#preview h1')).toHaveText('Priorities')
  await expect(p.locator('#fileScope')).toHaveText('Shared')
  await expect(p.locator('#applyFile')).toHaveCount(0)
  await p.click('#files [aria-label="Manage To-do"]')
  await p.fill('#fields input', 'Draft.ts')
  await p.click('#actions .primary')
  await expect(p.locator('#filename')).toHaveText('Draft')
  await p.click('#files [aria-label="Project notes"]')
  await expect(p.locator('#preview h1')).toHaveText('Orbit')
  await p.click('#copyMarkdown')
  await p.click('#actions .primary')
  await expect(p.locator('#error')).toContainText('already exists')
  expect(readFileSync(join(root, 'Project notes.md'), 'utf8')).toBe('My version')
  for (const name of ['../escape.md', 'outside/escape.md', '.collabcode/config.md', 'bad.txt']) {
    await p.fill('#fields input', name)
    await p.click('#actions .primary')
    await expect(p.locator('#error')).not.toBeEmpty()
  }
  await p.fill('#fields input', 'docs/Project notes.md')
  await p.click('#actions .primary')
  await expect(p.locator('#checkout [data-path="docs/Project notes.md"]')).toBeVisible()
  expect(readFileSync(join(root, 'docs', 'Project notes.md'), 'utf8')).toBe(
    sampleFiles['Project notes.md'],
  )
  await expect(p.locator('#fileScope')).toHaveText('Local')
  await expect(p.locator('#files')).toContainText('Project notes')
  await p.setInputFiles('#textinput', {
    name: 'Checklist.MARKDOWN',
    mimeType: 'text/markdown',
    buffer: Buffer.from('# Test'),
  })
  await expect(p.locator('#actions .primary')).toHaveText('Share copy')
  await expect(p.locator('.reviewText')).toHaveText('# Test')
  await p.click('#actions .primary')
  await expect(p.locator('#preview h1')).toHaveText('Test')
  expect(readdirSync(root)).not.toContain('Checklist.MARKDOWN')
  await expect(p.locator('#fileBrowser')).not.toContainText('Checklist')
  await p.setInputFiles('#textinput', {
    name: 'Agenda.txt',
    mimeType: 'text/plain',
    buffer: Buffer.from('Review changes'),
  })
  await p.click('#actions .primary')
  await expect(p.locator('#spaceTools')).toContainText('Agenda')
  await expect(p.locator('#spaceTools')).toContainText('Checklist')
  await expect(p.locator('#preview')).toContainText('Review changes')
  await p.click('.fold[aria-controls="spaceTools"]')
  await p.click('#newfile')
  await expect(p.locator('#fields input')).toHaveValue('Untitled')
  await p.fill('#fields input', 'Brief.txt')
  await p.click('#actions .primary')
  await expect(p.locator('#spaceTools')).toBeVisible()
  await expect(p.locator('#editor .cm-content')).toBeFocused()
  await p.keyboard.insertText('# Milestones\n\n- [ ] Launch')
  await p.click('#previewToggle')
  await expect(p.locator('#preview h1')).toHaveText('Milestones')
  await p.check('#preview input')
  await p.click('#previewToggle')
  await expect(p.locator('#editor')).toContainText('[x]')
  await p.click('[aria-label="Manage Brief"]')
  await p.fill('#fields input', 'Brief v1.2.md')
  await p.click('#actions .primary')
  await expect(p.locator('#files')).toContainText('Brief v1.2')
  await p.reload()
  await expect(p.locator('#files')).toContainText('Project notes')
  await expect(p.locator('#files')).toContainText('Brief v1.2')
  await expect(p.locator('#files')).toContainText('Draft')
  await expect(p.locator('#tree')).not.toContainText('Brief v1.2')
  await expect(p.locator('#tree')).not.toContainText('Draft.ts')
  await p.click('#checkout [data-path="Project notes.md"]')
  await expect(p.locator('#preview')).toHaveText('My version')
})
test('only Shared space syncs between two private checkouts', { timeout: 60000 }, async (t) => {
  const h = await launch(49830),
    g = await launch(49831)
  const browser = await chromium.launch({
    executablePath: process.env.CC_CHROME,
  })
  t.after(async () => {
    await browser.close()
    await stop(h)
    await stop(g)
  })
  const errors = []
  const save = (page) => page.click('#actions .primary')
  const [p, q] = await Promise.all(
    [h, g].map(async (service) => {
      const page = await browser.newPage({
        viewport: { width: 1380, height: 860 },
      })
      page.setDefaultTimeout(6000)
      page.on('pageerror', (e) => errors.push(e.message))
      await page.goto(service.url)
      await page.getByRole('button', { name: 'Use locally' }).click()
      await expect(page.locator('#status')).toHaveText('Local only')
      return page
    }),
  )
  const paths = ['Orbit', 'Ben'].map((name) => {
    const root = join(home, name)
    mkdirSync(join(root, 'src'), { recursive: true })
    writeFileSync(join(root, 'src', 'routes.ts'), 'export const routes = ["' + name + '"]')
    writeFileSync(join(root, 'src', name + '-private.txt'), name)
    for (let i = 0; i < 20; i++) writeFileSync(join(root, 'file-' + i + '.txt'), name)
    writeFileSync(join(root, '.env'), 'local only')
    return root
  })
  const index = new DatabaseSync(join(home, 'state_5.sqlite'))
  index.exec(
    'CREATE TABLE IF NOT EXISTS threads(id TEXT, cwd TEXT, name TEXT, title TEXT, source TEXT, archived INTEGER, updated_at INTEGER)',
  )
  const add = index.prepare('INSERT INTO threads VALUES(?,?,?,?,?,?,?)')
  const savedID = randomUUID()
  add.run(savedID, realpathSync(paths[0]), 'Map toolbar', 'Old title', 'vscode', 0, 8)
  add.run(randomUUID(), realpathSync(paths[0]), null, 'Route tests', 'cli', 0, 7)
  add.run(randomUUID(), realpathSync(paths[0]), null, 'Archived', 'cli', 1, 6)
  add.run(randomUUID(), realpathSync(paths[0]), null, 'Background job', 'subagent', 0, 5)
  add.run(randomUUID(), realpathSync(paths[1]), null, 'Other folder', 'cli', 0, 4)
  index.close()
  await p.click('#folder')
  await p.fill('#path', paths[0])
  await save(p)
  await p.click('#share')
  await save(p)
  await p.selectOption('#address', '127.0.0.1')
  const code = await p.locator('#fields textarea').inputValue()
  await p.click('#cancel')
  await q.click('#join')
  await q.fill('#fields textarea', code)
  await q.fill('#path', paths[1])
  await q.fill('#joinName', 'Ben')
  await save(q)
  await expect(q.locator('#status')).toHaveText('Connected')
  await expect(p.locator('.savedChat')).toHaveText(['Map toolbar', 'Route tests'])
  writeFileSync(join(paths[1], 'Roadmap.md'), 'Ben’s draft')
  await p.click('#newMarkdown')
  await p.fill('#fields input', 'Roadmap.md')
  await expect(p.locator('#actions .primary')).toHaveText('Create local file')
  await save(p)
  await expect(p.locator('#checkout [data-path="Roadmap.md"]')).toBeVisible()
  await p.click('#editor .cm-content')
  await p.keyboard.insertText('# Local roadmap')
  await p.click('#save')
  await expect
    .poll(() => readFileSync(join(paths[0], 'Roadmap.md'), 'utf8'))
    .toBe('# Local roadmap')
  await expect(q.locator('#liveFiles')).toHaveCount(0)
  await expect(q.locator('#spaceTools')).not.toContainText('Roadmap')
  expect(readFileSync(join(paths[1], 'Roadmap.md'), 'utf8')).toBe('Ben’s draft')
  await expect(q.locator('.savedChat')).toHaveText(['Other folder'])
  await p.hover('[aria-label="Resume Map toolbar"]')
  await p.click('[aria-label="Archive Map toolbar"]')
  await expect(p.locator('.savedChat')).toHaveText(['Route tests'])
  await p.reload()
  await p.click('#archivedChats')
  await expect(p.locator('.archivedRow')).toContainText('Map toolbar')
  await p.click('.restoreChat')
  await expect(p.locator('#agentTerm')).toContainText(savedID)
  await expect(p.locator('.savedChat')).toHaveText(['Route tests'])
  await expect(q.locator('#people')).not.toContainText('Map toolbar')
  await p.click('#endAgent')
  await expect(p.locator('.savedChat')).toHaveText(['Map toolbar', 'Route tests'])
  await p.click('#rootLabel')
  await expect(p.locator('#checkout')).toBeHidden()
  await p.click('#rootLabel')
  const toolbar = await p.locator('.browserToolbar').boundingBox()
  await p.locator('#tree').evaluate((list) => {
    list.scrollTop = list.scrollHeight
  })
  expect(await p.locator('#tree').evaluate((list) => list.scrollTop)).toBeGreaterThan(0)
  expect(await p.locator('.browserToolbar').boundingBox()).toEqual(toolbar)
  await p.click('#findFile')
  await p.fill('#fileQuery', 'SRC/routes')
  await expect(p.locator('#fileResults button')).toHaveCount(1)
  await p.press('#fileQuery', 'Enter')
  await expect(p.locator('#editor')).toContainText('Orbit')
  await p.press('#fileQuery', 'Escape')
  await expect(p.locator('#fileQuery')).toBeHidden()
  await p.press('[data-path="src"]', 'ArrowRight')
  await expect(p.locator('[data-path="src/routes.ts"]')).toBeVisible()
  if (process.env.CC_SHOTS) {
    await p.locator('aside').screenshot({ path: join(process.env.CC_SHOTS, 'file-browser.png') })
  }
  await p.press('[data-path="src/routes.ts"]', 'ArrowLeft')
  await expect(p.locator('[data-path="src"]')).toBeFocused()
  await p.press('[data-path="src"]', 'ArrowLeft')
  await p.click('#checkout [data-path=".env"]')
  await expect(p.locator('#publishFile')).toHaveCount(0)
  for (const page of [p, q]) {
    await page.click('#checkout [data-path="src"]')
    await page.click('#checkout [data-path="src/routes.ts"]')
  }
  await expect(q.locator('#editor')).toContainText('Ben')
  await p.click('#refresh')
  await expect(p.locator('[data-path="src/routes.ts"]')).toBeVisible()
  await expect(p.locator('#files')).toBeEmpty()
  await expect(p.locator('#fileScope')).toHaveText('Local')
  await p.setInputFiles('#textinput', join(paths[0], '.env'))
  await expect(p.locator('#toast')).toContainText('private')
  await expect(p.locator('dialog')).toBeHidden()
  const original = join(paths[0], 'src', 'routes.ts')
  await p.setInputFiles('#textinput', original)
  await expect(p.locator('.reviewText')).toContainText('Orbit')
  await p.click('#cancel')
  await expect(q.locator('#files')).toBeEmpty()
  await p.setInputFiles('#textinput', original)
  await save(p)
  await expect(q.locator('#files')).toContainText('routes')
  await expect(q.locator('#files')).not.toContainText('src/')
  await expect(q.locator('#checkout .hasLive')).toHaveCount(0)
  await expect(q.locator('#tree')).not.toContainText('Orbit-private')
  await expect(q.locator('#editor')).toContainText('Ben')
  await q.click('#files [aria-label="routes"]')
  const edit = async (page, value) => {
    await page.click('#editor .cm-content')
    await page.keyboard.press('End')
    await page.keyboard.insertText(value)
  }
  await q.click('#previewToggle')
  await edit(q, ' // Ben')
  await expect(p.locator('#preview')).toContainText('// Ben')
  await expect(p.locator('#editor')).toContainText('// Ben')
  await expect(p.locator('#chat')).toBeVisible()
  await p.fill('#prompt', 'Plan route search')
  await p.click('#newChat')
  await p.fill('#prompt', 'Review map permissions')
  await p.click('#newChat')
  await p.fill('#prompt', 'How should we test the new route?')
  if (process.env.CC_SHOTS) {
    await p.setViewportSize({ width: 1380, height: 1080 })
    await p.screenshot({ path: join(process.env.CC_SHOTS, 'workspace.png') })
  }
  await expect(q.locator('#chats')).not.toContainText('route search')
  const disk = (i) => readFileSync(join(paths[i], 'src', 'routes.ts'), 'utf8')
  expect(disk(0)).toBe('export const routes = ["Orbit"]')
  expect(disk(1)).toBe('export const routes = ["Ben"]')
  await p.click('#checkout [data-path="src/routes.ts"]')
  await expect(p.locator('#fileScope')).toHaveText('Local')
  await expect(p.locator('#editor')).not.toContainText('// Ben')
  await edit(p, ' // private')
  await p.click('#save')
  await expect.poll(() => disk(0)).toContain('private')
  await edit(q, ' approved')
  await expect(p.locator('#editor')).not.toContainText('approved')
  await q.reload()
  await q.click('#files [aria-label="routes"]')
  await expect(q.locator('#preview')).toContainText('approved')
  await expect(q.locator('#editor')).not.toContainText('private')
  await p.click('#files .itemOptions')
  await p.click('#actions .danger')
  await save(p)
  await expect(q.locator('#files')).toBeEmpty()
  await expect(q.locator('#chat')).toBeVisible()
  expect(disk(0)).toBe('export const routes = ["Orbit"] // private')
  expect(disk(1)).toBe('export const routes = ["Ben"]')
  expect(errors).toEqual([])
})
test(
  'AI proposals and opt-in live chats require explicit owner actions',
  { timeout: 75000 },
  async (t) => {
    const host = await launch(49931),
      guest = await launch(49932),
      third = await launch(49933)
    const browser = await chromium.launch({ executablePath: process.env.CC_CHROME })
    t.after(async () => {
      await browser.close()
      await stop(host)
      await stop(guest)
      await stop(third)
    })
    const errors = []
    const [p, q, r] = await Promise.all(
      [host, guest, third].map(async (service) => {
        const page = await browser.newPage({ viewport: { width: 1340, height: 850 } })
        page.setDefaultTimeout(12000)
        page.on('pageerror', (e) => {
          errors.push(e.message)
          console.error(e)
        })
        await page.goto(service.url)
        await page.getByRole('button', { name: 'Use locally' }).click()
        return page
      }),
    )
    const save = (page) => page.click('#actions .primary')
    const click = (page, name) => page.getByRole('button', { name, exact: true }).click()
    const shot = async (page, name) => {
      if (process.env.CC_SHOTS)
        await page.screenshot({ path: join(process.env.CC_SHOTS, name + '.png') })
    }
    await p.click('#profile')
    await p.fill('#fields input', 'Alex')
    await save(p)
    await p.click('#share')
    await save(p)
    await p.selectOption('#address', '127.0.0.1')
    const code = await p.locator('#fields textarea').inputValue()
    await p.click('#cancel')
    await q.click('#join')
    await q.fill('#fields textarea', code)
    await q.fill('#joinName', 'Ben')
    await save(q)
    await expect(p.locator('#people')).toContainText('Ben')
    await p.click('#share')
    await p.click('[aria-label="Invite another person"]')
    await p.selectOption('#permission', 'viewer')
    await save(p)
    await p.selectOption('#address', '127.0.0.1')
    const viewerCode = await p.locator('#fields textarea').inputValue()
    await p.click('#cancel')
    await r.click('#join')
    await r.fill('#fields textarea', viewerCode)
    await r.fill('#joinName', 'Sam')
    await save(r)
    await expect(p.locator('#people')).toContainText('Sam')
    await p.click('.planDescription')
    await p.fill(
      '#projectDescription',
      'Orbit helps cyclists find nearby trails that match their ability, available time and preferred terrain. Riders can use their current location or enter an area, browse trails on a map or in a list, and filter by distance, difficulty and surface. For the first release, riders should be able to choose a trail, see its route, distance, elevation gain and starting point, then save it for later. Use a small set of sample trails in one test area. Leave turn-by-turn navigation, ride recording and social features for later.',
    )
    await save(p)
    const propose = async (page, request) => {
      await page.click('#planAI')
      if (request) await page.fill('#planRequest', request)
      await click(page, 'Generate proposal')
    }
    await propose(p, 'invalid')
    await expect(p.locator('#error')).toContainText('structured plan')
    await p.click('#cancel')
    await propose(p, 'wait')
    await click(p, 'Stop')
    await expect(p.locator('#error')).toContainText('stopped')
    await p.click('#cancel')
    await propose(p)
    await expect(p.locator('.proposalList')).toContainText('Search nearby')
    await expect(q.locator('.planRow')).toHaveCount(0)
    await click(p, 'Discard')
    await expect(p.locator('.planRow')).toHaveCount(0)
    await propose(p)
    await click(p, 'Revise')
    await p.fill('#planRequest', 'Use descriptive titles')
    await click(p, 'Generate proposal')
    await expect(p.locator('.proposalList')).toContainText('Find local trails')
    await shot(p, 'proposal')
    await click(p, 'Approve changes')
    await expect(q.locator('.planRow')).toHaveCount(3)
    await expect(q.locator('#plan')).toContainText('Filter by surface')
    await propose(p)
    await expect(p.locator('.proposalList')).toContainText('Blocked')
    await q.click('[aria-label="Edit Search nearby"]')
    await q.fill('#fields input', 'Location')
    await save(q)
    await expect(p.locator('#plan')).toContainText('Location')
    await click(p, 'Approve changes')
    await expect(p.locator('#error')).toContainText('changed')
    await click(p, 'Discard')
    await expect(q.locator('.planRow')).toHaveCount(3)
    await propose(q)
    await click(q, 'Approve changes')
    await expect(p.locator('.planRow')).toHaveCount(4)
    await expect(p.locator('#plan')).toContainText('Blocked')
    await expect(p.locator('.planAssignee')).toHaveAttribute('title', 'Assigned to Ben')
    await expect(p.locator('#plan .planTitle span')).toHaveText([
      'Find local trails',
      'Trail search',
      'Testing',
      'Filter by surface',
    ])
    await propose(p, 'remove')
    await expect(p.locator('.proposalList')).toContainText('Trail search')
    await expect(p.locator('#actions .primary')).toBeDisabled()
    await click(p, 'Discard')
    await p.fill('#prompt', 'Explain the route planner')
    await p.press('#prompt', 'Enter')
    await click(p, 'Update plan from reply')
    await click(p, 'Generate proposal')
    await expect(p.locator('.proposalList')).toContainText('In review')
    await click(p, 'Approve changes')
    await expect(q.locator('#plan')).toContainText('In review')
    await expect(p.locator('#chats .active small')).toHaveCount(0)
    await expect(q.locator('#chats')).not.toContainText('route planner')
    await p.click('#newChat')
    await p.fill('#prompt', 'My private draft')
    const manage = () => p.click('[aria-label="Manage chat Explain the route planner"]')
    await manage()
    await click(p, 'Share chat')
    await expect(p.locator('#chatRecipient')).toContainText('Ben')
    await p.selectOption('#chatRecipient', { label: 'Ben' })
    await click(p, 'Start sharing')
    await expect(q.locator('#chats .sharedChatGroup')).toContainText('Alex')
    await expect(q.locator('#chats')).not.toContainText('private draft')
    await shot(q, 'shared-list')
    await q.click('.sharedChat')
    await expect(q.locator('.chatTranscript h2')).toHaveText('How the route planner works')
    await expect(q.locator('.chatTranscript')).not.toContainText('Read src/routes.ts')
    await shot(q, 'shared-chat')
    const request = async (text) => {
      await q.fill('#suggestPrompt', text)
      await click(q, 'Request approval')
      await p.click('.promptRequest')
      await expect(p.locator('#promptReview')).toHaveText(text)
    }
    await request('Do not send')
    await click(p, 'Decline')
    await expect(q.locator('#viewChat > p[role=status]')).toContainText('declined')
    await expect(p.locator('.myPrompt')).toHaveCount(1)
    await request('Which tests cover trail filters?')
    await shot(p, 'prompt-review')
    await expect(p.locator('.myPrompt')).toHaveCount(1)
    await click(p, 'Approve and send')
    await expect(q.locator('.chatTranscript')).toContainText('AGENT-PROMPT Which tests')
    await expect(p.locator('.myPrompt')).toHaveCount(2)
    await expect(p.locator('#prompt')).toHaveValue('My private draft')
    await expect(r.locator('#chats')).not.toContainText('route planner')
    await expect(r.locator('.sharedChat')).toHaveCount(0)
    await request('Another request')
    await click(p, 'Decline')
    await expect(p.locator('.myPrompt')).toHaveCount(2)
    await manage()
    await click(p, 'Stop sharing')
    await expect(q.locator('dialog')).not.toBeVisible()
    await expect(q.locator('.sharedChat')).toHaveCount(0)
    await propose(q, 'remove')
    await q.check('.planConfirm input')
    await click(q, 'Approve changes')
    await expect(p.locator('.planRow')).toHaveCount(2)
    await expect(p.locator('#plan')).not.toContainText('Trail search')
    await manage()
    await click(p, 'Share chat')
    await p.selectOption('#chatRecipient', { label: 'Ben' })
    await click(p, 'Start sharing')
    await q.click('.sharedChat')
    await request('Cancel on disconnect')
    await q.reload()
    await expect(p.locator('dialog')).not.toBeVisible()
    await expect(p.locator('.myPrompt')).toHaveCount(2)
    await expect(q.locator('#status')).toHaveText('Connected')
    await expect(q.locator('.sharedChat')).toHaveCount(0)
    await expect(q.locator('.planRow')).toHaveCount(2)
    await manage()
    await click(p, 'Share chat')
    await p.selectOption('#chatRecipient', { label: 'Sam' })
    await click(p, 'Start sharing')
    await r.click('.sharedChat')
    await expect(r.locator('.chatTranscript')).toContainText('Which tests')
    await expect(r.locator('#suggestPrompt')).toHaveCount(0)
    await expect(q.locator('.sharedChat')).toHaveCount(0)
    expect(errors).toEqual([])
  },
)

test(
  'archive and restore a chat, answer Codex questions and review imported and in-chat plans',
  { timeout: 40000 },
  async (t) => {
    const host = await launch(49941)
    t.after(() => stop(host))
    const browser = await chromium.launch({ executablePath: process.env.CC_CHROME })
    t.after(() => browser.close())
    const p = await browser.newPage({ viewport: { width: 1340, height: 815 } })
    p.on('pageerror', (e) => console.error(e.message))
    p.setDefaultTimeout(5000)
    await p.goto(host.url)
    await p.getByRole('button', { name: 'Use locally' }).click()
    const send = async (text) => {
      await p.fill('#prompt', text)
      await p.press('#prompt', 'Enter')
    }
    const shot = async (name) => {
      if (process.env.CC_SHOTS)
        await p.screenshot({ path: join(process.env.CC_SHOTS, name + '.png') })
    }
    await p.click('#planAI')
    const changes = ['Phase 1', 'Feature 1', 'Subfeature 1'].map((value, i) => ({
      action: 'add',
      id: 'new' + (i + 1),
      value,
      parent: i ? 'new' + i : '',
      before: '',
    }))
    await p.setInputFiles('#proposal input[type=file]', {
      name: 'proposal.json',
      mimeType: 'application/json',
      buffer: Buffer.from(JSON.stringify({ summary: 'Test import', changes })),
    })
    await expect(p.locator('.proposalList')).toContainText('Subfeature 1')
    await expect(p.locator('.planRow')).toHaveCount(0)
    await p.click('#actions .primary')
    await expect(p.locator('.planRow')).toHaveCount(3)
    await send('Plan the first release for Orbit')
    await expect(p.locator('#prompt')).toBeHidden()
    await expect(p.locator('.questionActions .primary')).toBeDisabled()
    await p.setViewportSize({ width: 1040, height: 680 })
    await p.click('.questionOption >> nth=0')
    await expect(p.locator('#toast')).toBeHidden()
    await shot('questions')
    if (process.env.CC_SHOTS)
      await p
        .locator('.questionCard')
        .screenshot({ path: join(process.env.CC_SHOTS, 'compact-questions.png') })
    await p.click('.questionOption:has-text("Write my own")')
    await p.fill('[aria-label="Answer Area"]', 'One test town')
    await p.click('#newChat')
    await expect(p.locator('#prompt')).toBeVisible()
    await p.click('#chats .sidebtn:has-text("Plan the first")')
    await expect(p.locator('[aria-label="Answer Area"]')).toHaveValue('One test town')
    await p.click('.questionOption >> nth=0')
    expect((await p.locator('.questionCard').boundingBox()).height).toBeLessThan(145)
    await p.click('.questionActions .primary')
    await p.fill('[aria-label="Answer Goal"]', 'Find trails')
    await p.click('.questionActions button:has-text("Back")')
    await expect(p.locator('.questionOption').first()).toHaveAttribute('aria-pressed', 'true')
    await p.click('.questionActions .primary')
    await expect(p.locator('[aria-label="Answer Goal"]')).toHaveValue('Find trails')
    await shot('answer')
    await p.click('#chats .active + .chatOptions')
    await expect(p.locator('.archiveAction')).toBeDisabled()
    await p.click('#cancel')
    await p.click('.questionActions .primary')
    await expect(p.locator('.reply').last()).toContainText('Your choices Nearby / Find trails')
    await p.fill('#prompt', 'a draft')
    await p.click('#chats .active + .chatOptions')
    await expect(p.locator('.archiveAction')).toBeDisabled()
    await p.click('#cancel')
    await p.fill('#prompt', '')
    await p.click('#chats .active + .chatOptions')
    await p.click('.archiveAction')
    await expect(p.locator('dialog')).not.toBeVisible()
    await p.reload()
    await p.click('#archivedChats')
    await expect(p.locator('.archivedRow')).toContainText('Plan the first release')
    await p.fill('#archiveSearch', 'missing')
    await expect(p.locator('.archivedRow')).toHaveCount(0)
    await p.fill('#archiveSearch', '')
    await shot('archive')
    await p.click('.restoreChat')
    await expect(p.locator('.reply').last()).toContainText('Your choices Nearby / Find trails')
    await send('update project')
    await expect(p.locator('.reply').last()).toContainText('Proposal sent')
    await p.click('[aria-label="Edit Feature 1"]')
    await p.fill('#fields input', 'Updated elsewhere')
    await p.click('#actions .primary')
    await p.click('.planOffer button')
    await expect(p.locator('#error')).toContainText('changed')
    await p.click('#cancel')
    await send('update project')
    await expect(p.locator('.reply').last()).toContainText('Proposal sent')
    await expect(p.locator('.planOffer button')).toHaveCount(2)
    await p.locator('.planOffer button').last().click()
    await expect(p.locator('.planRisk')).toContainText('Subfeature 1')
    await expect(p.locator('#plan')).toContainText('Phase 1')
    await expect(p.locator('#actions .primary')).toBeDisabled()
    await p.check('.planConfirm input')
    await shot('direct')
    await p.click('#actions .primary')
    await expect(p.locator('#plan')).toContainText('Trail discovery')
    await expect(p.locator('.planRow')).toHaveCount(1)
    await send('Plan the first release for Orbit')
    await p.click('.questionActions button:has-text("Skip all")')
    await expect(p.locator('.reply').last()).toContainText('Skipped questions')
    await expect(p.locator('#prompt')).toBeVisible()
    await send('Plan the first release for Orbit')
    await p.click('.stopQuestion')
    await expect(p.locator('.questionCard')).toHaveCount(0)
    await expect(p.locator('#prompt')).toBeVisible()
  },
)

test(
  'checkout files open next to chat and can swap, resize or focus without losing edits',
  { timeout: 40000 },
  async (t) => {
    const host = await launch(49946)
    t.after(() => stop(host))
    const browser = await chromium.launch({ executablePath: process.env.CC_CHROME })
    t.after(() => browser.close())
    const p = await browser.newPage({ viewport: { width: 1524, height: 814 } })
    p.setDefaultTimeout(5000)
    const errors = []
    p.on('pageerror', (e) => errors.push(e.message))
    const folder = join(home, 'split-test')
    mkdirSync(folder)
    writeFileSync(
      join(folder, 'MVP-PLAN.md'),
      '# Orbit · Cycling trails\n\n## Phase 1 · Trail foundations\n\n- Define the pilot area and validate one sample cycling route.\n- Show the route, start point, distance and elevation gain.\n- Verify 6–10 varied trails.\n\n## Phase 2 · Trail discovery\n\n- Find nearby trails.\n- Keep map and list results in sync.\n- Filter by distance, difficulty and surface.\n\n## Phase 3 · Saving and validation\n\n- Save and reopen trails.\n- Test with five cyclists.',
    )
    writeFileSync(join(folder, 'other.txt'), 'Another file')
    await p.goto(host.url)
    await p.getByRole('button', { name: 'Use locally' }).click()
    await p.click('#folder')
    await p.fill('#path', folder)
    await p.click('#actions .primary')
    await expect(p.locator('[data-path="MVP-PLAN.md"]')).toBeVisible()
    await p.fill('#prompt', 'Explain the route planner')
    await p.press('#prompt', 'Enter')
    await expect(p.locator('.reply h2')).toHaveText('How the route planner works')
    await p.fill('#prompt', 'Keep this draft')
    const bounds = (selector) => p.locator(selector).boundingBox()
    const openPlan = () => p.click('[data-path="MVP-PLAN.md"]')
    await openPlan()
    await expect(p.locator('#preview')).toContainText('Cycling trails')
    await expect(p.locator('#prompt')).toBeVisible()
    await p.click('#openPlan')
    await expect(p.locator('#chat')).toBeHidden()
    await expect(p.locator('#document')).toBeHidden()
    await p.click('#closePlan')
    await expect(p.locator('#prompt')).toHaveValue('Keep this draft')
    await expect(p.locator('#preview')).toBeVisible()
    const start = await bounds('#document')
    expect(start.x).toBeGreaterThan((await bounds('#chat')).x)
    if (process.env.CC_SHOTS)
      await p.screenshot({ path: join(process.env.CC_SHOTS, 'chat-and-plan.png') })
    await p.click('#swapPanes')
    expect((await bounds('#document')).x).toBeLessThan((await bounds('#chat')).x)
    await p.press('#divider', 'ArrowRight')
    expect((await bounds('#document')).width).toBeGreaterThan(start.width)
    await p.click('#expandFile')
    await expect(p.locator('#chat')).toBeHidden()
    expect((await bounds('#document')).width).toBe((await bounds('#panes')).width)
    await p.click('#showsplit')
    await p.click('#previewToggle')
    await p.click('#editor .cm-content')
    await p.keyboard.insertText('Unsaved change')
    await p.click('#expandChat')
    await expect(p.locator('#document')).toBeHidden()
    await expect(p.locator('#prompt')).toHaveValue('Keep this draft')
    await p.click('[data-path="other.txt"]')
    await expect(p.locator('#toast')).toContainText('Save or close')
    await openPlan()
    await expect(p.locator('#editor')).toContainText('Unsaved change')
    await p.click('#save')
    await expect(p.locator('#save')).toBeDisabled()
    await p.setViewportSize({ width: 830, height: 800 })
    await expect(p.locator('#divider')).toHaveAttribute('aria-orientation', 'horizontal')
    expect((await bounds('#document')).y).toBeLessThan((await bounds('#chat')).y)
    await p.click('#swapPanes')
    expect((await bounds('#document')).y).toBeGreaterThan((await bounds('#chat')).y)
    await p.press('#divider', 'ArrowDown')
    await expect(p.locator('#divider')).toHaveAttribute('aria-valuenow', '43')
    await p.setViewportSize({ width: 1524, height: 814 })
    await p.click('#swapPanes')
    await p.reload()
    await openPlan()
    await expect(p.locator('#document')).toBeVisible()
    expect((await bounds('#document')).x).toBeLessThan((await bounds('#chat')).x)
    await expect(p.locator('#divider')).toHaveAttribute('aria-valuenow', '44')
    await p.click('#closefile')
    await expect(p.locator('#document')).toBeHidden()
    await expect(p.locator('#chat')).toBeVisible()
    expect(errors).toEqual([])
  },
)
