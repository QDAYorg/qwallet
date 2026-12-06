// Token prices: DefiLlama for EVM and native coins, Jupiter for Solana mints. Both are free, keyless.
import { chunk, getJson, num, pool } from './net'
import { hasRate, redemptionRate, REFLECT_DEV, REFLECT_TRANCHES } from './rates'

interface Cached {
  price: number
  symbol?: string
  decimals?: number
  t: number
}
const cache = new Map<string, Cached>()
const TTL = 90_000

/** ids look like "ethereum:0xabc..." or "coingecko:ethereum" or "solana:<mint>". Keys returned lower-cased for EVM. */
export async function llamaPrices(ids: string[]): Promise<Map<string, Cached>> {
  const now = Date.now()
  const want = [...new Set(ids)].filter((id) => {
    const c = cache.get(norm(id))
    return !c || now - c.t > TTL
  })
  await pool(chunk(want, 80), 3, async (part) => {
    try {
      const res = await getJson<{ coins: Record<string, { price: number; symbol?: string; decimals?: number }> }>(
        `https://coins.llama.fi/prices/current/${part.map(encodeURIComponent).join(',')}?searchWidth=6h`
      )
      for (const [k, v] of Object.entries(res.coins || {})) cache.set(norm(k), { price: num(v.price), symbol: v.symbol, decimals: v.decimals, t: now })
    } catch {
      /* a missing price is shown as unknown rather than failing the whole refresh */
    }
  })
  const out = new Map<string, Cached>()
  for (const id of ids) {
    const c = cache.get(norm(id))
    if (c) out.set(norm(id), c)
  }
  return out
}

function norm(id: string) {
  // EVM addresses are case-insensitive; Solana mints are not.
  return id.startsWith('solana:') || id.startsWith('coingecko:') ? id : id.toLowerCase()
}
export const priceKey = norm

export interface JupToken {
  id: string
  symbol: string
  name: string
  icon?: string
  decimals: number
  usdPrice?: number
  tags?: string[]
  website?: string
  /** who created the mint (Jupiter's "dev") */
  dev?: string
}
const jupCache = new Map<string, { tok: JupToken | null; t: number }>()

/** Fallback names for the most common Solana mints, used when Jupiter is rate-limited. */
const KNOWN: Record<string, [string, number]> = {
  EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v: ['USDC', 6],
  Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB: ['USDT', 6],
  '2u1tszSeqZ3qBWF3uNGPFc8TzMk2tdiwknnRMWGWjGWH': ['USDG', 6],
  So11111111111111111111111111111111111111112: ['SOL', 9],
  '2b1kV6DkPAnxd5ixfnxCpjxmKwqjjaYmCZfHsFu24GXo': ['PYUSD', 6],
  USDSwr9ApdHk5bvJKMjzff41FfuX8bSxdKcR81vTwcA: ['USDS', 6],
  HnnGv3HrSqjRpgdFmx7vQGjntNEoex1SU4e9Lxcxuihz: ['eHYUSD', 6],
  J1toso1uCk3RLmjorhTtrVwY9HJ7X8V9yYac6Y7kGCPn: ['JitoSOL', 9],
  mSoLzYCxHdYgdzU16g5QSh3i5K3z3KZK7ytfqcJm7So: ['mSOL', 9]
}

// Jupiter's keyless API rate-limits bursts; keep at most two requests in flight.
let jupActive = 0
const jupQueue: (() => void)[] = []
async function jupSlot<T>(fn: () => Promise<T>): Promise<T> {
  if (jupActive >= 2) await new Promise<void>((r) => jupQueue.push(r))
  jupActive++
  try {
    return await fn()
  } finally {
    jupActive--
    jupQueue.shift()?.()
  }
}

/** Token metadata + price for Solana mints from Jupiter (keyless lite API). */
export async function jupTokens(mints: string[]): Promise<Map<string, JupToken>> {
  const now = Date.now()
  const want = [...new Set(mints)].filter((m) => {
    const c = jupCache.get(m)
    return !c || now - c.t > TTL
  })
  await pool(chunk(want, 50), 2, async (part) => {
    try {
      const list = await jupSlot(() => getJson<JupToken[]>(`https://lite-api.jup.ag/tokens/v2/search?query=${part.join(',')}`, { retries: 3 }))
      const seen = new Set<string>()
      for (const t of list || []) {
        jupCache.set(t.id, { tok: t, t: now })
        seen.add(t.id)
      }
      for (const m of part) if (!seen.has(m)) jupCache.set(m, { tok: null, t: now })
    } catch {
      /* ignore */
    }
    // Fill prices that the search endpoint did not include.
    const noPrice = part.filter((m) => !jupCache.get(m)?.tok?.usdPrice)
    if (noPrice.length) {
      try {
        const pr = await jupSlot(() => getJson<Record<string, { usdPrice: number; decimals: number }>>(`https://lite-api.jup.ag/price/v3?ids=${noPrice.join(',')}`, { retries: 3 }))
        for (const [m, v] of Object.entries(pr || {})) {
          const c = jupCache.get(m)
          if (c?.tok) c.tok.usdPrice = num(v.usdPrice)
          else jupCache.set(m, { tok: { id: m, symbol: '', name: '', decimals: v.decimals, usdPrice: num(v.usdPrice), tags: [] }, t: now })
        }
      } catch {
        /* ignore */
      }
    }
  })
  // yield tokens with an exact redemption rate: price them by the protocol, not by a thin DEX pool
  for (const m of new Set(mints)) {
    const c = jupCache.get(m)
    if (!hasRate(m, c?.tok)) continue
    const rr = await redemptionRate(m, c?.tok)
    if (!rr || !c?.tok) continue
    // a share of another yield token (pSyrupUSDC over syrupUSDC): that token's own price, read when not at hand
    if (!rr.stable && !jupCache.get(rr.underlying)?.tok?.usdPrice) await jupTokens([rr.underlying])
    const under = rr.stable ? 1 : jupCache.get(rr.underlying)?.tok?.usdPrice
    if (under) c.tok.usdPrice = rr.rate * under
    else if (rr.usd) c.tok.usdPrice = rr.usd
  }
  const out = new Map<string, JupToken>()
  for (const m of mints) {
    const t = jupCache.get(m)?.tok
    const k = KNOWN[m]
    const rf = REFLECT_TRANCHES[m]
    if (t) out.set(m, k && !t.symbol ? { ...t, symbol: k[0], decimals: t.decimals ?? k[1] } : rf && !t.symbol ? { ...t, symbol: rf.symbol, name: rf.name, dev: REFLECT_DEV } : t)
    else if (k) out.set(m, { id: m, symbol: k[0], name: k[0], decimals: k[1], usdPrice: undefined, tags: [] })
    // a Reflect tranche token Jupiter did not answer for: still listed, priced by its rate
    else if (rf) out.set(m, { id: m, symbol: rf.symbol, name: rf.name, decimals: 6, usdPrice: undefined, tags: [], dev: REFLECT_DEV })
  }
  return out
}
