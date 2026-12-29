import { mkdirSync, copyFileSync, cpSync, chmodSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { createHash } from 'node:crypto'

const windows = process.argv[2] === 'win32'
const target = process.argv[3]
mkdirSync(target, { recursive: true })
for (const name of [
  'app.js',
  'index.html',
  'server.cjs',
  'style.css',
  'xterm.css',
  'summit.svg',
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
      'echo Opening CollabCode in your default browser.',
      'echo Keep this window open. Never share the local launch link.',
      '"%~dp0node.exe" "%~dp0server.cjs" --open',
      'if errorlevel 1 pause',
      '',
    ].join('\r\n'),
  )
  copyFileSync('README.md', join(target, 'README.txt'))
}
