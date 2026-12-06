// The trading window's pure parts (core/hyperliquid/chart.ts and the book / trades parsers): the candle viewport under
// pan and pinch and when it asks for older candles, price and time ticks, the SVG paths, MA / EMA, order book grouping,
// the funding countdown, live PnL / ROE, the 24h range, and l2Book / trades recorded read-only from api.hyperliquid.xyz
// (/info and the socket; the trades' `users` and hashes were stripped before saving). No network.
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import {
  bookView,
  candlePaths,
  clampView,
  closeAllAction,
  countdown,
  dayRange,
  ema,
  followAppend,
  groupLevels,
  indexAt,
  isInterval,
  linePath,
  livePnl,
  matches,
  mergeOlder,
  mergeTrades,
  needOlder,
  nextFunding,
  niceStep,
  panView,
  parseBook,
  parseCandles,
  parseMarkets,
  parseTrades,
  priceRange,
  priceTicks,
  slotX,
  sma,
  START_VIEW,
  tickOptions,
  timeTicks,
  VIEW,
  visibleRange,
  volumePaths,
  zoomView,
  type Candle,
  type Market
} from '../src/hyperliquid'

const dir = resolve(dirname(fileURLToPath(import.meta.url)), 'vectors/hyperliquid')
const rec = (f: string) => JSON.parse(readFileSync(resolve(dir, f), 'utf8'))
const candle = (t: number, o: number, c: number, v = 1): Candle => ({ t, o, h: Math.max(o, c) + 1, l: Math.min(o, c) - 1, c, v })

describe('candle viewport', () => {
  const total = 500
  it('starts on the latest candle with a little room on the right', () => {
    const r = visibleRange(START_VIEW, total)
    expect(r.to).toBe(total)
    expect(r.from).toBe(total - START_VIEW.count - START_VIEW.right)
    expect(clampView(START_VIEW, total)).toEqual(START_VIEW)
  })
  it('a drag to the right shows the past, by the candles it covers', () => {
    const v = { right: 0, count: 100 }
    const w = 400 // 4 px a candle
    expect(panView(v, 40, w, total).right).toBe(10)
    expect(panView(v, -40, w, total).right).toBe(-10) // the latest candle can be dragged towards the middle
    expect(panView(v, -400, w, total).right).toBe(-70) // empty space on the right: at most 70% of the width
    expect(panView(v, 1e6, w, total).right).toBe(total - VIEW.keep) // never past the oldest: 10 stay in sight
  })
  it('a pinch keeps the candle under the fingers and stays within 20–200', () => {
    const v = { right: 50, count: 100 }
    const w = 400
    const under = (x: View0) => {
      const r = visibleRange(x, total)
      return r.first + 0.25 * x.count
    }
    type View0 = typeof v
    const z = zoomView(v, 2, 0.25, total)
    expect(z.count).toBe(50)
    expect(under(z)).toBeCloseTo(under(v), 9)
    expect(indexAt(0.25 * w, visibleRange(z, total).first, w / z.count)).toBe(indexAt(0.25 * w, visibleRange(v, total).first, w / v.count))
    expect(zoomView(v, 100, 0.5, total).count).toBe(VIEW.min)
    expect(zoomView(v, 0.01, 0.5, total).count).toBe(VIEW.max)
    expect(zoomView(v, 0, 0.5, total)).toBe(v)
  })
  it('asks for older candles near the left edge, not before', () => {
    expect(needOlder({ right: 0, count: 80 }, 300)).toBe(false)
    expect(needOlder({ right: 200, count: 80 }, 300)).toBe(true) // 20 left beyond the edge
    expect(needOlder({ right: 0, count: 80 }, 0)).toBe(false)
  })
  it('older candles in front keep the view (it counts from the right); new ones move it only when looking back', () => {
    const v = { right: 30, count: 80 }
    const list = [candle(3, 1, 2), candle(4, 2, 3)]
    expect(mergeOlder(list, [candle(1, 1, 1), candle(2, 1, 1), candle(3, 9, 9)]).map((c) => c.t)).toEqual([1, 2, 3, 4])
    expect(mergeOlder(list, [])).toBe(list)
    expect(followAppend(v, 1)).toEqual({ right: 31, count: 80 })
    expect(followAppend({ right: 0, count: 80 }, 1)).toEqual({ right: 0, count: 80 })
  })
  it('slots and x agree', () => {
    const first = 10.5
    const step = 6
    for (const i of [11, 20, 33]) expect(indexAt(slotX(i, first, step), first, step)).toBe(i)
  })
})

describe('scales and paths', () => {
  it('round price ticks inside the range', () => {
    expect(niceStep(1000, 5)).toBe(200)
    expect(niceStep(0.37, 5)).toBe(0.1)
    expect(priceTicks(60123, 60987, 4)).toEqual([60250, 60500, 60750])
    expect(priceTicks(0.0123, 0.0189, 3)).toEqual([0.0125, 0.015, 0.0175])
  })
  it('time ticks every k-th candle', () => {
    expect(timeTicks(0, 100, 80, 4)).toEqual([0, 24, 48, 72, 96])
    expect(timeTicks(5, 30, 20, 4)).toEqual([6, 12, 18, 24])
  })
  it('price range of the visible candles, padded', () => {
    const list = [candle(1, 10, 20), candle(2, 100, 200), candle(3, 20, 30)]
    const r = priceRange(list, 0, 1, 0)
    expect(r).toEqual({ lo: 9, hi: 21 })
    expect(priceRange(list, 5, 9)).toEqual({ lo: 0, hi: 1 })
  })
  it('four candle paths, two volume paths, gaps in lines', () => {
    const list = [candle(1, 10, 20, 5), candle(2, 20, 10, 10)]
    const y = (v: number) => 100 - v
    const p = candlePaths(list, 0, 2, 0, 10, y)
    expect(p.upWick).toBe('M5 79V91')
    expect(p.upBody).toBe('M1.7 80h6.6v10h-6.6Z')
    expect(p.downWick).toBe('M15 79V91')
    const v = volumePaths(list, 0, 2, 0, 10, 50, 20)
    expect(v.max).toBe(10)
    expect(v.down).toBe('M11.7 30h6.6v20h-6.6Z')
    expect(v.up).toBe('M1.7 40h6.6v10h-6.6Z')
    expect(linePath([undefined, 1, 2, undefined, 3], 0, 5, 0, 10, y)).toBe('M15 99L25 98M45 97')
  })
})

describe('MA / EMA', () => {
  it('SMA', () => {
    expect(sma([1, 2, 3, 4, 5], 3)).toEqual([undefined, undefined, 2, 3, 4])
    expect(sma([1, 2], 3)).toEqual([undefined, undefined])
  })
  it('EMA seeded with the SMA, k = 2 / (n + 1)', () => {
    const e = ema([1, 2, 3, 4, 5], 3)
    expect(e.slice(0, 2)).toEqual([undefined, undefined])
    expect(e[2]).toBe(2)
    expect(e[3]).toBe(3) // 4 × 0.5 + 2 × 0.5
    expect(e[4]).toBe(4)
    expect(ema([1, 2], 3)).toEqual([undefined, undefined])
  })
  it('on recorded candles: MA7 of the last candle is the mean of the last 7 closes', () => {
    const c = parseCandles(rec('candles-btc-1h.json'))
    const closes = c.map((x) => x.c)
    const m = sma(closes, 7)
    const last7 = closes.slice(-7).reduce((a, b) => a + b, 0) / 7
    expect(m.at(-1)).toBeCloseTo(last7, 9)
    expect(ema(closes, 7).at(-1)).toBeGreaterThan(Math.min(...closes.slice(-20)))
  })
})

describe('order book', () => {
  it('l2Book from /info, recorded: bids down, asks up, no crossing', () => {
    const b = parseBook(rec('l2book-btc.json'))
    expect(b.coin).toBe('BTC')
    expect(b.bids.length).toBeGreaterThan(10)
    expect(b.asks.length).toBeGreaterThan(10)
    expect(b.bids.every((l, i) => i === 0 || l.px < b.bids[i - 1].px)).toBe(true)
    expect(b.asks.every((l, i) => i === 0 || l.px > b.asks[i - 1].px)).toBe(true)
    expect(b.bids[0].px).toBeLessThan(b.asks[0].px)
  })
  it('the socket l2Book has the same shape', () => {
    const m = rec('ws-l2book-btc.json')
    expect(matches({ type: 'l2Book', coin: 'BTC' }, m)).toBe(true)
    expect(matches({ type: 'l2Book', coin: 'ETH' }, m)).toBe(false)
    const b = parseBook(m.data)
    expect(b.bids[0].px).toBeLessThan(b.asks[0].px)
  })
  it('rows with running totals and the spread', () => {
    const v = bookView({ bids: [{ px: 99, sz: 1, n: 1 }, { px: 98, sz: 2, n: 1 }], asks: [{ px: 101, sz: 3, n: 2 }, { px: 102, sz: 1, n: 1 }] }, 12)
    expect(v.bids.map((r) => r.total)).toEqual([1, 3])
    expect(v.asks.map((r) => r.total)).toEqual([3, 4])
    expect(v.spread).toBe(2)
    expect(v.mid).toBe(100)
    expect(v.spreadPct).toBeCloseTo(0.02, 12)
    expect(v.max).toBe(4)
  })
  it('grouping by a tick never shows a better price than there is', () => {
    expect(groupLevels([{ px: 60263, sz: 1, n: 1 }, { px: 60261, sz: 2, n: 3 }, { px: 60249, sz: 1, n: 1 }], 10, 'bid')).toEqual([
      { px: 60260, sz: 3, n: 4 },
      { px: 60240, sz: 1, n: 1 }
    ])
    expect(groupLevels([{ px: 60263, sz: 1, n: 1 }, { px: 60268, sz: 2, n: 1 }, { px: 60270, sz: 1, n: 1 }], 10, 'ask')).toEqual([{ px: 60270, sz: 4, n: 3 }])
    expect(groupLevels([{ px: 0.123, sz: 1, n: 1 }], 0, 'bid')).toEqual([{ px: 0.123, sz: 1, n: 1 }])
    const b = parseBook(rec('l2book-btc.json'))
    const v = bookView(b, 12, 10)
    expect(v.bids.every((r) => r.px % 10 === 0)).toBe(true)
    expect(v.bids[0].px).toBeLessThanOrEqual(b.bids[0].px)
    expect(v.asks[0].px).toBeGreaterThanOrEqual(b.asks[0].px)
    expect(v.bids.length).toBeLessThanOrEqual(12)
  })
  it('grouping steps from the price', () => {
    expect(tickOptions(60250)).toEqual([1, 10, 100])
    expect(tickOptions(3.1234)).toEqual([0.0001, 0.001, 0.01])
  })
})

describe('trades', () => {
  it('socket trades, recorded: newest first, side of the taker, no addresses kept', () => {
    const msgs: any[] = rec('ws-trades-btc.json')
    expect(matches({ type: 'trades', coin: 'BTC' }, msgs[0])).toBe(true)
    expect(matches({ type: 'trades', coin: 'ETH' }, msgs[0])).toBe(false)
    let list = parseTrades(msgs[0].data)
    expect(list.length).toBeGreaterThan(0)
    expect(list.every((t, i) => i === 0 || t.time <= list[i - 1].time)).toBe(true)
    expect(Object.keys(list[0]).sort()).toEqual(['coin', 'isBuy', 'px', 'sz', 'tid', 'time'])
    for (const m of msgs.slice(1)) list = mergeTrades(list, parseTrades(m.data), 60)
    expect(new Set(list.map((t) => `${t.tid}:${t.px}:${t.sz}:${t.time}`)).size).toBe(list.length)
    expect(mergeTrades(list, parseTrades(msgs[0].data), 60).length).toBe(list.length) // the same prints again: nothing new
    expect(mergeTrades(list, list, 3).length).toBe(3)
  })
})

describe('header and positions', () => {
  it('funding every hour on the hour, counted down', () => {
    const at = Date.UTC(2026, 0, 1, 10, 59, 30)
    expect(nextFunding(at)).toBe(Date.UTC(2026, 0, 1, 11))
    expect(nextFunding(Date.UTC(2026, 0, 1, 11))).toBe(Date.UTC(2026, 0, 1, 12))
    expect(countdown(nextFunding(at) - at)).toBe('00:30')
    expect(countdown(59 * 60_000 + 5000)).toBe('59:05')
    expect(countdown(3_600_000 + 61_000)).toBe('1:01:01')
    expect(countdown(-5)).toBe('00:00')
  })
  it('live PnL and ROE from the mark (Hyperliquid returnOnEquity)', () => {
    const p = { szi: -0.2, entryPx: 3000, leverage: { type: 'isolated' as const, value: 10 }, unrealizedPnl: 12.5, returnOnEquity: 0.2083 }
    expect(livePnl(p, 2937.5)).toEqual({ upnl: 12.5, roe: 12.5 / 60 })
    expect(livePnl(p)).toEqual({ upnl: 12.5, roe: 0.2083 })
    expect(livePnl({ ...p, szi: 1 }, 3300).roe).toBeCloseTo(1, 12)
  })
  it('24h range from candles and the last price', () => {
    const H = 3_600_000
    const now = 100 * H
    const list = [candle(70 * H, 5, 6), candle(80 * H, 10, 20), candle(99 * H, 20, 15)]
    expect(dayRange(list, now, H)).toEqual({ high: 21, low: 9 })
    expect(dayRange(list, now, H, 30)).toEqual({ high: 30, low: 9 })
    expect(dayRange([], now, H)).toEqual({})
  })
  it('open interest and oracle price from metaAndAssetCtxs', () => {
    const btc = parseMarkets(rec('meta-and-ctxs.json')).find((x) => x.name === 'BTC')!
    expect(btc.openInterest).toBeGreaterThan(0)
    expect(btc.oraclePx).toBeGreaterThan(1000)
  })
  it('the intervals of the timeframe row', () => {
    for (const i of ['1m', '5m', '15m', '1h', '4h', '1d', '1w']) expect(isInterval(i)).toBe(true)
    expect(isInterval('toString')).toBe(false)
    expect(isInterval('2h')).toBe(false)
  })
  it('"Close all": one reduce-only IOC per position in one action', () => {
    const ms: Market[] = [
      { name: 'BTC', asset: 0, szDecimals: 5, maxLeverage: 40, markPx: 60000, midPx: 60000 },
      { name: 'ETH', asset: 1, szDecimals: 4, maxLeverage: 25, markPx: 3000, midPx: 3000 }
    ]
    const a = closeAllAction(ms, [
      { coin: 'BTC', szi: 0.01 },
      { coin: 'ETH', szi: -0.5 },
      { coin: 'NOPE', szi: 1 }
    ])!
    expect(a.grouping).toBe('na')
    expect(a.orders).toEqual([
      { a: 0, b: false, p: '57000', s: '0.01', r: true, t: { limit: { tif: 'Ioc' } } },
      { a: 1, b: true, p: '3150', s: '0.5', r: true, t: { limit: { tif: 'Ioc' } } }
    ])
    expect(closeAllAction(ms, [])).toBeNull()
  })
})
