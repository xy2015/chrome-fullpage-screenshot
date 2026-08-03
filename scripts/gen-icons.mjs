// 生成 Chrome 扩展图标（PNG），无需任何第三方依赖。
// 设计：圆角渐变方形（靛蓝） + 四角白色裁剪标记，象征"截图/选区"。
import { deflateSync } from 'node:zlib'
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = dirname(fileURLToPath(import.meta.url))
const outDir = join(__dirname, '..', 'src', 'assets', 'icons')
mkdirSync(outDir, { recursive: true })

// ---- CRC32 ----
const crcTable = (() => {
  const t = new Uint32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    t[n] = c >>> 0
  }
  return t
})()

function crc32(buf) {
  let c = 0xffffffff
  for (let i = 0; i < buf.length; i++) c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}

function pngChunk(type, data) {
  const len = Buffer.alloc(4)
  len.writeUInt32BE(data.length, 0)
  const typeBuf = Buffer.from(type, 'ascii')
  const crc = Buffer.alloc(4)
  crc.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0)
  return Buffer.concat([len, typeBuf, data, crc])
}

function encodePng(width, height, rgba) {
  const rowLen = width * 4
  const raw = Buffer.alloc((rowLen + 1) * height)
  for (let y = 0; y < height; y++) {
    raw[y * (rowLen + 1)] = 0 // 过滤字节：None
    for (let x = 0; x < rowLen; x++) raw[y * (rowLen + 1) + 1 + x] = rgba[y * rowLen + x]
  }
  const compressed = deflateSync(raw, { level: 9 })
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(width, 0)
  ihdr.writeUInt32BE(height, 4)
  ihdr[8] = 8 // 位深
  ihdr[9] = 6 // 颜色类型 RGBA
  ihdr[10] = 0
  ihdr[11] = 0
  ihdr[12] = 0
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', compressed),
    pngChunk('IEND', Buffer.alloc(0)),
  ])
}

function draw(size) {
  const N = size
  const buf = new Uint8Array(N * N * 4)

  const set = (x, y, r, g, b, a = 255) => {
    x = Math.round(x)
    y = Math.round(y)
    if (x < 0 || y < 0 || x >= N || y >= N) return
    const i = (y * N + x) * 4
    const sa = a / 255
    buf[i] = Math.round(buf[i] * (1 - sa) + r * sa)
    buf[i + 1] = Math.round(buf[i + 1] * (1 - sa) + g * sa)
    buf[i + 2] = Math.round(buf[i + 2] * (1 - sa) + b * sa)
    buf[i + 3] = Math.max(buf[i + 3], a)
  }

  const fillRect = (x0, y0, x1, y1, r, g, b, a = 255) => {
    const xa = Math.min(x0, x1)
    const xb = Math.max(x0, x1)
    const ya = Math.min(y0, y1)
    const yb = Math.max(y0, y1)
    for (let y = Math.floor(ya); y < Math.ceil(yb); y++)
      for (let x = Math.floor(xa); x < Math.ceil(xb); x++) set(x, y, r, g, b, a)
  }

  const inRound = (x, y, x0, y0, x1, y1, rad) => {
    const cx = Math.min(Math.max(x, x0 + rad), x1 - rad)
    const cy = Math.min(Math.max(y, y0 + rad), y1 - rad)
    const dx = x - cx
    const dy = y - cy
    return dx * dx + dy * dy <= rad * rad
  }

  // 背景圆角渐变方形
  const bx0 = 0.07 * N
  const by0 = 0.07 * N
  const bx1 = 0.93 * N
  const by1 = 0.93 * N
  const br = 0.22 * N
  const top = [129, 140, 248]
  const bot = [67, 56, 202]
  for (let y = 0; y < N; y++)
    for (let x = 0; x < N; x++)
      if (inRound(x, y, bx0, by0, bx1, by1, br)) {
        const t = (y - by0) / (by1 - by0)
        set(x, y,
          Math.round(top[0] + (bot[0] - top[0]) * t),
          Math.round(top[1] + (bot[1] - top[1]) * t),
          Math.round(top[2] + (bot[2] - top[2]) * t), 255)
      }

  // 四角白色裁剪标记（选区样式）
  const s0 = 0.3 * N
  const s1 = 0.7 * N
  const arm = 0.17 * N
  const th = 0.08 * N
  const bracket = (cx, cy, dx, dy) => {
    fillRect(cx, cy, cx + dx * arm, cy + dy * th, 255, 255, 255)
    fillRect(cx, cy, cx + dx * th, cy + dy * arm, 255, 255, 255)
  }
  bracket(s0, s0, 1, 1)
  bracket(s1, s0, -1, 1)
  bracket(s0, s1, 1, -1)
  bracket(s1, s1, -1, -1)

  return buf
}

for (const s of [16, 32, 48, 128]) {
  const png = encodePng(s, s, draw(s))
  writeFileSync(join(outDir, `icon-${s}.png`), png)
  console.log(`generated icon-${s}.png (${png.length} bytes)`)
}
console.log('icons written to', outDir)
