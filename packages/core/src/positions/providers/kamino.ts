// Kamino: Lend obligations in every market + Earn vaults (kVaults), via Kamino's public API (no key).
import { getJson, num, pool } from '../net'
import { jupTokens } from '../prices'
import { llamaLogo, makePosition, proto, type Provider } from './types'
import type { Position } from '../shared/types'

const API = 'https://api.kamino.finance'
const PROTO = proto('Kamino', { id: 'kamino', logo: llamaLogo('kamino'), url: 'https://app.kamino.finance' })
const SF = 2 ** 60
const NULL_KEY = '11111111111111111111111111111111'

const sf = (v: unknown) => {
  try {
    return Number(BigInt(String(v ?? '0'))) / SF
  } catch {
    return num(v)
  }
}

let marketsCache: { t: number; list: { lendingMarket: string; name: string }[] } | null = null
async function markets() {
  if (marketsCache && Date.now() - marketsCache.t < 6 * 3600_000) return marketsCache.list
  const list = await getJson<any[]>(`${API}/v2/kamino-market`)
  marketsCache = { t: Date.now(), list: list.map((m) => ({ lendingMarket: m.lendingMarket, name: m.name })) }
  return marketsCache.list
}

const reserveCache = new Map<string, { t: number; map: Map<string, any> }>()
async function reserves(market: string) {
  const c = reserveCache.get(market)
  if (c && Date.now() - c.t < 15 * 60_000) return c.map
  const list = await getJson<any[]>(`${API}/kamino-market/${market}/reserves/metrics`)
  const map = new Map<string, any>(list.map((r) => [r.reserve, r]))
  reserveCache.set(market, { t: Date.now(), map })
  return map
}

const vaultCache = new Map<string, { t: number; v: any }>()
async function vaultInfo(address: string) {
  const c = vaultCache.get(address)
  if (c && Date.now() - c.t < 3600_000) return c.v
  const v = await getJson<any>(`${API}/kvaults/vaults/${address}`).catch(() => null)
  if (v) vaultCache.set(address, { t: Date.now(), v })
  return v
}

function decodeName(v: any): string | undefined {
  const n = v?.state?.name
  if (!n) return undefined
  if (typeof n === 'string') return n.replace(/\0/g, '').trim() || undefined
  if (Array.isArray(n)) return String.fromCharCode(...n.filter((x: number) => x > 0)).trim() || undefined
  return undefined
}

export const kamino: Provider = {
  id: 'kamino',
  name: 'Kamino (Lend + Earn)',
  tier: 'native',
  skip: (ctx) => (!ctx.wallet.sol ? 'no Solana address' : null),
  async run(ctx) {
    const owner = ctx.wallet.sol!
    const w = ctx.wallet.id
    const out: Position[] = []
    const ms = await markets()

    // Lending obligations, market by market.
    const obligations = await pool(ms, 4, async (m) => {
      try {
        const list = await getJson<any[]>(`${API}/kamino-market/${m.lendingMarket}/users/${owner}/obligations`)
        return { m, list: Array.isArray(list) ? list : [] }
      } catch {
        return { m, list: [] as any[] }
      }
    })
    for (const { m, list } of obligations) {
      if (!list.length) continue
      const rmap = await reserves(m.lendingMarket).catch(() => new Map<string, any>())
      const mints = [...rmap.values()].map((r) => r.liquidityTokenMint)
      const tokens = await jupTokens(mints)
      for (const ob of list) {
        const st = ob.state || {}
        const stats = ob.refreshedStats || {}
        const ltv = num(stats.loanToValue)
        const liqLtv = num(stats.liquidationLtv)
        const hf = ltv > 0 && liqLtv > 0 ? liqLtv / ltv : undefined
        const tag = ob.humanTag && ob.humanTag !== 'Vanilla' ? ` (${ob.humanTag})` : ''
        const label = `${m.name}${tag}`
        let added = 0
        for (const d of st.deposits || []) {
          if (!d.depositReserve || d.depositReserve === NULL_KEY) continue
          const usd = sf(d.marketValueSf)
          if (usd < 0.005) continue
          const r = rmap.get(d.depositReserve)
          const t = r ? tokens.get(r.liquidityTokenMint) : undefined
          const price = t?.usdPrice || 0
          out.push(makePosition({ walletId: w, source: 'kamino', chain: 'solana', protocol: PROTO, kind: 'supply', label, tokens: [{ symbol: r?.liquidityToken || '?', amount: price ? usd / price : 0, usd, price, logo: t?.icon, address: r?.liquidityTokenMint }], apy: num(r?.supplyApy) || undefined, healthFactor: hf }))
          added++
        }
        for (const b of st.borrows || []) {
          if (!b.borrowReserve || b.borrowReserve === NULL_KEY) continue
          const usd = sf(b.marketValueSf)
          if (usd < 0.005) continue
          const r = rmap.get(b.borrowReserve)
          const t = r ? tokens.get(r.liquidityTokenMint) : undefined
          const price = t?.usdPrice || 0
          out.push(makePosition({ walletId: w, source: 'kamino', chain: 'solana', protocol: PROTO, kind: 'borrow', label, tokens: [{ symbol: r?.liquidityToken || '?', amount: price ? usd / price : 0, usd, price, logo: t?.icon, address: r?.liquidityTokenMint }], apy: num(r?.borrowApy) || undefined, healthFactor: hf }))
          added++
        }
        // Fallback when the API only returns aggregate stats.
        if (!added) {
          const dep = num(stats.userTotalDeposit)
          const bor = num(stats.userTotalBorrow)
          if (dep > 0.005) out.push(makePosition({ walletId: w, source: 'kamino', chain: 'solana', protocol: PROTO, kind: 'supply', label, tokens: [], usd: dep, healthFactor: hf }))
          if (bor > 0.005) out.push(makePosition({ walletId: w, source: 'kamino', chain: 'solana', protocol: PROTO, kind: 'borrow', label, tokens: [], usd: -bor, healthFactor: hf }))
        }
      }
    }

    // Earn vaults.
    const vpos = await getJson<any>(`${API}/kvaults/users/${owner}/positions`).catch(() => [])
    const vlist: any[] = Array.isArray(vpos) ? vpos : vpos?.positions || []
    if (vlist.length) {
      const infos = new Map<string, any>((await pool(vlist, 3, async (p) => [p.vaultAddress, await vaultInfo(p.vaultAddress)] as const)).filter(([, v]) => v))
      const mints = vlist.map((p) => infos.get(p.vaultAddress)?.state?.tokenMint).filter(Boolean)
      const tokens = await jupTokens(mints)
      await pool(vlist, 3, async (p) => {
        const shares = num(p.totalShares)
        if (shares <= 0) return
        const metrics = await getJson<any>(`${API}/kvaults/${p.vaultAddress}/metrics`).catch(() => null)
        const v = infos.get(p.vaultAddress)
        const mint = v?.state?.tokenMint
        const t = mint ? tokens.get(mint) : undefined
        const perShare = num(metrics?.tokensPerShare) || num(metrics?.sharePrice)
        const amount = shares * perShare
        const price = num(metrics?.tokenPrice) || t?.usdPrice || 0
        out.push(
          makePosition({
            walletId: w,
            source: 'kamino',
            chain: 'solana',
            protocol: PROTO,
            kind: 'vault',
            label: decodeName(v) || 'Earn vault',
            tokens: [{ symbol: t?.symbol || '?', amount, price, usd: amount * price, logo: t?.icon, address: mint }],
            apy: num(metrics?.apy) || num(metrics?.apy7d) || undefined,
            details: num(p.stakedShares) > 0 ? [{ label: 'Farm shares', value: num(p.stakedShares).toLocaleString('en-US', { maximumFractionDigits: 2 }) }] : undefined
          })
        )
      })
    }
    return { positions: out }
  }
}
