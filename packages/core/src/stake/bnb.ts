// Native BNB delegation on BNB Chain ("Fusion" staking): the StakeHub system contract lists the validators and takes
// delegate / undelegate / claim; each validator has its own StakeCredit contract that holds the delegators' shares
// (not transferable) and their unbonding requests. Validators, commissions, jail state and the reward records all come
// from the chain itself, through Multicall3; nothing about them is hard-coded.
//
// Source: bnb-chain/bsc-genesis-contract, contracts/StakeHub.sol and StakeCredit.sol (master 8464181, 2026-09-11);
// selectors checked in the deployed code on BNB Chain (56) and its testnet (97), live values read on 14.11.2026:
// minimum delegation 1 BNB on both, unbond period 7 days on mainnet and 3 days on the testnet.
import { encodeFunctionData, formatUnits, parseAbi } from 'viem'
import { analyzeEvm, client, MULTICALL3, type EvmAnalysis, type EvmChange, type EvmTx } from '../evm/ops'
import type { Flag } from '../sol/analyze'
import { parseUnits } from '../sol/tx'
import { bnbLogos, withBnbLogos } from './logos'
import { cachedJson, pct, shortAddr, trimAmount, untilText, whenText, type NetStakePlan, type StakeCtx, type StakePositionView, type StakeRequest, type StakeView, type ValidatorView } from './view'

export const STAKE_HUB = '0x0000000000000000000000000000000000002002' as const
export const BSC_VALIDATOR_SET = '0x0000000000000000000000000000000000001000' as const
/** govBNB: delegating mints it (voting power in BNB Chain governance), undelegating burns it */
export const GOV_BNB = '0x0000000000000000000000000000000000002005' as const
/** StakeHub's day index: reward records are kept per UTC day (BREATHE_BLOCK_INTERVAL). */
export const BNB_DAY = 86_400
/** Gas kept for the delegate transaction when "Max" is pressed (delegate takes about 275 000). */
const DELEGATE_GAS_RESERVE = 400_000n

export const HUB_ABI = parseAbi([
  'function getValidators(uint256 offset, uint256 limit) view returns (address[] operatorAddrs, address[] creditAddrs, uint256 totalLength)',
  'function getValidatorDescription(address operatorAddress) view returns ((string moniker, string identity, string website, string details))',
  'function getValidatorCommission(address operatorAddress) view returns (uint64 rate, uint64 maxRate, uint64 maxChangeRate)',
  'function getValidatorBasicInfo(address operatorAddress) view returns (uint256 createdTime, bool jailed, uint256 jailUntil)',
  'function getValidatorConsensusAddress(address operatorAddress) view returns (address)',
  'function getValidatorCreditContract(address operatorAddress) view returns (address)',
  'function getValidatorRewardRecord(address operatorAddress, uint256 index) view returns (uint256)',
  'function getValidatorTotalPooledBNBRecord(address operatorAddress, uint256 index) view returns (uint256)',
  'function minDelegationBNBChange() view returns (uint256)',
  'function unbondPeriod() view returns (uint256)',
  'function isPaused() view returns (bool)',
  'function delegate(address operatorAddress, bool delegateVotePower) payable',
  'function undelegate(address operatorAddress, uint256 shares)',
  'function claim(address operatorAddress, uint256 requestNumber)'
])
export const CREDIT_ABI = parseAbi([
  'function balanceOf(address account) view returns (uint256)',
  'function getPooledBNB(address account) view returns (uint256)',
  'function totalPooledBNB() view returns (uint256)',
  'function getSharesByPooledBNB(uint256 bnbAmount) view returns (uint256)',
  'function pendingUnbondRequest(address delegator) view returns (uint256)',
  'function unbondRequest(address delegator, uint256 index) view returns (uint256 shares, uint256 bnbAmount, uint256 unlockTime)'
])
export const VALIDATOR_SET_ABI = parseAbi(['function getValidators() view returns (address[])'])

const bnb = (wei: bigint) => trimAmount(formatUnits(wei, 18))
const chainOf = (mainnet: boolean) => (mainnet ? 56 : 97)
const sym = (mainnet: boolean) => (mainnet ? 'BNB' : 'tBNB')
const explorer = (mainnet: boolean) => (mainnet ? 'https://bscscan.com' : 'https://testnet.bscscan.com')
const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase()

type Call = { address: `0x${string}`; abi: any; functionName: string; args?: readonly unknown[] }
/** Many reads in a few Multicall3 calls; a failed read is undefined. */
async function many<T = any>(chainId: number, calls: Call[]): Promise<(T | undefined)[]> {
  if (!calls.length) return []
  const r = await client(chainId).multicall({ contracts: calls as any, allowFailure: true, multicallAddress: MULTICALL3, batchSize: 24_000 })
  return r.map((x) => (x.status === 'success' ? (x.result as T) : undefined))
}

/* ---------------- validators ---------------- */
export interface BnbValidator {
  operator: `0x${string}`
  credit: `0x${string}`
  name: string
  website?: string
  /** percent of the rewards the validator keeps */
  commission: number
  jailed: boolean
  /** in the set that produces blocks and earns rewards today */
  elected: boolean
  /** BNB in the validator's pool, wei as a decimal string (JSON-safe for the cache) */
  pooled: string
  /** yearly yield for delegators, a fraction: the last 7 days of reward records, already net of commission */
  apr?: number
  /** logo from BNB Chain's validator directory (logos.ts), added for the screen */
  image?: string
}

/** Yearly yield from daily reward / pooled-BNB records (StakeHub keeps both per UTC day). */
export function bnbApr(days: { reward?: bigint; pooled?: bigint }[]): number | undefined {
  const rates = days.filter((d) => d.reward !== undefined && d.pooled !== undefined && d.pooled > 0n).map((d) => Number((d.reward! * 10n ** 12n) / d.pooled!) / 1e12)
  if (!rates.length) return undefined
  return (rates.reduce((a, b) => a + b, 0) / rates.length) * 365
}

/**
 * All validators from StakeHub with their names, commissions, jail state, pooled BNB, whether they are in today's
 * elected set, and the yield of the last `days` full days. `now` fixes the day (tests).
 */
export async function loadBnbValidators(mainnet: boolean, now = Date.now(), days = 7): Promise<BnbValidator[]> {
  const chainId = chainOf(mainnet)
  const c = client(chainId)
  const [ops, credits] = (await c.readContract({ address: STAKE_HUB, abi: HUB_ABI, functionName: 'getValidators', args: [0n, 0n] })) as readonly [readonly `0x${string}`[], readonly `0x${string}`[], bigint]
  const elected = new Set(((await c.readContract({ address: BSC_VALIDATOR_SET, abi: VALIDATOR_SET_ABI, functionName: 'getValidators' })) as readonly string[]).map((a) => a.toLowerCase()))
  // records for day D cover the fees of day D-1 and may still change during day D: full days only
  const today = BigInt(Math.floor(now / 1000 / BNB_DAY))
  const idx = Array.from({ length: days }, (_, i) => today - 1n - BigInt(i))
  const per = 5 + 2 * days
  const calls: Call[] = ops.flatMap((op, i) => [
    { address: STAKE_HUB, abi: HUB_ABI, functionName: 'getValidatorDescription', args: [op] },
    { address: STAKE_HUB, abi: HUB_ABI, functionName: 'getValidatorCommission', args: [op] },
    { address: STAKE_HUB, abi: HUB_ABI, functionName: 'getValidatorBasicInfo', args: [op] },
    { address: STAKE_HUB, abi: HUB_ABI, functionName: 'getValidatorConsensusAddress', args: [op] },
    { address: credits[i], abi: CREDIT_ABI, functionName: 'totalPooledBNB' },
    ...idx.flatMap((d) => [
      { address: STAKE_HUB, abi: HUB_ABI, functionName: 'getValidatorRewardRecord', args: [op, d] },
      { address: STAKE_HUB, abi: HUB_ABI, functionName: 'getValidatorTotalPooledBNBRecord', args: [op, d] }
    ])
  ])
  const r = await many(chainId, calls)
  const text = (x: unknown, max: number) => (typeof x === 'string' && x.trim() ? x.trim().replace(/[\u0000-\u001f]/g, '').slice(0, max) : undefined)
  return ops.map((op, i) => {
    const o = i * per
    const desc = r[o] as { moniker: string; website: string } | undefined
    const com = r[o + 1] as readonly [bigint, bigint, bigint] | undefined
    const basic = r[o + 2] as readonly [bigint, boolean, bigint] | undefined
    const cons = r[o + 3] as string | undefined
    const pooled = (r[o + 4] as bigint | undefined) ?? 0n
    const recs = idx.map((_, j) => ({ reward: r[o + 5 + 2 * j] as bigint | undefined, pooled: r[o + 6 + 2 * j] as bigint | undefined }))
    const site = text(desc?.website, 120)
    return {
      operator: op,
      credit: credits[i],
      name: text(desc?.moniker, 40) || shortAddr(op),
      website: site && /^https:\/\/[^\s"'<>]+$/.test(site) ? site : undefined,
      commission: com ? Number(com[0]) / 100 : 0,
      jailed: !!basic?.[1],
      elected: !!cons && elected.has(cons.toLowerCase()),
      pooled: pooled.toString(),
      apr: bnbApr(recs)
    }
  })
}

export const bnbValidators = (ctx: StakeCtx) => cachedJson(ctx, `bnb:validators:${ctx.mainnet ? 'main' : 'test'}`, 30 * 60_000, () => loadBnbValidators(ctx.mainnet))

/**
 * The default validator: elected, not jailed, commission at most 10%, outside the largest third of the stake (spread
 * the stake), then the best yield.
 */
export function pickBnbValidator(list: BnbValidator[]): BnbValidator | undefined {
  const live = list.filter((v) => v.elected && !v.jailed)
  if (!live.length) return undefined
  const total = live.reduce((n, v) => n + BigInt(v.pooled), 0n)
  const bySize = [...live].sort((a, b) => (BigInt(b.pooled) > BigInt(a.pooled) ? 1 : -1))
  const big = new Set<string>()
  let sum = 0n
  for (const v of bySize) {
    if (sum * 3n > total) break
    big.add(v.operator)
    sum += BigInt(v.pooled)
  }
  const ok = live.filter((v) => v.commission <= 10 && !big.has(v.operator))
  const pool = ok.length ? ok : live
  return [...pool].sort((a, b) => (b.apr ?? 0) - (a.apr ?? 0) || a.commission - b.commission)[0]
}

/** Validators for the form: the ones that earn first (best yield first), then the rest; jailed ones are not offered. */
export function bnbValidatorViews(list: BnbValidator[], mainnet: boolean): ValidatorView[] {
  const pick = pickBnbValidator(list)?.operator
  return list
    .filter((v) => !v.jailed)
    .sort((a, b) => Number(b.elected) - Number(a.elected) || (b.apr ?? 0) - (a.apr ?? 0))
    .map((v) => ({
      id: v.operator,
      name: v.name,
      image: v.image,
      commission: v.commission,
      apr: v.elected ? v.apr : undefined,
      stake: `${Math.round(Number(formatUnits(BigInt(v.pooled), 18))).toLocaleString('en-US')} ${sym(mainnet)}`,
      meta: v.elected ? undefined : 'not in the active set, no rewards',
      pick: v.operator === pick
    }))
}

/* ---------------- the wallet's delegations ---------------- */
export interface BnbUnbond {
  shares: bigint
  bnbAmount: bigint
  /** unix seconds */
  unlockTime: bigint
}
export interface BnbDelegation {
  validator: BnbValidator
  shares: bigint
  /** BNB the shares are worth now, rewards included */
  pooled: bigint
  unbonds: BnbUnbond[]
}
export interface BnbState {
  balance: bigint
  delegations: BnbDelegation[]
  minDelegation: bigint
  /** seconds */
  unbondPeriod: bigint
  paused: boolean
  maxFeePerGas: bigint
}

export async function bnbState(mainnet: boolean, owner: `0x${string}`, validators: BnbValidator[]): Promise<BnbState> {
  const chainId = chainOf(mainnet)
  const c = client(chainId)
  const per = 3
  const [balance, head, fees] = await Promise.all([
    c.getBalance({ address: owner }),
    many(chainId, [
      { address: STAKE_HUB, abi: HUB_ABI, functionName: 'minDelegationBNBChange' },
      { address: STAKE_HUB, abi: HUB_ABI, functionName: 'unbondPeriod' },
      { address: STAKE_HUB, abi: HUB_ABI, functionName: 'isPaused' },
      ...validators.flatMap((v) => [
        { address: v.credit, abi: CREDIT_ABI, functionName: 'balanceOf', args: [owner] },
        { address: v.credit, abi: CREDIT_ABI, functionName: 'getPooledBNB', args: [owner] },
        { address: v.credit, abi: CREDIT_ABI, functionName: 'pendingUnbondRequest', args: [owner] }
      ])
    ]),
    c.estimateFeesPerGas().catch(() => ({ maxFeePerGas: 3n * 10n ** 9n }))
  ])
  const rows = validators.map((v, i) => ({ v, shares: (head[3 + i * per] as bigint | undefined) ?? 0n, pooled: (head[4 + i * per] as bigint | undefined) ?? 0n, pending: Number((head[5 + i * per] as bigint | undefined) ?? 0n) }))
  const mine = rows.filter((x) => x.shares > 0n || x.pending > 0)
  // unbonding requests of those validators, oldest first (at most 50 each are read)
  const reqCalls: Call[] = mine.flatMap((x) => Array.from({ length: Math.min(x.pending, 50) }, (_, j) => ({ address: x.v.credit, abi: CREDIT_ABI, functionName: 'unbondRequest', args: [owner, BigInt(j)] })))
  const reqs = await many<readonly [bigint, bigint, bigint]>(chainId, reqCalls)
  let k = 0
  const delegations = mine.map((x) => {
    const unbonds: BnbUnbond[] = []
    for (let j = 0; j < Math.min(x.pending, 50); j++) {
      const r = reqs[k++]
      if (r) unbonds.push({ shares: r[0], bnbAmount: r[1], unlockTime: r[2] })
    }
    return { validator: x.v, shares: x.shares, pooled: x.pooled, unbonds }
  })
  return { balance, delegations, minDelegation: (head[0] as bigint | undefined) ?? 10n ** 18n, unbondPeriod: (head[1] as bigint | undefined) ?? 604_800n, paused: !!head[2], maxFeePerGas: fees.maxFeePerGas ?? 3n * 10n ** 9n }
}

const daysText = (sec: bigint) => {
  const d = Number(sec) / 86_400
  return Number.isInteger(d) ? `${d} ${d === 1 ? 'day' : 'days'}` : `${Math.round(d * 10) / 10} days`
}

/** The screen from a read state (pure: tests feed it recorded and made-up states). */
export function bnbViewOf(st: BnbState, validators: BnbValidator[], mainnet: boolean, owner: string, now = Date.now()): StakeView {
  const s = sym(mainnet)
  const nowSec = BigInt(Math.floor(now / 1000))
  const wait = daysText(st.unbondPeriod)
  const positions: StakePositionView[] = []
  for (const d of st.delegations) {
    const v = d.validator
    if (d.shares > 0n)
      positions.push({
        id: 'del:' + v.operator,
        title: v.name,
        meta: [`fee ${v.commission}%`, v.elected && v.apr !== undefined ? `≈ ${pct(v.apr)}` : ''].filter(Boolean).join(', '),
        state: v.jailed ? { text: 'Jailed', tone: 'warn' } : v.elected ? { text: 'Active', tone: 'pos' } : { text: 'Not in set', tone: 'warn' },
        value: `${bnb(d.pooled)} ${s}`,
        image: v.image,
        actions: [
          {
            op: 'undelegate',
            label: 'Unstake',
            icon: 'x',
            args: { validator: v.operator },
            amount: { title: `Unstake from ${v.name}`, button: 'Continue', symbol: s, decimals: 18, max: formatUnits(d.pooled, 18), hints: [`${s} comes back in ${wait}: that is how long unstaking takes on BNB Chain. Rewards on this amount stop right away.`, 'Then claim it with the "Claim" button on this screen.'] }
          }
        ],
        hints: [
          'Rewards are added to the stake every day.',
          ...(v.jailed ? ['The validator is jailed: no rewards until it returns. You can unstake.'] : !v.elected ? ['The validator is not in the active set right now: no rewards.'] : [])
        ],
        link: `${explorer(mainnet)}/address/${v.operator}`
      })
    if (d.unbonds.length) {
      const ready = d.unbonds.filter((u) => u.unlockTime <= nowSec)
      const total = d.unbonds.reduce((n, u) => n + u.bnbAmount, 0n)
      const readySum = ready.reduce((n, u) => n + u.bnbAmount, 0n)
      const next = d.unbonds.find((u) => u.unlockTime > nowSec)
      positions.push({
        id: 'unb:' + v.operator,
        title: `Unstake from ${v.name}`,
        meta: ready.length ? `${bnb(readySum)} ${s} ready to claim` : next ? `ready ${untilText(Number(next.unlockTime) * 1000, now)}` : undefined,
        state: ready.length ? { text: 'Ready', tone: 'pos' } : { text: 'Pending', tone: 'warn' },
        value: `${bnb(total)} ${s}`,
        image: v.image,
        actions: ready.length ? [{ op: 'claim', label: `Claim ${bnb(readySum)} ${s}`, icon: 'receive', args: { validator: v.operator } }] : [],
        hints: d.unbonds.map((u) => `${bnb(u.bnbAmount)} ${s}: ${u.unlockTime <= nowSec ? 'ready to claim' : `can be claimed on ${whenText(Number(u.unlockTime) * 1000)}`}.`),
        link: `${explorer(mainnet)}/address/${v.credit}`
      })
    }
  }
  const staked = st.delegations.reduce((n, d) => n + d.pooled, 0n)
  const pick = pickBnbValidator(validators)
  const reserve = st.maxFeePerGas * DELEGATE_GAS_RESERVE
  const max = st.balance > reserve ? st.balance - reserve : 0n
  const notes: StakeView['notes'] = []
  if (st.paused) notes.push({ level: 'block', message: 'BNB Chain staking is paused by the system contract right now.' })
  const aprs = st.delegations.filter((d) => d.shares > 0n && d.validator.elected && d.validator.apr !== undefined)
  const avg = aprs.length ? aprs.reduce((n, d) => n + d.validator.apr! * Number(d.pooled), 0) / aprs.reduce((n, d) => n + Number(d.pooled), 0) : pick?.apr
  return {
    net: 'bnb',
    symbol: s,
    title: 'BNB staking',
    staked: formatUnits(staked, 18),
    sub: ['Delegation to a validator', avg !== undefined && avg > 0 ? `≈ ${pct(avg)} a year` : ''].filter(Boolean).join(', '),
    positions,
    notes,
    forms: st.paused
      ? []
      : [
          {
            op: 'delegate',
            title: `Stake ${s}`,
            button: 'Continue',
            symbol: s,
            decimals: 18,
            max: formatUnits(max, 18),
            min: bnb(st.minDelegation),
            balance: formatUnits(st.balance, 18),
            validators: true,
            hints: [
              `Minimum ${bnb(st.minDelegation)} ${s}. Rewards are added to the stake every day. The yield is based on the validator's rewards over 7 days, after its fee.`,
              `You can unstake at any time: ${s} comes back in ${wait}.`,
              'You keep your BNB Chain governance vote (govBNB).'
            ]
          }
        ],
    empty: `No stake yet. ${s} with a validator earns rewards every day, and unstaking takes ${wait}.`,
    explorer: `${explorer(mainnet)}/address/${owner}`
  }
}

export async function bnbView(ctx: StakeCtx): Promise<StakeView> {
  if (!ctx.evm) throw new Error('This wallet has no EVM address')
  const logos = bnbLogos(ctx)
  const validators = withBnbLogos(await bnbValidators(ctx), await logos)
  const st = await bnbState(ctx.mainnet, ctx.evm, validators)
  return bnbViewOf(st, validators, ctx.mainnet, ctx.evm)
}
export async function bnbValidatorList(ctx: StakeCtx): Promise<ValidatorView[]> {
  const logos = bnbLogos(ctx)
  return bnbValidatorViews(withBnbLogos(await bnbValidators(ctx), await logos), ctx.mainnet)
}

/* ---------------- operations ---------------- */
const isCredit = (c: EvmChange, credit: string) => c.token !== 'native' && same(c.token, credit)
const isGov = (c: EvmChange) => c.token !== 'native' && same(c.token, GOV_BNB)

/** StakeHub / StakeCredit custom errors (bsc-genesis-contract) in words, by selector. */
const BNB_ERRORS: Record<string, string> = {
  '0xdc6f0bdd': 'The amount is below the BNB Chain staking minimum',
  '0x64689203': 'The validator is jailed: it does not accept new delegations',
  '0x056e8811': 'There is no such validator on BNB Chain',
  '0x9811e0c7': 'The amount is too small to unstake',
  '0xf4d678b8': 'The stake is smaller than the amount to unstake',
  '0xad418937': 'There are no withdrawals from this validator',
  '0x0f363824': 'The withdrawal is not ready yet: the waiting period has not passed',
  '0x90b8ec18': 'BNB Chain sends the payout with a 5000 gas limit, and this address has code (a smart wallet or an EIP-7702 delegation): the payout will fail',
  '0x1785c681': 'BNB Chain staking is paused by the system contract right now',
  '0xb1d02c3d': 'This address is on the BNB Chain system contract blacklist'
}
/** The reason of a reverted simulation, when it is one of StakeHub's errors. */
export function explainBnbRevert(error?: string): string | undefined {
  const sel = error?.match(/0x[0-9a-fA-F]{8}/g)?.find((x) => BNB_ERRORS[x.toLowerCase()])
  return sel ? BNB_ERRORS[sel.toLowerCase()] : undefined
}

/**
 * The simulation must show what the wallet built: BNB out (delegate) or in (claim) in the exact amount, the
 * validator's pool shares and govBNB moving the expected way, nothing else.
 */
export function checkBnbSimulation(op: 'delegate' | 'undelegate' | 'claim', amount: bigint, credit: string, a: EvmAnalysis): Flag[] {
  if (a.error) {
    const why = explainBnbRevert(a.error)
    return why ? [{ level: 'block', code: 'bnb-revert', message: why }] : []
  }
  const bad = (what: string): Flag[] => [{ level: 'block', code: 'bnb-sim', message: `The simulation does not match what the wallet built: ${what}. Signing canceled` }]
  const others = a.changes.filter((c) => c.token !== 'native' && !isCredit(c, credit) && !isGov(c))
  if (others.length) return bad(`other tokens change (${others.map((c) => c.symbol).join(', ')})`)
  const n = a.changes.filter((c) => c.token === 'native').reduce((x, c) => x + c.delta, 0n)
  const sh = a.changes.filter((c) => isCredit(c, credit)).reduce((x, c) => x + c.delta, 0n)
  if (op === 'delegate') return n === -amount && sh >= 0n ? [] : bad('the wrong amount of BNB leaves the wallet')
  if (op === 'undelegate') return n === 0n && sh <= 0n ? [] : bad('the unstake moves BNB right away')
  return n === amount ? [] : bad('the wrong amount of BNB arrives')
}

function shown(a: EvmAnalysis, credit: string, name: string, s: string): NetStakePlan['changes'] {
  return a.changes.map((c) => {
    const amount = (c.delta > 0n ? '+' : '') + formatUnits(c.delta, c.decimals)
    if (c.token === 'native') return { symbol: s, amount }
    // shares and govBNB are not money the wallet spends: six decimals are enough to read them
    const short = (c.delta > 0n ? '+' : '-') + trimAmount(formatUnits(c.delta < 0n ? -c.delta : c.delta, c.decimals))
    if (isCredit(c, credit)) return { symbol: `share in ${name}`, amount: short }
    if (isGov(c)) return { symbol: 'govBNB', amount: short }
    return { symbol: c.symbol, amount }
  })
}

export async function bnbPlan(req: StakeRequest, ctx: StakeCtx, now = Date.now()): Promise<NetStakePlan> {
  const owner = ctx.evm
  if (!owner) throw new Error('This wallet has no EVM address')
  const mainnet = ctx.mainnet
  const chainId = chainOf(mainnet)
  const s = sym(mainnet)
  const c = client(chainId)
  const opArg = String(req.args.validator ?? '')
  if (!/^0x[0-9a-fA-F]{40}$/.test(opArg)) throw new Error('Invalid validator address')
  const operator = opArg as `0x${string}`
  // the validator is read fresh from the chain, never trusted from the form
  const [creditAddr, desc, com, basic, min, period, paused] = (await many(chainId, [
    { address: STAKE_HUB, abi: HUB_ABI, functionName: 'getValidatorCreditContract', args: [operator] },
    { address: STAKE_HUB, abi: HUB_ABI, functionName: 'getValidatorDescription', args: [operator] },
    { address: STAKE_HUB, abi: HUB_ABI, functionName: 'getValidatorCommission', args: [operator] },
    { address: STAKE_HUB, abi: HUB_ABI, functionName: 'getValidatorBasicInfo', args: [operator] },
    { address: STAKE_HUB, abi: HUB_ABI, functionName: 'minDelegationBNBChange' },
    { address: STAKE_HUB, abi: HUB_ABI, functionName: 'unbondPeriod' },
    { address: STAKE_HUB, abi: HUB_ABI, functionName: 'isPaused' }
  ])) as [`0x${string}` | undefined, { moniker: string } | undefined, readonly [bigint, bigint, bigint] | undefined, readonly [bigint, boolean, bigint] | undefined, bigint | undefined, bigint | undefined, boolean | undefined]
  if (!desc || !creditAddr || /^0x0{40}$/.test(creditAddr)) throw new Error('There is no such validator on BNB Chain')
  if (paused) throw new Error('BNB Chain staking is paused by the system contract right now')
  const name = (desc.moniker || '').trim().slice(0, 40) || shortAddr(operator)
  const commission = com ? Number(com[0]) / 100 : undefined
  const jailed = !!basic?.[1]
  const wait = daysText(period ?? 604_800n)
  const listed = (await bnbValidators(ctx).catch(() => [] as BnbValidator[])).find((v) => same(v.operator, operator))
  const base = { req, network: mainnet ? 'BNB Chain' : 'BNB Testnet', testnet: !mainnet, family: 'evm' as const, chainId, expiresAt: now + 90_000 }
  const credit = (fn: string, args: unknown[]) => c.readContract({ address: creditAddr, abi: CREDIT_ABI, functionName: fn as any, args: args as any })
  const finish = (t: EvmTx, an: EvmAnalysis, op: 'delegate' | 'undelegate' | 'claim', amount: bigint, p: { title: string; journalTitle: string; details: NetStakePlan['details']; notes: Flag[] }): NetStakePlan => {
    const flags = [...an.flags, ...checkBnbSimulation(op, amount, creditAddr, an), ...p.notes]
    const blocked = flags.some((f) => f.level === 'block')
    return { ...base, title: p.title, journalTitle: p.journalTitle, symbol: s, details: p.details, flags, changes: shown(an, creditAddr, name, s), fee: `up to ${bnb(an.feeWei)} ${s}`, sign: blocked ? undefined : { family: 'evm', tx: t, analysis: an } }
  }
  const tx = (data: `0x${string}`, value: bigint, expect: EvmChange[]): EvmTx => ({ chainId, from: owner, to: STAKE_HUB, value, data, expect })
  const vDetails = [
    { label: 'Validator', value: `${name} (${operator})` },
    ...(commission !== undefined ? [{ label: 'Validator fee', value: `${commission}% of rewards` }] : [])
  ]

  if (req.op === 'delegate') {
    const amount = parseUnits(String(req.args.amount ?? ''), 18)
    const minimum = min ?? 10n ** 18n
    if (amount < minimum) throw new Error(`BNB Chain staking minimum: ${bnb(minimum)} ${s}`)
    if (jailed) throw new Error('The validator is jailed: it does not accept new delegations')
    const t = tx(encodeFunctionData({ abi: HUB_ABI, functionName: 'delegate', args: [operator, false] }), amount, [{ token: 'native', symbol: s, decimals: 18, delta: -amount }])
    const an = await analyzeEvm(t)
    const notes: Flag[] = [
      { level: 'info', code: 'bnb-own', message: `${s} goes to the validator pool in the BNB Chain system contract (StakeHub). Only you can unstake it, at any time. Getting it back takes ${wait}` },
      { level: 'info', code: 'bnb-gov', message: 'With the stake you get govBNB, a vote in network governance. You keep it, and it is burned when you unstake' }
    ]
    if (listed && !listed.elected) notes.push({ level: 'warn', code: 'bnb-not-elected', message: 'The validator is not in the active set right now: no rewards until it gets in' })
    if (commission !== undefined && commission > 10) notes.push({ level: 'warn', code: 'commission', message: `High validator fee: ${commission}% of rewards` })
    return finish(t, an, 'delegate', amount, {
      title: `${s} staking`,
      journalTitle: `Stake ${bnb(amount)} ${s} to ${name}`,
      details: [...vDetails, ...(listed?.elected && listed.apr !== undefined ? [{ label: 'Yield', value: `≈ ${pct(listed.apr)} a year (over 7 days)` }] : []), { label: 'To stake', value: `${bnb(amount)} ${s}` }, { label: 'Unstake', value: `wait ${wait}` }],
      notes
    })
  }

  if (req.op === 'undelegate') {
    const [shares, pooled] = (await Promise.all([credit('balanceOf', [owner]), credit('getPooledBNB', [owner])])) as [bigint, bigint]
    if (shares <= 0n) throw new Error('You have no stake with this validator')
    const want = String(req.args.amount ?? '')
    const amount = parseUnits(want, 18)
    if (amount <= 0n) throw new Error('The amount must be greater than zero')
    if (amount > pooled) throw new Error(`Your stake with ${name} is ${bnb(pooled)} ${s}: less than the amount to unstake`)
    // the whole stake: all shares (converting the amount back would leave dust); otherwise the shares worth it
    const part = amount === pooled ? shares : ((await credit('getSharesByPooledBNB', [amount])) as bigint)
    if (part <= 0n || part > shares) throw new Error('The amount is too small to unstake')
    const t = tx(encodeFunctionData({ abi: HUB_ABI, functionName: 'undelegate', args: [operator, part] }), 0n, [{ token: creditAddr, symbol: 'stCredit', decimals: 18, delta: -part }])
    const an = await analyzeEvm(t)
    const unlock = new Date(now + Number(period ?? 604_800n) * 1000).getTime()
    return finish(t, an, 'undelegate', amount, {
      title: `Unstake ${s}`,
      journalTitle: `Unstake ${bnb(amount)} ${s} from ${name}`,
      details: [...vDetails, { label: 'You unstake', value: `≈ ${bnb(amount)} ${s}` }, { label: 'Can be claimed', value: `in ${wait}, around ${whenText(unlock)}` }],
      notes: [{ level: 'info', code: 'bnb-unbond', message: `Rewards on this amount stop right away. ${s} does not arrive now: in ${wait} a "Claim" button appears on the staking screen, and that is one more operation` }]
    })
  }

  if (req.op === 'claim') {
    const pending = Number((await credit('pendingUnbondRequest', [owner])) as bigint)
    if (!pending) throw new Error('There are no withdrawals from this validator')
    const reqs = (await many<readonly [bigint, bigint, bigint]>(chainId, Array.from({ length: Math.min(pending, 50) }, (_, j) => ({ address: creditAddr, abi: CREDIT_ABI, functionName: 'unbondRequest', args: [owner, BigInt(j)] })))).filter(Boolean) as (readonly [bigint, bigint, bigint])[]
    const nowSec = BigInt(Math.floor(now / 1000))
    // claim(…, 0) pays the unlocked requests from the front of the queue and stops at the first locked one
    let total = 0n
    let n = 0
    for (const r of reqs) {
      if (r[2] > nowSec) break
      total += r[1]
      n++
    }
    if (!n) throw new Error(`The withdrawal is not ready yet: ${s} can be claimed on ${whenText(Number(reqs[0]?.[2] ?? 0n) * 1000)}`)
    const t = tx(encodeFunctionData({ abi: HUB_ABI, functionName: 'claim', args: [operator, BigInt(n)] }), 0n, [{ token: 'native', symbol: s, decimals: 18, delta: total }])
    const an = await analyzeEvm(t)
    return finish(t, an, 'claim', total, {
      title: `Claim ${s}`,
      journalTitle: `Claim ${bnb(total)} ${s} from ${name}`,
      details: [...vDetails, { label: 'You get', value: `${bnb(total)} ${s}` }, { label: 'Withdrawals', value: String(n) }],
      notes: []
    })
  }
  throw new Error('Unknown BNB staking operation')
}
