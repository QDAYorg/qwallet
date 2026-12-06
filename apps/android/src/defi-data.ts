// The DeFi positions of the active wallet for Home and the DeFi tab (core/defiview.ts): the last list from the
// display cache (cache.ts) at once, then a refresh. The wallet's transactions read for the history numbers (what was
// put in, earned, since when) stay in AsyncStorage between runs, so later refreshes read only new ones.
// Solana's history needs a node that keeps it: the person's own RPC, else Solana's public node (it answers apps
// without an Origin header and keeps the whole history; the other keyless nodes keep only the last day).
import { useEffect, useReducer } from 'react'
import AsyncStorage from '@react-native-async-storage/async-storage'
import { cacheOwner, type CacheOwner } from '@qwallet/core/viewcache'
import { defiStore, NO_DEFI, type DefiState } from '@qwallet/core/defiview'
import { refreshDefi, slimHistory } from '@qwallet/core/positions'
import { setHistoryStore } from '@qwallet/core/positions/history'
import { vc } from './cache'
import { DEMO, DEMO_DEFI } from './demo'
import type { Store } from './wallet'

/** the app's own keys: DefiLlama's yields and catalogue for the wallet's protocols, token logos found */
const llamaStore = { get: (k: string) => AsyncStorage.getItem('qwallet.' + k), set: (k: string, v: string) => AsyncStorage.setItem('qwallet.' + k, v) }
/** removed with the wallets (cache.ts: qwallet.positions.*) */
const HISTORY_KEY = 'qwallet.positions.history'
/** AsyncStorage reads one value through a 2 MB window on Android: a bigger one could not be read back */
const MAX_HISTORY_BYTES = 1_500_000
export const SOLANA_HISTORY_RPC = 'https://api.mainnet-beta.solana.com'

const addresses = new Map<string, { sol?: string; evm?: string; solRpc?: string }>()
let saving: Promise<unknown> = Promise.resolve()

export const defi = defiStore({
  vc,
  load: async (owner, prev, early, { earned, reuse, onHistory }) => {
    if (DEMO) return DEMO_DEFI
    const a = addresses.get(`${owner.id}:${owner.mode}`)
    if (!a) throw new Error('No addresses')
    // the transactions read so far, only when the history numbers are asked for
    let history: Record<string, any> | undefined
    if (earned) history = await readBook()
    return refreshDefi({
      sol: a.sol,
      evm: a.evm,
      solRpc: a.solRpc,
      solHistory: a.solRpc || SOLANA_HISTORY_RPC,
      store: llamaStore,
      history,
      saveHistory: saveBook,
      prev,
      earned,
      reuse,
      onShown: early,
      onHistory
    })
  }
})

async function readBook(): Promise<Record<string, any>> {
  try {
    await saving
    const raw = await AsyncStorage.getItem(HISTORY_KEY)
    return raw ? JSON.parse(raw) : {}
  } catch {
    return {}
  }
}
function saveBook(b: Record<string, any>) {
  const raw = JSON.stringify(slimHistory(b))
  // one write at a time, the latest last
  if (raw.length < MAX_HISTORY_BYTES) saving = saving.then(() => AsyncStorage.setItem(HISTORY_KEY, raw)).catch(() => undefined)
}
let bookLoaded: Promise<void> | null = null
/**
 * Runs `fn` on the wallet's kept transactions (the entry prices read the same history the DeFi numbers do): loaded
 * once, saved as it grows.
 */
export async function withHistoryBook<T>(fn: () => Promise<T>): Promise<T> {
  bookLoaded ||= readBook().then((b) => setHistoryStore(b, saveBook))
  await bookLoaded
  return fn()
}

/** Whose positions: the active wallet's Solana and EVM addresses, mainnet only (the demo build has its own). */
export function defiOwner(s: Store): CacheOwner | null {
  if (DEMO) return cacheOwner(['demo'], true)
  if (!s.settings.mainnet || (!s.sol && !s.evm)) return null
  const o = cacheOwner([s.sol, s.evm], true)
  addresses.set(`${o.id}:${o.mode}`, { sol: s.sol, evm: s.evm, solRpc: s.settings.solMainRpc || undefined })
  return o
}

/** Home refreshes the positions when they are older than this; the DeFi tab, after DEFI_TTL (a pull: at once) */
export const HOME_DEFI_TTL = 30 * 60_000
export const DEFI_TTL = 60_000

/** The positions for this wallet, refreshed when older than `ttl` (null: only what is stored); `earned`: with the history numbers (the DeFi tab), not only the positions (Home). The button asks for both. */
export function useDefi(s: Store, ttl: number | null, earned = true): DefiState & { refresh: () => void } {
  const owner = defiOwner(s)
  const [, tick] = useReducer((x: number) => x + 1, 0)
  useEffect(() => defi.subscribe(tick), [])
  useEffect(() => {
    if (!owner) return
    void defi.open(owner).then(() => (ttl === null ? undefined : defi.ensure(owner, ttl, { earned })))
  }, [owner?.id, ttl, earned])
  const st = owner ? defi.get(owner) : NO_DEFI
  return { ...st, refresh: () => void (owner && defi.refresh(owner)) }
}
