import { build } from 'esbuild'
import { copyFileSync, writeFileSync, mkdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import pkg from '../../package.json' with { type: 'json' }
const output = 'release/' + pkg.version
const dir = join(output, 'Friends Test')
mkdirSync(dir, { recursive: true })
await build({
  entryPoints: ['relay/accounts/demo.mjs'],
  bundle: true,
  platform: 'node',
  target: 'node24',
  format: 'esm',
  outfile: join(dir, 'demo.mjs'),
  loader: { '.sql': 'text' },
  plugins: [
    {
      name: 'local-test-only',
      setup(build) {
        build.onResolve({ filter: /^\.\/runtime\.mjs$/ }, () => ({
          path: fileURLToPath(new URL('./portable.mjs', import.meta.url)),
        }))
        build.onLoad({ filter: /accounts\/worker\.js$/ }, ({ path }) => ({
          contents:
            'const fetch = (...args)=>globalThis.collabDemoOutbound(...args)\n' +
            readFileSync(path, 'utf8'),
        }))
      },
    },
  ],
})
writeFileSync(
  join(dir, 'Test Friends.command'),
  `#!/bin/bash
set -eu
cd "$(dirname "$0")"
export CC_TEST_PACKAGE="../CollabCode.app/Contents"
exec "$CC_TEST_PACKAGE/MacOS/node" demo.mjs
`,
  { mode: 0o755 },
)
writeFileSync(
  join(dir, 'Test Friends.cmd'),
  [
    '@echo off',
    'setlocal',
    'cd /d "%~dp0"',
    'set "CC_LAB_SERVER=..\\CollabCode-Windows\\server.cjs"',
    '"..\\CollabCode-Windows\\node.exe" demo.mjs',
    'pause',
    '',
  ].join('\r\n'),
)
copyFileSync('relay/accounts/TESTING.md', join(dir, 'START.txt'))
for (const [os, app] of [
  ['mac', 'CollabCode.app'],
  ['Windows-x64', 'CollabCode-Windows'],
]) {
  const archive = 'CollabCode-' + pkg.version + '-' + os
  copyFileSync(join(output, archive + '.zip'), join(output, archive + '-test.zip'))
  execFileSync('zip', ['-qr', archive + '-test.zip', 'Friends Test'], { cwd: output })
}
