import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { resolve } from 'node:path'
import pkg from '../package.json' with { type: 'json' }
import { parts } from '../src/update-feed.js'
const version = process.env.CC_BUILD_VERSION || pkg.version
if (!parts(version)) throw Error('Invalid version.')
const output = 'release/' + version
const local = resolve('dist/windows/dotnet/dotnet' + (process.platform === 'win32' ? '.exe' : ''))
const sdk = existsSync(local) ? local : 'dotnet'
process.env.DOTNET_CLI_HOME = resolve('dist/windows/cli')
process.env.NUGET_PACKAGES = resolve('dist/windows/packages')
process.env.DOTNET_CLI_TELEMETRY_OPTOUT = '1'
process.env.DOTNET_NOLOGO = '1'
execFileSync(
  sdk,
  [
    'restore',
    'windows/CollabCode.csproj',
    '--locked-mode',
    '--source',
    'https://api.nuget.org/v3/index.json',
  ],
  { stdio: 'inherit' },
)
execFileSync(
  sdk,
  ['build', 'windows/CollabCode.csproj', '-c', 'Release', '--no-restore', '-p:Version=' + version],
  { stdio: 'inherit' },
)
execFileSync(process.execPath, ['stage.mjs', 'win32', output + '/CollabCode-Windows'], {
  stdio: 'inherit',
})
if (process.platform === 'win32')
  execFileSync(
    'tar.exe',
    ['-a', '-cf', 'CollabCode-' + version + '-Windows-x64.zip', 'CollabCode-Windows'],
    { cwd: output, stdio: 'inherit' },
  )
else
  execFileSync('zip', ['-qr', 'CollabCode-' + version + '-Windows-x64.zip', 'CollabCode-Windows'], {
    cwd: output,
    stdio: 'inherit',
  })
