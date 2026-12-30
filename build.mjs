import { build } from 'esbuild'
import {
  chmodSync,
  mkdirSync,
  copyFileSync,
  existsSync,
  readFileSync,
  writeFileSync,
} from 'node:fs'
import pkg from './package.json' with { type: 'json' }
import { parts } from './src/update-feed.js'
import { dirname, join } from 'node:path'
// npm can unpack node-pty's macOS helper without its executable bit.
if (process.platform === 'darwin') {
  const helper = join('node_modules/node-pty/prebuilds', 'darwin-' + process.arch, 'spawn-helper')
  if (existsSync(helper)) chmodSync(helper, 0o755)
}
mkdirSync('dist', { recursive: true })
const version = process.env.CC_BUILD_VERSION || pkg.version
if (!parts(version)) throw Error('Invalid release version.')
const licenses = new Map([
  ['node_modules/node-pty', readFileSync('node_modules/node-pty/LICENSE', 'utf8')],
])
const agentFont = 'node_modules/@fontsource-variable/geist-mono'
licenses.set(agentFont, readFileSync(join(agentFont, 'LICENSE'), 'utf8'))
copyFileSync(join(agentFont, 'files/geist-mono-latin-wght-normal.woff2'), 'dist/geist-mono.woff2')
copyFileSync('node_modules/@xterm/xterm/css/xterm.css', 'dist/xterm.css')
for (const [name, platform] of [
  ['server', 'node'],
  ['update-helper', 'node'],
  ['app', 'browser'],
]) {
  const result = await build({
    entryPoints: ['src/' + name + '.js'],
    platform,
    bundle: true,
    define: { __CC_VERSION__: JSON.stringify(version) },
    external: ['node-pty'],
    metafile: true,
    outfile: 'dist/' + name + (platform === 'node' ? '.cjs' : '.js'),
    minify: platform === 'browser',
    target: platform === 'node' ? 'node22' : 'es2022',
  })
  for (const path in result.metafile.inputs) {
    if (!path.startsWith('node_modules/')) continue
    let d = dirname(path)
    while (d !== '.') {
      if (licenses.has(d)) break
      const file = [
        'LICENSE',
        'LICENSE.md',
        'LICENSE.txt',
        'LICENSE-MIT',
        'LICENCE',
        'LICENSE-MIT.txt',
        'LICENSE.rst',
        'LICENSE-MPL',
        'LICENSE.md',
      ]
        .map((f) => join(d, f))
        .find(existsSync)
      if (file) {
        licenses.set(d, readFileSync(file, 'utf8'))
        break
      }
      d = dirname(d)
    }
    if (d === '.') console.warn('Missing license:', path)
  }
}
writeFileSync(
  'dist/NOTICES.txt',
  [...licenses].map(([pkg, text]) => pkg + '\n' + text).join('\n\n'),
)
for (const file of [
  'index.html',
  'style.css',
  'summit.svg',
  'collabcode.svg',
  'collabcode.png',
  'favicon.png',
])
  copyFileSync('public/' + file, 'dist/' + file)
