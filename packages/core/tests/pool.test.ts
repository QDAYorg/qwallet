// The public Solana RPC pool: failover on dead / slow / rate-limited nodes, the healthy node remembered,
// per-method refusals (publicnode blocks getTokenAccountsByOwner), real errors passed through, the user's node alone.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { RpcError } from '../src/rpc'
import { SOL_PUBLIC_RPCS, poolHealth, resetPoolHealth, rpcPool, solMainnetRpc, solWsUrls } from '../src/sol/pool'

type Reply = { status?: number; body?: unknown; throws?: string }
/** A fake fetch: `plan(url, method)` decides each answer; every call is recorded. */
function fakeFetch(plan: (url: string, method: string, n: number) => Reply) {
  const calls: { url: string; method: string }[] = []
  const f = async (url: string, init: { body: string }) => {
    const method = JSON.parse(init.body).method
    calls.push({ url, method })
    const r = plan(url, method, calls.length)
    if (r.throws) throw Object.assign(new Error(r.throws), { name: r.throws })
    return { status: r.status ?? 200, text: async () => (typeof r.body === 'string' ? r.body : JSON.stringify(r.body)) }
  }
  return { f, calls }
}
const ok = (result: unknown): Reply => ({ body: { jsonrpc: '2.0', id: 1, result } })
const A = 'https://a.example',
  B = 'https://b.example',
  C = 'https://c.example'

afterEach(() => resetPoolHealth())

describe('Solana RPC pool', () => {
  it('uses the first node while it answers', async () => {
    const { f, calls } = fakeFetch(() => ok(5))
    const rpc = rpcPool([A, B], { fetch: f })
    expect(await rpc('getSlot')).toBe(5)
    expect(await rpc('getSlot')).toBe(5)
    expect(calls.map((c) => c.url)).toEqual([A, A])
  })

  it('moves on after 429, 5xx, a timeout or no connection, and remembers the healthy node', async () => {
    for (const bad of [{ status: 429, body: 'slow down' }, { status: 503, body: '<html>' }, { throws: 'TimeoutError' }, { throws: 'TypeError' }] as Reply[]) {
      resetPoolHealth()
      const { f, calls } = fakeFetch((url) => (url === A ? bad : ok(7)))
      const rpc = rpcPool([A, B, C], { fetch: f })
      expect(await rpc('getBalance', ['x'])).toBe(7)
      expect(await rpc('getBalance', ['x'])).toBe(7)
      // the second call goes straight to B: A rests, B is remembered
      expect(calls.map((c) => c.url)).toEqual([A, B, B])
      expect(poolHealth([A, B, C])?.best).toBe(B)
    }
  })

  it('a node that rate-limits in a JSON-RPC error counts as down too', async () => {
    const { f, calls } = fakeFetch((url) => (url === A ? { body: { jsonrpc: '2.0', id: 1, error: { code: -32005, message: 'Too many requests for a specific RPC call' } } } : ok(1)))
    expect(await rpcPool([A, B], { fetch: f })('getSlot')).toBe(1)
    expect(calls.map((c) => c.url)).toEqual([A, B])
  })

  it('goes back to a rested node after its pause', async () => {
    let t = 1_000_000
    const down = new Set([A])
    const { f, calls } = fakeFetch((url) => (down.has(url) ? { status: 502 } : ok(url)))
    const rpc = rpcPool([A, B], { fetch: f, now: () => t, restMs: 30_000 })
    expect(await rpc('getSlot')).toBe(B)
    down.clear()
    // B stays the remembered one while it answers
    expect(await rpc('getSlot')).toBe(B)
    // later B fails: A has rested and takes over within the same call
    t += 31_000
    down.add(B)
    calls.length = 0
    expect(await rpc('getSlot')).toBe(A)
    expect(calls.map((c) => c.url)).toEqual([B, A])
  })

  it('a node the user set is the only one, even when it fails', async () => {
    const seen: string[] = []
    let status = 200
    vi.stubGlobal('fetch', async (u: string) => (seen.push(u), new Response(status === 200 ? JSON.stringify({ jsonrpc: '2.0', id: 1, result: 1 }) : '', { status })))
    try {
      expect(await solMainnetRpc('https://mine.example')('getSlot')).toBe(1)
      status = 503
      await expect(solMainnetRpc('https://mine.example')('getSlot')).rejects.toThrow()
      expect(new Set(seen)).toEqual(new Set(['https://mine.example']))
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('skips a node for the one method it refuses (publicnode and getTokenAccountsByOwner)', async () => {
    const { f, calls } = fakeFetch((url, method) => (url === A && method === 'getTokenAccountsByOwner' ? { body: { jsonrpc: '2.0', id: 1, error: { code: -32602, message: 'Request blocked' } } } : ok(url === A ? 'a' : { value: [] })))
    const rpc = rpcPool([A, B], { fetch: f })
    expect(await rpc('getTokenAccountsByOwner', [])).toEqual({ value: [] })
    // next time the method goes straight to B, everything else still to A
    expect(await rpc('getTokenAccountsByOwner', [])).toEqual({ value: [] })
    expect(await rpc('getBalance', [])).toBe('a')
    expect(calls.map((c) => `${c.url} ${c.method}`)).toEqual([`${A} getTokenAccountsByOwner`, `${B} getTokenAccountsByOwner`, `${B} getTokenAccountsByOwner`, `${A} getBalance`])
  })

  it('passes a real error through at once, without trying other nodes', async () => {
    const { f, calls } = fakeFetch(() => ({ body: { jsonrpc: '2.0', id: 1, error: { code: -32002, message: 'Transaction simulation failed: Blockhash not found' } } }))
    const rpc = rpcPool([A, B], { fetch: f })
    await expect(rpc('sendTransaction', ['tx'])).rejects.toMatchObject({ code: -32002 })
    await expect(rpc('sendTransaction', ['tx'])).rejects.toBeInstanceOf(RpcError)
    expect(calls.map((c) => c.url)).toEqual([A, A])
  })

  it('treats 401/403 (key needed, browsers refused) as down for longer', async () => {
    let t = 0
    const { f } = fakeFetch((url) => (url === A ? { status: 403, body: { jsonrpc: '2.0', error: { code: 403, message: 'Access forbidden' } } } : ok(2)))
    const rpc = rpcPool([A, B], { fetch: f, now: () => t, restMs: 1000 })
    expect(await rpc('getSlot')).toBe(2)
    expect(poolHealth([A, B])!.down.get(A)).toBe(10_000)
  })

  it('when every node is down: one more try after a pause, then the last error', async () => {
    const { f, calls } = fakeFetch(() => ({ status: 503 }))
    const rpc = rpcPool([A, B], { fetch: f })
    await expect(rpc('getSlot')).rejects.toThrow(/HTTP 503/)
    expect(calls.length).toBe(3)
    // a blip: the second round succeeds
    resetPoolHealth()
    const g = fakeFetch((_, __, n) => (n <= 2 ? { status: 503 } : ok(9)))
    expect(await rpcPool([A, B], { fetch: g.f })('getSlot')).toBe(9)
  })

  it('a non-JSON 200 (a captive portal page) is a dead node', async () => {
    const { f } = fakeFetch((url) => (url === A ? { body: '<html>login</html>' } : ok(3)))
    expect(await rpcPool([A, B], { fetch: f })('getSlot')).toBe(3)
  })

  it('public lists: publicnode first; Solana’s own node only where no Origin is sent', () => {
    expect(SOL_PUBLIC_RPCS.browser[0]).toBe('https://solana-rpc.publicnode.com')
    expect(SOL_PUBLIC_RPCS.native[0]).toBe('https://solana-rpc.publicnode.com')
    expect(SOL_PUBLIC_RPCS.browser.some((u) => u.includes('mainnet-beta'))).toBe(false)
    expect(SOL_PUBLIC_RPCS.native).toContain('https://api.mainnet-beta.solana.com')
    for (const u of [...SOL_PUBLIC_RPCS.browser, ...SOL_PUBLIC_RPCS.native]) expect(u).toMatch(/^https:\/\/[^?]+$/) // keyless
  })

  it('WebSocket addresses: the user’s node alone, else the public ones', () => {
    expect(solWsUrls({ mainnet: true, custom: 'https://rpc.example/?k=1' })).toEqual(['wss://rpc.example/?k=1'])
    expect(solWsUrls({ mainnet: true, platform: 'browser' })[0]).toBe('wss://solana-rpc.publicnode.com')
    expect(solWsUrls({ mainnet: false })).toEqual(['wss://api.devnet.solana.com'])
    expect(solWsUrls({ mainnet: false, localnet: true })).toEqual(['ws://127.0.0.1:18900'])
  })
})
