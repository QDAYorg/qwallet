// The DeFi positions of the active wallet for Home and the DeFi tab (core/defiview.ts): the last list from the
// popup's display cache at once, then a refresh. The providers load only when a refresh runs (their own chunk).
// The wallet's transactions read for the history numbers stay in chrome.storage.local between visits.
// Solana's history needs a node that keeps it: the keyless public ones answer with the last day only. Solana's own
// node (api.mainnet-beta) keeps it all but refuses requests with an Origin header; the background drops that header
// for this extension's own requests to it (a declarativeNetRequest session rule), so the history is read there,
// or through the person's own RPC when one is set in Settings.
import { useEffect, useReducer } from 'react'
import { cacheOwner, type CacheOwner } from '@qwallet/core/viewcache'
import { defiStore, NO_DEFI, type DefiState } from '@qwallet/core/defiview'
import type { WalletState } from '../shared'
import { vc } from './cache'

/** DefiLlama's yields and protocol catalogue (and token logos) for this wallet's protocols, kept small between openings */
const llamaStore = {
  get: (k: string) => chrome.storage.local.get(k).then((r) => r[k] as string | undefined),
  set: (k: string, v: string) => chrome.storage.local.set({ [k]: v })
}
/** keeps the whole history; reachable from the extension thanks to the background's Origin rule */
const SOLANA_HISTORY_RPC = 'https://api.mainnet-beta.solana.com'
const HISTORY_KEY = 'posHistory2'
/** read by earlier versions through a public node that keeps one day of history: it would look complete */
const OLD_HISTORY_KEY = 'posHistory'
/** the history numbers are not kept above this: chrome.storage.local has room, but every save writes it all */
const MAX_HISTORY_BYTES = 3_000_000

/** the addresses the positions are read for, per active wallet */
const addresses = new Map<string, { sol?: string; evm?: string; solRpc?: string }>()

export const defi = defiStore({
  vc,
  load: async (owner, prev, early, { earned, reuse, onHistory }) => {
    const a = addresses.get(`${owner.id}:${owner.mode}`)
    if (!a) throw new Error('No addresses')
    const { refreshDefi, slimHistory } = await import('@qwallet/core/positions')
    // the transactions read so far, only when the history numbers are asked for
    const { [HISTORY_KEY]: kept } = earned ? await chrome.storage.local.get(HISTORY_KEY) : {}
    void chrome.storage.local.remove(OLD_HISTORY_KEY).catch(() => undefined)
    return refreshDefi({
      sol: a.sol,
      evm: a.evm,
      solRpc: a.solRpc,
      solHistory: a.solRpc || SOLANA_HISTORY_RPC,
      store: llamaStore,
      history: earned ? (kept as Record<string, any>) || {} : undefined,
      saveHistory: (b) => {
        const slim = slimHistory(b)
        if (JSON.stringify(slim).length < MAX_HISTORY_BYTES) void chrome.storage.local.set({ [HISTORY_KEY]: slim })
      },
      prev,
      earned,
      reuse,
      onShown: early,
      onHistory
    })
  }
})

/** Whose positions: the active wallet's Solana and EVM addresses, mainnet only (testnets have no DeFi tab). */
export function defiOwner(s: WalletState): CacheOwner | null {
  if (!s.settings.mainnet || (!s.sol && !s.evm)) return null
  const o = cacheOwner([s.sol, s.evm], true)
  addresses.set(`${o.id}:${o.mode}`, { sol: s.sol, evm: s.evm, solRpc: s.settings.solMainRpc || undefined })
  return o
}

/** Home refreshes the positions when they are older than this; the DeFi tab, after DEFI_TTL */
export const HOME_DEFI_TTL = 30 * 60_000
export const DEFI_TTL = 60_000

/** The positions for this wallet, refreshed when older than `ttl` (null: only what is stored); `earned`: with the history numbers (the DeFi tab), not only the positions (Home). The button asks for both. */
export function useDefi(s: WalletState, ttl: number | null, earned = true): DefiState & { refresh: () => void } {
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
