// Exact redemption rates for yield tokens whose DEX price is unreliable (thin liquidity).
import { getJson } from './net'
import { solRpc } from './solana'

interface Rate {
  /** units of the underlying per 1 token */
  rate: number
  underlying: string
  /** underlying is a dollar stablecoin: value it at $1 like deposits are */
  stable?: boolean
  /** dollars per token from the protocol itself, for when the underlying has no price at hand */
  usd?: number
}

const cache = new Map<string, { t: number; r: Rate | null }>()

/** Unitas sUSDu: USDu held by the staking vault divided by sUSDu supply. */
async function unitas(): Promise<Rate | null> {
  const VAULT_OWNER = 'ENcCimzGPU6dNih1qnsSShTYBu9rRERnF4Wwx7BVVt7h'
  const USDU = '9ckR7pPPvyPadACDTzLwK2ZAEeUJ3qGSnzPs8bVaHrSy'
  const SUSDU = '9iq5Q33RSiz1WcupHAQKbHBZkpn92UxBG2HfPWAZhMCa'
  const [held, supply] = await Promise.all([
    solRpc<any>('getTokenAccountsByOwner', [VAULT_OWNER, { mint: USDU }, { encoding: 'jsonParsed' }]),
    solRpc<any>('getTokenSupply', [SUSDU])
  ])
  const assets = Math.max(0, ...(held?.value || []).map((a: any) => parseFloat(a.account.data.parsed.info.tokenAmount.uiAmountString)))
  const shares = parseFloat(supply?.value?.uiAmountString || '0')
  if (!assets || !shares) return null
  const rate = assets / shares
  return rate > 0.9 && rate < 3 ? { rate, underlying: USDU, stable: true } : null
}

/** Hylo eHYUSD: its exchange rate to hyUSD, as used by Exponent's eHYUSD markets. */
async function hyloEarn(): Promise<Rate | null> {
  const list = await getJson<any>('https://app.exponent.finance/api/tranching-markets', { timeoutMs: 30000 })
  const m = (Array.isArray(list) ? list : list?.data || []).find((x: any) => x.mintBase === 'HnnGv3HrSqjRpgdFmx7vQGjntNEoex1SU4e9Lxcxuihz')
  const rate = Number(m?.currentSyExchangeRate)
  return rate > 0.9 && rate < 5 ? { rate, underlying: '5YMkXAYccHSGnHn9nob9xEvv6Pvka9DZWH7nTbotTu9E', stable: true } : null
}

/** Reflect USDC+: Reflect's own rate for the receipt token, 1e9-scaled (its DEX pool is a few thousand dollars deep). */
async function reflectUsdcPlus(): Promise<Rate | null> {
  const r = await getJson<any>('https://prod.api.reflect.money/stablecoin/0/exchange-rate', { timeoutMs: 10000 })
  const rate = Number(r?.data?.receipt) / 1e9
  return rate > 0.9 && rate < 3 ? { rate, underlying: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v', stable: true } : null
}

/** Reflect Protect senior tranche: the collateral its own account holds divided by the tranche tokens issued
 *  (a deposit of 582.40 syrupUSDC minted 663.45 pSyrupUSDC: 0.8778 each). The share has no market price at all. */
function reflectSenior(tranche: string, share: string, collateral: string) {
  return async (): Promise<Rate | null> => {
    const [held, supply] = await Promise.all([
      solRpc<any>('getTokenAccountsByOwner', [tranche, { mint: collateral }, { encoding: 'jsonParsed' }]),
      solRpc<any>('getTokenSupply', [share])
    ])
    const assets = (held?.value || []).reduce((n: number, a: any) => n + parseFloat(a.account.data.parsed.info.tokenAmount.uiAmountString || '0'), 0)
    const shares = parseFloat(supply?.value?.uiAmountString || '0')
    if (!assets || !shares) return null
    const rate = assets / shares
    return rate > 0.3 && rate < 3 ? { rate, underlying: collateral } : null
  }
}

const SOURCES: Record<string, () => Promise<Rate | null>> = {
  usd63SVWcKqLeyNHpmVhZGYAqfE5RHE8jwqjRA2ida2: reflectUsdcPlus,
  '9iq5Q33RSiz1WcupHAQKbHBZkpn92UxBG2HfPWAZhMCa': unitas,
  HnnGv3HrSqjRpgdFmx7vQGjntNEoex1SU4e9Lxcxuihz: hyloEarn
}

/** Who issues Reflect's tokens (USDC+, the Protect tranches) on Solana. */
export const REFLECT_DEV = 'KuBAWM6pZ43ip8b7eB3kjJwUqdPwYpSuoCFkn4bcLgw'
/**
 * Protect tranche tokens known ahead: name, tranche account and collateral. They are found without Jupiter or a
 * node (so the position stays in the list when either one fails); any other tranche is still found from the token.
 */
export const REFLECT_TRANCHES: Record<string, { symbol: string; name: string; tranche: string; collateral: string }> = {
  sro4agJ6nJ89MJgj2DfDdx8zXVqSyZfCZjbhBfQaJU5: { symbol: 'pSyrupUSDC', name: 'Protected SyrupUSDC', tranche: 'FD4YydhzPpSmXwnHsX1oJBE4er4m9mg4ezaBN9cXgQbz', collateral: 'AvZZF1YaZDziPY2RCK4oJrRVrbN3mTD9NL24hPeaZeUj' },
  SRcbNRqXP585fbxMNo2NkCbrgjZNZv9y8JMcwXonUap: { symbol: 'pEHYUSD', name: 'Protected Earn Hylo USD', tranche: 'DHEFndu3LxDkuQSzxz5HQ1N2UEm2c6evRzRSsyLL8S7i', collateral: 'HnnGv3HrSqjRpgdFmx7vQGjntNEoex1SU4e9Lxcxuihz' }
}
/** A Reflect Protect tranche token (pSyrupUSDC, pEHYUSD…): Reflect issued it and calls it «Protected …». */
export const isReflectProtected = (t?: { id?: string; name?: string; dev?: string } | null, mint?: string) =>
  (!!mint && !!REFLECT_TRANCHES[mint]) || (!!t && t.dev === REFLECT_DEV && /^protected\b/i.test(t.name || ''))

/** The tranche account of a Protect token: its mint authority, which never changes (read once). */
const trancheOf = new Map<string, string>(Object.entries(REFLECT_TRANCHES).map(([m, x]) => [m, x.tranche]))
async function reflectTranche(mint: string): Promise<string | null> {
  const known = trancheOf.get(mint)
  if (known) return known
  const m = await solRpc<any>('getAccountInfo', [mint, { encoding: 'jsonParsed' }])
  const tranche = m?.value?.data?.parsed?.info?.mintAuthority
  if (tranche) trancheOf.set(mint, tranche)
  return tranche || null
}
/** Reflect's own numbers for a senior tranche (rates, yield), shared for a minute. */
const statsCache = new Map<string, { t: number; p: Promise<any> }>()
function trancheStats(tranche: string): Promise<any> {
  const c = statsCache.get(tranche)
  if (c && Date.now() - c.t >= 0 && Date.now() - c.t < 60_000) return c.p
  const p = getJson<any>(`https://prod.api.reflect.money/tranches/senior/${tranche}/stats`, { timeoutMs: 10000, retries: 2 }).then((r) => r?.data ?? null)
  statsCache.set(tranche, { t: Date.now(), p })
  p.catch(() => statsCache.delete(tranche))
  return p
}

/** A Protect tranche token's yearly yield as Reflect's own site shows it: the 7-day yield of the tranche plus the
 *  boosted airdrops paid to its holders (syrupUSDC, eHYUSD…), as a fraction (0.1239 = 12.39%). */
export async function reflectProtectedApy(mint: string): Promise<number | null> {
  const tranche = await reflectTranche(mint)
  if (!tranche) return null
  const d = await trancheStats(tranche)
  const base = Number(d?.apy_bps_7d ?? d?.apy_bps)
  if (!Number.isFinite(base)) return null
  const boost = (d?.apyBreakdown?.additionalIncentives || [])
    .filter((x: any) => x?.type === 'boosted_apy' && Number.isFinite(Number(x.apyBps)))
    .reduce((a: number, x: any) => a + Number(x.apyBps), 0)
  const apy = (base + boost) / 10000
  return apy > -1 && apy < 5 ? apy : null
}

/** Reflect's own dollar value of one tranche token (1e4-scaled), or undefined. */
async function reflectUsd(tranche: string): Promise<number | undefined> {
  const d = await trancheStats(tranche).catch(() => null)
  const usd = Number(d?.exchange_rate_usdc) / 1e4
  return usd > 0.3 && usd < 5 ? usd : undefined
}

/** Any Protect tranche: the collateral its account holds per token issued (on chain), with Reflect's own dollar
 *  value beside it; Reflect's value alone when the node does not answer. */
async function reflectProtected(mint: string): Promise<Rate | null> {
  const tranche = await reflectTranche(mint)
  if (!tranche) return null
  const usd = reflectUsd(tranche)
  const onChain = await reflectOnChain(mint, tranche).catch(() => null)
  if (onChain) return { ...onChain, usd: await usd }
  const u = await usd
  return u ? { rate: u, underlying: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v', stable: true } : null
}

async function reflectOnChain(mint: string, tranche: string): Promise<Rate | null> {
  const collateral = REFLECT_TRANCHES[mint]?.collateral
  if (collateral) return reflectSenior(tranche, mint, collateral)()
  const lists = await Promise.all(
    ['TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA', 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb'].map((programId) =>
      solRpc<any>('getTokenAccountsByOwner', [tranche, { programId }, { encoding: 'jsonParsed' }]).catch(() => null)
    )
  )
  let best: { mint: string; amount: number } | null = null
  for (const l of lists)
    for (const a of l?.value || []) {
      const i = a.account?.data?.parsed?.info
      const amount = parseFloat(i?.tokenAmount?.uiAmountString || '0')
      if (i?.mint && i.mint !== mint && amount > (best?.amount || 0)) best = { mint: i.mint, amount }
    }
  return best ? reflectSenior(tranche, mint, best.mint)() : null
}

export function hasRate(mint: string, t?: { name?: string; dev?: string } | null) {
  return !!SOURCES[mint] || isReflectProtected(t, mint)
}

/** a rate read is used for ten minutes; a failed read is asked again after half a minute, the last good rate
 *  standing in for up to a day meanwhile (so a public node that fails now and then does not empty the position) */
const FRESH_MS = 10 * 60_000
const RETRY_MS = 30_000
const STAND_IN_MS = 24 * 3600_000
const lastGood = new Map<string, { t: number; r: Rate }>()

export async function redemptionRate(mint: string, t?: { name?: string; dev?: string } | null): Promise<Rate | null> {
  const fn = SOURCES[mint] || (isReflectProtected(t, mint) ? () => reflectProtected(mint) : undefined)
  if (!fn) return null
  const now = Date.now()
  const c = cache.get(mint)
  if (c && now - c.t >= 0 && now - c.t < (c.r ? FRESH_MS : RETRY_MS)) return c.r ?? standIn(mint, now)
  const r = await fn().catch(() => null)
  cache.set(mint, { t: now, r })
  if (r) lastGood.set(mint, { t: now, r })
  return r ?? standIn(mint, now)
}
function standIn(mint: string, now: number): Rate | null {
  const g = lastGood.get(mint)
  return g && now - g.t >= 0 && now - g.t < STAND_IN_MS ? g.r : null
}
