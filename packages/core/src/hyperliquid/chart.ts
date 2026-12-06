// The numbers behind the trading window's chart, order book and header, kept pure so they are tested without a phone:
// the candle viewport (pan, pinch zoom, when to load older candles), price and time ticks, the SVG paths of candles,
// volume and indicator lines, MA / EMA, order book grouping with depth, the funding countdown (Hyperliquid pays
// funding every hour on the hour: docs trading/funding), the live PnL / ROE of a position and the 24h range.
import type { Book, BookLevel, Candle, HlPosition } from './info'

const clamp = (x: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, x))

/* ---------------- viewport ---------------- */
/**
 * What the chart shows: `count` candle slots across the width (fractional while pinching) and `right`, how many
 * candles lie past the right edge (0: the latest candle touches it; negative: empty slots after it).
 */
export interface View {
  right: number
  count: number
}
export const VIEW = { min: 20, max: 200, start: 70, gap: 8, keep: 10 }
export const START_VIEW: View = { right: -3, count: VIEW.start }

/** Keeps the view sane: 20–200 slots, empty space on the right up to 70% of the width (dragging the latest candle
 *  towards the middle, as on an exchange), at least 10 candles (or all) in sight. */
export function clampView(v: View, total: number): View {
  const count = clamp(Number.isFinite(v.count) ? v.count : VIEW.start, VIEW.min, VIEW.max)
  const minRight = -Math.max(VIEW.gap, Math.round(count * 0.7))
  const maxRight = Math.max(minRight, total - Math.min(VIEW.keep, total))
  const right = clamp(Number.isFinite(v.right) ? v.right : 0, minRight, maxRight)
  return { right, count }
}
/** The fractional index at the left edge, and the candles to draw: [from, to). */
export function visibleRange(v: View, total: number): { first: number; from: number; to: number } {
  const first = total - v.right - v.count
  return { first, from: Math.max(0, Math.floor(first)), to: Math.min(total, Math.ceil(first + v.count)) }
}
/** The centre x of slot `i` and the slot under `x`. */
export const slotX = (i: number, first: number, step: number) => (i - first) * step + step / 2
export const indexAt = (x: number, first: number, step: number) => Math.floor(first + x / step)
/** A drag by `dx` pixels: to the right shows the past. */
export const panView = (v: View, dx: number, width: number, total: number): View => clampView({ right: v.right + (dx * v.count) / Math.max(1, width), count: v.count }, total)
/** A pinch by `scale` (>1 spreads the fingers: fewer, wider candles) around `focus`, a fraction of the width. */
export function zoomView(v: View, scale: number, focus: number, total: number): View {
  if (!(scale > 0)) return v
  const count = clamp(v.count / scale, VIEW.min, VIEW.max)
  // the candle under the fingers stays under them
  return clampView({ right: v.right + (v.count - count) * (1 - clamp(focus, 0, 1)), count }, total)
}
/** Older candles are wanted when fewer than `margin` are left beyond the left edge. */
export const needOlder = (v: View, total: number, margin = 40) => total > 0 && total - v.right - v.count < margin
/** New candles at the end: a view following the latest stays on it, one looking at the past stays where it is. */
export const followAppend = (v: View, added: number): View => (added > 0 && v.right > 0.5 ? { ...v, right: v.right + added } : v)

/* ---------------- scales and ticks ---------------- */
/** The price range of the candles in [from, to), padded a little so wicks do not touch the edges. */
export function priceRange(list: Candle[], from: number, to: number, pad = 0.06): { lo: number; hi: number } {
  let lo = Infinity
  let hi = -Infinity
  for (let i = Math.max(0, from); i < Math.min(list.length, to); i++) {
    if (list[i].l < lo) lo = list[i].l
    if (list[i].h > hi) hi = list[i].h
  }
  if (!Number.isFinite(lo) || !Number.isFinite(hi)) return { lo: 0, hi: 1 }
  const span = hi - lo || hi * 0.01 || 1
  return { lo: lo - span * pad, hi: hi + span * pad }
}
/** A round step (1, 2, 2.5 or 5 × 10^k) giving about `n` ticks over `span`. */
export function niceStep(span: number, n = 5): number {
  if (!(span > 0)) return 1
  const raw = span / Math.max(1, n)
  const p = 10 ** Math.floor(Math.log10(raw))
  const f = raw / p
  return (f <= 1 ? 1 : f <= 2 ? 2 : f <= 2.5 ? 2.5 : f <= 5 ? 5 : 10) * p
}
/** Round prices inside [lo, hi] for the axis on the right. */
export function priceTicks(lo: number, hi: number, n = 5): number[] {
  const step = niceStep(hi - lo, n)
  const out: number[] = []
  for (let x = Math.ceil(lo / step) * step; x <= hi + 1e-9 * step; x += step) out.push(Number(x.toPrecision(12)))
  return out
}
/** Candle indices in [from, to) for time labels: every k-th candle (k from 1, 2, 3, 4, 6, 12… so labels stay ~`n` across). */
export function timeTicks(from: number, to: number, count: number, n = 4): number[] {
  const want = Math.max(1, count / n)
  const steps = [1, 2, 3, 4, 6, 8, 12, 16, 24, 32, 48, 64, 96, 128, 192, 256]
  const k = steps.find((s) => s >= want) || Math.ceil(want)
  const out: number[] = []
  for (let i = Math.ceil(from / k) * k; i < to; i += k) out.push(i)
  return out
}
const two = (x: number) => String(x).padStart(2, '0')
/** A time label: hours and minutes inside a day, the date for daily and weekly candles (local time). */
export function timeLabel(t: number, intervalMs: number, full = false): string {
  const d = new Date(t)
  const date = `${two(d.getDate())}.${two(d.getMonth() + 1)}`
  const time = `${two(d.getHours())}:${two(d.getMinutes())}`
  if (full) return intervalMs >= 86_400_000 ? `${date}.${d.getFullYear()}` : `${date} ${time}`
  return intervalMs >= 86_400_000 ? date : d.getHours() === 0 && d.getMinutes() === 0 ? date : time
}

/* ---------------- SVG paths ---------------- */
const r1 = (x: number) => Math.round(x * 10) / 10
export interface CandlePaths {
  upWick: string
  upBody: string
  downWick: string
  downBody: string
}
/** Candles in [from, to) as four paths (wicks and bodies of each colour): four SVG nodes however many candles. */
export function candlePaths(list: Candle[], from: number, to: number, first: number, step: number, y: (v: number) => number): CandlePaths {
  const bw = Math.max(1, step * 0.66)
  const p = { upWick: [] as string[], upBody: [] as string[], downWick: [] as string[], downBody: [] as string[] }
  for (let i = Math.max(0, from); i < Math.min(list.length, to); i++) {
    const c = list[i]
    const up = c.c >= c.o
    const x = slotX(i, first, step)
    const top = y(Math.max(c.o, c.c))
    const h = Math.max(1, y(Math.min(c.o, c.c)) - top)
    ;(up ? p.upWick : p.downWick).push(`M${r1(x)} ${r1(y(c.h))}V${r1(y(c.l))}`)
    ;(up ? p.upBody : p.downBody).push(`M${r1(x - bw / 2)} ${r1(top)}h${r1(bw)}v${r1(h)}h${r1(-bw)}Z`)
  }
  return { upWick: p.upWick.join(''), upBody: p.upBody.join(''), downWick: p.downWick.join(''), downBody: p.downBody.join('') }
}
/** Volume bars in [from, to) from `bottom` up to `height`, scaled to the largest volume in sight. */
export function volumePaths(list: Candle[], from: number, to: number, first: number, step: number, bottom: number, height: number): { up: string; down: string; max: number } {
  let max = 0
  for (let i = Math.max(0, from); i < Math.min(list.length, to); i++) max = Math.max(max, list[i].v)
  const bw = Math.max(1, step * 0.66)
  const up: string[] = []
  const down: string[] = []
  if (max > 0)
    for (let i = Math.max(0, from); i < Math.min(list.length, to); i++) {
      const c = list[i]
      const h = Math.max(0.5, (c.v / max) * height)
      ;(c.c >= c.o ? up : down).push(`M${r1(slotX(i, first, step) - bw / 2)} ${r1(bottom - h)}h${r1(bw)}v${r1(h)}h${r1(-bw)}Z`)
    }
  return { up: up.join(''), down: down.join(''), max }
}
/** An indicator line over [from, to); gaps where it has no value yet. */
export function linePath(values: (number | undefined)[], from: number, to: number, first: number, step: number, y: (v: number) => number): string {
  let s = ''
  let pen = false
  for (let i = Math.max(0, from); i < Math.min(values.length, to); i++) {
    const v = values[i]
    if (v === undefined) {
      pen = false
      continue
    }
    s += `${pen ? 'L' : 'M'}${r1(slotX(i, first, step))} ${r1(y(v))}`
    pen = true
  }
  return s
}

/* ---------------- indicators ---------------- */
/** Simple moving average of the last `period` values; undefined until there are that many. */
export function sma(values: number[], period: number): (number | undefined)[] {
  const out: (number | undefined)[] = new Array(values.length).fill(undefined)
  let sum = 0
  for (let i = 0; i < values.length; i++) {
    sum += values[i]
    if (i >= period) sum -= values[i - period]
    if (i >= period - 1) out[i] = sum / period
  }
  return out
}
/** Exponential moving average, k = 2 / (period + 1), seeded with the SMA of the first `period` values. */
export function ema(values: number[], period: number): (number | undefined)[] {
  const out: (number | undefined)[] = new Array(values.length).fill(undefined)
  if (values.length < period) return out
  const k = 2 / (period + 1)
  let e = 0
  for (let i = 0; i < period; i++) e += values[i]
  e /= period
  out[period - 1] = e
  for (let i = period; i < values.length; i++) out[i] = e = values[i] * k + e * (1 - k)
  return out
}
export const MA_PERIODS = [7, 25, 99] as const

/* ---------------- order book ---------------- */
export interface BookRow {
  px: number
  sz: number
  /** size from the best price to this one */
  total: number
}
export interface BookView {
  /** best first (the UI draws asks reversed, best at the bottom) */
  bids: BookRow[]
  asks: BookRow[]
  spread: number
  /** spread over the mid, fraction */
  spreadPct: number
  mid: number
  /** the larger of the two sides' totals: the depth bars' full width */
  max: number
}
/** Groups levels into steps of `tick`: bids down to the step below, asks up to the step above (never better than real). */
export function groupLevels(levels: BookLevel[], tick: number, side: 'bid' | 'ask'): BookLevel[] {
  if (!(tick > 0)) return levels
  const out = new Map<number, BookLevel>()
  for (const l of levels) {
    const q = l.px / tick
    const k = Number(((side === 'bid' ? Math.floor(q + 1e-9) : Math.ceil(q - 1e-9)) * tick).toPrecision(12))
    const cur = out.get(k)
    if (cur) {
      cur.sz += l.sz
      cur.n += l.n
    } else out.set(k, { px: k, sz: l.sz, n: l.n })
  }
  return [...out.values()].sort((a, b) => (side === 'bid' ? b.px - a.px : a.px - b.px))
}
/** The book as the window shows it: `depth` rows a side (grouped by `tick`), running totals, the spread. */
export function bookView(book: Pick<Book, 'bids' | 'asks'>, depth = 12, tick = 0): BookView {
  const rows = (levels: BookLevel[]) => {
    let total = 0
    return levels.slice(0, depth).map((l) => ({ px: l.px, sz: l.sz, total: (total += l.sz) }))
  }
  const bids = rows(groupLevels(book.bids, tick, 'bid'))
  const asks = rows(groupLevels(book.asks, tick, 'ask'))
  const bb = book.bids[0]?.px
  const ba = book.asks[0]?.px
  const mid = bb && ba ? (bb + ba) / 2 : bb || ba || 0
  const spread = bb && ba ? ba - bb : 0
  return { bids, asks, spread, spreadPct: mid ? spread / mid : 0, mid, max: Math.max(bids.at(-1)?.total || 0, asks.at(-1)?.total || 0) }
}
/** Grouping steps for a market at `px`: the 5-significant-figure tick, then ×10 and ×100. */
export function tickOptions(px: number): number[] {
  if (!(px > 0)) return [0]
  const base = 10 ** (Math.floor(Math.log10(px)) - 4)
  return [base, base * 10, base * 100].map((x) => Number(x.toPrecision(6)))
}

/* ---------------- funding ---------------- */
export const FUNDING_MS = 3_600_000
/** Hyperliquid pays funding every hour on the hour. */
export const nextFunding = (now: number) => Math.floor(now / FUNDING_MS) * FUNDING_MS + FUNDING_MS
/** "mm:ss" (or "h:mm:ss") until `at`. */
export function countdown(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000))
  const h = Math.floor(s / 3600)
  const m = Math.floor((s % 3600) / 60)
  return (h ? `${h}:${two(m)}` : two(m)) + ':' + two(s % 60)
}
/** The hourly rate as a yearly one. */
export const fundingApr = (hourly: number) => hourly * 24 * 365

/* ---------------- positions ---------------- */
/**
 * A position's PnL and ROE at `mark`: PnL = size × (mark − entry); ROE = PnL over the margin at entry
 * (|size| × entry / leverage), Hyperliquid's returnOnEquity. Without a mark the account's own numbers.
 */
export function livePnl(p: Pick<HlPosition, 'szi' | 'entryPx' | 'leverage' | 'unrealizedPnl' | 'returnOnEquity'>, mark?: number): { upnl: number; roe: number } {
  if (!(mark && mark > 0) || !(p.entryPx > 0)) return { upnl: p.unrealizedPnl, roe: p.returnOnEquity }
  const upnl = p.szi * (mark - p.entryPx)
  const margin = (Math.abs(p.szi) * p.entryPx) / Math.max(1, p.leverage.value)
  return { upnl, roe: margin ? upnl / margin : 0 }
}

/* ---------------- 24h ---------------- */
/** High and low of the last 24 hours from candles of `intervalMs` (the last price counts too). */
export function dayRange(list: Candle[], now: number, intervalMs: number, last?: number): { high?: number; low?: number } {
  const since = now - 86_400_000
  let high = -Infinity
  let low = Infinity
  for (const c of list)
    if (c.t + intervalMs > since && c.t <= now) {
      high = Math.max(high, c.h)
      low = Math.min(low, c.l)
    }
  if (last && last > 0) {
    high = Math.max(high, last)
    low = Math.min(low, last)
  }
  return Number.isFinite(high) && Number.isFinite(low) ? { high, low } : {}
}
