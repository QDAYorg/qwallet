// Sites' own icons for the browser's lists (src/site-icons.ts): only a small PNG the page drew for itself is kept,
// per https host, the newest ones; nothing else (no address to load from) gets in.
// Run: npx vitest run apps/android/tests/site-icons.test.ts
import { beforeAll, describe, expect, it, vi } from 'vitest'

const storage = new Map<string, string>()
vi.mock('@react-native-async-storage/async-storage', () => ({
  default: {
    getItem: async (k: string) => storage.get(k) ?? null,
    setItem: async (k: string, v: string) => void storage.set(k, v),
    removeItem: async (k: string) => void storage.delete(k)
  }
}))

let icons: typeof import('../src/site-icons')
beforeAll(async () => {
  icons = await import('../src/site-icons')
})
const PNG = 'data:image/png;base64,' + Buffer.from('a small picture drawn by the page').toString('base64')
const PNG2 = 'data:image/png;base64,' + Buffer.from('another small picture of the page').toString('base64')

describe('what counts as a page icon', () => {
  it('a PNG data URL of a sane size, nothing else', () => {
    expect(icons.isIconData(PNG)).toBe(true)
    expect(icons.isIconData('https://evil.example/pixel.png')).toBe(false)
    expect(icons.isIconData('data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=')).toBe(false)
    expect(icons.isIconData('data:text/html;base64,PGgxPmhpPC9oMT4=')).toBe(false)
    expect(icons.isIconData('data:image/png;base64,AAAA"onerror="x')).toBe(false)
    expect(icons.isIconData('data:image/png;base64,' + 'A'.repeat(icons.MAX_ICON_CHARS))).toBe(false)
    expect(icons.isIconData(42)).toBe(false)
  })
  it('kept per https host, www. or not', () => {
    expect(icons.iconHost('https://www.Orca.so/pools')).toBe('orca.so')
    expect(icons.iconHost('http://orca.so')).toBe('')
    expect(icons.iconHost('not a url')).toBe('')
  })
  it('only the newest are kept', () => {
    const many = Object.fromEntries(Array.from({ length: 60 }, (_, i) => [`s${i}.example`, { i: PNG, at: i }]))
    const kept = icons.keepNewest(many, 48)
    expect(Object.keys(kept)).toHaveLength(48)
    expect(kept['s59.example']).toBeTruthy()
    expect(kept['s0.example']).toBeUndefined()
  })
})

describe('saving and showing', () => {
  it('the page that drew it gets it in every list; an http page or a link is refused', async () => {
    expect(await icons.saveIcon('https://app.example.org/swap', PNG, 1000)).toBe(true)
    expect(icons.pageIcon('https://app.example.org')).toBe(PNG)
    expect(icons.pageIcon('https://other.example.org')).toBeUndefined()
    expect(await icons.saveIcon('http://plain.example.org', PNG)).toBe(false)
    expect(await icons.saveIcon('https://linked.example.org', 'https://tracker.example/i.png')).toBe(false)
    expect(icons.pageIcon('https://linked.example.org')).toBeUndefined()
  })
  it('the same picture again changes nothing; a new one replaces it; it reaches storage', async () => {
    expect(await icons.saveIcon('https://app.example.org', PNG, 2000)).toBe(false)
    expect(await icons.saveIcon('https://app.example.org', PNG2, 3000)).toBe(true)
    expect(icons.pageIcon('https://www.app.example.org')).toBe(PNG2)
    await new Promise((r) => setTimeout(r, 1700))
    expect(JSON.parse(storage.get('qwallet.browser.icons') || '{}')['app.example.org']).toEqual({ i: PNG2, at: 3000 })
  })
})
