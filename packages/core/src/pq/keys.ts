// Keys of a QDAY quantum account, derived from the same recovery phrase as the rest of the wallet.
// Nothing new is stored: the phrase restores the quantum account too.
//
//  owner  secp256k1, BIP32 m/44'/4663'/{account}'/0/0. A key of its own, never the EOA key the wallet already uses
//         on EVM chains, so the two never sign for each other.
//  mldsa  ML-DSA-44 (FIPS 204). Its 32-byte KeyGen seed is HMAC-SHA512("QDAY ML-DSA-44 v1", k)[0..32], where k is
//         the SLIP-0010 hardened key at m/44'/4663'/{account}'/1'. Deterministic, so the same phrase always gives the
//         same public key, the same prepared blob and the same account address.
import { ml_dsa44 } from '@noble/post-quantum/ml-dsa.js'
import { secp256k1 } from '@noble/curves/secp256k1.js'
import { hmac } from '@noble/hashes/hmac.js'
import { sha512 } from '@noble/hashes/sha2.js'
import { keccak_256 } from '@noble/hashes/sha3.js'
import { HDKey } from '@scure/bip32'
import { utf8, wipe } from '../bytes'
import { checksumAddress, seedFromEntropy, slip10 } from '../keys'

export const QUANTUM_COIN = 4663
export const ownerPath = (account = 0) => `m/44'/${QUANTUM_COIN}'/${account}'/0/0`
export const mldsaPath = (account = 0) => `m/44'/${QUANTUM_COIN}'/${account}'/1'`
const MLDSA_LABEL = utf8('QDAY ML-DSA-44 v1')

export interface QuantumKeys {
  owner: { key: Uint8Array; address: `0x${string}` }
  mldsa: { secretKey: Uint8Array; publicKey: Uint8Array }
  /** wallet number on the phrase */
  account: number
}

export function deriveQuantumKeys(entropy: Uint8Array, account = 0): QuantumKeys {
  const seed = seedFromEntropy(entropy)
  try {
    return deriveQuantumKeysFromSeed(seed, account)
  } finally {
    wipe(seed)
  }
}

/** Same from an already computed BIP39 seed (no PBKDF2). The seed is not wiped. */
export function deriveQuantumKeysFromSeed(seed: Uint8Array, account = 0): QuantumKeys {
  if (!Number.isInteger(account) || account < 0 || account >= 0x80000000) throw new Error('Bad wallet number')
  const hd = HDKey.fromMasterSeed(seed).derive(ownerPath(account))
  const ok = Uint8Array.from(hd.privateKey!)
  hd.wipePrivateData()
  const pub = secp256k1.getPublicKey(ok, false)

  const s = slip10(seed, mldsaPath(account))
  const mac = hmac(sha512, MLDSA_LABEL, s.key)
  const xi = mac.slice(0, 32)
  wipe(s.key, s.chainCode, mac)
  const { secretKey, publicKey } = ml_dsa44.keygen(xi)
  wipe(xi)

  return { owner: { key: ok, address: checksumAddress(keccak_256(pub.slice(1)).slice(12)) }, mldsa: { secretKey, publicKey }, account }
}

export const wipeQuantumKeys = (k?: QuantumKeys | null) => k && wipe(k.owner.key, k.mldsa.secretKey)

/**
 * The 2,485-byte account signature over a 32-byte digest: ECDSA(owner) r||s||v, then ML-DSA-44.
 * `random` false makes the ML-DSA half deterministic (tests); the default is hedged randomness per FIPS 204.
 */
export function signDigest(k: QuantumKeys, digest: Uint8Array, opts: { random?: boolean } = {}): Uint8Array {
  if (digest.length !== 32) throw new Error('Digest must be 32 bytes')
  const ec = secp256k1.sign(digest, k.owner.key, { prehash: false, lowS: true, format: 'recovered' })
  // noble 2.x 'recovered' format is recovery || r || s; the account wants r || s || v (27/28)
  const out = new Uint8Array(65 + 2420)
  out.set(ec.subarray(1, 65), 0)
  out[64] = 27 + ec[0]
  const pq = ml_dsa44.sign(digest, k.mldsa.secretKey, opts.random === false ? { extraEntropy: false } : {})
  out.set(pq, 65)
  return out
}
