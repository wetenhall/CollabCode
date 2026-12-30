import { testService } from './test-service.mjs'
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawn, execFileSync } from 'node:child_process'
import { once } from 'node:events'
import { createServer } from 'node:net'

async function freePort() {
  const socket = createServer()
  socket.listen(0, '127.0.0.1')
  await once(socket, 'listening')
  const port = socket.address().port
  socket.close()
  await once(socket, 'close')
  return port
}
export async function lab({ simulateGit = false } = {}) {
  const home = mkdtempSync(join(tmpdir(), 'collab-friends-'))
  const service = await testService()
  const children = []
  const running = new Map()
  let path = process.env.PATH
  if (simulateGit) {
    const bin = join(home, 'tools')
    mkdirSync(bin)
    const git = execFileSync('/usr/bin/which', ['git'], { encoding: 'utf8' }).trim()
    writeFileSync(
      join(bin, 'git'),
      `#!/bin/sh
if [ "$5" = clone ]; then
  [ "$6" = -- ] && [ "$7" = https://github.com/demo/routes ] || exit 1
  mkdir "$8" && printf 'test checkout' > "$8/README.md"
else
  exec "${git}" "$@"
fi
`,
      { mode: 0o700 },
    )
    path = bin + ':' + path
  }
  async function stop() {
    for (const child of children) if (child.exitCode == null && !child.signalCode) child.kill()
    await service.stop()
  }
  async function client(label) {
    const pkg = process.env.CC_TEST_PACKAGE
    const dir = join(home, label)
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    const child = spawn(
      pkg ? join(pkg, 'MacOS/node') : process.execPath,
      [pkg ? join(pkg, 'Resources/server.cjs') : process.env.CC_LAB_SERVER || 'dist/server.cjs'],
      {
        env: {
          ...process.env,
          PATH: path,
          CC_HOME: dir,
          CODEX_HOME: dir,
          CLAUDE_CONFIG_DIR: dir,
          CC_PORT: String(await freePort()),
          CC_PEER_PORT: String(await freePort()),
          CC_ACCOUNTS_URL: service.origin,
          CC_RELAY_URL: '',
        },
        stdio: ['ignore', 'pipe', 'inherit'],
      },
    )
    children.push(child)
    running.set(label, child)
    const [line] = await Promise.race([
      once(child.stdout, 'data'),
      once(child, 'exit').then(() => {
        throw Error('Test client failed to start.')
      }),
    ])
    const url = line.toString().trim().split(' ').pop()
    if (!/^http:\/\/127\.0\.0\.1:\d+\/#[-\w]+$/.test(url)) throw Error('Test client unavailable.')
    return url
  }
  try {
    const labels = ['First', 'Second']
    const urls = await Promise.all(labels.map(client))
    async function restart(i) {
      const child = running.get(labels[i])
      const closed = once(child, 'exit')
      child.kill()
      await closed
      urls[i] = await client(labels[i])
      return urls[i]
    }
    return { urls, stop, home, restart }
  } catch (e) {
    await stop()
    throw e
  }
}
