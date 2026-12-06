// Average entry price of a coin from the wallet's transactions (weighted average cost). Historical prices stubbed:
// nothing reaches the network.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { averageCost, evmCostBasis, evmNativeCostBasis, NATIVE, profitOf, setCostStore } from '../src/positions/costbasis'
import type { TxSummary } from '../src/positions/history'

const COIN = 'Coin1111111111111111111111111111111111111111'
const USDC = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v'
const WSOL = 'So11111111111111111111111111111111111111112'
/** price per token at each hour, as DefiLlama would answer */
const PRICES: Record<string, Record<number, number>> = {
  [`solana:${COIN}`]: { 3600: 3, 7200: 4, 10800: 5 },
  [`solana:${WSOL}`]: { 7200: 200 },
  'coingecko:solana': { 7200: 100 },
  'coingecko:ethereum': { 0: 3000 },
  'ethereum:0x00000000000000000000000000000000000000aa': { 3600: 0.5 },
  'coingecko:binancecoin': { 3600: 400, 7200: 600 }
}
/** an archive node's answers to JSON-RPC calls, when a test sets it */
let NODE: ((method: string, params: any[]) => unknown) | null = null
/** an explorer's answers (Blockscout v2), by path */
let EXPLORER: Record<string, unknown> = {}

beforeEach(() => {
  EXPLORER = {}
  setCostStore({}, () => undefined)
  NODE = null
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      if (NODE && init?.body) {
        const q = JSON.parse(String(init.body))
        return new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, result: NODE(q.method, q.params) }))
      }
      const m = /historical\/(\d+)\/([^?]+)/.exec(url)
      if (m) {
        const price = PRICES[m[2]]?.[Number(m[1])]
        return new Response(JSON.stringify({ coins: price === undefined ? {} : { [m[2]]: { price } } }))
      }
      const u = new URL(url)
      const got = EXPLORER[u.host + u.pathname] ?? EXPLORER[u.pathname]
      return got ? new Response(JSON.stringify(got)) : new Response('no', { status: 404 })
    })
  )
})
afterEach(() => vi.unstubAllGlobals())

const tx = (t: number, deltas: Record<string, number>): TxSummary => ({ t, programs: [], deltas })

describe('average entry price', () => {
  it('a purchase for USDC counts what was paid; a later one moves the average; a sale does not', async () => {
    const txs = [
      tx(100, { [COIN]: 10, [USDC]: -10 }), // 10 at $1
      tx(3700, { [COIN]: 10 }), // a transfer in: $3 that hour
      tx(5000, { [COIN]: -5, [USDC]: 50 }) // a sale: the average stays $2
    ]
    const r = await averageCost(txs, COIN, 15)
    expect(r.basis?.avg).toBeCloseTo(2)
    expect(r.basis?.cost).toBeCloseTo(30)
    expect(r.basis?.buys).toBe(2)
    expect(r.basis?.lots).toEqual([{ t: 100, qty: 10, price: 1 }, { t: 3700, qty: 10, price: 3 }])
    // buying more for $40 (5 at $8): (30 + 40) / 20
    const more = await averageCost([...txs, tx(9000, { [COIN]: 5, [USDC]: -40 })], COIN, 20)
    expect(more.basis?.avg).toBeCloseTo(3.5)
    expect(profitOf(more.basis!, 7)).toEqual({ usd: 70, pct: 100 })
  })

  it('paid in another coin: that coin at its price then (wrapped SOL at $200)', async () => {
    const r = await averageCost([tx(7300, { [COIN]: 100, [WSOL]: -1 })], COIN, 100)
    expect(r.basis?.avg).toBeCloseTo(2)
  })

  it('a token that came along with something bought is not a purchase at that price', async () => {
    // 0.01 COIN arrived with $100 of USDC spent: that hour COIN cost $3
    const r = await averageCost([tx(3700, { [COIN]: 0.01, [USDC]: -100 })], COIN, 0.01)
    expect(r.basis?.avg).toBeCloseTo(3)
  })

  it("paid in the chain's own coin (SOL at $100)", async () => {
    const r = await averageCost([tx(7300, { [COIN]: 50, [NATIVE]: -1 })], COIN, 50)
    expect(r.basis?.avg).toBeCloseTo(2)
  })

  it('an EVM token: what the wallet gave in the same transaction, else its price that hour', async () => {
    const me = '0x41412ad80a56a4a2b83b87bc3335e579e182f337'
    const tok = '0x00000000000000000000000000000000000000aa'
    const usdc = '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48'
    const tr = (hash: string, ts: string, from: string, to: string, value: string, token = tok, decimals = '6') => ({
      transaction_hash: hash,
      timestamp: ts,
      from: { hash: from },
      to: { hash: to },
      token: { address_hash: token, type: 'ERC-20', decimals },
      total: { value, decimals }
    })
    EXPLORER = {
      [`/api/v2/addresses/${me}/token-transfers`]: {
        items: [tr('0xb', '1970-01-01T01:10:00Z', '0x0', me, '1000000000'), tr('0xa', '1970-01-01T00:10:00Z', '0x0', me, '1000000000')],
        next_page_params: null
      },
      // the first purchase: 10 USDC for 1000 tokens
      '/api/v2/transactions/0xa': { from: { hash: me }, value: '0' },
      '/api/v2/transactions/0xa/token-transfers': { items: [tr('0xa', '', me, '0xpool', '10000000', usdc), tr('0xa', '', '0x0', me, '1000000000')] },
      // the second settled by someone else: the token's price that hour, $0.5
      '/api/v2/transactions/0xb': { from: { hash: '0xsolver' }, value: '0' },
      '/api/v2/transactions/0xb/token-transfers': { items: [tr('0xb', '', '0x0', me, '1000000000')] }
    }
    const r = await evmCostBasis({ owner: me, chainId: 1, token: tok, decimals: 6, held: 2000 })
    expect(r.basis?.avg).toBeCloseTo(0.255)
    expect(r.basis?.buys).toBe(2)
  })

  it('a purchase paid from another chain: the payment that left the other wallet just before', async () => {
    const me = '0x41412ad80a56a4a2b83b87bc3335e579e182f337'
    const tok = '0x00000000000000000000000000000000000000aa'
    const usdcBase = '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913'
    const tr = (hash: string, ts: string, from: string, to: string, value: string, token: string) => ({
      transaction_hash: hash,
      timestamp: ts,
      from: { hash: from },
      to: { hash: to },
      token: { address_hash: token, type: 'ERC-20', decimals: '6' },
      total: { value, decimals: '6' }
    })
    EXPLORER = {
      // 1000 tokens arrive on Ethereum from a solver at 01:10
      [`eth.blockscout.com/api/v2/addresses/${me}/token-transfers`]: { items: [tr('0xfill', '1970-01-01T01:10:00Z', '0xsolver', me, '1000000000', tok)], next_page_params: null },
      '/api/v2/transactions/0xfill': { from: { hash: '0xsolver' }, value: '0' },
      '/api/v2/transactions/0xfill/token-transfers': { items: [tr('0xfill', '', '0xsolver', me, '1000000000', tok)] },
      // a minute before, 300 USDC left the same address on Base
      [`base.blockscout.com/api/v2/addresses/${me}/token-transfers`]: { items: [tr('0xdep', '1970-01-01T01:09:00Z', me, '0xbridge', '300000000', usdcBase)], next_page_params: null },
      'base.blockscout.com/api/v2/transactions/0xdep': { from: { hash: me }, value: '0' },
      'base.blockscout.com/api/v2/transactions/0xdep/token-transfers': { items: [tr('0xdep', '', me, '0xbridge', '300000000', usdcBase)] }
    }
    const r = await evmCostBasis({ owner: me, chainId: 1, token: tok, decimals: 6, held: 1000 })
    // $300 for 1000: within twice that hour's price ($0.5)
    expect(r.basis?.avg).toBeCloseTo(0.3)
  })

  it("a chain's own coin: its balance history from an archive node (BNB)", async () => {
    const me = '0x41412ad80a56a4a2b83b87bc3335e579e182f337'
    const usdt = '0x55d398326f99059ff775485246999027b3197955'
    const wei = (n: number) => '0x' + BigInt(Math.round(n * 1e6) * 1e12).toString(16)
    // 1 BNB arrives at block 400 (a transfer in: $400 that hour), 0.5 more bought for 250 USDT at block 700
    const balance = (b: number) => (b >= 700 ? 1.5 : b >= 400 ? 1 : 0)
    NODE = (m, p) => {
      if (m === 'eth_blockNumber') return '0x3e8'
      if (m === 'eth_getBalance') return wei(balance(Number(p[1])))
      if (m === 'eth_getTransactionCount') return Number(p[1]) >= 700 ? '0x1' : '0x0'
      if (m === 'eth_getBlockByNumber') {
        const b = Number(p[0])
        return { timestamp: '0x' + (b >= 700 ? 7300 : 3700).toString(16), transactions: b === 700 && p[1] ? [{ hash: '0xbuy', from: me }] : [] }
      }
      if (m === 'eth_getTransactionReceipt')
        return { logs: [{ address: usdt, topics: ['0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef', '0x000000000000000000000000' + me.slice(2), '0x' + '0'.repeat(63) + '1'], data: wei(250) }] }
      if (m === 'eth_call') return '0x12'
      throw new Error(m)
    }
    const r = await evmNativeCostBasis({ owner: me, chainId: 56, held: 1.5 })
    // (400 + 250) / 1.5
    expect(r.basis?.avg).toBeCloseTo(433.33)
    expect(r.basis?.lots?.map((l) => Math.round(l.price))).toEqual([400, 500])

    // later: 0.5 more arrives at block 1200 ($600 that hour); only the blocks after the last read are looked at
    let asked = 0
    const before = NODE
    NODE = (m, p) => {
      if (m === 'eth_blockNumber') return '0x5dc'
      if (m === 'eth_getBalance') {
        asked++
        if (Number(p[1]) < 1000) throw new Error('read again')
        return wei(Number(p[1]) >= 1200 ? 2 : 1.5)
      }
      if (m === 'eth_getTransactionCount') return '0x1'
      if (m === 'eth_getBlockByNumber' && Number(p[0]) === 1200) return { timestamp: '0x' + (7300).toString(16), transactions: [] }
      return before!(m, p)
    }
    const r2 = await evmNativeCostBasis({ owner: me, chainId: 56, held: 2 })
    // (650 + 300) / 2
    expect(r2.basis?.avg).toBeCloseTo(475)
    expect(asked).toBeLessThan(25)
  })

  it('a balance that ran out starts over', async () => {
    const r = await averageCost([tx(100, { [COIN]: 10, [USDC]: -100 }), tx(200, { [COIN]: -10 }), tx(10900, { [COIN]: 4 })], COIN, 4)
    expect(r.basis?.avg).toBeCloseTo(5)
    expect(r.basis?.since).toBe(10900)
  })

  it('nothing rather than a wrong number', async () => {
    // the history does not reach the balance held
    expect(await averageCost([tx(100, { [COIN]: 10, [USDC]: -10 })], COIN, 25)).toEqual({ basis: null, why: 'mismatch' })
    // no price known for a transfer in
    expect(await averageCost([tx(99999, { [COIN]: 10 })], COIN, 10)).toEqual({ basis: null, why: 'unpriced' })
    // a stablecoin has no entry price to speak of
    expect(await averageCost([tx(100, { [USDC]: 10 })], USDC, 10)).toEqual({ basis: null, why: 'stable' })
  })
})
