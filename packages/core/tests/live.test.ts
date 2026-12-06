// Live balances: the Solana watcher (subscriptions, debounce, reconnect, giving up, close) over a fake WebSocket,
// the watch list, and merging a polled EVM chain into the asset list.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ed25519 } from '@noble/curves/ed25519.js'
import { b58, getAta, TOKEN_2022_PROGRAM, TOKEN_PROGRAM } from '../src/sol/tx'
import { MAX_SOL_WATCH, mergeChain, solWatchAccounts, throttle, watchSolana, type LiveAsset, type WsLike } from '../src/live'

/** random test keys, never used on any chain */
const key = () => b58.encode(ed25519.getPublicKey(ed25519.utils.randomSecretKey()))

class FakeWs implements WsLike {
  static all: FakeWs[] = []
  readyState = 0
  sent: any[] = []
  closed = false
  onopen: ((ev: any) => void) | null = null
  onmessage: ((ev: { data: any }) => void) | null = null
  onclose: ((ev: any) => void) | null = null
  onerror: ((ev: any) => void) | null = null
  constructor(public url: string) {
    FakeWs.all.push(this)
  }
  send(d: string) {
    this.sent.push(JSON.parse(d))
  }
  close() {
    this.closed = true
  }
  open() {
    this.readyState = 1
    this.onopen?.({})
  }
  push(m: unknown) {
    this.onmessage?.({ data: JSON.stringify(m) })
  }
  drop() {
    this.readyState = 3
    this.onclose?.({})
  }
}
const socket = (u: string) => new FakeWs(u)
const note = (method = 'accountNotification') => ({ jsonrpc: '2.0', method, params: { subscription: 1, result: {} } })

beforeEach(() => {
  FakeWs.all = []
  vi.useFakeTimers()
})
afterEach(() => vi.useRealTimers())

describe('Solana watcher', () => {
  it('subscribes to every account and to the wallet’s logs once open', () => {
    const owner = key()
    watchSolana({ urls: ['wss://a'], accounts: [owner, 'X'], mentions: owner, onChange: () => undefined, socket })
    const ws = FakeWs.all[0]
    expect(ws.url).toBe('wss://a')
    ws.open()
    expect(ws.sent.map((m) => m.method)).toEqual(['accountSubscribe', 'accountSubscribe', 'logsSubscribe'])
    expect(ws.sent[0].params[0]).toBe(owner)
    expect(ws.sent[2].params[0]).toEqual({ mentions: [owner] })
  })

  it('a burst of notifications is one refresh, after it settles', () => {
    const onChange = vi.fn()
    watchSolana({ urls: ['wss://a'], accounts: ['A'], onChange, socket, debounceMs: 1000 })
    const ws = FakeWs.all[0]
    ws.open()
    ws.push({ jsonrpc: '2.0', id: 1, result: 77 }) // the subscription answer is not a change
    ws.push(note())
    vi.advanceTimersByTime(500)
    ws.push(note('logsNotification'))
    ws.push(note())
    expect(onChange).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1000)
    expect(onChange).toHaveBeenCalledTimes(1)
    ws.push('not json' as any)
    vi.advanceTimersByTime(5000)
    expect(onChange).toHaveBeenCalledTimes(1)
  })

  it('reconnects to the next URL with a growing pause, refreshes after coming back, gives up after N failures', () => {
    const onChange = vi.fn()
    const w = watchSolana({ urls: ['wss://a', 'wss://b'], accounts: ['A'], onChange, socket, maxFailures: 3, debounceMs: 10 })
    FakeWs.all[0].open()
    FakeWs.all[0].drop()
    expect(w.state).toBe('connecting')
    vi.advanceTimersByTime(1999)
    expect(FakeWs.all.length).toBe(1)
    vi.advanceTimersByTime(1)
    expect(FakeWs.all[1].url).toBe('wss://b')
    // back: one catch-up refresh, since changes may have been missed
    FakeWs.all[1].open()
    vi.advanceTimersByTime(10)
    expect(onChange).toHaveBeenCalledTimes(1)
    FakeWs.all[1].drop()
    vi.advanceTimersByTime(4000)
    expect(FakeWs.all[2].url).toBe('wss://a')
    FakeWs.all[2].drop()
    // third failure in a row: stop (pull-to-refresh still works)
    expect(w.state).toBe('stopped')
    vi.advanceTimersByTime(120_000)
    expect(FakeWs.all.length).toBe(3)
  })

  it('pings a quiet connection and stops everything on close', () => {
    const onChange = vi.fn()
    const w = watchSolana({ urls: ['wss://a'], accounts: ['A'], onChange, socket, pingMs: 1000 })
    const ws = FakeWs.all[0]
    ws.open()
    vi.advanceTimersByTime(3000)
    expect(ws.sent.filter((m) => m.method === 'ping').length).toBe(3)
    ws.push(note())
    w.close()
    expect(ws.closed).toBe(true)
    expect(w.state).toBe('stopped')
    vi.advanceTimersByTime(60_000)
    // no refresh after close, no reconnect, no more pings
    expect(onChange).not.toHaveBeenCalled()
    expect(FakeWs.all.length).toBe(1)
    expect(ws.sent.filter((m) => m.method === 'ping').length).toBe(3)
  })

  it('watch list: the wallet plus both token-program accounts per coin, capped', () => {
    const owner = key()
    const mint = key()
    expect(solWatchAccounts(owner, ['SOL', mint, mint])).toEqual([owner, getAta(owner, mint, TOKEN_PROGRAM), getAta(owner, mint, TOKEN_2022_PROGRAM)])
    const many = Array.from({ length: 40 }, key)
    const list = solWatchAccounts(owner, many)
    expect(list.length).toBeLessThanOrEqual(MAX_SOL_WATCH)
    expect(list[0]).toBe(owner)
    expect(solWatchAccounts(owner, ['not-a-mint'])).toEqual([owner])
  })
})

describe('EVM poll merge', () => {
  const a = (o: Partial<LiveAsset>): LiveAsset & { tag?: string } => ({ chain: 'evm', chainId: 1, chainName: 'Ethereum', id: 'native', symbol: 'ETH', decimals: 18, amount: '1000000000000000000', ui: '1', ...o })
  const sol = { chain: 'solana', chainName: 'Solana', id: 'SOL', symbol: 'SOL', decimals: 9, amount: '5', ui: '0.000000005', usd: 1 }

  it('returns the same list when nothing changed (no redraw)', () => {
    const prev = [sol, a({ usd: 3000 }), a({ id: '0xusdc', symbol: 'USDC', decimals: 6, amount: '5000000', ui: '5', usd: 5 })]
    const same = mergeChain(prev, [a({}), a({ id: '0xusdc', symbol: 'USDC', decimals: 6, amount: '5000000', ui: '5' })], 1)
    expect(same).toBe(prev)
  })

  it('a new amount keeps the coin’s place, logo and price; the dollar value follows', () => {
    const prev = [sol, a({ usd: 3000, icon: 'eth.png', change24h: 2 }), a({ chainId: 8453, chainName: 'Base', usd: 1500, amount: '500000000000000000', ui: '0.5' })]
    const next = mergeChain(prev, [a({ amount: '2000000000000000000', ui: '2' })], 1)
    expect(next).not.toBe(prev)
    expect(next[0]).toBe(sol)
    expect(next[1]).toMatchObject({ ui: '2', usd: 6000, icon: 'eth.png', change24h: 2 })
    expect(next[2]).toBe(prev[2]) // another chain is untouched
  })

  it('a new token on the chain appears, priced by its symbol elsewhere; an emptied one goes', () => {
    const prev = [a({ usd: 3000 }), a({ id: '0xold', symbol: 'OLD', amount: '1', ui: '1', usd: 1 }), a({ chainId: 10, chainName: 'Optimism', id: '0xusdc-op', symbol: 'USDC', decimals: 6, amount: '1000000', ui: '1', usd: 1 }), sol]
    const next = mergeChain(prev, [a({}), a({ id: '0xusdc', symbol: 'USDC', decimals: 6, amount: '7000000', ui: '7' })], 1)
    expect(next.map((x) => x.id)).toEqual(['native', '0xusdc', '0xusdc-op', 'SOL'])
    expect(next[1].usd).toBe(7)
    // a coin with no known price has no dollar value (not $0)
    const unknown = mergeChain(prev, [a({}), a({ id: '0xnew', symbol: 'NEW', amount: '9', ui: '9' })], 1)
    expect(unknown.find((x) => x.id === '0xnew')!.usd).toBeUndefined()
  })

  it('a chain that was not in the list is added at the end', () => {
    const next = mergeChain([sol], [a({ chainId: 42161, chainName: 'Arbitrum' })], 42161)
    expect(next.map((x) => x.chainName)).toEqual(['Solana', 'Arbitrum'])
  })
})

describe('throttle', () => {
  it('runs at once, then at most once per pause, with the last call kept', () => {
    vi.setSystemTime(1_000_000)
    const fn = vi.fn()
    const t = throttle(fn, 1000)
    t()
    t()
    t()
    expect(fn).toHaveBeenCalledTimes(1)
    vi.advanceTimersByTime(1000)
    expect(fn).toHaveBeenCalledTimes(2)
    t.cancel()
    t()
    vi.advanceTimersByTime(999)
    expect(fn).toHaveBeenCalledTimes(2)
    vi.advanceTimersByTime(1)
    expect(fn).toHaveBeenCalledTimes(3)
  })
})
