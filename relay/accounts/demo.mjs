import { lab } from './lab.mjs'
import { execFile } from 'node:child_process'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { pathToFileURL } from 'node:url'
export { lab }
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { urls, stop } = await lab()
  let closing = false
  async function shutdown() {
    if (closing) return
    closing = true
    await stop()
    process.exit()
  }
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(signal, shutdown)
  console.log('Two local test workspaces. Keep this window open. Press Ctrl+C to stop.')
  console.log(
    'Sign in from both windows. Choose Alex in one and Ben in the other.',
  )
  console.log('Identity providers are simulated. No passwords required. Git operations are real.')
  try {
    const windows = process.platform === 'win32'
    for (const url of urls)
      await promisify(execFile)(
        windows
          ? join(process.env.SystemRoot, 'System32', 'rundll32.exe')
          : process.platform === 'darwin'
            ? '/usr/bin/open'
            : 'xdg-open',
        windows ? ['url.dll,FileProtocolHandler', url] : [url],
      )
  } catch {
    console.error('Could not open the test workspaces in the default browser.')
    await shutdown()
  }
}
