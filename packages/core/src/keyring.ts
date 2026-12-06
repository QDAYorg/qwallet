// What the vault encrypts: the phrase's entropy alone (16 or 32 bytes, as before), or the entropy together with
// private keys imported one by one. Binary, so every secret byte can be wiped after use.
//
// Layout of the extended form:
//   0xA1 | entropy length (16 or 32) | entropy | number of keys | per key: network (0 Solana, 1 EVM) | wallet number (u32 LE) | key (32)
// Its length is 19 + 37n or 35 + 37n, never 16 or 32, so the two forms cannot be confused.

export type KeyNetwork = 'solana' | 'evm'
/** An imported private key and the wallet number it belongs to. */
export interface StoredKey {
  index: number
  network: KeyNetwork
  /** 32 bytes: the ed25519 seed (Solana) or the secp256k1 scalar (EVM) */
  key: Uint8Array
}
export interface Keyring {
  entropy: Uint8Array
  keys: StoredKey[]
}

const MAGIC = 0xa1
const NET: KeyNetwork[] = ['solana', 'evm']
const MAX_KEYS = 200

export function encodeKeyring(entropy: Uint8Array, keys: StoredKey[]): Uint8Array {
  if (entropy.length !== 16 && entropy.length !== 32) throw new Error('bad entropy length')
  if (!keys.length) return Uint8Array.from(entropy)
  if (keys.length > MAX_KEYS) throw new Error('Too many imported keys')
  const out = new Uint8Array(3 + entropy.length + 37 * keys.length)
  out[0] = MAGIC
  out[1] = entropy.length
  out.set(entropy, 2)
  let o = 2 + entropy.length
  out[o++] = keys.length
  const view = new DataView(out.buffer)
  for (const k of keys) {
    if (k.key.length !== 32) throw new Error('bad key length')
    if (!Number.isSafeInteger(k.index) || k.index < 0 || k.index > 0xffffffff) throw new Error('bad wallet number')
    out[o] = NET.indexOf(k.network)
    if (out[o] > 1) throw new Error('bad network')
    view.setUint32(o + 1, k.index, true)
    out.set(k.key, o + 5)
    o += 37
  }
  return out
}

/** Splits a decrypted payload. The result holds copies: the caller wipes both the payload and the result. */
export function decodeKeyring(raw: Uint8Array): Keyring {
  if (raw.length === 16 || raw.length === 32) return { entropy: Uint8Array.from(raw), keys: [] }
  if (raw.length < 3 || raw[0] !== MAGIC || (raw[1] !== 16 && raw[1] !== 32)) throw new Error('bad payload')
  const n = raw[2 + raw[1]]
  let o = 3 + raw[1]
  if (n === undefined || raw.length !== o + 37 * n) throw new Error('bad payload length')
  const view = new DataView(raw.buffer, raw.byteOffset, raw.byteLength)
  const keys: StoredKey[] = []
  for (let i = 0; i < n; i++, o += 37) {
    const network = NET[raw[o]]
    if (!network) throw new Error('bad network')
    keys.push({ network, index: view.getUint32(o + 1, true), key: raw.slice(o + 5, o + 37) })
  }
  return { entropy: raw.slice(2, 2 + raw[1]), keys }
}

export const wipeKeyring = (k?: Keyring | null) => {
  if (!k) return
  k.entropy.fill(0)
  for (const x of k.keys) x.key.fill(0)
}

/** Imported keys alone, for session storage between worker restarts (same per-key layout, no entropy). */
export function encodeStoredKeys(keys: StoredKey[]): Uint8Array {
  const all = encodeKeyring(new Uint8Array(16), keys)
  const out = all.length === 16 ? new Uint8Array(0) : all.slice(18)
  all.fill(0)
  return out
}
export function decodeStoredKeys(raw: Uint8Array): StoredKey[] {
  if (!raw.length) return []
  const all = new Uint8Array(18 + raw.length)
  all[0] = MAGIC
  all[1] = 16
  all.set(raw, 18)
  try {
    return decodeKeyring(all).keys
  } finally {
    all.fill(0)
  }
}
