// Tiny JSON-RPC client (fetch only), shared by Solana and helpers. Retries on 429 / 5xx.
export class RpcError extends Error {
  constructor(
    message: string,
    public code?: number,
    public data?: unknown
  ) {
    super(message)
  }
}
export type Rpc = <T = any>(method: string, params?: unknown[]) => Promise<T>

let id = 0
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

/** `own429`: a 429 is thrown at once with the server's text, for callers that know how long the server waits. */
export async function getJson<T = any>(url: string, init: RequestInit & { timeoutMs?: number; retries?: number; own429?: boolean } = {}): Promise<T> {
  const { timeoutMs = 20000, retries = 2, own429 = false, ...rest } = init
  let last: unknown
  for (let a = 0; a <= retries; a++) {
    try {
      const res = await fetch(url, { ...rest, headers: { accept: 'application/json', ...(rest.headers || {}) }, signal: timeoutSignal(timeoutMs) })
      if (res.status === 429 && own429) throw new RpcError(`HTTP 429: ${(await res.text().catch(() => '')).slice(0, 200)}`, 429)
      if (res.status === 429 || res.status >= 500) {
        last = new RpcError(`HTTP ${res.status}`, res.status)
        if (a < retries) await sleep(500 * (a + 1) ** 2)
        continue
      }
      const text = await res.text()
      if (!res.ok) throw new RpcError(`HTTP ${res.status}: ${text.slice(0, 160)}`, res.status)
      return JSON.parse(text) as T
    } catch (e) {
      last = e
      if (e instanceof RpcError && e.code && e.code < 500 && (e.code !== 429 || own429)) throw e
      if (a < retries) await sleep(400 * (a + 1))
    }
  }
  throw last instanceof Error ? last : new Error(String(last))
}

export function jsonRpc(url: string, opts: { slot?: () => Promise<void> } = {}): Rpc {
  return async <T>(method: string, params: unknown[] = []) => {
    await opts.slot?.()
    const r = await getJson<any>(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: ++id, method, params }), retries: method === 'sendTransaction' || method === 'eth_sendRawTransaction' || method === 'eth_sendUserOperation' ? 0 : 2 })
    if (r.error) throw new RpcError(r.error.message || 'RPC error', r.error.code, r.error.data)
    return r.result as T
  }
}

/** At most `perSecond` calls started per second. */
export function rateLimiter(perSecond: number) {
  let next = 0
  return async () => {
    const now = Date.now()
    const at = Math.max(now, next)
    next = at + 1000 / perSecond
    if (at > now) await sleep(at - now)
  }
}

/** AbortSignal.timeout where available (browsers, Node), AbortController + timer elsewhere (React Native). */
export function timeoutSignal(ms: number): AbortSignal {
  const t = (AbortSignal as any).timeout
  if (typeof t === 'function') return t.call(AbortSignal, ms)
  const c = new AbortController()
  setTimeout(() => c.abort(), ms)
  return c.signal
}
