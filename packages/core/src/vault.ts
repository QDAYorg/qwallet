// Encrypted vault: seed entropy under AES-256-GCM with a key derived from the password by Argon2id.
// WebCrypto + WebAssembly only, so it runs in the extension service worker, React Native (via polyfill) and Node.
import { argon2id } from 'hash-wasm'
import { entropyToMnemonic, mnemonicToEntropy, validateMnemonic } from '@scure/bip39'
import { wordlist } from '@scure/bip39/wordlists/english.js'
import { fromB64, toB64, utf8, wipe } from './bytes'
import { decodeKeyring, encodeKeyring, type Keyring, type StoredKey } from './keyring'

export const KDF = { m: 64 * 1024, t: 3, p: 1 } // KiB; about 0.3 s in a browser
const MIN_KDF = { m: 32 * 1024, t: 2 }
/** Upper bounds: a planted vault with m = 64 GiB would hang or crash the unlock instead of failing cleanly. */
const MAX_KDF = { m: 1024 * 1024, t: 32, p: 16 }
export const MIN_PASSWORD = 8

export interface WalletPolicy {
  /** minutes until auto-lock */
  autoLockMinutes: number
  /** per-operation limits in base units; above them the password is asked again */
  perTx: Record<string, string>
}

export interface VaultMeta {
  sol: string
  evm: string
  createdAt: string
  imported: boolean
}

export interface VaultFile {
  v: 1
  kdf: { name: 'argon2id'; m: number; t: number; p: number; salt: string }
  aead: { name: 'aes-256-gcm'; iv: string }
  meta: VaultMeta
  ct: string
}

/** Sorted-key JSON: the bytes bound into the ciphertext do not depend on how the object was stored. */
export function canonical(v: unknown): string {
  if (Array.isArray(v)) return '[' + v.map(canonical).join(',') + ']'
  if (v && typeof v === 'object')
    return '{' + Object.keys(v as object).sort().map((k) => JSON.stringify(k) + ':' + canonical((v as Record<string, unknown>)[k])).join(',') + '}'
  return JSON.stringify(v)
}

export class WrongPassword extends Error {
  constructor() {
    super('Wrong password')
  }
}

const random = (n: number) => crypto.getRandomValues(new Uint8Array(n))
const bs = (u: Uint8Array) => u as unknown as BufferSource

async function kek(password: string, salt: Uint8Array, k: { m: number; t: number; p: number }) {
  const raw = (await argon2id({ password: utf8(password), salt, parallelism: k.p, iterations: k.t, memorySize: k.m, hashLength: 32, outputType: 'binary' })) as Uint8Array
  const key = await crypto.subtle.importKey('raw', bs(raw), 'AES-GCM', false, ['encrypt', 'decrypt'])
  wipe(raw)
  return key
}

export async function seal(entropy: Uint8Array, password: string, meta: VaultMeta): Promise<VaultFile> {
  if (password.length < MIN_PASSWORD) throw new Error(`The password must be at least ${MIN_PASSWORD} characters`)
  const salt = random(16)
  const iv = random(12)
  const header = { v: 1 as const, kdf: { name: 'argon2id' as const, ...KDF, salt: toB64(salt) }, aead: { name: 'aes-256-gcm' as const, iv: toB64(iv) }, meta }
  const key = await kek(password, salt, KDF)
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv: bs(iv), additionalData: bs(utf8(canonical(header))) }, key, bs(entropy)))
  return { ...header, ct: toB64(ct) }
}

/** The phrase's entropy (imported keys, if any, are read with openKeyring). */
export async function open(vault: VaultFile, password: string): Promise<Uint8Array> {
  const k = await openKeyring(vault, password)
  for (const x of k.keys) wipe(x.key)
  return k.entropy
}

/** Seals the phrase together with imported private keys (no keys: the same bytes as seal). */
export async function sealKeyring(entropy: Uint8Array, keys: StoredKey[], password: string, meta: VaultMeta): Promise<VaultFile> {
  const payload = encodeKeyring(entropy, keys)
  try {
    return await seal(payload, password, meta)
  } finally {
    wipe(payload)
  }
}

/** The phrase's entropy and the imported keys. The caller wipes them (wipeKeyring). */
export async function openKeyring(vault: VaultFile, password: string): Promise<Keyring> {
  if (vault?.v !== 1 || vault.kdf?.name !== 'argon2id' || vault.aead?.name !== 'aes-256-gcm') throw new Error('The vault is in an unknown format')
  const { m, t, p } = vault.kdf
  if (![m, t, p].every(Number.isSafeInteger)) throw new Error('The vault has invalid settings')
  if (!(m >= MIN_KDF.m && t >= MIN_KDF.t && p >= 1)) throw new Error('The vault has weakened protection: refused')
  if (m > MAX_KDF.m || t > MAX_KDF.t || p > MAX_KDF.p) throw new Error('The vault has invalid settings: refused')
  const { ct, ...header } = vault
  const key = await kek(password, fromB64(vault.kdf.salt), { m, t, p })
  try {
    const out = new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: bs(fromB64(vault.aead.iv)), additionalData: bs(utf8(canonical(header))) }, key, bs(fromB64(ct))))
    try {
      return decodeKeyring(out) // entropy alone (16 or 32 bytes) or entropy + imported keys
    } finally {
      wipe(out)
    }
  } catch {
    throw new WrongPassword()
  }
}

export const newEntropy = () => random(32)
export const words = (entropy: Uint8Array) => entropyToMnemonic(entropy, wordlist).split(' ')
export function entropyFromWords(list: string[]): Uint8Array {
  const phrase = list.map((w) => w.trim().toLowerCase()).filter(Boolean).join(' ')
  const n = phrase ? phrase.split(' ').length : 0
  if (n !== 12 && n !== 24) throw new Error('The phrase needs 12 or 24 words')
  if (!validateMnemonic(phrase, wordlist)) throw new Error('This phrase does not work: check the words and their order')
  return mnemonicToEntropy(phrase, wordlist)
}
export const isWord = (w: string) => wordlist.includes(w.trim().toLowerCase())
