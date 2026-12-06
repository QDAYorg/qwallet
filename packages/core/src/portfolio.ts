// Portfolio value over time, for the chart under the total on Home. Two sources, both keyless or local:
// - an estimate: the coins held now at their past prices (DefiLlama, the token chart's source). It cannot know
//   past transfers, so the apps label it;
// - snapshots of the real total kept on the device, one per day (the last reading of the day), at most
//   SNAP_DAYS per wallet. Where they exist they win and the estimate only shapes the line between them.
// Everything down to `chartNote` is pure; `cachedChart`, `freshChart` and `recordTotal` add a small key-value store.
import { allChains } from './evm/chains'
import { chartKey, HISTORY_TTL, isStable, priceHistories, RANGES, storedHistories, type ChartRange } from './prices'

/** unix seconds, USD */
export type Point = { t: number; v: number }
/** a real total: [unix seconds, USD] */
export type Snap = [number, number]
export type PricePoint = { t: number; p: number }

/** The fields of a balance row the chart needs (both apps' Asset types fit). */
export interface ChartAsset {
  chain: string
  chainId?: number
  id: string
  symbol: string
  ui: string
  usd?: number
  spam?: boolean
  byAddress?: boolean
}
export interface Holdings {
  /** coins drawn from their price history, by DefiLlama key (ETH on five chains is one key) */
  coins: { key: string; amount: number; usd: number }[]
  /** value drawn flat: stablecoins, coins without a price history, dust */
  flat: number
  /** the total Home shows: every priced coin that is not spam */
  total: number
  /** what a stored estimate depends on: the keys and their amounts to 3 significant digits */
  sig: string
}

/** at most this many price histories; smaller coins are drawn flat */
export const MAX_COINS = 24
/** a coin below this share of the total is drawn flat: its move would not show on the line */
const MIN_SHARE = 0.001

const defaultLlama = (chainId?: number) => allChains().find((c) => c.id === chainId)?.llama

function keyFor(a: ChartAsset, llamaOf: (chainId?: number) => string | undefined): string | undefined {
  const llama = a.chain === 'evm' ? llamaOf(a.chainId) : undefined
  // a token found by its contract is priced by that contract only, never by its symbol
  if (a.byAddress) {
    if (a.chain === 'solana') return 'solana:' + a.id
    if (a.chain === 'tron') return 'tron:' + a.id
    if (a.chain === 'evm' && llama && a.id.startsWith('0x')) return `${llama}:${a.id}`
    return undefined
  }
  if (isStable(a.symbol)) return undefined
  return chartKey(a, llama)
}

/** What the wallet holds now, grouped by price history. */
export function holdingsOf(assets: ChartAsset[], llamaOf = defaultLlama): Holdings {
  const by = new Map<string, { key: string; amount: number; usd: number }>()
  let total = 0
  let flat = 0
  for (const a of assets) {
    const usd = a.usd
    if (a.spam || usd === undefined || !Number.isFinite(usd) || usd <= 0) continue
    total += usd
    const amount = Number(a.ui)
    const key = amount > 0 ? keyFor(a, llamaOf) : undefined
    if (!key) {
      flat += usd
      continue
    }
    const c = by.get(key) || { key, amount: 0, usd: 0 }
    c.amount += amount
    c.usd += usd
    by.set(key, c)
  }
  const coins: Holdings['coins'] = []
  for (const c of [...by.values()].sort((x, y) => y.usd - x.usd)) {
    if (coins.length < MAX_COINS && c.usd >= total * MIN_SHARE) coins.push(c)
    else flat += c.usd
  }
  const sig = coins
    .map((c) => `${c.key}=${c.amount.toPrecision(3)}`)
    .sort()
    .join(',')
  return { coins, flat, total, sig }
}

/** Price at `t`: straight lines between known points, the nearest one beyond the ends. Points sorted by time. */
export function priceAt(points: PricePoint[], t: number): number {
  if (t <= points[0].t) return points[0].p
  const last = points[points.length - 1]
  if (t >= last.t) return last.p
  let lo = 0
  let hi = points.length - 1
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1
    if (points[mid].t <= t) lo = mid
    else hi = mid
  }
  const a = points[lo]
  const b = points[hi]
  return a.p + ((b.p - a.p) * (t - a.t)) / (b.t - a.t)
}

/**
 * The estimate on an even grid over the range: `r[i]` is the value of `coins` at `t0 + i·step` divided by their
 * value now. Each coin follows its own price relative to its latest one, so a price source that differs from
 * the wallet's (Jupiter for Solana tokens) bends nothing. A coin without history counts at today's value.
 * null when none of the coins has a history (nothing to draw but a guess).
 */
export interface Estimate {
  t0: number
  step: number
  r: number[]
}
export function estimate(h: Holdings, hist: Record<string, PricePoint[]>, range: ChartRange, now: number): Estimate | null {
  const { seconds, span } = RANGES[range]
  const step = seconds / span
  const t0 = now - seconds
  const keyed = h.coins.reduce((n, c) => n + c.usd, 0)
  const series = h.coins.map((c) => {
    const pts = hist[c.key]?.length ? [...hist[c.key]].sort((x, y) => x.t - y.t) : undefined
    return { usd: c.usd, pts, ref: pts ? priceAt(pts, now) : 0 }
  })
  if (h.coins.length && !series.some((s) => s.pts && s.ref > 0)) return null
  const r: number[] = []
  for (let i = 0; i <= span; i++) {
    const t = t0 + i * step
    let v = 0
    for (const s of series) v += s.pts && s.ref > 0 ? (s.usd * priceAt(s.pts, t)) / s.ref : s.usd
    r.push(keyed > 0 ? Number((v / keyed).toPrecision(5)) : 1)
  }
  return { t0, step, r }
}

/** a snapshot this close to now adds nothing to the live total at the end of the line */
const NEAR_END = 1800
/** when the first snapshot is this close to the start of the range, the whole line counts as real */
const COVERED: Record<ChartRange, number> = { '1d': 2 * 3600, '7d': 26 * 3600, '30d': 26 * 3600 }
/** a real/estimate ratio beyond this is not a scale (the wallet holds other coins now): shift instead */
const RATIO_MAX = 4

export interface Line {
  points: Point[]
  /** est: only the estimate; mixed: real totals since `from`; snap: real totals over the whole range */
  mode: 'est' | 'mixed' | 'snap'
  from?: number
}

/** Value of a line at `t`, straight between points. */
export function valueAt(points: Point[], t: number): number {
  return priceAt(
    points.map((x) => ({ t: x.t, p: x.v })),
    t
  )
}

/**
 * The estimate bent through the real totals. At each snapshot the line equals the real total; between two
 * snapshots the ratio real/estimate moves in a straight line; before the first one it stays at that ratio
 * (the coins held then, at the prices of the time). A ratio that is not a sensible scale becomes a shift.
 */
export function withSnapshots(pts: Point[], snaps: Snap[], range: ChartRange): Line {
  if (pts.length < 2) return { points: pts, mode: 'est' }
  const t0 = pts[0].t
  const end = pts[pts.length - 1]
  const inRange = snaps.filter(([t, v]) => t >= t0 && t < end.t - NEAR_END && Number.isFinite(v) && v >= 0).sort((a, b) => a[0] - b[0])
  if (!inRange.length) return { points: pts, mode: 'est' }
  const A = inRange.map(([t, real]) => ({ t, real, est: valueAt(pts, t) }))
  A.push({ t: end.t, real: end.v, est: end.v })
  const ratio = (a: (typeof A)[number]) => (a.est > 0 && a.real / a.est <= RATIO_MAX && a.real / a.est >= 1 / RATIO_MAX ? a.real / a.est : undefined)
  const bent = pts.map((p) => {
    if (p.t <= A[0].t) {
      const r = ratio(A[0])
      return { t: p.t, v: Math.max(0, r !== undefined ? p.v * r : p.v + A[0].real - A[0].est) }
    }
    let j = 1
    while (A[j].t < p.t) j++
    const a = A[j - 1]
    const b = A[j]
    const k = (p.t - a.t) / (b.t - a.t)
    const ra = ratio(a)
    const rb = ratio(b)
    const v = ra !== undefined && rb !== undefined ? p.v * (ra + (rb - ra) * k) : p.v + (a.real - a.est) * (1 - k) + (b.real - b.est) * k
    return { t: p.t, v: Math.max(0, v) }
  })
  // the snapshots themselves are points, so the line passes through the real totals
  const points = [...bent.filter((p) => !inRange.some(([t]) => t === p.t)), ...inRange.map(([t, v]) => ({ t, v }))].sort((a, b) => a.t - b.t)
  const from = inRange[0][0]
  return { points, mode: from - t0 <= COVERED[range] ? 'snap' : 'mixed', from }
}

/** The line to draw at `now`: the estimate scaled to today's coins, ending at the live total, through the snapshots. */
export function line(est: Estimate, h: Holdings, snaps: Snap[], range: ChartRange, now: number): Line {
  const start = now - RANGES[range].seconds
  const keyed = h.total - h.flat
  const pts: Point[] = []
  est.r.forEach((r, i) => {
    const t = est.t0 + i * est.step
    if (t >= start - est.step / 2 && t < now - 60) pts.push({ t, v: r * keyed + h.flat })
  })
  pts.push({ t: now, v: h.total })
  return withSnapshots(pts, snaps, range)
}

/** One short line under the chart saying where the numbers come from; empty when it is all real totals. */
export function chartNote(l: Line, range: ChartRange): string {
  if (l.mode === 'snap') return ''
  if (l.mode === 'est' || l.from === undefined) return 'Estimate, transfers not counted'
  const d = new Date(l.from * 1000)
  const when = range === '1d' ? d.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit' }) : d.toLocaleDateString('en-US', { day: 'numeric', month: 'short' })
  return `From snapshots since ${when}`
}
/** The longer explanation (a tooltip in the extension). */
export const CHART_HINT = 'Your current coins at past prices: the wallet does not know your past transfers. Once a day it saves the real total, so the chart gets more accurate every day'

/* ---------------- snapshots ---------------- */
export const SNAP_DAYS = 32
/** a day's snapshot is rewritten at most this often (seconds) */
export const SNAP_GAP = 600
const day = (t: number) => Math.floor(t / 86400)

/**
 * The list with the real total at `t` added: one entry per UTC day, the last reading of the day, at most
 * SNAP_DAYS entries and nothing older. null when nothing changes (a zero or broken total, a reading less than
 * `gap` seconds after the day's last one, a clock that went back).
 */
export function addSnapshot(list: Snap[] = [], t: number, usd: number, gap = SNAP_GAP): Snap[] | null {
  if (!Number.isFinite(usd) || usd <= 0 || !Number.isFinite(t)) return null
  const v = Math.round(usd * 100) / 100
  const last = list[list.length - 1]
  if (last && t < last[0]) return null
  let out: Snap[]
  if (last && day(last[0]) === day(t)) {
    if (t - last[0] < gap) return null
    out = [...list.slice(0, -1), [t, v]]
  } else out = [...list, [t, v]]
  return out.filter(([x]) => x > t - SNAP_DAYS * 86400).slice(-SNAP_DAYS)
}

/* ---------------- storage ---------------- */
/** chrome.storage.local in the extension, AsyncStorage on Android, a Map in tests and the demo */
export interface KV {
  get(key: string): Promise<string | null | undefined>
  set(key: string, value: string): Promise<void>
}
export const SNAPS_KEY = 'portfolio.snaps'
/** wallets whose snapshots are kept (the ones seen most recently) */
const MAX_SNAP_WALLETS = 12

type SnapStore = Record<string, Snap[]>

async function readJson<T>(kv: KV, key: string): Promise<T | undefined> {
  try {
    const raw = await kv.get(key)
    return raw ? (JSON.parse(raw) as T) : undefined
  } catch {
    return undefined
  }
}

/** A short, stable id for a wallet from its addresses (the store never holds the addresses themselves). */
export function walletId(addresses: (string | undefined)[]): string {
  let h = 0x811c9dc5
  for (const ch of addresses.filter(Boolean).join('|')) h = Math.imul(h ^ ch.charCodeAt(0), 0x01000193) >>> 0
  return h.toString(36)
}

export interface ChartOpts {
  kv: KV
  wallet: string
  range: ChartRange
  assets: ChartAsset[]
  llamaOf?: (chainId?: number) => string | undefined
  /** unix seconds; tests set it */
  now?: number
}
const nowSec = () => Math.floor(Date.now() / 1000)
const flatEstimate = (range: ChartRange, now: number): Estimate => ({ t0: now - RANGES[range].seconds, step: RANGES[range].seconds / RANGES[range].span, r: Array(RANGES[range].span + 1).fill(1) })

/**
 * The line from what is stored, without the network: drawn the moment Home opens, from the price histories kept
 * in `kv` (coins whose history stops before the last quarter of the range are left out). null if nothing usable.
 */
export async function cachedChart(o: ChartOpts): Promise<Line | null> {
  const now = o.now ?? nowSec()
  const h = holdingsOf(o.assets, o.llamaOf)
  if (!(h.total > 0)) return null
  const list = (await readJson<SnapStore>(o.kv, SNAPS_KEY))?.[o.wallet] || []
  if (!h.coins.length) return line(flatEstimate(o.range, now), h, list, o.range, now)
  const hist = await storedHistories(
    h.coins.map((c) => c.key),
    o.range,
    { kv: o.kv, now }
  )
  const est = estimate(h, hist, o.range, now)
  return est ? line(est, h, list, o.range, now) : null
}

/**
 * The line with current price histories. They are kept in `kv` between runs and asked again once older than
 * HISTORY_TTL, each coin only for the points after its last one (a new coin for the whole range). A coin whose
 * request fails keeps its older points; null when no coin has any.
 */
export async function freshChart(o: ChartOpts): Promise<Line | null> {
  const now = o.now ?? nowSec()
  const h = holdingsOf(o.assets, o.llamaOf)
  if (!(h.total > 0)) return null
  const list = (await readJson<SnapStore>(o.kv, SNAPS_KEY))?.[o.wallet] || []
  if (!h.coins.length) return line(flatEstimate(o.range, now), h, list, o.range, now)
  const hist = await priceHistories(
    h.coins.map((c) => c.key),
    o.range,
    HISTORY_TTL[o.range],
    { kv: o.kv, now }
  )
  const est = estimate(h, hist, o.range, now)
  return est ? line(est, h, list, o.range, now) : null
}

const lastWrite = new Map<string, number>()
/** Remembers the real total of a wallet for today. Cheap to call on every balance update: at most one write per SNAP_GAP. */
export async function recordTotal(kv: KV, wallet: string, usd: number, now = nowSec()): Promise<boolean> {
  if (!Number.isFinite(usd) || usd <= 0) return false
  const lw = lastWrite.get(wallet)
  if (lw !== undefined && day(lw) === day(now) && now >= lw && now - lw < SNAP_GAP) return false
  const all = (await readJson<SnapStore>(kv, SNAPS_KEY)) || {}
  const next = addSnapshot(all[wallet], now, usd)
  if (!next) {
    const last = all[wallet]?.[all[wallet].length - 1]
    if (last) lastWrite.set(wallet, last[0])
    return false
  }
  all[wallet] = next
  const kept = Object.entries(all)
    .sort((a, b) => (b[1][b[1].length - 1]?.[0] ?? 0) - (a[1][a[1].length - 1]?.[0] ?? 0))
    .slice(0, MAX_SNAP_WALLETS)
  try {
    await kv.set(SNAPS_KEY, JSON.stringify(Object.fromEntries(kept)))
  } catch {
    return false
  }
  lastWrite.set(wallet, now)
  return true
}
/** Forget the write memo (tests, a wallet reset). */
export const resetSnapshotMemo = () => lastWrite.clear()
