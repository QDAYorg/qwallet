// Dev helper: puts screenshots into one image, in rows. sharp is not a dependency of this repo: it comes from
// SHARP_PATH (the sharp package folder), else a plain require('sharp').
// Usage: node contact-sheet.cjs <out.png> <width> <columns> <img1> <img2> ...
const path = require('path')
let sharp
try {
  sharp = require(process.env.SHARP_PATH || 'sharp')
} catch {
  console.error('sharp not found: install it (npm install sharp) or set SHARP_PATH to its package folder')
  process.exit(1)
}

const [out, w, c, ...files] = process.argv.slice(2)
const W = Number(w)
const cols = Math.min(Number(c), files.length)
const gap = 28
;(async () => {
  const imgs = await Promise.all(files.map((f) => sharp(f).resize({ width: W }).png().toBuffer({ resolveWithObject: true })))
  const H = Math.max(...imgs.map((i) => i.info.height))
  const rows = Math.ceil(imgs.length / cols)
  const sheet = sharp({ create: { width: cols * W + (cols + 1) * gap, height: rows * H + (rows + 1) * gap, channels: 4, background: '#ebebe8' } })
  await sheet
    .composite(imgs.map((i, k) => ({ input: i.data, left: gap + (k % cols) * (W + gap), top: gap + Math.floor(k / cols) * (H + gap) })))
    .png()
    .toFile(out)
  console.log('sheet', out)
})()
