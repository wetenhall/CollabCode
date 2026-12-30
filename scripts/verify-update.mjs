import { chromium, expect } from '@playwright/test'
import assert from 'node:assert/strict'
import { spawn, execFileSync } from 'node:child_process'
import { once } from 'node:events'
import { mkdtempSync, rmSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { prepare, replace, validateInstall, folderName, resources } from '../src/install-update.js'
import { updateService, handoff } from '../src/update-service.js'
import { createReadStream } from 'node:fs'
import {
  platforms,
  parts,
  latest,
  download,
  manifestName,
  assetName,
  repository,
} from '../src/update-feed.js'
const [current, beta] = process.argv.slice(2)
assert(parts(current) && parts(beta))
const root = mkdtempSync(resolve('dist', 'verify-'))
const port = '49955'
let child, browser
async function stop() {
  if (child && child.exitCode === null) {
    child.stdin.end()
    await once(child, 'exit')
  }
}
try {
  for (const platform of platforms) {
    const dir = join(root, platform)
    mkdirSync(dir)
    const zip = resolve(
      'release',
      current,
      'CollabCode-' + current + '-' + platform + '-update-test.zip',
    )
    execFileSync('/usr/bin/ditto', ['-x', '-k', zip, dir])
    const target = join(dir, folderName(platform)),
      base = resources(target, platform),
      home = join(dir, 'test-home')
    const mac = platform === 'mac'
    await validateInstall(target, platform, current)
    const env = {
      ...process.env,
      CC_HOME: home,
      CC_PORT: port,
      CC_PEER_PORT: '49965',
      CODEX_HOME: home,
      CLAUDE_CONFIG_DIR: home,
      HOME: dir,
    }
    async function boot() {
      child = spawn(join(base, '../MacOS/node'), [join(base, 'server.cjs'), '--desktop'], {
        env,
        stdio: ['pipe', 'pipe', 'inherit'],
      })
      const [data] = await Promise.race([
        once(child.stdout, 'data'),
        once(child, 'exit').then(() => {
          throw Error('App did not launch')
        }),
      ])
      return data.toString().trim().split(' ').pop()
    }
    if (mac) {
      const url = await boot()
      browser = await chromium.launch({ executablePath: process.env.CC_CHROME })
      const p = await browser.newPage({ viewport: { width: 1340, height: 815 } })
      p.setDefaultTimeout(10000)
      await p.goto(url)
      await p.getByRole('button', { name: 'Use locally' }).click()
      await p.fill('#prompt', 'Pending draft')
      await p.click('#help')
      await p.click('#openUpdates')
      await expect(p.locator('#updateChannel')).toHaveValue('stable')
      await p.selectOption('#updateChannel', 'beta')
      await expect(p.locator('#updateMessage')).toContainText('ready', { timeout: 20000 })
      await expect(p.locator('#releaseText')).not.toBeEmpty()
      await p.screenshot({ path: 'dist/updates-ui/update.png' })
      await p.click('#applyUpdate')
      await expect(p.locator('#error')).toContainText('draft')
      await p.click('#laterUpdate')
      await expect(p.locator('#updateBanner')).toBeHidden()
      await expect(p.locator('#prompt')).toHaveValue('Pending draft')
      await p.fill('#prompt', '')
      await p.click('#terminal')
      await expect(p.locator('#endTerm')).toBeVisible()
      await p.click('#help')
      await p.click('#openUpdates')
      await p.click('#applyUpdate')
      await expect(p.locator('#error')).toContainText('terminal')
      await p.click('#laterUpdate')
      await p.click('#endTerm')
      await browser.close()
      await stop()
      console.log('Mac UI, download, draft and terminal protection and defer passed')
    }
    if (!mac) {
      // Exercise the production network path without publishing a release or
      // requiring an internet connection. Serve the real signed stable build
      // behind simulated GitHub release and asset redirects.
      const temp = join(dir, 'feed', folderName(platform))
      mkdirSync(temp, { recursive: true })
      const version = '0.6.99'
      writeFileSync(join(temp, 'installation.json'), JSON.stringify({ version, platform }))
      const root = 'https://github.com/' + repository + '/releases/download/v' + current + '/'
      const filename = assetName(current, platform)
      const request = async (url) => {
        if (url.hostname === 'api.github.com')
          return Response.json([
            {
              tag_name: 'v' + current,
              prerelease: false,
              draft: false,
              assets: [{ name: manifestName }, { name: filename }],
            },
          ])
        if (url.href === root + manifestName)
          return new Response(readFileSync(join('release', current, manifestName)))
        if (url.href === root + filename)
          return Response.redirect('https://release-assets.githubusercontent.com/asset')
        assert.equal(url.href, 'https://release-assets.githubusercontent.com/asset')
        return new Response(createReadStream(join('release', current, filename)))
      }
      const check = updateService({
        home: join(dir, 'feed-home'),
        base: temp,
        version,
        platform,
        lookup: (v, c) => latest(v, c, request),
        transfer: (v, a, d, progress, local) => download(v, a, d, progress, local, request),
      })
      await expect
        .poll(async () => (await check({ command: 'status' })).phase, { timeout: 18000 })
        .toBe('ready')
      assert.equal((await check({ command: 'status' })).latest, current)
      await assert.rejects(check({ command: 'install', version: beta }), /verified update/)
      console.log(
        'Automatic startup check and download passed using simulated GitHub redirects with real signed package',
      )
    }
    let job,
      restarted = false
    const options = {
      home,
      base,
      version: current,
      platform,
      automatic: false,
      apply: async (j) => {
        job = j
      },
      canRestart() {},
      restart() {
        restarted = true
      },
    }
    const api = updateService(options)
    if (!mac) await api({ command: 'preferences', channel: 'beta', auto: true })
    for (let i = 0; i < 150; i++) {
      if ((await api({ command: 'status' })).phase === 'ready') break
      await wait(100)
    }
    const status = await api({ command: 'status' })
    assert.equal(status.phase, 'ready', status.error)
    assert.equal(status.latest, beta)
    await api({ command: 'install', version: beta })
    assert(restarted)
    writeFileSync(join(home, 'keep.txt'), 'project data')
    let stage
    if (mac) {
      await assert.rejects(
        handoff(job, base, () => {
          throw Error('busy')
        }),
        /busy/,
      )
      console.log('Detached helper staged signed archive and cancelled on last-second blocker')
      stage = await prepare(job)
    } else {
      stage = mkdtempSync(join(dir, 'stage-'))
      execFileSync('/usr/bin/tar', ['-xf', job.archive, '-C', stage])
      await validateInstall(join(stage, folderName(platform)), platform, beta)
    }
    if (mac) {
      const fake = join(home, 'broken.zip')
      writeFileSync(fake, 'damaged')
      await assert.rejects(prepare({ ...job, archive: fake }), /verification failed/)
      await validateInstall(target, platform, current)
    }
    const backup = await replace(
      job,
      stage,
      async () => {
        if (mac) await boot()
      },
      async (v) => {
        if (!mac) return true
        const r = await fetch('http://127.0.0.1:' + port + '/version.json')
        return (await r.json()).version === v
      },
    )
    await validateInstall(backup, platform, current)
    await validateInstall(target, platform, beta)
    assert.equal(readFileSync(join(home, 'keep.txt'), 'utf8'), 'project data')
    await stop()
    console.log(
      platform,
      'signed kit, install and backup verified',
      mac ? 'with packaged local service' : 'using macOS tar and simulated restart',
    )
  }
} finally {
  await browser?.close()
  await stop()
  rmSync(root, { recursive: true, force: true })
}
