// Solana mainnet through a small pool of keyless public nodes. Each call goes to the node that answered last;
// a node that times out, rate-limits (429), fails (5xx) or refuses the caller (401/403) rests for a while and
// the call moves on to the next one. A node that refuses one method (publicnode: getTokenAccountsByOwner) is
// skipped for that method only. A node the user set by hand is the only one used: no fallback behind their back.
import { RpcError, jsonRpc, timeoutSignal, type Rpc } from '../rpc'

/** Where the requests come from: browsers send an Origin header (Solana's own node refuses those), React Native does not. */
export type RpcPlatform = 'browser' | 'native'

/**
 * Keyless public mainnet nodes, checked 2026-11-13 with and without an Origin header:
 * - publicnode: fast, no rate limit seen, CORS *, but it blocks getTokenAccountsByOwner;
 * - solanavibestation: full method set, CORS *, about 3 requests per second;
 * - api.mainnet-beta.solana.com: full method set, 403 for any request with an Origin header (so native only);
 * - ZAN: answers only requests that carry an Origin (so browser only), with frequent 403s: the last resort.
 */
export const SOL_PUBLIC_RPCS: Record<RpcPlatform, readonly string[]> = {
  browser: ['https://solana-rpc.publicnode.com', 'https://public.rpc.solanavibestation.com', 'https://api.zan.top/node/v1/solana/mainnet/public'],
  native: ['https://solana-rpc.publicnode.com', 'https://public.rpc.solanavibestation.com', 'https://api.mainnet-beta.solana.com']
}
/** WebSocket (account and log subscriptions) for the same nodes; Solana's own refuses browsers here too. */
export const SOL_PUBLIC_WS: Record<RpcPlatform, readonly string[]> = {
  browser: ['wss://solana-rpc.publicnode.com', 'wss://public.rpc.solanavibestation.com'],
  native: ['wss://solana-rpc.publicnode.com', 'wss://public.rpc.solanavibestation.com', 'wss://api.mainnet-beta.solana.com']
}

/** React Native sets navigator.product; everything else (extension pages, the service worker, Node) counts as a browser. */
export const rpcPlatform = (): RpcPlatform => (typeof navigator !== 'undefined' && (navigator as { product?: string }).product === 'ReactNative' ? 'native' : 'browser')

/** The mainnet RPC: the user's own node when set (and only it), the public pool otherwise. */
export function solMainnetRpc(custom?: string, platform: RpcPlatform = rpcPlatform()): Rpc {
  return custom ? jsonRpc(custom) : rpcPool(SOL_PUBLIC_RPCS[platform])
}

/** WebSocket addresses for live balances: the user's own node (https → wss) or the public ones. */
export function solWsUrls(o: { mainnet: boolean; custom?: string; localnet?: boolean; platform?: RpcPlatform }): string[] {
  if (o.mainnet) return o.custom ? [o.custom.replace(/^http/, 'ws')] : [...SOL_PUBLIC_WS[o.platform ?? rpcPlatform()]]
  return [o.localnet ? 'ws://127.0.0.1:18900' : 'wss://api.devnet.solana.com']
}

/* ---------------- the pool ---------------- */
type FetchLike = (url: string, init: { method: string; headers: Record<string, string>; body: string; signal?: AbortSignal }) => Promise<{ status: number; text(): Promise<string> }>
export interface PoolOptions {
  /** per attempt; the whole call can take up to this times the number of nodes */
  timeoutMs?: number
  /** how long a failed node rests */
  restMs?: number
  /** tests */
  fetch?: FetchLike
  now?: () => number
}
interface Health {
  /** the node that answered last */
  best: string
  /** node → resting until */
  down: Map<string, number>
  /** node + ' ' + method → skip until */
  refused: Map<string, number>
}
const health = new Map<string, Health>()
/** The pool's memory, for tests and diagnostics. */
export const poolHealth = (urls: readonly string[]) => health.get(urls.join('|'))
export const resetPoolHealth = () => health.clear()

/** The node failed as a whole: unreachable, slow, rate-limited, broken, or refuses this caller. */
class NodeDown extends Error {
  constructor(
    message: string,
    public rest: number
  ) {
    super(message)
  }
}
/** Errors a node gives for what it does not serve (rather than for what was asked): the next node may serve it. */
const REFUSED = /blocked|method not (found|supported|allowed|available)|not available on|paid plan|free plan|api.?key|unauthori[sz]ed|forbidden|whitelist|origin required/i
const LIMITED = /rate.?limit|too many|exceeded|limit reached/i
const LIMIT_CODES = new Set([-32005, -32029, 429])

let id = 0
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

export function rpcPool(urls: readonly string[], opts: PoolOptions = {}): Rpc {
  if (!urls.length) throw new Error('The RPC pool is empty')
  const key = urls.join('|')
  const h = health.get(key) ?? { best: urls[0], down: new Map(), refused: new Map() }
  health.set(key, h)
  const timeoutMs = opts.timeoutMs ?? 10_000
  const restMs = opts.restMs ?? 30_000
  const now = opts.now ?? Date.now
  const doFetch: FetchLike = opts.fetch ?? ((u, i) => fetch(u, i))

  async function once(url: string, body: string, ms: number): Promise<any> {
    let status: number, text: string
    try {
      const res = await doFetch(url, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json' }, body, signal: timeoutSignal(ms) })
      status = res.status
      text = await res.text()
    } catch (e) {
      throw new NodeDown(`${hostOf(url)}: ${(e as Error)?.name === 'TimeoutError' || (e as Error)?.name === 'AbortError' ? 'no response' : 'no connection'}`, restMs)
    }
    if (status === 401 || status === 403) throw new NodeDown(`${hostOf(url)}: HTTP ${status}`, restMs * 10)
    if (status === 429 || status === 408 || status >= 500) throw new NodeDown(`${hostOf(url)}: HTTP ${status}`, restMs)
    let r: any
    try {
      r = JSON.parse(text)
    } catch {
      throw new NodeDown(`${hostOf(url)}: HTTP ${status}, not JSON`, restMs)
    }
    if (status >= 400 && !r?.error) throw new NodeDown(`${hostOf(url)}: HTTP ${status}`, restMs)
    return r
  }

  /** best first, then the rest in list order; resting nodes and nodes that refused this method go last */
  function order(method: string): string[] {
    const t = now()
    const rank = (u: string) => ((h.refused.get(u + ' ' + method) ?? 0) > t ? 2 : (h.down.get(u) ?? 0) > t ? 1 : 0)
    return [h.best, ...urls.filter((u) => u !== h.best)].map((u, i) => ({ u, r: rank(u), i })).sort((a, b) => a.r - b.r || a.i - b.i).map((x) => x.u)
  }

  return async <T>(method: string, params: unknown[] = []) => {
    const body = JSON.stringify({ jsonrpc: '2.0', id: ++id, method, params })
    const ms = method === 'sendTransaction' ? Math.max(timeoutMs, 15_000) : timeoutMs
    let last: Error | undefined
    // a node that serves only what others refuse (token lists) does not become the default for everything
    let refusedSomewhere = urls.some((u) => (h.refused.get(u + ' ' + method) ?? 0) > now())
    const answered = (url: string) => {
      if (!refusedSomewhere) h.best = url
      h.down.delete(url)
    }
    // a second round, after a short pause, only when every node failed as a whole (a burst of 429s, a blip)
    for (let round = 0; round < 2; round++) {
      let allDown = true
      for (const url of round === 0 ? order(method) : order(method).slice(0, 1)) {
        try {
          const r = await once(url, body, ms)
          if (r.error) {
            const code = Number(r.error.code)
            const msg = String(r.error.message || 'RPC error')
            if (LIMIT_CODES.has(code) || LIMITED.test(msg)) throw new NodeDown(`${hostOf(url)}: ${msg}`, restMs)
            if (REFUSED.test(msg) || code === -32601) {
              h.refused.set(url + ' ' + method, now() + restMs * 20)
              refusedSomewhere = true
              last = new RpcError(msg, code, r.error.data)
              allDown = false
              continue
            }
            // a real answer (bad params, a failed simulation, an unknown blockhash): the node is fine
            answered(url)
            throw new RpcError(msg, code, r.error.data)
          }
          answered(url)
          return r.result as T
        } catch (e) {
          if (!(e instanceof NodeDown)) throw e
          h.down.set(url, now() + e.rest)
          last = e
        }
      }
      if (!allDown) break
      if (round === 0) await sleep(400)
    }
    throw last ?? new Error('Solana nodes are not responding')
  }
}

const hostOf = (u: string) => {
  try {
    return new URL(u).host
  } catch {
    return u
  }
}
