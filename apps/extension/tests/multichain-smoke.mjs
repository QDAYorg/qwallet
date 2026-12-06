// Dev helper: a fresh wallet in headless Chrome asks the background for balances and recipient checks on
// every network family (test networks), to see that Bitcoin, Tron and TON work from the extension too.
// Usage: node apps/extension/tests/multichain-smoke.mjs
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import puppeteer from 'puppeteer-core'

const dist = resolve(dirname(fileURLToPath(import.meta.url)), '../dist')
const browser = await puppeteer.launch({ executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true, pipe: true, enableExtensions: true })
const id = await browser.installExtension(dist)
const p = await browser.newPage()
await p.goto(`chrome-extension://${id}/popup.html`)
const bg = (type, args = {}) => p.evaluate((m) => chrome.runtime.sendMessage(m), { type, ...args })
await bg('create:start')
const st = (await bg('create:finish', { password: 'smoke-password-1' })).result
console.log('addresses', { sol: st.sol, evm: st.evm, btc: st.btc, tron: st.tron, ton: st.ton })
const t0 = Date.now()
const bal = await bg('balances')
console.log('balances', bal.ok ? `${bal.result.length} rows in ${Date.now() - t0} ms: ` + [...new Set(bal.result.map((a) => a.chainName))].join(', ') : bal.error)
for (const [chain, to] of [
  ['bitcoin', 'tb1q6rz28mcfaxtmd6v789l9rrlrusdprr9pqcpvkl'],
  ['bitcoin', 'bc1qcr8te4kr609gcawutmrza0j4xv80jy8z306fyu'],
  ['tron', 'TUEZSdKsoDHQMeZwihtdoBiN46zxhGWYdH'],
  ['tron', 'TUEZSdKsoDHQMeZwihtdoBiN46zxhGWYdX'],
  ['ton', '0QAzWZa6nM5mJev91wGc7VCSfBoIsYRqKJpV78N8Add9-akS'],
  ['ton', st.ton]
]) {
  const v = await bg('checkRecipient', { chain, to })
  console.log('check', chain, to.slice(0, 10), v.ok ? `${v.result.level}: ${v.result.message}` : v.error)
}
const send = await bg('prepareSend', { chain: 'bitcoin', asset: 'BTC', amount: '0.001', to: 'tb1q6rz28mcfaxtmd6v789l9rrlrusdprr9pqcpvkl', decimals: 8, symbol: 'BTC' })
console.log('prepare btc (empty wallet)', send.ok ? send.result.level : send.error)
const sendT = await bg('prepareSend', { chain: 'tron', asset: 'TRX', amount: '1', to: 'TUEZSdKsoDHQMeZwihtdoBiN46zxhGWYdH', decimals: 6, symbol: 'TRX' })
console.log('prepare tron (empty wallet)', sendT.ok ? sendT.result.level : sendT.error)
const sendO = await bg('prepareSend', { chain: 'ton', asset: 'TON', amount: '0.1', to: '0QAzWZa6nM5mJev91wGc7VCSfBoIsYRqKJpV78N8Add9-akS', decimals: 9, symbol: 'TON' })
console.log('prepare ton (empty wallet)', sendO.ok ? sendO.result.level : sendO.error)
await browser.close()
