// TON wallet v4R2, offline: key derivation, addresses, and signed external messages.
import './buffer'
import { ed25519 } from '@noble/curves/ed25519.js'
import { Address, beginCell, Cell, contractAddress, external, internal, SendMode, storeMessage, storeMessageRelaxed, type StateInit } from '@ton/core'
import { utf8, wipe } from '../bytes'
import { slip10 } from '../keys'

/**
 * Same phrase, same TON address as Trust Wallet: SLIP-0010 ed25519 on m/44'/607'/0' of the BIP39 seed, wallet contract
 * v4R2 with subwallet id 698983191, shown in the non-bounceable form (UQ...).
 * Source: trustwallet/wallet-core master, registry.json (coinId 607, derivation "m/44'/607'/0'", curve ed25519) and
 * rust/chains/tw_ton/src/entry.rs, derive_address ("Currently, we use the V4R2 wallet"), DEFAULT_WALLET_ID 0x29a9a317 in
 * rust/chains/tw_ton/src/resources.rs. The address and signing vectors in tests/ton.test.ts come from that repository.
 * SafePal could not be confirmed from a primary source.
 */
export const TON_PATH = "m/44'/607'/0'"
export const TON_SUBWALLET_ID = 698983191
/** Pay forward fees from the wallet balance, not from the amount, and do not fail the whole message on an action error. */
export const TON_SEND_MODE = SendMode.PAY_GAS_SEPARATELY | SendMode.IGNORE_ERRORS
export const JETTON_TRANSFER_OP = 0x0f8a7ea5
/** TON attached to a jetton transfer for the jetton contracts' gas; the unused part comes back to the sender. */
export const JETTON_ATTACH_TON = 50_000_000n
/** Forwarded to the recipient so its wallet receives a transfer notification (and sees the comment). */
export const JETTON_FORWARD_TON = 1n
export const TON_COMMENT_MAX_BYTES = 500
/** Tonstakers (ton-blockchain/liquid-staking-contract): deposit op and the TON the pool keeps to process it (DEPOSIT_FEE). */
export const TONSTAKERS_DEPOSIT_OP = 0x47d54391
export const TONSTAKERS_DEPOSIT_FEE = 1_000_000_000n
/** TEP-74 burn, sent to the wallet's own tsTON wallet; the pool needs > 0.5 TON with it, the jetton wallet > ~0.78. */
export const JETTON_BURN_OP = 0x595f07bc
export const TONSTAKERS_BURN_ATTACH = 1_050_000_000n

// wallet v4R2 code, from trustwallet/wallet-core rust/chains/tw_ton/resources/wallet/wallet_v4r2.code
const V4R2_CODE =
  'te6cckECFAEAAtQAART/APSkE/S88sgLAQIBIAIDAgFIBAUE+PKDCNcYINMf0x/THwL4I7vyZO1E0NMf0x/T//QE0VFDuvKhUVG68qIF+QFUEGT5EPKj+AAkpMjLH1JAyx9SMMv/UhD0AMntVPgPAdMHIcAAn2xRkyDXSpbTB9QC+wDoMOAhwAHjACHAAuMAAcADkTDjDQOkyMsfEssfy/8QERITAubQAdDTAyFxsJJfBOAi10nBIJJfBOAC0x8hghBwbHVnvSKCEGRzdHK9sJJfBeAD+kAwIPpEAcjKB8v/ydDtRNCBAUDXIfQEMFyBAQj0Cm+hMbOSXwfgBdM/yCWCEHBsdWe6kjgw4w0DghBkc3RyupJfBuMNBgcCASAICQB4AfoA9AQw+CdvIjBQCqEhvvLgUIIQcGx1Z4MesXCAGFAEywUmzxZY+gIZ9ADLaRfLH1Jgyz8gyYBA+wAGAIpQBIEBCPRZMO1E0IEBQNcgyAHPFvQAye1UAXKwjiOCEGRzdHKDHrFwgBhQBcsFUAPPFiP6AhPLassfyz/JgED7AJJfA+ICASAKCwBZvSQrb2omhAgKBrkPoCGEcNQICEekk30pkQzmkD6f+YN4EoAbeBAUiYcVnzGEAgFYDA0AEbjJftRNDXCx+AA9sp37UTQgQFA1yH0BDACyMoHy//J0AGBAQj0Cm+hMYAIBIA4PABmtznaiaEAga5Drhf/AABmvHfaiaEAQa5DrhY/AAG7SB/oA1NQi+QAFyMoHFcv/ydB3dIAYyMsFywIizxZQBfoCFMtrEszMyXP7AMhAFIEBCPRR8qcCAHCBAQjXGPoA0z/IVCBHgQEI9FHyp4IQbm90ZXB0gBjIywXLAlAGzxZQBPoCFMtqEssfyz/Jc/sAAgBsgQEI1xj6ANM/MFIkgQEI9Fnyp4IQZHN0cnB0gBjIywXLAlAFzxZQA/oCE8tqyx8Syz/Jc/sAAAr0AMntVGliJeU='
// the well-known v4R2 code hash, also what explorers report for these wallets
const V4R2_CODE_HASH = 'feb5ff6820e2ff0d9483e7e0d62c817d846789fb4ae580c878866d959dabd5c0'

let code: Cell | undefined
function v4r2Code(): Cell {
  if (!code) {
    const c = Cell.fromBase64(V4R2_CODE)
    if (c.hash().toString('hex') !== V4R2_CODE_HASH) throw new Error('wallet v4R2 code hash mismatch')
    code = c
  }
  return code
}

export function tonStateInit(pub: Uint8Array): StateInit {
  if (pub.length !== 32) throw new Error('bad ed25519 public key')
  const data = beginCell().storeUint(0, 32).storeUint(TON_SUBWALLET_ID, 32).storeBuffer(Buffer.from(pub)).storeBit(0).endCell()
  return { code: v4r2Code(), data }
}

export const tonFriendly = (a: Address, testnet: boolean, bounceable = false) => a.toString({ urlSafe: true, bounceable, testOnly: testnet })

export function tonAddressFromPub(pub: Uint8Array, testnet: boolean): string {
  return tonFriendly(contractAddress(0, tonStateInit(pub)), testnet)
}

/** Account N of the phrase: m/44'/607'/N' (account 0 is Trust Wallet's TON_PATH). */
export const tonPath = (account = 0) => `m/44'/607'/${account}'`
export function deriveTon(seed: Uint8Array, testnet: boolean, account = 0): { key: Uint8Array; pub: Uint8Array; address: string } {
  const { key, chainCode } = slip10(seed, tonPath(account))
  wipe(chainCode)
  const pub = ed25519.getPublicKey(key)
  return { key, pub, address: tonAddressFromPub(pub, testnet) }
}

export interface TonAddressInfo {
  address: Address
  /** false for the raw form 0:<hex> */
  friendly: boolean
  /** the flag in the user-friendly form; true for the raw form */
  bounceable: boolean
  testOnly: boolean
}

const RAW_RE = /^(0|-1):[0-9a-fA-F]{64}$/
const FRIENDLY_RE = /^(?:[A-Za-z0-9+/]{48}|[A-Za-z0-9_-]{48})$/

/** Strict parse of the raw (0:<64 hex>) and user-friendly (48 chars, either base64 alphabet, valid CRC) forms. */
export function tonParseAddress(a: string): TonAddressInfo | null {
  if (typeof a !== 'string') return null
  if (RAW_RE.test(a)) return { address: Address.parseRaw(a), friendly: false, bounceable: true, testOnly: false }
  if (!FRIENDLY_RE.test(a)) return null
  try {
    const f = Address.parseFriendly(a)
    if (f.address.workChain !== 0 && f.address.workChain !== -1) return null
    return { address: f.address, friendly: true, bounceable: f.isBounceable, testOnly: f.isTestOnly }
  } catch {
    return null
  }
}

export const isTonAddress = (a: string) => tonParseAddress(a) !== null

export interface TonPrepared {
  from: string
  to: string
  /** 'TON' or the jetton master address */
  assetId: string
  /** nanotons, or jetton base units */
  amount: bigint
  seqno: number
  /** the wallet is not deployed yet: the message carries its state init */
  deploy: boolean
  /** unix seconds, by the chain clock */
  validUntil: number
  /** upper bound of the TON spent besides `amount`; for jettons it includes `attachedTon` */
  estimatedFee: bigint
  /** bounce flag of the outgoing internal message (always true for jettons: it goes to the sender's jetton wallet) */
  bounce: boolean
  /** text comment: the body of a TON transfer, the forward payload of a jetton transfer */
  comment?: string
  /** jettons only: the sender's jetton wallet, where the internal message goes */
  jettonWallet?: string
  /** jettons only: TON attached for the jetton contracts (default JETTON_ATTACH_TON) */
  attachedTon?: bigint
  /**
   * Staking through Tonstakers, with bodies the wallet builds itself: a deposit of `amount` TON to the pool (`to`), sent
   * with the pool's fee on top; or a burn of `amount` tsTON sent to the wallet's own tsTON wallet (`jettonWallet`) with
   * `attachedTon`, which the pool (`to`) pays out now or at the end of its round.
   */
  stake?: { kind: 'deposit' } | { kind: 'burn'; waitTillRoundEnd: boolean; fillOrKill: boolean }
}

/** Tonstakers deposit: op, query_id. */
export const tonstakersDepositBody = (queryId: bigint) => beginCell().storeUint(TONSTAKERS_DEPOSIT_OP, 32).storeUint(queryId, 64).endCell()
/** TEP-74 burn with Tonstakers' custom payload: two bits, wait till the round end, fill or kill (always present). */
export function tonstakersBurnBody(p: { amount: bigint; owner: string; queryId: bigint; waitTillRoundEnd: boolean; fillOrKill: boolean }): Cell {
  return beginCell()
    .storeUint(JETTON_BURN_OP, 32)
    .storeUint(p.queryId, 64)
    .storeCoins(p.amount)
    .storeAddress(must(p.owner, 'sender')) // response_destination: excess TON comes back here
    .storeMaybeRef(beginCell().storeBit(p.waitTillRoundEnd).storeBit(p.fillOrKill).endCell())
    .endCell()
}

export function tonComment(text: string): Cell {
  if (utf8(text).length > TON_COMMENT_MAX_BYTES) throw new Error(`The comment is too long: ${TON_COMMENT_MAX_BYTES} bytes at most`)
  return beginCell().storeUint(0, 32).storeStringTail(text).endCell()
}

function must(a: string, what: string): Address {
  const p = tonParseAddress(a)
  if (!p) throw new Error(`Invalid TON address: ${what}`)
  return p.address
}

export function tonJettonTransferBody(p: { to: string; from: string; amount: bigint; comment?: string; queryId?: bigint }): Cell {
  const b = beginCell()
    .storeUint(JETTON_TRANSFER_OP, 32)
    .storeUint(p.queryId ?? 0n, 64)
    .storeCoins(p.amount)
    .storeAddress(must(p.to, 'recipient'))
    .storeAddress(must(p.from, 'sender')) // response_destination: excess TON comes back here
    .storeBit(0) // no custom payload
    .storeCoins(JETTON_FORWARD_TON)
  const payload = p.comment ? tonComment(p.comment) : null
  // forward_payload: Either Cell ^Cell, inline when it fits
  if (payload && (payload.refs.length > 0 || payload.bits.length > b.availableBits - 1)) b.storeBit(1).storeRef(payload)
  else {
    b.storeBit(0)
    if (payload) b.storeSlice(payload.beginParse())
  }
  return b.endCell()
}

/** The wallet's outgoing internal message. */
function outgoing(p: TonPrepared): Cell {
  if (p.amount <= 0n) throw new Error('The amount must be greater than zero')
  // query_id from the message's own deadline: the same bytes for the fee emulation and the signature
  const queryId = BigInt(p.validUntil)
  const msg = p.stake
    ? p.stake.kind === 'deposit'
      ? internal({ to: must(p.to, 'pool'), value: p.amount + TONSTAKERS_DEPOSIT_FEE, bounce: true, body: tonstakersDepositBody(queryId) })
      : internal({ to: must(p.jettonWallet || '', 'tsTON wallet'), value: p.attachedTon ?? TONSTAKERS_BURN_ATTACH, bounce: true, body: tonstakersBurnBody({ amount: p.amount, owner: p.from, queryId, waitTillRoundEnd: p.stake.waitTillRoundEnd, fillOrKill: p.stake.fillOrKill }) })
    : p.assetId === 'TON'
      ? internal({ to: must(p.to, 'recipient'), value: p.amount, bounce: p.bounce, body: p.comment ? tonComment(p.comment) : Cell.EMPTY })
      : internal({
          to: must(p.jettonWallet || '', 'token wallet'),
          value: p.attachedTon ?? JETTON_ATTACH_TON,
          bounce: true,
          body: tonJettonTransferBody({ to: p.to, from: p.from, amount: p.amount, comment: p.comment })
        })
  // body always as a reference, the layout Trust Wallet signs
  return beginCell().store(storeMessageRelaxed(msg, { forceRef: true })).endCell()
}

/** v4R2 external body: signature, then subwallet, valid_until, seqno, op 0 (simple send), mode and the message. */
export function tonWalletBody(p: TonPrepared, sign: (hash: Uint8Array) => Uint8Array): Cell {
  if (!Number.isInteger(p.seqno) || p.seqno < 0 || p.seqno > 0xffffffff) throw new Error('bad seqno')
  if (!Number.isInteger(p.validUntil) || p.validUntil <= 0 || p.validUntil > 0xffffffff) throw new Error('bad validUntil')
  const signing = beginCell().storeUint(TON_SUBWALLET_ID, 32).storeUint(p.validUntil, 32).storeUint(p.seqno, 32).storeUint(0, 8).storeUint(TON_SEND_MODE, 8).storeRef(outgoing(p)).endCell()
  const sig = sign(signing.hash())
  if (sig.length !== 64) throw new Error('bad signature')
  return beginCell().storeBuffer(Buffer.from(sig)).storeSlice(signing.beginParse()).endCell()
}

/** External message cell, body (and state init) as references so the hash equals the normalized one when there is no init. */
export function tonExternal(from: Address, body: Cell, init?: StateInit): Cell {
  return beginCell().store(storeMessage(external({ to: from, init, body }), { forceRef: true })).endCell()
}

/** Offline: signs a prepared transfer. `hash` is the hex hash of the external message (what explorers and toncenter look up). */
export function tonSign(key: Uint8Array, p: TonPrepared): { boc: string; hash: string } {
  const pub = ed25519.getPublicKey(key)
  const init = tonStateInit(pub)
  const own = contractAddress(0, init)
  if (!own.equals(must(p.from, 'sender'))) throw new Error('The key does not match the sender address')
  const body = tonWalletBody(p, (h) => ed25519.sign(Uint8Array.from(h), key))
  const cell = tonExternal(own, body, p.deploy ? init : undefined)
  return { boc: cell.toBoc().toString('base64'), hash: cell.hash().toString('hex') }
}
