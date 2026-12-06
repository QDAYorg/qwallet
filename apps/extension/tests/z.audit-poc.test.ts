// Proof-of-concept attacks in a real Chrome with the built extension, kept as a regression test: origin binding of
// the extension message router and the signing preview. The preview shows the whole message with its length, and a
// long one must be scrolled to its end before "Confirm" works. A user-typed RPC on the LAN / localhost is allowed on
// purpose, and that choice stays pinned below. Run: npx vitest run apps/extension/tests/z.audit-poc.test.ts
import { existsSync } from 'node:fs'
import { createServer } from 'node:http'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import puppeteer, { type Browser, type Page } from 'puppeteer-core'
import { probeEvmRpc } from '@qwallet/core'

const DIST = resolve(dirname(fileURLToPath(import.meta.url)), '../dist')
const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe'
const PASSWORD = 'poc-password-123'

it('probeEvmRpc filter: metadata and private IPs rejected, localhost allowed', async () => {
  await expect(probeEvmRpc('http://169.254.169.254/latest/meta-data/', 3000)).rejects.toThrow(/https/)
  await expect(probeEvmRpc('http://192.168.1.1:8545', 3000)).rejects.toThrow(/https/)
  // https to a private host passes the filter too
  const privateHttps = await probeEvmRpc('https://192.168.1.1:8545', 2000).catch((e) => String(e))
  expect(String(privateHttps)).not.toMatch(/must start with https/)
  // localhost is explicitly allowed, so the wallet will POST eth_chainId to anything on the phone/PC
  const err = await probeEvmRpc('http://localhost:1', 1500).catch((e) => String(e))
  expect(String(err)).not.toMatch(/must start with https/)
  console.log('[poc] private https:', String(privateHttps).slice(0, 80), '| localhost:', String(err).slice(0, 80))
})

const SITE = `<!doctype html><html><body><h1>a harmless looking page</h1><script>
window.poke = (method, params) => new Promise((res, rej) => {
  const id = 'poc-' + Math.random().toString(36).slice(2)
  window.addEventListener('message', function on(e){
    if (e.data && e.data.target === 'qday-wallet-page' && e.data.id === id) {
      window.removeEventListener('message', on)
      e.data.ok ? res(e.data.result) : rej(new Error(e.data.error))
    }
  })
  window.postMessage({ target: 'qday-wallet-cs', id, chain: 'evm', method, params }, '*')
})
window.spoof = (o) => history.pushState({}, '', o)
</script></body></html>`

describe.skipIf(!existsSync(CHROME) || !existsSync(DIST))('origin spoofing PoC', () => {
  let browser: Browser
  let extId = ''
  let siteUrl = ''
  let popup: Page
  const used = new Set<object>()

  const click = async (p: Page, text: string) => {
    await p.waitForFunction((t) => [...document.querySelectorAll('button')].some((b) => b.textContent?.trim() === t && !(b as HTMLButtonElement).disabled), { timeout: 30000 }, text)
    await p.evaluate((t) => ([...document.querySelectorAll('button')].find((b) => b.textContent?.trim() === t) as HTMLButtonElement).click(), text).catch(() => undefined)
  }
  // labels may be styled with text-transform: uppercase, which innerText reflects: compare without case
  const hasText = (p: Page, text: string, timeout = 30000) => p.waitForFunction((t) => document.body.innerText.toLowerCase().includes(t.toLowerCase()), { timeout }, text)
  const approval = async (): Promise<Page> => {
    const t = await browser.waitForTarget((x) => x.url().includes('#/approve/') && !used.has(x), { timeout: 30000 })
    used.add(t)
    return (await t.page())!
  }

  it('host_permissions gap and truncated signing preview', async () => {
    const server = createServer((_q, r) => r.writeHead(200, { 'content-type': 'text/html' }).end(SITE))
    await new Promise<void>((ok) => server.listen(0, '0.0.0.0', ok))
    const port = (server.address() as any).port
    siteUrl = `http://127.0.0.1:${port}/`
    browser = await puppeteer.launch({ executablePath: CHROME, headless: true, pipe: true, enableExtensions: true, args: ['--no-first-run', '--no-default-browser-check'] })
    extId = await browser.installExtension(DIST)
    try {
      popup = await browser.newPage()
      await popup.goto(`chrome-extension://${extId}/popup.html`)
      await click(popup, 'Create wallet')
      await popup.waitForSelector('.word')
      const words = await popup.$$eval('.word', (els) => els.map((e) => e.textContent!.replace(/^\d+/, '').trim()))
      await click(popup, 'I saved the phrase')
      await hasText(popup, 'Check your backup')
      const nums = await popup.$$eval('label.field', (els) => els.map((e) => Number(/Word #(\d+)/.exec(e.textContent || '')?.[1])))
      const inputs = await popup.$$('label.field input')
      for (let i = 0; i < 3; i++) await inputs[i].type(words[nums[i] - 1])
      await click(popup, 'Next')
      const pw = await popup.$$('input[type=password]')
      await pw[0].type(PASSWORD)
      await pw[1].type(PASSWORD)
      await click(popup, 'Done')
      await hasText(popup, 'Send')

      const site = await browser.newPage()
      await site.goto(siteUrl)
      await site.waitForFunction(() => typeof (window as any).poke === 'function')

      // ---- host_permissions: http://127.0.0.1 is granted, other loopback hosts are not ----
      const granted = await popup.evaluate(async (p: number) => {
        const hit = (host: string) => fetch(`http://${host}:${p}/x.json`).then((r) => r.status, (e) => String(e))
        return { loopback: await hit('127.0.0.1'), localhost: await hit('localhost'), other: await hit('127.0.0.2') }
      }, port)
      console.log('[poc] fetch from the extension page:', JSON.stringify(granted))
      expect(granted.loopback).toBe(200)

      // 1) pushState keeps the origin but rewrites the URL the popup shows the host from
      await site.evaluate(() => (window as any).spoof('/wallet.bank.example/'))
      const connecting = site.evaluate(() => (window as any).poke('eth_requestAccounts', []))
      const a1 = await approval()
      await hasText(a1, '127.0.0.1').catch(() => undefined)
      const shown = await a1.evaluate(() => document.body.innerText)
      console.log('[poc] approval window shows:', JSON.stringify(shown.slice(0, 200)))
      expect(shown).toContain('127.0.0.1')
      await click(a1, 'Connect')
      await connecting

      const sites = await popup.evaluate(async () => ((await chrome.runtime.sendMessage({ type: 'state' })) as any).result.sites)
      console.log('[poc] sites after approval:', JSON.stringify(sites))
      expect(Object.keys(sites)).toContain('http://127.0.0.1:' + port)

      // 2) a long personal_sign payload: shown whole, with its length (not cut short with no marker), and the
      // confirm button waits until the text is scrolled to its end
      const addr = await popup.evaluate(async () => ((await chrome.runtime.sendMessage({ type: 'state' })) as any).result.evm)
      const hex = '0x' + Buffer.from('A'.repeat(5990) + 'THE-END-X', 'utf8').toString('hex')
      // the one-argument form (an address only) gets a clear refusal, not a signature over "undefined"
      expect(await site.evaluate((h) => (window as any).poke('personal_sign', [h.slice(0, 42)]).then(() => 'signed', (e: any) => String(e)), hex)).toMatch(/sent only an address/)
      const signing = site.evaluate((h, a) => (window as any).poke('personal_sign', [h, a]).catch((e: any) => String(e)), hex, addr)
      const a2 = await approval()
      await a2.waitForSelector('pre')
      const pre = await a2.$eval('pre', (el) => (el as HTMLElement).innerText)
      console.log('[poc] preview length for a 5999-byte message:', pre.length)
      expect(pre.length).toBe(5999)
      expect(pre.endsWith('THE-END-X')).toBe(true)
      await hasText(a2, 'characters')
      expect(await a2.evaluate(() => document.body.innerText)).toMatch(/5,999 characters/i)
      // after the 1.2 s anti-double-click delay the button is still off: the text has not been read to its end
      await new Promise((r) => setTimeout(r, 1500))
      const enabled = () => a2.evaluate(() => !([...document.querySelectorAll('button')].find((b) => b.textContent?.trim() === 'Confirm') as HTMLButtonElement).disabled)
      expect(await enabled()).toBe(false)
      await a2.$eval('pre', (el) => el.scrollTo(0, el.scrollHeight))
      await a2.waitForFunction(() => !([...document.querySelectorAll('button')].find((b) => b.textContent?.trim() === 'Confirm') as HTMLButtonElement).disabled, { timeout: 5000 })
      await click(a2, 'Reject')
      await signing
    } finally {
      await browser.close()
      server.close()
    }
  })
})
