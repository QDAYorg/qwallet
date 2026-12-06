// Wallets that do not come from the phrase: a private key imported on its own (one network: Solana or EVM), and
// an address added only to watch it (any network, no key at all). Both apps keep their own list of wallets; this
// file parses what the person pastes, builds the key set the signing code expects, and says what a wallet may sign.
import { ed25519 } from '@noble/curves/ed25519.js'
import { secp256k1 } from '@noble/curves/secp256k1.js'
import { keccak_256 } from '@noble/hashes/sha3.js'
import { b58, eqBytes, toHex, wipe } from './bytes'
import { checksumAddress, type Keys } from './keys'
import type { KeyNetwork } from './keyring'
import { EXTRA_CHAINS, type ExtraChain, type ExtraKeys } from './multi'
import { isBtcAddress } from './btc/address'
import { isTronAddress } from './tron/address'
import { isTonAddress } from './ton/wallet'
import { zecAddressError } from './zcash/address'

export type { KeyNetwork } from './keyring'
/** 'seed': a wallet on a phrase, the main one or (Android) one added later; missing means the same. */
export type WalletKind = 'seed' | 'imported' | 'watch'
/** Networks an address can be watched in: Solana, all EVM networks (one address), and the others. */
export type WatchNetwork = KeyNetwork | ExtraChain

/**
 * Wallet numbers from here up belong to imported keys and watched addresses; below are wallets on the phrase,
 * whose number is the derivation index. The two ranges never meet, so history, totals and caches keyed by the
 * number keep working.
 */
export const EXTERNAL_BASE = 1_000_000
export const isSeedIndex = (index: number) => index < EXTERNAL_BASE
/** The next free number for an imported or watched wallet. */
export const nextExternalIndex = (indices: number[]) => Math.max(EXTERNAL_BASE - 1, ...indices.filter((i) => !isSeedIndex(i))) + 1
/** The next wallet number on the phrase (imported and watched wallets do not count). */
export const nextSeedIndex = (indices: number[]) => Math.max(-1, ...indices.filter(isSeedIndex)) + 1

export const NETWORK_NAME: Record<WatchNetwork, string> = { solana: 'Solana', evm: 'EVM', bitcoin: 'Bitcoin', tron: 'Tron', ton: 'TON', zcash: 'Zcash' }

/* ---------------- private keys ---------------- */
export interface ParsedKey {
  network: KeyNetwork
  /** 32 secret bytes; the caller wipes them */
  key: Uint8Array
  address: string
}

const solAddressOf = (key: Uint8Array) => b58.encode(ed25519.getPublicKey(key))
function evmAddressOf(key: Uint8Array): `0x${string}` {
  const pub = secp256k1.getPublicKey(key, false)
  return checksumAddress(keccak_256(pub.slice(1)).slice(12))
}
export const keyAddress = (network: KeyNetwork, key: Uint8Array) => (network === 'solana' ? solAddressOf(key) : evmAddressOf(key))

const B58 = /^[1-9A-HJ-NP-Za-km-z]+$/

/** A Solana secret as Phantom, Solflare and the Solana CLI export it: 64 bytes, the seed and then the public key. */
function solanaFrom64(full: Uint8Array): ParsedKey {
  try {
    const key = full.slice(0, 32)
    const pub = ed25519.getPublicKey(key)
    if (!eqBytes(pub, full.slice(32))) {
      wipe(key)
      throw new Error('The key is damaged: its second half does not match the public key. Check that you copied the whole key')
    }
    return { network: 'solana', key, address: b58.encode(pub) }
  } finally {
    wipe(full)
  }
}

/**
 * Reads a pasted private key:
 * - EVM: 64 hex characters, with or without 0x;
 * - Solana: base58 of 64 bytes (Phantom, Solflare) or a JSON array of 64 numbers (Solana CLI keypair file).
 * Wrong lengths, an address instead of a key, and a 64-byte key whose public half does not match are refused.
 */
export function parsePrivateKey(input: string): ParsedKey {
  const t = input.trim().replace(/^["']|["']$/g, '').trim()
  if (!t) throw new Error('Paste a private key')
  if (t.startsWith('[')) {
    if (!/^\[\s*\d{1,3}(\s*,\s*\d{1,3})*\s*,?\s*\]$/.test(t)) throw new Error('The key array must be numbers separated by commas')
    const nums = t.slice(1, -1).split(',').map((x) => x.trim()).filter(Boolean).map(Number)
    if (nums.some((n) => n > 255)) throw new Error('Numbers in the key array must be from 0 to 255')
    if (nums.length !== 64) throw new Error(`A Solana key array has 64 numbers, this one has ${nums.length}`)
    return solanaFrom64(Uint8Array.from(nums))
  }
  const hex = /^0x/i.test(t) ? t.slice(2) : /^[0-9a-fA-F]{64}$/.test(t) ? t : null
  if (hex !== null) {
    if (/^[0-9a-fA-F]{40}$/.test(hex)) throw new Error('This is an EVM address, not a private key. To follow an address, choose "Watch-only"')
    if (!/^[0-9a-fA-F]*$/.test(hex)) throw new Error('An EVM key has only digits and the letters a to f')
    if (hex.length !== 64) throw new Error(`An EVM key has 64 characters (32 bytes), this one has ${hex.length}`)
    const key = Uint8Array.from(hex.match(/../g)!, (x) => parseInt(x, 16))
    if (!secp256k1.utils.isValidSecretKey(key)) {
      wipe(key)
      throw new Error('This is not a valid EVM key: the number is out of range')
    }
    return { network: 'evm', key, address: evmAddressOf(key) }
  }
  if (!B58.test(t)) throw new Error('This does not look like a key. Paste an EVM key (64 characters, 0 to 9 and a to f) or a Solana key (base58 or an array of 64 numbers)')
  let bytes: Uint8Array
  try {
    bytes = b58.decode(t)
  } catch {
    throw new Error('The Solana key is damaged: check that you copied all of it')
  }
  if (bytes.length === 32) {
    wipe(bytes)
    throw new Error('This looks like a Solana address, not a private key. To follow an address, choose "Watch-only"')
  }
  if (bytes.length !== 64) {
    wipe(bytes)
    throw new Error(`A base58 Solana key is 64 bytes, this one is ${bytes.length}`)
  }
  return solanaFrom64(bytes)
}

/** The key in the form other wallets import: base58 of 64 bytes (Solana), 0x + hex (EVM). */
export function exportPrivateKey(network: KeyNetwork, key: Uint8Array): string {
  if (network === 'evm') return '0x' + toHex(key)
  const full = new Uint8Array(64)
  full.set(key)
  full.set(ed25519.getPublicKey(key), 32)
  try {
    return b58.encode(full)
  } finally {
    wipe(full)
  }
}

/* ---------------- key sets for the signing code ---------------- */
const none = () => new Uint8Array(0)
/** Extra-chain keys with no secret and no address: signing with them throws (keys must be 32 bytes). */
export function emptyExtra(): ExtraKeys {
  return { btcMain: { key: none(), address: '' }, btcTest: { key: none(), address: '' }, tron: { key: none(), address: '' }, ton: { key: none(), pub: none(), main: '', test: '' }, zecMain: { key: none(), address: '' }, zecTest: { key: none(), address: '' } }
}

/**
 * Keys of an imported wallet: the one network the key belongs to; every other network has an empty key and no
 * address, so any attempt to sign there fails (a zero-length key is refused by every signer).
 */
export function importedKeys(network: KeyNetwork, secret: Uint8Array, account: number): Keys {
  const key = Uint8Array.from(secret)
  const sol = network === 'solana' ? { key, pub: ed25519.getPublicKey(key), address: solAddressOf(key) } : { key: none(), pub: none(), address: '' }
  const evm = network === 'evm' ? { key, address: evmAddressOf(key) } : { key: none(), address: '' as `0x${string}` }
  return { sol, evm, extra: emptyExtra(), account }
}

/** Addresses of a wallet per network family, as both apps store them for every wallet. */
export interface WalletAddresses {
  sol: string
  evm: string
  extra: Record<ExtraChain, { main: string; test: string }>
}
/** Addresses of a wallet that has a single address in one network (imported key or watched address). */
export function singleAddress(network: WatchNetwork, address: string): WalletAddresses {
  const extra = Object.fromEntries(EXTRA_CHAINS.map((c) => [c, { main: '', test: '' }])) as WalletAddresses['extra']
  const out: WalletAddresses = { sol: network === 'solana' ? address : '', evm: network === 'evm' ? address : '', extra }
  if (network === 'bitcoin') extra.bitcoin = { main: isBtcAddress(address, false) ? address : '', test: isBtcAddress(address, true) ? address : '' }
  else if (network === 'zcash') extra.zcash = { main: zecAddressError(address, false) ? '' : address, test: zecAddressError(address, true) ? '' : address }
  else if (network === 'tron' || network === 'ton') extra[network] = { main: address, test: address }
  return out
}

/** Keys of a watched address: its address where the signing code looks for it, and no secret anywhere. */
export function watchKeys(network: WatchNetwork, address: string, account: number): Keys {
  const a = singleAddress(network, address)
  const extra = emptyExtra()
  extra.btcMain.address = a.extra.bitcoin.main
  extra.btcTest.address = a.extra.bitcoin.test
  extra.tron.address = a.extra.tron.main
  extra.ton.main = a.extra.ton.main
  extra.ton.test = a.extra.ton.test
  extra.zecMain.address = a.extra.zcash.main
  extra.zecTest.address = a.extra.zcash.test
  const pub: Uint8Array = a.sol ? b58.decode(a.sol) : none()
  return { sol: { key: none(), pub, address: a.sol }, evm: { key: none(), address: a.evm as `0x${string}` }, extra, account }
}

/* ---------------- watched addresses ---------------- */
export interface WatchAddress {
  network: WatchNetwork
  /** canonical form: EVM with checksum, the rest as typed */
  address: string
}

/** Network of an address by its format, checked by that network's own rules. */
export function parseWatchAddress(input: string): WatchAddress {
  const a = input.trim()
  if (!a) throw new Error('Paste an address')
  if (/^0x/i.test(a)) {
    if (!/^0x[0-9a-fA-F]{40}$/.test(a)) throw new Error('An EVM address is 0x and 40 characters, 0 to 9 and a to f')
    const sum = checksumAddress(Uint8Array.from(a.slice(2).match(/../g)!, (x) => parseInt(x, 16)))
    // mixed case carries a checksum (EIP-55): a typo in it is caught here
    if (/[a-f]/.test(a.slice(2)) && /[A-F]/.test(a.slice(2)) && a !== sum) throw new Error('Typo in the EVM address: the checksum (capital letters) does not match')
    return { network: 'evm', address: sum }
  }
  if (/^(t1|t3|tm|t2|tex)/i.test(a) && (!zecAddressError(a, false) || !zecAddressError(a, true))) return { network: 'zcash', address: a }
  if (isBtcAddress(a, false) || isBtcAddress(a, true)) return { network: 'bitcoin', address: /^(bc|tb)1/i.test(a) ? a.toLowerCase() : a }
  if (/^T/.test(a) && isTronAddress(a)) return { network: 'tron', address: a }
  if (isTonAddress(a)) return { network: 'ton', address: a }
  if (B58.test(a)) {
    let len = 0
    try {
      len = b58.decode(a).length
    } catch {
      /* not base58 */
    }
    if (len === 32) return { network: 'solana', address: a }
    if (len === 64) throw new Error('This is a Solana private key, not an address. You can add it under "Import key"')
  }
  throw new Error('Unknown address. Supported: Solana, EVM (0x…), Bitcoin, Tron, TON and Zcash (t1…)')
}

/* ---------------- phrases ---------------- */
/**
 * A wallet on a phrase added after the main one (Android, "Import phrase"): the id of that phrase's secret record and
 * the wallet number on that phrase (its derivation index, as `account` is for the main phrase). Such a wallet is
 * kind 'seed' and signs everywhere a wallet on the main phrase does; its own number on the list is an external one.
 */
export interface PhraseRef {
  id: string
  account: number
}
export const NO_PHRASE = 'An imported key has no recovery phrase'
/** Which phrase restores this wallet: the main one, one added later, or none (an imported key, a watched address). */
export function phraseOf(w: WalletCaps & { phrase?: PhraseRef }): 'main' | 'imported' | null {
  if (w.kind === 'imported' || w.kind === 'watch') return null
  return w.phrase ? 'imported' : 'main'
}
/** A watched address has no private key to show. */
export const hasKeys = (w: WalletCaps) => w.kind !== 'watch'

/* ---------------- what a wallet may sign ---------------- */
export const WATCH_ONLY = 'This wallet is watch-only and cannot sign. Switch to a wallet with a key'
export interface WalletCaps {
  kind?: WalletKind
  /** the one network of an imported key or a watched address */
  network?: WatchNetwork
}
/** Why this wallet cannot sign in this network family, or null when it can. */
export function signRefusal(w: WalletCaps | undefined, chain: string): string | null {
  if (!w?.kind || w.kind === 'seed') return null
  if (w.kind === 'watch') return WATCH_ONLY
  if (w.network === chain) return null
  return `This wallet's key signs only on ${w.network === 'solana' ? 'Solana' : 'EVM networks'}`
}
/** Why a website cannot connect to this wallet in this family, or null. */
export function siteRefusal(w: WalletCaps | undefined, chain: 'solana' | 'evm'): string | null {
  if (w?.kind === 'watch') return 'A watch-only wallet cannot connect to a site. Switch to a wallet with a key'
  if (w?.kind === 'imported' && w.network !== chain) return `This wallet's key works only on ${w.network === 'solana' ? 'Solana' : 'EVM networks'}, and the site asks for another network`
  return null
}
export const canSign = (w: WalletCaps | undefined, chain: string) => signRefusal(w, chain) === null
/** Website methods that connect the wallet or ask for a signature: refused for a wallet that cannot sign there. */
export const SITE_SIGN_METHODS = new Set(['connect', 'signMessage', 'signTransaction', 'signAndSendTransaction', 'eth_requestAccounts', 'wallet_requestPermissions', 'personal_sign', 'eth_sign', 'eth_signTypedData', 'eth_signTypedData_v3', 'eth_signTypedData_v4', 'eth_sendTransaction'])
