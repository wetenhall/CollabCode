import { chromium, expect } from '@playwright/test'
import { unstable_dev } from 'wrangler'
import { test } from 'node:test'
import { once } from 'node:events'
import assert from 'node:assert/strict'
import { setTimeout as delay } from 'node:timers/promises'
import { randomBytes } from 'node:crypto'
import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir, homedir } from 'node:os'
import { join } from 'node:path'
import { spawn } from 'node:child_process'
import { WebSocket } from 'ws'
import * as Y from 'yjs'
import { Awareness } from 'y-protocols/awareness'
import { attach } from '../src/sync.js'

const home = mkdtempSync(join(tmpdir(), 'cc-relay-'))
const live =
  process.env.CC_LIVE === '1'
    ? JSON.parse(readFileSync(join(homedir(), '.collabcode', 'relay.json'), 'utf8'))
    : null
const token = live?.token || randomBytes(32).toString('base64url')
async function until(check) {
  for (let i = 0; i < 160; i++) {
    if (await check()) return
    await delay(100)
  }
  throw Error('Timed out waiting for ' + check)
}

test('Relay joins, access control, room isolation and reconnect', { timeout: 90000 }, async (t) => {
  process.env.WRANGLER_LOG_PATH = join(home, 'wrangler.log')
  process.env.WRANGLER_SEND_METRICS = 'false'
  const mf =
    !live &&
    (await unstable_dev('relay/worker.js', {
      config: 'relay/wrangler.jsonc',
      local: true,
      ip: '127.0.0.1',
      port: 0,
      vars: { HOST_TOKEN: token },
      logLevel: 'error',
      experimental: { disableExperimentalWarning: true, disableDevRegistry: true, watch: false },
    }))
  if (mf) t.after(() => mf.stop())
  const url = live?.url || 'ws://127.0.0.1:' + mf.port
  console.log(live ? 'Testing deployed Worker' : 'Testing local Worker')
  const denied = new WebSocket(url + '/v1', {
    headers: {
      'CC-Room': randomBytes(16).toString('base64url'),
      'CC-Channel': randomBytes(16).toString('base64url'),
      'CC-Side': 'host',
      'User-Agent': 'CollabCode/0.6',
    },
  })
  const [rejected] = await once(denied, 'error')
  assert.match(rejected.message, /403/)
  const services = []
  t.after(async () => {
    for (const s of services) await s.stop()
  })
  async function launch(i) {
    const port = 51070 + i
    const child = spawn(process.execPath, ['dist/server.cjs'], {
      env: {
        ...process.env,
        CC_HOME: join(home, String(i)),
        CC_PORT: port,
        CC_PEER_PORT: port + 100,
        CC_RELAY_URL: url,
        CC_RELAY_TOKEN: i === 0 ? token : '',
      },
      stdio: ['ignore', 'pipe', 'inherit'],
    })
    const origin = 'http://127.0.0.1:' + port
    const [message] = await Promise.race([
      once(child.stdout, 'data'),
      once(child, 'exit').then(() => {
        throw Error('Launch failed')
      }),
    ])
    const key = message.toString().trim().split('#')[1]
    const service = {
      origin,
      key,
      local: origin + '/#' + key,
      async stop() {
        if (child.exitCode === null && !child.signalCode) {
          child.kill()
          await once(child, 'exit')
        }
      },
      async api(action, params = {}) {
        const res = await fetch(origin + '/api', {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-cc-key': key, origin },
          body: JSON.stringify({ action, ...params }),
        })
        const data = await res.json()
        if (!res.ok) throw Error(data.error)
        return data
      },
      async observe(id) {
        const doc = new Y.Doc()
        const awareness = new Awareness(doc)
        const socket = new WebSocket(origin.replace('http:', 'ws:') + '/sync/' + id, 'cc-' + key, {
          origin,
        })
        const state = { doc, awareness, socket }
        t.after(() => {
          socket.terminate()
          awareness.destroy()
          doc.destroy()
        })
        // ws may deliver the first status frame in the same turn as open.
        // Install listeners synchronously, as the app does.
        socket.once('open', () => {
          attach(socket, doc, awareness, {
            onStatus: (s) => {
              if (!s.refreshProjects) state.status = s
            },
            onSync: () => (state.ready = true),
          })
        })
        await once(socket, 'open')
        // Initial document sync and membership status arrive separately.
        await until(() => state.ready && state.status?.role)
        return state
      },
    }
    services.push(service)
    return service
  }
  let host = await launch(0)
  const { id } = await host.api('create', { name: 'Team' })
  const members = async () => (await host.api('members', { id })).members
  const invite = async (role = 'editor', project = id) => {
    const data = await host.api('share', { id: project, internet: true, role })
    await until(
      async () =>
        (await host.api('members', { id: project })).members.find((m) => m.channel === data.channel)
          ?.ready,
    )
    return data.invites[0].code
  }
  // Use two real browser contexts as well as the protocol-level clients.
  const browser = await chromium.launch({ executablePath: process.env.CC_CHROME })
  t.after(() => browser.close())
  const guestService = await launch(12)
  const page = await browser.newPage()
  const visitor = await browser.newPage()
  const errors = []
  for (const target of [page, visitor]) target.on('pageerror', (e) => errors.push(e.message))
  await page.goto(host.local)
  await visitor.goto(guestService.local)
  await page.getByRole('button', { name: 'Use locally' }).click()
  await expect(visitor.locator('#accountWelcome')).toBeVisible()
  await page.click('.planDescription')
  await page.fill('#projectDescription', 'Shared context')
  await page.click('#actions .primary')
  await page.click('#addphase')
  await page.fill('#fields input', 'Planning')
  await page.click('#actions .primary')
  await page.click('[aria-label="Add feature to Planning"]')
  await page.fill('#fields input', 'Ship build')
  await page.fill('#itemDescription','Test signed build')
  await page.selectOption('#planStatus', 'In review')
  await page.click('#actions .primary')
  await page.click('#share')
  await expect(page.locator('#route')).toBeHidden()
  await expect(page.locator('#route')).toHaveValue('internet')
  await expect(page.locator('#permission')).toHaveValue('editor')
  if (process.env.CC_SHOTS)
    await page.locator('dialog').screenshot({ path: join(process.env.CC_SHOTS, 'invite.png') })
  await page.click('.connection summary')
  await page.selectOption('#route', 'direct')
  await expect(page.locator('.connection summary')).toContainText('LAN or VPN')
  await page.selectOption('#route', 'internet')
  await page.selectOption('#permission', 'viewer')
  await page.click('#actions .primary')
  await expect(page.locator('#advice')).toContainText('link ready', { timeout: 15000 })
  const link = await page.locator('#fields textarea').inputValue()
  assert(link.startsWith('collabcode://join/#'))
  assert(!link.includes(token))
  await visitor.evaluate((code) => window.receiveInvite(code), link)
  await visitor.fill('#joinName', 'Robin')
  await visitor.click('#actions .primary')
  await expect(visitor.locator('#share')).toHaveText('Viewer', { timeout: 15000 })
  await expect(visitor.locator('#newfile')).toBeDisabled()
  await expect(visitor.locator('#newboard')).toBeDisabled()
  await expect(visitor.locator('#addphase')).toBeDisabled()
  await expect(visitor.locator('#planAI')).toBeDisabled()
  await expect(visitor.locator('.planDescription')).toHaveText('Project description')
  await visitor.click('.planDescription')
  await expect(visitor.locator('#projectDescription')).toHaveValue('Shared context')
  await expect(visitor.locator('#projectDescription')).not.toBeEditable()
  await visitor.click('#actions .primary')
  await expect(visitor.locator('#plan')).toContainText('In review')
  await visitor.click('#openPlan')
  await expect(visitor.locator('#fullPlan')).toContainText('Test signed build')
  await expect(visitor.locator('#fullPlan .planBuild, #fullPlan .planAdd')).toHaveCount(0)
  await expect(visitor.locator('#fullPlanAI')).toBeHidden()
  await visitor.click('#closePlan')
  await expect(visitor.locator('#plan .planAdd, .itemOptions')).toHaveCount(0)
  await expect(visitor.locator('#project')).toBeDisabled()
  await visitor.click('#showboard')
  await expect(visitor.locator('[data-tool="note"]')).toBeDisabled()
  await expect(page.locator('#people')).toContainText('Robin')
  await page.click('#actions [aria-label="Manage access"]')
  await expect(page.locator('#members')).toContainText('Robin')
  await page.click('[aria-label="Remove Robin"]')
  await expect(visitor.locator('#status')).toHaveText('Reconnecting')
  await page.click('#cancel')
  assert.deepEqual(errors, [])
  await browser.close()
  console.log('Viewer browser and access management passed')
  const owner = await host.observe(id)
  const guests = []
  for (const n of [2, 5, 10]) {
    while (guests.length < n - 1) {
      const i = guests.length + 1
      const s = await launch(i)
      const code = await invite(i === 2 ? 'viewer' : 'editor')
      await s.api('join', { code, displayName: 'Guest ' + i })
      const peer = await s.observe(id)
      guests.push({ s, peer, code })
      assert.equal(peer.status.role, i === 2 ? 'viewer' : 'editor')
      assert.equal(peer.status.color, i)
      peer.awareness.setLocalState({ user: { name: 'Guest ' + i } })
      if (i !== 2) peer.doc.getMap('test').set('guest' + i, 'joined')
    }
    await until(() => owner.doc.getMap('test').size === n - 1 - (n >= 5 ? 1 : 0))
    await until(
      () => [...owner.awareness.getStates().values()].filter((s) => s.user).length === n - 1,
    )
    owner.doc.getMap('meta').set('name', 'Team ' + n)
    await until(() => guests.every((g) => g.peer.doc.getMap('meta').get('name') === 'Team ' + n))
    console.log(n + ' installations synchronised')
  }
  owner.doc.getMap('test').set('image', new Uint8Array(1300000).fill(7))
  await until(() => guests.every((g) => g.peer.doc.getMap('test').get('image')?.length === 1300000))
  const viewer = guests[1]
  viewer.peer.doc.getMap('test').set('blocked', true)
  await delay(250)
  assert.equal(owner.doc.getMap('test').has('blocked'), false)
  const { id: other } = await host.api('create', { name: 'Separate room' })
  const second = await invite('editor', other)
  await guests[0].s.api('join', { code: second })
  const otherPeer = await guests[0].s.observe(other)
  assert.equal(otherPeer.doc.getMap('meta').get('name'), 'Separate room')
  assert.equal(otherPeer.doc.getMap('test').size, 0)
  // A used invitation stays bound even after the original client exits.
  await guests[8].s.stop()
  await until(async () => !(await members())[8].online && (await members())[8].ready)
  await delay(1000)
  await assert.rejects(guestService.api('join', { code: guests[8].code }), /Cannot reach/)
  await delay(1100)
  guests[8].s = await launch(9)
  guests[8].peer = await guests[8].s.observe(id)
  await until(() => guests[8].peer.status.state === 'Connected')
  await host.api('revoke', { id, channel: (await members())[3].channel })
  await until(() => guests[3].peer.status.state === 'Reconnecting')
  owner.doc.getMap('test').set('after', 1)
  await until(() => guests[0].peer.doc.getMap('test').has('after'))
  assert(!guests[3].peer.doc.getMap('test').has('after'))
  assert.equal(otherPeer.doc.getMap('test').size, 0)
  await host.stop()
  await until(() => guests[0].peer.status.state === 'Reconnecting')
  guests[0].peer.doc.getMap('test').set('offline', 'saved')
  host = await launch(0)
  const restarted = await host.observe(id)
  await until(() => restarted.doc.getMap('test').get('offline') === 'saved')
  await until(() => guests.every((g, i) => i === 3 || g.peer.status.state === 'Connected'))
  await host.api('stop', { id })
  await until(() => guests.every((g) => g.peer.status.state === 'Reconnecting'))
  assert.equal(otherPeer.status.state, 'Connected')
})
