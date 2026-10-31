// The Pinframe mark, drawn in code: a portrait frame with a hill in it. Light fill and a dark rim so it
// reads on light and dark taskbars alike. Geometry is in 32nds of the icon, so it stays sharp at any size.
const RIM = [0x2a, 0x2b, 0x2f]
const HILL = [0x8a, 0x8c, 0x93]
const FILL = [0xf7, 0xf6, 0xf2]

// BGRA rows, the layout nativeImage.createFromBuffer takes for raw bitmaps.
function iconPixels(size) {
  const px = Buffer.alloc(size * size * 4)
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const gx = ((x + 0.5) * 32) / size
      const gy = ((y + 0.5) * 32) / size
      if (gx < 6 || gx >= 26 || gy < 2 || gy >= 30) continue
      const rim = gx < 8 || gx >= 24 || gy < 4 || gy >= 28
      const hill = gy >= 15 && Math.abs(gx - 14) <= (gy - 15) * 0.9
      const [r, g, b] = rim ? RIM : hill ? HILL : FILL
      const i = (y * size + x) * 4
      px[i] = b
      px[i + 1] = g
      px[i + 2] = r
      px[i + 3] = 255
    }
  }
  return px
}

module.exports = { iconPixels }
