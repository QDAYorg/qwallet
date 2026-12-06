// Lido staking on Ethereum: the recorded answers of Lido's public APIs, the position screen from a read state, the
// split of large withdrawals, the check of a simulation against what the wallet built, and the three operations
// against a fake Ethereum node (contract reads answered by ABI, no real network). The node here has no
// eth_simulateV1, so the wallet's own transactions are checked with eth_call and their known effect.
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { decodeFunctionData, encodeFunctionResult, type Hex } from 'viem'
import { client, type EvmAnalysis } from '../src/index'
import { checkLidoSimulation, LIDO, LIDO_MAX_REQUEST, lidoPlan, lidoView, lidoViewOf, parseLidoApr, parseWaitTimes, QUEUE_ABI, splitRequest, STETH_ABI, type LidoState } from '../src/stake/lido'
import { stakeNetOfAsset, stakeNetsOf } from '../src/stake/view'
import { installFakeNet, json, rpcRoute, RpcFail, type FakeNet } from './reliability/helpers/fakeNet'

const dir = resolve(dirname(fileURLToPath(import.meta.url)), 'vectors/stake')
const vec = (name: string) => JSON.parse(readFileSync(resolve(dir, name), 'utf8'))
const ME = '0x9858EfFD232B4033E47d90003D41EC34EcaEda94' as const // the "abandon … about" test phrase, wallet 1
const RPC = 'http://eth.lido.fake/'
const E = 10n ** 18n
/** The EVM transaction of a plan (the tests' plans are all EVM ones). */
const txOf = (p: { sign?: { family: string } }) => (p.sign?.family === 'evm' ? (p.sign as unknown as { tx: import('../src/index').EvmTx }).tx : undefined)!

/* ---------------- the fake node ---------------- */
let steth = 0n
let allowance = 0n
let paused = false
let limit = 150_000n * E
let requests: { id: bigint; amountOfStETH: bigint; owner: `0x${string}`; timestamp: bigint; isFinalized: boolean; isClaimed: boolean }[] = []
let ethBalance = 3n * E

function answer(to: string, data: Hex): Hex | RpcFail {
  if (to.toLowerCase() === LIDO.steth.toLowerCase()) {
    const d = decodeFunctionData({ abi: STETH_ABI, data })
    const out = (v: unknown) => encodeFunctionResult({ abi: STETH_ABI, functionName: d.functionName, result: v as never })
    if (d.functionName === 'balanceOf') return out(steth)
    if (d.functionName === 'allowance') return out(allowance)
    if (d.functionName === 'isStakingPaused') return out(paused)
    if (d.functionName === 'getCurrentStakeLimit') return out(limit)
    if (d.functionName === 'submit') return out(1n)
    if (d.functionName === 'approve') return out(true)
  }
  if (to.toLowerCase() === LIDO.queue.toLowerCase()) {
    const d = decodeFunctionData({ abi: QUEUE_ABI, data })
    const out = (v: unknown) => encodeFunctionResult({ abi: QUEUE_ABI, functionName: d.functionName, result: v as never })
    const ids = (d.args?.[0] as bigint[] | undefined) || []
    if (d.functionName === 'getWithdrawalRequests') return out(requests.map((r) => r.id))
    if (d.functionName === 'getWithdrawalStatus') return out(ids.map((id) => ({ amountOfShares: 0n, ...requests.find((r) => r.id === id)! })))
    if (d.functionName === 'getLastCheckpointIndex') return out(77n)
    if (d.functionName === 'findCheckpointHints') return out(ids.map(() => 77n))
    if (d.functionName === 'getClaimableEther') return out(ids.map((id) => requests.find((r) => r.id === id)!.amountOfStETH - 5n))
    if (d.functionName === 'isPaused') return out(false)
    if (d.functionName === 'isBunkerModeActive') return out(false)
    if (d.functionName === 'requestWithdrawals') return out(ids.map((_, i) => 900n + BigInt(i)))
    if (d.functionName === 'claimWithdrawals') return '0x'
  }
  return new RpcFail(3, 'execution reverted')
}

let fake: FakeNet
beforeAll(() => {
  fake = installFakeNet((r) => {
    if (r.url.startsWith('https://eth-api.lido.fi/')) return json(vec('lido-apr-sma.json'))
    if (r.url.startsWith('https://wq-api.lido.fi/')) return json(vec('lido-wq-ids.json'))
    if (r.url === RPC)
      return rpcRoute({
        eth_chainId: () => '0x1',
        eth_call: ([call]) => answer(String(call.to), (call.data || call.input) as Hex),
        eth_getBalance: () => '0x' + ethBalance.toString(16),
        eth_simulateV1: () => new RpcFail(-32601, 'the method eth_simulateV1 does not exist'),
        eth_estimateGas: () => '0x15f90',
        eth_maxPriorityFeePerGas: () => '0x3b9aca00',
        eth_getBlockByNumber: () => ({ number: '0x1', baseFeePerGas: '0x77359400', timestamp: '0x6730f000', hash: '0x' + '11'.repeat(32), transactions: [] })
      })(r)
    return undefined
  })
  client(1, [RPC])
})
afterAll(() => fake.restore())
beforeEach(() => {
  steth = 0n
  allowance = 0n
  paused = false
  limit = 150_000n * E
  requests = []
  ethBalance = 3n * E
})
const ctx = { mainnet: true, evm: ME }

describe('Lido public data (recorded answers)', () => {
  it('APR: the 7-day average, percent to a fraction', () => {
    expect(parseLidoApr(vec('lido-apr-sma.json'))).toBeCloseTo(0.02324857, 6)
    expect(parseLidoApr({ data: { smaApr: 'x' } })).toBeUndefined()
    expect(parseLidoApr({ data: { smaApr: 900 } })).toBeUndefined()
  })
  it('waiting time by request id: a finalized request has no time and is left out', () => {
    const m = parseWaitTimes(vec('lido-wq-ids.json'), [141600n, 100n])
    expect([...m.keys()]).toEqual(['141600'])
    expect(new Date(m.get('141600')!).toISOString()).toBe('2026-11-15T12:30:23.000Z')
    expect(parseWaitTimes({ not: 'a list' }, [1n]).size).toBe(0)
  })
})

describe('withdrawal split (1000 stETH per request, 100 wei minimum)', () => {
  it('splits and merges a tail below the minimum', () => {
    expect(splitRequest(2500n * E)).toEqual([LIDO_MAX_REQUEST, LIDO_MAX_REQUEST, 500n * E])
    expect(splitRequest(1000n * E)).toEqual([LIDO_MAX_REQUEST])
    const p = splitRequest(1000n * E + 50n)
    expect(p.reduce((a, b) => a + b, 0n)).toBe(1000n * E + 50n)
    expect(p.every((x) => x >= 100n && x <= LIDO_MAX_REQUEST)).toBe(true)
    expect(() => splitRequest(99n)).toThrow(/too small/)
  })
})

describe('simulation check', () => {
  const an = (changes: EvmAnalysis['changes']): EvmAnalysis => ({ changes, gas: 0n, feeWei: 0n, maxFeePerGas: 0n, maxPriorityFeePerGas: 0n, flags: [], approvals: [] })
  const st = (delta: bigint) => ({ token: LIDO.steth, symbol: 'stETH', decimals: 18, delta })
  const eth = (delta: bigint) => ({ token: 'native' as const, symbol: 'ETH', decimals: 18, delta })
  it('stake: all the ETH out, stETH in up to 2 wei short', () => {
    expect(checkLidoSimulation('stake', E, an([eth(-E), st(E - 1n)]))).toEqual([])
    expect(checkLidoSimulation('stake', E, an([eth(-E), st(E - 3n)]))[0].level).toBe('block')
    expect(checkLidoSimulation('stake', E, an([eth(-2n * E), st(E)]))[0].level).toBe('block')
  })
  it('anything else moving blocks', () => {
    const usdc = { token: '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48' as const, symbol: 'USDC', decimals: 6, delta: -5n }
    expect(checkLidoSimulation('request', E, an([st(-E), usdc]))[0].message).toMatch(/USDC/)
  })
  it('request and claim', () => {
    expect(checkLidoSimulation('request', E, an([st(-E + 1n), { token: LIDO.queue, symbol: 'unstETH', decimals: 0, delta: 1n }]))).toEqual([])
    expect(checkLidoSimulation('claim', E, an([eth(E)]))).toEqual([])
    expect(checkLidoSimulation('claim', E, an([eth(E - 1n)]))[0].level).toBe('block')
    expect(checkLidoSimulation('approve', E, an([]))).toEqual([])
  })
})

describe('screen', () => {
  const state = (o: Partial<LidoState> = {}): LidoState => ({ steth: 2n * E, ethBalance: E, requests: [], stakingPaused: false, stakeLimit: 1000n * E, queuePaused: false, bunker: false, maxFeePerGas: 20n * 10n ** 9n, ...o })
  it('stETH, a pending and a ready request; the form keeps gas', () => {
    const now = Date.parse('2026-11-14T10:00:00Z')
    const v = lidoViewOf(
      state({
        requests: [
          { id: 5n, amountOfStETH: E / 2n, owner: ME, timestamp: 1794000000n, isFinalized: false, isClaimed: false },
          { id: 4n, amountOfStETH: E, owner: ME, timestamp: 1793000000n, isFinalized: true, isClaimed: false, claimable: E - 7n, hint: 3n }
        ]
      }),
      ME,
      0.0232,
      new Map([['5', Date.parse('2026-11-15T12:30:23Z')]]),
      now
    )
    expect(v.staked).toBe('2')
    expect(v.sub).toBe('Lido, ≈ 2.32% a year')
    expect(v.positions.map((p) => p.id)).toEqual(['steth', 'req:5', 'req:4'])
    expect(v.positions[0].actions[0]).toMatchObject({ op: 'request', amount: { max: '2', symbol: 'stETH' } })
    expect(v.positions[1]).toMatchObject({ state: { text: 'In queue' }, meta: 'ready in 1 d 2 h', actions: [] })
    expect(v.positions[2]).toMatchObject({ state: { text: 'Ready' }, value: '0.999999 ETH', actions: [{ op: 'claim', args: { ids: '4' } }] })
    // 1 ETH minus 150 000 gas at 20 gwei
    expect(v.forms[0]).toMatchObject({ op: 'stake', max: '0.997', balance: '1' })
  })
  it('paused staking: a blocking note and no form', () => {
    const v = lidoViewOf(state({ stakingPaused: true }), ME)
    expect(v.forms).toEqual([])
    expect(v.notes[0].level).toBe('block')
  })
  it('test networks: Lido is mainnet only', async () => {
    const v = await lidoView({ mainnet: false, evm: ME })
    expect(v.mainnetOnly).toBe(true)
    expect(v.forms).toEqual([])
    await expect(lidoPlan({ net: 'eth', op: 'stake', args: { amount: '1' } }, { mainnet: false, evm: ME })).rejects.toThrow(/only on mainnet/)
  })
  it('reads the chain and Lido API through the fake node', async () => {
    steth = 5n * E
    requests = [{ id: 141600n, amountOfStETH: E, owner: ME, timestamp: 1794000000n, isFinalized: false, isClaimed: false }]
    const v = await lidoView(ctx)
    expect(v.staked).toBe('5')
    expect(v.sub).toContain('2.32%')
    expect(v.positions[1].hints.join(' ')).toMatch(/Lido expects to process it/)
  })
})

describe('operations', () => {
  it('stake: submit(0x0) with the exact ETH, checked by eth_call', async () => {
    const p = await lidoPlan({ net: 'eth', op: 'stake', args: { amount: '1.5' } }, ctx)
    expect(p.sign?.family).toBe('evm')
    const tx = txOf(p)
    expect(tx).toMatchObject({ chainId: 1, from: ME, to: LIDO.steth, value: 1_500_000_000_000_000_000n })
    expect(decodeFunctionData({ abi: STETH_ABI, data: tx.data })).toEqual({ functionName: 'submit', args: ['0x0000000000000000000000000000000000000000'] })
    expect(p.changes).toEqual([
      { symbol: 'ETH', amount: '-1.5' },
      { symbol: 'stETH', amount: '+1.5' }
    ])
    expect(p.journalTitle).toBe('Stake 1.5 ETH in Lido')
    expect(p.fee).toMatch(/^up to 0\.\d+ ETH$/)
    expect(p.next).toBeUndefined()
  })
  it('stake: refused above the stake limit and when paused', async () => {
    limit = E
    await expect(lidoPlan({ net: 'eth', op: 'stake', args: { amount: '2' } }, ctx)).rejects.toThrow(/at most 1 ETH/)
    paused = true
    await expect(lidoPlan({ net: 'eth', op: 'stake', args: { amount: '0.5' } }, ctx)).rejects.toThrow(/paused/)
  })
  it('withdraw, allowance short: an exact approval first, the same request next', async () => {
    steth = 3n * E
    const req = { net: 'eth' as const, op: 'request', args: { amount: '2' } }
    const p = await lidoPlan(req, ctx)
    expect(p.step).toEqual({ n: 1, of: 2 })
    expect(p.next).toEqual(req)
    expect(txOf(p).to).toBe(LIDO.steth)
    expect(decodeFunctionData({ abi: STETH_ABI, data: txOf(p).data }).args).toEqual([LIDO.queue, 2n * E])
  })
  it('withdraw, allowance enough: requestWithdrawals to this wallet', async () => {
    steth = 3n * E
    allowance = 2n * E
    const p = await lidoPlan({ net: 'eth', op: 'request', args: { amount: '2' } }, ctx)
    expect(p.step).toBeUndefined()
    expect(txOf(p).to).toBe(LIDO.queue)
    expect(decodeFunctionData({ abi: QUEUE_ABI, data: txOf(p).data }).args).toEqual([[2n * E], ME])
    expect(p.changes).toEqual([{ symbol: 'stETH', amount: '-2' }])
  })
  it('withdraw more than the balance is refused before anything is built', async () => {
    steth = E
    await expect(lidoPlan({ net: 'eth', op: 'request', args: { amount: '1.000000000000000001' } }, ctx)).rejects.toThrow(/less than the amount/)
  })
  it('claim: finalized requests with their checkpoint hints, the claimable ETH', async () => {
    requests = [
      { id: 9n, amountOfStETH: E, owner: ME, timestamp: 1n, isFinalized: true, isClaimed: false },
      { id: 8n, amountOfStETH: 2n * E, owner: ME, timestamp: 1n, isFinalized: false, isClaimed: false }
    ]
    const p = await lidoPlan({ net: 'eth', op: 'claim', args: { ids: '9' } }, ctx)
    expect(decodeFunctionData({ abi: QUEUE_ABI, data: txOf(p).data }).args).toEqual([[9n], [77n]])
    expect(p.changes).toEqual([{ symbol: 'ETH', amount: '+0.999999999999999995' }])
    await expect(lidoPlan({ net: 'eth', op: 'claim', args: { ids: '8' } }, ctx)).rejects.toThrow(/still in the Lido queue/)
    requests[0].owner = '0x000000000000000000000000000000000000dEaD'
    await expect(lidoPlan({ net: 'eth', op: 'claim', args: { ids: '9' } }, ctx)).rejects.toThrow(/another address/)
    await expect(lidoPlan({ net: 'eth', op: 'claim', args: { ids: '9; drop' } }, ctx)).rejects.toThrow(/request number/)
  })
})

describe('which networks a wallet stakes', () => {
  it('phrase wallets everywhere, imported keys in their family, watched addresses without signing', () => {
    const all = { sol: 'S', evm: '0x1', tron: 'T', ton: 'U' }
    expect(stakeNetsOf(all).map((x) => `${x.net}:${x.canSign}`)).toEqual(['sol:true', 'eth:true', 'bnb:true', 'trx:true', 'ton:true'])
    expect(stakeNetsOf({ kind: 'imported', network: 'evm', evm: '0x1' }).map((x) => `${x.net}:${x.canSign}`)).toEqual(['eth:true', 'bnb:true'])
    expect(stakeNetsOf({ kind: 'watch', network: 'tron', tron: 'T' }).map((x) => `${x.net}:${x.canSign}`)).toEqual(['trx:false'])
  })
  it('the token screen button', () => {
    expect(stakeNetOfAsset({ chain: 'evm', chainId: 1, id: 'native' }, true)).toBe('eth')
    expect(stakeNetOfAsset({ chain: 'evm', chainId: 11155111, id: 'native' }, false)).toBeUndefined()
    expect(stakeNetOfAsset({ chain: 'evm', chainId: 56, id: 'native' }, true)).toBe('bnb')
    expect(stakeNetOfAsset({ chain: 'evm', chainId: 97, id: 'native' }, false)).toBe('bnb')
    expect(stakeNetOfAsset({ chain: 'evm', chainId: 42161, id: 'native' }, true)).toBeUndefined()
    expect(stakeNetOfAsset({ chain: 'tron', id: 'TRX' }, true)).toBe('trx')
    expect(stakeNetOfAsset({ chain: 'ton', id: 'TON' }, false)).toBe('ton')
    expect(stakeNetOfAsset({ chain: 'solana', id: 'SOL' }, true)).toBe('sol')
  })
})
