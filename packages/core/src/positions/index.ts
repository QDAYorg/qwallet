// DeFi positions for the wallet's own addresses, using the same providers as the DeFi tracker
// (a copy, so the tracker stays untouched). Public addresses only: no keys involved.
import { Buffer } from 'buffer'
import { buildPortfolio } from './aggregate'
import { computeEarned, setHistoryProgress, setHistoryStore } from './history'
import { setSolanaRpc } from './solana'
import { setPoolStore, type PoolStore } from './yields'
import { setMetaStore, type MetaStore } from './protometa'
import { fillTokenLogos, setLogoStore } from './logos'
import { shownPortfolio, type ShownPortfolio } from './shown'
import type { Portfolio, Wallet } from './shared/types'

// a few providers decode account data with Buffer, which browsers do not have
;(globalThis as any).Buffer ??= Buffer

export type { Portfolio, Position, PositionKind, TokenAmount } from './shared/types'
export { shownPortfolio, heldToken, positionKey, KEEP_FAILED_MS, MIN_SHOWN_USD, type ShownPortfolio, type ShownPosition, type ShownToken } from './shown'

export interface LoadOpts {
  sol?: string
  evm?: string
  solRpc?: string
  /** the wallet's transactions read so far (history.ts), and where to keep them */
  history?: Record<string, any>
  saveHistory?: (b: Record<string, any>) => void
  /**
   * keeps a small copy of DefiLlama's yields and protocol catalogue for the protocols the positions use (and the
   * token logos found), so a new start of the app does not download the two lists (about 10 MB each) again
   */
  store?: PoolStore & MetaStore
}

function setup(o: LoadOpts): Wallet[] {
  setSolanaRpc(o.solRpc)
  if (o.store) (setPoolStore(o.store), setMetaStore(o.store), setLogoStore(o.store))
  if (o.history) setHistoryStore(o.history, o.saveHistory || (() => undefined))
  return [{ id: 'me', label: 'QWallet', sol: o.sol, evm: o.evm, color: '#ffffff' }]
}

export async function loadPositions(o: LoadOpts & { earned?: boolean }): Promise<Portfolio> {
  const wallets = setup(o)
  const p = await buildPortfolio(wallets, {})
  await fillTokenLogos(p.positions).catch(() => undefined)
  if (o.earned) await computeEarned(p.positions, wallets).catch(() => undefined)
  return p
}

/** positions read this long ago are used again for the history step instead of asking every protocol again */
const REUSE_MS = 120_000
let lastBuilt: { key: string; at: number; p: Portfolio } | null = null

/**
 * The DeFi tab's list in two steps: the positions (seconds; history numbers carried from `prev`), handed to
 * `onShown`, then what was put in, earned and since when, worked out from the wallet's history as the DeFi tracker
 * does (history.ts computeEarned; the first time it reads every transaction, later only the new ones).
 */
export async function refreshDefi(
  o: LoadOpts & {
    prev?: ShownPortfolio | null
    earned?: boolean
    /**
     * A Solana node with the wallet's whole history for computeEarned, or false when there is none. The keyless
     * public nodes keep only the last day or so of signatures, and a history read from them would look complete.
     */
    solHistory?: string | false
    /** an automatic refresh: positions read in the last two minutes may be used again (a button press never) */
    reuse?: boolean
    onShown?: (s: ShownPortfolio) => void
    /** the Solana history run: `done` of `total` new transactions read */
    onHistory?: (done: number, total: number) => void
  }
): Promise<ShownPortfolio> {
  const wallets = setup(o)
  // the history step asked right after a positions-only refresh (Home, then the DeFi tab) does not read every
  // protocol again: the positions of the last minute or two are the same
  const key = `${o.sol || ''}|${o.evm || ''}`
  const recent = o.reuse && lastBuilt && lastBuilt.key === key && Date.now() - lastBuilt.at >= 0 && Date.now() - lastBuilt.at < REUSE_MS ? lastBuilt.p : null
  const p = recent || (await buildPortfolio(wallets, {}))
  if (!recent) {
    await fillTokenLogos(p.positions).catch(() => undefined)
    lastBuilt = { key, at: Date.now(), p }
  }
  const first = shownPortfolio(p, o.prev)
  if (o.earned === false) return first
  o.onShown?.(first)
  const noSol = o.solHistory === false
  if (typeof o.solHistory === 'string') setSolanaRpc(o.solHistory)
  setHistoryProgress(o.onHistory)
  try {
    await computeEarned(p.positions, noSol ? wallets.map((w) => ({ ...w, sol: undefined })) : wallets, () => o.onShown?.(shownPortfolio(p, o.prev))).catch(() => undefined)
  } finally {
    setSolanaRpc(o.solRpc)
    setHistoryProgress()
  }
  // without a history node the Solana positions keep the numbers worked out before (when there was one)
  if (noSol) return { ...shownPortfolio(p, o.prev), earnedAt: Date.now(), noSolHistory: true }
  return shownPortfolio(p, o.prev, Date.now(), { earned: true })
}

/**
 * The transactions history.ts keeps, without what only the tracker reads (instruction names, top-level programs):
 * computeEarned needs the time, the programs and the balance changes; the entry prices the wallet's SOL. Smaller to store on a phone.
 */
export function slimHistory(b: Record<string, Record<string, any>>): Record<string, Record<string, any>> {
  const out: Record<string, Record<string, any>> = {}
  for (const [k, txs] of Object.entries(b || {})) {
    const o: Record<string, any> = {}
    for (const [sig, x] of Object.entries(txs || {})) o[sig] = { t: x.t, programs: x.programs, deltas: x.deltas, ...(x.sol !== undefined ? { sol: x.sol } : {}) }
    out[k] = o
  }
  return out
}
