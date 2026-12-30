import { createHash, verify } from 'node:crypto'
import { createReadStream, createWriteStream } from 'node:fs'
import { unlink, rename } from 'node:fs/promises'
import { pipeline } from 'node:stream/promises'
import { Transform } from 'node:stream'
import key from './update-key.json' with { type: 'json' }

export const repository = 'wetenhall/CollabCode'
export const manifestName = 'collabcode-update.json'
export const platforms = ['mac', 'Windows-x64']
export const assetName = (version, platform) => 'CollabCode-' + version + '-' + platform + '.zip'
export function parts(version) {
  if (typeof version !== 'string') return null
  const m = /^(0|[1-9]\d{0,6})\.(0|[1-9]\d{0,6})\.(0|[1-9]\d{0,6})(?:-beta\.([1-9]\d{0,6}))?$/.exec(
    version,
  )
  return m && [Number(m[1]), Number(m[2]), Number(m[3]), m[4] ? Number(m[4]) : Infinity]
}
export function compare(a, b) {
  const x = parts(a),
    y = parts(b)
  if (!x || !y) throw Error('Invalid release version.')
  for (let i = 0; i < 4; i++) if (x[i] !== y[i]) return x[i] > y[i] ? 1 : -1
  return 0
}
export function eligible(version, current, channel) {
  return (
    !!parts(version) &&
    (channel === 'beta' || (channel === 'stable' && !version.includes('-'))) &&
    compare(version, current) > 0
  )
}
export function readManifest(envelope, version, publicKey = key.publicKey) {
  const { payload, signature } = envelope || {}
  if (
    !parts(version) ||
    typeof payload !== 'string' ||
    typeof signature !== 'string' ||
    payload.length > 16000 ||
    !verify(null, Buffer.from(payload), publicKey, Buffer.from(signature, 'base64'))
  )
    throw Error('Update signature is missing or invalid.')
  const data = JSON.parse(payload)
  if (
    data.product !== repository ||
    data.format !== 1 ||
    data.version !== version ||
    typeof data.notes !== 'string' ||
    data.notes.length > 5000
  )
    throw Error('Unexpected update manifest.')
  for (const platform of platforms) {
    const a = data.assets?.[platform]
    if (
      a?.name !== assetName(version, platform) ||
      !Number.isSafeInteger(a.size) ||
      a.size < 1 ||
      a.size > 600 * 1024 * 1024 ||
      !/^[a-f0-9]{64}$/.test(a.sha256)
    )
      throw Error('Invalid update package information.')
  }
  return data
}
export async function digest(file) {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(file)) hash.update(chunk)
  return hash.digest('hex')
}
// GitHub can redirect binary assets to its CDN. Never forward credentials or
// accept an arbitrary download URL supplied by the UI, manifest or API.
async function get(url, signal, request) {
  for (let n = 0; n < 4; n++) {
    const u = new URL(url)
    if (
      u.protocol !== 'https:' ||
      u.port ||
      u.username ||
      u.password ||
      ![
        'api.github.com',
        'github.com',
        'release-assets.githubusercontent.com',
        'objects.githubusercontent.com',
      ].includes(u.hostname)
    )
      throw Error('Unexpected update host.')
    const response = await request(u, {
      signal,
      redirect: 'manual',
      headers: { 'User-Agent': 'CollabCode-Updater' },
    })
    if (response.ok) return response
    await response.body?.cancel()
    if (![301, 302, 303, 307, 308].includes(response.status))
      throw Error('GitHub returned ' + response.status + '. Try again later.')
    url = new URL(response.headers.get('location'), u)
  }
  throw Error('Too many update redirects.')
}
async function json(url, limit, request) {
  const res = await get(url, AbortSignal.timeout(20000), request)
  const chunks = []
  let size = 0
  for await (const chunk of res.body) {
    size += chunk.length
    if (size > limit) throw Error('Update response too large.')
    chunks.push(chunk)
  }
  return JSON.parse(Buffer.concat(chunks))
}
const downloadURL = (version, file) =>
  'https://github.com/' + repository + '/releases/download/v' + version + '/' + file
export async function latest(current, channel, request = fetch) {
  const releases = await json(
    'https://api.github.com/repos/' + repository + '/releases?per_page=100',
    8000000,
    request,
  )
  if (!Array.isArray(releases)) throw Error('Invalid GitHub response.')
  const versions = releases
    .filter(
      (r) =>
        !r.draft &&
        r.tag_name?.startsWith('v') &&
        r.prerelease === r.tag_name.includes('-beta.') &&
        eligible(r.tag_name.slice(1), current, channel) &&
        r.assets?.some((a) => a.name === manifestName),
    )
    .map((r) => r.tag_name.slice(1))
    .sort((a, b) => compare(b, a))
  if (!versions.length) return null
  const version = versions[0]
  return { version, envelope: await json(downloadURL(version, manifestName), 32000, request) }
}
export async function download(version, asset, file, onProgress, localFile, request = fetch) {
  const hash = createHash('sha256')
  const part = file + '.part'
  let total = 0
  await unlink(part).catch((e) => {
    if (e.code !== 'ENOENT') throw e
  })
  try {
    const source = localFile
      ? createReadStream(localFile)
      : (await get(downloadURL(version, asset.name), AbortSignal.timeout(20 * 60 * 1000), request))
          .body
    await pipeline(
      source,
      new Transform({
        transform(chunk, _, cb) {
          total += chunk.length
          if (total > asset.size) return cb(Error('Download exceeded signed size.'))
          hash.update(chunk)
          onProgress(total)
          cb(null, chunk)
        },
      }),
      createWriteStream(part, { flags: 'wx', mode: 0o600 }),
    )
    if (total !== asset.size || hash.digest('hex') !== asset.sha256)
      throw Error('Update verification failed. The download was discarded.')
    await rename(part, file)
  } catch (e) {
    await unlink(part).catch(() => {})
    throw e
  }
}
