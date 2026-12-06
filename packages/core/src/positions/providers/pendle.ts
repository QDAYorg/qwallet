// Pendle PT / YT / LP positions on every Pendle chain, via Pendle's public API (no key). What was put in, earned and
// since when come from Pendle's own list of the wallet's transactions (its PnL API, every chain at once): Arbitrum,
// Base and BNB Chain have no keyless history source of their own, and Pendle knows its zaps better than a list of
// token transfers would.
import { chainKey } from '../shared/chains'
import { EVM_CHAINS } from '../evmChains'
import { getJson, num, pool } from '../net'
import { llamaPrices, priceKey } from '../prices'
import { llamaLogo, makePosition, proto, type Provider } from './types'
import type { Position } from '../shared/types'

const API = 'https://api-v2.pendle.finance/core'
const PROTO = proto('Pendle', { id: 'pendle', logo: llamaLogo('pendle'), url: 'https://app.pendle.finance/trade/dashboard' })

const marketCache = new Map<string, { t: number; m: any; data: any }>()
async function market(chainId: number, address: string) {
  const k = `${chainId}-${address}`
  const c = marketCache.get(k)
  if (c && Date.now() - c.t < 30 * 60_000) return c
  const [m, data] = await Promise.all([
    getJson<any>(`${API}/v1/${chainId}/markets/${address}`).catch(() => null),
    getJson<any>(`${API}/v2/${chainId}/markets/${address}/data`).catch(() => null)
  ])
  const v = { t: Date.now(), m, data }
  marketCache.set(k, v)
  return v
}

/** Reward token metadata and price via DefiLlama (id like "1-0xabc"). */
async function asset(id: string) {
  const [chainId, addr] = id.split("-")
  const llama = EVM_CHAINS.find((c) => c.id === Number(chainId))?.llama || "ethereum"
  const key = `${llama}:${addr}`
  const p = (await llamaPrices([key])).get(priceKey(key))
  return { symbol: p?.symbol || "?", decimals: p?.decimals ?? 18, price: p?.price ?? 0 }
}

const daysLeft = (expiry?: string) => (expiry ? Math.max(0, Math.round((Date.parse(expiry) - Date.now()) / 86400_000)) : undefined)

/* ---------- what was put in, from Pendle's PnL API ---------- */
type Part = 'pt' | 'yt' | 'lp'
interface PartState {
  /** how much of the part the wallet holds after the transaction */
  unit: number
  /** what that holding cost (average cost: a partial exit takes its share of the cost along) */
  spent_v2?: { usd?: number }
}
/** One transaction of the wallet in a Pendle market, as the PnL API lists it. */
export interface PendleTx {
  chainId: number
  market: string
  timestamp: string
  action?: string
  ptData?: PartState
  ytData?: PartState
  lpData?: PartState
  /** profit taken by this transaction (an exit above cost, rewards claimed) */
  profit?: { usd?: number }
}
const PAGE = 1000
/** Every Pendle transaction of the wallet on every chain, newest first; null when the API did not answer. */
async function pnlTransactions(user: string): Promise<PendleTx[] | null> {
  const out: PendleTx[] = []
  for (let page = 0; page < 5; page++) {
    const r = await getJson<any>(`${API}/v1/pnl/transactions?user=${user}&limit=${PAGE}&skip=${page * PAGE}`, { timeoutMs: 30000, retries: 1 }).catch(() => null)
    if (!r || !Array.isArray(r.results)) return page ? out : null
    out.push(...r.results)
    if (r.results.length < PAGE || out.length >= num(r.total)) break
  }
  return out
}

const EPS = 1e-9
const close = (a: number, b: number) => Math.abs(a - b) <= Math.max(1e-6, Math.abs(b) * 0.01)
const partOf = (x: PendleTx, part: Part): PartState | undefined => (part === 'pt' ? x.ptData : part === 'yt' ? x.ytData : x.lpData)

/**
 * What was put in, earned and since when for the wallet's `part` of a market, by its Pendle transactions: since the
 * deposit that opened the holding it has now (an earlier one fully closed does not count), earned = value now minus
 * (cost of the holding minus the profit already taken out of it). `raw`: the balance in base units, which must match
 * what Pendle's books say the wallet holds (tokens moved outside Pendle would make the numbers wrong: none then).
 */
export function pendleNumbers(txs: PendleTx[], chainId: number, marketAddress: string, part: Part, raw: string | number, usd: number): { invested: number; earned: number; since: number } | undefined {
  const m = marketAddress.toLowerCase()
  const rows = txs
    .filter((x) => Number(x.chainId) === chainId && String(x.market).toLowerCase() === m && Number.isFinite(Date.parse(x.timestamp)))
    .map((x, i) => ({ x, i, t: Date.parse(x.timestamp) }))
    // oldest first; the API lists newest first, so of two at the same second the later index is the earlier one
    .sort((a, b) => a.t - b.t || b.i - a.i)
    .map((r) => r.x)
  let start = -1
  rows.forEach((x, i) => {
    const u = num(partOf(x, part)?.unit)
    if (u <= EPS) start = -1
    else if (start < 0) start = i
  })
  if (start < 0) return undefined
  const stream = rows.slice(start)
  const last = partOf(stream[stream.length - 1], part)!
  // the balance Pendle's books end on is the one held now (LP has 18 decimals, PT and YT those of their asset)
  const units = num(last.unit)
  const held = [18, 6, 8, 12, 9].map((d) => num(raw) / 10 ** d)
  if (!held.some((h) => close(h, units))) return undefined
  const basis = num(last.spent_v2?.usd)
  // the profit a transaction took belongs to this part only when the market's other parts were never held meanwhile
  const others: Part[] = (['pt', 'yt', 'lp'] as Part[]).filter((p) => p !== part)
  const alone = stream.every((x) => others.every((p) => num(partOf(x, p)?.unit) <= EPS))
  const taken = alone ? stream.reduce((n, x) => n + num(x.profit?.usd), 0) : 0
  const invested = basis - taken
  const earned = usd - invested
  // the same check as the history numbers (history.ts): what looks like missing transactions is not shown
  if (!(invested > 0.5) || Math.abs(earned) > invested * 0.6) return undefined
  return { invested, earned, since: Math.floor(Date.parse(stream[0].timestamp) / 1000) }
}

export const pendle: Provider = {
  id: 'pendle',
  name: 'Pendle',
  tier: 'native',
  skip: (ctx) => (!ctx.wallet.evm ? 'no EVM address' : null),
  async run(ctx) {
    const user = ctx.wallet.evm!.toLowerCase()
    // the transactions are read beside the positions; the numbers are only an extra
    const history = pnlTransactions(user).catch(() => null)
    const res = await getJson<any>(`${API}/v1/dashboard/positions/database/${user}`, { timeoutMs: 40000 })
    const txs = await history
    const out: Position[] = []
    const w = ctx.wallet.id
    const jobs: { chainId: number; p: any }[] = []
    for (const c of res.positions || []) for (const p of c.openPositions || []) jobs.push({ chainId: c.chainId, p })
    await pool(jobs, 4, async ({ chainId, p }) => {
      const address = String(p.marketId).split('-')[1]
      const { m, data } = await market(chainId, address)
      const chain = chainKey(chainId)
      const name = m?.pt?.simpleName?.replace(/^PT\s+/, '') || m?.pt?.symbol?.replace(/^PT-/, '') || address.slice(0, 8)
      const left = daysLeft(m?.expiry)
      const expiryLabel = m?.expiry ? new Date(m.expiry).toLocaleDateString('en-US', { day: 'numeric', month: 'short', year: 'numeric' }) : ''
      const details = [
        ...(expiryLabel ? [{ label: 'Expiry', value: `${expiryLabel}${left !== undefined ? `, ${left} ${left === 1 ? 'day' : 'days'} left` : ''}`, tone: left !== undefined && left < 7 ? ('warn' as const) : undefined }] : [])
      ]
      const parts: [string, any, number | undefined][] = [
        ['PT', p.pt, num(data?.impliedApy) || undefined],
        ['YT', p.yt, num(data?.ytFloatingApy) || undefined],
        ['LP', p.lp, num(data?.aggregatedApy) || undefined]
      ]
      for (const [kind, part, apy] of parts) {
        const usd = num(part?.valuation)
        const bal = num(part?.balance) / 1e18
        const nums = txs ? pendleNumbers(txs, chainId, address, kind.toLowerCase() as Part, part?.balance ?? 0, usd) : undefined
        if (usd > 0.005 || bal > 0) {
          out.push(
            makePosition({
              walletId: w,
              source: 'pendle',
              chain,
              protocol: PROTO,
              kind: kind === 'LP' ? 'lp' : 'yield',
              label: `${kind} ${name}`,
              tokens: [{ symbol: `${kind}-${name}`, amount: bal, usd, logo: kind === 'LP' ? m?.pt?.proIcon : kind === 'PT' ? m?.pt?.proIcon : m?.yt?.proIcon }],
              usd,
              apy,
              details,
              receiptMint: kind === 'LP' ? address : kind === 'PT' ? m?.pt?.address : m?.yt?.address,
              ...(nums || {})
            })
          )
        }
        for (const ct of part?.claimTokenAmounts || []) {
          const a = await asset(ct.token)
          const amount = num(ct.amount) / 10 ** a.decimals
          if (amount * a.price < 0.01 && amount < 1e-9) continue
          // rewards are earned in full, since the holding that earns them was opened
          out.push(makePosition({ walletId: w, source: 'pendle', chain, protocol: PROTO, kind: 'reward', label: `${kind} rewards, ${name}`, tokens: [{ symbol: a.symbol, amount, price: a.price, usd: amount * a.price }], earned: amount * a.price, invested: 0, since: nums?.since }))
        }
      }
    })
    return { positions: out }
  }
}
