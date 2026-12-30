import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import pkg from '../package.json' with { type: 'json' }
import { repository, manifestName, readManifest, download } from '../src/update-feed.js'

const version = pkg.version
const response = await fetch(
  'https://github.com/' + repository + '/releases/download/v' + version + '/' + manifestName,
)
if (!response.ok) throw Error('Missing release manifest')
const asset = readManifest(await response.json(), version).assets['Windows-x64']
const dest = join('release', version)
await mkdir(dest, { recursive: true })
await download(version, asset, join(dest, asset.name), () => {})
console.log('Verified signed ZIP', asset.name)
