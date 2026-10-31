// Writes pinframe.ico for the desktop shortcut: PNG frames at the sizes Explorer asks for,
// from 16px in lists up to 256px on large icon view.
const fs = require('node:fs')
const path = require('node:path')
const zlib = require('node:zlib')
const { iconPixels } = require('../icon')

const SIZES = [16, 24, 32, 48, 256]

function png(size) {
  const bgra = iconPixels(size)
  const stride = size * 4 + 1 // each row starts with a filter byte, 0 = none
  const raw = Buffer.alloc(size * stride)
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const from = (y * size + x) * 4
      const to = y * stride + 1 + x * 4
      raw[to] = bgra[from + 2]
      raw[to + 1] = bgra[from + 1]
      raw[to + 2] = bgra[from]
      raw[to + 3] = bgra[from + 3]
    }
  }
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type, 'ascii'), data])
    const length = Buffer.alloc(4)
    length.writeUInt32BE(data.length)
    const crc = Buffer.alloc(4)
    crc.writeUInt32BE(zlib.crc32(body))
    return Buffer.concat([length, body, crc])
  }
  const header = Buffer.alloc(13)
  header.writeUInt32BE(size, 0)
  header.writeUInt32BE(size, 4)
  header.set([8, 6, 0, 0, 0], 8) // 8-bit RGBA, default compression, filter and interlace
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    chunk('IDAT', zlib.deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ])
}

const images = SIZES.map(png)
const dir = Buffer.alloc(6 + 16 * SIZES.length)
dir.writeUInt16LE(1, 2) // type 1 = icon
dir.writeUInt16LE(SIZES.length, 4)
let offset = dir.length
SIZES.forEach((size, i) => {
  const at = 6 + i * 16
  dir[at] = size % 256 // 0 means 256
  dir[at + 1] = size % 256
  dir.writeUInt16LE(1, at + 4) // colour planes
  dir.writeUInt16LE(32, at + 6) // bits per pixel
  dir.writeUInt32LE(images[i].length, at + 8)
  dir.writeUInt32LE(offset, at + 12)
  offset += images[i].length
})

const out = path.join(__dirname, '..', 'pinframe.ico')
fs.writeFileSync(out, Buffer.concat([dir, ...images]))
console.log(out)
