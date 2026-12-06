// Numbers of the Perps window: prices as Hyperliquid shows them, signed percents and dollars, sizes, compact
// volumes. Shared by the window, its chart and its order book.
import { usdCents } from '@qwallet/core/defi'
import { C } from './ui'

const group = (s: string) => s.replace(/\B(?=(\d{3})+(?!\d))/g, ' ')
/** a price as Hyperliquid shows it: 5 significant figures, thousands grouped */
export function px(x?: number | null): string {
  if (x === undefined || x === null || !Number.isFinite(x) || x <= 0) return '—'
  const s = x >= 100_000 ? x.toFixed(0) : String(Number(x.toPrecision(5)))
  const [i, f] = s.split('.')
  return group(i) + (f ? '.' + f : '')
}
export const pct = (x?: number, d = 2) => (x === undefined || !Number.isFinite(x) ? '—' : `${x >= 0 ? '+' : '−'}${Math.abs(x * 100).toFixed(d)}%`)
export const signed = (x: number) => (x >= 0 ? '+' : '') + usdCents(x)
export const tone = (x?: number) => (x === undefined || x === 0 ? C.text2 : x > 0 ? C.pos : C.neg)
export const num = (s: string) => Number(s.replace(',', '.'))
export const clean = (s: string) => s.replace(',', '.').replace(/[^\d.]/g, '').replace(/^(\d*\.\d*).*$/, '$1')
export const sz = (x: number) => String(Number(Math.abs(x).toPrecision(6)))
export const ago = (t: number) => {
  const m = Math.round((Date.now() - t) / 60_000)
  return m < 60 ? `${Math.max(1, m)}m` : m < 1440 ? `${Math.round(m / 60)}h` : `${Math.round(m / 1440)}d`
}
/** 1.23K, 45.6M, 5.15B (volumes, open interest) */
export function compact(x?: number): string {
  if (x === undefined || !Number.isFinite(x)) return '—'
  const a = Math.abs(x)
  const [d, u] = a >= 1e9 ? [1e9, 'B'] : a >= 1e6 ? [1e6, 'M'] : a >= 1e3 ? [1e3, 'K'] : [1, '']
  return String(Number((x / d).toPrecision(3))) + u
}
/** a book or trade size: at most 4 significant decimals, never exponent notation */
export function qty(x: number): string {
  if (!(x > 0)) return '0'
  if (x >= 1000) return compact(x)
  return String(Number(x.toPrecision(4)))
}
export const UP = '#138a4a'
export const DOWN = '#d71921'
