// Hyperliquid's read side: POST https://api.hyperliquid.xyz/info and the parsers of its answers, all read-only.
// Request and response shapes: https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api/info-endpoint and
// .../info-endpoint/perpetuals (metaAndAssetCtxs, clearinghouseState, frontendOpenOrders, userFills, candleSnapshot,
// userFees, activeAssetData, extraAgents). Recorded answers: tests/vectors/hyperliquid.
import type { Market } from './wire'

export const HL_API = 'https://api.hyperliquid.xyz'
export const HL_WS = 'wss://api.hyperliquid.xyz/ws'

const num = (x: unknown) => {
  const n = Number(x)
  return Number.isFinite(n) ? n : 0
}
const opt = (x: unknown) => (x === null || x === undefined || x === '' ? undefined : num(x))

export async function hlInfo<T = unknown>(body: Record<string, unknown>, o: { fetch?: typeof fetch; signal?: AbortSignal } = {}): Promise<T> {
  const f = o.fetch || fetch
  const r = await f(`${HL_API}/info`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: o.signal })
  if (!r.ok) throw new Error(`Hyperliquid did not respond (${r.status})`)
  return (await r.json()) as T
}

/* ---------------- markets ---------------- */
export interface MarketRow extends Market {
  /** 24h change, fraction (0.012 = +1.2%) */
  change24h?: number
  /** open interest in coins (× markPx for dollars) */
  openInterest?: number
  oraclePx?: number
}
/** metaAndAssetCtxs → the perps that trade (delisted ones left out), in the exchange's order. */
export function parseMarkets(r: any): MarketRow[] {
  const universe: any[] = r?.[0]?.universe || []
  const ctxs: any[] = r?.[1] || []
  const out: MarketRow[] = []
  universe.forEach((u, asset) => {
    if (!u || u.isDelisted || typeof u.name !== 'string') return
    const c = ctxs[asset] || {}
    const markPx = num(c.markPx)
    const prev = opt(c.prevDayPx)
    out.push({
      name: u.name,
      asset,
      szDecimals: num(u.szDecimals),
      maxLeverage: num(u.maxLeverage) || 1,
      onlyIsolated: !!u.onlyIsolated || u.marginMode === 'strictIsolated' || u.marginMode === 'noCross',
      markPx,
      midPx: opt(c.midPx),
      prevDayPx: prev,
      funding: opt(c.funding),
      dayNtlVlm: opt(c.dayNtlVlm),
      change24h: prev ? markPx / prev - 1 : undefined,
      openInterest: opt(c.openInterest),
      oraclePx: opt(c.oraclePx)
    })
  })
  return out
}
export const loadMarkets = (o?: { fetch?: typeof fetch }) => hlInfo({ type: 'metaAndAssetCtxs' }, o).then(parseMarkets)

/** activeAssetCtx over the socket (or one row of metaAndAssetCtxs): the live numbers of one market. */
export function parseCtx(c: any): Pick<MarketRow, 'markPx' | 'midPx' | 'prevDayPx' | 'funding' | 'dayNtlVlm' | 'change24h' | 'openInterest' | 'oraclePx'> {
  const markPx = num(c?.markPx)
  const prev = opt(c?.prevDayPx)
  return { markPx, midPx: opt(c?.midPx), prevDayPx: prev, funding: opt(c?.funding), dayNtlVlm: opt(c?.dayNtlVlm), change24h: prev ? markPx / prev - 1 : undefined, openInterest: opt(c?.openInterest), oraclePx: opt(c?.oraclePx) }
}

/* ---------------- account ---------------- */
export interface HlPosition {
  coin: string
  /** signed size: long > 0 */
  szi: number
  entryPx: number
  positionValue: number
  unrealizedPnl: number
  returnOnEquity: number
  liquidationPx: number | null
  marginUsed: number
  leverage: { type: 'cross' | 'isolated'; value: number }
  maxLeverage: number
}
export interface HlAccount {
  accountValue: number
  withdrawable: number
  marginUsed: number
  maintenanceUsed: number
  positions: HlPosition[]
  /** sum of the positions' unrealised PnL */
  upnl: number
  time: number
}
export function parseAccount(r: any): HlAccount {
  const ms = r?.marginSummary || {}
  const positions: HlPosition[] = (r?.assetPositions || [])
    .map((x: any) => x?.position)
    .filter((p: any) => p && num(p.szi) !== 0)
    .map((p: any) => ({
      coin: String(p.coin),
      szi: num(p.szi),
      entryPx: num(p.entryPx),
      positionValue: num(p.positionValue),
      unrealizedPnl: num(p.unrealizedPnl),
      returnOnEquity: num(p.returnOnEquity),
      liquidationPx: opt(p.liquidationPx) ?? null,
      marginUsed: num(p.marginUsed),
      leverage: { type: p.leverage?.type === 'isolated' ? 'isolated' : 'cross', value: num(p.leverage?.value) || 1 },
      maxLeverage: num(p.maxLeverage) || 1
    }))
  return {
    accountValue: num(ms.accountValue),
    withdrawable: num(r?.withdrawable),
    marginUsed: num(ms.totalMarginUsed),
    maintenanceUsed: num(r?.crossMaintenanceMarginUsed),
    positions,
    upnl: positions.reduce((n, p) => n + p.unrealizedPnl, 0),
    time: num(r?.time)
  }
}
export const loadAccount = (user: string, o?: { fetch?: typeof fetch }) => hlInfo({ type: 'clearinghouseState', user }, o).then(parseAccount)

export interface HlOrder {
  coin: string
  oid: number
  isBuy: boolean
  limitPx: number
  sz: number
  origSz: number
  timestamp: number
  /** "Limit", "Stop Market", "Take Profit Market"… */
  orderType: string
  triggerPx?: number
  isTrigger: boolean
  reduceOnly: boolean
  /** a TP/SL of the whole position */
  isPositionTpsl: boolean
  tpsl?: 'tp' | 'sl'
}
export function parseOrders(r: any): HlOrder[] {
  return (Array.isArray(r) ? r : r?.orders || []).map((o: any) => {
    const type = String(o.orderType || 'Limit')
    return {
      coin: String(o.coin),
      oid: num(o.oid),
      isBuy: o.side === 'B',
      limitPx: num(o.limitPx),
      sz: num(o.sz),
      origSz: num(o.origSz ?? o.sz),
      timestamp: num(o.timestamp),
      orderType: type,
      triggerPx: opt(o.triggerPx) || undefined,
      isTrigger: !!o.isTrigger,
      reduceOnly: !!o.reduceOnly,
      isPositionTpsl: !!o.isPositionTpsl,
      tpsl: /take profit/i.test(type) ? 'tp' : /stop/i.test(type) ? 'sl' : undefined
    }
  })
}
export const loadOrders = (user: string, o?: { fetch?: typeof fetch }) => hlInfo({ type: 'frontendOpenOrders', user }, o).then(parseOrders)

export interface HlFill {
  coin: string
  px: number
  sz: number
  isBuy: boolean
  time: number
  /** "Open Long", "Close Short"… */
  dir: string
  closedPnl: number
  fee: number
  hash: string
  tid: number
}
/** userFills: perp fills only (spot fills are "@123" coins or have no direction), newest first. */
export function parseFills(r: any): HlFill[] {
  const list: any[] = Array.isArray(r) ? r : r?.fills || []
  return list
    .filter((f) => f && typeof f.coin === 'string' && !f.coin.startsWith('@') && /long|short/i.test(String(f.dir)))
    .map((f) => ({ coin: f.coin, px: num(f.px), sz: num(f.sz), isBuy: f.side === 'B', time: num(f.time), dir: String(f.dir), closedPnl: num(f.closedPnl), fee: num(f.fee), hash: String(f.hash), tid: num(f.tid) }))
    .sort((a, b) => b.time - a.time)
}
export const loadFills = (user: string, o?: { fetch?: typeof fetch }) => hlInfo({ type: 'userFills', user }, o).then(parseFills)

/** userFees: the account's own taker and maker rates (base tier 0.045% / 0.015%). */
export function parseFees(r: any): { takerRate: number; makerRate: number } {
  return { takerRate: opt(r?.userCrossRate) ?? 0.00045, makerRate: opt(r?.userAddRate) ?? 0.00015 }
}
export const loadFees = (user: string, o?: { fetch?: typeof fetch }) => hlInfo({ type: 'userFees', user }, o).then(parseFees)

/** activeAssetData: the leverage set for this market and what can back a buy / a sell. */
export function parseAssetData(r: any): { leverage: { type: 'cross' | 'isolated'; value: number }; availableBuy: number; availableSell: number } {
  const a = r?.availableToTrade || []
  return { leverage: { type: r?.leverage?.type === 'isolated' ? 'isolated' : 'cross', value: num(r?.leverage?.value) || 1 }, availableBuy: num(a[0]), availableSell: num(a[1]) }
}
export const loadAssetData = (user: string, coin: string, o?: { fetch?: typeof fetch }) => hlInfo({ type: 'activeAssetData', user, coin }, o).then(parseAssetData)

/** extraAgents: the account's named API wallets (lower-cased addresses). */
export function parseAgents(r: any): { name: string; address: string; validUntil?: number }[] {
  return (Array.isArray(r) ? r : []).map((x: any) => ({ name: String(x?.name || ''), address: String(x?.address || '').toLowerCase(), validUntil: opt(x?.validUntil) }))
}
export const loadAgents = (user: string, o?: { fetch?: typeof fetch }) => hlInfo({ type: 'extraAgents', user }, o).then(parseAgents)

/* ---------------- candles ---------------- */
// candleSnapshot intervals (docs: "1m", "3m", "5m", "15m", "30m", "1h", "2h", "4h", "8h", "12h", "1d", "3d", "1w", "1M");
// it answers at most 5000 candles, the most recent ones of the asked range.
export type Interval = '1m' | '5m' | '15m' | '1h' | '4h' | '1d' | '1w'
export const INTERVAL_MS: Record<Interval, number> = { '1m': 60_000, '5m': 5 * 60_000, '15m': 15 * 60_000, '1h': 3_600_000, '4h': 4 * 3_600_000, '1d': 86_400_000, '1w': 7 * 86_400_000 }
export const isInterval = (x: unknown): x is Interval => typeof x === 'string' && Object.prototype.hasOwnProperty.call(INTERVAL_MS, x)
export interface Candle {
  t: number
  o: number
  h: number
  l: number
  c: number
  v: number
}
export const parseCandle = (c: any): Candle => ({ t: num(c.t), o: num(c.o), h: num(c.h), l: num(c.l), c: num(c.c), v: num(c.v) })
export const parseCandles = (r: any): Candle[] => (Array.isArray(r) ? r.map(parseCandle).filter((c) => c.t > 0 && c.c > 0).sort((a, b) => a.t - b.t) : [])
/** `count` candles of `coin` ending at `end` (now by default): the first page, and older pages as the chart pans left. */
export function loadCandles(coin: string, interval: Interval, count = 60, o?: { fetch?: typeof fetch; now?: number; end?: number }) {
  const end = o?.end ?? o?.now ?? Date.now()
  return hlInfo({ type: 'candleSnapshot', req: { coin, interval, startTime: end - INTERVAL_MS[interval] * count, endTime: end } }, o).then(parseCandles)
}
/** The page of candles that ends just before `oldest` (the open time of the first candle held). */
export const loadOlderCandles = (coin: string, interval: Interval, oldest: number, count = 300, o?: { fetch?: typeof fetch }) => loadCandles(coin, interval, count, { ...o, end: oldest - 1 })
/** A candle from the socket: replaces the last one with the same open time, or adds a newer one. */
export function mergeCandle(list: Candle[], c: Candle, keep = 5000): Candle[] {
  if (!list.length) return [c]
  const last = list[list.length - 1]
  if (c.t === last.t) return [...list.slice(0, -1), c]
  if (c.t > last.t) return [...list, c].slice(-keep)
  return list
}
/** An older page in front of what is held: only the candles older than the first held one. */
export function mergeOlder(list: Candle[], older: Candle[]): Candle[] {
  if (!list.length) return older
  const first = list[0].t
  const add = older.filter((c) => c.t < first)
  return add.length ? [...add, ...list] : list
}

/* ---------------- order book and trades ---------------- */
export interface BookLevel {
  px: number
  sz: number
  /** orders at this price */
  n: number
}
export interface Book {
  coin: string
  time: number
  /** best (highest) first */
  bids: BookLevel[]
  /** best (lowest) first */
  asks: BookLevel[]
}
/** l2Book (the /info answer and the socket's data have one shape): levels[0] bids, levels[1] asks, best first. */
export function parseBook(r: any): Book {
  const lv = (x: any): BookLevel[] => (Array.isArray(x) ? x.map((l: any) => ({ px: num(l?.px), sz: num(l?.sz), n: num(l?.n) })).filter((l) => l.px > 0 && l.sz > 0) : [])
  return { coin: String(r?.coin || ''), time: num(r?.time), bids: lv(r?.levels?.[0]).sort((a, b) => b.px - a.px), asks: lv(r?.levels?.[1]).sort((a, b) => a.px - b.px) }
}
export const loadBook = (coin: string, o?: { fetch?: typeof fetch }) => hlInfo({ type: 'l2Book', coin }, o).then(parseBook)

export interface HlTrade {
  coin: string
  px: number
  sz: number
  /** the taker bought */
  isBuy: boolean
  time: number
  tid: number
}
/** The socket's trades: the market's prints without who traded (the `users` pair is never read). Newest first. */
export function parseTrades(d: any): HlTrade[] {
  return (Array.isArray(d) ? d : [])
    .filter((t) => t && typeof t.coin === 'string')
    .map((t) => ({ coin: t.coin as string, px: num(t.px), sz: num(t.sz), isBuy: t.side === 'B', time: num(t.time), tid: num(t.tid) }))
    .filter((t) => t.px > 0)
    .sort((a, b) => b.time - a.time)
}
/** New prints in front of the held ones, each once, newest first, at most `keep`. */
export function mergeTrades(list: HlTrade[], add: HlTrade[], keep = 60): HlTrade[] {
  if (!add.length) return list
  const id = (t: HlTrade) => `${t.tid}:${t.px}:${t.sz}:${t.time}`
  const seen = new Set(add.map(id))
  return [...add, ...list.filter((t) => !seen.has(id(t)))].sort((a, b) => b.time - a.time).slice(0, keep)
}
