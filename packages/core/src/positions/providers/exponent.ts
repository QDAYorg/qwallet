// Exponent (Solana): Strategy Vault LP tokens and Risk-Tranching Senior/Junior LP, priced from Exponent's app API.
import { getJson, num } from '../net'
import { jupTokens } from '../prices'
import { solTokenBalances } from '../solana'
import { makePosition, proto, type Provider } from './types'
import type { PointsInfo, Position } from '../shared/types'

const API = 'https://app.exponent.finance/api'
const PROTO = proto('Exponent', { id: 'exponent', logo: 'https://icons.llamao.fi/icons/protocols/exponent?w=64&h=64', url: 'https://app.exponent.finance' })
const LOOPSCALE = proto('Loopscale', { id: 'loopscale', logo: 'https://icons.llamao.fi/icons/protocols/loopscale?w=64&h=64', url: 'https://app.loopscale.com' })
const USD_SYNTH = 'USD1111111111111111111111111111111111111111'

let cache: { t: number; strategies: any[]; tranching: any[]; svPoints: any[] } | null = null
async function catalog() {
  if (cache && Date.now() - cache.t < 10 * 60_000) return cache
  const [s, t, p] = await Promise.all([
    getJson<any>(`${API}/strategies/managed`, { timeoutMs: 40000 }),
    getJson<any>(`${API}/tranching-markets`, { timeoutMs: 40000 }),
    getJson<any>(`${API}/points/strategy-vault/config`).catch(() => [])
  ])
  const arr = (x: any) => (Array.isArray(x) ? x : x?.data || [])
  cache = { t: Date.now(), strategies: arr(s), tranching: arr(t), svPoints: arr(p) }
  return cache
}

const platformName = (p: string) =>
  ({ onrefinance: 'OnRe Points', hylo: 'Hylo XP', kamino: 'Kamino Points', loopscale: 'Loopscale Points' })[p] || `${p.charAt(0).toUpperCase()}${p.slice(1)} Points`

export const exponent: Provider = {
  id: 'exponent',
  name: 'Exponent (vaults + tranching)',
  tier: 'native',
  skip: (ctx) => (!ctx.wallet.sol ? 'no Solana address' : null),
  async run(ctx) {
    const owner = ctx.wallet.sol!
    const [cat, balances] = await Promise.all([catalog(), solTokenBalances(owner)])
    const out: Position[] = []
    const quoteMints = new Set<string>()
    for (const m of cat.tranching) if (m.quoteAssetMint) quoteMints.add(m.quoteAssetMint)
    for (const v of cat.strategies) if (v.quoteToken?.underlyingMint && v.quoteToken.underlyingMint !== USD_SYNTH) quoteMints.add(v.quoteToken.underlyingMint)
    const heldMints = [...balances.keys()]
    const tokens = await jupTokens([...quoteMints].filter(Boolean).concat(heldMints.filter((m) => cat.tranching.some((t) => t.mintBase === m))))
    const priceOf = (mint?: string) => (!mint || mint === USD_SYNTH ? 1 : tokens.get(mint)?.usdPrice ?? 0)

    // Strategy vaults: LP token sits in the wallet.
    for (const v of cat.strategies) {
      const amount = balances.get(v.lpMint) || 0
      if (amount <= 0) continue
      const usd = amount * num(v.lpPrice) * priceOf(v.quoteToken?.underlyingMint)
      const points: PointsInfo[] = (v.pointsBoosts || []).map((b: any) => {
        const cfg = cat.svPoints.find((c: any) => c.platform === b.platform)
        const perDay = cfg ? usd * num(cfg.points_per_day) * num(b.multiplier) : undefined
        return { program: b.name ? `${b.name} Points`.replace(/Points Points$/, 'Points') : platformName(b.platform), multiplier: num(b.multiplier) || undefined, perDay, url: 'https://app.exponent.finance' }
      })
      out.push(
        makePosition({
          walletId: ctx.wallet.id,
          source: 'exponent',
          chain: 'solana',
          // Vaults curated by Loopscale are shown in the Loopscale app as Earn vaults.
          protocol: /loopscale/i.test(v.strategistName || '') ? LOOPSCALE : PROTO,
          kind: 'vault',
          label: /loopscale/i.test(v.strategistName || '') ? `Earn: ${v.name}` : `${v.name} (${v.strategistName || 'Strategy Vault'})`,
          tokens: [{ symbol: v.lpToken?.ticker || 'LP', name: v.lpToken?.name, amount, usd, price: usd / amount, logo: v.lpToken?.imageUrl, address: v.lpMint }],
          apy: num(v.apy?.current ?? v.apy?.['7d']) || undefined,
          details: [{ label: 'Share price', value: num(v.lpPrice).toFixed(4) + ' ' + (v.quoteToken?.ticker || 'USD') }],
          points: /loopscale/i.test(v.strategistName || '') ? [...points, { program: 'Loopscale Points', url: 'https://app.loopscale.com/points', note: 'accruing; the exact balance shows after you sign in on the site' }] : points,
          receiptMint: v.lpMint
        })
      )
    }

    // Risk tranching: Senior / Junior LP tokens in the wallet.
    for (const m of cat.tranching) {
      for (const side of ['senior', 'junior'] as const) {
        const mint = side === 'senior' ? m.mintLpSenior : m.mintLpJunior
        const amount = balances.get(mint) || 0
        if (amount <= 0) continue
        const lpPrice = num(side === 'senior' ? m.srLpPriceNetAsset : m.jrLpPriceNetAsset)
        const usd = amount * lpPrice * priceOf(m.quoteAssetMint)
        const boost = side === 'senior' ? m.seniorPointsBoost : (m.juniorPointsBoosts || [])[0]
        const points: PointsInfo[] = boost
          ? [{ program: boost.pointsName || platformName(boost.platform), multiplier: num(boost.multiplier) || undefined, perDay: boost.type === 'usd' ? usd * num(boost.pointsPerDay) * num(boost.multiplier) : undefined, url: 'https://app.exponent.finance' }]
          : []
        const sym = `${side === 'senior' ? 'sr' : 'jr'}${m.baseTokenSymbol}`
        out.push(
          makePosition({
            walletId: ctx.wallet.id,
            source: 'exponent',
            chain: 'solana',
            protocol: PROTO,
            kind: 'vault',
            label: `${side === 'senior' ? 'Senior' : 'Junior'} tranche ${m.platformName || m.baseTokenSymbol}`,
            tokens: [{ symbol: sym, amount, usd, price: usd / amount, logo: `https://cdn.exponent.finance/tokens/${mint}.svg?v=v2`, address: mint }],
            apy: num(side === 'senior' ? m.seniorApy : m.juniorApy) || undefined,
            details: [
              { label: 'Junior coverage', value: (num(m.coverageRatio) * 100).toFixed(0) + '%' },
              { label: 'Utilization', value: num(m.utilizationPct).toFixed(0) + '%' }
            ],
            points,
            receiptMint: mint
          })
        )
      }
    }
    return { positions: out }
  }
}
