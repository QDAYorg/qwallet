// One WebSocket to wss://api.hyperliquid.xyz/ws for the open trading window: subscriptions by JSON
// ({"method":"subscribe","subscription":{...}}), data under the channel named by the subscription type, a ping every
// 30 s (the server drops idle connections), and a reconnect with the same subscriptions after a drop.
// Docs: https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api/websocket (and /subscriptions, /timeouts-and-heartbeats).
import { HL_WS } from './info'

export type Sub = { type: string; [k: string]: unknown }
type Listener = (data: any) => void

/** The data of `msg` belongs to `sub`: same channel and, where the data says, the same coin / interval / user. */
export function matches(sub: Sub, msg: { channel?: string; data?: any }): boolean {
  if (msg.channel !== sub.type) return false
  const d = msg.data
  if (!d || typeof d !== 'object') return true
  const coin = Array.isArray(d) ? d[0]?.s ?? d[0]?.coin : d.coin ?? d.s
  if (sub.coin !== undefined && coin !== undefined && coin !== sub.coin) return false
  if (sub.interval !== undefined && !Array.isArray(d) && d.i !== undefined && d.i !== sub.interval) return false
  if (sub.user !== undefined && typeof d.user === 'string' && d.user.toLowerCase() !== String(sub.user).toLowerCase()) return false
  return true
}

export class HlSocket {
  private ws: WebSocket | null = null
  private subs = new Map<string, { sub: Sub; fns: Set<Listener> }>()
  private ping: ReturnType<typeof setInterval> | null = null
  private retry: ReturnType<typeof setTimeout> | null = null
  private tries = 0
  private closed = false
  constructor(private url = HL_WS, private make: (url: string) => WebSocket = (u) => new WebSocket(u)) {}

  private send(x: unknown) {
    if (this.ws?.readyState === 1) this.ws.send(JSON.stringify(x))
  }
  private open() {
    if (this.closed || this.ws) return
    const ws = this.make(this.url)
    this.ws = ws
    ws.onopen = () => {
      this.tries = 0
      for (const { sub } of this.subs.values()) this.send({ method: 'subscribe', subscription: sub })
      this.ping = setInterval(() => this.send({ method: 'ping' }), 30_000)
    }
    ws.onmessage = (e: MessageEvent) => {
      let msg: any
      try {
        msg = JSON.parse(String(e.data))
      } catch {
        return
      }
      if (!msg?.channel || msg.channel === 'pong' || msg.channel === 'subscriptionResponse') return
      for (const { sub, fns } of this.subs.values()) if (matches(sub, msg)) for (const f of fns) f(msg.data)
    }
    const drop = () => {
      if (this.ws !== ws) return
      this.ws = null
      if (this.ping) clearInterval(this.ping)
      this.ping = null
      if (this.closed) return
      // back off: 1 s, 2 s, 4 s… up to 30 s
      this.retry = setTimeout(() => this.open(), Math.min(30_000, 1000 * 2 ** this.tries++))
    }
    ws.onclose = drop
    ws.onerror = () => {
      try {
        ws.close()
      } catch {
        drop()
      }
    }
  }

  /** Listen to `sub`; returns the unsubscribe. The first listener opens the socket. */
  on(sub: Sub, fn: Listener): () => void {
    this.closed = false
    const key = JSON.stringify(sub)
    let s = this.subs.get(key)
    if (!s) {
      s = { sub, fns: new Set() }
      this.subs.set(key, s)
      this.send({ method: 'subscribe', subscription: sub })
    }
    s.fns.add(fn)
    this.open()
    return () => {
      const x = this.subs.get(key)
      if (!x) return
      x.fns.delete(fn)
      if (x.fns.size) return
      this.subs.delete(key)
      this.send({ method: 'unsubscribe', subscription: sub })
    }
  }
  /** Closes the socket and forgets every subscription (the window closed). */
  close() {
    this.closed = true
    this.subs.clear()
    if (this.retry) clearTimeout(this.retry)
    if (this.ping) clearInterval(this.ping)
    this.ping = null
    const ws = this.ws
    this.ws = null
    try {
      ws?.close()
    } catch {
      /* already closed */
    }
  }
}
