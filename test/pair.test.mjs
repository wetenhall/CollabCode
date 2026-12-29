import { test } from 'node:test'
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
import { spawn, execFileSync } from 'node:child_process'
import { once } from 'node:events'
import { chromium, expect } from '@playwright/test'

const home = mkdtempSync(join(tmpdir(), 'cc-test-'))
const bin = join(home, 'tools')
mkdirSync(bin)
writeFileSync(
  join(bin, 'codex'),
  '#!/bin/sh\nprintf "AGENT-PROMPT %s\\n" "$2"\npwd\nread reply\n',
  { mode: 0o755 },
)
const origin = (p) => 'http://127.0.0.1:' + p
async function launch(p) {
  const pkg = process.env.CC_TEST_PACKAGE
  const child = spawn(
    pkg ? join(pkg, 'MacOS/node') : process.execPath,
    [pkg ? join(pkg, 'Resources/server.cjs') : 'dist/server.cjs'],
    {
      env: {
        ...process.env,
        PATH: bin + ':' + process.env.PATH,
        CC_PORT: String(p),
        CC_PEER_PORT: String(p + 10),
        CC_HOME: join(home, String(p)),
      },
      stdio: ['ignore', 'pipe', 'inherit'],
    },
  )
  const [message] = await Promise.race([
    once(child.stdout, 'data'),
    once(child, 'exit').then(() => {
      throw Error('server exited')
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
      headers: { origin: 'https://example.org', 'content-type': 'application/json' },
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
        const page = await browser.newPage({ viewport: { width: 1190, height: 760 } })
        page.setDefaultTimeout(5000)
        page.on('pageerror', (e) => {
          console.error(e)
          errors.push(e)
        })
        page.on('console', (m) => {
          if (m.type() === 'error') console.error(m.text())
        })
        await page.goto(port === a ? host.url : guest.url)
        await expect(page.locator('#status')).toHaveText('Local only')
        return page
      }),
    )
    const screenshot = async (page, key) => {
      if (process.env.CC_SHOTS)
        await page.screenshot({ path: join(process.env.CC_SHOTS, key + '.png') })
    }
    await expect(p.locator('#tree')).toContainText('No local files')
    await screenshot(p, 'initial')
    const root = realpathSync(mkdtempSync(join(home, 'my checkout ')))
    const localPath = join(root, 'example.ts')
    execFileSync('git', ['init', '-q', '-b', 'topic', root])
    execFileSync('git', ['-C', root, 'remote', 'add', 'origin', 'git@github.com:team/demo.git'])
    writeFileSync(localPath, 'const old = 1')
    symlinkSync(join(home, 'tools'), join(root, 'outside'))
    await p.click('#folder')
    await p.fill('#path', root)
    await p.click('#actions .primary')
    await expect(p.locator('#repo')).toContainText('GitHub · team/demo')
    await expect(p.locator('#branch')).toHaveText('topic')
    await expect(p.locator('#tree')).not.toContainText('outside')
    await p.click('#repo')
    await p.fill('#fields input', 'https://bitbucket.org/team/test.git')
    await p.click('#actions .primary')
    await expect(p.locator('#repo')).toContainText('Bitbucket · team/test')
    await p.click('#tree button')
    await p.click('#editor .cm-content')
    await p.keyboard.press('End')
    await p.keyboard.insertText(';')
    await p.click('#save')
    await expect.poll(() => readFileSync(localPath, 'utf8')).toBe('const old = 1;')
    await p.keyboard.insertText('new edits')
    writeFileSync(localPath, 'const updatedExternally = true;')
    await p.click('#save')
    await expect(p.locator('#toast')).toContainText('changed on disk')
    expect(readFileSync(localPath, 'utf8')).toBe('const updatedExternally = true;')
    await p.click('#closefile')
    await p.click('#actions .primary')
    await p.click('#tree button')
    await p.click('#terminal')
    await expect(p.locator('#shellTerm .xterm')).toHaveCount(1)
    await p.keyboard.type('pwd')
    await p.keyboard.press('Enter')
    await expect(p.locator('#shellTerm')).toContainText('my checkout')
    await expect(p.locator('#send')).toBeInViewport()
    await screenshot(p, 'terminal')
    await p.click('#endTerm')
    await p.fill('#prompt', 'test agent')
    await p.click('#send')
    await expect(p.locator('#agentTerm')).toContainText('AGENT-PROMPT test agent')
    await expect(p.locator('#agentTerm')).toContainText('my checkout')
    await p.click('#endAgent')
    await p.locator('#files button').filter({ hasText: 'To-do.md' }).click()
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
    await expect(p.locator('#count')).toHaveText('· 2')
    await expect(q.locator('#count')).toHaveText('· 2')
    await q.click('#profile')
    await q.fill('#fields input', 'Mia')
    await q.click('#actions .primary')
    await expect(p.locator('#people')).toContainText('Mia')
    await expect(q.locator('#tree')).not.toContainText('example.ts')
    await expect(q.locator('#repo')).toContainText('Bitbucket · team/test')
    await q.locator('#files button').filter({ hasText: 'To-do.md' }).click()
    await p.locator('#preview input').nth(1).check()
    await expect(q.locator('#preview input').nth(1)).toBeChecked()
    await expect(q.locator('#people')).toContainText('topic')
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
      buffer: await p.screenshot({ clip: { x: 0, y: 0, width: 120, height: 100 } }),
    })
    await expect(p.locator('[data-kind=image]')).toHaveCount(1)
    await p.click('#newfile')
    await p.fill('#fields input', 'Shared.md')
    await p.click('#actions .primary')
    await q.locator('#files button').filter({ hasText: 'Shared.md' }).click()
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
    await screenshot(q, 'split')
    await stop(host)
    await expect(q.locator('#status')).toHaveText('Reconnecting')
    await expect(q.locator('#count')).toHaveText('· 1')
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
      return readFileSync(await (await ready).path(), 'utf8')
    }
    const final = await exported(p)
    expect(final).toEqual(await exported(q))
    expect(final).not.toContain('Mia')
    await q.reload()
    await q.locator('#files button').filter({ hasText: 'Shared.md' }).click()
    await expect(q.locator('#preview')).toContainText('guest offline')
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
    await p.click('#create')
    await p.fill('#fields input[aria-label=Name]', 'New project')
    await p.click('#actions .primary')
    await expect(p.locator('#project')).toContainText('New project')
    await expect(p.locator('.object')).toHaveCount(0)
    await p.click('#showagent')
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
