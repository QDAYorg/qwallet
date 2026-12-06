// A coin's average entry price and the profit on it (core/positions/costbasis.ts), for its screen: the last result
// at once, then a fresh one. Every coin of the wallet is also worked out in the background, one at a time, when its
// balances come in, so the screen usually finds it ready. What was read (transactions, prices, balance history) is
// kept between runs: a later run reads only what came after.
import { useEffect, useState } from 'react'
import AsyncStorage from '@react-native-async-storage/async-storage'
import { evmCostBasis, evmNativeCostBasis, hasEvmHistory, hasEvmNativeHistory, setCostStore, solanaCostBasis, solNativeCostBasis, type CostBasis } from '@qwallet/core/positions/costbasis'
import { DEMO } from './demo'
import { SOLANA_HISTORY_RPC, withHistoryBook } from './defi-data'
import type { Asset, Store } from './wallet'

const KEY = 'qwallet.costbasis'
/** what the reading kept (core's store); AsyncStorage reads one value through a 2 MB window on Android */
const READ_KEY = 'qwallet.costbasis.read'
const MAX_READ_BYTES = 1_500_000
let saving: Promise<unknown> = Promise.resolve()
let storeReady: Promise<void> | null = null
const loadStore = () =>
  (storeReady ||= AsyncStorage.getItem(READ_KEY)
    .then((raw) => (raw ? JSON.parse(raw) : {}))
    .catch(() => ({}))
    .then((b) =>
      setCostStore(b, (next) => {
        const raw = JSON.stringify(next)
        // one write at a time, the latest last; too big a store starts over rather than not being read back
        saving = saving.then(() => AsyncStorage.setItem(READ_KEY, raw.length < MAX_READ_BYTES ? raw : '{}')).catch(() => undefined)
      })
    ))
type Kept = Record<string, { basis: CostBasis | null; held: number; at: number }>
let kept: Kept | null = null
async function readKept(): Promise<Kept> {
  if (kept) return kept
  try {
    kept = JSON.parse((await AsyncStorage.getItem(KEY)) || '{}') || {}
  } catch {
    kept = {}
  }
  return kept!
}

/** A chain's own coin: SOL, ETH, BNB… */
const isNative = (a: Asset) => (a.chain === 'solana' && (a.id === 'SOL' || a.id === 'native')) || (a.chain === 'evm' && a.id === 'native')
/** A coin with an entry price to speak of: any coin on Solana or an EVM chain the history can be read on (not spam). */
export const hasEntryPrice = (a: Asset) =>
  !a.spam &&
  Number(a.ui) > 0 &&
  (a.chain === 'solana' ||
    (a.chain === 'evm' && !!a.chainId && (a.id === 'native' ? hasEvmNativeHistory(a.chainId) : /^0x[0-9a-fA-F]{40}$/.test(a.id) && hasEvmHistory(a.chainId))))

/** The same balance within rounding: a kept result still stands for it. */
const sameHeld = (a: number, b: number) => Math.abs(a - b) <= Math.max(1e-6, b * 0.02)

const running = new Map<string, Promise<CostBasis | null>>()
const ownerOf = (s: Store, a: Asset) => (a.chain === 'evm' ? s.evm : s.sol)
const keyOf = (s: Store, a: Asset) => (a.chain === 'evm' ? `${ownerOf(s, a)}:${a.chainId}:${a.id.toLowerCase()}` : `${ownerOf(s, a)}:${a.id}`)

/** Works the coin's entry price out (one run per coin at a time) and keeps the answer. */
function compute(s: Store, a: Asset): Promise<CostBasis | null> {
  const k = keyOf(s, a)
  const owner = ownerOf(s, a)
  const held = Number(a.ui)
  let p = running.get(k)
  if (!p) {
    const solRpc = s.settings.solMainRpc || SOLANA_HISTORY_RPC
    p = loadStore()
      .then(() =>
        isNative(a)
          ? a.chain === 'evm'
            ? evmNativeCostBasis({ owner: owner!, chainId: a.chainId!, held, sol: s.sol, solRpc })
            : withHistoryBook(() => solNativeCostBasis({ owner: owner!, held, historyRpc: solRpc, rpc: s.settings.solMainRpc || undefined, evm: s.evm }))
          : a.chain === 'evm'
          ? evmCostBasis({ owner: owner!, chainId: a.chainId!, token: a.id, decimals: a.decimals, held, sol: s.sol, solRpc: s.settings.solMainRpc || SOLANA_HISTORY_RPC })
          : withHistoryBook(() => solanaCostBasis({ owner: owner!, mint: a.id, held, historyRpc: s.settings.solMainRpc || SOLANA_HISTORY_RPC, rpc: s.settings.solMainRpc || undefined, evm: s.evm }))
      )
      .then(async (r) => {
        const m = await readKept()
        // a node that did not answer keeps the last result; an answer that does not add up clears it
        if (r.basis || r.why !== 'no-history') {
          m[k] = { basis: r.basis, held, at: Date.now() }
          await AsyncStorage.setItem(KEY, JSON.stringify(m)).catch(() => undefined)
          return r.basis
        }
        return m[k] && sameHeld(m[k].held, held) ? m[k].basis : null
      })
      .catch(() => null)
      .finally(() => running.delete(k))
    running.set(k, p)
  }
  return p
}

/** a kept answer this fresh, for the same balance, is not worked out again in the background */
const FRESH_MS = 15 * 60_000
let prefetching = false
/**
 * The wallet's coins worked out one after another in the background (the largest first), skipping those with a fresh
 * answer for the same balance: the coin screen then finds its numbers ready.
 */
export async function prefetchEntries(s: Store, assets: Asset[]) {
  if (DEMO || prefetching || !s.settings.mainnet) return
  prefetching = true
  try {
    const m = await readKept()
    const todo = assets.filter((a) => hasEntryPrice(a) && !!ownerOf(s, a)).sort((a, b) => (b.usd || 0) - (a.usd || 0))
    for (const a of todo) {
      const was = m[keyOf(s, a)]
      if (was && sameHeld(was.held, Number(a.ui)) && Date.now() - was.at < FRESH_MS) continue
      await compute(s, a)
    }
  } finally {
    prefetching = false
  }
}

export function useCostBasis(s: Store, a: Asset): { basis: CostBasis | null | undefined; busy: boolean } {
  const on = hasEntryPrice(a) && !!ownerOf(s, a) && s.settings.mainnet
  const k = keyOf(s, a)
  const held = Number(a.ui)
  const [basis, setBasis] = useState<CostBasis | null | undefined>(undefined)
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    setBasis(undefined)
    if (DEMO && hasEntryPrice(a)) return setBasis(demoBasis(a))
    if (!on) return
    let live = true
    void readKept().then((m) => {
      if (!live) return
      const was = m[k]
      if (was && sameHeld(was.held, held)) {
        setBasis(was.basis)
        // fresh from the background: nothing to wait for
        if (Date.now() - was.at < FRESH_MS) return
      }
      setBusy(true)
      void compute(s, a).then((b) => live && (setBasis(b), setBusy(false)))
    })
    return () => void (live = false)
  }, [k, held, on])
  return { basis, busy }
}

/** The emulator build: an entry price under today's for the demo coins. */
function demoBasis(a: Asset): CostBasis | null {
  const held = Number(a.ui)
  if (!a.usd || !held) return null
  const avg = (a.usd / held) * 0.82
  const now = Math.floor(Date.now() / 1000)
  const lots = [
    { t: now - 40 * 86400, qty: held * 0.5, price: avg * 1.1 },
    { t: now - 12 * 86400, qty: held * 0.3, price: avg * 0.95 },
    { t: now - 2 * 86400, qty: held * 0.2, price: avg * 0.8 }
  ]
  return { avg, qty: held, cost: avg * held, buys: 3, since: lots[0].t, lots }
}
