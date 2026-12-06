// Solana transaction codec: builds legacy messages for our own transfers, decodes legacy and v0
// (address lookup tables) messages from swaps and websites. No Node APIs.
import { ed25519 } from '@noble/curves/ed25519.js'
import { sha256 } from '@noble/hashes/sha2.js'
import { base58 } from '@scure/base'
export { b58, eqBytes } from '../bytes'

const b58 = base58
export type Bytes = Uint8Array

export const SYSTEM_PROGRAM = '11111111111111111111111111111111'
export const TOKEN_PROGRAM = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA'
export const TOKEN_2022_PROGRAM = 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb'
export const ATA_PROGRAM = 'ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL'
export const COMPUTE_BUDGET_PROGRAM = 'ComputeBudget111111111111111111111111111111'

export const pk = (s: string): Bytes => {
  const b = base58.decode(s)
  if (b.length !== 32) throw new Error('address must encode 32 bytes')
  return b
}
const eqBytes = (a: Bytes, b: Bytes) => a.length === b.length && a.every((x, i) => x === b[i])

/** True when the 32 bytes are a valid ed25519 point (a normal wallet), false for PDAs. */
export function isOnCurve(bytes: Bytes): boolean {
  try {
    ed25519.Point.fromBytes(bytes, true)
    return true
  } catch {
    return false
  }
}

export function findProgramAddress(seeds: Bytes[], programId: Bytes): [Bytes, number] {
  const marker = new TextEncoder().encode('ProgramDerivedAddress')
  for (let bump = 255; bump >= 0; bump--) {
    const parts = [...seeds, Uint8Array.of(bump), programId, marker]
    const buf = new Uint8Array(parts.reduce((n, p) => n + p.length, 0))
    let o = 0
    for (const p of parts) {
      buf.set(p, o)
      o += p.length
    }
    const h = sha256(buf)
    if (!isOnCurve(h)) return [h, bump]
  }
  throw new Error('no program address found')
}

/** Associated token account of `owner` for `mint` under the given token program. */
export function getAta(owner: string, mint: string, tokenProgram: string): string {
  return base58.encode(findProgramAddress([pk(owner), pk(tokenProgram), pk(mint)], pk(ATA_PROGRAM))[0])
}

/* ---------- little-endian helpers ---------- */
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
const concat = (...parts: Bytes[]) => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0))
  let o = 0
  for (const p of parts) {
    out.set(p, o)
    o += p.length
  }
  return out
}
function compactU16(n: number): Bytes {
  const out: number[] = []
  let v = n
  for (;;) {
    let byte = v & 0x7f
    v >>= 7
    if (v) byte |= 0x80
    out.push(byte)
    if (!v) return Uint8Array.from(out)
  }
}
function readCompactU16(b: Bytes, o: { i: number }): number {
  let v = 0
  for (let shift = 0; shift < 21; shift += 7) {
    if (o.i >= b.length) throw new Error('message is truncated')
    const x = b[o.i++]
    v |= (x & 0x7f) << shift
    if (!(x & 0x80)) return v
  }
  throw new Error('invalid length in message')
}

/* ---------- instructions ---------- */
export interface AccountMeta {
  pubkey: string
  isSigner: boolean
  isWritable: boolean
}
export interface Instruction {
  programId: string
  keys: AccountMeta[]
  data: Bytes
}

export const ix = {
  systemTransfer: (from: string, to: string, lamports: bigint): Instruction => ({
    programId: SYSTEM_PROGRAM,
    keys: [
      { pubkey: from, isSigner: true, isWritable: true },
      { pubkey: to, isSigner: false, isWritable: true }
    ],
    data: concat(u32(2), u64(lamports))
  }),
  computeUnitLimit: (units: number): Instruction => ({ programId: COMPUTE_BUDGET_PROGRAM, keys: [], data: concat(Uint8Array.of(2), u32(units)) }),
  computeUnitPrice: (microLamports: bigint): Instruction => ({ programId: COMPUTE_BUDGET_PROGRAM, keys: [], data: concat(Uint8Array.of(3), u64(microLamports)) }),
  /** Creates the associated token account if it does not exist yet; no-op otherwise. */
  createAtaIdempotent: (payer: string, owner: string, mint: string, tokenProgram: string): Instruction => ({
    programId: ATA_PROGRAM,
    keys: [
      { pubkey: payer, isSigner: true, isWritable: true },
      { pubkey: getAta(owner, mint, tokenProgram), isSigner: false, isWritable: true },
      { pubkey: owner, isSigner: false, isWritable: false },
      { pubkey: mint, isSigner: false, isWritable: false },
      { pubkey: SYSTEM_PROGRAM, isSigner: false, isWritable: false },
      { pubkey: tokenProgram, isSigner: false, isWritable: false }
    ],
    data: Uint8Array.of(1)
  }),
  transferChecked: (source: string, mint: string, destination: string, owner: string, amount: bigint, decimals: number, tokenProgram: string): Instruction => ({
    programId: tokenProgram,
    keys: [
      { pubkey: source, isSigner: false, isWritable: true },
      { pubkey: mint, isSigner: false, isWritable: false },
      { pubkey: destination, isSigner: false, isWritable: true },
      { pubkey: owner, isSigner: true, isWritable: false }
    ],
    data: concat(Uint8Array.of(12), u64(amount), Uint8Array.of(decimals))
  })
}

/* ---------- legacy message ---------- */
export function compileMessage(feePayer: string, instructions: Instruction[], recentBlockhash: string): Bytes {
  const metas = new Map<string, { s: boolean; w: boolean; order: number }>()
  let order = 0
  const add = (k: string, s: boolean, w: boolean) => {
    const m = metas.get(k)
    if (m) {
      m.s ||= s
      m.w ||= w
    } else metas.set(k, { s, w, order: order++ })
  }
  add(feePayer, true, true)
  for (const i of instructions) {
    for (const k of i.keys) add(k.pubkey, k.isSigner, k.isWritable)
    add(i.programId, false, false)
  }
  const rank = (k: string, m: { s: boolean; w: boolean }) => (k === feePayer ? -1 : m.s ? (m.w ? 0 : 1) : m.w ? 2 : 3)
  const keys = [...metas.entries()].sort((a, b) => rank(a[0], a[1]) - rank(b[0], b[1]) || a[1].order - b[1].order)
  const index = new Map(keys.map(([k], i) => [k, i]))
  const nSig = keys.filter(([, m]) => m.s).length
  const nRoSigned = keys.filter(([, m]) => m.s && !m.w).length
  const nRoUnsigned = keys.filter(([, m]) => !m.s && !m.w).length
  const parts: Bytes[] = [Uint8Array.of(nSig, nRoSigned, nRoUnsigned), compactU16(keys.length), ...keys.map(([k]) => pk(k)), pk(recentBlockhash), compactU16(instructions.length)]
  for (const i of instructions) {
    parts.push(Uint8Array.of(index.get(i.programId)!), compactU16(i.keys.length), Uint8Array.from(i.keys.map((k) => index.get(k.pubkey)!)), compactU16(i.data.length), i.data)
  }
  return concat(...parts)
}

export interface Lookup {
  account: string
  writable: number[]
  readonly: number[]
}
export interface DecodedMessage {
  version: 'legacy' | 0
  numRequiredSignatures: number
  numReadonlySigned: number
  numReadonlyUnsigned: number
  accountKeys: string[]
  recentBlockhash: string
  /** static keys only; accounts loaded from lookup tables come after them (see resolveKeys) */
  instructions: { programIdIndex: number; programId: string; accounts: number[]; data: Bytes }[]
  lookups: Lookup[]
  isSigner(i: number): boolean
  isWritable(i: number): boolean
}

export function decodeMessage(msg: Bytes): DecodedMessage {
  if (msg.length < 3) throw new Error('message is too short')
  let version: 'legacy' | 0 = 'legacy'
  let start = 0
  if (msg[0] & 0x80) {
    if ((msg[0] & 0x7f) !== 0) throw new Error('unknown message version')
    version = 0
    start = 1
  }
  const [nSig, nRoS, nRoU] = msg.slice(start, start + 3)
  const o = { i: start + 3 }
  const nKeys = readCompactU16(msg, o)
  if (nKeys < 1 || nKeys > 64) throw new Error('invalid number of accounts')
  const accountKeys: string[] = []
  for (let k = 0; k < nKeys; k++) {
    if (o.i + 32 > msg.length) throw new Error('message is truncated')
    accountKeys.push(base58.encode(msg.slice(o.i, (o.i += 32))))
  }
  if (o.i + 32 > msg.length) throw new Error('message is truncated')
  const recentBlockhash = base58.encode(msg.slice(o.i, (o.i += 32)))
  const nIx = readCompactU16(msg, o)
  const instructions: DecodedMessage['instructions'] = []
  for (let n = 0; n < nIx; n++) {
    const p = msg[o.i++]
    if (p === undefined || p >= nKeys) throw new Error('invalid program index')
    const na = readCompactU16(msg, o)
    const accounts: number[] = []
    for (let a = 0; a < na; a++) {
      const idx = msg[o.i++]
      if (idx === undefined) throw new Error('message is truncated')
      accounts.push(idx)
    }
    const len = readCompactU16(msg, o)
    if (o.i + len > msg.length) throw new Error('message is truncated')
    instructions.push({ programIdIndex: p, programId: accountKeys[p], accounts, data: msg.slice(o.i, (o.i += len)) })
  }
  const lookups: Lookup[] = []
  if (version === 0) {
    const n = readCompactU16(msg, o)
    for (let k = 0; k < n; k++) {
      if (o.i + 32 > msg.length) throw new Error('message is truncated')
      const account = base58.encode(msg.slice(o.i, (o.i += 32)))
      const nw = readCompactU16(msg, o)
      const writable = Array.from(msg.slice(o.i, (o.i += nw)))
      const nr = readCompactU16(msg, o)
      const readonly = Array.from(msg.slice(o.i, (o.i += nr)))
      lookups.push({ account, writable, readonly })
    }
  }
  if (o.i !== msg.length) throw new Error('extra bytes at the end of the message')
  const loaded = lookups.reduce((n, l) => n + l.writable.length + l.readonly.length, 0)
  for (const ins of instructions) if (ins.accounts.some((a) => a >= nKeys + loaded)) throw new Error('invalid account index')
  if (nSig < 1 || nSig > nKeys || nRoS >= nSig || nRoU > nKeys - nSig) throw new Error('invalid message header')
  return {
    version,
    lookups,
    numRequiredSignatures: nSig,
    numReadonlySigned: nRoS,
    numReadonlyUnsigned: nRoU,
    accountKeys,
    recentBlockhash,
    instructions,
    isSigner: (i) => i < nSig,
    isWritable: (i) => (i < nSig ? i < nSig - nRoS : i < nKeys ? i < nKeys - nRoU : false)
  }
}

/**
 * The same message with another recent blockhash (legacy or v0): only those 32 bytes change, so what the message
 * does stays exactly what was checked. For a message the wallet alone signs, built elsewhere a while ago.
 */
export function withBlockhash(msg: Bytes, blockhash: string): Bytes {
  const m = decodeMessage(msg) // throws on anything malformed
  const bh = base58.decode(blockhash)
  if (bh.length !== 32) throw new Error('invalid blockhash')
  const start = m.version === 0 ? 1 : 0
  const o = { i: start + 3 }
  const nKeys = readCompactU16(msg, o)
  const at = o.i + 32 * nKeys
  const out = Uint8Array.from(msg)
  out.set(bh, at)
  return out
}

/** Address lookup table account data: 56-byte header, then 32-byte addresses. */
export function lookupTableAddresses(data: Bytes): string[] {
  const out: string[] = []
  for (let o = 56; o + 32 <= data.length; o += 32) out.push(base58.encode(data.slice(o, o + 32)))
  return out
}

/** All account keys in index order (static, then loaded writable, then loaded readonly) and their writability. */
export function resolveKeys(m: DecodedMessage, tables: Map<string, string[]>): { keys: string[]; writable: boolean[] } {
  const keys = [...m.accountKeys]
  const writable = keys.map((_, i) => m.isWritable(i))
  const w: string[] = []
  const r: string[] = []
  for (const l of m.lookups) {
    const t = tables.get(l.account)
    if (!t) throw new Error('address lookup table not found: ' + l.account)
    for (const i of l.writable) {
      if (i >= t.length) throw new Error('index outside the address lookup table')
      w.push(t[i])
    }
    for (const i of l.readonly) {
      if (i >= t.length) throw new Error('index outside the address lookup table')
      r.push(t[i])
    }
  }
  return { keys: [...keys, ...w, ...r], writable: [...writable, ...w.map(() => true), ...r.map(() => false)] }
}

/** Split a wire transaction into its signatures and message. */
export function parseTransaction(tx: Bytes): { signatures: Bytes[]; message: Bytes } {
  const o = { i: 0 }
  const n = readCompactU16(tx, o)
  if (n > 32) throw new Error('too many signatures')
  const signatures: Bytes[] = []
  for (let k = 0; k < n; k++) {
    if (o.i + 64 > tx.length) throw new Error('transaction is truncated')
    signatures.push(tx.slice(o.i, (o.i += 64)))
  }
  return { signatures, message: tx.slice(o.i) }
}

/** Wire format: compact count of signatures, the signatures, then the message. */
export function serializeTransaction(signatures: Bytes[], message: Bytes): Bytes {
  return concat(compactU16(signatures.length), ...signatures, message)
}

export const readU64 = (b: Bytes, off: number) => new DataView(b.buffer, b.byteOffset, b.byteLength).getBigUint64(off, true)
export const readU32 = (b: Bytes, off: number) => new DataView(b.buffer, b.byteOffset, b.byteLength).getUint32(off, true)

/** Amount in base units -> decimal string (no float rounding). */
export function formatUnits(raw: bigint, decimals: number): string {
  const neg = raw < 0n
  const s = (neg ? -raw : raw).toString().padStart(decimals + 1, '0')
  const whole = s.slice(0, s.length - decimals) || '0'
  const frac = decimals ? s.slice(s.length - decimals).replace(/0+$/, '') : ''
  return (neg ? '-' : '') + whole + (frac ? '.' + frac : '')
}
/** Decimal string -> base units; throws on more decimals than the token has. */
export function parseUnits(text: string, decimals: number): bigint {
  const t = text.trim().replace(',', '.')
  if (!/^\d+(\.\d+)?$/.test(t)) throw new Error('amount must be a number')
  const [w, f = ''] = t.split('.')
  if (f.length > decimals) throw new Error(`this token has at most ${decimals} decimal places`)
  return BigInt(w + f.padEnd(decimals, '0'))
}

/** The prefix of Solana's off-chain message format: no transaction message can start with 0xff. */
const OFFCHAIN_PREFIX = new Uint8Array([0xff, ...new TextEncoder().encode('solana offchain')])

/**
 * Bytes a site asks to sign "as a message" that could be sent as a transaction from `signer`. A Solana signature over
 * a transaction message is the transaction's signature, so such a "message" would let the site move the money with
 * no fee shown, no limit and no password. A message counts when it decodes as a transaction message, or when it holds
 * the signer's raw 32-byte key at all (text messages carry the address in base58, never the raw bytes). Solana's
 * off-chain message format is allowed: it starts with 0xff, which no transaction can.
 */
export function solMessageIsTransaction(msg: Bytes, signer: string): boolean {
  if (msg.length >= OFFCHAIN_PREFIX.length && OFFCHAIN_PREFIX.every((b, i) => msg[i] === b)) return false
  try {
    const m = decodeMessage(msg)
    if (m.numRequiredSignatures >= 1) return true
  } catch {
    // not a transaction message: look for the raw key below
  }
  let key: Bytes
  try {
    key = base58.decode(signer)
  } catch {
    return false
  }
  if (key.length !== 32) return false
  outer: for (let i = 0; i + 32 <= msg.length; i++) {
    for (let j = 0; j < 32; j++) if (msg[i + j] !== key[j]) continue outer
    return true
  }
  return false
}

/** Why the wallet refuses such a message (both apps). */
export const SOL_MESSAGE_IS_TX = 'The wallet will not sign this: the "message" is a Solana transaction, and the site could send it to move your money'
