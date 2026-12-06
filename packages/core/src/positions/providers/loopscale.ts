// Loopscale (Solana): lending vault deposits and loans / loops, via Loopscale's public API (no key). The API gives
// each position's PnL (so what was put in) and its start time (since when), so these need no history run.
import { num, postJson } from '../net'
import { jupTokens } from '../prices'
import { llamaLogo, makePosition, proto, type Provider } from './types'
import type { PointsInfo, Position } from '../shared/types'

const API = 'https://tars.loopscale.com/v1'
const PROTO = proto('Loopscale', { id: 'loopscale', logo: llamaLogo('loopscale'), url: 'https://app.loopscale.com' })
const POINTS: PointsInfo = { program: 'Loopscale Points', url: 'https://app.loopscale.com/points', note: 'accruing; the exact balance shows after you sign in on the site' }

/** a start time from the API (unix seconds) when it is one: after Solana's launch and not in the future */
const when = (t: unknown): number | undefined => {
  const n = num(t)
  return n > 1_577_836_800 && n * 1000 <= Date.now() + 86_400_000 ? Math.floor(n) : undefined
}

const vaultNames = new Map<string, string>()
async function names(addresses: string[]) {
  const want = addresses.filter((a) => !vaultNames.has(a))
  if (!want.length) return
  try {
    const r = await postJson<any>(`${API}/markets/lending_vaults/info`, { page: 0, pageSize: 50, vaultAddresses: want })
    for (const v of r.lendVaults || []) {
      const addr = v.vault?.address || v.vaultMetadata?.vaultAddress
      if (addr && v.vaultMetadata?.name) vaultNames.set(addr, v.vaultMetadata.name)
    }
  } catch {
    /* names are cosmetic */
  }
}

export const loopscale: Provider = {
  id: 'loopscale',
  name: 'Loopscale',
  tier: 'native',
  skip: (ctx) => (!ctx.wallet.sol ? 'no Solana address' : null),
  async run(ctx) {
    const user = ctx.wallet.sol!
    const w = ctx.wallet.id
    const [vaults, loans, rewards] = await Promise.all([
      postJson<any>(`${API}/markets/lending_vaults/user/v2`, { userAddress: user }),
      postJson<any>(`${API}/markets/loans/info`, { borrowers: [user], page: 0, pageSize: 20 }),
      // pending vault rewards: { vault: { stakeAccount: { mint: { pendingRewards, claimedRewards } } } }
      postJson<any>(`${API}/markets/lending_vaults/pnl/rewards`, { userAddress: user }, { headers: { 'user-wallet': user } }).catch(() => ({}))
    ])
    const pendingByVault = new Map<string, Map<string, number>>()
    for (const [vault, stakes] of Object.entries<any>(rewards || {}))
      for (const byMint of Object.values<any>(stakes || {}))
        for (const [mint, r] of Object.entries<any>(byMint || {})) {
          const m = pendingByVault.get(vault) || new Map<string, number>()
          m.set(mint, (m.get(mint) || 0) + num(r.pendingRewards))
          pendingByVault.set(vault, m)
        }
    const vItems: any[] = vaults?.items || []
    const lItems: any[] = (loans?.items || []).filter((l: any) => !l.loan?.closed)
    const mints = [
      ...vItems.map((v) => v.principalMint),
      ...lItems.flatMap((l) => [l.principalMint, ...(l.collateral || []).map((c: any) => c.assetMint)]),
      ...[...pendingByVault.values()].flatMap((m) => [...m.keys()])
    ].filter(Boolean)
    const [tokens] = await Promise.all([jupTokens(mints), names(vItems.map((v) => v.vaultAddress))])
    const out: Position[] = []

    for (const v of vItems) {
      const usd = num(v.positionValueUsd)
      if (usd < 0.005) continue
      const t = tokens.get(v.principalMint)
      const price = t?.usdPrice || 1
      // when the deposit was made (unix seconds), the rewards' start too
      const since = when(v.startTime)
      // claimable reward tokens (part of the reward APY), valued now
      let rewardsUsd = 0
      for (const [mint, raw] of pendingByVault.get(v.vaultAddress) || []) {
        const rt = tokens.get(mint)
        const amount = raw / 10 ** (rt?.decimals ?? 6)
        const rUsd = amount * (rt?.usdPrice ?? 0)
        if (amount <= 0) continue
        rewardsUsd += rUsd
        out.push(makePosition({ walletId: w, source: 'loopscale', chain: 'solana', protocol: PROTO, kind: 'reward', label: vaultNames.get(v.vaultAddress) || 'Lending vault', tokens: [{ symbol: rt?.symbol || '?', amount, usd: rUsd, price: rt?.usdPrice, logo: rt?.icon, address: mint }], earned: rUsd, invested: 0, since }))
      }
      out.push(
        makePosition({
          walletId: w,
          source: 'loopscale',
          chain: 'solana',
          protocol: PROTO,
          kind: 'vault',
          label: vaultNames.get(v.vaultAddress) || 'Lending vault',
          tokens: [{ symbol: t?.symbol || '?', amount: usd / price, usd, price, logo: t?.icon, address: v.principalMint }],
          apy: num(v.totalApy) || undefined,
          details: [
            ...(num(v.rewardApy) ? [{ label: 'Of which rewards', value: (num(v.rewardApy) * 100).toFixed(2) + '%' }] : []),
            ...(num(v.deployedValueUsd) ? [{ label: 'Lent out', value: '$' + num(v.deployedValueUsd).toFixed(0) }] : [])
          ],
          points: [POINTS],
          earned: v.pnlUsd !== undefined ? num(v.pnlUsd) : undefined,
          invested: v.pnlUsd !== undefined ? usd - num(v.pnlUsd) : undefined,
          since
        })
      )
    }

    for (const l of lItems) {
      let colUsd = num(l.collateralUsd)
      const debtUsd = num(l.principalUsd) + num(l.interestAccruedUsd)
      const ledger = (l.ledgers || [])[0] || {}
      const lqt = num(ledger.lqtRatios?.[0]) / 1e6 || 0.85
      const pt = tokens.get(l.principalMint)
      const col = (l.collateral || []).map((c: any) => {
        const t = tokens.get(c.assetMint)
        const amount = num(c.amount) / 10 ** (t?.decimals ?? 6)
        // our price (exact redemption rate where known) first, Loopscale's own valuation as fallback
        const usd = t?.usdPrice ? amount * t.usdPrice : num((l.collateralBreakdown || []).find((b: any) => b.assetIdentifier === c.assetIdentifier)?.usd)
        return { symbol: t?.symbol || c.assetMint.slice(0, 4), amount, usd, price: t?.usdPrice, logo: t?.icon, address: c.assetMint }
      })
      if (col.length && col.every((c: any) => c.usd > 0)) colUsd = col.reduce((s: number, c: any) => s + c.usd, 0)
      const hf = debtUsd > 0 ? (colUsd * lqt) / debtUsd : undefined
      const isLoop = (l.ledgers || []).some((x: any) => x.isLoop)
      const label = `${isLoop ? 'Loop' : 'Loan'} ${col.map((c: any) => c.symbol).join('+')} / ${pt?.symbol || '?'}`
      const endTime = num(ledger.endTime)
      const details = [
        { label: 'LTV', value: ((debtUsd / Math.max(colUsd, 1e-9)) * 100).toFixed(1) + '%' },
        { label: 'Liquidation at LTV', value: (lqt * 100).toFixed(0) + '%', tone: 'warn' as const },
        ...(endTime ? [{ label: 'Due', value: new Date(endTime * 1000).toLocaleDateString('en-US', { day: 'numeric', month: 'short' }), tone: endTime * 1000 - Date.now() < 3 * 86400_000 ? ('bad' as const) : undefined }] : [])
      ]
      const colApy = num(l.collateralYieldPct)
      const borrowApy = num(ledger.apy) / 1e6
      // when the loan was opened (unix seconds)
      const since = when(l.loan?.startTime) ?? when(ledger.startTime)
      if (isLoop) {
        // A loop borrows against itself: show one position worth collateral minus its own debt.
        const net = colUsd - debtUsd
        const lev = net > 0 ? colUsd / net : 0
        const netApy = net > 0 ? (colUsd * colApy - debtUsd * borrowApy) / net : undefined
        out.push(
          makePosition({
            walletId: w,
            source: 'loopscale',
            chain: 'solana',
            protocol: PROTO,
            kind: 'loop',
            label: `Leverage ${lev.toFixed(2)}×`,
            tokens: col,
            usd: net,
            apy: netApy,
            healthFactor: hf,
            details: [
              { label: 'Collateral', value: '$' + colUsd.toFixed(2) },
              { label: `Loan ${pt?.symbol || ''}`.trim(), value: '$' + debtUsd.toFixed(2) + ` at ${(borrowApy * 100).toFixed(2)}%` },
              ...details
            ],
            points: [POINTS],
            earned: l.pnlUsd !== undefined ? num(l.pnlUsd) : undefined,
            invested: l.pnlUsd !== undefined ? net - num(l.pnlUsd) : undefined,
            since
          })
        )
        continue
      }
      out.push(makePosition({ walletId: w, source: 'loopscale', chain: 'solana', protocol: PROTO, kind: 'supply', label: `${label}, collateral`, tokens: col, usd: colUsd, apy: colApy || undefined, healthFactor: hf, details, points: [POINTS], since }))
      if (debtUsd > 0.005) {
        const price = pt?.usdPrice || 1
        out.push(makePosition({ walletId: w, source: 'loopscale', chain: 'solana', protocol: PROTO, kind: 'borrow', label, tokens: [{ symbol: pt?.symbol || '?', amount: debtUsd / price, usd: debtUsd, price, logo: pt?.icon, address: l.principalMint }], apy: num(ledger.apy) / 1e6 || undefined, healthFactor: hf }))
      }
    }
    return { positions: out }
  }
}
