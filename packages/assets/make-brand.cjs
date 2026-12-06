// QWallet brand mark: the QDAY plus (five squares, the dot-matrix period of the QDAY site, same geometry as
// PlusMark in the QDAY site, src/app/render/brand/sheet.tsx) in ink on white. Writes every icon both apps need.
// Usage: node packages/assets/make-brand.cjs   (sharp comes from the QDAY site's node_modules)
const fs = require('fs')
const path = require('path')
const sharp = require(process.env.SHARP_PATH || 'sharp') // npm i -D sharp, or point SHARP_PATH at an installed copy

const W = path.resolve(__dirname, '../..')
const INK = '#0c0c0c'
// the plus, `box` px wide, centred in the 1024 canvas
const glyph = (box, color = INK) => {
  const c = box / 3
  const s = c * 0.76
  const o = (c - s) / 2
  const x0 = 512 - box / 2
  return [[1, 0], [0, 1], [1, 1], [2, 1], [1, 2]].map(([x, y]) => `<rect x="${x0 + x * c + o}" y="${x0 + y * c + o}" width="${s}" height="${s}" fill="${color}"/>`).join('')
}
const svg = (body) => `<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024" viewBox="0 0 1024 1024">${body}</svg>`
// white rounded tile with a hairline, so the icon reads on dark toolbars and launchers too
const tile = (r = 220, inset = 40) => {
  const s = 1024 - 2 * inset
  return `<rect x="${inset}" y="${inset}" width="${s}" height="${s}" rx="${r}" fill="#ffffff"/>
<rect x="${inset + 4}" y="${inset + 4}" width="${s - 8}" height="${s - 8}" rx="${r - 4}" fill="none" stroke="${INK}" stroke-opacity="0.1" stroke-width="8"/>`
}
const logo = svg(tile() + glyph(520))
const round = svg(tile(472, 40) + glyph(470))
// adaptive icon layers: full-bleed white background, the plus inside the 66dp safe zone of the 108dp canvas
const background = svg(`<rect width="1024" height="1024" fill="#ffffff"/>`)
const foreground = svg(glyph(380))
const monochrome = svg(glyph(380, '#ffffff'))

const out = (...p) => {
  const f = path.join(W, ...p)
  fs.mkdirSync(path.dirname(f), { recursive: true })
  return f
}
const png = (s, size, ...p) => sharp(Buffer.from(s)).resize(size, size).png().toFile(out(...p))
const webp = (s, size, ...p) => sharp(Buffer.from(s)).resize(size, size).webp({ quality: 95 }).toFile(out(...p))

const jobs = [
  fs.promises.writeFile(out('packages/assets/brand/logo.svg'), logo),
  png(logo, 512, 'packages/assets/brand/logo-512.png'),
  // extension
  ...[16, 32, 48, 128].map((s) => png(logo, s, `apps/extension/public/icons/${s}.png`)),
  png(logo, 64, 'apps/extension/public/brand/logo-64.png'),
  png(logo, 256, 'apps/extension/public/brand/logo-256.png'),
  // android sources (app.json) and in-app logo
  png(logo, 1024, 'apps/android/assets/icon.png'),
  png(svg(glyph(620)), 512, 'apps/android/assets/splash-icon.png'),
  png(logo, 256, 'apps/android/assets/brand/logo-256.png'),
  png(background, 1024, 'apps/android/assets/android-icon-background.png'),
  png(foreground, 1024, 'apps/android/assets/android-icon-foreground.png'),
  png(monochrome, 1024, 'apps/android/assets/android-icon-monochrome.png')
]
// the prebuilt native project, so the APK gets the new icon without another prebuild
const res = 'apps/android/android/app/src/main/res'
if (fs.existsSync(path.join(W, res))) {
  const dens = { mdpi: 1, hdpi: 1.5, xhdpi: 2, xxhdpi: 3, xxxhdpi: 4 }
  for (const [d, k] of Object.entries(dens)) {
    jobs.push(webp(logo, 48 * k, res, `mipmap-${d}`, 'ic_launcher.webp'))
    jobs.push(webp(round, 48 * k, res, `mipmap-${d}`, 'ic_launcher_round.webp'))
    jobs.push(webp(foreground, 108 * k, res, `mipmap-${d}`, 'ic_launcher_foreground.webp'))
    jobs.push(webp(monochrome, 108 * k, res, `mipmap-${d}`, 'ic_launcher_monochrome.webp'))
    jobs.push(png(svg(glyph(620)), 100 * k, res, `drawable-${d}`, 'splashscreen_logo.png'))
  }
}
Promise.all(jobs).then(() => console.log('brand ok'))
