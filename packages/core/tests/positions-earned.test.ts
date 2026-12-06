// What was put in, earned and since when, worked out from the wallet's own transactions as the DeFi tracker does
// (history.ts computeEarned). vectors/defi-history.json holds transactions recorded from a real wallet with Unitas
// sUSDu, an Exponent senior tranche and a marginfi deposit, reduced to what computeEarned reads (time, programs,
// balance changes by mint) under made-up signatures; the owner here is a fresh throwaway key. RPC and DefiLlama are
// stubs: nothing reaches the network. The expected numbers are the tracker's own for the same positions.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { b58 } from '../src/bytes'
import { computeEarned, setHistoryStore } from '../src/positions/history'
import { setSolanaRpc } from '../src/positions/solana'
import type { Position } from '../src/positions/shared/types'
import recorded from './vectors/defi-history.json'

const OWNER = b58.encode(crypto.getRandomValues(new Uint8Array(32)))
const SUSDU = '9iq5Q33RSiz1WcupHAQKbHBZkpn92UxBG2HfPWAZhMCa'
const SR = 'FvQP1fjox2GPSwkEhENuZisz8UeRURLWf7GYF9n2mURD'
const EHYUSD = 'HnnGv3HrSqjRpgdFmx7vQGjntNEoex1SU4e9Lxcxuihz'
const USDT = 'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB'
/** eHYUSD on the day of the tranche deposit (DefiLlama's historical price the tracker got) */
const EHYUSD_THEN = 1.4952

const pos = (x: Partial<Position> & Pick<Position, 'source' | 'kind' | 'tokens' | 'usd'>): Position => ({ id: x.source, walletId: 'me', chain: 'solana', protocol: { id: x.source, name: x.source }, ...x })

let rpcCalls: string[] = []
beforeEach(() => {
  rpcCalls = []
  setSolanaRpc('https://rpc.stub')
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      if (url === 'https://rpc.stub') {
        const m = JSON.parse(String(init?.body))
        rpcCalls.push(m.method)
        // nothing new on the chain: the history is the recorded one (each mint has one token account, with no new
        // transactions in it)
        const result = m.method === 'getTokenAccountsByOwner' ? { value: [{ pubkey: `acct-${m.params[1].mint}` }] } : []
        return new Response(JSON.stringify({ jsonrpc: '2.0', id: m.id, result }))
      }
      if (url.startsWith('https://coins.llama.fi/prices/historical/')) return new Response(JSON.stringify({ coins: { [`solana:${EHYUSD}`]: { price: EHYUSD_THEN } } }))
      return new Response('{}', { status: 404 })
    })
  )
  setHistoryStore({ [`solana2:${OWNER}`]: structuredClone(recorded) as any }, () => undefined)
})
afterEach(() => {
  vi.unstubAllGlobals()
  setSolanaRpc(undefined)
})

describe('earned from the wallet’s history (recorded)', () => {
  it('works out principal, earned and the first deposit like the tracker', async () => {
    const positions = [
      // a yield token in the wallet: its own transfers, paid in USDu (a dollar)
      pos({ source: 'solana-wallet', kind: 'vault', protocol: { id: 'unitas', name: 'Unitas' }, tokens: [{ symbol: 'sUSDu', amount: 688.616214, usd: 821.99, price: 821.99 / 688.616214, address: SUSDU }], usd: 821.99 }),
      // an Exponent tranche: its receipt, paid in eHYUSD at that day's price
      pos({ source: 'exponent', kind: 'vault', tokens: [{ symbol: 'sreHYUSD', amount: 203.58048, usd: 206.96, address: SR }], usd: 206.96, receiptMint: SR }),
      // a marginfi deposit: the transactions of its program, the same token in and now
      pos({ source: 'marginfi', kind: 'supply', protocol: { id: 'marginfi', name: 'marginfi' }, tokens: [{ symbol: 'USDT', amount: 601.7917, usd: 601.02, price: 601.02 / 601.7917, address: USDT }], usd: 601.02 }),
      // a position nothing in the history touches: no numbers
      pos({ source: 'kamino', kind: 'vault', protocol: { id: 'kamino', name: 'Kamino' }, tokens: [{ symbol: 'USDG', amount: 300.3, usd: 300.3, address: '2u1tszSeqZ3qBWF3uNGPFc8TzMk2tdiwknnRMWGWjGWH' }], usd: 300.3 }),
      // debt is never "earned"
      pos({ source: 'marginfi', kind: 'borrow', protocol: { id: 'marginfi', name: 'marginfi' }, tokens: [{ symbol: 'USDT', amount: 10, usd: 10, address: USDT }], usd: -10 })
    ]
    await computeEarned(positions, [{ id: 'me', label: 'x', sol: OWNER, color: '#fff' }])
    const [susdu, sr, mf, km, debt] = positions
    // tracker: earned 1.88, invested 820.12, since 2026-11-09
    expect(susdu.invested).toBeCloseTo(820.115308, 5)
    expect(susdu.earned).toBeCloseTo(821.99 - 820.115308, 5)
    expect(new Date(susdu.since! * 1000).toISOString().slice(0, 10)).toBe('2026-11-09')
    // tracker: earned 1.91, invested 205.05, since 2026-10-05
    expect(sr.invested).toBeCloseTo(137.137944 * EHYUSD_THEN, 5)
    expect(sr.earned).toBeCloseTo(206.96 - 137.137944 * EHYUSD_THEN, 5)
    expect(new Date(sr.since! * 1000).toISOString().slice(0, 10)).toBe('2026-10-05')
    // tracker: earned 1.27, invested 599.75, since 2026-11-10 (the gain counted in USDT, valued now)
    expect(mf.invested).toBeCloseTo(600.524189 * (601.02 / 601.7917), 5)
    expect(mf.earned).toBeCloseTo((601.7917 - 600.524189) * (601.02 / 601.7917), 5)
    expect(new Date(mf.since! * 1000).toISOString().slice(0, 10)).toBe('2026-11-10')
    expect([km.earned, km.invested, km.since]).toEqual([undefined, undefined, undefined])
    expect([debt.earned, debt.invested]).toEqual([undefined, undefined])
    // the recorded history was used: only the "anything new?" questions went to the node
    expect(new Set(rpcCalls)).toEqual(new Set(['getSignaturesForAddress', 'getTokenAccountsByOwner']))
  })

  it('a history that cannot explain the value (a deposit before the first known transaction) gives no numbers', async () => {
    // the same sUSDu, but four times as much as the history put in: the history is incomplete
    const p = pos({ source: 'solana-wallet', kind: 'vault', tokens: [{ symbol: 'sUSDu', amount: 2754, usd: 3288, address: SUSDU }], usd: 3288 })
    await computeEarned([p], [{ id: 'me', label: 'x', sol: OWNER, color: '#fff' }])
    expect([p.earned, p.invested, p.since]).toEqual([undefined, undefined, undefined])
  })

  it('from nothing: reads only the token account of the receipt, not the whole wallet, and hands the numbers out at once', async () => {
    setHistoryStore({}, () => undefined)
    const USDC = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v'
    const calls: { method: string; params: any[] }[] = []
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: RequestInit) => {
        if (url !== 'https://rpc.stub') return new Response('{}', { status: 404 })
        const m = JSON.parse(String(init?.body))
        calls.push(m)
        let result: any = []
        if (m.method === 'getTokenAccountsByOwner') result = { value: [{ pubkey: 'acct-receipt' }] }
        else if (m.method === 'getSignaturesForAddress') result = m.params[0] === 'acct-receipt' ? [{ signature: 'sig-deposit', blockTime: 1794000000 }] : []
        else if (m.method === 'getTransaction')
          // 100 USDC in, 90 sUSDu out
          result = {
            transaction: { message: { instructions: [{ programId: 'Prog1111111111111111111111111111111111111111' }] } },
            meta: {
              innerInstructions: [],
              logMessages: [],
              preTokenBalances: [{ owner: OWNER, mint: USDC, uiTokenAmount: { uiAmountString: '100' } }],
              postTokenBalances: [
                { owner: OWNER, mint: USDC, uiTokenAmount: { uiAmountString: '0' } },
                { owner: OWNER, mint: SUSDU, uiTokenAmount: { uiAmountString: '90' } }
              ]
            }
          }
        return new Response(JSON.stringify({ jsonrpc: '2.0', id: m.id, result }))
      })
    )
    const p = pos({ source: 'solana-wallet', kind: 'vault', protocol: { id: 'unitas', name: 'Unitas' }, tokens: [{ symbol: 'sUSDu', amount: 90, usd: 101, price: 101 / 90, address: SUSDU }], usd: 101 })
    let partial = 0
    await computeEarned([p], [{ id: 'me', label: 'x', sol: OWNER, color: '#fff' }], () => partial++)
    expect(p.invested).toBeCloseTo(100, 6)
    expect(p.earned).toBeCloseTo(1, 6)
    expect(new Date(p.since! * 1000).getTime()).toBe(1794000000 * 1000)
    expect(partial).toBe(1)
    expect(calls.filter((c) => c.method === 'getTransaction')).toHaveLength(1)
    // the wallet's own signatures were never listed: that is the slow, whole-history read
    expect(calls.some((c) => c.method === 'getSignaturesForAddress' && c.params[0] === OWNER)).toBe(false)
  })
})
