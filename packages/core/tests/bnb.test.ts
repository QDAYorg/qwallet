// BNB Chain delegation: the validator list replayed from recorded answers of BNB Chain and its testnet (14.11.2026,
// read-only eth_call, Multicall3), the yield from reward records, the screen from a made-up state, the simulation
// check, and delegate / undelegate / claim against a made-up node. No real network.
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { gunzipSync } from 'node:zlib'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { decodeFunctionData, encodeFunctionResult, multicall3Abi, type Hex } from 'viem'
import { client, MULTICALL3, type EvmAnalysis } from '../src/index'
import { bnbApr, bnbPlan, bnbViewOf, bnbValidatorViews, BSC_VALIDATOR_SET, checkBnbSimulation, CREDIT_ABI, GOV_BNB, HUB_ABI, loadBnbValidators, pickBnbValidator, STAKE_HUB, VALIDATOR_SET_ABI, type BnbState, type BnbValidator } from '../src/stake/bnb'
import { dropCached } from '../src/stake/view'
import { installFakeNet, rpcRoute, RpcFail, type FakeNet, type Req } from './reliability/helpers/fakeNet'

const dir = resolve(dirname(fileURLToPath(import.meta.url)), 'vectors/stake')
const recorded = (name: string) => JSON.parse(gunzipSync(readFileSync(resolve(dir, name))).toString('utf8')) as { now: number; answers: Record<string, unknown> }
const MAIN = recorded('bnb-validators-main.json.gz')
const TEST = recorded('bnb-validators-test.json.gz')
const ME = '0x9858EfFD232B4033E47d90003D41EC34EcaEda94' as const
const E = 10n ** 18n
/** The EVM transaction of a plan (the tests' plans are all EVM ones). */
const txOf = (p: { sign?: { family: string } }) => (p.sign?.family === 'evm' ? (p.sign as unknown as { tx: import('../src/index').EvmTx }).tx : undefined)!

/* ---------------- a made-up BNB node ---------------- */
const OP = '0x1111111111111111111111111111111111111111' as const
const CREDIT = '0x2222222222222222222222222222222222222222' as const
const CONS = '0x3333333333333333333333333333333333333333'
let jailed = false
let shares = 0n
let pooled = 0n
let unbonds: [bigint, bigint, bigint][] = []
let balance = 10n * E

function answer(to: string, data: Hex): Hex | RpcFail {
  const t = to.toLowerCase()
  if (t === STAKE_HUB) {
    const d = decodeFunctionData({ abi: HUB_ABI, data })
    const out = (v: unknown) => encodeFunctionResult({ abi: HUB_ABI, functionName: d.functionName, result: v as never })
    const known = d.args?.[0] === undefined || String(d.args[0]).toLowerCase() === OP
    switch (d.functionName) {
      case 'getValidators':
        return out([[OP], [CREDIT], 1n])
      case 'getValidatorDescription':
        return known ? out({ moniker: 'Fake Validator', identity: '', website: 'https://example.org', details: '' }) : new RpcFail(3, 'execution reverted')
      case 'getValidatorCommission':
        return out([700n, 3000n, 500n])
      case 'getValidatorBasicInfo':
        return out([1n, jailed, 0n])
      case 'getValidatorConsensusAddress':
        return out(CONS)
      case 'getValidatorCreditContract':
        return out(known ? CREDIT : '0x0000000000000000000000000000000000000000')
      case 'getValidatorRewardRecord':
        return out(2n * E)
      case 'getValidatorTotalPooledBNBRecord':
        return out(100_000n * E)
      case 'minDelegationBNBChange':
        return out(E)
      case 'unbondPeriod':
        return out(604_800n)
      case 'isPaused':
        return out(false)
      case 'delegate':
      case 'undelegate':
      case 'claim':
        return '0x'
    }
  }
  if (t === CREDIT) {
    const d = decodeFunctionData({ abi: CREDIT_ABI, data })
    const out = (v: unknown) => encodeFunctionResult({ abi: CREDIT_ABI, functionName: d.functionName, result: v as never })
    switch (d.functionName) {
      case 'balanceOf':
        return out(shares)
      case 'getPooledBNB':
        return out(pooled)
      case 'totalPooledBNB':
        return out(100_000n * E)
      case 'getSharesByPooledBNB':
        return out(((d.args![0] as bigint) * 9n) / 10n)
      case 'pendingUnbondRequest':
        return out(BigInt(unbonds.length))
      case 'unbondRequest':
        return unbonds[Number(d.args![1])] ? out(unbonds[Number(d.args![1])]) : new RpcFail(3, 'OutOfBounds()')
    }
  }
  if (t === BSC_VALIDATOR_SET) return encodeFunctionResult({ abi: VALIDATOR_SET_ABI, functionName: 'getValidators', result: [CONS] })
  return new RpcFail(3, 'execution reverted')
}
/** eth_call, with Multicall3's aggregate3 answered call by call. */
function call(to: string, data: Hex): Hex | RpcFail {
  if (to.toLowerCase() !== MULTICALL3.toLowerCase()) return answer(to, data)
  const d = decodeFunctionData({ abi: multicall3Abi, data })
  const calls = d.args![0] as readonly { target: string; allowFailure: boolean; callData: Hex }[]
  const results = calls.map((c) => {
    const r = answer(c.target, c.callData)
    return r instanceof RpcFail ? { success: false, returnData: '0x' as Hex } : { success: true, returnData: r }
  })
  return encodeFunctionResult({ abi: multicall3Abi, functionName: 'aggregate3', result: results })
}

const FAKE = 'http://bsc.fake/'
const REPLAY_MAIN = 'http://bsc-recorded-main.fake/'
const REPLAY_TEST = 'http://bsc-recorded-test.fake/'
const replay = (rec: { answers: Record<string, unknown> }) => (r: Req) => {
  const one = (b: any) => {
    const a = rec.answers[b.method + ' ' + JSON.stringify(b.params)]
    return a === undefined ? { jsonrpc: '2.0', id: b.id, error: { code: -32000, message: 'not recorded' } } : { jsonrpc: '2.0', id: b.id, result: a }
  }
  return new Response(JSON.stringify(Array.isArray(r.json) ? r.json.map(one) : one(r.json)), { headers: { 'content-type': 'application/json' } })
}

let fake: FakeNet
beforeAll(() => {
  fake = installFakeNet((r) => {
    if (r.url === REPLAY_MAIN) return replay(MAIN)(r)
    if (r.url === REPLAY_TEST) return replay(TEST)(r)
    if (r.url === FAKE)
      return rpcRoute({
        eth_chainId: () => '0x38',
        eth_call: ([c]) => call(String(c.to), (c.data || c.input) as Hex),
        eth_getBalance: () => '0x' + balance.toString(16),
        eth_simulateV1: () => new RpcFail(-32601, 'the method eth_simulateV1 does not exist'),
        eth_estimateGas: () => '0x50000',
        eth_maxPriorityFeePerGas: () => '0x3b9aca00',
        eth_getBlockByNumber: () => ({ number: '0x1', baseFeePerGas: '0x0', timestamp: '0x6730f000', hash: '0x' + '11'.repeat(32), transactions: [] })
      })(r)
    return undefined
  })
})
afterAll(() => fake.restore())
beforeEach(() => {
  dropCached('bnb')
  jailed = false
  shares = 0n
  pooled = 0n
  unbonds = []
  balance = 10n * E
})

describe('validators from the chain (recorded answers)', () => {
  it('BNB Chain: 56 validators, 45 elected, 3 jailed; yields from 7 days of reward records', async () => {
    client(56, [REPLAY_MAIN])
    const list = await loadBnbValidators(true, MAIN.now)
    expect(list.length).toBe(56)
    expect(list.filter((v) => v.elected).length).toBe(45)
    expect(list.filter((v) => v.jailed).length).toBe(3)
    const legend = list.find((v) => v.operator === '0x773760b0708a5Cc369c346993a0c225D8e4043B1')!
    expect(legend).toMatchObject({ name: 'Legend', commission: 9, elected: true, jailed: false, credit: '0x4AFc633E7B6bEB8e552ccddbE06Cca3754991E9A' })
    expect(legend.apr).toBeCloseTo(0.00724, 4)
    // the default choice: elected, low commission, not among the largest
    const pick = pickBnbValidator(list)!
    expect(pick.elected && !pick.jailed && pick.commission <= 10).toBe(true)
    const views = bnbValidatorViews(list, true)
    expect(views.length).toBe(53) // jailed ones are not offered
    expect(views.filter((v) => v.pick).length).toBe(1)
    expect(views[0].apr).toBeGreaterThan(0)
    expect(views.find((v) => v.meta)?.apr).toBeUndefined()
  })
  it('BNB testnet: 39 validators, 10 elected', async () => {
    client(97, [REPLAY_TEST])
    const list = await loadBnbValidators(false, TEST.now)
    expect(list.length).toBe(39)
    expect(list.filter((v) => v.elected).length).toBe(10)
    expect(bnbValidatorViews(list, false)[0].stake).toMatch(/tBNB$/)
  })
  it('yield: the mean daily reward / pooled BNB, times 365 (Legend, day 20769: 0.8585%)', () => {
    expect(bnbApr([{ reward: 22507502182567641073n, pooled: 956893793945780840383914n }])).toBeCloseTo(0.008585, 6)
    expect(bnbApr([{ reward: undefined, pooled: 1n }, { reward: 1n, pooled: 0n }])).toBeUndefined()
  })
})

describe('screen', () => {
  const v: BnbValidator = { operator: OP, credit: CREDIT, name: 'Fake Validator', commission: 7, jailed: false, elected: true, pooled: String(100_000n * E), apr: 0.0073 }
  const now = Date.parse('2026-11-14T10:00:00Z')
  const sec = (iso: string) => BigInt(Date.parse(iso) / 1000)
  const state = (o: Partial<BnbState> = {}): BnbState => ({ balance: 5n * E, delegations: [], minDelegation: E, unbondPeriod: 604_800n, paused: false, maxFeePerGas: 1n * 10n ** 9n, ...o })
  it('a delegation and its withdrawals, one ready and one waiting', () => {
    const s = state({ delegations: [{ validator: v, shares: 9n * E, pooled: 10n * E, unbonds: [{ shares: E, bnbAmount: E, unlockTime: sec('2026-11-13T00:00:00Z') }, { shares: E, bnbAmount: 2n * E, unlockTime: sec('2026-11-18T10:00:00Z') }] }] })
    const view = bnbViewOf(s, [v], true, ME, now)
    expect(view.staked).toBe('10')
    expect(view.sub).toBe('Delegation to a validator, ≈ 0.73% a year')
    expect(view.positions.map((p) => p.id)).toEqual(['del:' + OP, 'unb:' + OP])
    expect(view.positions[0]).toMatchObject({ title: 'Fake Validator', state: { text: 'Active' }, value: '10 BNB', actions: [{ op: 'undelegate', args: { validator: OP }, amount: { max: '10' } }] })
    expect(view.positions[1]).toMatchObject({ state: { text: 'Ready' }, value: '3 BNB', actions: [{ op: 'claim', label: 'Claim 1 BNB' }] })
    expect(view.positions[1].hints[1]).toMatch(/^2 BNB: can be claimed on November 18/)
    // 5 BNB minus 400 000 gas at 1 gwei; minimum 1 BNB
    expect(view.forms[0]).toMatchObject({ op: 'delegate', validators: true, min: '1', max: '4.9996' })
    expect(view.forms[0].hints.join(' ')).toMatch(/7 days/)
  })
  it('test network: tBNB and the 3-day wait', () => {
    const view = bnbViewOf(state({ unbondPeriod: 259_201n }), [v], false, ME, now)
    expect(view.symbol).toBe('tBNB')
    expect(view.forms[0].hints.join(' ')).toMatch(/3 days/)
    expect(view.explorer).toMatch(/^https:\/\/testnet\.bscscan\.com/)
  })
})

describe('simulation check', () => {
  const an = (changes: EvmAnalysis['changes']): EvmAnalysis => ({ changes, gas: 0n, feeWei: 0n, maxFeePerGas: 0n, maxPriorityFeePerGas: 0n, flags: [], approvals: [] })
  const native = (delta: bigint) => ({ token: 'native' as const, symbol: 'BNB', decimals: 18, delta })
  const share = (delta: bigint) => ({ token: CREDIT, symbol: 'stFake', decimals: 18, delta })
  const gov = (delta: bigint) => ({ token: GOV_BNB, symbol: 'govBNB', decimals: 18, delta })
  it('delegate: the exact BNB out, shares and govBNB in', () => {
    expect(checkBnbSimulation('delegate', E, CREDIT, an([native(-E), share(974729184590684923n), gov(E)]))).toEqual([])
    expect(checkBnbSimulation('delegate', E, CREDIT, an([native(-2n * E)]))[0].level).toBe('block')
  })
  it('a foreign token or BNB moving on undelegate blocks', () => {
    expect(checkBnbSimulation('undelegate', E, CREDIT, an([share(-E), gov(-E)]))).toEqual([])
    expect(checkBnbSimulation('undelegate', E, CREDIT, an([share(-E), native(E)]))[0].level).toBe('block')
    expect(checkBnbSimulation('delegate', E, CREDIT, an([native(-E), { token: '0x55d398326f99059fF775485246999027B3197955', symbol: 'USDT', decimals: 18, delta: 1n }]))[0].message).toMatch(/USDT/)
    expect(checkBnbSimulation('claim', E, CREDIT, an([native(E)]))).toEqual([])
  })
  it("a revert gets StakeHub's reason in words (seen on a fork: a claim to an EIP-7702 account)", () => {
    const failed = { ...an([]), error: 'Simulation: the transaction will revert (The contract function "<unknown>" reverted with the following signature: 0x90b8ec18)' }
    expect(checkBnbSimulation('claim', E, CREDIT, failed)[0].message).toMatch(/5000 gas limit/)
    expect(checkBnbSimulation('claim', E, CREDIT, { ...an([]), error: 'other' })).toEqual([])
  })
})

describe('operations (made-up node)', () => {
  const ctx = { mainnet: true, evm: ME }
  beforeAll(() => void client(56, [FAKE]))
  it('delegate: StakeHub.delegate(validator, false) with the exact BNB', async () => {
    const p = await bnbPlan({ net: 'bnb', op: 'delegate', args: { validator: OP, amount: '2.5' } }, ctx)
    const tx = txOf(p)
    expect(tx).toMatchObject({ chainId: 56, to: STAKE_HUB, value: 2_500_000_000_000_000_000n })
    expect(decodeFunctionData({ abi: HUB_ABI, data: tx.data })).toEqual({ functionName: 'delegate', args: [OP, false] })
    expect(p.changes).toEqual([{ symbol: 'BNB', amount: '-2.5' }])
    expect(p.details[0]).toEqual({ label: 'Validator', value: `Fake Validator (${OP})` })
    expect(p.details.find((d) => d.label === 'Yield')?.value).toMatch(/≈ 0.73% a year/)
    expect(p.journalTitle).toBe('Stake 2.5 BNB to Fake Validator')
  })
  it('delegate: below the minimum, to a jailed or unknown validator: refused before anything is built', async () => {
    await expect(bnbPlan({ net: 'bnb', op: 'delegate', args: { validator: OP, amount: '0.5' } }, ctx)).rejects.toThrow(/minimum.*1 BNB/)
    await expect(bnbPlan({ net: 'bnb', op: 'delegate', args: { validator: '0x4444444444444444444444444444444444444444', amount: '2' } }, ctx)).rejects.toThrow(/no such validator on BNB Chain/)
    await expect(bnbPlan({ net: 'bnb', op: 'delegate', args: { validator: 'Legend', amount: '2' } }, ctx)).rejects.toThrow(/Invalid validator address/)
    jailed = true
    await expect(bnbPlan({ net: 'bnb', op: 'delegate', args: { validator: OP, amount: '2' } }, ctx)).rejects.toThrow(/jailed/)
  })
  it('undelegate: all shares for the whole stake, the shares worth the amount otherwise', async () => {
    shares = 9n * E
    pooled = 10n * E
    const all = await bnbPlan({ net: 'bnb', op: 'undelegate', args: { validator: OP, amount: '10' } }, ctx)
    expect(decodeFunctionData({ abi: HUB_ABI, data: txOf(all).data }).args).toEqual([OP, 9n * E])
    const part = await bnbPlan({ net: 'bnb', op: 'undelegate', args: { validator: OP, amount: '1' } }, ctx)
    expect(decodeFunctionData({ abi: HUB_ABI, data: txOf(part).data }).args).toEqual([OP, (E * 9n) / 10n])
    expect(part.details.find((d) => d.label === 'Can be claimed')?.value).toMatch(/^in 7 days,/)
    await expect(bnbPlan({ net: 'bnb', op: 'undelegate', args: { validator: OP, amount: '11' } }, ctx)).rejects.toThrow(/less than the amount/)
  })
  it('claim: the unlocked requests from the front of the queue', async () => {
    const now = Date.parse('2026-11-14T10:00:00Z')
    const sec = (iso: string) => BigInt(Date.parse(iso) / 1000)
    unbonds = [
      [E, E, sec('2026-11-10T00:00:00Z')],
      [E, 2n * E, sec('2026-11-12T00:00:00Z')],
      [E, 4n * E, sec('2026-11-20T00:00:00Z')]
    ]
    const p = await bnbPlan({ net: 'bnb', op: 'claim', args: { validator: OP } }, ctx, now)
    expect(decodeFunctionData({ abi: HUB_ABI, data: txOf(p).data }).args).toEqual([OP, 2n])
    expect(p.changes).toEqual([{ symbol: 'BNB', amount: '+3' }])
    unbonds = [[E, E, sec('2026-11-20T00:00:00Z')]]
    await expect(bnbPlan({ net: 'bnb', op: 'claim', args: { validator: OP } }, ctx, now)).rejects.toThrow(/not ready yet/)
  })
})
