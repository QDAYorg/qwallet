// Zcash transparent keys and addresses. One BIP44 P2PKH account from the same BIP39 seed (coin 133, testnet 1),
// so the phrase restores the same t1 address in Zashi, Ywallet, Trezor and Ledger. Shielded addresses are not handled.
import { secp256k1 } from '@noble/curves/secp256k1.js'
import { ripemd160 } from '@noble/hashes/legacy.js'
import { sha256 } from '@noble/hashes/sha2.js'
import { HDKey } from '@scure/bip32'
import { bech32m, createBase58check } from '@scure/base'

export const ZEC_PATH_MAIN = "m/44'/133'/0'/0/0"
export const ZEC_PATH_TEST = "m/44'/1'/0'/0/0"
/** Account N of the phrase: m/44'/133'/N'/0/0 (testnet m/44'/1'/N'/0/0). */
export const zecPath = (testnet: boolean, account = 0) => `m/44'/${testnet ? 1 : 133}'/${account}'/0/0`

/**
 * `rpc` replaces the public servers with your own Zebra or zcashd node (JSON-RPC with the address index):
 * balances, coins, chain info, broadcast and status then all come from it.
 */
export interface ZecNet {
  testnet: boolean
  rpc?: string
}

const b58c = createBase58check(sha256)
// two-byte base58check prefixes: t1 / t3 on mainnet, tm / t2 on testnet (and regtest)
const PKH = { main: [0x1c, 0xb8], test: [0x1d, 0x25] }
const SH = { main: [0x1c, 0xbd], test: [0x1c, 0xba] }
// ZIP-320 TEX: a P2PKH key hash that must only be paid from transparent coins (exchanges ask for it)
const TEX = { main: 'tex', test: 'textest' }

export interface ZecDecoded {
  type: 'pkh' | 'sh'
  hash: Uint8Array
  tex: boolean
}

/** Shielded (Sprout zc/zt, Sapling zs/ztestsapling) and unified (u1/utest1) addresses: refused with their own message. */
export const isShieldedZec = (a: string) => /^(zs1|ztestsapling1|u1|utest1|zregtestsapling1|uregtest1)[0-9a-z]{20,}$/i.test(a.trim()) || /^z[ct][1-9A-HJ-NP-Za-km-z]{90,}$/.test(a.trim())

/** Decoded transparent address of the given network; throws on anything else. */
export function zecDecode(a: string, testnet: boolean): ZecDecoded {
  if (typeof a !== 'string' || a.length < 30 || a.length > 90) throw new Error('bad address')
  const net = testnet ? 'test' : 'main'
  if (/^tex/i.test(a)) {
    const d = bech32m.decode(a as `${string}1${string}`, 90)
    if (d.prefix !== TEX[net]) throw new Error('wrong network')
    const hash = bech32m.fromWords(d.words)
    if (hash.length !== 20) throw new Error('bad length')
    return { type: 'pkh', hash, tex: true }
  }
  const b = b58c.decode(a)
  if (b.length !== 22) throw new Error('bad length')
  const p = [b[0], b[1]]
  const is = (x: number[]) => x[0] === p[0] && x[1] === p[1]
  if (is(PKH[net])) return { type: 'pkh', hash: b.slice(2), tex: false }
  if (is(SH[net])) return { type: 'sh', hash: b.slice(2), tex: false }
  throw new Error('wrong prefix')
}

/** t1… / t3… / tex1… on mainnet, tm… / t2… / textest1… on testnet. */
export function isZcashAddress(a: string, testnet: boolean): boolean {
  try {
    zecDecode(a, testnet)
    return true
  } catch {
    return false
  }
}

const netWord = (testnet: boolean) => (testnet ? 'testnet' : 'mainnet')
/** Error text for an address that is not a transparent address of this network, or null if it is one. */
export function zecAddressError(a: string, testnet: boolean, what = 'address'): string | null {
  if (isZcashAddress(a, testnet)) return null
  if (isShieldedZec(a)) return `Shielded Zcash addresses (z… and u…) are not supported: use a transparent ${what} (${testnet ? 'tm…' : 't1…'})`
  if (isZcashAddress(a, !testnet)) return `This ${what} is on Zcash ${netWord(!testnet)}, but ${netWord(testnet)} is selected`
  return `Invalid Zcash ${what}`
}

/** Address in canonical form (TEX lowercased); throws a message the UI can show. */
export function zecCanonicalAddress(a: string, testnet: boolean, what = 'address'): string {
  const e = zecAddressError(typeof a === 'string' ? a.trim() : a, testnet, what)
  if (e) throw new Error(e)
  const s = a.trim()
  return /^tex/i.test(s) ? s.toLowerCase() : s
}

/** The plain t1/t3 (tm/t2) form of an address: a TEX address and its P2PKH twin are the same recipient. */
export function zecPlainAddress(a: string, testnet: boolean): string {
  const d = zecDecode(a.trim(), testnet)
  if (!d.tex) return a.trim()
  return b58c.encode(Uint8Array.from([...PKH[testnet ? 'test' : 'main'], ...d.hash]))
}

export const p2pkhScript = (hash: Uint8Array) => Uint8Array.from([0x76, 0xa9, 0x14, ...hash, 0x88, 0xac])
export const p2shScript = (hash: Uint8Array) => Uint8Array.from([0xa9, 0x14, ...hash, 0x87])

/** scriptPubKey an output to this address carries. */
export function zecOutputScript(a: string, testnet: boolean): Uint8Array {
  const d = zecDecode(a.trim(), testnet)
  return d.type === 'pkh' ? p2pkhScript(d.hash) : p2shScript(d.hash)
}

export const hash160 = (b: Uint8Array) => ripemd160(sha256(b))
export const zecAddressFromPub = (pub33: Uint8Array, testnet: boolean): string => b58c.encode(Uint8Array.from([...PKH[testnet ? 'test' : 'main'], ...hash160(pub33)]))
export const zecAddressFromKey = (key: Uint8Array, testnet: boolean): string => zecAddressFromPub(secp256k1.getPublicKey(key, true), testnet)

/** `seed` is the 64-byte BIP39 seed (mnemonicToSeedSync), not the entropy. */
export function deriveZcash(seed: Uint8Array, testnet: boolean, account = 0): { key: Uint8Array; address: string } {
  if (!(seed instanceof Uint8Array) || seed.length !== 64) throw new Error('Zcash needs a 64-byte BIP39 seed')
  return deriveZcashPath(seed, zecPath(testnet, account), testnet)
}
/** Any BIP32 path (tests, recovery of coins on other indexes). */
export function deriveZcashPath(seed: Uint8Array, path: string, testnet: boolean): { key: Uint8Array; address: string } {
  const master = HDKey.fromMasterSeed(seed)
  const hd = master.derive(path)
  const key = Uint8Array.from(hd.privateKey!)
  hd.wipePrivateData()
  master.wipePrivateData()
  return { key, address: zecAddressFromKey(key, testnet) }
}

/** 12345n -> '0.00012345' */
export function formatZec(zats: bigint): string {
  const neg = zats < 0n
  const s = neg ? -zats : zats
  const frac = (s % 100_000_000n).toString().padStart(8, '0').replace(/0+$/, '')
  return (neg ? '-' : '') + (s / 100_000_000n).toString() + (frac ? '.' + frac : '')
}
