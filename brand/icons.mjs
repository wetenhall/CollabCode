// Optional maintainer script. The generated files are checked in, so ordinary
// app builds don't require the image tools or regenerate desktop artwork.
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'

const sharp = createRequire(new URL('../relay/package.json', import.meta.url))('sharp')
process.chdir(fileURLToPath(new URL('..', import.meta.url)))
const mark = readFileSync('public/collabcode.svg', 'utf8')
const paths = mark.slice(mark.indexOf('<defs>'), mark.indexOf('</svg>'))
const tile =
  'M292 0H532C633 0 684 0 738 35C761 50 774 63 789 86C824 140 824 191 824 292V532C824 633 824 684 789 738C774 761 761 774 738 789C684 824 633 824 532 824H292C191 824 140 824 86 789C63 774 50 761 35 738C0 684 0 633 0 532V292C0 191 0 140 35 86C50 63 63 50 86 35C140 0 191 0 292 0Z'
function artwork(padding, compact = false) {
  const size = 824 + padding * 2
  const scale = compact ? 0.577 : 0.534
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}">
  <defs>
    <linearGradient id="base" x1="0" y1="0" x2=".3" y2="1">
      <stop stop-color="#3d3961"/><stop offset=".48" stop-color="#23233e"/><stop offset="1" stop-color="#111124"/>
    </linearGradient>
    <linearGradient id="rim" x1="0" y1="0" x2="0" y2="1">
      <stop stop-color="#ffffff" stop-opacity=".38"/><stop offset=".34" stop-color="#c0caff" stop-opacity=".11"/>
      <stop offset="1" stop-color="#696899" stop-opacity=".2"/>
    </linearGradient>
    <radialGradient id="pool"><stop stop-color="#513bb3" stop-opacity=".33"/><stop offset="1" stop-color="#282345" stop-opacity="0"/></radialGradient>
    <filter id="shadow" x="-.2" y="-.2" width="1.4" height="1.4"><feGaussianBlur stdDeviation="15"/></filter>
    <path id="tile" d="${tile}"/>
  </defs>
  <g transform="translate(${padding},${padding})">
    ${padding > 48 ? '<use href="#tile" transform="translate(0 15)" opacity=".34" filter="url(#shadow)"/>' : ''}
    <use href="#tile" fill="url(#base)"/>
    <use href="#tile" fill="url(#pool)"/>
    <use href="#tile" transform="translate(3 3) scale(.99272)" fill="none" stroke="url(#rim)" stroke-width="6"/>
    <g transform="translate(412 412) scale(${scale}) translate(-640 -384)">
      ${paths}
    </g>
  </g>
</svg>`
}
const render = async (svg) => sharp(Buffer.from(svg), { density: 144 }).png().toBuffer()
const resize = async (buffer, size) => sharp(buffer).resize(size).png().toBuffer()
const mac = await render(artwork(100))
const full = await render(artwork(16))
const small = await render(artwork(10, true))
const macSmall = await render(artwork(80, true))
writeFileSync('brand/CollabCode.png', await resize(mac, 1024))
writeFileSync('brand/CollabCode-logo.png', await render(mark))
writeFileSync('public/collabcode.png', await resize(full, 192))
writeFileSync('public/favicon.png', await resize(small, 64))
const dir = 'dist/CollabCode.iconset'
mkdirSync(dir, { recursive: true })
for (const base of [16, 32, 128, 256, 512]) {
  for (const ratio of [1, 2]) {
    const name = 'icon_' + base + 'x' + base + (ratio === 2 ? '@2x' : '') + '.png'
    writeFileSync(dir + '/' + name, await resize(base <= 32 ? macSmall : mac, base * ratio))
  }
}
execFileSync('iconutil', ['-c', 'icns', dir, '-o', 'brand/CollabCode.icns'])
// An ICO has a six-byte header, a 16-byte directory entry per representation,
// then the PNG-compressed image bytes. The byte value 0 encodes 256 pixels.
const sizes = [16, 20, 24, 32, 40, 48, 64, 96, 128, 256]
const directory = Buffer.alloc(6 + 16 * sizes.length)
directory.writeUInt16LE(1, 2)
directory.writeUInt16LE(sizes.length, 4)
const chunks = [directory]
let position = directory.length
for (const [i, size] of sizes.entries()) {
  const data = await resize(size <= 48 ? small : full, size)
  const offset = 6 + 16 * i
  directory[offset] = directory[offset + 1] = size % 256
  directory.writeUInt16LE(1, offset + 4)
  directory.writeUInt16LE(32, offset + 6)
  directory.writeUInt32LE(data.length, offset + 8)
  directory.writeUInt32LE(position, offset + 12)
  position += data.length
  chunks.push(data)
}
writeFileSync('brand/CollabCode.ico', Buffer.concat(chunks))
