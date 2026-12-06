// ML-DSA-44 public-key preparation for the on-chain verifier (contracts/src/mldsa, Fireblocks evm-ml-dsa-verifier).
// A TypeScript port of its prepare/prepare.py: the verifier reads tr, NTT(2^d * t1) and ExpandA(rho) straight out of
// a data contract instead of expanding the 1,312-byte key on chain. Same bytes as the Python for the same key
// (checked in tests against a fixture made by prepare.py).
import { shake128, shake256 } from '@noble/hashes/sha3.js'

const Q = 8380417
const N = 256
const D = 13
const K = 4
const L = 4
export const PK_LEN = 1312
export const SIG_LEN = 2420
export const BLOB_LEN = 20545

const brv8 = (i: number) => parseInt(i.toString(2).padStart(8, '0').split('').reverse().join(''), 2)
const powMod = (b: number, e: number) => {
  let r = 1n
  let x = BigInt(b)
  let k = e
  const q = BigInt(Q)
  while (k > 0) {
    if (k & 1) r = (r * x) % q
    x = (x * x) % q
    k >>= 1
  }
  return Number(r)
}
let ZETAS: number[] | undefined
const zetas = () => (ZETAS ??= Array.from({ length: 256 }, (_, i) => powMod(1753, brv8(i))))

const mulMod = (a: number, b: number) => Number((BigInt(a) * BigInt(b)) % BigInt(Q))

/** FIPS 204 Algorithm 41 (NTT), standard coefficient order. */
export function ntt(a: number[]): number[] {
  const w = a.slice()
  const z = zetas()
  let m = 0
  for (let len = 128; len >= 1; len >>= 1) {
    for (let start = 0; start < N; start += 2 * len) {
      const zeta = z[++m]
      for (let j = start; j < start + len; j++) {
        const t = mulMod(zeta, w[j + len])
        w[j + len] = (w[j] - t + Q) % Q
        w[j] = (w[j] + t) % Q
      }
    }
  }
  return w
}

/** FIPS 204 Algorithm 30: rejection sampling of one NTT-domain polynomial from SHAKE128(seed). */
function rejNttPoly(seed: Uint8Array): number[] {
  for (let want = 3 * N + 96; ; want *= 2) {
    const buf = shake128(seed, { dkLen: want })
    const out: number[] = []
    for (let i = 0; i + 3 <= buf.length && out.length < N; i += 3) {
      const v = buf[i] | (buf[i + 1] << 8) | ((buf[i + 2] & 0x7f) << 16)
      if (v < Q) out.push(v)
    }
    if (out.length === N) return out
  }
}

function pkDecode(pk: Uint8Array): { rho: Uint8Array; t1: number[][] } {
  if (pk.length !== PK_LEN) throw new Error(`ML-DSA-44 public key must be ${PK_LEN} bytes`)
  const rho = pk.slice(0, 32)
  const t1: number[][] = []
  for (let r = 0; r < K; r++) {
    const chunk = pk.subarray(32 + 320 * r, 32 + 320 * (r + 1))
    const row: number[] = []
    for (let i = 0; i < N; i++) {
      // 10-bit little-endian fields
      const bit = 10 * i
      const byte = bit >> 3
      const v = (chunk[byte] | (chunk[byte + 1] << 8) | ((chunk[byte + 2] ?? 0) << 16)) >> (bit & 7)
      row.push(v & 0x3ff)
    }
    t1.push(row)
  }
  return { rho, t1 }
}

/** 32 big-endian words, word w holding coefficients 8w..8w+7 in 32-bit fields, LSB first. */
function compact32(coeffs: number[], out: Uint8Array, off: number) {
  for (let w = 0; w < 32; w++) {
    for (let s = 0; s < 8; s++) {
      const c = coeffs[8 * w + s] >>> 0
      // field s sits at bits [32s, 32s+32) of the big-endian word, i.e. bytes [28-4s, 32-4s)
      const p = off + 32 * w + 28 - 4 * s
      out[p] = c >>> 24
      out[p + 1] = (c >>> 16) & 0xff
      out[p + 2] = (c >>> 8) & 0xff
      out[p + 3] = c & 0xff
    }
  }
}

/**
 * The 20,545-byte blob the verifier reads: 0x00 || tr || NTT(2^d t1) || ExpandA(rho).
 * Only ever call it on a key this wallet derived itself: the verifier trusts the blob (docs/SAFETY.md S1 upstream).
 */
export function prepareBlob(pk: Uint8Array): Uint8Array {
  const { rho, t1 } = pkDecode(pk)
  const out = new Uint8Array(BLOB_LEN)
  out.set(shake256(pk, { dkLen: 64 }), 1)
  let off = 65
  for (let i = 0; i < K; i++) {
    compact32(ntt(t1[i].map((c) => mulMod(c, 1 << D))), out, off)
    off += 1024
  }
  const seed = new Uint8Array(34)
  seed.set(rho)
  for (let i = 0; i < K; i++) {
    for (let j = 0; j < L; j++) {
      seed[32] = j
      seed[33] = i
      compact32(rejNttPoly(seed), out, off)
      off += 1024
    }
  }
  return out
}
