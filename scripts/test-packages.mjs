import { execFileSync } from 'node:child_process'
import { copyFileSync, mkdirSync, readFileSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { platforms, manifestName, readManifest, digest } from '../src/update-feed.js'
const [current, beta] = process.argv.slice(2)
for (const platform of platforms) {
  const temp = mkdtempSync('dist/kit-')
  const side = join(temp, 'CollabCode-Beta')
  mkdirSync(side)
  for (const version of [current, beta]) {
    const folder = join('release', version)
    const envelope = JSON.parse(readFileSync(join(folder, manifestName)))
    const asset = readManifest(envelope, version).assets[platform]
    const file = join(folder, asset.name)
    if ((await digest(file)) !== asset.sha256) throw Error('Release checksum mismatch')
    if (version === current) execFileSync('ditto', ['-x', '-k', file, temp])
    else {
      copyFileSync(file, join(side, asset.name))
      copyFileSync(join(folder, manifestName), join(side, manifestName))
    }
  }
  writeFileSync(
    join(temp, 'START.txt'),
    'Extract everything to a writable folder. Keep CollabCode-Beta beside the app. Start CollabCode ' +
      current +
      '. On Windows, open CollabCode-Windows and run Start CollabCode.cmd. Choose Help (question mark) > Updates > Beta. Wait for the download to finish. Save work, then choose Restart to update. Confirm version ' +
      beta +
      ' in Help. This signed test runs locally without a GitHub publication. Afterward, switching to Stable waits for a newer stable version.\r\n',
  )
  const kit = resolve(
    'release',
    current,
    'CollabCode-' + current + '-' + platform + '-update-test.zip',
  )
  execFileSync('ditto', ['-c', '-k', temp, kit])
  execFileSync('unzip', ['-tq', kit])
  rmSync(temp, { recursive: true, force: true })
  console.log(kit)
}
