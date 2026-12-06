// Live balances on the home screen: a Solana WebSocket for the wallet and its token accounts, and a poll of the
// active EVM chain every 20 seconds. Both run only while Home is on screen and the app is in the foreground;
// nothing runs in the background, so the battery cost is one idle socket and a small request now and then.
import { useEffect, useRef, useState, type Dispatch, type SetStateAction } from 'react'
import { AppState } from 'react-native'
import { chainsFor, evmChain } from '@qwallet/core/evm/chains'
import { evmLiveAssets, liveTokens, mergeChain, solWatchAccounts, throttle, watchSolana } from '@qwallet/core/live'
import { solWsUrls } from '@qwallet/core/sol/pool'
import type { Asset, Store } from './wallet'

export const EVM_POLL_MS = 20_000
/** a burst of Solana changes (a swap touches several accounts) is one refresh, and refreshes are 8 s apart at most */
const SOL_REFRESH_MS = 8_000

export function useForeground() {
  const [fg, setFg] = useState(AppState.currentState === 'active')
  useEffect(() => {
    const sub = AppState.addEventListener('change', (s) => setFg(s === 'active'))
    return () => sub.remove()
  }, [])
  return fg
}

/**
 * Keeps `assets` fresh while `visible`. A Solana change calls `refresh` (the full refresh Home already has);
 * EVM balances of the active chain are merged in place, at the last known prices.
 */
export function useLiveBalances(s: Store, visible: boolean, assets: Asset[] | null, setAssets: Dispatch<SetStateAction<Asset[] | null>>, refresh: () => void) {
  const on = useForeground() && visible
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
    const run = throttle(() => refreshRef.current(), SOL_REFRESH_MS)
    const w = watchSolana({
      urls: solWsUrls({ mainnet: st.mainnet, custom: st.solMainRpc, platform: 'native' }),
      accounts: solWatchAccounts(s.sol!, mints ? mints.split(',') : []),
      mentions: s.sol,
      onChange: run
    })
    return () => (w.close(), run.cancel())
  }, [on, solOff, s.sol, st.mainnet, st.solMainRpc, mints])

  const chain = (st.evmChainId !== undefined && chainsFor(st.mainnet).some((c) => c.id === st.evmChainId) ? evmChain(st.evmChainId) : undefined) ?? chainsFor(st.mainnet)[0]
  // the poll reads every token Home shows on the chain (found by the explorer, added by address), not only the
  // built-in ones: otherwise a token like wOCT vanished from Home 20 s after each refresh
  const shown = useRef(assets)
  shown.current = assets
  useEffect(() => {
    if (!on || !s.evm || !chain) return
    let busy = false
    const t = setInterval(() => {
      if (busy) return
      busy = true
      const tokens = liveTokens(chain, shown.current || [])
      evmLiveAssets(chain, s.evm as `0x${string}`, tokens)
        .then((fresh) => setAssets((prev) => (prev ? mergeChain(prev, fresh, chain.id, ['native', ...tokens.map((x) => x.address)]) : prev)))
        .catch(() => undefined)
        .finally(() => (busy = false))
    }, EVM_POLL_MS)
    return () => clearInterval(t)
  }, [on, s.evm, chain?.id])
}
