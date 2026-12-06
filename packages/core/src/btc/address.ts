// Bitcoin keys and addresses. One BIP84 native SegWit (P2WPKH) account from the same BIP39 seed, so the
// paper phrase restores the same bc1q address in Electrum, Sparrow, BlueWallet, Trezor and Ledger.
import { secp256k1 } from '@noble/curves/secp256k1.js'
import { HDKey } from '@scure/bip32'
import { Address, NETWORK, OutScript, TEST_NETWORK, p2wpkh } from '@scure/btc-signer'

export const BTC_PATH_MAIN = "m/84'/0'/0'/0/0"
export const BTC_PATH_TEST = "m/84'/1'/0'/0/0"

/** `api` is an Esplora-compatible base URL; default mempool.space (mainnet) or mempool.space/testnet4. */
export interface BtcNet {
  testnet: boolean
  api?: string
}

// testnet3, testnet4 and signet share the tb / m,n / 2 address prefixes
export const btcNetwork = (testnet: boolean) => (testnet ? TEST_NETWORK : NETWORK)

const SPENDABLE_TYPES = new Set(['pkh', 'sh', 'wpkh', 'wsh', 'tr'])

/** Decoded address of the given network; throws on anything else (other network, bad checksum, mixed case). */
function decodeAddress(a: string, testnet: boolean) {
  if (typeof a !== 'string' || a.length < 14 || a.length > 90) throw new Error('bad address')
  const d = Address(btcNetwork(testnet)).decode(a)
  // witness v2+ and other exotic forms decode as errors or unknown types; refuse them rather than guess
  if (!SPENDABLE_TYPES.has(d.type)) throw new Error('unsupported address type')
  return d
}

/** P2PKH (1… / m… n…), P2SH (3… / 2…), SegWit v0 bech32 and Taproot bech32m (bc1q/bc1p, tb1q/tb1p) of the right network. */
export function isBtcAddress(a: string, testnet: boolean): boolean {
  try {
    decodeAddress(a, testnet)
    return true
  } catch {
    return false
  }
}

/** Address in canonical form (bech32 lowercased); throws a message the UI can show. */
export function btcCanonicalAddress(a: string, testnet: boolean, what = 'address'): string {
  try {
    return Address(btcNetwork(testnet)).encode(decodeAddress(a, testnet))
  } catch {
    if (isBtcAddress(a, !testnet)) throw new Error(testnet ? `This ${what} is on Bitcoin mainnet, but testnet is selected` : `This ${what} is on Bitcoin testnet, but mainnet is selected`)
    throw new Error(`Invalid Bitcoin ${what}`)
  }
}

/** scriptPubKey an output to this address carries. */
export const btcOutputScript = (a: string, testnet: boolean): Uint8Array => OutScript.encode(decodeAddress(a, testnet))

export const btcAddressFromKey = (key: Uint8Array, testnet: boolean): string => p2wpkh(secp256k1.getPublicKey(key, true), btcNetwork(testnet)).address!

/** `seed` is the 64-byte BIP39 seed (mnemonicToSeedSync), not the entropy: a wrong input would silently derive another wallet. */
/** Account N of the phrase: BIP84 account level, m/84'/coin'/N'/0/0 (Sparrow, Electrum, Ledger). */
export const btcPath = (testnet: boolean, account = 0) => `m/84'/${testnet ? 1 : 0}'/${account}'/0/0`
export function deriveBtc(seed: Uint8Array, testnet: boolean, account = 0): { key: Uint8Array; address: string } {
  if (!(seed instanceof Uint8Array) || seed.length !== 64) throw new Error('Bitcoin needs a 64-byte BIP39 seed')
  const master = HDKey.fromMasterSeed(seed)
  const hd = master.derive(btcPath(testnet, account))
  const key = Uint8Array.from(hd.privateKey!)
  hd.wipePrivateData()
  master.wipePrivateData()
  return { key, address: btcAddressFromKey(key, testnet) }
}

/**
 * Bitcoin Core's dust threshold at the default 3 sat/vB dust relay fee: the value below which an output
 * costs more to spend than it is worth, and nodes refuse to relay it. 294 sat for P2WPKH, 330 for P2TR/P2WSH,
 * 540 for P2SH, 546 for P2PKH.
 */
export function btcDustLimit(script: Uint8Array): bigint {
  const witness = script.length >= 4 && script.length <= 42 && (script[0] === 0 || (script[0] >= 0x51 && script[0] <= 0x60)) && script[1] === script.length - 2
  const outputSize = 8 + 1 + script.length
  const spendSize = witness ? 32 + 4 + 1 + Math.floor(107 / 4) + 4 : 32 + 4 + 1 + 107 + 4
  return BigInt((outputSize + spendSize) * 3)
}

/** 12345n -> '0.00012345' */
export function formatBtc(sats: bigint): string {
  const neg = sats < 0n
  const s = neg ? -sats : sats
  const frac = (s % 100_000_000n).toString().padStart(8, '0').replace(/0+$/, '')
  return (neg ? '-' : '') + (s / 100_000_000n).toString() + (frac ? '.' + frac : '')
}
