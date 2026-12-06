// Well-known dApps for the address bar: each one's official app address, what it is, and the words people type
// looking for one ("bridge", "swap", in English or Russian), so "relay" or "bridge" finds Relay. No other import: the extension popup can
// take it alone. Every address was opened on 2026-11-21, or is where the project's own older address redirects
// (app.across.to → across.to, app.kamino.finance → kamino.com, app.marginfi.com → app.0.xyz, app.1inch.io → 1inch.com).
// A site that is not here still comes from the DefiLlama list, or is typed in full.

export type DappKind = 'bridge' | 'dex' | 'lend' | 'yield' | 'stake' | 'perps' | 'nft' | 'explorer'

export interface Dapp {
  name: string
  /** the official app, https */
  url: string
  kind: DappKind
  /** other names it goes by: the old name, the protocol behind the app */
  aka?: readonly string[]
  /** words for what it does, besides its kind's (English and Russian, so a query typed in either language finds it) */
  tags?: readonly string[]
  /** DefiLlama slug, for the logo */
  slug?: string
  /** the network it works in, shown next to the name (a bridge or a multi-network app shows its kind instead) */
  net?: string
}

export const DAPPS: readonly Dapp[] = [
  // bridges
  { name: 'Relay', url: 'https://relay.link/bridge', kind: 'bridge' },
  { name: 'Across', url: 'https://across.to', kind: 'bridge', slug: 'across' },
  { name: 'Stargate', url: 'https://stargate.finance/bridge', kind: 'bridge', aka: ['LayerZero'], slug: 'stargate-v2' },
  { name: 'deBridge', url: 'https://app.debridge.com', kind: 'bridge', aka: ['dln'], slug: 'debridge' },
  { name: 'Mayan', url: 'https://swap.mayan.finance', kind: 'bridge', slug: 'mayan-bridge' },
  { name: 'Jumper', url: 'https://jumper.xyz', kind: 'bridge', aka: ['LI.FI', 'lifi'], tags: ['swap', 'обмен'], slug: 'jumper-dex-aggregator' },
  { name: 'Portal', url: 'https://portalbridge.com', kind: 'bridge', aka: ['Wormhole', 'Portal Bridge'], slug: 'portal' },
  // exchanges
  { name: 'Uniswap', url: 'https://app.uniswap.org', kind: 'dex', slug: 'uniswap', net: 'EVM' },
  { name: 'PancakeSwap', url: 'https://pancakeswap.finance', kind: 'dex', aka: ['pancake'], slug: 'pancakeswap', net: 'BNB' },
  { name: 'Jupiter', url: 'https://jup.ag', kind: 'dex', aka: ['jup'], slug: 'jupiter', net: 'Solana' },
  { name: 'Raydium', url: 'https://raydium.io/swap/', kind: 'dex', slug: 'raydium', net: 'Solana' },
  { name: 'Orca', url: 'https://www.orca.so', kind: 'dex', slug: 'orca', net: 'Solana' },
  { name: 'Meteora', url: 'https://app.meteora.ag', kind: 'dex', tags: ['dlmm', 'liquidity', 'ликвидность'], slug: 'meteora', net: 'Solana' },
  { name: '1inch', url: 'https://1inch.com/swap', kind: 'dex', aka: ['oneinch'], slug: '1inch-swap', net: 'EVM' },
  { name: 'CoW Swap', url: 'https://swap.cow.fi', kind: 'dex', aka: ['cow', 'cowswap'], net: 'EVM' },
  // lending, yield and staking
  { name: 'Aave', url: 'https://app.aave.com', kind: 'lend', slug: 'aave-v3', net: 'EVM' },
  { name: 'Morpho', url: 'https://app.morpho.org', kind: 'lend', tags: ['vaults', 'хранилища'], slug: 'morpho', net: 'EVM' },
  { name: 'Kamino', url: 'https://kamino.com', kind: 'lend', tags: ['vaults', 'liquidity', 'ликвидность'], slug: 'kamino', net: 'Solana' },
  { name: 'Project 0', url: 'https://app.0.xyz', kind: 'lend', aka: ['marginfi', 'P0'], slug: 'project-0', net: 'Solana' },
  { name: 'Loopscale', url: 'https://app.loopscale.com', kind: 'lend', tags: ['loop', 'leverage', 'плечо'], slug: 'loopscale-lending', net: 'Solana' },
  { name: 'Exponent', url: 'https://app.exponent.finance', kind: 'yield', tags: ['fixed', 'фиксированная'], slug: 'exponent-yield-exchange', net: 'Solana' },
  { name: 'Pendle', url: 'https://app.pendle.finance', kind: 'yield', tags: ['fixed', 'фиксированная'], slug: 'pendle', net: 'EVM' },
  { name: 'Hylo', url: 'https://hylo.so', kind: 'yield', aka: ['hyUSD', 'xSOL'], tags: ['stablecoin', 'стейблкоин', 'leverage', 'плечо'], slug: 'hylo-protocol', net: 'Solana' },
  { name: 'Unitas', url: 'https://app.unitas.so', kind: 'yield', aka: ['USDu'], tags: ['stablecoin', 'стейблкоин'], slug: 'unitas-usdu', net: 'Solana' },
  { name: 'Lido', url: 'https://stake.lido.fi', kind: 'stake', aka: ['stETH'], slug: 'lido', net: 'Ethereum' },
  { name: 'Jito', url: 'https://www.jito.network', kind: 'stake', aka: ['JitoSOL'], slug: 'jito-liquid-staking', net: 'Solana' },
  { name: 'Sanctum', url: 'https://app.sanctum.so', kind: 'stake', aka: ['INF', 'Infinity'], slug: 'sanctum-validator-lsts', net: 'Solana' },
  { name: 'EigenLayer', url: 'https://app.eigenlayer.xyz', kind: 'stake', aka: ['EigenCloud', 'Eigen'], tags: ['restake', 'restaking', 'рестейкинг'], slug: 'eigencloud', net: 'Ethereum' },
  { name: 'Ethena', url: 'https://app.ethena.fi', kind: 'yield', aka: ['USDe', 'sUSDe'], tags: ['stablecoin', 'стейблкоин'], slug: 'ethena-usde', net: 'Ethereum' },
  // trading and NFT
  { name: 'Hyperliquid', url: 'https://app.hyperliquid.xyz', kind: 'perps', aka: ['HYPE'], slug: 'hyperliquid', net: 'HyperEVM' },
  { name: 'OpenSea', url: 'https://opensea.io', kind: 'nft', net: 'EVM' },
  { name: 'Magic Eden', url: 'https://magiceden.io', kind: 'nft', aka: ['magiceden', 'ME'], slug: 'magic-eden' },
  { name: 'Tensor', url: 'https://www.tensor.trade', kind: 'nft', slug: 'tensor', net: 'Solana' },
  // explorers
  { name: 'Etherscan', url: 'https://etherscan.io', kind: 'explorer', net: 'Ethereum' },
  { name: 'Solscan', url: 'https://solscan.io', kind: 'explorer', net: 'Solana' },
  { name: 'Solana Explorer', url: 'https://explorer.solana.com', kind: 'explorer', net: 'Solana' },
  { name: 'BscScan', url: 'https://bscscan.com', kind: 'explorer', net: 'BNB' },
  { name: 'Basescan', url: 'https://basescan.org', kind: 'explorer', net: 'Base' },
  { name: 'Arbiscan', url: 'https://arbiscan.io', kind: 'explorer', net: 'Arbitrum' },
  { name: 'Polygonscan', url: 'https://polygonscan.com', kind: 'explorer', net: 'Polygon' },
  { name: 'Optimism Etherscan', url: 'https://optimistic.etherscan.io', kind: 'explorer', aka: ['Optimism'], net: 'Optimism' },
  { name: 'Tronscan', url: 'https://tronscan.org', kind: 'explorer', net: 'Tron' },
  { name: 'Tonviewer', url: 'https://tonviewer.com', kind: 'explorer', net: 'TON' },
  { name: 'mempool.space', url: 'https://mempool.space', kind: 'explorer', aka: ['mempool'], net: 'Bitcoin' }
]

/** What each kind is, in a word: shown next to a dApp that has no single network, and matched when typed. */
export const DAPP_KIND_TEXT: Record<DappKind, string> = {
  bridge: 'Bridge',
  dex: 'Swap',
  lend: 'Lending',
  yield: 'Yield',
  stake: 'Staking',
  perps: 'Perps',
  nft: 'NFT',
  explorer: 'Explorer'
}

/** The words that find a kind, in English and Russian. The Russian words are search data: a query typed in Russian finds the app. */
const KIND_WORDS: Record<DappKind, readonly string[]> = {
  bridge: ['bridge', 'мост', 'кроссчейн', 'crosschain', 'cross-chain'],
  dex: ['swap', 'обмен', 'обменник', 'dex', 'декс', 'exchange', 'биржа'],
  lend: ['lend', 'lending', 'borrow', 'займ', 'заём', 'заем', 'кредит', 'депозит', 'deposit', 'earn', 'доход'],
  yield: ['yield', 'earn', 'доход', 'доходность', 'farm', 'фарм', 'депозит'],
  stake: ['stake', 'staking', 'стейкинг', 'стейк', 'стекинг', 'lst', 'liquid', 'earn', 'доход'],
  perps: ['perps', 'perp', 'futures', 'фьючерсы', 'leverage', 'плечо', 'trade', 'трейдинг'],
  nft: ['nft', 'нфт', 'marketplace', 'маркетплейс'],
  explorer: ['explorer', 'эксплорер', 'обозреватель', 'scan', 'сканер', 'транзакция', 'transaction']
}

/** What is typed, the way it is compared: lower case, without the scheme, www. and a trailing slash. */
export const normalizeQuery = (q: string) =>
  q
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\/(www\.)?/, '')
    .replace(/^www\./, '')
    .replace(/\/+$/, '')

const words = (s: string, sep: RegExp) => s.split(sep).filter(Boolean)
/** A typed word finds a word of the list: it starts it (three letters at least), or it is that word with an ending
 *  ("bridges", "swaps", or a Russian word with a case ending). */
const hitsWord = (w: string, k: string) => w.length >= 3 && (k.startsWith(w) || (w.startsWith(k) && k.length >= 3 && w.length - k.length <= 3))

/** How a site fits what is typed: `k` lower is better; `named` some typed word is in its name or address; `tagged`
 *  some typed word is one of its words for what it is. */
export interface DappMatch {
  k: number
  named: boolean
  tagged: boolean
}

/**
 * How well what is typed fits a site, null when it does not: k 0 the name or address starts with it, 1 a word of
 * either does (or of another name the site goes by), 1.5 it names what the site is ("bridge"), 2 it is somewhere in
 * the name or address (three letters at least). Several typed words must each fit ("relay bridge"); the worst one
 * counts. Enter opens a suggestion only when `named`: a word like "bridge" alone lists apps but picks none.
 */
export function matchScore(q: string, site: { name: string; host: string; aka?: readonly string[]; tags?: readonly string[] }): DappMatch | null {
  const v = normalizeQuery(q)
  if (!v) return null
  const name = site.name.toLowerCase()
  const host = site.host.toLowerCase().replace(/^www\./, '')
  const names = [name, ...(site.aka || []).map((a) => a.toLowerCase())]
  if (names.some((n) => n.startsWith(v)) || host.startsWith(v)) return { k: 0, named: true, tagged: false }
  const nameWords = names.flatMap((n) => words(n, /[\s.\-()/·]+/))
  const hostWords = words(host, /[./\-:]+/)
  if (nameWords.some((w) => w.startsWith(v)) || hostWords.some((w) => w.startsWith(v))) return { k: 1, named: true, tagged: false }
  const tags = (site.tags || []).map((t) => t.toLowerCase())
  const one = (w: string): DappMatch | null => {
    if (nameWords.some((n) => n.startsWith(w)) || hostWords.some((h) => h.startsWith(w))) return { k: 1, named: true, tagged: false }
    if (tags.some((t) => words(t, /\s+/).some((x) => hitsWord(w, x)))) return { k: 1.5, named: false, tagged: true }
    if (w.length > 2 && (names.some((n) => n.includes(w)) || host.includes(w))) return { k: 2, named: true, tagged: false }
    return null
  }
  const out: DappMatch = { k: 0, named: false, tagged: false }
  for (const w of words(v, /\s+/)) {
    const r = one(w)
    if (!r) return null
    out.k = Math.max(out.k, r.k)
    out.named ||= r.named
    out.tagged ||= r.tagged
  }
  return out
}

const hostOfUrl = (u: string) => {
  try {
    return new URL(u).host
  } catch {
    return u.replace(/^https?:\/\//, '').split('/')[0]
  }
}

/**
 * The dApps that fit what is typed, best first, the list's order among equals: k 0 the name or address starts with
 * it, 0.5 it names what the app is ("bridge" for a bridge, ahead of a mere word of the name: these are the apps
 * people mean), 1 a word of the name or address, 1.6 one of the app's extra words (a bridge that also swaps),
 * 2 somewhere in the name or address.
 */
export function searchDapps(q: string, limit = 8): { dapp: Dapp; k: number; named: boolean }[] {
  const typed = words(normalizeQuery(q), /\s+/)
  const out: { dapp: Dapp; k: number; named: boolean; i: number }[] = []
  DAPPS.forEach((d, i) => {
    const site = { name: d.name, host: hostOfUrl(d.url), aka: d.aka }
    const plain = matchScore(q, site)
    // one word: is it a word for what the app is (also when a word of its name starts with it, «bridge» for Portal
    // Bridge); several: each fits the name, the address or those words, and one of them is such a word
    const about = (tags: readonly string[]) => {
      if (typed.length === 1) return tags.some((x) => hitsWord(typed[0], x)) ? { named: !!plain } : null
      const r = matchScore(q, { ...site, tags })
      return r?.tagged ? r : null
    }
    const kind = plain?.k === 0 ? null : about(KIND_WORDS[d.kind])
    const extra = plain?.k === 0 || kind || plain || !d.tags ? null : about(d.tags)
    const r = plain?.k === 0 ? plain : kind ? { k: 0.5, named: kind.named } : plain || (extra ? { k: 1.6, named: extra.named } : null)
    if (r) out.push({ dapp: d, k: r.k, named: r.named, i })
  })
  out.sort((a, b) => a.k - b.k || a.i - b.i)
  return out.slice(0, limit).map(({ dapp, k, named }) => ({ dapp, k, named }))
}

/** The word shown next to a dApp: its network, else what it is. */
export const dappLabel = (d: Dapp) => d.net || DAPP_KIND_TEXT[d.kind]

/** Hosting shared by many unrelated sites: each subdomain there is its own site. */
const SHARED_HOSTS = /(^|\.)(vercel\.app|github\.io|netlify\.app|pages\.dev|web\.app|firebaseapp\.com|gitbook\.io|notion\.site|herokuapp\.com|fly\.dev|onrender\.com|webflow\.io|framer\.app|framer\.website|substack\.com|medium\.com|blogspot\.com)$/

/**
 * The site an address belongs to, for showing one app once: app.uniswap.org and uniswap.org are one site, two
 * subdomains of a shared host (x.vercel.app) are two. A rough registrable domain: the last two labels, three after
 * a two-letter country code with co/com/org/net/gov/edu/ac before it.
 */
export function siteKey(url: string): string {
  const host = hostOfUrl(url).toLowerCase().replace(/:\d+$/, '').replace(/^www\./, '')
  const parts = host.split('.')
  if (parts.length <= 2 || SHARED_HOSTS.test(host) || /^\d+(\.\d+){3}$/.test(host)) return host
  const tld = parts[parts.length - 1]
  const sld = parts[parts.length - 2]
  return parts.slice(tld.length === 2 && /^(co|com|org|net|gov|edu|ac)$/.test(sld) ? -3 : -2).join('.')
}

/**
 * The well-known dApp a site is, for its name and logo in lists: by its host, else by its site (app.uniswap.org and
 * uniswap.org). Only the address decides, so a look-alike domain gets nothing; https only.
 */
export function dappOf(url: string): Dapp | undefined {
  if (!/^https:\/\//i.test(url)) return undefined
  const host = hostOfUrl(url).toLowerCase().replace(/^www\./, '')
  const site = siteKey(url)
  return DAPPS.find((d) => hostOfUrl(d.url).toLowerCase().replace(/^www\./, '') === host) || DAPPS.find((d) => siteKey(d.url) === site)
}

/* ---------------- connected sites ---------------- */
/** Before this, a connection time is not a real one (old entries were saved with 0). */
const SINCE_MIN = Date.UTC(2024, 0, 1)
const DAY = 86_400_000
/**
 * "connected 3 days ago" for a connected site, "connected today" within its first day; nothing for an entry
 * saved without a time (or with one in the future, from a wrong clock).
 */
export function connectedAgo(at: number | undefined, now = Date.now()): string {
  if (!at || !Number.isFinite(at) || at < SINCE_MIN || at > now + 60_000) return ''
  const days = Math.floor(Math.max(0, now - at) / DAY)
  return days ? `connected ${days.toLocaleString('en-US')} ${days === 1 ? 'day' : 'days'} ago` : 'connected today'
}
