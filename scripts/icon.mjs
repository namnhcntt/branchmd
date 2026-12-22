// Draws images/icon.png: a root with two mirrored pairs of branches.
import { writeFile } from 'node:fs/promises'
import { crc32, deflateSync } from 'node:zlib'

const size = 256
const pixels = Buffer.alloc(size * size * 4)
const dot = (x, y, r, [red, green, blue]) => {
  for (let py = Math.floor(y - r - 1); py <= y + r + 1; py++) {
    for (let px = Math.floor(x - r - 1); px <= x + r + 1; px++) {
      const alpha = Math.min(1, Math.max(0, r + 0.5 - Math.hypot(px - x, py - y)))
      if (!alpha || px < 0 || py < 0 || px >= size || py >= size) continue
      const i = (py * size + px) * 4
      const a = Math.max(alpha * 255, pixels[i + 3])
      pixels.set([red, green, blue, a], i)
    }
  }
}
const curve = (to, color) => {
  const from = [128, 128]
  for (let t = 0; t <= 1; t += 0.002) {
    const u = 1 - t
    const mid = (from[0] + to[0]) / 2
    const x = u ** 3 * from[0] + 3 * u * u * t * mid + 3 * u * t * t * mid + t ** 3 * to[0]
    const y = u ** 3 * from[1] + 3 * u * u * t * from[1] + 3 * u * t * t * to[1] + t ** 3 * to[1]
    dot(x, y, 7, color)
  }
  dot(to[0], to[1], 20, color)
}
curve([214, 58], [31, 119, 180])
curve([214, 198], [255, 127, 14])
curve([42, 58], [44, 160, 44])
curve([42, 198], [214, 39, 40])
dot(128, 128, 30, [110, 110, 125])

const chunk = (type, data) => {
  const body = Buffer.concat([Buffer.from(type), data])
  const out = Buffer.alloc(body.length + 8)
  out.writeUInt32BE(data.length, 0)
  body.copy(out, 4)
  out.writeUInt32BE(crc32(body), body.length + 4)
  return out
}
const header = Buffer.alloc(13)
header.writeUInt32BE(size, 0)
header.writeUInt32BE(size, 4)
header.set([8, 6, 0, 0, 0], 8)
const rows = Buffer.concat(Array.from({ length: size }, (_, y) =>
  Buffer.concat([Buffer.from([0]), pixels.subarray(y * size * 4, (y + 1) * size * 4)])))
await writeFile('images/icon.png', Buffer.concat([
  Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', header), chunk('IDAT', deflateSync(rows)), chunk('IEND', Buffer.alloc(0))
]))
