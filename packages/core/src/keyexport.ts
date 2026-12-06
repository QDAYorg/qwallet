// A wallet's private keys in the forms other wallets import ("Private key" on Android): one entry per network the
// wallet has a key in. A phrase wallet has all of them; an imported key has only its own network (its other keys are
// empty and are left out); a watched address has none.
import { sha256 } from '@noble/hashes/sha2.js'
import { createBase58check } from '@scure/base'
import { toHex, wipe } from './bytes'
import { exportPrivateKey } from './accounts'
import type { Keys } from './keys'

export type KeyExportNet = 'solana' | 'evm' | 'bitcoin' | 'tron' | 'ton' | 'zcash'
export interface ExportedKey {
  network: KeyExportNet
  /** Bitcoin and Zcash: the key of the network mode it was taken for */
  testnet?: boolean
  /** the text another wallet accepts */
  key: string
}

const b58c = createBase58check(sha256)
/**
 * WIF of a compressed-key secret: version byte, 32 bytes, 0x01. Bitcoin and Zcash share the version bytes: 0x80 on
 * mainnet (K… / L…), 0xEF on testnet (c…).
 */
export function wif(key: Uint8Array, testnet: boolean): string {
  if (key.length !== 32) throw new Error('bad key length')
  const raw = new Uint8Array(34)
  raw[0] = testnet ? 0xef : 0x80
  raw.set(key, 1)
  raw[33] = 1
  try {
    return b58c.encode(raw)
  } finally {
    wipe(raw)
  }
}

/**
 * The keys of `k` as other wallets import them:
 * - Solana: base58 of the 64-byte secret (seed and public key), as Phantom and Solflare export it;
 * - EVM: 0x and 64 hex characters (MetaMask);
 * - Bitcoin (native SegWit key) and Zcash (transparent key): WIF of the network mode `testnet` picks;
 * - Tron: 64 hex characters without 0x (TronLink);
 * - TON: the 32-byte ed25519 private key in hex.
 * Networks whose key is empty (an imported key's other networks, a watched address) are left out.
 */
export function exportWalletKeys(k: Keys, testnet: boolean): ExportedKey[] {
  const has = (b: Uint8Array) => b.length === 32
  const out: ExportedKey[] = []
  if (has(k.sol.key)) out.push({ network: 'solana', key: exportPrivateKey('solana', k.sol.key) })
  if (has(k.evm.key)) out.push({ network: 'evm', key: exportPrivateKey('evm', k.evm.key) })
  const btc = testnet ? k.extra.btcTest : k.extra.btcMain
  if (has(btc.key)) out.push({ network: 'bitcoin', testnet, key: wif(btc.key, testnet) })
  if (has(k.extra.tron.key)) out.push({ network: 'tron', key: toHex(k.extra.tron.key) })
  if (has(k.extra.ton.key)) out.push({ network: 'ton', key: toHex(k.extra.ton.key) })
  const zec = testnet ? k.extra.zecTest : k.extra.zecMain
  if (has(zec.key)) out.push({ network: 'zcash', testnet, key: wif(zec.key, testnet) })
  return out
}
