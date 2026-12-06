// Screens that open with their last data (cache.ts) and refresh it in the background under a small sign.
import { useEffect, useRef, useState } from 'react'
import { ActivityIndicator, View } from 'react-native'
import type { CacheOwner } from '@qwallet/core/viewcache'
import { vc } from './cache'
import { errText } from './parts'
import { C } from './ui'

export interface CachedState<T> {
  v: T | null
  /** the value came from the network during this visit: only then may forms and buttons use it */
  fresh: boolean
  /** a request is running */
  updating: boolean
  error: string
}
/**
 * The last stored value of `scope` for `owner` at once, then the network's, which is stored for next time. With
 * `ttl`, a stored value younger than that is shown without asking the network (and stays not `fresh`). `reload`
 * asks the network again. A new owner or scope starts over, and an old answer never lands on it. `owner` null: off.
 */
export function useCachedView<T>(scope: string, owner: CacheOwner | null, load: () => Promise<T>, o: { ttl?: number; keep?: (v: T) => unknown } = {}): CachedState<T> & { reload: () => void } {
  const [st, setSt] = useState<CachedState<T>>({ v: null, fresh: false, updating: !!owner, error: '' })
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
    // a reload keeps what is on screen; another wallet or network starts empty
    setSt((x) => (same ? { ...x, updating: true, error: '' } : { v: null, fresh: false, updating: true, error: '' }))
    const ttl = nonce ? 0 : o.ttl ?? 0
    const ask = async () => {
      try {
        const v = await loadRef.current()
        // kept even when the screen was left meanwhile: it is this owner's data
        void vc.write(scope, owner, o.keep ? o.keep(v) : v)
        if (!live) return
        setSt({ v, fresh: true, updating: false, error: '' })
      } catch (e) {
        if (live) setSt((x) => ({ ...x, updating: false, error: errText(e) || x.error }))
      }
    }
    // without a ttl the network is asked at once, beside the store
    if (!ttl) void ask()
    void vc
      .read<T>(scope, owner, ttl)
      .catch(() => null)
      .then((c) => {
        if (!live) return
        if (c) setSt((x) => (x.fresh ? x : { ...x, v: c.v }))
        if (!ttl) return
        if (c?.fresh) setSt((x) => ({ ...x, updating: false }))
        else void ask()
      })
    return () => void (live = false)
  }, [id, nonce])
  return { ...st, reload: () => setNonce((n) => n + 1) }
}

/** The small sign that the data on screen is being refreshed: a spinner the size of a letter, in the dim text color. */
export function Updating({ on }: { on: boolean }) {
  if (!on) return null
  return (
    <View accessibilityLabel="Updating" style={{ width: 14, height: 14, alignItems: 'center', justifyContent: 'center' }}>
      <ActivityIndicator size="small" color={C.text3} style={{ transform: [{ scale: 0.65 }] }} />
    </View>
  )
}
