// Hyperliquid L1 public info API (no key): perps, spot balances, vaults (HLP etc.), HYPE staking.
import { num, postJson } from '../net'
import { llamaLogo, makePosition, proto, type Provider } from './types'
import type { Position } from '../shared/types'

const INFO = 'https://api.hyperliquid.xyz/info'
const info = <T = any>(body: object) => postJson<T>(INFO, body, { timeoutMs: 20000 })

let spotPx: { t: number; px: Map<string, number> } | null = null
async function spotPrices(): Promise<Map<string, number>> {
  if (spotPx && Date.now() - spotPx.t < 60_000) return spotPx.px
  const [meta, ctxs] = await info<any[]>({ type: 'spotMetaAndAssetCtxs' })
  const px = new Map<string, number>([['USDC', 1]])
  const byIndex = new Map<number, string>(meta.tokens.map((t: any) => [t.index, t.name]))
  for (const u of meta.universe) {
    const [base, quote] = u.tokens
    const ctx = ctxs[u.index]
    if (quote !== 0 || !ctx) continue
    const name = byIndex.get(base)
    const p = num(ctx.midPx) || num(ctx.markPx)
    if (name && p && !px.has(name)) px.set(name, p)
  }
  spotPx = { t: Date.now(), px }
  return px
}

const HL = proto('Hyperliquid', { id: 'hyperliquid', logo: llamaLogo('hyperliquid'), url: 'https://app.hyperliquid.xyz' })
const fmt = (n: number, d = 2) => n.toLocaleString('en-US', { maximumFractionDigits: d })

export const hyperliquid: Provider = {
  id: 'hyperliquid',
  name: 'Hyperliquid',
  tier: 'native',
  skip: (ctx) => (!ctx.wallet.evm ? 'no EVM address' : null),
  async run(ctx) {
    const user = ctx.wallet.evm!.toLowerCase()
    const [perp, spot, vaults, staking, px] = await Promise.all([
      info({ type: 'clearinghouseState', user }),
      info({ type: 'spotClearinghouseState', user }),
      info<any[]>({ type: 'userVaultEquities', user }),
      info({ type: 'delegatorSummary', user }).catch(() => null),
      spotPrices()
    ])
    const out: Position[] = []
    const base = { walletId: ctx.wallet.id, source: 'hyperliquid', chain: 'hyperliquid', protocol: HL }

    const equity = num(perp?.marginSummary?.accountValue)
    if (equity > 0.005) {
      out.push(
        makePosition({
          ...base,
          kind: 'perp',
          label: 'Perp account (margin + PnL)',
          tokens: [{ symbol: 'USDC', amount: equity, usd: equity, price: 1 }],
          details: [
            { label: 'Withdrawable', value: '$' + fmt(num(perp.withdrawable)) },
            { label: 'Margin in use', value: '$' + fmt(num(perp.marginSummary?.totalMarginUsed)) }
          ]
        })
      )
    }
    for (const ap of perp?.assetPositions || []) {
      const p = ap.position
      const size = num(p.szi)
      const pnl = num(p.unrealizedPnl)
      out.push(
        makePosition({
          ...base,
          kind: 'perp',
          label: `${p.coin} ${size > 0 ? 'Long' : 'Short'} ${p.leverage?.value ?? ''}x`,
          tokens: [{ symbol: p.coin, amount: Math.abs(size), usd: 0 }],
          usd: 0, // already inside account equity
          details: [
            { label: 'Size', value: '$' + fmt(num(p.positionValue)) },
            { label: 'Entry', value: fmt(num(p.entryPx), 6) },
            { label: 'PnL', value: (pnl >= 0 ? '+$' : '−$') + fmt(Math.abs(pnl)), tone: pnl >= 0 ? 'good' : 'bad' },
            ...(p.liquidationPx ? [{ label: 'Liquidation', value: fmt(num(p.liquidationPx), 6), tone: 'warn' as const }] : [])
          ]
        })
      )
    }
    for (const b of spot?.balances || []) {
      const amount = num(b.total)
      if (!amount) continue
      const price = px.get(b.coin) ?? 0
      out.push(makePosition({ ...base, protocol: proto('Hyperliquid Spot', { id: 'hyperliquid', logo: HL.logo, url: HL.url }), kind: 'wallet', label: 'Spot', tokens: [{ symbol: b.coin, amount, price, usd: amount * price }] }))
    }
    for (const v of vaults || []) {
      const eq = num(v.equity)
      if (eq < 0.005) continue
      let name = 'Vault'
      try {
        const d = await info({ type: 'vaultDetails', vaultAddress: v.vaultAddress })
        name = d?.name || name
      } catch {
        /* name is optional */
      }
      out.push(makePosition({ ...base, kind: 'vault', label: name, tokens: [{ symbol: 'USDC', amount: eq, usd: eq, price: 1 }] }))
    }
    const hype = px.get('HYPE') ?? 0
    const staked = num(staking?.delegated) + num(staking?.undelegated) + num(staking?.totalPendingWithdrawal)
    if (staked > 0) {
      out.push(
        makePosition({
          ...base,
          kind: 'stake',
          label: 'HYPE staking',
          tokens: [{ symbol: 'HYPE', amount: staked, price: hype, usd: staked * hype }],
          details: num(staking?.totalPendingWithdrawal) ? [{ label: 'Pending withdrawal', value: fmt(num(staking.totalPendingWithdrawal)) + ' HYPE' }] : undefined
        })
      )
    }
    return { positions: out }
  }
}
