// The swap flow both apps run: a fresh quote, then the approval step when the allowance is short, otherwise the
// simulated swap; a forged quote stops before anything to sign exists; bridge statuses become history patches.
// Recorded LI.FI answers and a fake EVM node: no real network.
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { decodeFunctionData, erc20Abi } from 'viem'
import { client } from '../src/index'
import { LIFI_SOLANA } from '../src/evm/lifi'
import { bridgePatch, planSwap, watchBridges, type BridgeEntry, type JournalPatch } from '../src/evm/swapflow'
import { swapTokens } from '../src/evm/swapList'
import { installFakeNet, json, rpcRoute, RpcFail, type FakeNet } from './reliability/helpers/fakeNet'

const dir = resolve(dirname(fileURLToPath(import.meta.url)), 'vectors/lifi')
const raw = (name: string) => JSON.parse(readFileSync(resolve(dir, `quote-${name}.json`), 'utf8'))
const ME = '0xf153b67e34d0EaDaE057B41FA45082F353707CC1' as const
const MY_SOL = 'HzdzUCKE8heNiqetCbfmKCojMzPos6N1KtUJSgMrWGig'
const DIAMOND = '0x1231DEB6f5749EF6cE6943a275A1D3E7486F4EaE'
const RPC = 'http://arb.flow.fake/'
const tok = (chain: number | 'solana', symbol: string) => swapTokens(chain).find((t) => t.symbol === symbol)!
const word = (n: bigint) => '0x' + n.toString(16).padStart(64, '0')

let fake: FakeNet
let quote: any
let allowance = 0n
let statuses: unknown[] = []
beforeAll(() => {
  fake = installFakeNet((r) => {
    if (r.url.startsWith('https://li.quest/v1/quote')) return json(quote)
    if (r.url.startsWith('https://li.quest/v1/status')) return json(statuses.shift() || { status: 'DONE', substatus: 'COMPLETED' })
    if (r.url === RPC)
      return rpcRoute({
        eth_chainId: () => '0xa4b1',
        eth_call: ([call]) => {
          const sel = String(call?.data || call?.input || '').slice(0, 10)
          if (sel === '0xdd62ed3e') return word(allowance) // allowance(owner, spender)
          if (sel === '0x70a08231') return word(1000n * 10n ** 6n) // balanceOf
          return new RpcFail(3, 'execution reverted')
        },
        eth_simulateV1: () => new RpcFail(-32601, 'the method eth_simulateV1 does not exist'),
        eth_estimateGas: () => new RpcFail(-32000, 'no')
      })(r)
    return undefined
  })
  client(42161, [RPC])
})
afterAll(() => fake.restore())
beforeEach(() => {
  quote = raw('arb-usdc-eth')
  allowance = 0n
})

const input = { from: tok(42161, 'USDC'), to: tok(42161, 'ETH'), amount: 10_000_000n, evm: ME, sol: MY_SOL, slippage: 0.005 }

describe('planSwap', () => {
  it('allowance short: the approval step, exact amount for the Diamond, nothing about the swap signed yet', async () => {
    const p = await planSwap(input)
    expect(p.step).toBe('approve')
    expect(p.tx).toMatchObject({ chainId: 42161, from: ME, to: input.from.id, value: 0n })
    expect(decodeFunctionData({ abi: erc20Abi, data: p.tx!.data }).args).toEqual([DIAMOND, 10_000_000n])
    expect(p.flags.map((f) => f.code)).toEqual(expect.arrayContaining(['approve', 'lifi-approve']))
    expect(p.flags.some((f) => f.code === 'unlimited-approve')).toBe(false)
    expect(p.details[0]).toEqual({ label: 'Approved spender', value: 'LI.FI ' + DIAMOND })
    expect(p.journal).toEqual({ title: 'Approval for 10 USDC for LI.FI', assets: [expect.objectContaining({ symbol: 'USDC', chain: 'evm', chainId: 42161 })] })
    // the quote request named this wallet as sender and receiver
    const u = new URL(fake.hits('li.quest/v1/quote').at(-1)!.url)
    expect([u.searchParams.get('fromAddress'), u.searchParams.get('toAddress')]).toEqual([ME, ME])
  })

  it('allowance enough: the swap itself, simulated (blocked here: this fake node cannot simulate)', async () => {
    allowance = 10_000_000n
    const p = await planSwap(input)
    expect(p.step).toBe('swap')
    expect(p.tx).toMatchObject({ to: DIAMOND, value: 0n, data: quote.transactionRequest.data })
    expect(p.flags.map((f) => f.code)).toContain('sim-unavailable')
    expect(p.journal.title).toBe('10 USDC to 0.005146 ETH')
    expect(p.journal.assets.map((a) => a.symbol)).toEqual(['USDC', 'ETH'])
    // a network's coin is no token to remember
    expect(p.receive).toBeUndefined()
    expect(p.expiresAt - Date.now()).toBeLessThanOrEqual(45_000)
  })

  it('a forged quote (another contract): blocked, no transaction at all', async () => {
    quote.transactionRequest.to = '0x000000000000000000000000000000000000bEEF'
    const before = fake.hits(RPC).length
    const p = await planSwap(input)
    expect(p.tx).toBeUndefined()
    expect(p.flags.map((f) => f.code)).toEqual(['lifi-contract'])
    expect(fake.hits(RPC).length).toBe(before)
  })

  it('to Solana: the request names the wallet’s Solana address as receiver', async () => {
    quote = raw('arb-sol-usdc')
    allowance = 20_000_000n
    const p = await planSwap({ ...input, to: tok('solana', 'USDC'), amount: 20_000_000n })
    expect(new URL(fake.hits('li.quest/v1/quote').at(-1)!.url).searchParams.get('toAddress')).toBe(MY_SOL)
    expect(p.bridge).toEqual({ tool: 'lifiIntents', fromChain: 42161, toChain: LIFI_SOLANA, toNetwork: 'Solana' })
    expect(p.title).toBe('Transfer to Solana')
    expect(p.journal.title).toBe('20 USDC to ≈19.790742 USDC (Solana)')
  })

  it('from Solana, or from a network that cannot simulate (Avalanche): refused before any request', async () => {
    const n = fake.log.length
    await expect(planSwap({ ...input, from: tok('solana', 'USDC') })).rejects.toThrow(/Solana/)
    await expect(planSwap({ ...input, from: tok(43114, 'USDC'), to: tok(43114, 'AVAX') })).rejects.toThrow(/Avalanche.*does not sign/)
    expect(fake.log.length).toBe(n)
  })
})

describe('bridge status in the history', () => {
  const recv = '0x' + '22'.repeat(32)
  it('done, partial, refunded, failed, and on the way with the receiving tx already known', () => {
    expect(bridgePatch({ state: 'done', receiving: { hash: recv } }, 8453)).toEqual({ status: 'confirmed', dest: { hash: recv, explorer: `https://basescan.org/tx/${recv}` } })
    expect(bridgePatch({ state: 'partial', receiving: { hash: recv, symbol: 'USDC.e' } }, 8453)).toMatchObject({ status: 'confirmed', error: 'The bridge delivered a different token (USDC.e)' })
    expect(bridgePatch({ state: 'refunded' }, 8453)).toMatchObject({ status: 'failed', error: 'The bridge refunded the funds to the source network' })
    expect(bridgePatch({ state: 'failed' }, 8453)).toMatchObject({ status: 'failed' })
    expect(bridgePatch({ state: 'pending' }, 8453)).toBeNull()
    expect(bridgePatch({ state: 'pending', receiving: { hash: 'x'.repeat(10), link: 'https://solscan.io/tx/abc' } }, LIFI_SOLANA)).toEqual({ dest: { hash: 'x'.repeat(10), explorer: 'https://solscan.io/tx/abc' } })
  })

  it('watchBridges: polls the open transfers until LI.FI says done, then stops', async () => {
    const hash = '0x' + '11'.repeat(32)
    const entries: (BridgeEntry & { patches: JournalPatch[] })[] = [
      { id: 'a', t: Date.now(), status: 'sent', hash, bridge: { tool: 'across', fromChain: 56, toChain: 137, toNetwork: 'Polygon' }, patches: [] },
      { id: 'b', t: Date.now(), status: 'confirmed', hash, bridge: { tool: 'across', fromChain: 56, toChain: 137, toNetwork: 'Polygon' }, patches: [] },
      { id: 'c', t: Date.now(), status: 'sent', hash } // a plain transfer: not a bridge
    ].map((e) => ({ patches: [], ...e }))
    statuses = [{ status: 'PENDING' }, { status: 'DONE', substatus: 'COMPLETED', receiving: { txHash: recv, chainId: 137 } }]
    const before = fake.hits('li.quest/v1/status').length
    await watchBridges({
      open: async () => entries,
      patch: async (id, p) => {
        const e = entries.find((x) => x.id === id)!
        e.patches.push(p)
        if (p.status) e.status = p.status
      },
      sleep: async () => undefined
    })
    expect(entries[0].patches).toEqual([{ status: 'confirmed', dest: { hash: recv, explorer: `https://polygonscan.com/tx/${recv}` } }])
    expect(entries[1].patches).toEqual([])
    expect(fake.hits('li.quest/v1/status').length - before).toBe(2)
    expect(fake.unexpected).toEqual([])
  })
})
