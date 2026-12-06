// Pure, offline Zcash v5 (NU5+) transparent transactions: ZIP-244 txid and signature digests (BLAKE2b-256 with
// personalization), serialization, ZIP-317 fee, coin selection and signing. Sapling and Orchard bundles are always
// empty here; their digests are parameters only so the official test vectors (which have them) can be checked.
import { secp256k1 } from '@noble/curves/secp256k1.js'
import { blake2b } from '@noble/hashes/blake2.js'
import { concat, eqBytes, fromHex, toHex } from '../bytes'
import { formatZec, p2pkhScript, hash160, zecCanonicalAddress, zecOutputScript, type ZecNet } from './address'

export const ZEC_TX_HEADER = 0x80000005 // fOverwintered | version 5
export const ZEC_VERSION_GROUP_ID = 0x26a7270a
export const ZEC_SEQUENCE = 0xffffffff // Zcash has no replace-by-fee; zcashd and Zebra use the final sequence
export const ZEC_SIGHASH_ALL = 0x01
/** zcashd's default: a transaction not mined within 40 blocks (~50 min) can never be mined and its coins come back. */
export const ZEC_EXPIRY_DELTA = 40
/** ZIP-317: 5000 zatoshi per logical action, at least 2 actions. */
export const ZEC_MARGINAL_FEE = 5000n
export const ZEC_GRACE_ACTIONS = 2
const P2PKH_STANDARD_INPUT_SIZE = 150
const P2PKH_STANDARD_OUTPUT_SIZE = 34
/** Smallest output we create: below one marginal fee a coin costs more to spend than it is worth. Smaller change goes to the fee. */
export const ZEC_MIN_OUTPUT = 5000n
const MAX_INPUTS = 200 // ~30 KB, far below the 100 KB standard size

export interface ZecUtxo {
  /** txid as explorers show it (byte-reversed digest) */
  txid: string
  vout: number
  value: bigint
}
export interface ZecTxIn extends ZecUtxo {
  /** scriptPubKey of the coin being spent (signed over by ZIP-244) */
  script: Uint8Array
  sequence: number
  scriptSig?: Uint8Array
}
export interface ZecTxOut {
  value: bigint
  script: Uint8Array
}
export interface ZecTx {
  branchId: number
  lockTime: number
  expiryHeight: number
  inputs: ZecTxIn[]
  outputs: ZecTxOut[]
}
/** Sapling and Orchard digests (T.3 and T.4 of ZIP-244). */
export interface ZecShielded {
  sapling: Uint8Array
  orchard: Uint8Array
}

/* ---------------- bytes ---------------- */
function ascii(s: string) {
  const b = new Uint8Array(s.length)
  for (let i = 0; i < s.length; i++) b[i] = s.charCodeAt(i)
  return b
}
const u32 = (n: number) => Uint8Array.from([n & 0xff, (n >>> 8) & 0xff, (n >>> 16) & 0xff, (n >>> 24) & 0xff])
function u64(v: bigint) {
  if (v < 0n || v >= 1n << 64n) throw new Error('bad amount')
  const out = new Uint8Array(8)
  for (let i = 0; i < 8; i++) out[i] = Number((v >> BigInt(8 * i)) & 0xffn)
  return out
}
function compact(n: number) {
  if (n < 0xfd) return Uint8Array.of(n)
  if (n <= 0xffff) return Uint8Array.of(0xfd, n & 0xff, n >>> 8)
  return concat(Uint8Array.of(0xfe), u32(n))
}
const withLen = (b: Uint8Array) => concat(compact(b.length), b)
/** txid as shown <-> bytes as serialized and hashed */
const txidBytes = (txid: string) => fromHex(txid).reverse()
const txidHex = (b: Uint8Array) => toHex(Uint8Array.from(b).reverse())

const H = (personal: string | Uint8Array, ...parts: Uint8Array[]) => blake2b(concat(...parts), { dkLen: 32, personalization: typeof personal === 'string' ? ascii(personal) : personal })

/* ---------------- ZIP-244 digests ---------------- */
// computed on first use, not on import: nothing Zcash-specific runs while the app starts
let empty: ZecShielded | undefined
export const zecEmptyShielded = (): ZecShielded => (empty ??= { sapling: H('ZTxIdSaplingHash'), orchard: H('ZTxIdOrchardHash') })

export const zecHeaderDigest = (tx: ZecTx) => H('ZTxIdHeadersHash', u32(ZEC_TX_HEADER), u32(ZEC_VERSION_GROUP_ID), u32(tx.branchId), u32(tx.lockTime), u32(tx.expiryHeight))

function transparentParts(tx: ZecTx) {
  return {
    prevouts: H('ZTxIdPrevoutHash', ...tx.inputs.flatMap((i) => [txidBytes(i.txid), u32(i.vout)])),
    sequence: H('ZTxIdSequencHash', ...tx.inputs.map((i) => u32(i.sequence))),
    outputs: H('ZTxIdOutputsHash', ...tx.outputs.flatMap((o) => [u64(o.value), withLen(o.script)]))
  }
}
const personalTx = (branchId: number) => concat(ascii('ZcashTxHash_'), u32(branchId))

/** T.2: the transparent part of the txid. */
export function zecTransparentDigest(tx: ZecTx): Uint8Array {
  if (!tx.inputs.length && !tx.outputs.length) return H('ZTxIdTranspaHash')
  const p = transparentParts(tx)
  return H('ZTxIdTranspaHash', p.prevouts, p.sequence, p.outputs)
}

/** The 32-byte txid digest (as hashed; explorers show it byte-reversed, see zecTxid). */
export function zecTxidDigest(tx: ZecTx, shielded: ZecShielded = zecEmptyShielded()): Uint8Array {
  return H(personalTx(tx.branchId), zecHeaderDigest(tx), zecTransparentDigest(tx), shielded.sapling, shielded.orchard)
}
export const zecTxid = (tx: ZecTx, shielded?: ZecShielded) => txidHex(zecTxidDigest(tx, shielded))

/** S.2 with SIGHASH_ALL: the digest the key of transparent input `index` signs. */
export function zecSighash(tx: ZecTx, index: number, shielded: ZecShielded = zecEmptyShielded()): Uint8Array {
  const i = tx.inputs[index]
  if (!i) throw new Error('bad input index')
  const p = transparentParts(tx)
  const amounts = H('ZTxTrAmountsHash', ...tx.inputs.map((x) => u64(x.value)))
  const scripts = H('ZTxTrScriptsHash', ...tx.inputs.map((x) => withLen(x.script)))
  const txin = H('Zcash___TxInHash', txidBytes(i.txid), u32(i.vout), u64(i.value), withLen(i.script), u32(i.sequence))
  const transparent = H('ZTxIdTranspaHash', Uint8Array.of(ZEC_SIGHASH_ALL), p.prevouts, amounts, scripts, p.sequence, p.outputs, txin)
  return H(personalTx(tx.branchId), zecHeaderDigest(tx), transparent, shielded.sapling, shielded.orchard)
}

/* ---------------- serialization ---------------- */
/** v5 bytes with empty Sapling and Orchard bundles. Inputs need their scriptSig. */
export function zecSerialize(tx: ZecTx): Uint8Array {
  return concat(
    u32(ZEC_TX_HEADER),
    u32(ZEC_VERSION_GROUP_ID),
    u32(tx.branchId),
    u32(tx.lockTime),
    u32(tx.expiryHeight),
    compact(tx.inputs.length),
    ...tx.inputs.flatMap((i) => [txidBytes(i.txid), u32(i.vout), withLen(i.scriptSig || new Uint8Array()), u32(i.sequence)]),
    compact(tx.outputs.length),
    ...tx.outputs.flatMap((o) => [u64(o.value), withLen(o.script)]),
    Uint8Array.of(0, 0, 0) // no Sapling spends, no Sapling outputs, no Orchard actions
  )
}

class Reader {
  o = 0
  constructor(public b: Uint8Array) {}
  take(n: number) {
    if (n < 0 || this.o + n > this.b.length) throw new Error('Damaged Zcash transaction')
    const out = this.b.slice(this.o, this.o + n)
    this.o += n
    return out
  }
  u8 = () => this.take(1)[0]
  u32 = () => {
    const x = this.take(4)
    return (x[0] | (x[1] << 8) | (x[2] << 16) | (x[3] << 24)) >>> 0
  }
  u64 = () => this.take(8).reduceRight((v, x) => (v << 8n) | BigInt(x), 0n)
  compact = () => {
    const f = this.u8()
    if (f < 0xfd) return f
    if (f === 0xfd) {
      const x = this.take(2)
      return x[0] | (x[1] << 8)
    }
    if (f === 0xfe) return this.u32()
    throw new Error('Damaged Zcash transaction')
  }
}

/**
 * Header and transparent bundle of a v5 transaction; `end` is where the Sapling bundle starts. Spent-coin
 * amounts and scripts are not in the bytes: inputs come back with value 0 and an empty script.
 */
export function zecParseTransparent(raw: Uint8Array): { tx: ZecTx; end: number } {
  const r = new Reader(raw)
  if (r.u32() !== ZEC_TX_HEADER || r.u32() !== ZEC_VERSION_GROUP_ID) throw new Error('This is not a Zcash v5 transaction')
  const branchId = r.u32()
  const lockTime = r.u32()
  const expiryHeight = r.u32()
  const inputs: ZecTxIn[] = []
  for (let n = r.compact(), k = 0; k < n; k++) {
    const txid = txidHex(r.take(32))
    const vout = r.u32()
    const scriptSig = r.take(r.compact())
    inputs.push({ txid, vout, value: 0n, script: new Uint8Array(), scriptSig, sequence: r.u32() })
  }
  const outputs: ZecTxOut[] = []
  for (let n = r.compact(), k = 0; k < n; k++) {
    const value = r.u64()
    outputs.push({ value, script: r.take(r.compact()) })
  }
  return { tx: { branchId, lockTime, expiryHeight, inputs, outputs }, end: r.o }
}

/** A transparent-only v5 transaction (what this wallet signs); anything with shielded parts is refused. */
export function zecParse(raw: Uint8Array): ZecTx {
  const { tx, end } = zecParseTransparent(raw)
  if (raw.length !== end + 3 || raw[end] || raw[end + 1] || raw[end + 2]) throw new Error('This Zcash transaction has a shielded part: the wallet does not sign those')
  return tx
}

/* ---------------- ZIP-317 fee and coin selection ---------------- */
// worst-case P2PKH scriptSig: push(73-byte DER signature + hash type) + push(33-byte key)
const P2PKH_INPUT_SIZE = 32 + 4 + 1 + (1 + 73 + 1 + 33) + 4

/** Conventional fee (ZIP-317) of a transaction spending `inputs` P2PKH coins into outputs with these script lengths. */
export function zecFee(inputs: number, outputScriptLengths: number[]): bigint {
  const inSize = inputs * P2PKH_INPUT_SIZE
  const outSize = outputScriptLengths.reduce((s, l) => s + 8 + compact(l).length + l, 0)
  const actions = Math.max(Math.ceil(inSize / P2PKH_STANDARD_INPUT_SIZE), Math.ceil(outSize / P2PKH_STANDARD_OUTPUT_SIZE))
  return ZEC_MARGINAL_FEE * BigInt(Math.max(ZEC_GRACE_ACTIONS, actions))
}

export const E_FUNDS_FEE = 'Not enough ZEC to cover the fee'
export const E_FUNDS = 'Not enough ZEC'
const tooSmall = () => new Error(`The amount is too small: send at least ${formatZec(ZEC_MIN_OUTPUT)} ZEC`)

/**
 * Largest-first selection. Coins worth no more than one marginal fee are skipped. Change below ZEC_MIN_OUTPUT
 * goes to the fee instead of creating a coin nobody can afford to spend. 'max' sends every coin minus the fee.
 */
export function zecSelectCoins(utxos: ZecUtxo[], o: { amount: bigint | 'max'; toScript: Uint8Array; changeScript: Uint8Array }): { inputs: ZecUtxo[]; amount: bigint; fee: bigint; change: bigint } {
  const to = o.toScript.length
  const sorted = [...utxos].sort((a, b) => (a.value === b.value ? (a.txid + ':' + a.vout < b.txid + ':' + b.vout ? -1 : 1) : a.value > b.value ? -1 : 1))
  const economic = sorted.filter((u) => u.value > ZEC_MARGINAL_FEE)
  if (o.amount === 'max') {
    const inputs = economic.slice(0, MAX_INPUTS)
    const total = inputs.reduce((s, u) => s + u.value, 0n)
    const fee = zecFee(inputs.length, [to])
    const amount = total - fee
    if (!inputs.length || amount < ZEC_MIN_OUTPUT) throw new Error(E_FUNDS_FEE)
    return { inputs, amount, fee, change: 0n }
  }
  const amount = o.amount
  if (amount <= 0n) throw new Error('The amount must be more than zero')
  if (amount < ZEC_MIN_OUTPUT) throw tooSmall()
  if (amount > utxos.reduce((s, u) => s + u.value, 0n)) throw new Error(E_FUNDS)
  const picked: ZecUtxo[] = []
  let total = 0n
  for (const u of economic) {
    if (picked.length >= MAX_INPUTS) throw new Error('Too many small coins for one transaction: send a smaller amount')
    picked.push(u)
    total += u.value
    const withChange = zecFee(picked.length, [to, o.changeScript.length])
    if (total >= amount + withChange) {
      const change = total - amount - withChange
      return change >= ZEC_MIN_OUTPUT ? { inputs: picked, amount, fee: withChange, change } : { inputs: picked, amount, fee: total - amount, change: 0n }
    }
    if (total >= amount + zecFee(picked.length, [to])) return { inputs: picked, amount, fee: total - amount, change: 0n }
  }
  throw new Error(E_FUNDS_FEE)
}

/* ---------------- signing ---------------- */
/**
 * Signs every input of `tx` with `key` (each must spend a P2PKH coin of this key) and returns the
 * serialized transaction. Signatures are deterministic (RFC 6979, low S), as Trezor and zcashd make them.
 */
export function zecSignTx(tx: ZecTx, key: Uint8Array): { raw: Uint8Array; txid: string } {
  const pub = secp256k1.getPublicKey(key, true)
  const own = p2pkhScript(hash160(pub))
  const signed: ZecTx = { ...tx, inputs: tx.inputs.map((i) => ({ ...i })) }
  signed.inputs.forEach((i, idx) => {
    if (!eqBytes(i.script, own)) throw new Error('A coin belongs to another address')
    const sig = secp256k1.sign(zecSighash(tx, idx), key, { prehash: false, format: 'der', lowS: true })
    i.scriptSig = concat(Uint8Array.of(sig.length + 1), sig, Uint8Array.of(ZEC_SIGHASH_ALL), Uint8Array.of(pub.length), pub)
  })
  return { raw: zecSerialize(signed), txid: zecTxid(tx) }
}

export interface ZecPrepared {
  from: string
  to: string
  amount: bigint
  fee: bigint
  change: bigint
  inputs: ZecUtxo[]
  /** consensus branch of the next block (from the node), e.g. 0x77190ad9 for NU7 */
  branchId: number
  /** chain tip when prepared, and the last block that may include the transaction */
  height: number
  expiryHeight: number
}

const fail = (m: string): never => {
  throw new Error(m)
}

/**
 * Builds and signs the transfer `p` describes, offline. The signed bytes are parsed back and compared with `p`
 * (inputs, outputs, fee, expiry) and every signature is verified against its digest before anything is returned.
 */
export function zecSign(net: ZecNet, key: Uint8Array, p: ZecPrepared): { hex: string; txid: string } {
  const from = zecCanonicalAddress(p.from, net.testnet, 'sender address')
  const to = zecCanonicalAddress(p.to, net.testnet, 'recipient address')
  const pub = secp256k1.getPublicKey(key, true)
  const own = p2pkhScript(hash160(pub))
  if (!eqBytes(zecOutputScript(from, net.testnet), own)) fail('The key does not match the sender address')
  const toScript = zecOutputScript(to, net.testnet)

  if (!p.inputs.length) fail('No coins to send')
  if (p.inputs.length > MAX_INPUTS) fail('Too many coins in one transaction')
  const seen = new Set<string>()
  for (const i of p.inputs) {
    if (!/^[0-9a-f]{64}$/i.test(i.txid) || !Number.isInteger(i.vout) || i.vout < 0 || i.vout > 0xffffffff || typeof i.value !== 'bigint' || i.value <= 0n) fail('Damaged coin data')
    const k = i.txid.toLowerCase() + ':' + i.vout
    if (seen.has(k)) fail('The same coin is listed twice')
    seen.add(k)
  }
  if (!Number.isInteger(p.branchId) || p.branchId <= 0 || p.branchId > 0xffffffff) fail('Invalid Zcash network version ID')
  if (!Number.isInteger(p.height) || !Number.isInteger(p.expiryHeight) || p.expiryHeight <= p.height || p.expiryHeight > p.height + ZEC_EXPIRY_DELTA || p.expiryHeight >= 500_000_000) fail('Invalid transaction expiry height')
  if (typeof p.amount !== 'bigint' || p.amount < ZEC_MIN_OUTPUT) throw tooSmall()
  if (typeof p.change !== 'bigint' || p.change < 0n || (p.change > 0n && p.change < ZEC_MIN_OUTPUT)) fail('Invalid change amount')
  const total = p.inputs.reduce((s, i) => s + i.value, 0n)
  if (typeof p.fee !== 'bigint' || total !== p.amount + p.fee + p.change) fail('The coins do not add up to the amount, change and fee')
  const outLens = p.change > 0n ? [toScript.length, own.length] : [toScript.length]
  if (p.fee < zecFee(p.inputs.length, outLens)) fail('The fee is below the ZIP-317 minimum')
  // absorbed dust change is the only reason to pay more than the conventional fee
  if (p.fee > zecFee(p.inputs.length, [toScript.length, own.length]) + ZEC_MIN_OUTPUT) fail('The fee is suspiciously high')

  const tx: ZecTx = {
    branchId: p.branchId,
    lockTime: 0,
    expiryHeight: p.expiryHeight,
    inputs: p.inputs.map((i) => ({ txid: i.txid.toLowerCase(), vout: i.vout, value: i.value, script: own, sequence: ZEC_SEQUENCE })),
    outputs: p.change > 0n ? [{ value: p.amount, script: toScript }, { value: p.change, script: own }] : [{ value: p.amount, script: toScript }]
  }
  const { raw, txid } = zecSignTx(tx, key)

  // independent re-read of the final bytes
  const back = zecParse(raw)
  const differs = () => fail('The signed transaction does not match the prepared one')
  if (back.branchId !== p.branchId || back.expiryHeight !== p.expiryHeight || back.lockTime !== 0) differs()
  if (back.inputs.length !== tx.inputs.length || back.outputs.length !== tx.outputs.length) differs()
  let outSum = 0n
  back.outputs.forEach((o, idx) => {
    if (!eqBytes(o.script, tx.outputs[idx].script) || o.value !== tx.outputs[idx].value) differs()
    outSum += o.value
  })
  if (total - outSum !== p.fee) fail('The fee of the signed transaction does not match the prepared one')
  // put back what the bytes do not carry (amounts and scripts of the spent coins), then check each signature
  const full: ZecTx = { ...back, inputs: back.inputs.map((x, idx) => ({ ...x, value: tx.inputs[idx].value, script: own })) }
  back.inputs.forEach((x, idx) => {
    if (x.txid !== tx.inputs[idx].txid || x.vout !== tx.inputs[idx].vout || x.sequence !== ZEC_SEQUENCE) differs()
    const s = x.scriptSig!
    const sigLen = s[0]
    const sig = s.slice(1, sigLen)
    const keyPart = s.slice(1 + sigLen)
    if (s[sigLen] !== ZEC_SIGHASH_ALL || keyPart[0] !== 33 || !eqBytes(keyPart.slice(1), pub) || keyPart.length !== 34) differs()
    if (!secp256k1.verify(sig, zecSighash(full, idx), pub, { prehash: false, format: 'der', lowS: true })) fail('The transaction signature failed verification')
  })
  if (zecTxid(full) !== txid) differs()
  return { hex: toHex(raw), txid }
}
