// Reflect Protect tranche tokens (pSyrupUSDC, pEHYUSD) keep a price when the public node or Jupiter fails now and
// then: the rate from the chain, Reflect's own dollar value when the node does not answer, the last good rate while
// both are down. Network stubbed: nothing leaves the machine.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const PSYRUP = 'sro4agJ6nJ89MJgj2DfDdx8zXVqSyZfCZjbhBfQaJU5'
const TRANCHE = 'FD4YydhzPpSmXwnHsX1oJBE4er4m9mg4ezaBN9cXgQbz'
const SYRUP = 'AvZZF1YaZDziPY2RCK4oJrRVrbN3mTD9NL24hPeaZeUj'

let rpcUp = true
let reflectUp = true
let calls: string[] = []
const rpcAnswer = (m: any) => {
  if (m.method === 'getTokenAccountsByOwner') return { value: [{ account: { data: { parsed: { info: { mint: SYRUP, tokenAmount: { uiAmountString: '877.8' } } } } } }] }
  if (m.method === 'getTokenSupply') return { value: { uiAmountString: '1000' } }
  throw new Error('unexpected ' + m.method)
}

beforeEach(() => {
  vi.resetModules()
  rpcUp = true
  reflectUp = true
  calls = []
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      if (url === 'https://rpc.stub') {
        const m = JSON.parse(String(init?.body))
        calls.push(m.method)
        if (!rpcUp) return new Response(JSON.stringify({ jsonrpc: '2.0', id: m.id, error: { code: -32005, message: 'node is behind' } }))
        return new Response(JSON.stringify({ jsonrpc: '2.0', id: m.id, result: rpcAnswer(m) }))
      }
      if (url === `https://prod.api.reflect.money/tranches/senior/${TRANCHE}/stats`) {
        calls.push('reflect')
        if (!reflectUp) return new Response('forbidden', { status: 403 })
        return new Response(JSON.stringify({ success: true, data: { exchange_rate_usdc: '10500', apy_bps_7d: 424, apyBreakdown: { additionalIncentives: [{ type: 'boosted_apy', apyBps: 815 }] } } }))
      }
      return new Response('{}', { status: 404 })
    })
  )
})
afterEach(() => vi.unstubAllGlobals())

async function load() {
  const sol = await import('../src/positions/solana')
  sol.setSolanaRpc('https://rpc.stub')
  return import('../src/positions/rates')
}

describe('Reflect Protect rate', () => {
  it('a known tranche token is recognised without Jupiter, and needs no lookup of its tranche', async () => {
    const r = await load()
    expect(r.hasRate(PSYRUP, undefined)).toBe(true)
    const rr = await r.redemptionRate(PSYRUP)
    expect(rr?.rate).toBeCloseTo(0.8778)
    expect(rr?.underlying).toBe(SYRUP)
    expect(rr?.usd).toBeCloseTo(1.05)
    expect(calls).not.toContain('getAccountInfo')
  })

  it('the node down: Reflect’s own dollar value', async () => {
    const r = await load()
    rpcUp = false
    const rr = await r.redemptionRate(PSYRUP)
    expect(rr).toMatchObject({ stable: true })
    expect(rr?.rate).toBeCloseTo(1.05)
  })

  it('both down after a good read: the last good rate stands in, and a failure is asked again soon', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      const r = await load()
      const good = await r.redemptionRate(PSYRUP)
      vi.setSystemTime(Date.now() + 11 * 60_000)
      rpcUp = false
      reflectUp = false
      expect(await r.redemptionRate(PSYRUP)).toEqual(good)
      // back up a minute later: read again at once (a failure is not kept for ten minutes)
      rpcUp = true
      reflectUp = true
      vi.setSystemTime(Date.now() + 60_000)
      const n = calls.length
      await r.redemptionRate(PSYRUP)
      expect(calls.length).toBeGreaterThan(n)
    } finally {
      vi.useRealTimers()
    }
  })

  it('the yield as Reflect shows it: 7-day yield plus the holders’ airdrops', async () => {
    const r = await load()
    expect(await r.reflectProtectedApy(PSYRUP)).toBeCloseTo(0.1239)
  })
})
