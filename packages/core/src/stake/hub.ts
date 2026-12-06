// One entry for both apps into staking outside Solana: the screen of a network, its validators, the plan of one
// operation, and signing + broadcasting a plan with the network's own key. The apps add their key rules (password,
// fingerprint), the preview window and the history; they never build or change a transaction themselves.
import { signAndSendEvm, waitEvm } from '../evm/ops'
import type { ExtraStatusArgs } from '../multi'
import { tronExplorer } from '../tron'
import { tonBroadcast, tonExplorer, tonStatus } from '../ton'
import { tonSign } from '../ton/wallet'
import { tronBroadcastStake, tronIncluded, tronSignStake } from '../tron/stake'
import { bnbPlan, bnbValidatorList, bnbView } from './bnb'
import { lidoPlan, lidoView } from './lido'
import { trxPlan, trxValidators, trxView } from './trx'
import { tonStakePlan, tonStakeView } from './ton'
import type { NetStake, NetStakePlan, StakeCtx, StakeRequest, StakeView, ValidatorView } from './view'

export async function stakeView(net: NetStake, ctx: StakeCtx): Promise<StakeView> {
  if (net === 'eth') return lidoView(ctx)
  if (net === 'bnb') return bnbView(ctx)
  if (net === 'trx') return trxView(ctx)
  if (net === 'ton') return tonStakeView(ctx)
  throw new Error('Staking on this network is not ready yet')
}

export async function stakeValidators(net: NetStake, ctx: StakeCtx): Promise<ValidatorView[]> {
  if (net === 'bnb') return bnbValidatorList(ctx)
  if (net === 'trx') return trxValidators(ctx)
  throw new Error(net === 'eth' ? 'Lido does not need a validator choice' : net === 'ton' ? 'Tonstakers does not need a validator choice' : 'Staking on this network is not ready yet')
}

/** Builds and checks one operation. A plan without `sign` is blocked: its flags say why. */
export async function planNetStake(req: StakeRequest, ctx: StakeCtx): Promise<NetStakePlan> {
  if (req.net === 'eth') return lidoPlan(req, ctx)
  if (req.net === 'bnb') return bnbPlan(req, ctx)
  if (req.net === 'trx') return trxPlan(req, ctx)
  if (req.net === 'ton') return tonStakePlan(req, ctx)
  throw new Error('Staking on this network is not ready yet')
}

/** What a sent step needs to be followed: its network, its hash and, for Tron and TON, the status check. */
export interface StakeSent {
  family: 'evm' | 'tron' | 'ton'
  chainId?: number
  hash: string
  testnet: boolean
  check?: ExtraStatusArgs
}
export interface StakeKeys {
  evm?: Uint8Array
  tron?: Uint8Array
  ton?: Uint8Array
}

/**
 * Signs the plan's transaction with the network key and sends it. EVM: a lost answer is EvmSendUnknownError with
 * the hash (the transaction may land, the apps record it).
 */
export async function sendNetStake(plan: NetStakePlan, keys: StakeKeys): Promise<{ hash: string; explorer?: string; check?: ExtraStatusArgs; sent: StakeSent }> {
  const s = plan.sign
  if (!s) throw new Error('The operation is blocked')
  if (s.family === 'tron') {
    if (!keys.tron?.length) throw new Error('No Tron key')
    const net = { testnet: plan.testnet }
    const { signature } = tronSignStake(keys.tron, s.prepared)
    const hash = await tronBroadcastStake(net, s.prepared, signature)
    const check: ExtraStatusArgs = { hash, from: s.prepared.from, expiration: s.prepared.expiration }
    return { hash, explorer: tronExplorer(net, hash), check, sent: { family: 'tron', hash, testnet: plan.testnet, check } }
  }
  if (s.family === 'ton') {
    if (!keys.ton?.length) throw new Error('No TON key')
    const net = { testnet: plan.testnet }
    // tonSign rebuilds the message from the plan's fields with the wallet's own builders, and checks the key
    const { boc } = tonSign(keys.ton, s.prepared)
    const hash = await tonBroadcast(net, boc)
    const check: ExtraStatusArgs = { hash, from: s.prepared.from, seqno: s.prepared.seqno, validUntil: s.prepared.validUntil }
    return { hash, explorer: tonExplorer(net, hash), check, sent: { family: 'ton', hash, testnet: plan.testnet, check } }
  }
  if (!keys.evm?.length) throw new Error('No EVM key')
  const hash = await signAndSendEvm(keys.evm, s.tx, s.analysis)
  return { hash, sent: { family: 'evm', chainId: s.tx.chainId, hash, testnet: plan.testnet } }
}

/** Waits until a sent step is in a block; 'failed' when it did not go through. */
export async function waitStakeSent(x: StakeSent, o: { sleep?: (ms: number) => Promise<void>; rounds?: number } = {}): Promise<'confirmed' | 'failed'> {
  if (x.family === 'evm') return waitEvm(x.chainId!, x.hash as `0x${string}`)
  const sleep = o.sleep || ((ms: number) => new Promise((r) => setTimeout(r, ms)))
  for (let i = 0; i < (o.rounds ?? 60); i++) {
    const st =
      x.family === 'tron'
        ? await tronIncluded({ testnet: x.testnet }, x.hash, x.check?.expiration).catch(() => 'pending' as const)
        : await tonStatus({ testnet: x.testnet }, x.check!.from, x.hash, x.check?.seqno !== undefined && x.check.validUntil !== undefined ? { seqno: x.check.seqno, validUntil: x.check.validUntil } : undefined).catch(() => 'pending' as const)
    if (st !== 'pending') return st
    await sleep(4000)
  }
  throw new Error('The network is taking long to confirm the first step: check the history and start the second step later')
}
