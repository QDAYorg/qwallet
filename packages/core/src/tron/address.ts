// Tron addresses: 0x41 || last 20 bytes of keccak256(uncompressed public key without the 0x04 byte),
// shown as base58check (double sha256 checksum), which always starts with 'T'.
import { secp256k1 } from '@noble/curves/secp256k1.js'
import { sha256 } from '@noble/hashes/sha2.js'
import { keccak_256 } from '@noble/hashes/sha3.js'
import { createBase58check } from '@scure/base'

const b58check = createBase58check(sha256)
export const TRON_ADDRESS_PREFIX = 0x41
const SHAPE = /^T[1-9A-HJ-NP-Za-km-z]{33}$/

/** 21 bytes (0x41 + 20) -> 'T...' */
export function tronAddressFromBytes(a: Uint8Array): string {
  if (a.length !== 21 || a[0] !== TRON_ADDRESS_PREFIX) throw new Error('Invalid Tron address')
  return b58check.encode(a)
}

/** 'T...' -> 21 bytes (0x41 + 20). Throws on a wrong checksum, length or prefix. */
export function tronAddressToBytes(a: string): Uint8Array {
  if (typeof a !== 'string' || !SHAPE.test(a)) throw new Error('Invalid Tron address')
  let b: Uint8Array
  try {
    b = b58check.decode(a)
  } catch {
    throw new Error('Invalid Tron address')
  }
  if (b.length !== 21 || b[0] !== TRON_ADDRESS_PREFIX) throw new Error('Invalid Tron address')
  return b
}

export function isTronAddress(a: string): boolean {
  try {
    tronAddressToBytes(a)
    return true
  } catch {
    return false
  }
}

/** Address of a secp256k1 public key (33-byte compressed or 65-byte uncompressed). */
export function tronAddressFromPublicKey(pub: Uint8Array): string {
  const full = pub.length === 65 ? pub : secp256k1.Point.fromBytes(pub).toBytes(false)
  if (full.length !== 65 || full[0] !== 4) throw new Error('bad public key')
  const a = new Uint8Array(21)
  a[0] = TRON_ADDRESS_PREFIX
  a.set(keccak_256(full.subarray(1)).subarray(12), 1)
  return tronAddressFromBytes(a)
}
