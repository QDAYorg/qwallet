// Dev helper: how fast the popup shows the wallet. Opens it in headless Chrome after a first balance load,
// then measures popup open -> balance list on screen (from the cache) and -> fresh balances from the networks.
// Usage: node apps/extension/tests/perf.mjs
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import puppeteer from 'puppeteer-core'

const dist = resolve(dirname(fileURLToPath(import.meta.url)), '../dist')
const browser = await puppeteer.launch({ executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true, pipe: true, enableExtensions: true })
const id = await browser.installExtension(dist)
const p = await browser.newPage()
await p.setViewport({ width: 360, height: 600 })
await p.goto(`chrome-extension://${id}/popup.html`)
const bg = (type, args = {}) => p.evaluate((m) => chrome.runtime.sendMessage(m), { type, ...args })
await bg('create:start')
await bg('create:finish', { password: 'perf-password-1' })
// first load: every network is asked (cold)
let t = Date.now()
await bg('balances')
console.log('balances, cold:', Date.now() - t, 'ms')
for (let run = 1; run <= 3; run++) {
  t = Date.now()
  await p.goto(`chrome-extension://${id}/popup.html`)
  await p.waitForSelector('.actions')
  const ui = Date.now() - t
  await p.waitForFunction(() => document.querySelector('.empty, .item'))
  const list = Date.now() - t
  console.log(`popup open #${run}: interface ${ui} ms, balances on screen ${list} ms`)
}
t = Date.now()
const s = await bg('account:add')
console.log('add wallet 2:', Date.now() - t, 'ms', s.ok ? '' : s.error)
t = Date.now()
await bg('account:select', { index: 0 })
console.log('switch wallet:', Date.now() - t, 'ms')
await browser.close()
