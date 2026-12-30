import { mkdirSync, copyFileSync, cpSync, chmodSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { createHash } from 'node:crypto'

import pkg from './package.json' with { type: 'json' }
const version = process.env.CC_BUILD_VERSION || pkg.version
const windows = process.argv[2] === 'win32'
const target = process.argv[3]
mkdirSync(target, { recursive: true })
writeFileSync(
  join(target, 'installation.json'),
  JSON.stringify({ version, platform: windows ? 'Windows-x64' : 'mac' }),
)
copyFileSync('dist/update-helper.cjs', join(target, 'updater.cjs'))
// Stop Node's package lookup inside the app bundle. Reading package.json
// from parent folders can block startup in macOS-protected locations.
if (!windows) writeFileSync(join(target, 'package.json'), '{"private":true,"type":"commonjs"}\n')
for (const name of [
  'app.js',
  'index.html',
  'server.cjs',
  'style.css',
  'xterm.css',
  'geist-mono.woff2',
  'summit.svg',
  'collabcode.svg',
  'collabcode.png',
  'favicon.png',
  'NOTICES.txt',
])
  copyFileSync(join('dist', name), join(target, name))
copyFileSync('mac/NODE-LICENSE.txt', join(target, 'NODE-LICENSE.txt'))
const dest = join(target, 'node_modules/node-pty')
mkdirSync(dest, { recursive: true })
for (const name of ['package.json', 'LICENSE', 'lib'])
  cpSync('node_modules/node-pty/' + name, join(dest, name), {
    recursive: true,
    filter: (x) => !x.endsWith('.map') && !x.endsWith('.test.js'),
  })
for (const arch of windows ? ['win32-x64'] : ['darwin-arm64', 'darwin-x64']) {
  const base = 'prebuilds/' + arch
  cpSync('node_modules/node-pty/' + base, join(dest, base), {
    recursive: true,
    filter: (x) => !x.endsWith('.pdb'),
  })
  if (!windows) chmodSync(join(dest, base, 'spawn-helper'), 0o755)
}
if (windows) {
  copyFileSync('brand/CollabCode.ico', join(target, 'CollabCode.ico'))
  const node = readFileSync('dist/windows/node.exe')
  const checksum = createHash('sha256').update(node).digest('hex')
  if (checksum !== '9a4eb5f1c29c6a2e93852ead46b999e284a6a5ca8bab4d4e241d587d025a52de')
    throw Error('Unexpected Windows runtime checksum')
  writeFileSync(join(target, 'node.exe'), node)
  writeFileSync(
    join(target, 'Start CollabCode.cmd'),
    [
      '@echo off',
      'setlocal',
      'cd /d "%~dp0"',
      'title CollabCode - keep this window open',
      // Keep the shortcut alongside the portable launcher, never on the user's desktop.
      `if not exist "CollabCode.lnk" "%SystemRoot%\\System32\\WindowsPowerShell\\v1.0\\powershell.exe" -NoProfile -NonInteractive -Command "$dir=(Get-Location).Path; $shortcut=(New-Object -ComObject WScript.Shell).CreateShortcut((Join-Path $dir 'CollabCode.lnk')); $shortcut.TargetPath=Join-Path $dir 'Start CollabCode.cmd'; $shortcut.WorkingDirectory=$dir; $shortcut.IconLocation=(Join-Path $dir 'CollabCode.ico')+',0'; $shortcut.Save()"`,
      'cd /d "%LOCALAPPDATA%"',
      'echo Opening CollabCode in your default browser.',
      'echo Keep this window open. Never share the local launch link.',
      '"%~dp0node.exe" "%~dp0server.cjs" --open',
      'if errorlevel 1 pause',
      '',
    ].join('\r\n'),
  )
  copyFileSync('windows-links.cjs', join(target, 'windows-links.cjs'))
  writeFileSync(
    join(target, 'Enable invitation links.cmd'),
    [
      '@echo off',
      'echo Register CollabCode links for this Windows user?',
      'pause',
      '"%~dp0node.exe" "%~dp0windows-links.cjs" --install',
      'pause',
      '',
    ].join('\r\n'),
  )
  copyFileSync('README.md', join(target, 'README.txt'))
}
