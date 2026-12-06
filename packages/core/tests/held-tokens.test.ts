// Tokens only an explorer knows (wOCT, Octra's bridged OCT on Ethereum) stay on Home: the explorer's find with its
// price lands in "Other tokens", the 20-second live poll reads it again instead of dropping it, and when the
// explorer is down the tokens the last list showed are read again. Recorded Blockscout answer, fake node.
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { decodeFunctionData, encodeFunctionResult, multicall3Abi } from 'viem'
import { approvalVerdict, client, evmHoldings, lastShown, PERMIT2, setCustomTokens, spenderLabel } from '../src/index'
import { EVM_CHAINS } from '../src/evm/chains'
import { MULTICALL3 } from '../src/evm/ops'
import { evmLiveAssets, liveTokens, mergeChain, type LiveAsset } from '../src/live'
import { splitHome } from '../src/holdings'
import { installFakeNet, json, rpcRoute, RpcFail, type FakeNet } from './reliability/helpers/fakeNet'
import { ABANDON, keysOf } from './reliability/helpers/phrases'

/** wOCT on Ethereum (docs.octra.org, «contract addresses»; Etherscan: Wrapped OCT, 6 decimals) */
const WOCT = '0x4647e1fE715c9e23959022C2416C71867F5a6E80'
const RPC = 'http://evm.held-tokens.fake/'
const ME = keysOf(ABANDON, 0).evm.address as `0x${string}`
const DOWN = keysOf(ABANDON, 1).evm.address as `0x${string}`
const SPAMMY = '0x5555555555555555555555555555555555555555'
const eth = EVM_CHAINS.find((c) => c.id === 1)!
/** wOCT's entry in Blockscout's /token-balances, as eth.blockscout.com answered in November 2026 (the value is made up) */
const BLOCKSCOUT_WOCT = {
  token: {
    address_hash: WOCT,
    circulating_market_cap: '7766054',
    decimals: '6',
    exchange_rate: '0.01242166',
    holders_count: '3295',
    icon_url: 'https://assets.coingecko.com/coins/images/71026/small/octra.png?1765330700',
    name: 'Octra',
    reputation: 'ok',
    symbol: 'OCT',
    total_supply: '210621514388318',
    type: 'ERC-20'
  },
  token_id: null,
  value: '2500000000'
}
const word = (n: bigint) => n.toString(16).padStart(64, '0')
/** balanceOf per token and owner; the poll test changes it */
const balances = new Map<string, bigint>([
  [`${WOCT.toLowerCase()}|${ME.toLowerCase()}`, 2_500_000_000n],
  [`${WOCT.toLowerCase()}|${DOWN.toLowerCase()}`, 1_000_000_000n],
  [`${SPAMMY}|${DOWN.toLowerCase()}`, 10n ** 18n]
])
const ownerOf = (data: string) => ('0x' + data.slice(34, 74)).toLowerCase()
const abiString = (s: string) => `0x${word(32n)}${word(BigInt(s.length))}${Buffer.from(s).toString('hex').padEnd(64, '0')}` as `0x${string}`
/** one eth_call: balanceOf of any token, wOCT's decimals and symbol, else a revert */
const call1 = (to: string, data: string): `0x${string}` | null => {
  if (data.startsWith('0x70a08231')) return `0x${word(balances.get(`${to.toLowerCase()}|${ownerOf(data)}`) ?? 0n)}`
  if (to.toLowerCase() === WOCT.toLowerCase() && data.startsWith('0x313ce567')) return `0x${word(6n)}`
  if (to.toLowerCase() === WOCT.toLowerCase() && data.startsWith('0x95d89b41')) return abiString('wOCT')
  return null
}

let fake: FakeNet
beforeAll(() => {
  fake = installFakeNet((r) => {
    if (r.url.startsWith(`https://eth.blockscout.com/api/v2/addresses/${ME}/token-balances`)) return json([BLOCKSCOUT_WOCT])
    // the explorers are down for this owner
    if (r.url.includes(`/addresses/${DOWN}/`) || r.url.includes(`/address/${DOWN}/`)) return json({ message: 'down' }, 503)
    if (r.url.startsWith('https://coins.llama.fi/')) return json({ coins: { [`ethereum:${WOCT.toLowerCase()}`]: { price: 0.0125, confidence: 0.99 } } })
    if (r.url !== RPC) return undefined
    return rpcRoute({
      eth_chainId: () => '0x1',
      eth_getBalance: () => '0x0',
      eth_call: ([c]) => {
        const to = String(c?.to)
        const data = String(c?.data || c?.input || '')
        if (to.toLowerCase() === MULTICALL3.toLowerCase()) {
          const { args } = decodeFunctionData({ abi: multicall3Abi, data: data as `0x${string}` })
          const calls = args[0] as readonly { target: string; callData: string }[]
          const out = calls.map((x) => {
            const v = call1(x.target, x.callData)
            return { success: v !== null, returnData: v ?? '0x' }
          })
          return encodeFunctionResult({ abi: multicall3Abi, functionName: 'aggregate3', result: out as any })
        }
        return call1(to, data) ?? new RpcFail(3, 'execution reverted')
      }
    })(r)
  })
  client(1, [RPC])
  setCustomTokens({})
})
afterAll(() => fake.restore())

const row = (h: { chainId: number; token: string; symbol: string; decimals: number; amount: bigint; name?: string; icon?: string; price?: number; spam?: boolean }) => {
  const ui = String(Number(h.amount) / 10 ** h.decimals)
  return { chain: 'evm', chainId: h.chainId, chainName: 'Ethereum', id: h.token, symbol: h.symbol, decimals: h.decimals, amount: h.amount.toString(), ui, name: h.name, icon: h.icon, spam: h.spam, usd: h.price !== undefined ? Number(ui) * h.price : undefined }
}

describe('a token only the explorer knows (wOCT)', () => {
  it('is found with its price and goes to "Other tokens" on Home', async () => {
    const h = await evmHoldings(eth, ME)
    const woct = h.find((x) => x.token === WOCT)!
    expect(woct).toMatchObject({ symbol: 'OCT', name: 'Octra', decimals: 6, amount: 2_500_000_000n, price: 0.01242166, found: true })
    expect(woct.spam).toBeUndefined()
    const split = splitHome(h.map(row), null, { mainnet: true })
    expect(split.other.map((a) => a.id)).toEqual([WOCT])
    expect(split.base.some((a) => a.id === WOCT) || split.defi.some((a) => a.id === WOCT)).toBe(false)
    expect(split.otherUsd).toBeCloseTo(2500 * 0.01242166, 6)
  })

  it('the live poll reads it again: a new amount, the same place and price; it is not dropped', async () => {
    const prev: LiveAsset[] = (await evmHoldings(eth, ME)).map(row)
    const tokens = liveTokens(eth, prev)
    expect(tokens.map((t) => t.address)).toContain(WOCT)
    expect(tokens.filter((t) => t.address.toLowerCase() === WOCT.toLowerCase())).toHaveLength(1)
    balances.set(`${WOCT.toLowerCase()}|${ME.toLowerCase()}`, 3_000_000_000n)
    const fresh = await evmLiveAssets(eth, ME, tokens)
    const next = mergeChain(prev, fresh, 1, ['native', ...tokens.map((t) => t.address)])
    const w = next.find((a) => a.id === WOCT)!
    expect(w).toMatchObject({ ui: '3000', symbol: 'OCT' })
    expect(w.usd).toBeCloseTo(3000 * 0.01242166, 6)
    expect(next.map((a) => a.id)).toEqual(prev.map((a) => a.id))
  })

  it('a poll of the built-in list alone leaves the tokens it did not read in place (does not drop them)', async () => {
    const prev: LiveAsset[] = (await evmHoldings(eth, ME)).map(row)
    const fresh = await evmLiveAssets(eth, ME)
    const kept = mergeChain(prev, fresh, 1, ['native', ...eth.tokens.map((t) => t.address)])
    expect(kept.find((a) => a.id === WOCT)).toBe(prev.find((a) => a.id === WOCT))
    // without `polled` every coin of the chain counts as read: what the poll did not return is gone
    expect(mergeChain(prev, fresh, 1).some((a) => a.id === WOCT)).toBe(false)
  })

  it('a token the poll read and found empty is gone', async () => {
    const prev: LiveAsset[] = (await evmHoldings(eth, ME)).map(row)
    const tokens = liveTokens(eth, prev)
    balances.set(`${WOCT.toLowerCase()}|${ME.toLowerCase()}`, 0n)
    const next = mergeChain(prev, await evmLiveAssets(eth, ME, tokens), 1, ['native', ...tokens.map((t) => t.address)])
    expect(next.some((a) => a.id === WOCT)).toBe(false)
    balances.set(`${WOCT.toLowerCase()}|${ME.toLowerCase()}`, 2_500_000_000n)
  })

  it('explorers down: the tokens the last list showed are read again, priced by address; hidden spam stays hidden', async () => {
    const last = [
      { chain: 'evm', chainId: 1, id: WOCT, symbol: 'OCT', name: 'Octra', decimals: 6, icon: 'https://assets.coingecko.com/x.png' },
      { chain: 'evm', chainId: 1, id: SPAMMY, symbol: 'Visit x.top', decimals: 18, spam: true },
      // other chains and the native coin are not hints
      { chain: 'evm', chainId: 8453, id: '0x7777777777777777777777777777777777777777', symbol: 'B', decimals: 18 },
      { chain: 'evm', chainId: 1, id: 'native', symbol: 'ETH', decimals: 18 }
    ]
    expect(lastShown(1, last).map((f) => f.address)).toEqual([WOCT, SPAMMY])
    const h = await evmHoldings(eth, DOWN, lastShown(1, last))
    expect(fake.hits(`/addresses/${DOWN}/token-balances`).length).toBe(1)
    expect(h.find((x) => x.token === WOCT)).toMatchObject({ symbol: 'OCT', name: 'Octra', amount: 1_000_000_000n, price: 0.0125, found: true })
    expect(h.find((x) => x.token === WOCT)!.spam).toBeUndefined()
    expect(h.find((x) => x.token === SPAMMY)).toMatchObject({ spam: true })
  })
})

describe('selling wOCT on Uniswap: the Permit2 approval', () => {
  it('names Uniswap Permit2 next to its address; an unlimited approval stays a red flag', async () => {
    const r = await approvalVerdict(1, ME, WOCT, PERMIT2, 2n ** 256n - 1n, 'approve')
    expect(r.flag).toEqual({ level: 'block', code: 'unlimited-approve', message: 'Approval without a limit: Uniswap Permit2 (0x0000…8BA3) could take all your wOCT. This is how wallets get drained' })
    // an unknown spender: the address alone, as before
    const other = await approvalVerdict(1, ME, WOCT, '0x5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e', 2n ** 256n - 1n, 'approve')
    expect(other.flag.message).toMatch(/^Approval without a limit: 0x5e5e…5e5e could take all your wOCT/)
    expect(spenderLabel(1, PERMIT2.toLowerCase())).toBe('Uniswap Permit2')
  })
})
