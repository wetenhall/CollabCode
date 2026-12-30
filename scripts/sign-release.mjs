import { readFileSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { homedir } from 'node:os'
import { execFileSync } from 'node:child_process'
import { createPrivateKey, sign } from 'node:crypto'
import {
  repository,
  platforms,
  manifestName,
  assetName,
  digest,
  readManifest,
  parts,
} from '../src/update-feed.js'
import { folderName } from '../src/install-update.js'

export async function signRelease(version, notes) {
  if (!parts(version) || !notes?.trim() || notes.length > 5000)
    throw Error('Check release version and notes.')
  const output = join('release', version)
  const data = { product: repository, format: 1, version, notes: notes.trim(), assets: {} }
  const sums = []
  const files = []
  for (const platform of platforms) {
    const name = assetName(version, platform)
    const file = join(output, name)
    execFileSync('/usr/bin/unzip', ['-tq', file])
    const root = folderName(platform) + (platform === 'mac' ? '/Contents/Resources/' : '/')
    const metadata = JSON.parse(
      execFileSync('/usr/bin/unzip', ['-p', file, root + 'installation.json']),
    )
    if (metadata.platform !== platform || metadata.version !== version)
      throw Error('Build metadata mismatch.')
    const sha256 = await digest(file)
    data.assets[platform] = { name, sha256, size: statSync(file).size }
    sums.push(sha256 + '  ' + name)
    files.push(file)
  }
  const keyFile = join(homedir(), '.collabcode-signing', 'release.pem')
  if (statSync(keyFile).mode & 0o077) throw Error('Fix release key permissions (owner only).')
  const privateKey = createPrivateKey(readFileSync(keyFile))
  const payload = JSON.stringify(data)
  const envelope = {
    payload,
    signature: sign(null, Buffer.from(payload), privateKey).toString('base64'),
  }
  readManifest(envelope, version)
  const manifest = join(output, manifestName)
  const checksums = join(output, 'SHA256SUMS.txt')
  writeFileSync(manifest, JSON.stringify(envelope) + '\n')
  writeFileSync(checksums, sums.join('\n') + '\n')
  console.log('Signed and verified both packages for ' + version)
  return [...files, manifest, checksums]
}
