// Dev helper: screenshots of the popup screens in headless Chrome (nothing appears on screen).
// Balances, DeFi positions and the swap preview are demo data injected into the page, so the
// screens can be seen filled in on a fresh wallet. Everything else is the real extension.
// Usage: node apps/extension/tests/screenshots.mjs <output folder>
import { createServer } from 'node:http'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import puppeteer from 'puppeteer-core'

const out = process.argv[2]
const dist = resolve(dirname(fileURLToPath(import.meta.url)), '../dist')
const wait = (ms) => new Promise((r) => setTimeout(r, ms))

const DEMO = {
  balances: [
    { chain: 'bitcoin', chainName: 'Bitcoin', id: 'BTC', symbol: 'BTC', decimals: 8, amount: '4120000', ui: '0.0412', usd: 3708.0, change24h: -3.9 },
    { chain: 'solana', chainName: 'Solana', id: 'SOL', symbol: 'SOL', decimals: 9, amount: '12480000000', ui: '12.48', usd: 2184.0, change24h: -2.4 },
    { chain: 'evm', chainId: 42161, chainName: 'Arbitrum', id: 'native', symbol: 'ETH', decimals: 18, amount: '840000000000000000', ui: '0.84', usd: 2856.0, change24h: -2.7 },
    { chain: 'solana', chainName: 'Solana', id: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v', symbol: 'USDC', decimals: 6, amount: '1250400000', ui: '1250.4', usd: 1250.4, change24h: 0.01 },
    { chain: 'tron', chainName: 'Tron', id: 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t', symbol: 'USDT', decimals: 6, amount: '980000000', ui: '980', usd: 980, change24h: -0.02 },
    { chain: 'evm', chainId: 56, chainName: 'BNB Chain', id: 'native', symbol: 'BNB', decimals: 18, amount: '1200000000000000000', ui: '1.2', usd: 744.0, change24h: 1.8 },
    { chain: 'ton', chainName: 'TON', id: 'TON', symbol: 'TON', decimals: 9, amount: '150000000000', ui: '150', usd: 465.0, change24h: 4.6 },
    { chain: 'evm', chainId: 8453, chainName: 'Base', id: '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913', symbol: 'USDC', decimals: 6, amount: '420000000', ui: '420', usd: 420, change24h: 0.0 },
    { chain: 'evm', chainId: 137, chainName: 'Polygon', id: 'native', symbol: 'POL', decimals: 18, amount: '310000000000000000000', ui: '310', usd: 71.3, change24h: -5.2 },
    { chain: 'tron', chainName: 'Tron', id: 'TRX', symbol: 'TRX', decimals: 6, amount: '212000000', ui: '212', usd: 51.0, change24h: 0.9 },
    // DeFi tokens in the wallet: listed in the DeFi tab, not on Home (sUSDu is a position there, JitoSOL a yield token)
    { chain: 'solana', chainName: 'Solana', id: '9iq5Q33RSiz1WcupHAQKbHBZkpn92UxBG2HfPWAZhMCa', symbol: 'sUSDu', name: 'Staked USDu', tags: ['verified', 'token-2022'], decimals: 6, amount: '688616214', ui: '688.616214', usd: 810.4, change24h: 0.0, icon: 'https://gateway.irys.xyz/AMNsb3FHyXBA4PfpLDaS71rZKhy62gvM2xMsjjUnSXAe' },
    { chain: 'solana', chainName: 'Solana', id: 'J1toso1uCk3RLmjorhTtrVwY9HJ7X8V9yYac6Y7kGCPn', symbol: 'JitoSOL', name: 'Jito Staked SOL', tags: ['lst', 'verified'], decimals: 9, amount: '2100000000', ui: '2.1', usd: 441.3, change24h: -2.3 },
    // other tokens: not base money, not DeFi
    { chain: 'solana', chainName: 'Solana', id: '7ga6rtE9qSb3wdEiDCpTu2kHqoGVfT52jD8ign1rYTvx', symbol: 'xHYPE', name: 'Hylo Leveraged HYPE', tags: ['verified'], decimals: 6, amount: '47338191', ui: '47.338191', usd: 36.5, change24h: 6.1, icon: 'https://static.datapi.jup.ag/token-icons/55b4d5166f45eed403e68d15cbcdaaca74544ef567c3f888f9262a6dd45563f1.webp' },
    { chain: 'solana', chainName: 'Solana', id: 'DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263', symbol: 'BONK', name: 'Bonk', tags: ['verified'], decimals: 5, amount: '120000000000', ui: '1200000', usd: 18.7, change24h: -4.4 }
  ],
  journal: [
    { id: 'j1', t: Date.now() - 3600_000, kind: 'swap', chain: 'solana', network: 'Solana', title: '1.5 SOL to 122.36 USDC', status: 'confirmed', assets: [{ symbol: 'SOL', chain: 'solana' }, { symbol: 'USDC', chain: 'solana' }] },
    { id: 'j2', t: Date.now() - 7200_000, kind: 'send', chain: 'bitcoin', network: 'Bitcoin', title: '0.005 BTC to bc1q…7v2k', status: 'confirmed', assets: [{ symbol: 'BTC', chain: 'bitcoin' }] },
    { id: 'j3', t: Date.now() - 86400_000, kind: 'dapp', chain: 'evm', network: 'Arbitrum', title: '0.2 ETH to 401.5 USDC', origin: 'https://app.uniswap.org', status: 'confirmed', assets: [{ symbol: 'ETH', chain: 'evm', chainId: 42161 }, { symbol: 'USDC', chain: 'evm', chainId: 42161 }] },
    { id: 'j4', t: Date.now() - 2 * 86400_000, kind: 'send', chain: 'tron', network: 'Tron', title: '120 USDT to TQ7x…k9Pa', status: 'sent', assets: [{ symbol: 'USDT', chain: 'tron' }] }
  ],
  pending: {
    id: 'demo',
    kind: 'dapp-tx',
    title: 'Site request',
    origin: 'https://jup.ag',
    network: 'Solana',
    chain: 'solana',
    changes: [
      { symbol: 'SOL', amount: '-1.5', usd: -262.5 },
      { symbol: 'USDC', amount: '+262.18', usd: 262.18 }
    ],
    fee: '0.000085 SOL',
    flags: [{ level: 'info', message: 'No other changes to the wallet: the site gets no rights to your tokens' }],
    level: 'ok',
    needPassword: false
  }
}
// The DeFi tab's list as the display cache keeps it (core/positions/shown.ts), shaped like a real mixed wallet:
// history numbers where the history gives them, «—» where it does not
const day = 86400
const nowSec = Math.floor(Date.now() / 1000)
const LL = (id) => `https://icons.llamao.fi/icons/protocols/${id}?w=64&h=64`
const sp = (x) => ({ id: x.key, source: x.protocol.id, chain: 'solana', kind: 'vault', seenAt: Date.now(), ...x })
const SHOWN = {
  at: Date.now(),
  failed: [],
  kept: 0,
  earnedAt: Date.now(),
  held: ['solana|9iq5Q33RSiz1WcupHAQKbHBZkpn92UxBG2HfPWAZhMCa'],
  positions: [
    sp({ key: 'ls1', protocol: { id: 'loopscale', name: 'Loopscale', logo: LL('loopscale') }, label: 'USDC Hylo', usd: 1318.27, apy: 0.091, earned: 8.48, invested: 1309.79, since: nowSec - 34 * day, tokens: [{ symbol: 'USDC', amount: 1318.77 }] }),
    sp({ key: 'ls2', protocol: { id: 'loopscale', name: 'Loopscale', logo: LL('loopscale') }, label: 'Earn: OnRe Growth', usd: 702.59, apy: 0.12, tokens: [{ symbol: 'lsONyc', amount: 659.07 }] }),
    sp({ key: 'ls3', protocol: { id: 'loopscale', name: 'Loopscale', logo: LL('loopscale') }, kind: 'loop', label: 'Leverage 1.94×', usd: 152.08, earned: 0.52, invested: 151.56, since: nowSec - 9 * day, tokens: [{ symbol: 'eHYUSD', amount: 194.79 }] }),
    sp({ key: 'un', source: 'solana-wallet', protocol: { id: 'unitas', name: 'Unitas', logo: LL('unitas') }, label: 'Staked USDu', usd: 821.99, apy: 0.142, earned: 41.37, invested: 780.62, since: nowSec - 121 * day, held: 'solana|9iq5Q33RSiz1WcupHAQKbHBZkpn92UxBG2HfPWAZhMCa', tokens: [{ symbol: 'sUSDu', amount: 688.62, address: '9iq5Q33RSiz1WcupHAQKbHBZkpn92UxBG2HfPWAZhMCa', logo: 'https://gateway.irys.xyz/AMNsb3FHyXBA4PfpLDaS71rZKhy62gvM2xMsjjUnSXAe' }] }),
    sp({ key: 'pe', chain: 'ethereum', kind: 'lp', protocol: { id: 'pendle', name: 'Pendle', logo: LL('pendle') }, label: 'LP siUSD (iUSD)', usd: 705.59, apy: 0.104, earned: 12.1, invested: 693.49, since: nowSec - 52 * day, tokens: [{ symbol: 'LP-siUSD', amount: 336.99 }] }),
    sp({ key: 'mf', kind: 'supply', protocol: { id: 'marginfi', name: 'marginfi', logo: LL('marginfi') }, label: 'USDT', usd: 601.03, apy: 0.061, tokens: [{ symbol: 'USDT', amount: 601.79 }] }),
    sp({ key: 'km', protocol: { id: 'kamino', name: 'Kamino', logo: LL('kamino') }, label: 'Steakhouse High Yield USDG', usd: 300.3, apy: 0.078, earned: -0.42, invested: 300.72, since: nowSec - 3 * day, tokens: [{ symbol: 'USDG', amount: 300.3 }] }),
    sp({ key: 'kmd', kind: 'borrow', protocol: { id: 'kamino', name: 'Kamino', logo: LL('kamino') }, label: 'SOL', usd: -120.4, apy: 0.064, tokens: [{ symbol: 'SOL', amount: 0.69 }] }),
    sp({ key: 'ex', protocol: { id: 'exponent', name: 'Exponent', logo: LL('exponent') }, label: 'Senior tranche Hylo USD Earn', usd: 206.96, apy: 0.087, tokens: [{ symbol: 'sreHYUSD', amount: 203.58 }] })
  ]
}

const SITE = `<!doctype html><html><body><script>
window.__wallets = [];
window.addEventListener('wallet-standard:register-wallet', (e) => e.detail({ register: (w) => window.__wallets.push(w) }));
window.dispatchEvent(new CustomEvent('wallet-standard:app-ready', { detail: { register: (w) => window.__wallets.push(w) } }));
</script></body></html>`
const server = createServer((_q, r) => r.writeHead(200, { 'content-type': 'text/html' }).end(SITE))
await new Promise((ok) => server.listen(0, '127.0.0.1', ok))
const siteUrl = `http://127.0.0.1:${server.address().port}/`

const browser = await puppeteer.launch({ executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true, pipe: true, enableExtensions: true })
const id = await browser.installExtension(dist)
const popupUrl = `chrome-extension://${id}/popup.html`

async function page(demo, w = 360, h = 600) {
  const p = await browser.newPage()
  await p.setViewport({ width: w, height: h, deviceScaleFactor: 2 })
  if (demo)
    await p.evaluateOnNewDocument((d) => {
      const orig = chrome.runtime.sendMessage.bind(chrome.runtime)
      chrome.runtime.sendMessage = async (m, ...rest) => {
        if (m?.type === 'state') {
          const r = await orig(m, ...rest)
          if (r?.ok && r.result?.unlocked) r.result.journal = d.journal
          return r
        }
        return m && d[m.type] !== undefined && m.type !== 'journal' && (m.type !== 'pending' || m.id === 'demo') ? { ok: true, result: d[m.type] } : orig(m, ...rest)
      }
    }, DEMO)
  return p
}
const clicker = (p) => async (t) => {
  await p.waitForFunction((t) => [...document.querySelectorAll('button')].some((b) => (b.textContent.trim() || b.getAttribute('aria-label')) === t && !b.disabled), { timeout: 20000 }, t)
  await p.evaluate((t) => [...document.querySelectorAll('button')].find((b) => (b.textContent.trim() || b.getAttribute('aria-label')) === t && !b.disabled).click(), t)
}
const shot = (p, name) => p.screenshot({ path: `${out}/${name}.png` })

// onboarding on a real fresh wallet
const p = await page(true)
const click = clicker(p)
await p.goto(popupUrl)
await wait(600)
await shot(p, '01-welcome')
await click('Create wallet')
await p.waitForSelector('.word')
await click('Copy phrase')
await wait(300)
await shot(p, '02-words')
const words = await p.$$eval('.word', (els) => els.map((e) => e.textContent.replace(/^\d+/, '').trim()))
await click('I saved the phrase')
await wait(300)
const nums = await p.$$eval('label.field', (els) => els.map((e) => Number(/#(\d+)/.exec(e.textContent)[1])))
const inputs = await p.$$('label.field input')
for (let i = 0; i < 3; i++) await inputs[i].type(words[nums[i] - 1])
await click('Next')
await wait(300)
const pw = await p.$$('input[type=password]')
await pw[0].type('shot-password-1')
await pw[1].type('shot-password-1')
await click('Done')
await p.waitForFunction(() => document.body.textContent.includes('Send'), { timeout: 30000 })

// main screens with demo balances (mainnet on, so dollar values are shown)
await p.evaluate(async (shown) => {
  await chrome.runtime.sendMessage({ type: 'settings', patch: { mainnetEnabled: true, mainnet: true } })
  // the DeFi list in the display cache under this wallet's id (core/viewcache.ts ownerId), stored just now so
  // neither Home nor the DeFi tab asks the protocols again during the shots
  const st = (await chrome.runtime.sendMessage({ type: 'state' })).result
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode([st.sol, st.evm].filter(Boolean).join('|'))))
  const id = [...hash].map((b) => b.toString(16).padStart(2, '0')).join('').slice(0, 24)
  await chrome.storage.local.set({ [`vc:${id}:main:positions`]: JSON.stringify({ at: Date.now(), v: shown }) })
}, SHOWN)
await p.reload()
await wait(1200)
await shot(p, '03-home')
// further down: the wallet (base money), other tokens, the DeFi row
await p.evaluate(() => (document.querySelector('.scroll').scrollTop = 330))
await wait(300)
await shot(p, '03e-home-lists')
await p.evaluate(() => (document.querySelector('.scroll').scrollTop = 99999))
await wait(300)
await shot(p, '03f-home-defi-row')
await p.evaluate(() => (document.querySelector('.scroll').scrollTop = 0))
// the cursor on the chart: the change line shows that moment and must not move the head
{
  const box = await (await p.$('.pchart svg.chart'))?.boundingBox()
  if (!box) console.log('no chart to hover')
  if (box) {
    // a real mousemove on the chart (headless Chrome does not always send one for p.mouse.move)
    await p.$eval('.pchart svg.chart', (el, x, y) => el.dispatchEvent(new MouseEvent('mousemove', { clientX: x, clientY: y, bubbles: true })), box.x + box.width * 0.6, box.y + box.height / 2)
    await wait(300)
    await shot(p, '03a-home-hover')
    await p.$eval('.pchart svg.chart', (el) => el.dispatchEvent(new MouseEvent('mouseout', { bubbles: true })))
  }
}
// wallets on the same phrase
await p.evaluate(async () => {
  await chrome.runtime.sendMessage({ type: 'account:add' })
  await chrome.runtime.sendMessage({ type: 'account:add' })
  await chrome.runtime.sendMessage({ type: 'account:rename', index: 1, name: 'Trading' })
  await chrome.runtime.sendMessage({ type: 'account:rename', index: 2, name: 'Old' })
  await chrome.runtime.sendMessage({ type: 'account:hide', index: 2, hidden: true })
  await chrome.runtime.sendMessage({ type: 'account:select', index: 0 })
})
await p.reload()
await wait(900)
await p.click('.acct')
await wait(300)
await p.evaluate(() => document.querySelectorAll('.item.acc .ib')[1].click())
await p.evaluate(() => [...document.querySelectorAll('.fold')].pop()?.click())
await wait(300)
await shot(p, '03b-wallets')
// token screen with its price chart
await p.reload()
await wait(900)
await p.evaluate(() => [...document.querySelectorAll('.item')].find((e) => e.textContent.includes('BTC')).click())
await wait(3000)
await shot(p, '03d-token')
await p.reload()
await wait(900)
await click('Receive')
await wait(500)
await shot(p, '04-receive')
await p.reload()
await wait(900)
await p.evaluate(() => [...document.querySelectorAll('.item')].find((e) => e.textContent.includes('SOL') && e.textContent.includes('Solana')).click())
await wait(400)
await click('Send')
await wait(400)
await p.type('.abox input', '2.5')
await p.type('input[placeholder*="address"]', '9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM')
await wait(1200)
await shot(p, '05-send')
await p.reload()
await wait(900)
await click('Swap')
await wait(400)
await p.type('.abox input', '1.5')
await wait(3500)
await shot(p, '05b-swap')
await p.evaluate(() => [...document.querySelectorAll('.tokbtn')][1].click())
await wait(3000)
await shot(p, '05c-swap-pick')
await p.reload()
await wait(900)
await click('DeFi')
await wait(1500)
await shot(p, '06-defi')
for (const [i, y] of [[1, 520], [2, 1040], [3, 99999]]) {
  await p.evaluate((y) => (document.querySelector('.scroll').scrollTop = y), y)
  await wait(400)
  await shot(p, `06${'bcd'[i - 1]}-defi-more`)
}
await p.evaluate(() => (document.querySelector('.scroll').scrollTop = 0))
await click('History')
await wait(300)
await shot(p, '07-activity')
await click('Settings')
await wait(400)
await shot(p, '08-settings')
await p.evaluate(() => (document.querySelector('.scroll').scrollTop = 99999))
await wait(200)
await shot(p, '08b-settings-more')
await p.evaluate(() => (document.querySelector('.scroll').scrollTop = 0))
await p.evaluate(() => [...document.querySelectorAll('.opt.link')].find((e) => e.textContent.includes('Networks and custom RPC')).click())
await wait(400)
await shot(p, '08c-networks')
// interface scale 120%: the popup grows like Windows display scaling
await p.evaluate(() => chrome.runtime.sendMessage({ type: 'settings', patch: { uiScale: 1.2 } }))
await p.setViewport({ width: 432, height: 600, deviceScaleFactor: 2 })
await p.reload()
await wait(1200)
await shot(p, '03c-home-120')
await p.evaluate(() => chrome.runtime.sendMessage({ type: 'settings', patch: { uiScale: 1 } }))
await p.setViewport({ width: 360, height: 600, deviceScaleFactor: 2 })
await p.reload()
await wait(900)

// a real website connection request, then a demo swap preview from a website
const site = await browser.newPage()
await site.goto(siteUrl)
await site.waitForFunction(() => window.__wallets.some((w) => w.name === 'QWallet'))
void site.evaluate(() => window.__wallets.find((w) => w.name === 'QWallet').features['standard:connect'].connect()).catch(() => undefined)
const t = await browser.waitForTarget((x) => x.url().includes('#/approve/'), { timeout: 20000 })
const ap = await t.page()
await ap.setViewport({ width: 380, height: 620, deviceScaleFactor: 2 })
await wait(1500)
await shot(ap, '09-connect')
const ap2 = await page(true, 380, 620)
await ap2.goto(`${popupUrl}#/approve/demo`)
await wait(1500)
await shot(ap2, '10-approve-swap')

// lock screen
await p.evaluate(() => chrome.runtime.sendMessage({ type: 'lock' }))
await p.reload()
await wait(600)
await shot(p, '11-unlock')

await browser.close()
server.close()
console.log('ok')
