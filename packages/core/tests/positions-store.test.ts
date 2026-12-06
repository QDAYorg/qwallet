// DefiLlama's yields list and protocol catalogue (about 10 MB each) for the DeFi tab: with a store, a small copy for the
// wallet's protocols is kept between runs and the lists are not downloaded again until they are old or a new protocol
// shows up. fetch is a stub; each test loads the modules afresh, as a new start of the app would.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Position } from '../src/positions/shared/types'

const memStore = () => {
  const m = new Map<string, string>()
  return { m, get: async (k: string) => m.get(k), set: async (k: string, v: string) => void m.set(k, v) }
}
const pos = (protocol: string, symbol: string, chain = 'solana'): Position => ({ id: protocol + symbol, walletId: 'me', source: protocol, chain, protocol: { id: protocol, name: protocol }, kind: 'supply', tokens: [{ symbol, amount: 1, usd: 1 }], usd: 1 })
const POOLS = [
  { chain: 'Solana', project: 'kamino-lend', symbol: 'USDC', tvlUsd: 9e8, apy: 7.5 },
  { chain: 'Solana', project: 'kamino-lend', symbol: 'SOL', tvlUsd: 5e8, apy: 5 },
  { chain: 'Solana', project: 'marginfi-lending', symbol: 'USDC', tvlUsd: 1e8, apy: 6 },
  ...Array.from({ length: 2000 }, (_, i) => ({ chain: 'Ethereum', project: 'other-' + i, symbol: 'X', tvlUsd: i, apy: 1 }))
]
let calls: string[] = []
beforeEach(() => {
  vi.resetModules()
  calls = []
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      calls.push(url)
      if (url.startsWith('https://yields.llama.fi/pools')) return new Response(JSON.stringify({ data: POOLS }))
      if (url.startsWith('https://api.llama.fi/protocols')) return new Response(JSON.stringify([{ name: 'Kamino', slug: 'kamino', url: 'https://kamino.finance', logo: 'https://icons/kamino.png' }]))
      return new Response('{}', { status: 404 })
    })
  )
})
afterEach(() => vi.unstubAllGlobals())

describe('positions: DefiLlama lists kept small between runs', () => {
  it('yields: downloads once, keeps only the pools of the wallet’s protocols, then fills from the copy', async () => {
    const store = memStore()
    let y = await import('../src/positions/yields')
    y.setPoolStore(store)
    const a = [pos('kamino', 'USDC')]
    await y.fillApys(a)
    expect(a[0].apy).toBeCloseTo(0.075)
    expect(calls).toHaveLength(1)
    const kept = JSON.parse(store.m.get(y.POOLS_KEY)!)
    expect(kept.pools.map((p: any) => p.project)).toEqual(['kamino-lend', 'kamino-lend'])
    expect(store.m.get(y.POOLS_KEY)!.length).toBeLessThan(2000)
    // a new start of the app: no download
    vi.resetModules()
    y = await import('../src/positions/yields')
    y.setPoolStore(store)
    const b = [pos('kamino', 'SOL')]
    await y.fillApys(b)
    expect(b[0].apy).toBeCloseTo(0.05)
    expect(calls).toHaveLength(1)
    // a protocol the copy does not cover: downloaded again, and the copy covers both now
    vi.resetModules()
    y = await import('../src/positions/yields')
    y.setPoolStore(store)
    const c = [pos('marginfi', 'USDC'), pos('kamino', 'USDC')]
    await y.fillApys(c)
    expect(c.map((x) => x.apy)).toEqual([0.06, 0.075])
    expect(calls).toHaveLength(2)
    expect(JSON.parse(store.m.get(y.POOLS_KEY)!).pairs).toEqual(expect.arrayContaining(['kamino-lend|solana', 'marginfi|solana', 'project-0|solana']))
  })

  it('yields: an old copy is fetched again, and still used when the network is down', async () => {
    const store = memStore()
    const y = await import('../src/positions/yields')
    y.setPoolStore(store)
    await y.fillApys([pos('kamino', 'USDC')])
    const kept = JSON.parse(store.m.get(y.POOLS_KEY)!)
    store.m.set(y.POOLS_KEY, JSON.stringify({ ...kept, t: Date.now() - y.POOLS_TTL - 1 }))
    vi.resetModules()
    const y2 = await import('../src/positions/yields')
    y2.setPoolStore(store)
    vi.stubGlobal('fetch', vi.fn(async () => (calls.push('down'), new Response('down', { status: 503 }))))
    const a = [pos('kamino', 'USDC')]
    await y2.fillApys(a)
    expect(calls.filter((x) => x === 'down').length).toBeGreaterThan(0)
    expect(a[0].apy).toBeCloseTo(0.075)
  })

  it('protocol catalogue: what it said (found or not) is kept, and asked again only for a new protocol', async () => {
    const store = memStore()
    let m = await import('../src/positions/protometa')
    m.setMetaStore(store)
    const a = [pos('kamino', 'USDC'), pos('unknownproto', 'X')]
    await m.fillProtocolMeta(a)
    expect(a[0].protocol).toMatchObject({ url: 'https://kamino.finance', logo: 'https://icons/kamino.png' })
    expect(calls).toHaveLength(1)
    vi.resetModules()
    m = await import('../src/positions/protometa')
    m.setMetaStore(store)
    const b = [pos('kamino', 'SOL'), pos('unknownproto', 'Y')]
    await m.fillProtocolMeta(b)
    expect(b[0].protocol.url).toBe('https://kamino.finance')
    expect(calls).toHaveLength(1)
    vi.resetModules()
    m = await import('../src/positions/protometa')
    m.setMetaStore(store)
    await m.fillProtocolMeta([pos('newproto', 'Z')])
    expect(calls).toHaveLength(2)
  })
})
