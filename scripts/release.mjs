import { execFileSync } from 'node:child_process'
import { readFileSync, existsSync, renameSync, globSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { chromium } from '@playwright/test'
import { createInterface } from 'node:readline/promises'
import pkg from '../package.json' with { type: 'json' }
import { parts, repository } from '../src/update-feed.js'
import { signRelease } from './sign-release.mjs'

const args = process.argv.slice(2)
const prepare = args.includes('--prepare')
const version = pkg.version
const tag = 'v' + version
const run = (cmd, options, env = {}) =>
  execFileSync(cmd, options, { stdio: 'inherit', env: { ...process.env, ...env } })
if (!parts(version) || args.some((a) => a !== '--prepare'))
  throw Error('Use npm run release [-- --prepare]. Set the release version in package.json.')
const notes = readFileSync('releases/' + version + '.md', 'utf8')
const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).trim()
function source() {
  if (git('status', '--porcelain'))
    throw Error('Review and commit the source before publishing. Use --prepare for local builds.')
  const commit = git('rev-parse', 'HEAD')
  const remote = git(
    'ls-remote',
    'https://github.com/' + repository + '.git',
    'refs/heads/main',
    'refs/tags/' + tag,
  )
  if (!remote.includes(commit + '\trefs/heads/main') || remote.includes('refs/tags/'))
    throw Error('Publish from the current GitHub main commit with a new version.')
  return commit
}
const commit = prepare ? null : source()
if (!prepare) run('gh', ['auth', 'status', '--hostname', 'github.com'])
// Always stage fresh directories so local files and removed resources cannot enter a release.
const path = 'release/' + version
if (existsSync(path)) renameSync(path, path + '-previous-' + Date.now())
const env = { CC_BUILD_VERSION: version }
if (!process.env.CC_CHROME && !existsSync(chromium.executablePath())) {
  const [headless] = globSync(
    'chromium_headless_shell-*/chrome-headless-shell-mac-*/chrome-headless-shell',
    { cwd: join(homedir(), 'Library/Caches/ms-playwright') },
  )
    .sort()
    .reverse()
  if (headless) env.CC_CHROME = join(homedir(), 'Library/Caches/ms-playwright', headless)
}
run('npm', ['run', 'package:mac'], env)
run('npm', ['run', 'package:windows'], env)
run(
  'node',
  [
    '--test',
    '--test-concurrency=1',
    ...globSync(['relay/accounts/*.test.mjs', 'relay/test.mjs', 'test/*.test.mjs']).sort(),
  ],
  { ...env, CC_LIVE: '0', CC_TEST_PACKAGE: path + '/CollabCode.app/Contents' },
)
const files = await signRelease(version, notes)
if (!prepare) {
  const prompt = createInterface({ input: process.stdin, output: process.stdout })
  console.log(notes)
  const reply = await prompt.question(
    'Publish ' +
      files.length +
      ' files publicly on ' +
      repository +
      '? Type ' +
      tag +
      ' to publish: ',
  )
  prompt.close()
  if (reply !== tag) console.log('Kept this release local.')
  else {
    if (source() !== commit) throw Error('Source changed during the build.')
    run('gh', [
      'release',
      'create',
      tag,
      ...files,
      '--repo',
      repository,
      '--target',
      commit,
      '--title',
      'CollabCode ' + version,
      '--notes-file',
      'releases/' + version + '.md',
      ...(version.includes('-beta.') ? ['--prerelease'] : []),
    ])
  }
}
