// The in-app browser's address bar (src/suggest.ts): favourites, the well-known dApps and the DefiLlama list together,
// each app once, and what Enter opens.
// Run: npx vitest run apps/android/tests/suggest.test.ts
// The known-dApp search also takes Russian words: «мост» is "bridge", «обмен» is "exchange", «кроссчейн» is
// "cross-chain" (core/dapps.ts). The tests below use them on purpose.
import { describe, expect, it } from 'vitest'
import { siteKey } from '@qwallet/core'
import { rank, resolve, suggest } from '../src/suggest'
import type { Fav } from '../src/wallet'

const FAVS: Fav[] = [
  { name: 'Jupiter', url: 'https://jup.ag', slug: 'jupiter', net: 'Solana' },
  { name: 'Kamino', url: 'https://app.kamino.finance', slug: 'kamino', net: 'Solana' },
  { name: 'Uniswap', url: 'https://app.uniswap.org', slug: 'uniswap', net: 'EVM' }
]
const names = (q: string, favs: Fav[] = FAVS) => suggest(q, favs).map((f) => f.name)

describe('address bar suggestions', () => {
  it('«relay» suggests the Relay bridge first (it is not in the DefiLlama list)', () => {
    const top = suggest('relay', FAVS)[0]
    expect(top).toMatchObject({ name: 'Relay', url: 'https://relay.link/bridge', net: 'Bridge' })
    expect(suggest('Relay bridge', FAVS)[0].name).toBe('Relay')
    expect(suggest('relay.link', FAVS)[0].name).toBe('Relay')
  })
  it('«мост» and «bridge» list the bridges, each once', () => {
    for (const q of ['мост', 'bridge']) {
      const list = suggest(q, FAVS, 8)
      expect(list.slice(0, 7).map((f) => f.name), q).toEqual(['Relay', 'Across', 'Stargate', 'deBridge', 'Mayan', 'Jumper', 'Portal'])
      expect(new Set(list.map((f) => siteKey(f.url))).size, q).toBe(list.length)
    }
  })
  it('«обмен» finds exchanges; a favourite comes first and is not repeated by the known list', () => {
    expect(names('обмен')).toEqual(expect.arrayContaining(['Uniswap', 'Jupiter', 'Raydium']))
    const uni = suggest('uniswap', FAVS)
    expect(uni[0]).toEqual(FAVS[2])
    expect(uni.filter((f) => /uniswap\.org/.test(f.url))).toHaveLength(1)
    // the known Kamino (kamino.com) is not shown next to the favourite of the same name
    expect(names('kamino').filter((n) => n === 'Kamino')).toHaveLength(1)
    expect(suggest('kamino', FAVS)[0].url).toBe('https://app.kamino.finance')
  })
  it('protocols of the same site as a known app are not repeated; other protocols still come', () => {
    const list = suggest('across', [])
    expect(list[0]).toMatchObject({ name: 'Across', url: 'https://across.to' })
    expect(list.filter((f) => siteKey(f.url) === 'across.to')).toHaveLength(1)
    // DefiLlama-only protocols are still found by name
    expect(names('aero', [])).toContain('Aero Slipstream')
  })
  it('nothing typed, nothing suggested', () => {
    expect(suggest('', FAVS)).toEqual([])
    expect(suggest('   ', FAVS)).toEqual([])
    expect(rank('qqqzzzxx', FAVS)).toEqual([])
  })
})

describe('what Enter opens', () => {
  it('a link as is, an address with https, a name its app', () => {
    expect(resolve('https://example.org/x', FAVS)).toBe('https://example.org/x')
    expect(resolve('relay.link', FAVS)).toBe('https://relay.link')
    expect(resolve('relay', FAVS)).toBe('https://relay.link/bridge')
    expect(resolve('relay мост', FAVS)).toBe('https://relay.link/bridge')
    expect(resolve('jup', FAVS)).toBe('https://jup.ag')
  })
  it('a word for a kind of app («мост», «swap») lists them but opens a search, not one of them', () => {
    expect(resolve('мост', FAVS)).toBe('https://duckduckgo.com/?q=' + encodeURIComponent('мост'))
    expect(resolve('кроссчейн', FAVS)).toMatch(/^https:\/\/duckduckgo\.com\/\?q=/)
    expect(resolve('qqqzzzxx', FAVS)).toBe('https://duckduckgo.com/?q=qqqzzzxx')
    expect(resolve('  ', FAVS)).toBeNull()
  })
})
