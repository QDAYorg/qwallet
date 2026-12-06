// Fills in missing APYs from DefiLlama's free yields API (yields.llama.fi), which covers ~15k pools.
import type { Position } from './shared/types'
import { chainMeta } from './shared/chains'
import { getJson } from './net'
import { reflectProtectedApy } from './rates'

interface Pool {
  chain: string
  project: string
  symbol: string
  tvlUsd: number
  apy: number | null
  underlyingTokens?: string[] | null
}

let cache: { t: number; pools: Pool[] } | null = null
async function pools(): Promise<Pool[]> {
  if (cache && Date.now() - cache.t < 3600_000) return cache.pools
  const r = await getJson<{ data: Pool[] }>('https://yields.llama.fi/pools', { timeoutMs: 60000 })
  cache = { t: Date.now(), pools: r.data || [] }
  return cache.pools
}

/**
 * The whole list is about 10 MB. With a store, a small copy of the pools the positions need (their protocols on their
 * chains) is kept between runs and used for POOLS_TTL; the whole list is fetched again only for a protocol or chain
 * the copy does not cover, or once it is older.
 */
export interface PoolStore {
  get(key: string): Promise<string | null | undefined>
  set(key: string, value: string): Promise<void>
}
let store: PoolStore | null = null
export const setPoolStore = (s: PoolStore | null) => void (store = s)
export const POOLS_KEY = 'positions.pools'
export const POOLS_TTL = 3 * 3600_000
const MAX_KEPT_POOLS = 1500
type Kept = { t: number; pairs: string[]; pools: Pool[] }
async function readKept(): Promise<Kept | null> {
  try {
    const raw = await store?.get(POOLS_KEY)
    const x = raw ? (JSON.parse(raw) as Kept) : null
    return x && typeof x.t === 'number' && Array.isArray(x.pairs) && Array.isArray(x.pools) ? x : null
  } catch {
    return null
  }
}
/** "slug|chain" pairs a pool can answer for */
const pairOk = (x: Pool, pairs: string[]) => pairs.some((pair) => {
  const [slug, chain] = pair.split('|')
  return x.chain.toLowerCase() === chain && (x.project === slug || x.project.startsWith(slug + '-'))
})
async function poolsFor(pairs: string[]): Promise<Pool[]> {
  const kept = store ? await readKept() : null
  if (kept && Date.now() - kept.t >= 0 && Date.now() - kept.t < POOLS_TTL && pairs.every((p) => kept.pairs.includes(p))) return kept.pools
  let all: Pool[]
  try {
    all = await pools()
  } catch (e) {
    // the network is down: an older copy is still better than no yield at all
    if (kept) return kept.pools
    throw e
  }
  if (store) {
    const cover = [...new Set([...pairs, ...(kept && Date.now() - kept.t < POOLS_TTL ? kept.pairs : [])])]
    const slim = all
      .filter((x) => x.apy != null && pairOk(x, cover))
      .sort((a, b) => b.tvlUsd - a.tvlUsd)
      .slice(0, MAX_KEPT_POOLS)
      .map(({ chain, project, symbol, tvlUsd, apy, underlyingTokens }) => ({ chain, project, symbol, tvlUsd, apy, underlyingTokens }))
    await store.set(POOLS_KEY, JSON.stringify({ t: Date.now(), pairs: cover, pools: slim } satisfies Kept)).catch(() => undefined)
  }
  return all
}

// The wallet's protocol id, and the DefiLlama project slugs for it.
const PROJECTS: Record<string, string[]> = {
  marginfi: ['project-0', 'marginfi-lending', 'marginfi'],
  unitas: ['unitas-usdu', 'unitas'],
  kamino: ['kamino-lend', 'kamino-liquidity'],
  jupiter: ['jupiter-lend'],
  hylo: ['hylo-lsts', 'hylo'],
  onre: ['onre'],
  loopscale: ['loopscale-lending'],
  aave: ['aave-v3'],
  spark: ['sparklend'],
  morpho: ['morpho-blue', 'morpho-v1'],
  infinifi: ['infinifi'],
  ethena: ['ethena-usde'],
  lido: ['lido'],
  sky: ['sky-lending', 'sky'],
  reflect: ['reflect-tranches']
}

const llamaChain = (key: string) => (key === 'bsc' ? 'BSC' : chainMeta(key).name.replace('BNB Chain', 'BSC').replace('zkSync Era', 'zkSync Era'))

/** Sets `apy` on positions that have none, using the best-matching DefiLlama pool (largest TVL). */
export async function fillApys(positions: Position[]): Promise<void> {
  // Reflect Protect: the yield its own site shows (tranche yield + the airdrops to its holders), straight from Reflect
  await Promise.all(
    positions
      .filter((p) => !p.apy && p.protocol.id === 'reflect' && p.chain === 'solana' && /^p[A-Z]/.test(p.tokens[0]?.symbol || '') && p.tokens[0]?.address)
      .map(async (p) => {
        const apy = await reflectProtectedApy(p.tokens[0].address!).catch(() => null)
        if (apy != null) p.apy = apy
      })
  )
  const need = positions.filter((p) => !p.apy && ['supply', 'vault', 'stake', 'lp'].includes(p.kind) && p.protocol.id !== 'wallet')
  if (!need.length) return
  let all: Pool[]
  try {
    all = await poolsFor([...new Set(need.flatMap((p) => (PROJECTS[p.protocol.id] || [p.protocol.id]).map((s) => `${s}|${llamaChain(p.chain).toLowerCase()}`)))])
  } catch {
    return
  }
  for (const p of need) {
    const slugs = PROJECTS[p.protocol.id] || [p.protocol.id]
    const chain = llamaChain(p.chain).toLowerCase()
    const t = p.tokens[0]
    if (!t) continue
    const addr = t.address?.toLowerCase()
    const sym = t.symbol.toUpperCase()
    // Reflect Protect lists its tranches by the collateral (SYRUPUSDC, EHYUSD); the token is that with a «p» in front.
    // The senior tranche (the token people hold) is the larger pool of the two, so the largest-TVL pick below finds it.
    const collateral = p.protocol.id === 'reflect' && /^P[A-Z]/.test(sym) ? sym.slice(1) : undefined
    const cands = all.filter(
      (x) =>
        x.chain.toLowerCase() === chain &&
        slugs.some((s) => x.project === s || x.project.startsWith(s + '-')) &&
        x.apy != null &&
        (x.symbol.toUpperCase() === sym || (!!collateral && x.symbol.toUpperCase() === collateral) || (!!addr && (x.underlyingTokens || []).some((u) => u.toLowerCase() === addr) && !x.symbol.includes('-')))
    )
    if (!cands.length) continue
    const best = cands.sort((a, b) => b.tvlUsd - a.tvlUsd)[0]
    p.apy = (best.apy || 0) / 100
  }
}
