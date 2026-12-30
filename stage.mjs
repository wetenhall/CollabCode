import { mkdirSync, copyFileSync, cpSync, chmodSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { createHash } from 'node:crypto'

import { windowsFiles } from './src/install-update.js'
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
  for (const file of windowsFiles) {
    const path = join(target, file)
    mkdirSync(join(path, '..'), { recursive: true })
    copyFileSync(join('windows/bin/Release/net48', file), path)
  }
  for (const file of ['LICENSE.txt', 'NOTICE.txt'])
    copyFileSync(
      join(process.env.NUGET_PACKAGES, 'microsoft.web.webview2', '1.0.4443.33', file),
      join(target, 'WebView2-' + file),
    )
  // The bootstrap script is required by the 0.7.0 updater and old shortcuts.
  writeFileSync(
    join(target, 'Start CollabCode.cmd'),
    '@echo off\r\nstart "" "%~dp0CollabCode.exe"\r\n',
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
