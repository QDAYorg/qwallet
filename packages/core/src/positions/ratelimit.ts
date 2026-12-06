// Request budgeting for free API plans (Zerion, Helius): result caching, a per-second cap, and daily counters.

const counters = new Map<string, { day: string; n: number }>()
const today = () => new Date().toISOString().slice(0, 10)

export function count(service: string) {
  const d = today()
  const c = counters.get(service)
  if (!c || c.day !== d) counters.set(service, { day: d, n: 1 })
  else c.n++
}

export function usageToday(): Record<string, number> {
  const d = today()
  const out: Record<string, number> = {}
  for (const [k, v] of counters) if (v.day === d) out[k] = v.n
  return out
}

/** Reuse a result for `ttlMs`; concurrent callers share one in-flight request. */
const memo = new Map<string, { t: number; p: Promise<unknown> }>()
export function cached<T>(key: string, ttlMs: number, fn: () => Promise<T>): Promise<T> {
  const c = memo.get(key)
  if (c && Date.now() - c.t < ttlMs) return c.p as Promise<T>
  const p = fn()
  memo.set(key, { t: Date.now(), p })
  p.catch(() => memo.delete(key))
  return p
}

/** Drop a cached result so the next call fetches fresh data. */
export function invalidate(key: string) {
  memo.delete(key)
}

/** At most `perSecond` calls started per second, the rest wait their turn. */
export function rateLimiter(perSecond: number) {
  let next = 0
  return async function slot() {
    const now = Date.now()
    const at = Math.max(now, next)
    next = at + 1000 / perSecond
    if (at > now) await new Promise((r) => setTimeout(r, at - now))
  }
}
