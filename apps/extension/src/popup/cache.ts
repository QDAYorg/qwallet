// The popup's display cache (core/viewcache.ts) in chrome.storage.local: the staking screens open with their last data
// and refresh it at once. Display only: forms and buttons wait for the background's answer, as before. A wallet reset
// clears chrome.storage.local, and these values with it.
import { useEffect, useRef, useState } from 'react'
import { cacheOwner, viewCache, type CacheOwner } from '@qwallet/core/viewcache'
import type { WalletState } from '../shared'
import { errText } from './parts'

export const vc = viewCache({
  get: (k) => chrome.storage.local.get(k).then((r) => r[k] as string | undefined),
  set: (k, v) => chrome.storage.local.set({ [k]: v }),
  remove: (keys) => chrome.storage.local.remove(keys)
})
/** Whose data: these addresses of the active wallet, in this network mode (the local network is a mode of its own). */
export const ownerOf = (s: WalletState, addresses: (string | undefined)[]): CacheOwner | null => (addresses.some(Boolean) ? cacheOwner([...addresses, s.settings.localnet ? 'localnet' : undefined], s.settings.mainnet) : null)

/**
 * The stored value of `scope` for `owner` at once, then the background's (stored for next time). `fresh`: the value
 * came from the background during this visit; only then may buttons and forms use it.
 */
export function useCached<T>(scope: string, owner: CacheOwner | null, load: () => Promise<T>) {
  const [st, setSt] = useState<{ v: T | null; fresh: boolean; updating: boolean; error: string }>({ v: null, fresh: false, updating: !!owner, error: '' })
  const [nonce, setNonce] = useState(0)
  const loadRef = useRef(load)
  loadRef.current = load
  const id = owner ? `${scope}|${owner.id}:${owner.mode}` : ''
  const seen = useRef('')
  useEffect(() => {
    if (!owner) return setSt({ v: null, fresh: false, updating: false, error: '' })
    let live = true
    const same = seen.current === id
    seen.current = id
    setSt((x) => (same ? { ...x, updating: true, error: '' } : { v: null, fresh: false, updating: true, error: '' }))
    loadRef.current().then(
      (v) => {
        void vc.write(scope, owner, v)
        if (live) setSt({ v, fresh: true, updating: false, error: '' })
      },
      (e) => live && setSt((x) => ({ ...x, updating: false, error: errText(e) }))
    )
    void vc
      .read<T>(scope, owner, 0)
      .then((c) => live && c && setSt((x) => (x.fresh ? x : { ...x, v: c.v })))
      .catch(() => undefined)
    return () => void (live = false)
  }, [id, nonce])
  return { ...st, reload: () => setNonce((n) => n + 1) }
}
