// The DeFi positions of the active wallet, shared by Home (its total and which coins it leaves to DeFi) and the
// DeFi tab: the last list from the display cache at once, a refresh in the background, one refresh at a time per
// wallet. Home asks only for the positions; the DeFi tab also for the numbers read from the wallet's history (slow
// the first time), which a positions-only refresh carries over. No framework here: each app wraps it in a hook.
// A list that lands here never blanks a number the one on screen had for the same position (carryNumbers), and every
// list is stored at once, so the next start of the app opens on it, numbers included. Display only, like the rest
// of the view cache.
import { carryNumbers, type ShownPortfolio } from './positions/shown'
import type { CacheOwner, ViewCache } from './viewcache'

export const DEFI_SCOPE = 'positions'
export interface DefiState {
  v: ShownPortfolio | null
  /** when `v` was stored (ms), 0 when nothing is */
  at: number
  /** a refresh is running */
  updating: boolean
  error: string
  /** the Solana history being read during this refresh: `done` of `total` new transactions */
  history?: { done: number; total: number } | null
}
export const NO_DEFI: DefiState = { v: null, at: 0, updating: false, error: '' }
export interface RefreshOpts {
  /** also work out the history numbers (default true) */
  earned?: boolean
  /** an automatic refresh: the loader may use positions it read a moment ago (a button press: false) */
  reuse?: boolean
}

export interface DefiStore {
  get(owner: CacheOwner | null): DefiState
  /** reads the stored list once per owner */
  open(owner: CacheOwner): Promise<DefiState>
  /** a refresh when the list (with `earned`: its history numbers) is older than `ttl` or missing */
  ensure(owner: CacheOwner, ttl: number, o?: RefreshOpts): Promise<void>
  /** a refresh now; joins the running one (a positions-only one is followed by a full one when that is asked) */
  refresh(owner: CacheOwner, o?: RefreshOpts): Promise<void>
  subscribe(fn: () => void): () => void
}

/**
 * `load` reads the positions for that owner; it gets the list on screen (carries the history numbers) and hands
 * a first list early through `early` (the positions before the history numbers).
 */
export function defiStore(o: { vc: ViewCache; load: (owner: CacheOwner, prev: ShownPortfolio | null, early: (s: ShownPortfolio) => void, opts: { earned: boolean; reuse: boolean; onHistory: (done: number, total: number) => void }) => Promise<ShownPortfolio>; now?: () => number }): DefiStore {
  const now = o.now ?? Date.now
  const states = new Map<string, DefiState>()
  const opened = new Map<string, Promise<DefiState>>()
  const running = new Map<string, { p: Promise<void>; earned: boolean }>()
  const subs = new Set<() => void>()
  const idOf = (w: CacheOwner) => `${w.id}:${w.mode}`
  const set = (w: CacheOwner, patch: Partial<DefiState>) => {
    states.set(idOf(w), { ...(states.get(idOf(w)) || NO_DEFI), ...patch })
    subs.forEach((f) => f())
  }
  const store: DefiStore = {
    get: (w) => (w ? states.get(idOf(w)) || NO_DEFI : NO_DEFI),
    open(w) {
      const id = idOf(w)
      let p = opened.get(id)
      if (!p) {
        p = o.vc
          .read<ShownPortfolio>(DEFI_SCOPE, w, 0)
          .catch(() => null)
          .then((c) => {
            // a refresh that finished meanwhile is newer than the stored list
            if (c && !states.get(id)?.v) set(w, { v: c.v, at: c.at })
            return store.get(w)
          })
        opened.set(id, p)
      }
      // the state now, not the one the first read saw
      return p.then(() => store.get(w))
    },
    async ensure(w, ttl, opts = {}) {
      const earned = opts.earned !== false
      await store.open(w)
      const s = store.get(w)
      const r = running.get(idOf(w))
      if (r && (r.earned || !earned)) return
      const at = earned ? (s.v?.earnedAt ?? 0) : s.at
      const age = now() - at
      if (s.v && at && age >= 0 && age < ttl) return
      await store.refresh(w, { earned, reuse: true })
    },
    refresh(w, opts = {}) {
      const id = idOf(w)
      const earned = opts.earned !== false
      const r = running.get(id)
      // a full refresh asked during a positions-only one follows it, on the positions just read
      if (r) return r.earned || !earned ? r.p : r.p.then(() => store.refresh(w, { earned, reuse: true }))
      set(w, { updating: true, error: '' })
      const p = (async () => {
        await store.open(w)
        try {
          const keep = (x: ShownPortfolio) => {
            const v = { ...x, positions: carryNumbers(x.positions.map((p) => ({ ...p })), store.get(w).v?.positions) }
            set(w, { v, at: now() })
            return o.vc.write(DEFI_SCOPE, w, v).catch(() => false)
          }
          const onHistory = (done: number, total: number) => set(w, { history: { done, total } })
          const v = await o.load(w, store.get(w).v, (x) => void keep(x), { earned, reuse: !!opts.reuse, onHistory })
          await keep(v)
          set(w, { updating: false, history: null })
        } catch (e) {
          set(w, { updating: false, history: null, error: String((e as Error)?.message || e) })
        } finally {
          running.delete(id)
        }
      })()
      running.set(id, { p, earned })
      return p
    },
    subscribe(fn) {
      subs.add(fn)
      return () => void subs.delete(fn)
    }
  }
  return store
}

/** minutes left of a history run at the keyless node's pace (about 0.85 transactions a second) */
export const historyMinutes = (h: { done: number; total: number }) => Math.max(1, Math.ceil((h.total - h.done) / 0.85 / 60))
