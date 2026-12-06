// Runs every provider for every wallet in parallel, then merges and de-duplicates the results.
import type { Portfolio, Position, SourceStatus, UnknownAsset, Wallet } from './shared/types'
import { aave } from './providers/aave'
import { evmWallet } from './providers/evmWallet'
import { exponent } from './providers/exponent'
import { loopscale } from './providers/loopscale'
import { hyperliquid } from './providers/hyperliquid'
import { kamino } from './providers/kamino'
import { morpho } from './providers/morpho'
import { pendle } from './providers/pendle'
import { jupiterLend, marginfi } from './providers/solanaLending'
import { solanaWallet } from './providers/solanaWallet'
import type { Provider, ProviderCtx } from './providers/types'
import { fillApys } from './yields'
import { fillProtocolMeta } from './protometa'

// Same providers as the DeFi tracker, minus the paid/keyed aggregators (Zerion, DeBank).
export const PROVIDERS: Provider[] = [aave, morpho, pendle, hyperliquid, evmWallet, solanaWallet, kamino, marginfi, jupiterLend, loopscale, exponent]

const SOURCE_RANK: Record<string, number> = { debank: 2, zerion: 1 }

export async function buildPortfolio(wallets: Wallet[], keys: ProviderCtx['keys'], onProgress?: (done: number, total: number) => void): Promise<Portfolio> {
  const jobs: { w: Wallet; p: Provider }[] = []
  for (const w of wallets) for (const p of PROVIDERS) jobs.push({ w, p })
  let done = 0
  const results = await Promise.all(
    jobs.map(async ({ w, p }) => {
      const ctx: ProviderCtx = { wallet: w, keys }
      const t0 = Date.now()
      const base = { id: p.id, name: p.name, walletId: w.id, walletLabel: w.label }
      const skip = p.skip(ctx)
      if (skip) {
        onProgress?.(++done, jobs.length)
        return { p, w, status: { ...base, state: 'skipped', note: skip, ms: 0, count: 0 } as SourceStatus, positions: [] as Position[], unknown: [] as UnknownAsset[] }
      }
      try {
        const r = await p.run(ctx)
        onProgress?.(++done, jobs.length)
        return { p, w, status: { ...base, state: 'ok', note: r.note, ms: Date.now() - t0, count: r.positions.length } as SourceStatus, positions: r.positions, unknown: r.unknown || [], covered: r.covered || [] }
      } catch (e) {
        onProgress?.(++done, jobs.length)
        return { p, w, status: { ...base, state: 'error', note: (e as Error).message?.slice(0, 200), ms: Date.now() - t0, count: 0 } as SourceStatus, positions: [] as Position[], unknown: [] as UnknownAsset[] }
      }
    })
  )

  const positions: Position[] = []
  const unknown: UnknownAsset[] = []
  for (const w of wallets) {
    const mine = results.filter((r) => r.w.id === w.id)
    const ok = (id: string) => mine.find((r) => r.p.id === id)?.status.state === 'ok'
    const native = mine.filter((r) => r.p.tier === 'native' && r.status.state === 'ok')
    // protocol+chain pairs a native adapter reported positions for
    const nativeCovered = new Set(native.flatMap((r) => r.positions.map((p) => `${p.chain}|${p.protocol.id}`)))
    for (const r of native) positions.push(...r.positions)
    // receipt tokens (vault/LP shares) that native adapters already value
    const receipts = new Set(native.flatMap((r) => r.positions.map((p) => p.receiptMint).filter(Boolean)))
    const isReceipt = (p: Position) => (p.kind === 'wallet' || p.source.endsWith('-wallet')) && p.tokens.some((t) => t.address && receipts.has(t.address))
    // live on-chain balances beat aggregator balances (which can lag minutes behind a transfer)
    const liveKeys = new Set(mine.filter((x) => x.p.tier === 'wallet' && x.status.state === 'ok').flatMap((x) => (x as any).covered || []))
    const walletKey = (p: Position) => `${p.chain}|${p.tokens[0]?.address?.toLowerCase() || 'native'}`

    // Aggregators: choose the best one per chain+protocol, skip what native adapters already show.
    const aggs = mine.filter((r) => r.p.tier === 'aggregator' && r.status.state === 'ok').sort((a, b) => (SOURCE_RANK[b.p.id] || 0) - (SOURCE_RANK[a.p.id] || 0))
    const taken = new Map<string, string>() // chain|protocol -> source id
    for (const r of aggs) {
      for (const p of r.positions) {
        const key = `${p.chain}|${p.protocol.id}`
        if (p.kind !== 'wallet' && nativeCovered.has(key)) continue
        if (isReceipt(p)) continue
        if (p.kind === 'wallet' && p.protocol.id === 'wallet' && liveKeys.has(walletKey(p))) continue
        // Hyperliquid L1 is fully covered natively.
        if (p.chain === 'hyperliquid' && ok('hyperliquid')) continue
        const owner = taken.get(key)
        if (owner && owner !== r.p.id) continue
        taken.set(key, r.p.id)
        positions.push(p)
      }
    }

    // Plain wallet balances from RPC only for chains the aggregators did not cover.
    const aggWalletChains = new Set(positions.filter((p) => p.walletId === w.id && p.kind === 'wallet' && (p.source === 'zerion' || p.source === 'debank')).map((p) => p.chain))
    const aggCoversEvm = aggs.some((r) => r.positions.some((p) => p.chain !== 'solana'))
    const aggCoversSol = aggs.some((r) => r.p.id === 'zerion' && r.positions.some((p) => p.chain === 'solana'))
    for (const r of mine.filter((x) => x.p.tier === 'wallet' && x.status.state === 'ok')) {
      for (const p of r.positions) {
        if (isReceipt(p)) continue
        // EVM RPC balances are always kept: aggregator duplicates of them were dropped above
        if (p.chain === 'solana' && aggCoversSol && aggWalletChains.has('solana') && p.protocol.id !== 'solana-staking') continue
        positions.push(p)
      }
      unknown.push(...r.unknown)
    }
  }

  // Drop unknown tokens that an aggregator managed to identify.
  const known = new Set(positions.flatMap((p) => p.tokens.map((t) => t.address?.toLowerCase()).filter(Boolean)))
  const unknownFiltered = unknown.filter((u) => !known.has(u.address.toLowerCase()))

  await Promise.all([fillApys(positions).catch(() => {}), fillProtocolMeta(positions).catch(() => {})])
  return { updatedAt: Date.now(), positions, unknown: unknownFiltered, sources: results.map((r) => r.status) }
}
