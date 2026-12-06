// The side panel in a real headless Chrome: the toolbar button opens it by default, a website's request shows
// inside the open panel (no extra window), the panel returns to the wallet after the answer, and the setting
// switches the button back to the popup. Chrome's panel itself cannot be opened without a click, so the panel
// page is loaded in a tab of the same window, which is what the panel is.
import { createServer } from 'node:http'
import { existsSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import puppeteer, { type Browser, type Page } from 'puppeteer-core'

const DIST = resolve(dirname(fileURLToPath(import.meta.url)), '../dist')
const CHROME = ['C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'].find(existsSync)
const PASSWORD = 'panel-password-123'
const SITE = `<!doctype html><html><body><h1>panel test</h1><script>
window.__evm = [];
window.addEventListener('eip6963:announceProvider', (e) => window.__evm.push(e.detail));
window.dispatchEvent(new Event('eip6963:requestProvider'));
</script></body></html>`

let browser: Browser
let extId = ''
let server: ReturnType<typeof createServer>
let siteUrl = ''

beforeAll(async () => {
  if (!CHROME) return
  server = createServer((_q, r) => r.writeHead(200, { 'content-type': 'text/html' }).end(SITE))
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok))
  siteUrl = `http://127.0.0.1:${(server.address() as any).port}/`
  browser = await puppeteer.launch({ executablePath: CHROME, headless: true, pipe: true, enableExtensions: true, args: ['--no-first-run', '--no-default-browser-check'] })
  extId = await browser.installExtension(DIST)
})
afterAll(async () => {
  await browser?.close()
  server?.close()
})

async function click(page: Page, text: string) {
  await page.waitForFunction((t) => [...document.querySelectorAll('button')].some((b) => b.textContent?.trim() === t && !(b as HTMLButtonElement).disabled), { timeout: 30000, polling: 300 }, text)
  await page.evaluate((t) => ([...document.querySelectorAll('button')].find((b) => b.textContent?.trim() === t && !(b as HTMLButtonElement).disabled) as HTMLButtonElement).click(), text).catch(() => undefined)
}
// timer polling: Chrome pauses animation frames in a background tab (the panel's tab is behind the site's)
// labels may be styled with text-transform: uppercase, which innerText reflects: compare without case
const hasText = (page: Page, text: string, timeout = 30000) => page.waitForFunction((t) => document.body.innerText.toLowerCase().includes(t.toLowerCase()), { timeout, polling: 300 }, text)

describe.skipIf(!CHROME || !existsSync(DIST))('side panel', () => {
  let panel: Page

  it('the toolbar button opens the side panel by default', async () => {
    panel = await browser.newPage()
    await panel.setViewport({ width: 420, height: 900 })
    await panel.goto(`chrome-extension://${extId}/panel.html`)
    await click(panel, 'Create wallet')
    await panel.waitForSelector('.word')
    const words = await panel.$$eval('.word', (els) => els.map((e) => e.textContent!.replace(/^\d+/, '').trim()))
    await click(panel, 'I saved the phrase')
    await hasText(panel, 'Check your backup')
    const nums = await panel.$$eval('label.field', (els) => els.map((e) => Number(/Word #(\d+)/.exec(e.textContent || '')?.[1])))
    const inputs = await panel.$$('label.field input')
    for (let i = 0; i < 3; i++) await inputs[i].type(words[nums[i] - 1])
    await click(panel, 'Next')
    const pw = await panel.$$('input[type=password]')
    await pw[0].type(PASSWORD)
    await pw[1].type(PASSWORD)
    await click(panel, 'Done')
    await hasText(panel, 'Send')
    // full height, not the popup's 600 px
    expect(await panel.evaluate(() => document.body.classList.contains('panel') && (document.querySelector('.app') as HTMLElement).offsetHeight)).toBeGreaterThan(850)
    const toolbar = await panel.evaluate(async () => ({ popup: await chrome.action.getPopup({}), behavior: await chrome.sidePanel.getPanelBehavior() }))
    expect(toolbar.popup).toBe('')
    expect(toolbar.behavior.openPanelOnActionClick).toBe(true)
  })

  it("a website's request opens inside the panel and the panel comes back after the answer", async () => {
    const site = await browser.newPage()
    await site.goto(siteUrl)
    await site.waitForFunction(() => (window as any).__evm.some((d: any) => d.info.rdns === 'xyz.qdaynft.wallet'), { polling: 300 })
    const windowsBefore = (await browser.targets()).filter((t) => t.url().includes('#/approve/')).length
    const connecting = site.evaluate(() => (window as any).__evm.find((d: any) => d.info.rdns === 'xyz.qdaynft.wallet').provider.request({ method: 'eth_requestAccounts' }))
    await panel.waitForFunction(() => location.hash.startsWith('#/approve/'), { timeout: 30000, polling: 300 })
    await hasText(panel, 'Connect site')
    // no separate approval window was opened
    expect((await browser.targets()).filter((t) => t.url().includes('#/approve/') && !t.url().includes('panel.html')).length).toBe(windowsBefore)
    await click(panel, 'Connect')
    const accounts = await connecting
    expect(accounts).toHaveLength(1)
    await panel.waitForFunction(() => location.hash === '' || location.hash === '#', { timeout: 30000, polling: 300 })
    await hasText(panel, 'Send')
    await site.close()
  })

  it('the setting switches the toolbar button back to the popup', async () => {
    await panel.evaluate(() => chrome.runtime.sendMessage({ type: 'settings', patch: { sidePanel: false } }))
    const off = await panel.evaluate(async () => ({ popup: await chrome.action.getPopup({}), behavior: await chrome.sidePanel.getPanelBehavior() }))
    expect(off.popup).toMatch(/popup\.html$/)
    expect(off.behavior.openPanelOnActionClick).toBe(false)
    await panel.evaluate(() => chrome.runtime.sendMessage({ type: 'settings', patch: { sidePanel: true } }))
    expect(await panel.evaluate(() => chrome.action.getPopup({}))).toBe('')
  })
})
