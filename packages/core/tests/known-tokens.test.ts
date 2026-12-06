// A token bought through the wallet's own swap or bridge stays in the balance list afterwards, also on BNB Chain
// where no keyless explorer lists a wallet's tokens; there LI.FI's wallet balances find the rest, and spam stays
// hidden. Constructed answers and a fake node: no real network, no real wallet.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { decodeFunctionData, encodeFunctionResult, multicall3Abi } from 'viem'
import { client, evmHoldings, knownOn, parseLifiBalances, rememberToken, setCustomTokens, type KnownTokens } from '../src/index'
import { EVM_CHAINS } from '../src/evm/chains'
import { MULTICALL3 } from '../src/evm/ops'
import { receivedToken } from '../src/evm/swapflow'
import { splitHome } from '../src/holdings'
import { installFakeNet, json, rpcRoute, RpcFail, type FakeNet } from './reliability/helpers/fakeNet'
import { ABANDON, keysOf } from './reliability/helpers/phrases'

const RPC = 'http://bsc.known-tokens.fake/'
const bsc = EVM_CHAINS.find((c) => c.id === 56)!
/** made-up wallets: one LI.FI cannot answer for, one it can */
const BUYER = keysOf(ABANDON, 3).evm.address as `0x${string}`
const INDEXED = keysOf(ABANDON, 4).evm.address as `0x${string}`
/** made-up tokens on BNB Chain */
const BOUGHT = '0xab00000000000000000000000000000000000001' as const
const FOUND = '0xab00000000000000000000000000000000000002' as const
const FAKE_USDT = '0xab00000000000000000000000000000000000003' as const
const AD = '0xab00000000000000000000000000000000000004' as const
const FLAGGED = '0xab00000000000000000000000000000000000005' as const
const E18 = 10n ** 18n

/** a LI.FI /wallets/{a}/balances answer in its shape (November 2026), values made up */
const lifiAnswer = {
  walletAddress: INDEXED,
  balances: {
    '56': [
      { address: '0x0000000000000000000000000000000000000000', symbol: 'BNB', decimals: 18, amount: '1000', priceUSD: '600', verificationStatus: 'verified' },
      { address: FOUND, symbol: 'FND', name: 'Found', decimals: 18, amount: (5n * E18).toString(), priceUSD: '2.5', logoURI: 'https://static.example/fnd.png', verificationStatus: 'verified' },
      // an unverified "USDT" with a price from its own pool: the price is not taken, so it reads as an impersonation
      { address: FAKE_USDT, symbol: 'USDT', name: 'Tether USD', decimals: 18, amount: (1000n * E18).toString(), priceUSD: '1', verificationStatus: 'unverified' },
      { address: AD, symbol: 'Visit claim-bnb.top', decimals: 18, amount: E18.toString(), verificationStatus: 'unverified' },
      { address: FLAGGED, symbol: 'NICE', decimals: 18, amount: E18.toString(), priceUSD: '3', verificationStatus: 'flagged' },
      // garbage is skipped
      { address: 'not-an-address', symbol: 'X', decimals: 18 },
      { address: '0xab00000000000000000000000000000000000006', symbol: 'Y', decimals: 99 }
    ],
    '42161': [{ address: '0xab00000000000000000000000000000000000007', symbol: 'ARBT', decimals: 6, amount: '1', priceUSD: '1', verificationStatus: 'verified' }]
  },
  limit: 1000
}

const word = (n: bigint) => n.toString(16).padStart(64, '0')
const balances = new Map<string, bigint>()
const ownerOf = (data: string) => ('0x' + data.slice(34, 74)).toLowerCase()
const call1 = (to: string, data: string): `0x${string}` | null => (data.startsWith('0x70a08231') ? `0x${word(balances.get(`${to.toLowerCase()}|${ownerOf(data)}`) ?? 0n)}` : null)

let fake: FakeNet
let lifiDown = false
beforeAll(() => {
  fake = installFakeNet((r) => {
    if (r.url.startsWith(`https://li.quest/v1/wallets/${INDEXED}/balances`)) return lifiDown ? json({ message: 'rate limit' }, 429) : json(lifiAnswer)
    if (r.url.startsWith(`https://li.quest/v1/wallets/${BUYER}/balances`)) return json({ message: 'down' }, 503)
    if (r.url.startsWith('https://coins.llama.fi/')) return json({ coins: { [`bsc:${BOUGHT}`]: { price: 0.0005, confidence: 0.99 } } })
    if (r.url !== RPC) return undefined
    return rpcRoute({
      eth_chainId: () => '0x38',
      eth_getBalance: () => '0x0',
      eth_call: ([c]) => {
        const to = String(c?.to)
        const data = String(c?.data || c?.input || '')
        if (to.toLowerCase() === MULTICALL3.toLowerCase()) {
          const { args } = decodeFunctionData({ abi: multicall3Abi, data: data as `0x${string}` })
          const out = (args[0] as readonly { target: string; callData: string }[]).map((x) => {
            const v = call1(x.target, x.callData)
            return { success: v !== null, returnData: v ?? '0x' }
          })
          return encodeFunctionResult({ abi: multicall3Abi, functionName: 'aggregate3', result: out as any })
        }
        return call1(to, data) ?? new RpcFail(3, 'execution reverted')
      }
    })(r)
  })
  client(56, [RPC])
  setCustomTokens({})
})
afterAll(() => fake.restore())
beforeEach(() => {
  balances.clear()
  lifiDown = false
})

const evmTo = { chain: 'evm' as const, chainId: 56, id: BOUGHT, symbol: 'AB', decimals: 18, icon: 'https://static.example/ab.png' }

describe('a swap or bridge destination becomes a known token', () => {
  it('the token a swap brings to this wallet, with LI.FI’s decimals when the quote is for that token', () => {
    expect(receivedToken({ to: evmTo, evm: BUYER })).toEqual({ owner: BUYER, token: { chainId: 56, address: BOUGHT, symbol: 'AB', decimals: 18, icon: 'https://static.example/ab.png' } })
    expect(receivedToken({ to: { ...evmTo, decimals: 6, icon: undefined }, evm: BUYER }, { address: BOUGHT.toUpperCase().replace('0X', '0x'), decimals: 18, logoURI: 'https://li/x.png' })!.token).toMatchObject({ decimals: 18, icon: 'https://li/x.png' })
  })

  it('nothing for a network’s coin, a Solana token, a wallet without an EVM address or a card top-up', () => {
    expect(receivedToken({ to: { ...evmTo, id: 'native' }, evm: BUYER })).toBeUndefined()
    expect(receivedToken({ to: { chain: 'solana', id: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v', symbol: 'USDC', decimals: 6 }, evm: BUYER })).toBeUndefined()
    expect(receivedToken({ to: evmTo, evm: '' })).toBeUndefined()
    expect(receivedToken({ to: evmTo, evm: BUYER, card: {} as any })).toBeUndefined()
  })

  it('remembered once per wallet and network; another wallet or network does not see it', () => {
    const r = receivedToken({ to: evmTo, evm: BUYER })!
    const m1 = rememberToken({}, r.owner, r.token)
    expect(rememberToken(m1, BUYER.toLowerCase(), { ...r.token, address: BOUGHT.toUpperCase().replace('0X', '0x') as `0x${string}` })).toBe(m1)
    expect(knownOn(m1, BUYER.toUpperCase().replace('0X', '0x'), 56)).toEqual([{ address: BOUGHT, symbol: 'AB', decimals: 18, icon: 'https://static.example/ab.png' }])
    expect(knownOn(m1, BUYER, 1)).toEqual([])
    expect(knownOn(m1, INDEXED, 56)).toEqual([])
    // not a token: the map is left as it was
    expect(rememberToken(m1, BUYER, { ...r.token, address: 'nope' as `0x${string}` })).toBe(m1)
    expect(rememberToken(m1, BUYER, { ...r.token, decimals: 99 })).toBe(m1)
    // a stored map that went bad reads as nothing
    expect(knownOn({ [BUYER.toLowerCase()]: 'x' } as unknown as KnownTokens, BUYER, 56)).toEqual([])
  })

  it('on BNB Chain with nothing to find it, the bought token is read, priced by address and lands in "Other tokens"', async () => {
    balances.set(`${BOUGHT}|${BUYER.toLowerCase()}`, 2000n * E18)
    // before the swap was remembered: invisible
    expect((await evmHoldings(bsc, BUYER)).some((x) => x.token.toLowerCase() === BOUGHT)).toBe(false)
    const map = rememberToken({}, BUYER, receivedToken({ to: evmTo, evm: BUYER })!.token)
    const h = await evmHoldings(bsc, BUYER, [], knownOn(map, BUYER, 56))
    const ab = h.find((x) => x.token.toLowerCase() === BOUGHT)!
    expect(ab).toMatchObject({ symbol: 'AB', decimals: 18, amount: 2000n * E18, price: 0.0005, known: true, found: true, icon: 'https://static.example/ab.png' })
    expect(ab.spam).toBeUndefined()
    const split = splitHome(h.map((x) => ({ chain: 'evm', chainId: 56, chainName: 'BNB Chain', id: x.token, symbol: x.symbol, decimals: x.decimals, amount: x.amount.toString(), ui: String(Number(x.amount) / 1e18), usd: x.price !== undefined ? (Number(x.amount) / 1e18) * x.price : undefined })), null, { mainnet: true })
    expect(split.other.map((a) => a.id)).toEqual([BOUGHT])
    expect(split.otherUsd).toBeCloseTo(1, 6)
  })

  it('a known token sold to zero drops off the list', async () => {
    const map = rememberToken({}, BUYER, receivedToken({ to: evmTo, evm: BUYER })!.token)
    expect((await evmHoldings(bsc, BUYER, [], knownOn(map, BUYER, 56))).map((x) => x.token)).toEqual(['native'])
  })
})

describe('LI.FI’s wallet balances where no explorer covers the chain', () => {
  it('parses by network: tokens only, a price only when verified, a flagged token marked spam, garbage skipped', () => {
    const by = parseLifiBalances(lifiAnswer)
    expect(Object.keys(by)).toEqual(['56', '42161'])
    expect(by[56].map((t) => t.address)).toEqual([FOUND, FAKE_USDT, AD, FLAGGED])
    expect(by[56][0]).toEqual({ address: FOUND, symbol: 'FND', name: 'Found', decimals: 18, icon: 'https://static.example/fnd.png', price: 2.5, reputation: 'ok', balance: 5n * E18 })
    expect(by[56][1]).toMatchObject({ symbol: 'USDT', price: undefined, reputation: undefined })
    expect(by[56][3]).toMatchObject({ symbol: 'NICE', price: undefined, reputation: 'spam' })
    expect(() => parseLifiBalances({ message: 'x' })).toThrow()
    expect(() => parseLifiBalances('<html>')).toThrow()
  })

  it('BNB Chain: found with its price; the fake USDT, the advert and the flagged token stay hidden; one request', async () => {
    for (const a of [FOUND, FAKE_USDT, AD, FLAGGED]) balances.set(`${a}|${INDEXED.toLowerCase()}`, E18)
    const h = await evmHoldings(bsc, INDEXED)
    const by = Object.fromEntries(h.map((x) => [x.token.toLowerCase(), x]))
    expect(by[FOUND]).toMatchObject({ symbol: 'FND', price: 2.5, found: true })
    expect(by[FOUND].spam).toBeUndefined()
    expect([by[FAKE_USDT].spam, by[AD].spam, by[FLAGGED].spam]).toEqual([true, true, true])
    expect(fake.hits(`li.quest/v1/wallets/${INDEXED}`).length).toBe(1)
  })

  it('a known token stays shown though LI.FI flags it: the person bought it', async () => {
    balances.set(`${FLAGGED}|${INDEXED.toLowerCase()}`, E18)
    const map = rememberToken({}, INDEXED, { chainId: 56, address: FLAGGED, symbol: 'NICE', decimals: 18 })
    const nice = (await evmHoldings(bsc, INDEXED, [], knownOn(map, INDEXED, 56))).find((x) => x.token.toLowerCase() === FLAGGED)!
    expect(nice).toMatchObject({ known: true })
    expect(nice.spam).toBeUndefined()
  })
})
