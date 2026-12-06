// The built extension in a real Chrome, headless (no windows on screen): onboarding, a SOL transfer on
// the local validator, and a test website connecting through Wallet Standard and EIP-6963.
import { createServer } from 'node:http'
import { existsSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import puppeteer, { type Browser, type Page } from 'puppeteer-core'
import { ed25519 } from '@noble/curves/ed25519.js'
import { verifyMessage } from 'viem'
import { b58, compileMessage, fromB64, ix, jsonRpc, serializeTransaction, toB64 } from '@qwallet/core'

const here = dirname(fileURLToPath(import.meta.url))
const DIST = resolve(here, '../dist')
const CHROME = ['C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'].find(existsSync)
const rpc = jsonRpc('http://127.0.0.1:18899')
const localnet = await rpc('getHealth').then(() => true, () => false)
const PASSWORD = 'test-password-e2e'

let browser: Browser
let extId: string
let server: ReturnType<typeof createServer>
let siteUrl = ''

const SITE = `<!doctype html><html><body><h1>test dapp</h1><script>
window.__wallets = []; window.__evm = [];
window.addEventListener('wallet-standard:register-wallet', (e) => e.detail({ register: (w) => window.__wallets.push(w) }));
window.dispatchEvent(new CustomEvent('wallet-standard:app-ready', { detail: { register: (w) => window.__wallets.push(w) } }));
window.addEventListener('eip6963:announceProvider', (e) => window.__evm.push(e.detail));
window.dispatchEvent(new Event('eip6963:requestProvider'));
</script></body></html>`

beforeAll(async () => {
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
  await page.waitForFunction((t) => [...document.querySelectorAll('button')].some((b) => (b.textContent?.trim() || b.getAttribute('aria-label')) === t && !(b as HTMLButtonElement).disabled), { timeout: 30000 }, text)
  // an approval window closes itself once the choice is sent, sometimes before this call returns
  await page.evaluate((t) => ([...document.querySelectorAll('button')].find((b) => (b.textContent?.trim() || b.getAttribute('aria-label')) === t && !(b as HTMLButtonElement).disabled) as HTMLButtonElement).click(), text).catch((e) => {
    if (!/Target closed|Session closed|detached/i.test(String(e))) throw e
  })
}
// labels may be styled with text-transform: uppercase, which innerText reflects: compare without case
const hasText = (page: Page, text: string, timeout = 30000) => page.waitForFunction((t) => document.body.innerText.toLowerCase().includes(t.toLowerCase()), { timeout }, text)
// each request opens its own window; the previous one may still be closing, so wait for a new one
const used = new WeakSet<object>()
async function approval(): Promise<Page> {
  const t = await browser.waitForTarget((x) => x.url().includes('#/approve/') && !used.has(x), { timeout: 30000 })
  used.add(t)
  return (await t.page())!
}

describe.skipIf(!CHROME)('extension in headless Chrome', () => {
  let popup: Page
  let sol = ''
  let evm = ''

  it('creates a wallet: 24 words, 3-word check, password', async () => {
    popup = await browser.newPage()
    await popup.goto(`chrome-extension://${extId}/popup.html`)
    await click(popup, 'Create wallet')
    await popup.waitForSelector('.word')
    const words = await popup.$$eval('.word', (els) => els.map((e) => e.textContent!.replace(/^\d+/, '').trim()))
    expect(words).toHaveLength(24)
    // copy in one press
    await click(popup, 'Copy phrase')
    await hasText(popup, 'Copied')
    // the popup closes when the user switches windows to paste: reopening shows the same phrase
    await popup.reload()
    await click(popup, 'Create wallet')
    await popup.waitForSelector('.word')
    expect(await popup.$$eval('.word', (els) => els.map((e) => e.textContent!.replace(/^\d+/, '').trim()))).toEqual(words)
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
    const st = await popup.evaluate(() => chrome.runtime.sendMessage({ type: 'state' }))
    sol = st.result.sol
    evm = st.result.evm
    expect(sol).toMatch(/^[1-9A-HJ-NP-Za-km-z]{32,44}$/)
    expect(evm).toMatch(/^0x[0-9a-fA-F]{40}$/)
    // the seed is not stored in clear anywhere the page can see
    const dump = await popup.evaluate(async () => JSON.stringify(await chrome.storage.local.get(null)))
    expect(dump).not.toContain(words.slice(0, 3).join(' '))
    // a new install opens on mainnet; the rest of these tests run on test networks
    expect(st.result.settings.mainnet).toBe(true)
    await popup.evaluate(() => chrome.runtime.sendMessage({ type: 'settings', patch: { mainnet: false } }))
  })

  it('adds a second wallet on the same phrase, switches, renames and hides it', async () => {
    await popup.click('.acct')
    await click(popup, 'Add wallet')
    // the choice: new on the phrase / import a key / watch only
    await hasText(popup, 'New from phrase')
    await popup.evaluate(() => ([...document.querySelectorAll('.opt.link')].find((e) => e.textContent?.includes('New from phrase')) as HTMLElement).click())
    await popup.waitForFunction(() => document.querySelector('.acct')?.textContent?.includes('Wallet 2'))
    let st = (await popup.evaluate(() => chrome.runtime.sendMessage({ type: 'state' }))).result
    expect(st.account).toBe(1)
    expect(st.accounts).toHaveLength(2)
    expect(st.sol).not.toBe(sol)
    expect(st.evm).not.toBe(evm)
    expect(st.btc).toMatch(/^tb1q/)
    await popup.evaluate(() => chrome.runtime.sendMessage({ type: 'account:rename', index: 1, name: 'For tests' }))
    st = (await popup.evaluate(() => chrome.runtime.sendMessage({ type: 'account:hide', index: 1, hidden: true }))).result
    // hiding the active wallet switches back to the first one
    expect(st.account).toBe(0)
    expect(st.sol).toBe(sol)
    expect(st.evm).toBe(evm)
    expect(st.accounts.find((a: any) => a.index === 1)).toMatchObject({ name: 'For tests', hidden: true })
    const last = await popup.evaluate(() => chrome.runtime.sendMessage({ type: 'account:hide', index: 0, hidden: true }))
    expect(last.ok).toBe(false)
    await popup.reload()
  })

  it.skipIf(!localnet)('sends SOL on the local validator with a preview', async () => {
    await popup.evaluate(() => chrome.runtime.sendMessage({ type: 'settings', patch: { localnet: true } }))
    await popup.reload()
    await click(popup, 'Test SOL')
    for (let i = 0; i < 40 && BigInt((await rpc<any>('getBalance', [sol, { commitment: 'confirmed' }])).value) === 0n; i++) await new Promise((r) => setTimeout(r, 500))
    await popup.reload()
    await hasText(popup, 'SOL')
    const to = b58.encode(ed25519.getPublicKey(ed25519.utils.randomSecretKey()))
    await click(popup, 'Send')
    await popup.waitForSelector('input[placeholder="Solana address or .sol name"]')
    await popup.type('input[placeholder="Solana address or .sol name"]', to)
    await popup.type('input[inputmode=decimal]', '0.1')
    await hasText(popup, 'New recipient')
    await click(popup, 'Continue')
    await hasText(popup, '-0.1')
    await popup.click('.ackrow')
    await click(popup, 'Confirm')
    await hasText(popup, 'Sent')
    let got = 0
    for (let i = 0; i < 40 && !got; i++) {
      got = (await rpc<any>('getBalance', [to, { commitment: 'confirmed' }])).value
      if (!got) await new Promise((r) => setTimeout(r, 500))
    }
    expect(got).toBe(100_000_000)
  })

  it('a website connects (Wallet Standard) and gets a message signed', async () => {
    const site = await browser.newPage()
    await site.goto(siteUrl)
    await site.waitForFunction(() => (window as any).__wallets.some((w: any) => w.name === 'QWallet'))
    const connecting = site.evaluate(async () => (await (window as any).__wallets.find((w: any) => w.name === 'QWallet').features['standard:connect'].connect()).accounts[0].address)
    const a1 = await approval()
    await hasText(a1, '127.0.0.1')
    await click(a1, 'Connect')
    expect(await connecting).toBe(sol)

    const signing = site.evaluate(async () => {
      const w = (window as any).__wallets.find((x: any) => x.name === 'QWallet')
      const [r] = await w.features['solana:signMessage'].signMessage({ account: w.accounts[0], message: new TextEncoder().encode('hello qwallet') })
      return Array.from(r.signature as Uint8Array)
    })
    const a2 = await approval()
    await hasText(a2, 'hello qwallet')
    await click(a2, 'Confirm')
    const sig = Uint8Array.from(await signing)
    expect(ed25519.verify(sig, new TextEncoder().encode('hello qwallet'), b58.decode(sol))).toBe(true)
  })

  it.skipIf(!localnet)('the website asks to sign and send a transaction; the preview shows the real change', async () => {
    const site = (await browser.pages()).find((p) => p.url() === siteUrl)!
    const bh = (await rpc<any>('getLatestBlockhash', [{ commitment: 'confirmed' }])).value.blockhash
    const to = b58.encode(ed25519.getPublicKey(ed25519.utils.randomSecretKey()))
    const msg = compileMessage(sol, [ix.systemTransfer(sol, to, 20_000_000n)], bh)
    const txB64 = toB64(serializeTransaction([new Uint8Array(64)], msg))
    const sending = site.evaluate(async (b64: string) => {
      const w = (window as any).__wallets.find((x: any) => x.name === 'QWallet')
      const tx = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))
      const [r] = await w.features['solana:signAndSendTransaction'].signAndSendTransaction({ account: w.accounts[0], transaction: tx, chain: 'solana:localnet' })
      return Array.from(r.signature as Uint8Array)
    }, txB64)
    const a = await approval()
    await hasText(a, '-0.02')
    await click(a, 'Confirm')
    const sig = b58.encode(Uint8Array.from(await sending))
    expect(fromB64(txB64).length).toBeGreaterThan(64)
    let st: any
    for (let i = 0; i < 30 && !st; i++) {
      st = (await rpc<any>('getSignatureStatuses', [[sig]])).value[0]
      if (!st) await new Promise((r) => setTimeout(r, 500))
    }
    expect(st?.err).toBeNull()
  })

  it('EVM: EIP-6963 provider connects and signs a message', async () => {
    const site = (await browser.pages()).find((p) => p.url() === siteUrl)!
    await site.waitForFunction(() => (window as any).__evm.some((d: any) => d.info.rdns === 'xyz.qdaynft.wallet'))
    const connecting = site.evaluate(async () => (window as any).__evm.find((d: any) => d.info.rdns === 'xyz.qdaynft.wallet').provider.request({ method: 'eth_requestAccounts' }))
    await click(await approval(), 'Connect')
    expect((await connecting)[0].toLowerCase()).toBe(evm.toLowerCase())
    expect(await site.evaluate(() => (window as any).__evm.find((d: any) => d.info.rdns === 'xyz.qdaynft.wallet').provider.request({ method: 'eth_chainId' }))).toBe('0xaa36a7')
    const signing = site.evaluate((addr: string) => (window as any).__evm.find((d: any) => d.info.rdns === 'xyz.qdaynft.wallet').provider.request({ method: 'personal_sign', params: ['0x' + Array.from(new TextEncoder().encode('hello evm'), (b) => b.toString(16).padStart(2, '0')).join(''), addr] }), evm)
    const a = await approval()
    await hasText(a, 'hello evm')
    await click(a, 'Confirm')
    const signature = await signing
    expect(await verifyMessage({ address: evm as `0x${string}`, message: 'hello evm', signature })).toBe(true)
  })

  it('mainnet DeFi tab runs the tracker providers in the browser (fresh wallet: no positions)', async () => {
    await popup.evaluate(() => chrome.runtime.sendMessage({ type: 'settings', patch: { mainnetEnabled: true, mainnet: true } }))
    await popup.reload()
    await click(popup, 'DeFi')
    // the DeFi list lands in the popup's display cache (core/viewcache.ts) under this wallet's id
    const cached = () => chrome.storage.local.get(null).then((all) => Object.entries(all).find(([k]) => /^vc:[0-9a-f]{24}:main:positions$/.test(k))?.[1] as string | undefined)
    await popup.waitForFunction(`(${cached.toString()})().then(Boolean)`, { timeout: 120000, polling: 1000 })
    await hasText(popup, 'No protocol positions yet', 60000)
    const sources = (await popup.evaluate(`(${cached.toString()})().then((raw) => JSON.parse(raw).v.sources)`)) as { name: string; state: string; note?: string }[]
    console.log('providers:', sources.map((s) => `${s.name}=${s.state}${s.note ? ' (' + s.note.slice(0, 60) + ')' : ''}`).join('; '))
    // a provider may be rate-limited, but none may break because of the browser (no Buffer, CORS, Node APIs)
    expect(sources.filter((s) => s.state === 'error' && /is not defined|CORS|Failed to fetch|require\(|node:/i.test(s.note || ''))).toEqual([])
    expect(sources.filter((s) => s.state === 'ok').length).toBeGreaterThan(5)
    await popup.evaluate(() => chrome.runtime.sendMessage({ type: 'settings', patch: { mainnet: false } }))
  })

  it('locking hides the account from websites', async () => {
    await popup.evaluate(() => chrome.runtime.sendMessage({ type: 'lock' }))
    const site = (await browser.pages()).find((p) => p.url() === siteUrl)!
    expect(await site.evaluate(() => (window as any).__evm.find((d: any) => d.info.rdns === 'xyz.qdaynft.wallet').provider.request({ method: 'eth_accounts' }))).toEqual([])
  })
})
