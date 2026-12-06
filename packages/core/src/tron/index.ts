// Tron (TRX + TRC20 USDT): key derivation, balances, locally built transfers, signing, broadcast and
// status, over the plain java-tron HTTP API (TronGrid by default). No tronweb.
// The transaction body is always built here (see proto.ts) from the latest block reference; the
// node is only asked for chain data and fee estimates, and signing re-checks the bytes against the
// transfer the user confirmed.
import { secp256k1 } from '@noble/curves/secp256k1.js'
import { sha256 } from '@noble/hashes/sha2.js'
import { HDKey } from '@scure/bip32'
import { fromHex, toHex } from '../bytes'
import { getJson, rateLimiter, RpcError } from '../rpc'
import { isTronAddress, tronAddressFromPublicKey } from './address'
import { abiAddress, decodeTronRaw, decodeTrc20Transfer, encodeTronRaw, encodeTronTransaction, INT64_MAX, trc20TransferData, tronBandwidth, type TronRaw } from './proto'

export * from './address'
export { abiAddress, decodeTronRaw, decodeTrc20Transfer, encodeTronRaw, encodeTronTransaction, trc20TransferData, tronBandwidth, TRC20_TRANSFER_SELECTOR, TRON_MAX_VOTES, type TronContract, type TronRaw, type TronResource } from './proto'

/** BIP44 coin type 195; the path TronLink, Trust Wallet and the Ledger Tron app use for account 0. */
export const TRON_PATH = "m/44'/195'/0'/0/0"
export const TRON_MAINNET_API = 'https://api.trongrid.io'
export const TRON_NILE_API = 'https://nile.trongrid.io'
/** How long a prepared transfer stays valid, counted from the reference block's time. */
export const TRON_EXPIRATION_MS = 5 * 60_000
/** Our own ceiling on what one TRC20 transfer may burn for energy (fee_limit), in sun. */
export const TRON_MAX_FEE_LIMIT = 1000n * 1_000_000n

export interface TronNet {
  testnet: boolean
  api?: string // default https://api.trongrid.io, testnet (Nile) https://nile.trongrid.io
  apiKey?: string // TronGrid key, sent as TRON-PRO-API-KEY
}

export interface TronToken {
  id: string
  symbol: string
  decimals: number
}

export interface TronPrepared {
  from: string
  to: string
  assetId: string // 'TRX' or the TRC20 contract address
  amount: bigint // smallest units (sun for TRX)
  rawDataHex: string
  txID: string // sha256(raw_data)
  feeLimit?: bigint // sun, TRC20 only: the most the energy may cost
  estimatedFee: bigint // sun the sender is expected to burn (bandwidth + energy + activation), after free and staked resources
  /** TRX transfer to an address that has no account yet: this transfer creates it (1 TRX + 0.1 TRX, included in estimatedFee).
   *  Always false for TRC20: a token transfer does not activate an account; the extra energy for a first-time holder is in the estimate. */
  activatesRecipient: boolean
  // Additions to the agreed interface, for the preview and for tronStatus.
  expiration?: number // ms; after this the transfer can no longer be included
  bandwidth?: number // bandwidth points the transfer uses
  energy?: number // energy the TRC20 call uses (from triggerconstantcontract)
}

// ---- keys and addresses ----

/** seed = 64-byte BIP39 seed. Returns the private key at TRON_PATH and its 'T...' address. */
/** Account N of the phrase: m/44'/195'/N'/0/0 (TronLink, Ledger); account 0 is TRON_PATH. */
export const tronPath = (account = 0) => `m/44'/195'/${account}'/0/0`
export function deriveTron(seed: Uint8Array, account = 0): { key: Uint8Array; address: string } {
  if (seed.length !== 64) throw new Error('deriveTron expects a 64-byte BIP39 seed')
  const master = HDKey.fromMasterSeed(seed)
  const hd = master.derive(tronPath(account))
  const key = Uint8Array.from(hd.privateKey!)
  hd.wipePrivateData()
  master.wipePrivateData()
  return { key, address: tronAddressFromPublicKey(secp256k1.getPublicKey(key, false)) }
}

// ---- tokens ----

const TOKENS_MAIN: TronToken[] = [{ id: 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t', symbol: 'USDT', decimals: 6 }]
// Nile test USDT ("Tether USD", 6 decimals): the token the Nile faucet (nileex.io) hands out,
// checked on-chain with symbol()/decimals()/name().
const TOKENS_NILE: TronToken[] = [{ id: 'TXYZopYRdj2D9XRtbG411XZZ3kM5VkAeBf', symbol: 'USDT', decimals: 6 }]

export const TRON_TOKENS = (testnet: boolean): TronToken[] => (testnet ? TOKENS_NILE : TOKENS_MAIN).map((t) => ({ ...t }))

// ---- HTTP ----

const apiBase = (net: TronNet) => (net.api || (net.testnet ? TRON_NILE_API : TRON_MAINNET_API)).replace(/\/+$/, '')
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

// TronGrid without a key allows 3 requests a second. Past that it refuses everything from this address for about
// 5 s: "request rate exceeded the allowed_rps(3), and the query server is suspended for 5 s" (checked 14.11.2026;
// requests during the suspension do not extend it). So keyless TronGrid gets 2.5 starts a second (never 4 inside one
// second), and a refusal holds every request to that server until the suspension ends, then the refused one goes
// again. A key or an own node keeps 10 a second.
const KEYLESS_PER_SECOND = 2.5
const PER_SECOND = 10
const SUSPENSION_RETRIES = 2
const gates = new Map<string, { slot: () => Promise<void>; until: number }>()
const isTronGrid = (base: string) => /^https:\/\/([a-z0-9-]+\.)*trongrid\.io$/i.test(base)
/** "suspended for 5 s" in the refusal, plus a margin; 5 s when the text does not say. */
const suspensionMs = (e: RpcError) => Math.min(30, Math.max(1, Number(/suspended for (\d+) s/i.exec(e.message)?.[1] ?? 5))) * 1000 + 300

/** A POST to the node (a GET with `get`: TronGrid's /v1 history), through the pace of keyless TronGrid. */
async function post<T = any>(net: TronNet, path: string, body: unknown, retries = 2, get = false): Promise<T> {
  const base = apiBase(net)
  const id = net.apiKey ? `${base} key` : base
  let gate = gates.get(id)
  if (!gate) gates.set(id, (gate = { slot: rateLimiter(net.apiKey || !isTronGrid(base) ? PER_SECOND : KEYLESS_PER_SECOND), until: 0 }))
  for (let refused = 0; ; refused++) {
    // wait out a suspension (another request may start one while this one waits for its slot)
    for (;;) {
      while (gate.until > Date.now()) await sleep(gate.until - Date.now())
      await gate.slot()
      if (gate.until <= Date.now()) break
    }
    try {
      return await getJson<T>(
        base + path,
        get
          ? { headers: net.apiKey ? { 'TRON-PRO-API-KEY': net.apiKey } : {}, timeoutMs: 15_000, retries, own429: true }
          : {
              method: 'POST',
              headers: { 'content-type': 'application/json', ...(net.apiKey ? { 'TRON-PRO-API-KEY': net.apiKey } : {}) },
              body: JSON.stringify(body),
              timeoutMs: 15_000,
              retries,
              own429: true
            }
      )
    } catch (e) {
      // a 429 means the server did not run the request, so it is safe to send again (a broadcast too)
      if (e instanceof RpcError && e.code === 429 && refused < SUSPENSION_RETRIES) {
        gate.until = Math.max(gate.until, Date.now() + suspensionMs(e))
        continue
      }
      if (e instanceof RpcError && e.code === 429) throw new Error('The Tron server is overloaded with requests, try again in a minute', { cause: e })
      if (e instanceof RpcError && (e.code === 401 || e.code === 403)) throw new Error('The Tron server denied access: check the API key', { cause: e })
      if (e instanceof RpcError && e.code && e.code < 500) throw new Error(`The Tron server rejected the request (HTTP ${e.code})`, { cause: e })
      throw new Error('Cannot reach the Tron network, try again later', { cause: e })
    }
  }
}

/** Node messages come hex-encoded from some endpoints and as text from others. */
function nodeMessage(m: unknown): string {
  const s = String(m ?? '')
  if (/^(?:[0-9a-f]{2})+$/i.test(s)) {
    try {
      const t = new TextDecoder('utf-8', { fatal: true }).decode(fromHex(s))
      if (/^[\x20-\x7e\s]*$/.test(t)) return t.trim()
    } catch {
      // not text, keep as is
    }
  }
  return s.trim()
}

// ---- chain reads ----

export interface TronBlock {
  number: number
  timestamp: number
  id: string
  refBlockBytes: Uint8Array
  refBlockHash: Uint8Array
}

export async function tronLatestBlock(net: TronNet): Promise<TronBlock> {
  const b = await post<any>(net, '/wallet/getnowblock', {})
  const id = String(b?.blockID ?? '').toLowerCase()
  const h = b?.block_header?.raw_data
  if (!/^[0-9a-f]{64}$/.test(id) || !h || !Number.isSafeInteger(h.number) || !Number.isSafeInteger(h.timestamp) || h.timestamp <= 0) throw new Error('The Tron network returned an invalid block')
  // The first 8 bytes of a block id are its number.
  if (BigInt('0x' + id.slice(0, 16)) !== BigInt(h.number)) throw new Error('The Tron network returned an invalid block')
  const idb = fromHex(id)
  return { number: Number(h.number), timestamp: h.timestamp, id, refBlockBytes: idb.slice(6, 8), refBlockHash: idb.slice(8, 16) }
}

const big = (v: unknown) => {
  try {
    return v === undefined || v === null || v === '' ? 0n : BigInt(v as any)
  } catch {
    return 0n
  }
}
const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : 0)

/**
 * An account: {} when it is not activated yet. java-tron reports its own failures as HTTP 200 {"Error": ...}, and a
 * balance that is not a non-negative integer is a broken answer: both are errors, never a balance of 0.
 */
async function account(net: TronNet, address: string): Promise<{ exists: boolean; balance: bigint }> {
  const r = await post<any>(net, '/wallet/getaccount', { address, visible: true })
  if (!r || typeof r !== 'object' || Array.isArray(r)) throw new Error('The Tron network returned an invalid wallet response')
  if (r.Error !== undefined) throw new Error(`The Tron node returned an error: ${nodeMessage(r.Error).slice(0, 120)}`)
  const exists = typeof r.address === 'string' || r.create_time !== undefined
  if (!exists) return { exists, balance: 0n }
  const b = r.balance
  if (b !== undefined && !(typeof b === 'number' && Number.isInteger(b) && b >= 0) && !(typeof b === 'string' && /^\d+$/.test(b))) throw new Error('The Tron network returned an invalid balance')
  return { exists, balance: big(b) }
}

async function resources(net: TronNet, address: string) {
  const r = (await post<any>(net, '/wallet/getaccountresource', { address, visible: true })) || {}
  // *Used values are the last stored usage, not yet decayed: the estimate errs towards a higher fee.
  return {
    freeNet: Math.max(0, num(r.freeNetLimit) - num(r.freeNetUsed)),
    stakedNet: Math.max(0, num(r.NetLimit) - num(r.NetUsed)),
    energy: Math.max(0, num(r.EnergyLimit) - num(r.EnergyUsed))
  }
}

interface ChainParams {
  bandwidthPrice: bigint // sun per byte when bandwidth is burned
  energyPrice: bigint // sun per energy
  createAccountFee: bigint // burned instead of bandwidth when a transfer creates an account
  createAccountInContract: bigint // extra fee for creating an account with a TRX transfer
  newAccountBandwidthRate: bigint
  maxFeeLimit: bigint
}
const paramCache = new Map<string, { at: number; p: ChainParams }>()

async function chainParams(net: TronNet): Promise<ChainParams> {
  const key = apiBase(net)
  const hit = paramCache.get(key)
  if (hit && Date.now() - hit.at < 10 * 60_000) return hit.p
  const r = await post<any>(net, '/wallet/getchainparameters', {})
  const m = new Map<string, unknown>((r?.chainParameter || []).map((x: any) => [x.key, x.value]))
  const get = (k: string, fallback: bigint) => (m.has(k) ? big(m.get(k)) : fallback)
  // Fallbacks are the mainnet values as of 2026; the node's own values are used when present.
  const p: ChainParams = {
    bandwidthPrice: get('getTransactionFee', 1000n),
    energyPrice: get('getEnergyFee', 100n),
    createAccountFee: get('getCreateAccountFee', 100_000n),
    createAccountInContract: get('getCreateNewAccountFeeInSystemContract', 1_000_000n),
    newAccountBandwidthRate: get('getCreateNewAccountBandwidthRate', 1n),
    maxFeeLimit: get('getMaxFeeLimit', 15_000_000_000n)
  }
  if (p.energyPrice <= 0n || p.bandwidthPrice <= 0n) throw new Error('The Tron network returned invalid fee parameters')
  paramCache.set(key, { at: Date.now(), p })
  return p
}

/** Result of /wallet/triggerconstantcontract. `result.result` is true even on a revert, so check all three. */
function constantOk(r: any): boolean {
  return r?.result?.result === true && !r.result.message && r?.transaction?.ret?.[0]?.ret !== 'FAILED'
}

/** Error(string) revert data -> its text. */
function revertReason(hex: unknown): string {
  const s = String(hex ?? '')
  if (!s.startsWith('08c379a0') || s.length < 8 + 128) return ''
  try {
    const len = Number(BigInt('0x' + s.slice(8 + 64, 8 + 128)))
    return nodeMessage(s.slice(8 + 128, 8 + 128 + len * 2))
  } catch {
    return ''
  }
}

async function trc20Balance(net: TronNet, token: string, owner: string): Promise<bigint> {
  const r = await post<any>(net, '/wallet/triggerconstantcontract', { owner_address: owner, contract_address: token, function_selector: 'balanceOf(address)', parameter: toHex(abiAddress(owner)), visible: true })
  const out = r?.constant_result?.[0]
  if (!constantOk(r) || typeof out !== 'string' || !/^[0-9a-f]{64}$/i.test(out)) throw new Error('Could not get the token balance on Tron')
  return BigInt('0x' + out)
}

/** 'TRX' first, then TRON_TOKENS. Liquid TRX only (staked TRX is not spendable). An address with no account gives zeros. */
export async function tronBalances(net: TronNet, address: string): Promise<(TronToken & { amount: bigint })[]> {
  if (!isTronAddress(address)) throw new Error('Invalid Tron address')
  const tokens = TRON_TOKENS(net.testnet)
  const [acc, ...amounts] = await Promise.all([account(net, address), ...tokens.map((t) => trc20Balance(net, t.id, address))])
  return [{ id: 'TRX', symbol: 'TRX', decimals: 6, amount: acc.balance }, ...tokens.map((t, i) => ({ ...t, amount: amounts[i] as bigint }))]
}

// ---- prepare ----

export async function tronPrepareTransfer(net: TronNet, p: { from: string; to: string; assetId: string; amount: bigint }): Promise<TronPrepared> {
  const { from, to, assetId, amount } = p
  if (!isTronAddress(from)) throw new Error('Invalid sender address')
  if (!isTronAddress(to)) throw new Error('Invalid recipient address')
  if (from === to) throw new Error('You cannot send to your own address')
  if (typeof amount !== 'bigint' || amount <= 0n) throw new Error('The amount must be greater than zero')
  if (amount > INT64_MAX) throw new Error('The amount is too large')
  const isTrx = assetId === 'TRX'
  const token = isTrx ? undefined : TRON_TOKENS(net.testnet).find((t) => t.id === assetId)
  if (!isTrx && !token) throw new Error('This token is not supported')
  if (token && to === token.id) throw new Error('This is the token contract address, not a wallet: anything sent there cannot be recovered')

  const [block, params, owner, res, dest, tokenBalance] = await Promise.all([
    tronLatestBlock(net),
    chainParams(net),
    account(net, from),
    resources(net, from),
    account(net, to),
    token ? trc20Balance(net, token.id, from) : Promise.resolve(0n)
  ])
  if (!owner.exists) throw new Error('The wallet is not activated on Tron yet: receive some TRX to it first')
  const header = { refBlockBytes: block.refBlockBytes, refBlockHash: block.refBlockHash, expiration: block.timestamp + TRON_EXPIRATION_MS, timestamp: Date.now() }
  // Bandwidth is taken whole from staked, else from the free daily allowance, else burned at bandwidthPrice per byte.
  const bandwidthFee = (bw: number) => (res.stakedNet >= bw || res.freeNet >= bw ? 0n : BigInt(bw) * params.bandwidthPrice)

  if (isTrx) {
    if (owner.balance < amount) throw new Error('Not enough TRX')
    const raw: TronRaw = { ...header, contract: { type: 'TransferContract', owner: from, to, amount } }
    const bytes = encodeTronRaw(raw)
    const bw = tronBandwidth(bytes)
    const activatesRecipient = !dest.exists
    // A transfer that creates an account pays 1 TRX, and its bandwidth comes from staked bandwidth or costs 0.1 TRX (free bandwidth does not apply).
    const fee = activatesRecipient ? params.createAccountInContract + (BigInt(res.stakedNet) >= BigInt(bw) * params.newAccountBandwidthRate ? 0n : params.createAccountFee) : bandwidthFee(bw)
    if (owner.balance < amount + fee) throw new Error('Not enough TRX for the fee')
    return { from, to, assetId, amount, rawDataHex: toHex(bytes), txID: toHex(sha256(bytes)), estimatedFee: fee, activatesRecipient, expiration: raw.expiration, bandwidth: bw }
  }

  const t = token!
  if (tokenBalance < amount) throw new Error(`Not enough ${t.symbol}`)
  const data = trc20TransferData(to, amount)
  const call = { owner_address: from, contract_address: t.id, function_selector: 'transfer(address,uint256)', parameter: toHex(data.subarray(4)), visible: true }
  const [sim, est] = await Promise.all([
    post<any>(net, '/wallet/triggerconstantcontract', call),
    // energy_required is the energy limit the call needs to succeed, which can be above what it uses. Not every node enables it.
    post<any>(net, '/wallet/estimateenergy', call, 0).catch(() => null)
  ])
  if (!constantOk(sim)) {
    const why = revertReason(sim?.constant_result?.[0]) || nodeMessage(sim?.result?.message)
    throw new Error(`The transfer will fail: the token contract rejects it${why ? ` (${why})` : ''}`)
  }
  const energy = num(sim.energy_used) // includes the dynamic-energy penalty (energy_penalty) for busy contracts
  if (!(energy > 0) || !Number.isSafeInteger(energy)) throw new Error('The Tron network could not estimate the fee, try again later')
  const required = est?.result?.result === true ? num(est.energy_required) : 0
  // fee_limit is a ceiling, only actual use is charged, and running out of energy burns it for nothing. 2.2x covers the
  // recipient's balance dropping to zero before the transfer lands (a first-time holder costs about 2x: 130k vs 64k on
  // mainnet USDT), the energy limit a call needs being above what it uses (estimateenergy, ~1.25x), and the energy factor moving.
  const limitEnergy = Math.max(Math.ceil(energy * 2.2), Math.ceil(required * 1.2))
  let feeLimit = BigInt(limitEnergy) * params.energyPrice
  if (feeLimit > params.maxFeeLimit) feeLimit = params.maxFeeLimit
  if (feeLimit > TRON_MAX_FEE_LIMIT || BigInt(energy) * params.energyPrice > feeLimit) throw new Error('The Tron network fee is too high right now, try again later')
  const raw: TronRaw = { ...header, feeLimit, contract: { type: 'TriggerSmartContract', owner: from, contract: t.id, data } }
  const bytes = encodeTronRaw(raw)
  const bw = tronBandwidth(bytes)
  const fee = bandwidthFee(bw) + BigInt(Math.max(0, energy - res.energy)) * params.energyPrice
  if (owner.balance < fee) throw new Error('Not enough TRX for the fee')
  return { from, to, assetId, amount, rawDataHex: toHex(bytes), txID: toHex(sha256(bytes)), feeLimit, estimatedFee: fee, activatesRecipient: false, expiration: raw.expiration, bandwidth: bw, energy }
}

// ---- verify, sign, broadcast ----

function bad(why: string): never {
  throw new Error(`The transaction does not match the transfer (${why}), signing canceled`)
}

/** Decodes rawDataHex and checks it is exactly the transfer described by the other fields, and that txID = sha256(raw_data). */
export function verifyTronPrepared(p: TronPrepared): { raw: Uint8Array; decoded: TronRaw } {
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
  const c = d.contract
  if (c.owner !== p.from) bad('sender')
  if (p.assetId === 'TRX') {
    if (c.type !== 'TransferContract') bad('type')
    if (c.to !== p.to) bad('recipient')
    if (c.amount !== p.amount) bad('amount')
    if (d.feeLimit !== undefined || p.feeLimit !== undefined) bad('fee_limit')
  } else {
    if (c.type !== 'TriggerSmartContract') bad('type')
    if (c.contract !== p.assetId) bad('token')
    let call: { to: string; amount: bigint }
    try {
      call = decodeTrc20Transfer(c.data)
    } catch {
      return bad('contract call')
    }
    if (call.to !== p.to) bad('recipient')
    if (call.amount !== p.amount) bad('amount')
    if (d.feeLimit === undefined || d.feeLimit !== p.feeLimit || d.feeLimit > TRON_MAX_FEE_LIMIT) bad('fee_limit')
  }
  return { raw, decoded: d }
}

/** Pure and offline: re-checks the bytes and txID, then signs sha256(raw_data). Signature = r || s || v (v = 27 + recovery), hex. */
export function tronSign(key: Uint8Array, p: TronPrepared): { signature: string; txID: string } {
  verifyTronPrepared(p)
  if (tronAddressFromPublicKey(secp256k1.getPublicKey(key, false)) !== p.from) throw new Error('The key does not belong to the sender address')
  const rec = secp256k1.sign(fromHex(p.txID), key, { prehash: false, format: 'recovered' }) // [recovery, r(32), s(32)]
  const sig = new Uint8Array(65)
  sig.set(rec.subarray(1), 0)
  sig[64] = 27 + rec[0]
  return { signature: toHex(sig), txID: p.txID }
}

/** The address that produced `signature` (r || s || v hex) over `txID`. */
export function tronSigner(txID: string, signature: string): string {
  if (!/^[0-9a-f]{130}$/i.test(signature)) throw new Error('Invalid signature')
  const s = fromHex(signature)
  const v = s[64] >= 27 ? s[64] - 27 : s[64]
  if (v !== 0 && v !== 1) throw new Error('Invalid signature')
  const rec = new Uint8Array(65)
  rec[0] = v
  rec.set(s.subarray(0, 64), 1)
  return tronAddressFromPublicKey(secp256k1.recoverPublicKey(rec, fromHex(txID), { prehash: false }))
}

const BROADCAST_ERRORS: Record<string, string> = {
  SIGERROR: 'The Tron network did not accept the signature',
  BANDWITH_ERROR: 'Not enough TRX for the fee',
  TAPOS_ERROR: 'The transfer is out of date, prepare it again',
  TRANSACTION_EXPIRATION_ERROR: 'Time to confirm ran out, prepare the transfer again',
  TOO_BIG_TRANSACTION_ERROR: 'The Tron network rejected the transfer: the transaction is too large',
  SERVER_BUSY: 'The Tron network is overloaded, try again',
  NO_CONNECTION: 'The Tron network is overloaded, try again',
  NOT_ENOUGH_EFFECTIVE_CONNECTION: 'The Tron network is overloaded, try again',
  BLOCK_UNSOLIDIFIED: 'The Tron network is overloaded, try again'
}

function broadcastError(code: string, message: string): string {
  if (BROADCAST_ERRORS[code]) return BROADCAST_ERRORS[code]
  const m = message.toLowerCase()
  if (code === 'CONTRACT_VALIDATE_ERROR') {
    if (m.includes('does not exist') || m.includes('no owneraccount')) return 'The wallet is not activated on Tron yet: receive some TRX to it first'
    if (m.includes('balance is not sufficient') || m.includes('not sufficient')) return 'Not enough TRX'
  }
  return `The Tron network rejected the transfer${message ? `: ${message}` : ''}`
}

/** Sends the signed transfer; returns its txID. Re-sending the same signed transfer is harmless (same txID). */
export async function tronBroadcast(net: TronNet, p: TronPrepared, signature: string): Promise<string> {
  const { raw } = verifyTronPrepared(p)
  return tronBroadcastRaw(net, raw, p.txID, p.from, signature)
}

/** Sends raw_data the caller has already checked (a transfer above, a staking operation in stake.ts) with its signature. */
export async function tronBroadcastRaw(net: TronNet, raw: Uint8Array, txID: string, from: string, signature: string): Promise<string> {
  const p = { txID, from }
  if (tronSigner(p.txID, signature) !== p.from) throw new Error('The signature is not from the sender address')
  const tx = encodeTronTransaction(raw, fromHex(signature))
  const r = await post<any>(net, '/wallet/broadcasthex', { transaction: toHex(tx) })
  const code = String(r?.code ?? '')
  if (r?.result === true || code === 'DUP_TRANSACTION_ERROR') {
    if (r?.txid && String(r.txid).toLowerCase() !== p.txID) throw new Error('The Tron network returned a different transaction ID')
    return p.txID
  }
  throw new Error(broadcastError(code, nodeMessage(r?.message)))
}

/** 'confirmed' once solidified (about 19 blocks, ~1 min), as Tronscan shows it; 'failed' when the
 *  call failed in a block, or, when `expiration` (TronPrepared.expiration) is given, when the chain
 *  has moved past it without the transfer. */
export async function tronStatus(net: TronNet, txID: string, expiration?: number): Promise<'pending' | 'confirmed' | 'failed'> {
  if (!/^[0-9a-f]{64}$/i.test(txID)) throw new Error('Invalid transaction ID')
  const value = txID.toLowerCase()
  const info = await post<any>(net, '/wallet/gettransactioninfobyid', { value })
  if (info?.id) {
    if (info.result === 'FAILED' || (info.receipt?.result && info.receipt.result !== 'SUCCESS')) return 'failed'
    const solid = await post<any>(net, '/walletsolidity/gettransactioninfobyid', { value })
    return solid?.id ? 'confirmed' : 'pending'
  }
  if (expiration) {
    const head = await tronLatestBlock(net)
    if (head.timestamp > expiration + 60_000) return 'failed'
  }
  return 'pending'
}

/** Internals the staking code (stake.ts) shares: the rate-limited node client, chain fees and free resources. */
/** A GET of TronGrid's /v1 API (account history), paced like every other request to the node. */
export const tronGet = <T = any>(net: TronNet, path: string): Promise<T> => post<T>(net, path, undefined, 2, true)
export { post as tronPost, chainParams as tronChainParams, resources as tronResources, nodeMessage as tronNodeMessage, constantOk as tronConstantOk }

export const tronExplorer = (net: TronNet, txID: string) => `https://${net.testnet ? 'nile.' : ''}tronscan.org/#/transaction/${txID}`
