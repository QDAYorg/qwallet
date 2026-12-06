// Search in the swap's "You get" list on an EVM network, past the wallet's own coins and the common ones:
// - a contract address: LI.FI's token, else the token read from the chain (LI.FI does not know it: no route);
// - a ticker or a name: LI.FI by exact ticker, and the explorer's token search (Blockscout, where it covers the
//   network). Names are cheap to copy: a search for "Octra" finds a dozen fake "OCT" contracts next to the real
//   wOCT, so only tokens with a market price are taken, most valuable first, and each is checked with LI.FI.
// A token LI.FI does not know has no route and one its token check flags is a likely fake: both are listed with
// the reason and cannot be picked.
import { getJson } from '../rpc'
import { lifiToken, NO_ROUTE_TOKEN, type LifiConfig, type LifiToken } from './lifi'
import { LIFI_NATIVE, type SwapToken } from './swapTokens'
import { BLOCKSCOUT, cleanText, readTokenMeta } from './tokens'

export interface SwapHit extends SwapToken {
  /** why it cannot be picked: no route, or a likely fake */
  blocked?: string
}
export const FLAGGED_TOKEN = 'Looks fake: LI.FI flagged this token as dangerous'

const ADDR = /^0x[0-9a-fA-F]{40}$/
/** Explorer hits checked with LI.FI per search (LI.FI's keyless limit is per minute). */
const MAX_CHECKED = 4

/** A token of Blockscout's /api/v2/search answer, as the search uses it. */
export interface ExplorerHit {
  address: `0x${string}`
  symbol: string
  name?: string
  icon?: string
  /** USD market cap (CoinGecko's), 0 when unknown */
  cap: number
}
/** Blockscout's search answer: ERC-20 tokens with a market price, not marked as scam, most valuable first. */
export function parseExplorerSearch(j: unknown): ExplorerHit[] {
  const items = Array.isArray((j as any)?.items) ? (j as any).items : []
  const out: ExplorerHit[] = []
  for (const x of items) {
    if (x?.type !== 'token' || x.token_type !== 'ERC-20' || !ADDR.test(String(x.address_hash))) continue
    if (typeof x.reputation === 'string' && /scam|spam/i.test(x.reputation)) continue
    const rate = Number(x.exchange_rate)
    if (!(Number.isFinite(rate) && rate > 0)) continue
    const cap = Number(x.circulating_market_cap)
    out.push({ address: x.address_hash, symbol: cleanText(x.symbol, 24) || '?', name: cleanText(x.name, 60) || undefined, icon: typeof x.icon_url === 'string' && /^https:\/\//.test(x.icon_url) ? x.icon_url : undefined, cap: Number.isFinite(cap) && cap > 0 ? cap : 0 })
  }
  return out.sort((a, b) => b.cap - a.cap)
}

const fromLifi = (chainId: number, t: LifiToken, alias?: string, icon?: string): SwapHit => ({
  chain: 'evm',
  chainId,
  id: t.address === LIFI_NATIVE ? 'native' : t.address,
  symbol: t.symbol,
  decimals: t.decimals,
  // the explorer's name too when it says more ("Wrapped OCT" is listed as "Octra")
  name: alias && t.name && !t.name.toLowerCase().includes(alias.toLowerCase()) ? `${t.name} (${alias})` : t.name || alias,
  icon: t.logoURI || icon,
  blocked: t.flagged ? FLAGGED_TOKEN : undefined
})
/** A token LI.FI does not know, read from the chain: listed with "No route", never picked. */
async function fromChain(chainId: number, address: string, hint?: ExplorerHit): Promise<SwapHit | null> {
  const m = await readTokenMeta(chainId, address).catch(() => null)
  if (!m) return null
  return { chain: 'evm', chainId, id: m.address, symbol: m.symbol, decimals: m.decimals, name: hint?.name || m.name, icon: hint?.icon, blocked: NO_ROUTE_TOKEN }
}

/** Tokens for `query` on an EVM network, pickable ones first. */
export async function searchSwapTokens(chainId: number, query: string, cfg?: LifiConfig): Promise<SwapHit[]> {
  const q = query.trim()
  if (!q || q.length > 64) return []
  if (ADDR.test(q)) {
    const t = await lifiToken(chainId, q, cfg)
    if (t && ADDR.test(t.address)) return [fromLifi(chainId, t)]
    const c = await fromChain(chainId, q)
    return c ? [c] : []
  }
  if (q.startsWith('0x')) return []
  const [exact, hits] = await Promise.all([
    lifiToken(chainId, q, cfg),
    BLOCKSCOUT[chainId] ? getJson(`${BLOCKSCOUT[chainId]}/api/v2/search?q=${encodeURIComponent(q)}`, { timeoutMs: 8000, retries: 0 }).then(parseExplorerSearch, () => [] as ExplorerHit[]) : Promise.resolve([] as ExplorerHit[])
  ])
  const out: SwapHit[] = []
  const seen = new Set<string>()
  const add = (h: SwapHit | null) => {
    if (!h || seen.has(h.id.toLowerCase())) return
    seen.add(h.id.toLowerCase())
    out.push(h)
  }
  if (exact && ADDR.test(exact.address)) add(fromLifi(chainId, exact))
  const top = hits.filter((h) => !seen.has(h.address.toLowerCase())).slice(0, MAX_CHECKED)
  const checked = await Promise.all(top.map(async (h) => {
    const t = await lifiToken(chainId, h.address, cfg)
    return t && ADDR.test(t.address) ? fromLifi(chainId, t, h.name, h.icon) : fromChain(chainId, h.address, h)
  }))
  checked.forEach(add)
  // pickable first, then the ones with a reason, each group in the order found
  return [...out.filter((h) => !h.blocked), ...out.filter((h) => h.blocked)]
}
