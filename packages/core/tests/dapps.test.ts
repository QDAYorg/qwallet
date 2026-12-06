// The address bar's well-known dApps (src/dapps.ts): what typing finds, the site an address belongs to, the known app
// a connected site is, and "connected N days ago".
import { describe, expect, it } from 'vitest'
import { DAPPS, DAPP_KIND_TEXT, connectedAgo, dappLabel, dappOf, matchScore, searchDapps, siteKey } from '../src/index'

const names = (q: string, limit?: number) => searchDapps(q, limit).map((r) => r.dapp.name)
const BRIDGES = ['Relay', 'Across', 'Stargate', 'deBridge', 'Mayan', 'Jumper', 'Portal']

describe('the list itself', () => {
  it('official https addresses, each app once, every kind named', () => {
    for (const d of DAPPS) {
      expect(d.url, d.name).toMatch(/^https:\/\/[a-z0-9.-]+\.[a-z]{2,}(\/[\w./-]*)?$/)
      expect(DAPP_KIND_TEXT[d.kind], d.name).toBeTruthy()
    }
    expect(new Set(DAPPS.map((d) => d.url)).size).toBe(DAPPS.length)
    expect(new Set(DAPPS.map((d) => d.name.toLowerCase())).size).toBe(DAPPS.length)
  })
  it('has the bridges, exchanges, lending and yield apps people look for', () => {
    const all = DAPPS.map((d) => d.name)
    for (const n of [...BRIDGES, 'Uniswap', 'PancakeSwap', 'Jupiter', 'Raydium', 'Orca', 'Meteora', '1inch', 'CoW Swap', 'Aave', 'Morpho', 'Kamino', 'Project 0', 'Loopscale', 'Exponent', 'Pendle', 'Hylo', 'Unitas', 'Lido', 'Jito', 'Sanctum', 'EigenLayer', 'Ethena', 'Hyperliquid', 'OpenSea', 'Magic Eden', 'Tensor', 'Etherscan', 'Solscan'])
      expect(all, n).toContain(n)
    expect(DAPPS.filter((d) => d.kind === 'bridge').map((d) => d.name)).toEqual(BRIDGES)
  })
  it('a bridge shows what it is, an app of one network its network', () => {
    expect(dappLabel(DAPPS.find((d) => d.name === 'Relay')!)).toBe('Bridge')
    expect(dappLabel(DAPPS.find((d) => d.name === 'Jupiter')!)).toBe('Solana')
  })
})

describe('what typing finds', () => {
  it('by name: «relay» is Relay first, «jup» Jupiter, «pancake» PancakeSwap', () => {
    expect(names('relay')[0]).toBe('Relay')
    expect(names('Relay')[0]).toBe('Relay')
    expect(names('jup')[0]).toBe('Jupiter')
    expect(names('pancake')[0]).toBe('PancakeSwap')
    expect(names('eigen')[0]).toBe('EigenLayer')
  })
  it('by another name it goes by: marginfi, Wormhole, LI.FI, USDe', () => {
    expect(names('marginfi')[0]).toBe('Project 0')
    expect(names('wormhole')[0]).toBe('Portal')
    expect(names('li.fi')[0]).toBe('Jumper')
    expect(names('lifi')[0]).toBe('Jumper')
    expect(names('usde')[0]).toBe('Ethena')
  })
  it('by address: relay.link, https://www.orca.so/, swap.mayan', () => {
    expect(names('relay.link')[0]).toBe('Relay')
    expect(names('https://www.orca.so/')[0]).toBe('Orca')
    expect(names('swap.mayan')[0]).toBe('Mayan')
    expect(names('debridge.com')[0]).toBe('deBridge')
  })
  it('by what it is: "bridge" and its Russian forms list every bridge', () => {
    // мост, мосты, кроссчейн: Russian for bridge, bridges, cross-chain
    for (const q of ['bridge', 'мост', 'мосты', 'bridges', 'Мост', 'кроссчейн']) expect(names(q, 50), q).toEqual(expect.arrayContaining(BRIDGES))
    expect(names('мост', 7)).toEqual(BRIDGES)
  })
  it('"swap" and its Russian word find the exchanges; Russian words find lending, staking and explorers', () => {
    // обмен, обменять: swap; займ: loan; стейкинг: staking; эксплорер: explorer
    for (const q of ['swap', 'обмен', 'обменять']) expect(names(q, 50), q).toEqual(expect.arrayContaining(['Uniswap', 'Jupiter', 'Raydium', 'PancakeSwap', 'CoW Swap', '1inch']))
    expect(names('займ', 50)).toEqual(expect.arrayContaining(['Aave', 'Kamino', 'Morpho', 'Project 0', 'Loopscale']))
    expect(names('стейкинг', 50)).toEqual(expect.arrayContaining(['Lido', 'Jito', 'Sanctum', 'EigenLayer']))
    expect(names('эксплорер', 50)).toEqual(expect.arrayContaining(['Etherscan', 'Solscan', 'Solana Explorer']))
    expect(names('nft', 50)).toEqual(expect.arrayContaining(['OpenSea', 'Magic Eden', 'Tensor']))
  })
  it('a name beats a word for what it is; several words must each fit', () => {
    // "swap" starts the addresses swap.mayan.finance and swap.cow.fi and is the kind of every exchange: those two first
    expect(names('swap').slice(0, 2)).toEqual(['Mayan', 'CoW Swap'])
    expect(names('relay мост')).toEqual(['Relay']) // "relay bridge", with the kind word in Russian
    expect(names('jupiter bridge')).toEqual([])
  })
  it('one or two letters find names only, never a whole kind', () => {
    // the first letters of мост (bridge) and стейкинг (staking)
    expect(names('мо', 50)).toEqual([])
    expect(names('ст', 50)).toEqual([])
    expect(names('')).toEqual([])
    expect(names('   ')).toEqual([])
    expect(names('zzqx')).toEqual([])
  })
  it('the score says whether a name or only a kind matched', () => {
    expect(matchScore('relay', { name: 'Relay', host: 'relay.link' })).toEqual({ k: 0, named: true, tagged: false })
    expect(matchScore('link', { name: 'Relay', host: 'relay.link' })).toEqual({ k: 1, named: true, tagged: false })
    expect(matchScore('мост', { name: 'Relay', host: 'relay.link', tags: ['мост'] })).toEqual({ k: 1.5, named: false, tagged: true })
    expect(matchScore('relay мост', { name: 'Relay', host: 'relay.link', tags: ['мост'] })).toEqual({ k: 1.5, named: true, tagged: true })
    expect(matchScore('ela', { name: 'Relay', host: 'relay.link' })).toEqual({ k: 2, named: true, tagged: false })
    expect(matchScore('xyz', { name: 'Relay', host: 'relay.link' })).toBeNull()
    // a word for what it is ranks a known app ahead of a mere word of its name, and Portal Bridge counts as a bridge
    expect(searchDapps('bridge', 50).filter((r) => r.dapp.kind === 'bridge').every((r) => r.k === 0.5)).toBe(true)
  })
})

describe('siteKey and dappOf', () => {
  it('one site for an app and its subdomains; a shared host keeps each subdomain apart', () => {
    expect(siteKey('https://app.uniswap.org/swap')).toBe('uniswap.org')
    expect(siteKey('https://uniswap.org')).toBe('uniswap.org')
    expect(siteKey('https://www.orca.so')).toBe('orca.so')
    expect(siteKey('https://app.example.co.uk')).toBe('example.co.uk')
    expect(siteKey('https://dapp-one.vercel.app')).toBe('dapp-one.vercel.app')
    expect(siteKey('https://dapp-two.vercel.app')).not.toBe(siteKey('https://dapp-one.vercel.app'))
    expect(siteKey('kamino.com/liquidity')).toBe('kamino.com')
  })
  it('a connected site is a known app by its address only; a look-alike is nothing', () => {
    expect(dappOf('https://app.uniswap.org')?.name).toBe('Uniswap')
    expect(dappOf('https://relay.link')?.name).toBe('Relay')
    expect(dappOf('https://lido.fi')?.name).toBe('Lido')
    expect(dappOf('https://app.uniswap.org.evil.example')).toBeUndefined()
    expect(dappOf('https://uniswap-app.org')).toBeUndefined()
    expect(dappOf('http://app.uniswap.org')).toBeUndefined()
    expect(dappOf('https://unknown.example')).toBeUndefined()
  })
})

describe('connectedAgo', () => {
  const now = Date.UTC(2026, 10, 21, 12)
  const DAY = 86_400_000
  it('today, then whole days', () => {
    expect(connectedAgo(now - 60_000, now)).toBe('connected today')
    expect(connectedAgo(now - DAY + 1, now)).toBe('connected today')
    expect(connectedAgo(now - DAY, now)).toBe('connected 1 day ago')
    expect(connectedAgo(now - 12 * DAY - 5, now)).toBe('connected 12 days ago')
    expect(connectedAgo(now - 1500 * DAY, now)).toBe('')
    expect(connectedAgo(now - 700 * DAY, now)).toBe('connected 700 days ago')
  })
  it('nothing for an entry without a real time, or with one from a wrong clock', () => {
    expect(connectedAgo(0, now)).toBe('')
    expect(connectedAgo(1, now)).toBe('')
    expect(connectedAgo(undefined, now)).toBe('')
    expect(connectedAgo(Number.NaN, now)).toBe('')
    expect(connectedAgo(now + DAY, now)).toBe('')
  })
})
