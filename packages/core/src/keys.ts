// One seed -> a Solana key (SLIP-0010 ed25519) and an EVM key (BIP32 secp256k1), on the paths
// Phantom, Solflare, OKX and MetaMask use, so the paper phrase restores the same addresses elsewhere.
import { ed25519 } from '@noble/curves/ed25519.js'
import { secp256k1 } from '@noble/curves/secp256k1.js'
import { hmac } from '@noble/hashes/hmac.js'
import { sha512 } from '@noble/hashes/sha2.js'
import { keccak_256 } from '@noble/hashes/sha3.js'
import { HDKey } from '@scure/bip32'
import { entropyToMnemonic, mnemonicToSeedSync } from '@scure/bip39'
import { wordlist } from '@scure/bip39/wordlists/english.js'
import { b58, toHex, utf8, wipe } from './bytes'
import { deriveExtra, wipeExtra, type ExtraKeys } from './multi'

export const SOL_PATH = "m/44'/501'/0'/0'"
export const EVM_PATH = "m/44'/60'/0'/0/0"
/** Wallet number N on one phrase, as Phantom (Solana) and MetaMask (EVM) count them. */
export const solPath = (account = 0) => `m/44'/501'/${account}'/0'`
export const evmPath = (account = 0) => `m/44'/60'/0'/0/${account}`

export function slip10(seed: Uint8Array, path: string): { key: Uint8Array; chainCode: Uint8Array } {
  if (!/^m(\/\d+')*$/.test(path)) throw new Error('ed25519 supports hardened paths only')
  let I = hmac(sha512, utf8('ed25519 seed'), seed)
  let key = I.slice(0, 32)
  let chainCode = I.slice(32)
  wipe(I)
  for (const seg of path.split('/').slice(1)) {
    const data = new Uint8Array(37)
    data.set(key, 1)
    new DataView(data.buffer).setUint32(33, (parseInt(seg, 10) + 0x80000000) >>> 0)
    I = hmac(sha512, chainCode, data)
    wipe(key, chainCode, data)
    key = I.slice(0, 32)
    chainCode = I.slice(32)
    wipe(I)
  }
  return { key, chainCode }
}

export function checksumAddress(addr20: Uint8Array): `0x${string}` {
  const lower = toHex(addr20)
  const h = keccak_256(utf8(lower))
  let out = '0x'
  for (let i = 0; i < 40; i++) {
    const nibble = (h[i >> 1] >> (i % 2 ? 0 : 4)) & 0xf
    out += nibble >= 8 ? lower[i].toUpperCase() : lower[i]
  }
  return out as `0x${string}`
}

export interface Keys {
  sol: { key: Uint8Array; pub: Uint8Array; address: string }
  evm: { key: Uint8Array; address: `0x${string}` }
  /** Bitcoin (mainnet and testnet paths), Tron and TON */
  extra: ExtraKeys
  /** wallet number on the phrase */
  account: number
}

/** The 64-byte BIP39 seed (PBKDF2, the slow step: compute once, then derive wallets from it). */
export const seedFromEntropy = (entropy: Uint8Array) => mnemonicToSeedSync(entropyToMnemonic(entropy, wordlist), '')

/** All keys of wallet number `account` (0 is the first) on the phrase behind `entropy`. */
export function deriveKeys(entropy: Uint8Array, account = 0): Keys {
  const seed = seedFromEntropy(entropy)
  try {
    return deriveKeysFromSeed(seed, account)
  } finally {
    wipe(seed)
  }
}

/** Same as deriveKeys from an already computed seed (fast: no PBKDF2). The seed is not wiped. */
export function deriveKeysFromSeed(seed: Uint8Array, account = 0): Keys {
  const s = slip10(seed, solPath(account))
  wipe(s.chainCode)
  const pub = ed25519.getPublicKey(s.key)
  const hd = HDKey.fromMasterSeed(seed).derive(evmPath(account))
  const ek = Uint8Array.from(hd.privateKey!)
  hd.wipePrivateData()
  const extra = deriveExtra(seed, account)
  const epub = secp256k1.getPublicKey(ek, false)
  return { sol: { key: s.key, pub, address: b58.encode(pub) }, evm: { key: ek, address: checksumAddress(keccak_256(epub.slice(1)).slice(12)) }, extra, account }
}

export const wipeKeys = (k?: Keys | null) => k && (wipe(k.sol.key, k.evm.key), wipeExtra(k.extra))
export const solSign = (message: Uint8Array, key: Uint8Array) => ed25519.sign(message, key)
export const solVerify = (sig: Uint8Array, message: Uint8Array, pub: Uint8Array) => ed25519.verify(sig, message, pub)
