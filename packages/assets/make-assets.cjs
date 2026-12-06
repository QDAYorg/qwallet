// Prepares bundled brand assets for both apps: chain and token logos (from trustwallet/assets) resized
// to 128x128, and the Onest variable font.
// Usage: node packages/assets/make-assets.cjs <folder with downloaded logo PNGs>
// Needs sharp and the Onest font, which are not dependencies of this repo:
//   SHARP_PATH  the sharp package folder (else a plain require('sharp'))
//   FONT_PATH   the folder with onest-*-wght-normal.woff2, the files folder of @fontsource-variable/onest
//               (else that package, if it is installed)
const fs = require('fs')
const path = require('path')

const fail = (msg) => {
  console.error(msg)
  process.exit(1)
}
let sharp
try {
  sharp = require(process.env.SHARP_PATH || 'sharp')
} catch {
  fail('sharp not found: install it (npm install sharp) or set SHARP_PATH to its package folder')
}
let fontDir = process.env.FONT_PATH
if (!fontDir) {
  try {
    fontDir = path.join(path.dirname(require.resolve('@fontsource-variable/onest/package.json')), 'files')
  } catch {}
}
if (!fontDir || !fs.existsSync(fontDir)) fail('Onest font not found: set FONT_PATH to the folder with onest-*-wght-normal.woff2 (the files folder of @fontsource-variable/onest)')

const src = process.argv[2]
const out = path.join(__dirname, 'logos')
fs.mkdirSync(out, { recursive: true })
const names = ['solana', 'ethereum', 'arbitrum', 'base', 'usdc', 'usdt', 'weth']
Promise.all(names.map((n) => sharp(path.join(src, n + '.png')).resize(128, 128).png().toFile(path.join(out, n + '.png')))).then(() => {
  const fonts = path.join(__dirname, 'fonts')
  fs.mkdirSync(fonts, { recursive: true })
  for (const f of ['onest-cyrillic-wght-normal.woff2', 'onest-latin-wght-normal.woff2']) fs.copyFileSync(path.join(fontDir, f), path.join(fonts, f))
  console.log('assets ok')
})
