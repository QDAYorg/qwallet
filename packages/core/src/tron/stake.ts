// Tron Stake 2.0 transactions: freeze TRX for energy or bandwidth, unfreeze (the TRX come back after the network's
// waiting period, 14 days on mainnet), withdraw expired unfreezes, vote for super representatives, withdraw the
// voting rewards. As with transfers the wallet builds raw_data itself (proto.ts); the node is asked to build the same
// operation only to run its own validation (the actuator's checks), and its answer must describe the same contract.
// Signing re-decodes the bytes and checks them against the operation the person confirmed.
import { secp256k1 } from '@noble/curves/secp256k1.js'
import { sha256 } from '@noble/hashes/sha2.js'
import { fromHex, toHex } from '../bytes'
import { tronAddressFromPublicKey } from './address'
import { decodeTronRaw, encodeTronRaw, tronBandwidth, type TronContract, type TronRaw } from './proto'
import { tronBroadcastRaw, tronChainParams, tronLatestBlock, tronNodeMessage, tronPost, tronResources, tronSigner, tronStatus, TRON_EXPIRATION_MS, type TronNet } from './index'

/** A staking operation ready to sign: the contract the person saw and the bytes built from it. */
export interface TronStakePrepared {
  from: string
  contract: TronContract
  rawDataHex: string
  txID: string
  /** ms; after this the transaction can no longer be included */
  expiration: number
  bandwidth: number
  /** sun burned for bandwidth when the free and staked bandwidth do not cover it */
  estimatedFee: bigint
}

const STAKE_TYPES = new Set(['FreezeBalanceV2Contract', 'UnfreezeBalanceV2Contract', 'WithdrawExpireUnfreezeContract', 'VoteWitnessContract', 'WithdrawBalanceContract'])
/** Bigint- and byte-safe comparison of two contracts. */
const same = (a: TronContract, b: TronContract) => JSON.stringify(a, (_k, v) => (typeof v === 'bigint' ? v.toString() : v instanceof Uint8Array ? toHex(v) : v)) === JSON.stringify(b, (_k, v) => (typeof v === 'bigint' ? v.toString() : v instanceof Uint8Array ? toHex(v) : v))

/* ---------------- the node's own check ---------------- */
/** The node's request that builds (and validates) the same operation. */
function nodeRequest(c: TronContract): { path: string; body: Record<string, unknown> } {
  const owner_address = c.owner
  if (c.type === 'FreezeBalanceV2Contract') return { path: '/wallet/freezebalancev2', body: { owner_address, frozen_balance: Number(c.amount), ...(c.resource === 'ENERGY' ? { resource: 'ENERGY' } : {}), visible: true } }
  if (c.type === 'UnfreezeBalanceV2Contract') return { path: '/wallet/unfreezebalancev2', body: { owner_address, unfreeze_balance: Number(c.amount), ...(c.resource === 'ENERGY' ? { resource: 'ENERGY' } : {}), visible: true } }
  if (c.type === 'WithdrawExpireUnfreezeContract') return { path: '/wallet/withdrawexpireunfreeze', body: { owner_address, visible: true } }
  if (c.type === 'WithdrawBalanceContract') return { path: '/wallet/withdrawbalance', body: { owner_address, visible: true } }
  if (c.type === 'VoteWitnessContract') return { path: '/wallet/votewitnessaccount', body: { owner_address, votes: c.votes.map((v) => ({ vote_address: v.address, vote_count: Number(v.count) })), visible: true } }
  throw new Error('This is not a staking operation')
}

/** Node errors of the staking actuators, in words. */
export function explainTronStakeError(raw: string): string {
  const m = raw.toLowerCase()
  if (m.includes('frozenbalance must be greater than or equal to 1 trx')) return 'The freeze minimum is 1 TRX'
  if (m.includes('frozenbalance must be less than or equal to accountbalance') || m.includes('balance is not sufficient')) return 'Not enough TRX'
  if (m.includes('unfreezing times is over limit')) return 'Too many pending unfreezes (32 at most): wait until some come back and withdraw them'
  if (m.includes('no frozenbalance')) return 'No TRX is frozen for this resource'
  if (m.includes('invalid unfreeze_balance') || m.includes('unfreezebalance')) return 'The amount is more than is frozen'
  if (m.includes('no unfreeze balance to withdraw')) return 'No unfrozen TRX is ready to withdraw yet'
  if (m.includes('less than 24 hours')) return 'Rewards can be claimed once a day: try again later'
  if (m.includes('does not have any reward')) return 'No rewards yet'
  if (m.includes('is greater than the tronpower')) return 'More votes than frozen TRX: 1 vote = 1 TRX'
  if (m.includes('not exists') && m.includes('witness')) return 'There is no such SR on Tron'
  if (m.includes('account') && m.includes('not exist')) return 'The wallet is not activated on Tron yet: receive some TRX to it first'
  return `The Tron node rejected the operation: ${raw.slice(0, 160)}`
}

/** What the node built, as our contract type: its fields must equal ours (owner, amount, resource, votes). */
function nodeContract(tx: any, c: TronContract): boolean {
  const v = tx?.raw_data?.contract?.[0]?.parameter?.value
  if (!v || tx.raw_data.contract.length !== 1 || tx.raw_data.contract[0].type !== c.type) return false
  if (v.owner_address !== c.owner) return false
  if (c.type === 'FreezeBalanceV2Contract') return BigInt(v.frozen_balance ?? 0) === c.amount && (v.resource ?? 'BANDWIDTH') === c.resource
  if (c.type === 'UnfreezeBalanceV2Contract') return BigInt(v.unfreeze_balance ?? 0) === c.amount && (v.resource ?? 'BANDWIDTH') === c.resource
  if (c.type === 'VoteWitnessContract') {
    const votes = (v.votes || []) as { vote_address: string; vote_count: number }[]
    return votes.length === c.votes.length && votes.every((x, i) => x.vote_address === c.votes[i].address && BigInt(x.vote_count) === c.votes[i].count)
  }
  return true
}

/**
 * Builds the operation locally and asks the node to validate it (it runs the same checks as when the transaction is
 * included). A refusal is an error in words; a node that answers with another contract is not trusted.
 */
export async function tronPrepareStake(net: TronNet, contract: TronContract): Promise<TronStakePrepared> {
  if (!STAKE_TYPES.has(contract.type)) throw new Error('This is not a staking operation')
  const req = nodeRequest(contract)
  const [block, params, res, check] = await Promise.all([tronLatestBlock(net), tronChainParams(net), tronResources(net, contract.owner), tronPost<any>(net, req.path, req.body, 0)])
  if (check?.Error !== undefined) throw new Error(explainTronStakeError(tronNodeMessage(check.Error)))
  if (!nodeContract(check, contract)) throw new Error('The Tron node returned a different operation than the wallet built: signing canceled')
  const raw: TronRaw = { refBlockBytes: block.refBlockBytes, refBlockHash: block.refBlockHash, expiration: block.timestamp + TRON_EXPIRATION_MS, timestamp: Date.now(), contract }
  const bytes = encodeTronRaw(raw)
  const bw = tronBandwidth(bytes)
  // staked bandwidth or the free daily allowance pay for it whole, otherwise it is burned per byte
  const fee = res.stakedNet >= bw || res.freeNet >= bw ? 0n : BigInt(bw) * params.bandwidthPrice
  return { from: contract.owner, contract, rawDataHex: toHex(bytes), txID: toHex(sha256(bytes)), expiration: raw.expiration, bandwidth: bw, estimatedFee: fee }
}

function bad(why: string): never {
  throw new Error(`The transaction does not match the operation (${why}), signing canceled`)
}
/** Decodes the bytes, checks txID = sha256(raw_data) and that the contract is exactly the confirmed one. */
export function verifyTronStake(p: TronStakePrepared): { raw: Uint8Array; decoded: TronRaw } {
  if (typeof p.rawDataHex !== 'string' || !/^[0-9a-f]+$/.test(p.rawDataHex)) bad('raw_data')
  if (typeof p.txID !== 'string' || !/^[0-9a-f]{64}$/.test(p.txID)) bad('txID')
  const raw = fromHex(p.rawDataHex)
  if (toHex(sha256(raw)) !== p.txID) bad('txID')
  let d: TronRaw
  try {
    d = decodeTronRaw(raw)
  } catch (e) {
    return bad((e as Error).message)
  }
  if (!STAKE_TYPES.has(d.contract.type)) bad('type')
  if (d.feeLimit !== undefined) bad('fee_limit')
  if (d.contract.owner !== p.from || p.contract.owner !== p.from) bad('owner')
  if (!same(d.contract, p.contract)) bad('contents')
  return { raw, decoded: d }
}

/** Offline: re-checks the bytes, then signs sha256(raw_data) with the wallet's Tron key. */
export function tronSignStake(key: Uint8Array, p: TronStakePrepared): { signature: string; txID: string } {
  verifyTronStake(p)
  if (tronAddressFromPublicKey(secp256k1.getPublicKey(key, false)) !== p.from) throw new Error('The key does not belong to the wallet address')
  const rec = secp256k1.sign(fromHex(p.txID), key, { prehash: false, format: 'recovered' })
  const sig = new Uint8Array(65)
  sig.set(rec.subarray(1), 0)
  sig[64] = 27 + rec[0]
  return { signature: toHex(sig), txID: p.txID }
}

export async function tronBroadcastStake(net: TronNet, p: TronStakePrepared, signature: string): Promise<string> {
  const { raw } = verifyTronStake(p)
  if (tronSigner(p.txID, signature) !== p.from) throw new Error('The signature is not from the wallet address')
  return tronBroadcastRaw(net, raw, p.txID, p.from, signature)
}

/** In a block (not yet solidified is enough for the next step of an operation), failed, or still pending. */
export async function tronIncluded(net: TronNet, txID: string, expiration?: number): Promise<'pending' | 'confirmed' | 'failed'> {
  const info = await tronPost<any>(net, '/wallet/gettransactioninfobyid', { value: txID.toLowerCase() })
  if (info?.id) return info.result === 'FAILED' || (info.receipt?.result && info.receipt.result !== 'SUCCESS') ? 'failed' : 'confirmed'
  return expiration ? tronStatus(net, txID, expiration).then((s) => (s === 'failed' ? 'failed' : 'pending')) : 'pending'
}
