// Morpho Blue markets and MetaMorpho vaults (v1 + v2), via Morpho's public GraphQL API (no key).
import { chainKey } from '../shared/chains'
import { num, postJson } from '../net'
import { llamaLogo, makePosition, proto, type Provider } from './types'
import type { Position } from '../shared/types'

const API = 'https://blue-api.morpho.org/graphql'
let chainIds: { t: number; ids: number[] } | null = null

async function getChains(): Promise<number[]> {
  if (chainIds && Date.now() - chainIds.t < 6 * 3600_000) return chainIds.ids
  try {
    const r = await postJson<any>(API, { query: '{ chains { id } }' })
    chainIds = { t: Date.now(), ids: r.data.chains.map((c: any) => Number(c.id)) }
  } catch {
    chainIds = { t: Date.now(), ids: [1, 8453, 42161, 10, 137, 130, 999, 747474, 480, 143] }
  }
  return chainIds.ids
}

const userFields = `
  marketPositions {
    healthFactor
    market { marketId loanAsset { symbol address logoURI decimals } collateralAsset { symbol address logoURI decimals } state { supplyApy borrowApy } }
    state { supplyAssetsUsd borrowAssetsUsd collateralUsd collateral borrowAssets supplyAssets }
  }
  vaultPositions { vault { name address asset { symbol logoURI decimals } state { netApy } } state { assetsUsd assets } }
  vaultV2Positions { vault { name address asset { symbol logoURI decimals } netApy } assets assetsUsd }
`

const PROTO = proto('Morpho', { id: 'morpho', logo: llamaLogo('morpho-blue'), url: 'https://app.morpho.org' })

export const morpho: Provider = {
  id: 'morpho',
  name: 'Morpho',
  tier: 'native',
  skip: (ctx) => (!ctx.wallet.evm ? 'no EVM address' : null),
  async run(ctx) {
    const addr = ctx.wallet.evm!
    const ids = await getChains()
    const query = `{ ${ids.map((id) => `c${id}: userByAddress(address: "${addr}", chainId: ${id}) { ${userFields} }`).join('\n')} }`
    const res = await postJson<any>(API, { query }, { timeoutMs: 40000 })
    const out: Position[] = []
    const w = ctx.wallet.id
    for (const id of ids) {
      const u = res.data?.[`c${id}`]
      if (!u) continue
      const chain = chainKey(id)
      for (const p of u.marketPositions || []) {
        const s = p.state || {}
        const m = p.market
        const label = m.collateralAsset ? `${m.collateralAsset.symbol} / ${m.loanAsset.symbol}` : m.loanAsset.symbol
        const hf = num(p.healthFactor) || undefined
        const amt = (raw: unknown, dec: unknown) => num(raw) / 10 ** (num(dec) || 18)
        if (num(s.supplyAssetsUsd) > 0.01)
          out.push(makePosition({ walletId: w, source: 'morpho', chain, protocol: PROTO, kind: 'supply', label: `${label}, lending`, tokens: [{ symbol: m.loanAsset.symbol, amount: amt(s.supplyAssets, m.loanAsset.decimals), usd: num(s.supplyAssetsUsd), logo: m.loanAsset.logoURI || undefined }], apy: num(m.state?.supplyApy) }))
        if (num(s.collateralUsd) > 0.01 && m.collateralAsset)
          out.push(makePosition({ walletId: w, source: 'morpho', chain, protocol: PROTO, kind: 'supply', label: `${label}, collateral`, tokens: [{ symbol: m.collateralAsset.symbol, amount: amt(s.collateral, m.collateralAsset.decimals), usd: num(s.collateralUsd), logo: m.collateralAsset.logoURI || undefined }], healthFactor: hf }))
        if (num(s.borrowAssetsUsd) > 0.01)
          out.push(makePosition({ walletId: w, source: 'morpho', chain, protocol: PROTO, kind: 'borrow', label, tokens: [{ symbol: m.loanAsset.symbol, amount: amt(s.borrowAssets, m.loanAsset.decimals), usd: num(s.borrowAssetsUsd), logo: m.loanAsset.logoURI || undefined }], apy: num(m.state?.borrowApy), healthFactor: hf }))
      }
      for (const v of u.vaultPositions || []) {
        const usd = num(v.state?.assetsUsd)
        if (usd < 0.01) continue
        const dec = num(v.vault.asset?.decimals) || 18
        out.push(makePosition({ walletId: w, source: 'morpho', chain, protocol: PROTO, kind: 'vault', label: v.vault.name, tokens: [{ symbol: v.vault.asset?.symbol || '?', amount: num(v.state?.assets) / 10 ** dec, usd, logo: v.vault.asset?.logoURI || undefined }], apy: num(v.vault.state?.netApy), shareToken: v.vault.address || undefined }))
      }
      for (const v of u.vaultV2Positions || []) {
        const usd = num(v.assetsUsd)
        if (usd < 0.01) continue
        const dec = num(v.vault.asset?.decimals) || 18
        out.push(makePosition({ walletId: w, source: 'morpho', chain, protocol: PROTO, kind: 'vault', label: v.vault.name, tokens: [{ symbol: v.vault.asset?.symbol || '?', amount: num(v.assets) / 10 ** dec, usd, logo: v.vault.asset?.logoURI || undefined }], apy: num(v.vault.netApy), shareToken: v.vault.address || undefined }))
      }
    }
    return { positions: out }
  }
}
