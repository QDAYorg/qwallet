// The Home portfolio chart: holdings, the estimate from price history, daily snapshots of the real total and how
// they bend the estimate, the store and the request count. No network: fetch is a stub.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { clearPriceHistory, HISTORY_KEY, RANGES, stepOf } from '../src/prices'
import {
  addSnapshot,
  cachedChart,
  chartNote,
  estimate,
  freshChart,
  holdingsOf,
  line,
  MAX_COINS,
  priceAt,
  recordTotal,
  resetSnapshotMemo,
  SNAP_DAYS,
  SNAPS_KEY,
  walletId,
  withSnapshots,
  type ChartAsset,
  type KV,
  type Point,
  type Snap
} from '../src/portfolio'

const DAY = 86_400
const NOW = 1_800_000_000 // a fixed moment, unix seconds
const llama = (id?: number) => ({ 1: 'ethereum', 42161: 'arbitrum' })[id as 1 | 42161]
const sol = (ui: number, usd: number): ChartAsset => ({ chain: 'solana', id: 'SOL', symbol: 'SOL', ui: String(ui), usd })
const memKv = () => {
  const m = new Map<string, string>()
  const kv: KV & { m: Map<string, string>; writes: number } = {
    m,
    writes: 0,
    get: async (k) => m.get(k),
    set: async (k, v) => void (kv.writes++, m.set(k, v))
  }
  return kv
}

describe('holdings', () => {
  it('groups one coin across chains, draws stablecoins and unknown tokens flat, skips spam and unpriced', () => {
    const h = holdingsOf(
      [
        { chain: 'evm', chainId: 1, id: 'native', symbol: 'ETH', ui: '1', usd: 3000 },
        { chain: 'evm', chainId: 42161, id: 'native', symbol: 'ETH', ui: '0.5', usd: 1500 },
        { chain: 'solana', id: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v', symbol: 'USDC', ui: '500', usd: 500 },
        { chain: 'ton', id: 'EQjetton', symbol: 'JET', ui: '10', usd: 20 },
        { chain: 'solana', id: 'Spam111', symbol: 'FREE', ui: '1000', usd: 999, spam: true },
        { chain: 'solana', id: 'NoPrice', symbol: 'NOP', ui: '5' }
      ],
      llama
    )
    expect(h.coins).toEqual([{ key: 'coingecko:ethereum', amount: 1.5, usd: 4500 }])
    expect(h.flat).toBe(520)
    expect(h.total).toBe(5020)
  })

  it('prices a token found by its contract by that contract, even with a stablecoin symbol', () => {
    const h = holdingsOf([{ chain: 'evm', chainId: 42161, id: '0xabc', symbol: 'USDC', ui: '100', usd: 100, byAddress: true }], llama)
    expect(h.coins.map((c) => c.key)).toEqual(['arbitrum:0xabc'])
  })

  it('draws dust and coins past the cap flat', () => {
    const many: ChartAsset[] = Array.from({ length: MAX_COINS + 5 }, (_, i) => ({ chain: 'solana', id: 'Mint' + i, symbol: 'T' + i, ui: '1', usd: 1000 - i }))
    many.push({ chain: 'solana', id: 'Dust', symbol: 'D', ui: '1', usd: 0.01 })
    const h = holdingsOf(many, llama)
    expect(h.coins).toHaveLength(MAX_COINS)
    expect(h.coins.some((c) => c.key === 'solana:Dust')).toBe(false)
    expect(h.flat).toBeCloseTo(h.total - h.coins.reduce((n, c) => n + c.usd, 0), 6)
  })

  it('keeps the same signature for a tiny change in amounts and a new one for a real change', () => {
    const a = holdingsOf([sol(10, 1500)]).sig
    expect(holdingsOf([sol(10.001, 1500.2)]).sig).toBe(a)
    expect(holdingsOf([sol(12, 1800)]).sig).not.toBe(a)
  })
})

describe('estimate', () => {
  it('interpolates prices and holds the ends', () => {
    const pts = [
      { t: 100, p: 1 },
      { t: 200, p: 3 }
    ]
    expect(priceAt(pts, 50)).toBe(1)
    expect(priceAt(pts, 150)).toBe(2)
    expect(priceAt(pts, 250)).toBe(3)
  })

  it('follows each coin relative to its latest price; a coin without history stays at today', () => {
    const h = holdingsOf([sol(10, 1000), { chain: 'evm', chainId: 1, id: 'native', symbol: 'ETH', ui: '1', usd: 1000 }], llama)
    // SOL doubled over the day, ETH has no history
    const hist = {
      'coingecko:solana': [
        { t: NOW - DAY, p: 50 },
        { t: NOW, p: 100 }
      ]
    }
    const e = estimate(h, hist, '1d', NOW)!
    expect(e.t0).toBe(NOW - DAY)
    expect(e.r).toHaveLength(RANGES['1d'].span + 1)
    expect(e.r[0]).toBeCloseTo((500 + 1000) / 2000, 5)
    expect(e.r[e.r.length - 1]).toBe(1)
  })

  it('gives nothing when no coin has a history, and a flat line for stablecoins only', () => {
    expect(estimate(holdingsOf([sol(1, 100)]), {}, '7d', NOW)).toBeNull()
    const flat = estimate(holdingsOf([{ chain: 'tron', id: 'T', symbol: 'USDT', ui: '50', usd: 50 }]), {}, '7d', NOW)!
    expect(new Set(flat.r)).toEqual(new Set([1]))
  })

  it('draws the stored estimate at today’s value and ends at the live total', () => {
    const h = holdingsOf([sol(10, 1000), { chain: 'tron', id: 'T', symbol: 'USDT', ui: '200', usd: 200 }])
    const e = estimate(h, { 'coingecko:solana': [{ t: NOW - DAY, p: 50 }, { t: NOW, p: 100 }] }, '1d', NOW)!
    const l = line(e, h, [], '1d', NOW)
    expect(l.mode).toBe('est')
    expect(l.points[0].v).toBeCloseTo(500 + 200, 6)
    expect(l.points[l.points.length - 1]).toEqual({ t: NOW, v: 1200 })
    // an hour later the same estimate draws the shifted window and still ends at the total
    const later = line(e, holdingsOf([sol(10, 1100), { chain: 'tron', id: 'T', symbol: 'USDT', ui: '200', usd: 200 }]), [], '1d', NOW + 3600)
    expect(later.points[0].t).toBeGreaterThanOrEqual(NOW + 3600 - DAY - e.step / 2)
    expect(later.points[later.points.length - 1]).toEqual({ t: NOW + 3600, v: 1300 })
  })
})

describe('snapshots', () => {
  it('keeps one entry per day, the last reading, rewritten at most every ten minutes', () => {
    let l = addSnapshot([], NOW, 100.004)!
    expect(l).toEqual([[NOW, 100]])
    expect(addSnapshot(l, NOW + 60, 120)).toBeNull()
    l = addSnapshot(l, NOW + 900, 120)!
    expect(l).toEqual([[NOW + 900, 120]])
    l = addSnapshot(l, NOW + DAY, 130)!
    expect(l).toHaveLength(2)
  })

  it('refuses zero, broken totals and a clock that went back', () => {
    expect(addSnapshot([], NOW, 0)).toBeNull()
    expect(addSnapshot([], NOW, NaN)).toBeNull()
    expect(addSnapshot([[NOW, 5]], NOW - DAY, 10)).toBeNull()
  })

  it('stays bounded', () => {
    let l: Snap[] = []
    for (let d = 0; d < 60; d++) l = addSnapshot(l, NOW + d * DAY, 100 + d)!
    expect(l).toHaveLength(SNAP_DAYS)
    expect(l[l.length - 1]).toEqual([NOW + 59 * DAY, 159])
    // a wallet opened after a long break drops what fell out of the window
    expect(addSnapshot(l, NOW + 200 * DAY, 1)).toEqual([[NOW + 200 * DAY, 1]])
  })
})

describe('the line through snapshots', () => {
  // one coin at a steady price, so the estimate is flat at today's value
  const flatPts = (from: number, to: number, v: number, n = 24): Point[] => Array.from({ length: n + 1 }, (_, i) => ({ t: from + ((to - from) * i) / n, v }))

  it('is the estimate alone without snapshots in the range', () => {
    const pts = flatPts(NOW - 7 * DAY, NOW, 1000)
    const l = withSnapshots(pts, [[NOW - 9 * DAY, 400]], '7d')
    expect(l.mode).toBe('est')
    expect(l.points).toBe(pts)
  })

  it('passes through the real totals and keeps the first ratio before the first snapshot', () => {
    // half the coins five days ago: the real total then was half the estimate
    const pts = flatPts(NOW - 7 * DAY, NOW, 1000)
    const l = withSnapshots(pts, [[NOW - 5 * DAY, 500]], '7d')
    expect(l.mode).toBe('mixed')
    expect(l.from).toBe(NOW - 5 * DAY)
    expect(l.points.find((p) => p.t === NOW - 5 * DAY)!.v).toBe(500)
    expect(l.points[0].v).toBeCloseTo(500, 6)
    // halfway from the snapshot to now the ratio is halfway from 0.5 to 1
    const mid = l.points.reduce((best, p) => (Math.abs(p.t - (NOW - 2.5 * DAY)) < Math.abs(best.t - (NOW - 2.5 * DAY)) ? p : best))
    expect(mid.v / 1000).toBeCloseTo(0.5 + 0.5 * ((mid.t - (NOW - 5 * DAY)) / (5 * DAY)), 6)
    expect(l.points[l.points.length - 1]).toEqual({ t: NOW, v: 1000 })
  })

  it('scales the price shape exactly when the coins were the same', () => {
    // 2 SOL held then, 1 SOL now: the estimate is half of the truth all along
    const price = (t: number) => 100 + 50 * Math.sin(t / 50_000)
    const pts = Array.from({ length: 85 }, (_, i) => NOW - 7 * DAY + i * ((7 * DAY) / 84)).map((t) => ({ t, v: price(t) }))
    const s = NOW - 6.5 * DAY
    const l = withSnapshots(pts, [[s, 2 * price(s)]], '7d')
    for (const p of l.points.filter((x) => x.t < s)) expect(p.v).toBeCloseTo(2 * price(p.t), 1)
  })

  it('shifts instead of scaling when the coins now are a different wallet', () => {
    // $20 of a coin now, $10,000 a week ago: scaling the $20 coin by 500 would draw its noise 500 times larger
    const pts = flatPts(NOW - 7 * DAY, NOW, 20)
    pts[1] = { ...pts[1], v: 30 }
    const l = withSnapshots(pts, [[NOW - 6 * DAY, 10_000]], '7d')
    expect(l.points[1].v).toBeCloseTo(30 + 9980, 6)
    expect(l.points[0].v).toBeCloseTo(10_000, 6)
  })

  it('ignores a snapshot taken just now and counts the range as real once snapshots reach its start', () => {
    const pts = flatPts(NOW - 30 * DAY, NOW, 1000)
    expect(withSnapshots(pts, [[NOW - 600, 1]], '30d').mode).toBe('est')
    const daily: Snap[] = Array.from({ length: 30 }, (_, i) => [NOW - (29.5 - i) * DAY, 1000])
    const l = withSnapshots(pts, daily, '30d')
    expect(l.mode).toBe('snap')
    expect(chartNote(l, '30d')).toBe('')
  })

  it('says where the numbers come from', () => {
    expect(chartNote({ points: [], mode: 'est' }, '7d')).toBe('Estimate, transfers not counted')
    expect(chartNote({ points: [], mode: 'mixed', from: NOW }, '7d')).toMatch(/^From snapshots since /)
  })
})

describe('store and requests', () => {
  // like DefiLlama: `span` points from `start`, `period` apart; the price rises a dollar an hour
  const PERIOD: Record<string, number> = { '15m': 900, '2h': 7200, '8h': 28800 }
  const hist = (key: string, start: number, span: number, period: number) => ({ prices: Array.from({ length: span }, (_, i) => ({ timestamp: start + i * period, price: 100 + (start + i * period - 1_700_000_000) / 3600 })), symbol: key })
  let calls: string[] = []
  beforeEach(() => {
    clearPriceHistory()
    resetSnapshotMemo()
    calls = []
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        calls.push(url)
        const m = /chart\/([^?]+)\?start=(\d+)/.exec(url)!
        // like DefiLlama: more than 500 points in one request is refused
        const span = Number(/span=(\d+)/.exec(url)![1])
        if (m[1].split(',').length * span > 500) return new Response(JSON.stringify({ message: 'Requested too many data points' }), { status: 400 })
        const coins = Object.fromEntries(m[1].split(',').map((k) => [k, hist(k, Number(m[2]), span, PERIOD[/period=(\w+)/.exec(url)![1]])]))
        return new Response(JSON.stringify({ coins }), { status: 200 })
      })
    )
  })
  afterEach(() => vi.unstubAllGlobals())

  const assets: ChartAsset[] = [sol(10, 1000), { chain: 'evm', chainId: 1, id: 'native', symbol: 'ETH', ui: '1', usd: 3000 }, { chain: 'solana', id: 'Jup', symbol: 'JUP', ui: '100', usd: 50 }]

  it('asks once for all coins of a range, keeps the histories, then draws from the store', async () => {
    const kv = memKv()
    const now = Math.floor(Date.now() / 1000)
    expect(await cachedChart({ kv, wallet: 'w', range: '1d', assets, llamaOf: llama, now })).toBeNull()
    const l = await freshChart({ kv, wallet: 'w', range: '1d', assets, llamaOf: llama, now })
    expect(calls).toHaveLength(1)
    expect(calls[0]).toContain('coingecko:ethereum')
    expect(calls[0]).toContain('solana:Jup')
    expect(l!.points[l!.points.length - 1].v).toBe(4050)
    expect(l!.points[0].v).toBeLessThan(4050)
    // same coins, inside the TTL: no request, same line
    const again = await freshChart({ kv, wallet: 'w', range: '1d', assets, llamaOf: llama, now: now + 60 })
    expect(calls).toHaveLength(1)
    expect(again!.points[0].v).toBeCloseTo(l!.points[0].v, 0)
    // a new start of the app: the store alone draws it, the same line
    clearPriceHistory()
    const cached = await cachedChart({ kv, wallet: 'w', range: '1d', assets, llamaOf: llama, now: now + 60 })
    expect(cached!.points.length).toBeGreaterThan(10)
    expect(cached!.points[0].v).toBeCloseTo(again!.points[0].v, 1)
    expect(calls).toHaveLength(1)
    // the stored data stays small: two coins of one range, a few hundred numbers
    expect(Object.keys(JSON.parse(kv.m.get(HISTORY_KEY + '1d')!))).toEqual(expect.arrayContaining(['coingecko:ethereum', 'coingecko:solana', 'solana:Jup']))
    expect(kv.m.get(HISTORY_KEY + '1d')!.length).toBeLessThan(12_000)
  })

  it('later asks only for the points after the last one, and draws the whole range from both', async () => {
    const kv = memKv()
    const now = Math.floor(Date.now() / 1000)
    await freshChart({ kv, wallet: 'w', range: '1d', assets, llamaOf: llama, now })
    expect(calls).toHaveLength(1)
    // the app opens again two hours later: the store draws at once, then a short request fills the gap
    clearPriceHistory()
    const later = now + 2 * 3600
    const cached = await cachedChart({ kv, wallet: 'w', range: '1d', assets, llamaOf: llama, now: later })
    expect(cached).not.toBeNull()
    expect(calls).toHaveLength(1)
    const l = await freshChart({ kv, wallet: 'w', range: '1d', assets, llamaOf: llama, now: later })
    expect(calls).toHaveLength(2)
    const span = Number(/span=(\d+)/.exec(calls[1])![1])
    expect(span).toBeLessThanOrEqual(9)
    expect(Number(/start=(\d+)/.exec(calls[1])![1])).toBeGreaterThan(now - stepOf('1d'))
    // both coins in one request, and the line covers the whole day up to the live total
    expect(calls[1]).toContain('coingecko:ethereum')
    expect(calls[1]).toContain('solana:Jup')
    expect(l!.points[0].t).toBeLessThanOrEqual(later - RANGES['1d'].seconds + stepOf('1d'))
    expect(l!.points[l!.points.length - 1]).toEqual({ t: later, v: 4050 })
    // the kept points are those of the range only
    const kept = JSON.parse(kv.m.get(HISTORY_KEY + '1d')!)['coingecko:ethereum'].pts as [number, number][]
    expect(kept[0][0]).toBeGreaterThanOrEqual(later - RANGES['1d'].seconds - stepOf('1d'))
    expect(kept.length).toBeLessThanOrEqual(RANGES['1d'].span + 2)
  })

  it('draws nothing from the store when its histories stop before the last quarter of the range', async () => {
    const kv = memKv()
    const now = Math.floor(Date.now() / 1000)
    await freshChart({ kv, wallet: 'w', range: '1d', assets, llamaOf: llama, now })
    clearPriceHistory()
    expect(await cachedChart({ kv, wallet: 'w', range: '1d', assets, llamaOf: llama, now: now + 5 * 3600 })).not.toBeNull()
    expect(await cachedChart({ kv, wallet: 'w', range: '1d', assets, llamaOf: llama, now: now + 8 * 3600 })).toBeNull()
    // the 30-day chart of the same coins is its own store
    expect(await cachedChart({ kv, wallet: 'w', range: '30d', assets, llamaOf: llama, now })).toBeNull()
  })

  it('keeps the older points when a later request fails', async () => {
    const kv = memKv()
    const now = Math.floor(Date.now() / 1000)
    const l = await freshChart({ kv, wallet: 'w', range: '7d', assets, llamaOf: llama, now })
    vi.stubGlobal('fetch', vi.fn(async () => (calls.push('x'), new Response('down', { status: 503 }))))
    const later = await freshChart({ kv, wallet: 'w', range: '7d', assets, llamaOf: llama, now: now + 3 * 3600 })
    expect(calls).toEqual([expect.stringContaining('chart/'), 'x'])
    expect(later).not.toBeNull()
    expect(later!.points.length).toBeGreaterThan(l!.points.length / 2)
  })

  it('reuses the fetched prices when the amounts change, and fetches only the new coin', async () => {
    const kv = memKv()
    await freshChart({ kv, wallet: 'w', range: '7d', assets, llamaOf: llama })
    await freshChart({ kv, wallet: 'w', range: '7d', assets: [...assets.slice(1), sol(20, 2000)], llamaOf: llama })
    expect(calls).toHaveLength(1)
    await freshChart({ kv, wallet: 'w', range: '7d', assets: [...assets, { chain: 'solana', id: 'Bonk', symbol: 'BONK', ui: '1', usd: 400 }], llamaOf: llama })
    expect(calls).toHaveLength(2)
    expect(calls[1]).toMatch(/chart\/solana:Bonk\?/)
  })

  it('falls back to the stored estimate when the network fails, and to nothing without one', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        calls.push('x')
        return new Response('down', { status: 503 })
      })
    )
    const kv = memKv()
    expect(await freshChart({ kv, wallet: 'w', range: '30d', assets, llamaOf: llama })).toBeNull()
    expect(calls).toHaveLength(1)
    // a failed coin is not asked again at once
    expect(await freshChart({ kv, wallet: 'w', range: '30d', assets, llamaOf: llama })).toBeNull()
    expect(calls).toHaveLength(1)
  })

  it('splits many coins so no request asks DefiLlama for more than 500 points', async () => {
    const kv = memKv()
    const many: ChartAsset[] = ['BTC', 'ETH', 'SOL', 'BNB', 'TON', 'POL', 'TRX'].map((symbol, i) => ({ chain: 'bitcoin', id: symbol, symbol, ui: '1', usd: 100 + i }))
    for (const range of ['1d', '7d', '30d'] as const) {
      calls = []
      const l = await freshChart({ kv, wallet: 'many', range, assets: many })
      expect(l).not.toBeNull()
      expect(calls.length).toBeGreaterThan(1)
      for (const c of calls) expect(/chart\/([^?]+)/.exec(c)![1].split(',').length * RANGES[range].span).toBeLessThanOrEqual(500)
    }
  })

  it('draws stablecoins flat without any request', async () => {
    const kv = memKv()
    const l = await freshChart({ kv, wallet: 'w', range: '7d', assets: [{ chain: 'tron', id: 'T', symbol: 'USDT', ui: '80', usd: 80 }] })
    expect(calls).toHaveLength(0)
    expect(new Set(l!.points.map((p) => p.v))).toEqual(new Set([80]))
  })

  it('records the real total at most once per ten minutes and bends the line through it', async () => {
    const kv = memKv()
    const now = Math.floor(Date.now() / 1000)
    expect(await recordTotal(kv, 'w', 2025, now - 3 * 3600)).toBe(true)
    expect(await recordTotal(kv, 'w', 2030, now - 3 * 3600 + 30)).toBe(false)
    expect(kv.writes).toBe(1)
    expect(await recordTotal(kv, 'w', 0, now)).toBe(false)
    const l = await freshChart({ kv, wallet: 'w', range: '1d', assets, llamaOf: llama, now })
    expect(l!.mode).toBe('mixed')
    expect(l!.points.find((p) => p.t === now - 3 * 3600)?.v).toBe(2025)
    // other wallets do not see it
    const other = await freshChart({ kv, wallet: 'v', range: '1d', assets, llamaOf: llama, now })
    expect(other!.mode).toBe('est')
    expect(JSON.parse(kv.m.get(SNAPS_KEY)!)).toEqual({ w: [[now - 3 * 3600, 2025]] })
  })

  it('names a wallet by a short hash of its addresses', () => {
    expect(walletId(['So1ana', undefined, '0xabc'])).toBe(walletId(['So1ana', '0xabc']))
    expect(walletId(['So1ana'])).not.toBe(walletId(['0xabc']))
    expect(walletId(['So1ana', '0xabc'])).not.toContain('abc')
  })
})
