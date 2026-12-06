// LI.FI swaps and bridges: recorded /quote answers (tests/vectors/lifi), parsed and checked against the request,
// the pinned contract and the calldata itself; the approval step; the simulation check; the bridge status.
// No real network: fetch is replaced, an unexpected request fails the test.
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { decodeFunctionData, encodeFunctionData, erc20Abi, getAddress, parseAbi } from 'viem'
import { analyzeEvm, client } from '../src/index'
import { approvalStep, checkSwapQuote, checkSwapSimulation, decodeLifiCall, LIFI_DIAMOND, LIFI_NATIVE, LIFI_SOLANA, lifiCheckedQuote, lifiQuote, lifiStatus, lifiToken, parseQuote, quoteDetails, type SwapQuote, type SwapRequest } from '../src/evm/lifi'
import { canSwapFrom, lifiTokenOf, swapKey, SWAP_EVM_CHAINS } from '../src/evm/swapTokens'
import { swapTokens } from '../src/evm/swapList'
import { installFakeNet, json, rpcRoute, RpcFail, type FakeNet } from './reliability/helpers/fakeNet'

const dir = resolve(dirname(fileURLToPath(import.meta.url)), 'vectors/lifi')
const raw = (name: string) => JSON.parse(readFileSync(resolve(dir, `quote-${name}.json`), 'utf8'))
const ME = '0xf153b67e34d0EaDaE057B41FA45082F353707CC1'
const MY_SOL = 'HzdzUCKE8heNiqetCbfmKCojMzPos6N1KtUJSgMrWGig'
const THIEF = '0x000000000000000000000000000000000000bEEF'
const DIAMOND = '0x1231DEB6f5749EF6cE6943a275A1D3E7486F4EaE'
const USDC_ARB = '0xaf88d065e77c8cC2239327C5EDb3A432268e5831'
const USDC_BASE = '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913'
const EVM_ROUTES = ['arb-usdc-eth', 'base-eth-usdc', 'hyper-hype-usdc', 'arb-base-usdc', 'base-arb-eth', 'bsc-pol-usdt', 'arb-sol-usdc']

/** The request a recorded answer was made for (its own action block). */
function wantOf(r: any): SwapRequest {
  const a = r.action
  return { fromChain: a.fromChainId, toChain: a.toChainId, fromToken: a.fromToken.address, toToken: a.toToken.address, fromAmount: BigInt(a.fromAmount), fromAddress: a.fromAddress, toAddress: a.toAddress, slippage: 0.005 }
}
const codes = (q: SwapQuote, w: SwapRequest) => checkSwapQuote(q, w).map((f) => f.code)
const word = (a: string) => a.slice(2).toLowerCase().padStart(64, '0')
/** The recorded answer with one change in the transaction it carries. */
const withTx = (name: string, patch: (t: any) => void) => {
  const r = raw(name)
  patch(r.transactionRequest)
  return parseQuote(r)
}

describe('parsing recorded quotes', () => {
  it('same-network swap: amounts, minimum, route, fees in dollars and the Diamond call', () => {
    const q = parseQuote(raw('arb-usdc-eth'))
    expect(q).toMatchObject({ fromChainId: 42161, toChainId: 42161, crossChain: false, tool: 'sushiswap', toolName: 'SushiSwap Aggregator', fromAmount: 10_000_000n, toAmount: 5146544653408333n, toAmountMin: 5120811930141291n, slippage: 0.005, extraNative: 0n, durationSec: 0 })
    expect(q.fromToken).toMatchObject({ symbol: 'USDC', decimals: 6, address: USDC_ARB })
    expect(q.toToken).toMatchObject({ symbol: 'ETH', decimals: 18, address: LIFI_NATIVE })
    expect(q.gasUsd).toBeCloseTo(0.0155, 4)
    expect(q.feeUsd).toBeCloseTo(0.025, 4)
    expect(q.fees[0]).toMatchObject({ name: 'LIFI Fixed Fee', amount: 25000n, included: true })
    expect(q.tx).toMatchObject({ kind: 'evm', chainId: 42161, to: DIAMOND, value: 0n })
  })

  it('bridge: cross-chain, the estimated time, several fees', () => {
    const q = parseQuote(raw('bsc-pol-usdt'))
    expect(q).toMatchObject({ crossChain: true, tool: 'across', fromChainId: 56, toChainId: 137, durationSec: 2 })
    expect(q.fees.map((f) => f.name)).toEqual(['LIFI Fixed Fee', 'Relayer fee', 'Relayer gas fee'])
    expect(q.feeUsd).toBeCloseTo(0.0596, 3)
  })

  it('a native coin in: the transaction carries exactly the amount as value', () => {
    for (const name of ['base-eth-usdc', 'base-arb-eth', 'hyper-hype-usdc']) {
      const q = parseQuote(raw(name))
      expect(q.tx?.kind === 'evm' && q.tx.value).toBe(q.fromAmount)
    }
  })

  it('from Solana: a Solana transaction, checked on its own (tests/lifi-solana.test.ts)', () => {
    const r = raw('sol-base-usdc')
    const q = parseQuote(r)
    expect(q.tx?.kind).toBe('svm')
    expect(codes(q, wantOf(r))).toEqual([])
    // the same Solana transaction offered for a swap from an EVM network is refused
    expect(codes(q, { ...wantOf(r), fromChain: 8453 })).toContain('lifi-svm')
  })

  it('garbage is refused, not guessed', () => {
    expect(() => parseQuote(null)).toThrow()
    expect(() => parseQuote({ action: {}, estimate: {} })).toThrow(/token/)
    const r = raw('arb-usdc-eth')
    r.estimate.toAmountMin = '-5'
    expect(() => parseQuote(r)).toThrow(/toAmountMin/)
    const r2 = raw('arb-usdc-eth')
    r2.action.toToken.decimals = 1e9
    expect(() => parseQuote(r2)).toThrow()
    const r3 = raw('arb-usdc-eth')
    r3.transactionRequest.to = 'not an address'
    expect(() => parseQuote(r3)).toThrow(/transaction/)
  })

  it('the rows of the preview: what arrives, minimum, slippage, bridge and time, route fees, contract', () => {
    const rows = quoteDetails(parseQuote(raw('arb-base-usdc')), 'Base')
    expect(rows).toEqual([
      { label: 'You get on Base', value: '≈ 19.95 USDC' },
      { label: 'Minimum', value: '19.95 USDC' },
      { label: 'Slippage', value: '0.5%' },
      { label: 'Bridge', value: 'Polymer (Standard), ≈ 18 min' },
      { label: 'Route fee', value: '$0.05' },
      { label: 'Contract', value: 'LI.FI ' + DIAMOND }
    ])
    // the same network: what arrives is in the simulated changes, not repeated here
    expect(quoteDetails(parseQuote(raw('arb-usdc-eth')), 'Arbitrum').map((r) => r.label)).toEqual(['Minimum', 'Slippage', 'Route', 'Route fee', 'Contract'])
  })
})

describe('checks against the request, the pinned contract and the calldata', () => {
  it('every recorded EVM route passes as it came', () => {
    for (const name of EVM_ROUTES) {
      const r = raw(name)
      expect([name, codes(parseQuote(r), wantOf(r))]).toEqual([name, []])
    }
  })

  it('reads the receiver and the minimum of a swap, and the BridgeData of a bridge', () => {
    const swap = parseQuote(raw('arb-usdc-eth'))
    expect(decodeLifiCall((swap.tx as any).data)).toMatchObject({ kind: 'swap', receiver: ME, minAmountOut: swap.toAmountMin, transactionId: swap.transactionId })
    const bridge = parseQuote(raw('bsc-pol-usdt'))
    expect(decodeLifiCall((bridge.tx as any).data)).toMatchObject({ kind: 'bridge', bridge: 'across', receiver: ME, destinationChainId: 137n, hasDestinationCall: false })
    expect(decodeLifiCall('0x1234')).toBeNull()
  })

  it('a transaction to any other contract is blocked', () => {
    const r = raw('arb-usdc-eth')
    expect(codes(withTx('arb-usdc-eth', (t) => (t.to = THIEF)), wantOf(r))).toContain('lifi-contract')
    // HyperEVM has its own Diamond: the mainnet one is not accepted there
    const h = raw('hyper-hype-usdc')
    expect(codes(withTx('hyper-hype-usdc', (t) => (t.to = DIAMOND)), wantOf(h))).toContain('lifi-contract')
  })

  it('an approval asked for another spender is blocked', () => {
    const r = raw('arb-usdc-eth')
    r.estimate.approvalAddress = THIEF
    expect(codes(parseQuote(r), wantOf(r))).toContain('lifi-spender')
  })

  it('value: a native swap must send exactly the amount, a token swap none', () => {
    const b = raw('base-eth-usdc')
    expect(codes(withTx('base-eth-usdc', (t) => (t.value = '0x' + (BigInt(t.value) * 2n).toString(16))), wantOf(b))).toContain('lifi-value')
    const a = raw('arb-usdc-eth')
    expect(codes(withTx('arb-usdc-eth', (t) => (t.value = '0x1')), wantOf(a))).toContain('lifi-value')
  })

  it('the receiver inside the calldata: a swap or a bridge to someone else is blocked', () => {
    for (const name of ['arb-usdc-eth', 'base-eth-usdc', 'arb-base-usdc', 'bsc-pol-usdt']) {
      const r = raw(name)
      const q = withTx(name, (t) => (t.data = t.data.replace(word(ME), word(THIEF))))
      expect([name, codes(q, wantOf(r))]).toEqual([name, ['lifi-receiver']])
    }
  })

  it('to Solana: the wallet’s Solana address must be in the calldata', () => {
    const r = raw('arb-sol-usdc')
    const other = '9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin'
    const q = parseQuote(r)
    q.toAddress = other
    expect(codes(q, { ...wantOf(r), toAddress: other })).toEqual(['lifi-receiver'])
    expect(wantOf(r).toChain).toBe(LIFI_SOLANA)
    expect(wantOf(r).toAddress).toBe(MY_SOL)
  })

  it('another transaction id, garbage calldata, a bridge instead of a swap: blocked', () => {
    const r = raw('arb-usdc-eth')
    const q = parseQuote(r)
    q.transactionId = ('0x' + 'ab'.repeat(32)) as `0x${string}`
    expect(codes(q, wantOf(r))).toContain('lifi-calldata')
    expect(codes(withTx('arb-usdc-eth', (t) => (t.data = '0xdeadbeef' + '00'.repeat(40))), wantOf(r))).toContain('lifi-calldata')
    const bridge = raw('arb-base-usdc')
    const same = parseQuote(bridge)
    same.toChainId = 42161
    same.crossChain = false
    expect(codes(same, { ...wantOf(bridge), toChain: 42161 })).toContain('lifi-kind')
  })

  it('a bridge that also runs a call on the other side, or goes to another network, is blocked', () => {
    const r = raw('arb-base-usdc')
    const q = parseQuote(r)
    const abi = parseAbi(['function startBridgeTokensViaTest((bytes32 transactionId, string bridge, string integrator, address referrer, address sendingAssetId, address receiver, uint256 minAmount, uint256 destinationChainId, bool hasSourceSwaps, bool hasDestinationCall) b)'])
    const bd = { transactionId: q.transactionId!, bridge: 'test', integrator: 'lifi-api', referrer: LIFI_NATIVE, sendingAssetId: USDC_ARB, receiver: ME, minAmount: 19_950_000n, destinationChainId: 8453n, hasSourceSwaps: false, hasDestinationCall: true } as const
    ;(q.tx as any).data = encodeFunctionData({ abi, args: [bd] })
    expect(codes(q, wantOf(r))).toEqual(['lifi-dest-call'])
    ;(q.tx as any).data = encodeFunctionData({ abi, args: [{ ...bd, hasDestinationCall: false, destinationChainId: 10n }] })
    expect(codes(q, wantOf(r))).toEqual(['lifi-dest-chain'])
  })

  it('a quote for other tokens, amount, addresses, slippage or a lower minimum is blocked', () => {
    const r = raw('arb-usdc-eth')
    const q = parseQuote(r)
    const w = wantOf(r)
    expect(codes(q, { ...w, fromAmount: w.fromAmount + 1n })).toContain('lifi-amount')
    expect(codes(q, { ...w, fromToken: USDC_BASE })).toContain('lifi-from-token')
    expect(codes(q, { ...w, toToken: USDC_ARB })).toContain('lifi-to-token')
    expect(codes(q, { ...w, fromAddress: THIEF })).toEqual(expect.arrayContaining(['lifi-from', 'lifi-tx-from']))
    expect(codes(q, { ...w, toAddress: THIEF })).toEqual(expect.arrayContaining(['lifi-to', 'lifi-receiver']))
    expect(codes(q, { ...w, slippage: 0.001 })).toContain('lifi-slippage')
    expect(codes(q, { ...w, fromChain: 8453 })).toEqual(expect.arrayContaining(['lifi-chain', 'lifi-tx-chain']))
    const higher = parseQuote(r)
    higher.toAmountMin += 1n
    expect(codes(higher, w)).toEqual(['lifi-min-out'])
    const unknown = parseQuote(r)
    unknown.fromChainId = 250
    expect(codes(unknown, { ...w, fromChain: 250 })).toContain('lifi-network')
  })
})

describe('simulation must agree with the quote', () => {
  const swap = parseQuote(raw('arb-usdc-eth'))
  const usdc = { token: USDC_ARB.toLowerCase() as `0x${string}`, symbol: 'USDC', decimals: 6 }
  const eth = { token: 'native' as const, symbol: 'ETH', decimals: 18 }
  const sim = (...changes: any[]) => checkSwapSimulation(swap, { changes }).map((f) => f.code)

  it('exactly the amount leaves and at least the minimum comes back: no flags', () => {
    expect(sim({ ...usdc, delta: -10_000_000n }, { ...eth, delta: swap.toAmountMin })).toEqual([])
  })
  it('less than the minimum, more leaving, another token leaving, nothing leaving: blocked', () => {
    expect(sim({ ...usdc, delta: -10_000_000n }, { ...eth, delta: swap.toAmountMin - 1n })).toEqual(['lifi-sim-less'])
    expect(sim({ ...usdc, delta: -10_000_003n }, { ...eth, delta: swap.toAmountMin })).toEqual(['lifi-sim-more'])
    expect(sim({ ...usdc, delta: -10_000_000n }, { token: '0x82aF49447D8a07e3bd95BD0d56f35241523fBab1', symbol: 'WETH', decimals: 18, delta: -1n }, { ...eth, delta: swap.toAmountMin })).toEqual(['lifi-sim-extra'])
    expect(sim({ ...eth, delta: swap.toAmountMin })).toEqual(['lifi-sim-none'])
  })
  it('a bridge: only the outflow is known on this side', () => {
    const b = parseQuote(raw('base-arb-eth'))
    expect(checkSwapSimulation(b, { changes: [{ ...eth, delta: -b.fromAmount }] })).toEqual([])
    expect(checkSwapSimulation(b, { changes: [{ ...eth, delta: -b.fromAmount * 2n }] }).map((f) => f.code)).toEqual(['lifi-sim-more'])
  })
  it('a failed simulation is left to analyzeEvm, which has blocked it already', () => {
    expect(checkSwapSimulation(swap, { changes: [], error: 'Simulation: the transaction will revert' })).toEqual([])
  })
})

describe('approval: exact amount, its own step, never unlimited', () => {
  const owner = getAddress(ME)
  it('no allowance: approve(LI.FI Diamond, exactly the amount)', () => {
    const s = approvalStep(42161, owner, USDC_ARB, 10_000_000n, 0n)!
    expect(s).toMatchObject({ reset: false, spender: DIAMOND, amount: 10_000_000n })
    // built by the wallet: no coin moves, as its own transfers say in `expect`
    expect(s.tx).toMatchObject({ chainId: 42161, from: owner, to: USDC_ARB, value: 0n, expect: [] })
    const d = decodeFunctionData({ abi: erc20Abi, data: s.tx.data })
    expect(d.functionName).toBe('approve')
    expect(d.args).toEqual([DIAMOND, 10_000_000n])
  })
  it('enough allowance already: no step', () => {
    expect(approvalStep(42161, owner, USDC_ARB, 10_000_000n, 10_000_000n)).toBeNull()
  })
  it('USDT on Ethereum with an old allowance: approve(0) first; other tokens go straight to the amount', () => {
    const usdt = '0xdAC17F958D2ee523a2206206994597C13D831ec7'
    expect(approvalStep(1, owner, usdt, 5_000_000n, 1n)).toMatchObject({ reset: true, amount: 0n })
    expect(approvalStep(1, owner, usdt, 5_000_000n, 0n)).toMatchObject({ reset: false, amount: 5_000_000n })
    expect(approvalStep(42161, owner, USDC_ARB, 5_000_000n, 1n)).toMatchObject({ reset: false, amount: 5_000_000n })
  })
  it('the spender is the pinned Diamond of that network (HyperEVM has its own); unknown networks are refused', () => {
    expect(approvalStep(999, owner, '0xb88339CB7199b77E23DB6E890353E22632Ba630f', 1n, 0n)!.spender).toBe(LIFI_DIAMOND[999])
    expect(() => approvalStep(250, owner, USDC_ARB, 1n, 0n)).toThrow()
  })

  describe('the approval goes through the usual preview: a warning with the amount, not unlimited', () => {
    let fake: FakeNet
    const RPC = 'http://evm.lifi.fake/'
    beforeAll(() => {
      fake = installFakeNet((r) =>
        r.url === RPC
          ? rpcRoute({
              eth_chainId: () => '0xa4b1',
              eth_call: ([call]) => (String(call?.data || call?.input || '').startsWith('0x70a08231') ? '0x' + (1000n * 10n ** 6n).toString(16).padStart(64, '0') : new RpcFail(3, 'execution reverted')),
              eth_simulateV1: () => new RpcFail(-32601, 'no'),
              eth_estimateGas: () => new RpcFail(-32000, 'no')
            })(r)
          : undefined
      )
      client(42161, [RPC])
    })
    afterAll(() => fake.restore())
    it('analyzeEvm on the step', async () => {
      const s = approvalStep(42161, owner, USDC_ARB, 10_000_000n, 0n)!
      const an = await analyzeEvm(s.tx)
      expect(an.flags.find((f) => f.code === 'approve')).toMatchObject({ level: 'warn', message: expect.stringMatching(/up to 10 USDC/) })
      expect(an.flags.some((f) => f.code === 'unlimited-approve')).toBe(false)
      expect(an.approvals).toEqual([expect.objectContaining({ spender: DIAMOND, unlimited: false, amount: 'up to 10 USDC' })])
      expect(fake.unexpected).toEqual([])
    })
  })
})

describe('the API: keyless or with a key, status of a bridge, token lookup (recorded and documented answers)', () => {
  let fake: FakeNet
  let reply: (url: string) => Response | undefined = () => undefined
  beforeAll(() => {
    fake = installFakeNet((r) => (r.url.startsWith('https://li.quest/v1/') ? reply(r.url) : undefined))
  })
  afterAll(() => fake.restore())

  it('quote: the request carries the addresses and slippage; no key header without a key, x-lifi-api-key with one', async () => {
    reply = () => json(raw('arb-usdc-eth'))
    const w = wantOf(raw('arb-usdc-eth'))
    const q = await lifiQuote(w)
    expect(q.toAmountMin).toBe(5120811930141291n)
    const req = fake.log.at(-1)!
    const u = new URL(req.url)
    expect(Object.fromEntries(u.searchParams)).toEqual({ fromChain: '42161', toChain: '42161', fromToken: USDC_ARB, toToken: LIFI_NATIVE, fromAmount: '10000000', fromAddress: ME, toAddress: ME, slippage: '0.005', allowDestinationCall: 'false' })
    expect(req.headers['x-lifi-api-key']).toBeUndefined()
    await lifiQuote(w, { apiKey: 'k-123' })
    expect(fake.log.at(-1)!.headers['x-lifi-api-key']).toBe('k-123')
  })

  it('to Solana through a bridge that keeps the receiver off the transaction: asked again without that bridge', async () => {
    const pk = 'fc7eec30b46d3f8d00729db20f189aceb04bedfa1e5c133453e19d6316e15ae5' // MY_SOL as a 32-byte word
    const hidden = () => {
      const r = raw('arb-sol-usdc')
      r.tool = 'relaydepository'
      r.transactionRequest.data = r.transactionRequest.data.replace(pk, '00'.repeat(32))
      return r
    }
    const w = wantOf(raw('arb-sol-usdc'))
    // the first answer cannot be checked, the second (another bridge) can
    reply = (url) => json(new URL(url).searchParams.get('denyBridges') ? raw('arb-sol-usdc') : hidden())
    const n = fake.log.length
    const ok = await lifiCheckedQuote(w)
    expect(ok.flags).toEqual([])
    expect(ok.quote.tool).toBe('lifiIntents')
    expect(fake.log.slice(n).map((r) => new URL(r.url).searchParams.get('denyBridges'))).toEqual([null, 'relaydepository'])
    // every answer hides the receiver: two retries, then the block stays
    reply = () => json(hidden())
    const m = fake.log.length
    expect((await lifiCheckedQuote(w)).flags.map((f) => f.code)).toEqual(['lifi-receiver'])
    expect(fake.log.length - m).toBe(2)
    // anything else (here: another contract) is not retried
    reply = () => json({ ...raw('arb-sol-usdc'), transactionRequest: { ...raw('arb-sol-usdc').transactionRequest, to: THIEF } })
    const k = fake.log.length
    expect((await lifiCheckedQuote(w)).flags.map((f) => f.code)).toContain('lifi-contract')
    expect(fake.log.length - k).toBe(1)
  })

  it('no route: a plain message', async () => {
    reply = () => json({ message: 'No available quotes for the requested transfer', code: 1002 }, 404)
    await expect(lifiQuote(wantOf(raw('arb-usdc-eth')))).rejects.toThrow(/found no route/)
  })

  it('status: pending, done with the receiving transaction, refunded, failed; an unknown hash is still pending', async () => {
    const hash = '0x' + '11'.repeat(32)
    const recv = '0x' + '22'.repeat(32)
    const cases: [unknown, number, string, string | undefined][] = [
      [{ status: 'PENDING', substatus: 'WAIT_DESTINATION_TRANSACTION', sending: { txHash: hash, chainId: 42161 }, receiving: { chainId: 8453 } }, 200, 'pending', undefined],
      [{ status: 'DONE', substatus: 'COMPLETED', sending: { txHash: hash }, receiving: { txHash: recv, txLink: `https://basescan.org/tx/${recv}`, chainId: 8453, amount: '19950000', token: { symbol: 'USDC' } }, lifiExplorerLink: `https://scan.li.fi/tx/${hash}` }, 200, 'done', `https://basescan.org/tx/${recv}`],
      [{ status: 'DONE', substatus: 'REFUNDED', substatusMessage: 'The tokens were refunded to the sender address.' }, 200, 'refunded', undefined],
      [{ status: 'FAILED', substatus: 'UNKNOWN_ERROR' }, 200, 'failed', undefined],
      [{ message: 'Transaction hash is not found in any chain.', code: 1003 }, 404, 'pending', undefined]
    ]
    for (const [body, code, state, link] of cases) {
      reply = () => json(body, code)
      const s = await lifiStatus({ txHash: hash, fromChain: 42161, toChain: 8453, bridge: 'polymerStandard' })
      expect(s.state).toBe(state)
      expect(s.receiving?.link).toBe(link)
    }
    const u = new URL(fake.log.at(-1)!.url)
    expect(Object.fromEntries(u.searchParams)).toEqual({ txHash: hash, fromChain: '42161', toChain: '8453', bridge: 'polymerStandard' })
  })

  it('status: a link that is not https is dropped', async () => {
    reply = () => json({ status: 'DONE', substatus: 'COMPLETED', receiving: { txHash: '0x' + '33'.repeat(32), txLink: 'javascript:alert(1)' }, lifiExplorerLink: 'http://scan.li.fi/x' })
    const s = await lifiStatus({ txHash: '0x' + '11'.repeat(32), fromChain: 1, toChain: 10 })
    expect(s.state).toBe('done')
    expect(s.receiving?.link).toBeUndefined()
    expect(s.explorer).toBeUndefined()
  })

  it('token lookup: found, or null', async () => {
    reply = () => json({ address: '0x912CE59144191C1204E64559FE8253a0e49E6548', chainId: 42161, symbol: 'ARB', decimals: 18, name: 'Arbitrum', logoURI: 'https://static.debank.com/a.png' })
    expect(await lifiToken(42161, 'ARB')).toMatchObject({ symbol: 'ARB', decimals: 18 })
    reply = () => json({ message: 'not found' }, 404)
    expect(await lifiToken(42161, 'nope')).toBeNull()
    expect(fake.unexpected).toEqual([])
  })
})

describe('swap token list', () => {
  it('addresses are checksummed, decimals sane, logos https, one native coin per network', () => {
    for (const id of SWAP_EVM_CHAINS) {
      const list = swapTokens(id)
      expect(list.length).toBeGreaterThan(3)
      expect(list.filter((t) => t.id === 'native')).toHaveLength(1)
      for (const t of list) {
        if (t.id !== 'native') expect(getAddress(t.id)).toBe(t.id)
        expect(t.decimals >= 0 && t.decimals <= 36).toBe(true)
        if (t.icon) expect(t.icon).toMatch(/^https:\/\//)
      }
      expect(new Set(list.map((t) => swapKey(t))).size).toBe(list.length)
    }
    expect(swapTokens('solana').map((t) => t.symbol)).toEqual(['SOL', 'USDC', 'USDT'])
  })
  it('money leaves only from networks that can simulate; LI.FI names the coins its own way', () => {
    expect(canSwapFrom({ chain: 'evm', chainId: 42161 })).toBe(true)
    expect(canSwapFrom({ chain: 'evm', chainId: 43114 })).toBe(false)
    expect(canSwapFrom({ chain: 'evm', chainId: 250 })).toBe(false)
    expect(lifiTokenOf({ chain: 'solana', id: 'SOL' })).toBe('11111111111111111111111111111111')
    expect(lifiTokenOf({ chain: 'evm', id: 'native' })).toBe(LIFI_NATIVE)
  })
})
