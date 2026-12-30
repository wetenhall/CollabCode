import { execFileSync } from 'node:child_process'
import pkg from '../package.json' with { type: 'json' }
import { parts } from '../src/update-feed.js'
const version = process.env.CC_BUILD_VERSION || pkg.version
if (!parts(version)) throw Error('Invalid version.')
const output = 'release/' + version
execFileSync(process.execPath, ['stage.mjs', 'win32', output + '/CollabCode-Windows'], {
  stdio: 'inherit',
})
execFileSync('zip', ['-qr', 'CollabCode-' + version + '-Windows-x64.zip', 'CollabCode-Windows'], {
  cwd: output,
  stdio: 'inherit',
})
