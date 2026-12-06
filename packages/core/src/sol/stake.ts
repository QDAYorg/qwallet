// Native SOL staking: the wallet's stake accounts, the validator list, and the transactions that stake (create a
// stake account from the wallet's address and a seed, then delegate), unstake (deactivate) and withdraw. Each
// transaction has the wallet as its only signer, so it goes through the same preview and signing as a transfer.
import { sha256 } from '@noble/hashes/sha2.js'
import { concat, fromB64, toB64, utf8 } from '../bytes'
import { getJson, type Rpc } from '../rpc'
import { explainSimError } from './analyze'
import { SYSTEM_PROGRAM, b58, compileMessage, ix, pk, readU64, serializeTransaction, type Bytes, type Instruction } from './tx'

export const STAKE_PROGRAM = 'Stake11111111111111111111111111111111111111'
export const VOTE_PROGRAM = 'Vote111111111111111111111111111111111111111'
/** No longer read by the stake program, but DelegateStake still expects it in its account list. */
export const STAKE_CONFIG = 'StakeConfig11111111111111111111111111111111'
export const SYSVAR_CLOCK = 'SysvarC1ock11111111111111111111111111111111'
export const SYSVAR_RENT = 'SysvarRent111111111111111111111111111111111'
export const SYSVAR_STAKE_HISTORY = 'SysvarStakeHistory1111111111111111111111111'
/** Size of a stake account (StakeStateV2). */
export const STAKE_SPACE = 200
/** Byte offset of the withdraw authority in a stake account: the filter that finds a wallet's stake. */
export const WITHDRAWER_OFFSET = 44
const U64_MAX = 0xffffffffffffffffn

const u32 = (n: number) => {
  const b = new Uint8Array(4)
  new DataView(b.buffer).setUint32(0, n, true)
  return b
}
const u64 = (n: bigint) => {
  const b = new Uint8Array(8)
  new DataView(b.buffer).setBigUint64(0, n, true)
  return b
}

/** Address of an account made with SystemProgram.CreateAccountWithSeed: sha256(base | seed | owner). */
export function createWithSeed(base: string, seed: string, owner: string): string {
  const s = utf8(seed)
  if (s.length > 32) throw new Error('seed longer than 32 bytes')
  return b58.encode(sha256(concat(pk(base), s, pk(owner))))
}

/* ---------------- instructions (bincode: u32 tag, then fields little-endian) ---------------- */
export const stakeIx = {
  /** System 3: funds and allocates `to` = createWithSeed(base, seed, owner). With base = from, one signer is enough. */
  createAccountWithSeed: (from: string, to: string, base: string, seed: string, lamports: bigint, space: number, owner: string): Instruction => {
    const s = utf8(seed)
    return {
      programId: SYSTEM_PROGRAM,
      keys: [{ pubkey: from, isSigner: true, isWritable: true }, { pubkey: to, isSigner: false, isWritable: true }, ...(base !== from ? [{ pubkey: base, isSigner: true, isWritable: false }] : [])],
      data: concat(u32(3), pk(base), u64(BigInt(s.length)), s, u64(lamports), u64(BigInt(space)), pk(owner))
    }
  },
  /** Stake 0: Initialize(authorized { staker, withdrawer }, lockup none). */
  initialize: (stake: string, staker: string, withdrawer: string): Instruction => ({
    programId: STAKE_PROGRAM,
    keys: [{ pubkey: stake, isSigner: false, isWritable: true }, { pubkey: SYSVAR_RENT, isSigner: false, isWritable: false }],
    data: concat(u32(0), pk(staker), pk(withdrawer), new Uint8Array(48))
  }),
  /** Stake 2: DelegateStake to a vote account; signed by the stake authority. */
  delegate: (stake: string, vote: string, staker: string): Instruction => ({
    programId: STAKE_PROGRAM,
    keys: [
      { pubkey: stake, isSigner: false, isWritable: true },
      { pubkey: vote, isSigner: false, isWritable: false },
      { pubkey: SYSVAR_CLOCK, isSigner: false, isWritable: false },
      { pubkey: SYSVAR_STAKE_HISTORY, isSigner: false, isWritable: false },
      { pubkey: STAKE_CONFIG, isSigner: false, isWritable: false },
      { pubkey: staker, isSigner: true, isWritable: false }
    ],
    data: u32(2)
  }),
  /** Stake 4: Withdraw lamports to `to`; signed by the withdraw authority. */
  withdraw: (stake: string, to: string, withdrawer: string, lamports: bigint): Instruction => ({
    programId: STAKE_PROGRAM,
    keys: [
      { pubkey: stake, isSigner: false, isWritable: true },
      { pubkey: to, isSigner: false, isWritable: true },
      { pubkey: SYSVAR_CLOCK, isSigner: false, isWritable: false },
      { pubkey: SYSVAR_STAKE_HISTORY, isSigner: false, isWritable: false },
      { pubkey: withdrawer, isSigner: true, isWritable: false }
    ],
    data: concat(u32(4), u64(lamports))
  }),
  /** Stake 5: Deactivate; signed by the stake authority. The stake cools down until the end of the epoch. */
  deactivate: (stake: string, staker: string): Instruction => ({
    programId: STAKE_PROGRAM,
    keys: [
      { pubkey: stake, isSigner: false, isWritable: true },
      { pubkey: SYSVAR_CLOCK, isSigner: false, isWritable: false },
      { pubkey: staker, isSigner: true, isWritable: false }
    ],
    data: u32(5)
  })
}

/* ---------------- stake accounts ---------------- */
export type StakeState = 'activating' | 'active' | 'deactivating' | 'inactive'
export interface StakeAccount {
  address: string
  lamports: bigint
  rentReserve: bigint
  staker: string
  withdrawer: string
  /** lockup in force: the custodian must sign a withdrawal until then */
  lockedUntil?: { unixTimestamp: bigint; epoch: bigint }
  voter?: string
  /** delegated amount (0 for an account that was never delegated) */
  stake: bigint
  activationEpoch?: bigint
  deactivationEpoch?: bigint
  state: StakeState
}

/**
 * State by epochs: delegated this epoch → activating; deactivated this epoch → deactivating; deactivated earlier, or
 * in the same epoch it was delegated, or never delegated → inactive (withdrawable). Warmup limits are ignored: with
 * today's total stake they hold nothing back beyond one epoch.
 */
export function stakeState(activation: bigint | undefined, deactivation: bigint | undefined, epoch: bigint): StakeState {
  if (activation === undefined || deactivation === undefined) return 'inactive'
  if (deactivation !== U64_MAX) {
    if (deactivation === activation) return 'inactive'
    return deactivation >= epoch ? 'deactivating' : 'inactive'
  }
  if (activation === U64_MAX) return 'active' // bootstrap stake
  return activation >= epoch ? 'activating' : 'active'
}

/** Parses a stake account (StakeStateV2); null for anything else. */
export function parseStakeAccount(address: string, lamports: bigint, data: Bytes, epoch: bigint, nowSec = BigInt(Math.floor(Date.now() / 1000))): StakeAccount | null {
  if (data.length < STAKE_SPACE) return null
  const dv = new DataView(data.buffer, data.byteOffset, data.byteLength)
  const tag = dv.getUint32(0, true)
  if (tag !== 1 && tag !== 2) return null
  const key = (o: number) => b58.encode(data.slice(o, o + 32))
  const lockTs = dv.getBigInt64(76, true)
  const lockEpoch = readU64(data, 84)
  const custodian = data.slice(92, 124)
  const locked = custodian.some((x) => x !== 0) && (lockTs > nowSec || lockEpoch > epoch)
  const out: StakeAccount = {
    address,
    lamports,
    rentReserve: readU64(data, 4),
    staker: key(12),
    withdrawer: key(44),
    lockedUntil: locked ? { unixTimestamp: lockTs, epoch: lockEpoch } : undefined,
    stake: 0n,
    state: 'inactive'
  }
  if (tag === 2) {
    out.voter = key(124)
    out.stake = readU64(data, 156)
    out.activationEpoch = readU64(data, 164)
    out.deactivationEpoch = readU64(data, 172)
    out.state = stakeState(out.activationEpoch, out.deactivationEpoch, epoch)
  }
  return out
}

/** How many "stake:N" addresses the fallback checks: Solflare, the CLI and this wallet number their accounts so. */
export const SEED_SCAN = 40

/**
 * Stake accounts whose withdraw authority is `owner` (the money is the wallet's): getProgramAccounts with a memcmp on
 * the withdrawer. Public nodes that refuse indexed requests (publicnode) get the "stake:N" addresses checked instead;
 * `partial` then says accounts made elsewhere with random addresses (Phantom) may be missing.
 */
export async function listStakeAccounts(rpc: Rpc, owner: string): Promise<{ epoch: bigint; accounts: StakeAccount[]; partial: boolean }> {
  const epochP = rpc<any>('getEpochInfo', [{ commitment: 'confirmed' }])
  let partial = false
  let rows: { pubkey: string; account: any }[]
  try {
    rows = (await rpc<any[]>('getProgramAccounts', [STAKE_PROGRAM, { encoding: 'base64', commitment: 'confirmed', filters: [{ dataSize: STAKE_SPACE }, { memcmp: { offset: WITHDRAWER_OFFSET, bytes: owner } }] }])) || []
  } catch {
    partial = true
    const addrs = Array.from({ length: SEED_SCAN }, (_, i) => createWithSeed(owner, `stake:${i}`, STAKE_PROGRAM))
    const r = (await rpc<any>('getMultipleAccounts', [addrs, { encoding: 'base64', commitment: 'confirmed' }])).value as any[]
    rows = r.map((account, i) => ({ pubkey: addrs[i], account })).filter((x) => x.account?.owner === STAKE_PROGRAM)
  }
  const epoch = BigInt((await epochP)?.epoch ?? 0)
  const accounts = rows
    .map((x) => parseStakeAccount(String(x.pubkey), BigInt(x.account?.lamports ?? 0), fromB64(x.account?.data?.[0] ?? ''), epoch))
    .filter((x): x is StakeAccount => !!x && x.withdrawer === owner)
  const order: Record<StakeState, number> = { active: 0, activating: 1, deactivating: 2, inactive: 3 }
  accounts.sort((a, b) => order[a.state] - order[b.state] || (b.lamports > a.lamports ? 1 : b.lamports < a.lamports ? -1 : 0))
  return { epoch, accounts, partial }
}

/* ---------------- validators ---------------- */
export interface Validator {
  vote: string
  node: string
  /** percent of the rewards the validator keeps */
  commission: number
  activatedStake: bigint
  delinquent: boolean
  /** credits earned in the last full epoch: how well it votes */
  credits: number
  /** among the largest validators holding a third of all stake: staking there concentrates the network */
  superminority: boolean
  name?: string
  image?: string
  website?: string
  /** expected yearly yield as a fraction (0.068 = 6.8%), approximate */
  apy?: number
  /** Stakewiz score, 0–100 */
  score?: number
}

/** Validators from the node itself (getVoteAccounts): always available, no names. */
export async function rpcValidators(rpc: Rpc): Promise<Validator[]> {
  const r = await rpc<any>('getVoteAccounts', [{ commitment: 'confirmed', keepUnstakedDelinquents: false }])
  const row = (v: any, delinquent: boolean): Validator => {
    const ec: any[] = v.epochCredits || []
    const last = ec.length >= 2 ? ec[ec.length - 2] : ec[ec.length - 1]
    return { vote: String(v.votePubkey), node: String(v.nodePubkey), commission: Number(v.commission) || 0, activatedStake: BigInt(v.activatedStake || 0), delinquent, credits: last ? Number(last[1]) - Number(last[2]) : 0, superminority: false }
  }
  const list = [...(r?.current || []).map((v: any) => row(v, false)), ...(r?.delinquent || []).map((v: any) => row(v, true))]
  markSuperminority(list)
  return list
}

function markSuperminority(list: Validator[]) {
  const total = list.reduce((n, v) => n + v.activatedStake, 0n)
  let sum = 0n
  for (const v of [...list].sort((a, b) => (b.activatedStake > a.activatedStake ? 1 : b.activatedStake < a.activatedStake ? -1 : 0))) {
    if (sum * 3n > total) break
    v.superminority = true
    sum += v.activatedStake
  }
}

/** Names, logos, yield and score per vote account from Stakewiz (public, no key, mainnet only). */
export interface ValidatorInfo {
  name?: string
  image?: string
  website?: string
  apy?: number
  score?: number
  superminority?: boolean
  delinquent?: boolean
}
export const STAKEWIZ_URL = 'https://api.stakewiz.com/validators'
export function parseStakewiz(json: unknown): Map<string, ValidatorInfo> {
  const out = new Map<string, ValidatorInfo>()
  if (!Array.isArray(json)) return out
  const text = (x: unknown, max: number) => (typeof x === 'string' && x.trim() ? x.trim().slice(0, max) : undefined)
  const url = (x: unknown) => (typeof x === 'string' && /^https:\/\/[^\s"'<>]+$/.test(x) ? x : undefined)
  for (const v of json) {
    const vote = typeof v?.vote_identity === 'string' ? v.vote_identity : ''
    if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(vote)) continue
    const apy = Number(v.total_apy ?? v.apy_estimate ?? v.staking_apy)
    const score = Number(v.wiz_score)
    out.set(vote, {
      name: text(v.name, 48),
      image: url(v.image),
      website: url(v.website),
      apy: Number.isFinite(apy) && apy > 0 && apy < 50 ? apy / 100 : undefined,
      score: Number.isFinite(score) ? score : undefined,
      superminority: v.above_halt_line === true ? true : undefined,
      delinquent: v.delinquent === true ? true : undefined
    })
  }
  return out
}
export async function stakewizInfo(): Promise<Map<string, ValidatorInfo>> {
  return parseStakewiz(await getJson(STAKEWIZ_URL, { timeoutMs: 30_000, retries: 1 }))
}

/** The node's list with names and yields where known; the base yield fills in a rough APY for the others. */
export function mergeValidators(list: Validator[], info?: Map<string, ValidatorInfo>, baseApy?: number): Validator[] {
  return list.map((v) => {
    const i = info?.get(v.vote)
    const apy = i?.apy ?? (baseApy !== undefined && !v.delinquent ? baseApy * (1 - v.commission / 100) : undefined)
    return { ...v, name: i?.name, image: i?.image, website: i?.website, apy, score: i?.score, superminority: v.superminority || !!i?.superminority, delinquent: v.delinquent || !!i?.delinquent }
  })
}

/** Yearly staking yield before commission: validator inflation over the share of SOL that is staked. */
export async function baseStakingApy(rpc: Rpc, list: Validator[]): Promise<number | undefined> {
  // getSupply is an indexed request: public nodes like publicnode refuse it, and then there is no estimate
  const [infl, supply] = await Promise.all([rpc<any>('getInflationRate', []).catch(() => null), rpc<any>('getSupply', [{ commitment: 'confirmed', excludeNonCirculatingAccountsList: true }]).catch(() => null)])
  const staked = Number(list.reduce((n, v) => n + v.activatedStake, 0n))
  const total = Number(supply?.value?.total ?? 0)
  const rate = Number(infl?.validator)
  if (!(staked > 0 && total > 0 && rate > 0)) return undefined
  const apr = rate / (staked / total)
  return Math.pow(1 + apr / 182, 182) - 1 // rewards are paid every epoch (~2 days) and compound
}

/**
 * Validators that are voting, with names and yields where known: best Stakewiz score first, then by stake.
 * `info` comes from stakewizInfo (mainnet; the app caches it, the list is large).
 */
export async function loadValidators(rpc: Rpc, info?: Map<string, ValidatorInfo>, o: { estimate?: boolean } = {}): Promise<Validator[]> {
  const list = await rpcValidators(rpc)
  // test networks have their own inflation and stake: a yield estimate there would only mislead
  const base = o.estimate === false ? undefined : await baseStakingApy(rpc, list).catch(() => undefined)
  const byStake = (a: Validator, b: Validator) => (b.activatedStake > a.activatedStake ? 1 : b.activatedStake < a.activatedStake ? -1 : 0)
  return mergeValidators(list, info, base)
    .filter((v) => !v.delinquent)
    .sort((a, b) => (b.score ?? -1) - (a.score ?? -1) || byStake(a, b))
}

/**
 * The default validator: votes well, not delinquent, outside the superminority, commission at most 5%, with a solid
 * amount of stake. With Stakewiz scores the best score wins; without them, the lowest commission, then the best votes.
 */
export function pickValidator(list: Validator[]): Validator | undefined {
  const live = list.filter((v) => !v.delinquent && v.activatedStake > 0n)
  if (!live.length) return undefined
  const maxCredits = Math.max(...live.map((v) => v.credits))
  const stakes = live.map((v) => v.activatedStake).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
  const median = stakes[Math.floor(stakes.length / 2)]
  const ok = live.filter((v) => !v.superminority && v.commission <= 5 && v.activatedStake >= median && (!maxCredits || v.credits >= maxCredits * 0.97))
  const pool = ok.length ? ok : live.filter((v) => v.commission <= 10)
  const byStake = (a: Validator, b: Validator) => (b.activatedStake > a.activatedStake ? 1 : b.activatedStake < a.activatedStake ? -1 : 0)
  const scored = pool.filter((v) => v.score !== undefined)
  if (scored.length) return scored.sort((a, b) => b.score! - a.score! || a.commission - b.commission || byStake(a, b))[0]
  return (pool.length ? pool : live).sort((a, b) => a.commission - b.commission || b.credits - a.credits || byStake(a, b))[0]
}

/* ---------------- transactions ---------------- */
export interface BuiltStakeOp {
  message: Bytes
  lastValidBlockHeight: number
  /** the stake account the operation creates or touches */
  stakeAccount: string
  /** lamports moved: into the new stake account (stake) or out of it (withdraw); 0 for deactivate */
  lamports: bigint
}

/** Compute limit from a simulation, the priority price if asked, the final message. */
async function finish(rpc: Rpc, owner: string, body: Instruction[], priority: boolean): Promise<{ message: Bytes; lastValidBlockHeight: number }> {
  const bh = (await rpc<any>('getLatestBlockhash', [{ commitment: 'confirmed' }])).value
  const first = (await rpc<any>('simulateTransaction', [toB64(serializeTransaction([new Uint8Array(64)], compileMessage(owner, body, bh.blockhash))), { encoding: 'base64', sigVerify: false, replaceRecentBlockhash: false, commitment: 'confirmed' }])).value
  if (first?.err) throw new Error(explainStakeError(first.err, first.logs || []))
  const units = Math.min(1_400_000, Math.ceil((first?.unitsConsumed || 20_000) * 1.2) + 1000)
  let price = 0n
  if (priority) {
    const fees = ((await rpc<any[]>('getRecentPrioritizationFees', [[owner]]).catch(() => [])) || []).map((f) => Number(f.prioritizationFee)).filter((x) => x > 0).sort((a, b) => a - b)
    if (fees.length) price = BigInt(Math.min(2_000_000, fees[Math.floor(fees.length * 0.75)]))
  }
  return { message: compileMessage(owner, [ix.computeUnitLimit(units), ...(price ? [ix.computeUnitPrice(price)] : []), ...body], bh.blockhash), lastValidBlockHeight: bh.lastValidBlockHeight }
}

export function explainStakeError(err: unknown, logs: string[] = []): string {
  const log = logs.join('\n')
  if (/insufficient delegation|InsufficientDelegation/i.test(log + JSON.stringify(err))) return 'The amount is below the staking minimum on this network'
  if (/already in use/i.test(log)) return 'The new stake account address is already taken. Try again'
  if (/lockup/i.test(log)) return 'The stake is locked (lockup) and cannot be withdrawn yet'
  if (/too many|cooldown|merge/i.test(log) && /deactivat/i.test(log)) return 'The stake is still cooling down: you can withdraw it after the epoch ends'
  return explainSimError(err, logs)
}

/** Seeds Solflare and the Solana CLI use: "stake:0", "stake:1"…; the first one with no account is taken. */
async function freeSeed(rpc: Rpc, owner: string): Promise<{ seed: string; address: string }> {
  for (let start = 0; start < 100; start += 20) {
    const seeds = Array.from({ length: 20 }, (_, i) => `stake:${start + i}`)
    const addrs = seeds.map((s) => createWithSeed(owner, s, STAKE_PROGRAM))
    const r = (await rpc<any>('getMultipleAccounts', [addrs, { encoding: 'base64', commitment: 'confirmed', dataSlice: { offset: 0, length: 0 } }])).value as any[]
    const i = r.findIndex((x) => !x)
    if (i >= 0) return { seed: seeds[i], address: addrs[i] }
  }
  throw new Error('Could not find a free address for the stake account')
}

/** Creates a stake account funded with `amount` (plus its rent reserve) and delegates it to `vote`. */
export async function buildStake(rpc: Rpc, o: { owner: string; vote: string; amount: bigint; priority: boolean }): Promise<BuiltStakeOp & { rentReserve: bigint; minimum: bigint }> {
  if (o.amount <= 0n) throw new Error('The amount must be more than zero')
  const [rentRaw, minRaw, bal, voteAcc] = await Promise.all([
    rpc<number>('getMinimumBalanceForRentExemption', [STAKE_SPACE, { commitment: 'confirmed' }]),
    rpc<any>('getStakeMinimumDelegation', [{ commitment: 'confirmed' }]).catch(() => null),
    rpc<any>('getBalance', [o.owner, { commitment: 'confirmed' }]),
    rpc<any>('getAccountInfo', [o.vote, { encoding: 'base64', commitment: 'confirmed', dataSlice: { offset: 0, length: 0 } }])
  ])
  if (voteAcc?.value?.owner !== VOTE_PROGRAM) throw new Error('Not a validator: this address has no vote account')
  const rentReserve = BigInt(rentRaw)
  const minimum = BigInt(minRaw?.value ?? 1)
  if (o.amount < minimum) throw new Error(`The staking minimum on this network is ${Number(minimum) / 1e9} SOL`)
  const lamports = o.amount + rentReserve
  if (BigInt(bal?.value ?? 0) < lamports + 10_000n) throw new Error(`Not enough SOL: besides the amount, you need ${Number(rentReserve) / 1e9} SOL for the stake account reserve, plus the fee`)
  const { seed, address } = await freeSeed(rpc, o.owner)
  const body = [stakeIx.createAccountWithSeed(o.owner, address, o.owner, seed, lamports, STAKE_SPACE, STAKE_PROGRAM), stakeIx.initialize(address, o.owner, o.owner), stakeIx.delegate(address, o.vote, o.owner)]
  return { ...(await finish(rpc, o.owner, body, o.priority)), stakeAccount: address, lamports, rentReserve, minimum }
}

async function ownStake(rpc: Rpc, owner: string, stake: string): Promise<StakeAccount> {
  const [acc, info] = await Promise.all([rpc<any>('getAccountInfo', [stake, { encoding: 'base64', commitment: 'confirmed' }]), rpc<any>('getEpochInfo', [{ commitment: 'confirmed' }])])
  const v = acc?.value
  if (!v || v.owner !== STAKE_PROGRAM) throw new Error('Stake account not found')
  const a = parseStakeAccount(stake, BigInt(v.lamports), fromB64(v.data[0]), BigInt(info?.epoch ?? 0))
  if (!a) throw new Error('Not a stake account')
  if (a.withdrawer !== owner) throw new Error('Another wallet withdraws from this stake account')
  return a
}

/** Unstake: deactivates the stake; the SOL can be withdrawn once the epoch ends. */
export async function buildDeactivate(rpc: Rpc, o: { owner: string; stake: string; priority: boolean }): Promise<BuiltStakeOp> {
  const a = await ownStake(rpc, o.owner, o.stake)
  if (a.staker !== o.owner) throw new Error('Another address manages this stake: it cannot be unstaked from here')
  if (a.state === 'inactive' || a.state === 'deactivating') throw new Error('The stake is already unstaked')
  return { ...(await finish(rpc, o.owner, [stakeIx.deactivate(o.stake, o.owner)], o.priority)), stakeAccount: o.stake, lamports: 0n }
}

/** Withdraws everything from an inactive stake account back to the wallet; the account closes. */
export async function buildWithdraw(rpc: Rpc, o: { owner: string; stake: string; priority: boolean }): Promise<BuiltStakeOp> {
  const a = await ownStake(rpc, o.owner, o.stake)
  if (a.state !== 'inactive') throw new Error(a.state === 'deactivating' ? 'The stake is still cooling down: you can withdraw it after the epoch ends' : 'Unstake first, then withdraw after the epoch ends')
  if (a.lockedUntil) throw new Error('The stake is locked (lockup) and cannot be withdrawn yet')
  return { ...(await finish(rpc, o.owner, [stakeIx.withdraw(o.stake, o.owner, o.owner, a.lamports)], o.priority)), stakeAccount: o.stake, lamports: a.lamports }
}

export const STAKE_STATE_LABEL: Record<StakeState, string> = { activating: 'Activating', active: 'Active', deactivating: 'Unstaking', inactive: 'Not staked' }
