// Gnosis Pay and Gnosis Chain: the preset (one Safe, one of EURe / GBPe / USDC.e on Gnosis), the narrow recipient
// extended to it, the top-up routes into Gnosis, and the Safe's live balance and history read from a fake Gnosis
// node (multicall, eth_getLogs with blockTimestamp, as rpc.gnosischain.com answered in November 2026). Addresses are
// made up from fixed bytes; token contracts are the public ones.
import { afterEach, describe, expect, it } from 'vitest'
import { decodeFunctionData, encodeAbiParameters, encodeFunctionResult, multicall3Abi } from 'viem'
import { b58 } from '../src/bytes'
import { cardProblem, cardRecipient, cardRoutes, cardToken, GNOSIS_PAY, KAST, OTHER, routeFor, usdOf, type Card, type Holding } from '../src/card'
import { EVM_CHAINS } from '../src/evm/chains'
import { canSwapFrom, LIFI_DIAMOND, SWAP_EVM_CHAINS } from '../src/evm/swapTokens'
import { swapTokens } from '../src/evm/swapList'
import { swapRequest } from '../src/evm/swapflow'
import { gnosisPaySafe, gnosisPayView, parseSafeBalances, safeTotals } from '../src/gnosispay'
import { usdPrices } from '../src/prices'
import { installFakeNet, json, rpcRoute, type FakeNet } from './reliability/helpers/fakeNet'

const SAFE = '0x' + '5a'.repeat(20)
const ME = '0x' + '56'.repeat(20)
const OTHER_ADDR = '0x' + '77'.repeat(20)
const MY_SOL = b58.encode(new Uint8Array(32).fill(5))
const EURE = '0x420CA0f9B9b604cE0fd9C18EF134C705e5Fa3430'
const USDCE = '0x2a22f9c3b484c3629090FeED35F17Ff8F88f76F0'
const gp = (coin: 'EURe' | 'GBPe' | 'USDC.e' = 'EURe', x: Partial<Card> = {}): Card => ({ id: 'g1', provider: 'gnosispay', name: 'Gnosis Pay', deposits: [{ net: 'gnosis', coin, address: SAFE }], added: 0, ...x })

describe('Gnosis Chain in the wallet', () => {
  it('chain 100: xDAI, keyless RPCs, gnosisscan, the official tokens (Monerium v2, Circle bridged USDC.e)', () => {
    const g = EVM_CHAINS.find((c) => c.id === 100)!
    expect(g).toMatchObject({ key: 'gnosis', name: 'Gnosis', native: 'xDAI', testnet: false, explorer: 'https://gnosisscan.io', llama: 'gnosis' })
    expect(g.rpcs[0]).toBe('https://rpc.gnosischain.com')
    const t = Object.fromEntries(g.tokens.map((x) => [x.symbol, x]))
    expect(t.EURe).toEqual({ address: EURE, symbol: 'EURe', decimals: 18 })
    expect(t['USDC.e']).toEqual({ address: USDCE, symbol: 'USDC.e', decimals: 6 })
    expect(t.GBPe.decimals).toBe(18)
    // EURe v1 shares v2's ledger: listing both would count the money twice
    expect(g.tokens.some((x) => x.address.toLowerCase() === '0xcb444e90d8198415266c6a2724b7900fb12fc56e')).toBe(false)
  })
  it('LI.FI swaps and bridges into and out of Gnosis (its Diamond pinned), with a token list', () => {
    expect(LIFI_DIAMOND[100]).toBe('0x1231DEB6f5749EF6cE6943a275A1D3E7486F4EaE')
    expect(SWAP_EVM_CHAINS).toContain(100)
    expect(canSwapFrom({ chain: 'evm', chainId: 100 })).toBe(true)
    expect(swapTokens(100).map((x) => x.symbol)).toEqual(expect.arrayContaining(['xDAI', 'USDC.e', 'EURe', 'GBPe']))
  })
  it('prices: xDAI by its CoinGecko id, EURe at the euro (not $1), USDC.e as a dollar', async () => {
    const fake = installFakeNet((r) => (r.url.includes('coins.llama.fi') ? json({ coins: { 'coingecko:xdai': { price: 1 }, 'coingecko:monerium-eur-money': { price: 1.09 } } }) : undefined))
    expect(await usdPrices(['xDAI', 'EURe', 'USDC.e'])).toEqual({ xDAI: 1, EURe: 1.09, 'USDC.e': 1 })
    fake.restore()
  })
})

describe('the Gnosis Pay preset', () => {
  it('one Safe on Gnosis, in EURe, GBPe or USDC.e; nothing else', () => {
    expect(cardProblem(gp())).toBeNull()
    expect(cardProblem(gp('USDC.e'))).toBeNull()
    expect(cardProblem({ ...gp(), deposits: [{ net: 'gnosis', coin: 'USDT', address: SAFE }] })).toMatch(/Gnosis Pay does not accept USDT/)
    expect(cardProblem({ ...gp(), deposits: [{ net: 'base', coin: 'USDC', address: SAFE }] })).toMatch(/does not accept USDC on Base/)
    expect(cardProblem({ ...gp(), deposits: [] })).toBe('Paste the address of your Safe')
    expect(cardProblem({ ...gp(), deposits: [{ net: 'gnosis', coin: 'EURe', address: SAFE }, { net: 'gnosis', coin: 'GBPe', address: OTHER_ADDR }] })).toMatch(/one account/)
    expect(cardProblem({ ...gp(), deposits: [{ net: 'gnosis', coin: 'EURe', address: '0x' + '0'.repeat(40) }] })).toMatch(/zero address/)
    expect(GNOSIS_PAY.closes).toBe(Date.UTC(2026, 11, 20))
  })
  it('KAST and "Other card" take nothing on Gnosis', () => {
    expect(KAST.accepts.gnosis).toBeUndefined()
    expect(OTHER.accepts.gnosis).toBeUndefined()
    expect(cardProblem({ provider: 'kast', name: 'K', deposits: [{ net: 'gnosis', coin: 'EURe', address: SAFE }] })).toMatch(/KAST does not accept/)
  })
  it('the coins as tokens: EURe and USDC.e on chain 100', () => {
    expect(cardToken('gnosis', 'EURe')).toEqual({ chain: 'evm', chainId: 100, id: EURE, symbol: 'EURe', decimals: 18 })
    expect(cardToken('gnosis', 'USDC.e')!.id).toBe(USDCE)
    expect(cardToken('solana', 'EURe')).toBeNull()
  })
  it('the history of a euro top-up is in dollars at its price', () => {
    expect(usdOf('EURe', 10, 1.09)).toBe(10.9)
    expect(usdOf('USDC.e', 10, 0.999)).toBe(10)
  })
  it('gnosisPaySafe: the Safe and coin of a Gnosis Pay card only', () => {
    expect(gnosisPaySafe(gp('GBPe'))).toEqual({ address: SAFE, coin: 'GBPe' })
    expect(gnosisPaySafe({ ...gp(), provider: 'kast' })).toBeNull()
  })
})

describe('the narrow recipient, extended to the Safe', () => {
  const eure = swapTokens(100).find((t) => t.symbol === 'EURe')!
  const base = { from: swapTokens(42161).find((t) => t.symbol === 'USDC')!, to: eure, amount: 10_000_000n, evm: ME as `0x${string}`, sol: MY_SOL, slippage: 0.005 }
  it('a bridge into Gnosis pays the saved Safe, in its coin only', () => {
    const r = cardRecipient(gp(), { net: 'gnosis', coin: 'EURe' })
    expect(r.label).toBe('Gnosis Pay card')
    expect(swapRequest({ ...base, card: r })).toMatchObject({ fromAddress: ME, toAddress: SAFE, toChain: 100, toToken: EURE })
    expect(() => swapRequest({ ...base, to: swapTokens(100).find((t) => t.symbol === 'USDC.e')!, card: r })).toThrow(/another coin or network/)
    expect(() => swapRequest({ ...base, card: { ...r, address: OTHER_ADDR } as any })).toThrow(/Unknown recipient/)
  })
  it('no receiver for a coin the account does not spend', () => {
    expect(() => cardRecipient(gp(), { net: 'gnosis', coin: 'GBPe' })).toThrow(/has no address/)
  })
})

describe('top-up routes into Gnosis', () => {
  const h = (x: Partial<Holding> & Pick<Holding, 'chain' | 'id' | 'symbol' | 'decimals' | 'ui'>): Holding => ({ amount: String(BigInt(Math.round(Number(x.ui) * 1e6)) * 10n ** BigInt(x.decimals - 6)), ...x })
  const eure = h({ chain: 'evm', chainId: 100, id: EURE, symbol: 'EURe', decimals: 18, ui: '200', usd: 218 })
  const xdai = h({ chain: 'evm', chainId: 100, id: 'native', symbol: 'xDAI', decimals: 18, ui: '5', usd: 5 })
  const arbUsdc = h({ chain: 'evm', chainId: 42161, id: cardToken('arbitrum', 'USDC')!.id, symbol: 'USDC', decimals: 6, ui: '500', usd: 500 })
  const arbEth = h({ chain: 'evm', chainId: 42161, id: 'native', symbol: 'ETH', decimals: 18, ui: '1', usd: 3000 })
  it('EURe in the wallet goes to the Safe as a plain send, the dollar amount at the euro price', () => {
    const r = routeFor(gp(), eure, 109, [eure, xdai])
    expect(r).toMatchObject({ kind: 'send', deposit: { net: 'gnosis', coin: 'EURe' }, gas: true })
    expect((r as any).amount).toBe('100')
  })
  it('xDAI: a swap on Gnosis to EURe; USDC on Arbitrum: a bridge; the plain send first', () => {
    expect(routeFor(gp(), xdai, 2, [xdai])).toMatchObject({ kind: 'swap', deposit: { coin: 'EURe' } })
    expect(routeFor(gp(), arbUsdc, 50, [arbUsdc, arbEth])).toMatchObject({ kind: 'bridge', deposit: { net: 'gnosis' } })
    expect(cardRoutes(gp(), [arbUsdc, arbEth, eure, xdai], 20).map((r) => r.kind)[0]).toBe('send')
  })
})

describe("the Safe's balance and history (fake Gnosis node)", () => {
  let fake: FakeNet | undefined
  afterEach(() => fake?.restore())
  it('parseSafeBalances: xDAI first, a failed call is zero', () => {
    const b = parseSafeBalances(5n, [{ status: 'success', result: 7n * 10n ** 18n }, { status: 'failure' }, { status: 'success', result: 3_000_000n }])
    expect(b.map((x) => [x.symbol, x.amount])).toEqual([['xDAI', 5n], ['EURe', 7n * 10n ** 18n], ['GBPe', 0n], ['USDC.e', 3_000_000n]])
  })
  it('gnosisPayView: balances by one multicall, 35 days of EURe transfers by two eth_getLogs', async () => {
    const now = Date.UTC(2026, 10, 22)
    const head = 49_400_000
    const topic = (a: string) => '0x' + '0'.repeat(24) + a.slice(2).toLowerCase()
    const amount = (n: bigint) => '0x' + n.toString(16).padStart(64, '0')
    const log = (from: string, to: string, v: bigint, daysAgo: number) => ({ address: EURE.toLowerCase(), topics: ['0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef', topic(from), topic(to)], data: amount(v), blockNumber: '0x' + (head - daysAgo * 17280).toString(16), blockTimestamp: '0x' + Math.floor((now - daysAgo * 86_400_000) / 1000).toString(16), transactionHash: '0x' + daysAgo.toString(16).padStart(64, '0'), removed: false })
    const ranges: number[] = []
    fake = installFakeNet((r) =>
      r.url.startsWith('https://rpc.gnosischain.com')
        ? rpcRoute({
            eth_chainId: () => '0x64',
            eth_blockNumber: () => '0x' + head.toString(16),
            eth_getBlockByNumber: ([n]) => ({ number: n, timestamp: '0x' + Math.floor((now - (head - parseInt(n, 16)) * 5000) / 1000).toString(16) }),
            eth_getCode: () => '0x6080',
            eth_getBalance: () => '0x' + (10n ** 17n).toString(16),
            eth_call: ([call]) => {
              const { args } = decodeFunctionData({ abi: multicall3Abi, data: call.data })
              const calls = args[0] as unknown as { target: string }[]
              const bal = (t: string) => (t.toLowerCase() === EURE.toLowerCase() ? 150n * 10n ** 18n : 0n)
              return encodeFunctionResult({ abi: multicall3Abi, functionName: 'aggregate3', result: calls.map((c) => ({ success: true, returnData: encodeAbiParameters([{ type: 'uint256' }], [bal(c.target)]) })) })
            },
            eth_getLogs: ([p]) => {
              ranges.push(parseInt(p.toBlock, 16) - parseInt(p.fromBlock, 16))
              return p.topics[2] ? [log(OTHER_ADDR, SAFE, 200n * 10n ** 18n, 10)] : [log(SAFE, OTHER_ADDR, 50n * 10n ** 18n, 2)]
            }
          })(r)
        : undefined
    )
    const v = await gnosisPayView(SAFE as `0x${string}`, 'EURe', now)
    expect(v.deployed).toBe(true)
    expect(v.balances.find((b) => b.symbol === 'EURe')!.amount).toBe(150n * 10n ** 18n)
    expect(v.balances[0]).toMatchObject({ symbol: 'xDAI', amount: 10n ** 17n })
    expect(v.moves.map((m) => [m.dir, m.amount])).toEqual([['out', 50n * 10n ** 18n], ['in', 200n * 10n ** 18n]])
    expect(Math.round(v.span / 86_400_000)).toBe(35)
    expect(ranges).toEqual([600_000, 600_000])
    expect(safeTotals(v.moves, now)).toEqual({ inn: 200n * 10n ** 18n, out: 50n * 10n ** 18n })
    expect(fake.unexpected).toEqual([])
  })
})
