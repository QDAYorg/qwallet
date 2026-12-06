// Dollar prices of network coins and stablecoins (DefiLlama, keyless). Solana tokens get prices from Jupiter.
import { getJson } from './rpc'

/** CoinGecko ids DefiLlama understands, by coin symbol. */
export const COINGECKO: Record<string, string> = {
  ETH: 'ethereum',
  WETH: 'ethereum',
  BNB: 'binancecoin',
  POL: 'polygon-ecosystem-token',
  AVAX: 'avalanche-2',
  BTC: 'bitcoin',
  TON: 'the-open-network',
  TRX: 'tron',
  ZEC: 'zcash',
  SOL: 'solana',
  HYPE: 'hyperliquid',
  WHYPE: 'hyperliquid',
  xDAI: 'xdai',
  WXDAI: 'xdai',
  GNO: 'gnosis',
  // Monerium's euro on Gnosis (DefiLlama answers this id with the EURe price, November 2026); GBPe has no id there
  EURe: 'monerium-eur-money'
}
const STABLE = /^(USDC|USDT|USDC\.e|USDT0|DAI|USDe|USDH)$/

let cache: { at: number; prices: Record<string, number> } = { at: 0, prices: {} }
let changes: { at: number; pct: Record<string, number> } = { at: 0, pct: {} }

/** Price change over 24 hours in percent, per symbol (stablecoins 0). Cached for five minutes. */
export async function usdChanges24h(symbols: string[]): Promise<Record<string, number>> {
  const ids = [...new Set(symbols.map((s) => COINGECKO[s]).filter(Boolean))]
  const fresh = Date.now() - changes.at < 300_000
  const missing = ids.filter((id) => !(fresh && id in changes.pct))
  if (missing.length) {
    const r = await getJson<{ coins: Record<string, number> }>(`https://coins.llama.fi/percentage/${missing.map((id) => 'coingecko:' + id).join(',')}?period=24h`, { timeoutMs: 8000 }).catch(() => null)
    const got: Record<string, number> = fresh ? { ...changes.pct } : {}
    for (const [k, v] of Object.entries(r?.coins || {})) if (Number.isFinite(v)) got[k.replace('coingecko:', '')] = v
    changes = { at: Date.now(), pct: got }
  }
  const out: Record<string, number> = {}
  for (const s of symbols) {
    if (STABLE.test(s)) out[s] = 0
    else if (COINGECKO[s] && changes.pct[COINGECKO[s]] !== undefined) out[s] = changes.pct[COINGECKO[s]]
  }
  return out
}

/** USD price per symbol; stablecoins count as $1, unknown symbols are left out. Cached for a minute. */
export async function usdPrices(symbols: string[]): Promise<Record<string, number>> {
  const out: Record<string, number> = {}
  const ids = [...new Set(symbols.map((s) => COINGECKO[s]).filter(Boolean))]
  const fresh = Date.now() - cache.at < 60_000
  const missing = ids.filter((id) => !(fresh && id in cache.prices))
  if (missing.length) {
    const r = await getJson<{ coins: Record<string, { price: number }> }>(`https://coins.llama.fi/prices/current/${missing.map((id) => 'coingecko:' + id).join(',')}`, { timeoutMs: 8000 }).catch(() => null)
    const got: Record<string, number> = fresh ? { ...cache.prices } : {}
    // a broken entry (null, a negative or non-numeric price) means no price for that coin, never a wrong one
    for (const [k, v] of Object.entries(r?.coins || {})) if (v && typeof v === 'object' && typeof v.price === 'number' && Number.isFinite(v.price) && v.price > 0) got[k.replace('coingecko:', '')] = v.price
    cache = { at: Date.now(), prices: got }
  }
  for (const s of symbols) {
    if (STABLE.test(s)) out[s] = 1
    else if (COINGECKO[s] && cache.prices[COINGECKO[s]] !== undefined) out[s] = cache.prices[COINGECKO[s]]
  }
  return out
}

/** A stablecoin by symbol: counted as $1 and drawn flat. */
export const isStable = (symbol: string) => STABLE.test(symbol)

/* ---------------- price history for the token chart ---------------- */
export type ChartRange = '1d' | '7d' | '30d'
export const RANGES: Record<ChartRange, { seconds: number; span: number; period: string }> = {
  '1d': { seconds: 86_400, span: 96, period: '15m' },
  '7d': { seconds: 7 * 86_400, span: 84, period: '2h' },
  '30d': { seconds: 30 * 86_400, span: 90, period: '8h' }
}
/**
 * DefiLlama coin key for an asset: CoinGecko id for well-known coins (dense history), else the token's own
 * address on its chain (`solana:<mint>`, `arbitrum:0x…`, `tron:T…`). `llama` is the EVM chain's DefiLlama prefix.
 */
export function chartKey(a: { chain: string; id: string; symbol: string }, llama?: string): string | undefined {
  if (COINGECKO[a.symbol] && (a.id === 'native' || a.id === a.symbol || a.id === 'SOL' || a.symbol === 'WETH' || a.symbol === 'WHYPE')) return 'coingecko:' + COINGECKO[a.symbol]
  if (STABLE.test(a.symbol)) return 'coingecko:' + (a.symbol.startsWith('USDT') ? 'tether' : 'usd-coin')
  if (a.chain === 'solana') return 'solana:' + a.id
  if (a.chain === 'tron') return 'tron:' + a.id
  if (a.chain === 'evm' && llama && a.id.startsWith('0x')) return `${llama}:${a.id}`
  return COINGECKO[a.symbol] ? 'coingecko:' + COINGECKO[a.symbol] : undefined
}
export type PricePt = { t: number; p: number }
/** chrome.storage.local in the extension, AsyncStorage on Android, a Map in tests and the demo */
export interface HistoryKV {
  get(key: string): Promise<string | null | undefined>
  set(key: string, value: string): Promise<void>
}
/** Stored price histories, one value per range: `prices.hist.1d` and so on. */
export const HISTORY_KEY = 'prices.hist.'
/** coins kept per range (the ones asked for most recently) */
export const HISTORY_KEEP = 60
/** seconds between two points of a range */
export const stepOf = (range: ChartRange) => RANGES[range].seconds / RANGES[range].span

type Hit = {
  /** last answer from DefiLlama (ms); 0 when there has been none */
  at: number
  points: PricePt[]
  /** a failed request: not asked again for a minute, the points from before stay */
  failedAt?: number
  /** last time a chart asked for it (ms): the store keeps the most recent ones */
  used?: number
}
const history = new Map<string, Hit>()
const hk = (key: string, range: ChartRange) => key + '|' + range
/** Price points (unix seconds, USD) for the range; asked again after two minutes, kept in `kv` when given. */
export async function priceHistory(key: string, range: ChartRange, o: { kv?: HistoryKV } = {}): Promise<PricePt[]> {
  return (await priceHistories([key], range, 120_000, o))[key] || []
}

/** How long Home trusts a price history: about one step of each range. */
export const HISTORY_TTL: Record<ChartRange, number> = { '1d': 15 * 60_000, '7d': 60 * 60_000, '30d': 3 * 3600_000 }
/**
 * Keys per request: DefiLlama refuses a request for more than 500 points in all (coins × span, HTTP 400), so a
 * 1D chart of 96 points takes 5 coins at most. Few coins per request also keep one slow coin from holding up many.
 */
const MAX_POINTS = 480
const batchFor = (span: number) => Math.max(1, Math.min(12, Math.floor(MAX_POINTS / span)))
const pending = new Map<string, Promise<void>>()

/* ---------------- the store ---------------- */
type StoredRange = Record<string, { at: number; used?: number; pts: [number, number][] }>
let loaded = new WeakMap<HistoryKV, Map<ChartRange, Promise<void>>>()
/** Reads a range's stored histories into memory once per run (a newer answer in memory wins). */
function loadStored(kv: HistoryKV, range: ChartRange): Promise<void> {
  let per = loaded.get(kv)
  if (!per) loaded.set(kv, (per = new Map()))
  let p = per.get(range)
  if (!p) {
    p = (async () => {
      let all: StoredRange = {}
      try {
        const raw = await kv.get(HISTORY_KEY + range)
        const x = raw ? JSON.parse(raw) : null
        if (x && typeof x === 'object' && !Array.isArray(x)) all = x as StoredRange
      } catch {
        all = {}
      }
      for (const [key, row] of Object.entries(all)) {
        if (!row || typeof row.at !== 'number' || !Array.isArray(row.pts)) continue
        const points = row.pts.filter((x) => Array.isArray(x) && Number.isFinite(x[0]) && Number.isFinite(x[1]) && x[1] > 0).map(([t, p]) => ({ t, p }))
        const cur = history.get(hk(key, range))
        if (!cur || cur.at < row.at) history.set(hk(key, range), { ...cur, at: row.at, points, used: Math.max(cur?.used ?? 0, row.used ?? 0) })
      }
    })()
    per.set(range, p)
  }
  return p
}
let writing: Promise<unknown> = Promise.resolve()
/** Writes a range's histories: the HISTORY_KEEP coins asked for most recently, points of the range only. */
function saveStored(kv: HistoryKV, range: ChartRange) {
  const run = writing.then(async () => {
    const rows = [...history.entries()]
      .filter(([k, h]) => k.endsWith('|' + range) && h.at > 0)
      .sort((a, b) => (b[1].used ?? b[1].at) - (a[1].used ?? a[1].at))
      .slice(0, HISTORY_KEEP)
    const out: StoredRange = {}
    for (const [k, h] of rows) out[k.slice(0, -(range.length + 1))] = { at: h.at, used: h.used, pts: h.points.map((x) => [x.t, Number(x.p.toPrecision(7))]) }
    await kv.set(HISTORY_KEY + range, JSON.stringify(out)).catch(() => undefined)
  })
  writing = run.catch(() => undefined)
  return run
}
/** Points of the range only (one before its start stays, for the line at the start); sorted, one per moment. */
function trimTo(points: PricePt[], range: ChartRange, nowS: number): PricePt[] {
  const from = nowS - RANGES[range].seconds - stepOf(range)
  const by = new Map<number, number>()
  // a moment past now is a device clock behind the server's: kept within a step
  for (const x of points) if (x.t >= from && x.t <= nowS + stepOf(range)) by.set(x.t, x.p)
  return [...by.entries()].sort((a, b) => a[0] - b[0]).map(([t, p]) => ({ t, p }))
}

/**
 * What is kept for these coins, without the network: memory, then `kv`. Only coins whose points reach the last
 * quarter of the range: an older history would draw a flat line up to now.
 */
export async function storedHistories(keys: string[], range: ChartRange, o: { kv?: HistoryKV; now?: number } = {}): Promise<Record<string, PricePt[]>> {
  if (o.kv) await loadStored(o.kv, range)
  const nowS = o.now ?? Math.floor(Date.now() / 1000)
  const out: Record<string, PricePt[]> = {}
  for (const k of new Set(keys)) {
    const pts = trimTo(history.get(hk(k, range))?.points || [], range, nowS)
    if (pts.length && pts[pts.length - 1].t >= nowS - RANGES[range].seconds / 4) out[k] = pts
  }
  return out
}

/**
 * Price histories of many coins for one range, several coins per request (DefiLlama takes a list). Each coin is
 * asked for once per `ttlMs`: a coin DefiLlama does not know is remembered as empty, a failed request for a
 * minute (its older points stay). No retries, so it never costs more than one request per coin and range.
 * With `kv` the histories are kept between runs, and a coin known from before is asked only for the points
 * after its last one: a few points instead of the whole range.
 */
export async function priceHistories(keys: string[], range: ChartRange, ttlMs = HISTORY_TTL[range], o: { kv?: HistoryKV; now?: number } = {}): Promise<Record<string, PricePt[]>> {
  const want = [...new Set(keys)]
  if (o.kv) await loadStored(o.kv, range)
  const nowS = o.now ?? Math.floor(Date.now() / 1000)
  const nowMs = nowS * 1000
  const r = RANGES[range]
  const step = stepOf(range)
  for (const k of want) {
    const h = history.get(hk(k, range))
    if (h) h.used = nowMs
  }
  const fresh = (k: string) => {
    const h = history.get(hk(k, range))
    if (!h) return false
    if (h.failedAt !== undefined && nowMs - h.failedAt < 60_000) return true
    return h.at > 0 && nowMs - h.at < ttlMs
  }
  // where each coin's request starts: after its last point, or at the start of the range
  const asks = want
    .filter((k) => !fresh(k) && !pending.has(hk(k, range)))
    .map((k) => {
      const pts = history.get(hk(k, range))?.points || []
      const last = pts.length ? pts[pts.length - 1].t : undefined
      return { k, from: last !== undefined && last >= nowS - r.seconds ? last + step : nowS - r.seconds }
    })
    .sort((a, b) => a.from - b.from)
  let changed = false
  for (let i = 0; i < asks.length; ) {
    const from = asks[i].from
    // up to date within a step: nothing to ask yet
    if (from > nowS) {
      const h = history.get(hk(asks[i].k, range))!
      history.set(hk(asks[i].k, range), { ...h, at: nowMs, failedAt: undefined })
      i++
      continue
    }
    const span = Math.min(r.span, Math.floor((nowS - from) / step) + 1)
    const part: string[] = []
    // coins whose next point is within a step of the first one share its request
    while (i < asks.length && part.length < batchFor(span) && asks[i].from <= from + step) part.push(asks[i++].k)
    const job = getJson<{ coins: Record<string, { prices: { timestamp: number; price: number }[] }> }>(`https://coins.llama.fi/chart/${part.join(',')}?start=${Math.floor(from)}&span=${span}&period=${r.period}`, { timeoutMs: 10000, retries: 0 }).then(
      (j) => {
        for (const k of part) {
          const got = (j.coins?.[k]?.prices || []).filter((x) => Number.isFinite(x.price) && x.price > 0 && Number.isFinite(x.timestamp)).map((x) => ({ t: x.timestamp, p: x.price }))
          const old = history.get(hk(k, range))
          // the new points replace the old ones from their first moment on
          const first = got.length ? got[0].t : Infinity
          history.set(hk(k, range), { at: nowMs, points: trimTo([...(old?.points || []).filter((x) => x.t < first), ...got], range, nowS), used: old?.used ?? nowMs })
        }
        changed = true
      },
      () =>
        part.forEach((k) => {
          const old = history.get(hk(k, range))
          history.set(hk(k, range), { at: old?.at ?? 0, points: old?.points || [], failedAt: nowMs, used: old?.used ?? nowMs })
        })
    )
    const done = job.finally(() => part.forEach((k) => pending.delete(hk(k, range))))
    part.forEach((k) => pending.set(hk(k, range), done))
  }
  await Promise.all(want.map((k) => pending.get(hk(k, range))))
  if (o.kv && changed) await saveStored(o.kv, range)
  const out: Record<string, PricePt[]> = {}
  for (const k of want) {
    const pts = trimTo(history.get(hk(k, range))?.points || [], range, nowS)
    if (pts.length) out[k] = pts
  }
  return out
}
/** Forget every price history held in memory (tests, a wallet reset); the stores are read again on the next call. */
export const clearPriceHistory = () => (history.clear(), pending.clear(), void (loaded = new WeakMap()))

/** IPFS logos on public gateways that throttle (ipfs.io answers 429) go to one that answers quickly. */
const IPFS_HOSTS = /^https?:\/\/(ipfs\.io|dweb\.link|cloudflare-ipfs\.com|cf-ipfs\.com|nftstorage\.link|w3s\.link|gateway\.ipfs\.io)\/ipfs\//
/** The same gateways in subdomain form: https://<cid>.ipfs.nftstorage.link/path (NFT images use it often). */
const IPFS_SUBDOMAIN = /^https?:\/\/([a-z0-9]{46,})\.ipfs\.(dweb\.link|nftstorage\.link|w3s\.link|cf-ipfs\.com)(\/[^?#]*)?/i
export function rawIconUrl(u: string | undefined): string | undefined {
  if (!u) return undefined
  if (u.startsWith('ipfs://')) return 'https://ipfs.filebase.io/ipfs/' + u.slice(7).replace(/^ipfs\//, '')
  if (u.startsWith('ar://')) return 'https://arweave.net/' + u.slice(5)
  const sub = IPFS_SUBDOMAIN.exec(u)
  if (sub) return `https://ipfs.filebase.io/ipfs/${sub[1]}${sub[3] && sub[3] !== '/' ? sub[3] : ''}`
  return u.replace(IPFS_HOSTS, 'https://ipfs.filebase.io/ipfs/')
}
/**
 * A remote token logo through an image proxy: SVG and IPFS logos come back as small PNGs, which Android can
 * show and which load fast (Jupiter's own site loads logos this way). The caller falls back to rawIconUrl
 * if the proxy fails. NFT pictures ask for WebP (photos stay small) and `inside` for the full picture.
 */
export function iconUrl(u: string | undefined, px = 96, o: { output?: 'png' | 'webp'; fit?: 'cover' | 'inside' } = {}): string | undefined {
  const raw = rawIconUrl(u)
  if (!raw || !/^https?:\/\//.test(raw) || raw.startsWith('https://wsrv.nl/')) return raw
  return `https://wsrv.nl/?url=${encodeURIComponent(raw)}&w=${px}&h=${px}&fit=${o.fit || 'cover'}&output=${o.output || 'png'}`
}
