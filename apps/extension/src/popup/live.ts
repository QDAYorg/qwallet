// Live balances in the popup and the side panel: a Solana WebSocket for the wallet and its token accounts, and a
// poll of the active EVM chain every 20 seconds. Only while the home screen is on screen; the side panel stops when
// Chrome hides it. The code loads after the first paint (its own chunk), so the popup opens as fast as before.
import { useEffect, useRef, useState, type Dispatch, type SetStateAction } from 'react'
import { chainsFor } from '@qwallet/core/evm/chains'
import type { Asset, WalletState } from '../shared'

export const EVM_POLL_MS = 20_000
/** a burst of Solana changes is one refresh; refreshes at least 8 s apart */
const SOL_REFRESH_MS = 8_000
const live = () => import('@qwallet/core/live')
const pool = () => import('@qwallet/core/sol/pool')

export function useShown() {
  const [shown, setShown] = useState(document.visibilityState === 'visible')
  useEffect(() => {
    const f = () => setShown(document.visibilityState === 'visible')
    document.addEventListener('visibilitychange', f)
    return () => document.removeEventListener('visibilitychange', f)
  }, [])
  return shown
}

/** Keeps `assets` fresh while `visible`: a Solana change calls `refresh`, EVM balances are merged in place. */
export function useLiveBalances(s: WalletState, visible: boolean, assets: Asset[] | null, setAssets: Dispatch<SetStateAction<Asset[] | null>>, refresh: () => void) {
  const on = useShown() && visible && s.unlocked
  const st = s.settings
  const refreshRef = useRef(refresh)
  refreshRef.current = refresh
  // the most valuable coins (the watch list is capped), in a stable order so a price move does not reconnect
  const mints = (assets || [])
    .filter((a) => a.chain === 'solana' && a.id !== 'SOL' && BigInt(a.amount) > 0n)
    .sort((x, y) => (y.usd || 0) - (x.usd || 0))
    .slice(0, 20)
    .map((a) => a.id)
    .sort()
    .join(',')
  const solOff = !s.sol || st.hiddenFamilies.includes('solana')

  useEffect(() => {
    if (!on || solOff) return
    let stop: (() => void) | undefined
    let gone = false
    void Promise.all([live(), pool()]).then(([l, p]) => {
      if (gone) return
      const run = l.throttle(() => refreshRef.current(), SOL_REFRESH_MS)
      const w = l.watchSolana({
        urls: p.solWsUrls({ mainnet: st.mainnet, custom: st.solMainRpc, localnet: st.localnet, platform: 'browser' }),
        accounts: l.solWatchAccounts(s.sol!, mints ? mints.split(',') : []),
        mentions: s.sol,
        onChange: run
      })
      stop = () => (w.close(), run.cancel())
    })
    return () => {
      gone = true
      stop?.()
    }
  }, [on, solOff, s.sol, st.mainnet, st.localnet, st.solMainRpc, mints])

  const list = chainsFor(st.mainnet)
  const chain = list.find((c) => c.id === st.evmChainId) ?? list[0]
  // the poll reads every token Home shows on the chain (found by the explorer, added by address), not only the
  // built-in ones: otherwise a token like wOCT vanished from Home 20 s after each refresh
  const shown = useRef(assets)
  shown.current = assets
  useEffect(() => {
    if (!on || !s.evm || !chain || st.localnet) return
    let busy = false
    const t = setInterval(() => {
      if (busy) return
      busy = true
      live()
        .then((l) => {
          const tokens = l.liveTokens(chain, shown.current || [])
          return l.evmLiveAssets(chain, s.evm as `0x${string}`, tokens).then((fresh) => setAssets((prev) => (prev ? l.mergeChain(prev, fresh, chain.id, ['native', ...tokens.map((x) => x.address)]) : prev)))
        })
        .catch(() => undefined)
        .finally(() => (busy = false))
    }, EVM_POLL_MS)
    return () => clearInterval(t)
  }, [on, s.evm, chain?.id, st.localnet])
}
