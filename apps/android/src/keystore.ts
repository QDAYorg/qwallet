// Imported private keys and phrases added after the main one, on Android: one record per key and one per added phrase
// in Android Keystore-backed secure storage, opened only after a fingerprint, exactly like the main phrase
// (expo-secure-store with requireAuthentication). Read for every signature and wiped right after. Watched addresses
// have no record: they are only a row in the wallet list.
import * as SecureStore from 'expo-secure-store'
import { deriveKeysFromSeed, fromB64, importedKeys, keyAddress, seedFromEntropy, slip10, solPath, toB64, watchKeys, wipe, wipeKeys, type KeyNetwork, type Keys, type PhraseRef, type WatchNetwork } from '@qwallet/core'

const record = (index: number) => `qwallet.key.${index}`
const opts = (prompt: string): SecureStore.SecureStoreOptions => ({ requireAuthentication: true, authenticationPrompt: prompt, keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY })

/** Saves an imported key under the fingerprint (one prompt). */
export async function saveImportedKey(index: number, network: KeyNetwork, key: Uint8Array, prompt: string) {
  await SecureStore.setItemAsync(record(index), `${network}.${toB64(key)}`, opts(prompt))
}

/** Reads an imported key (fingerprint prompt). The caller wipes `key`. */
export async function readImportedKey(index: number, prompt: string): Promise<{ network: KeyNetwork; key: Uint8Array }> {
  const v = await SecureStore.getItemAsync(record(index), opts(prompt))
  if (!v) throw new Error('Key not found. If you changed your fingerprints in Android, import the key again')
  const [network, b64] = v.split('.')
  if (network !== 'solana' && network !== 'evm') throw new Error('The saved key is damaged')
  const key = fromB64(b64)
  if (key.length !== 32) {
    wipe(key)
    throw new Error('The saved key is damaged')
  }
  return { network, key }
}

export async function deleteImportedKey(index: number) {
  await SecureStore.deleteItemAsync(record(index)).catch(() => undefined)
}

/** A wallet that is not on the phrase, as withKeys sees it. */
export interface ExternalRow {
  index: number
  kind?: 'seed' | 'imported' | 'watch'
  network?: WatchNetwork
  address?: string
}

/**
 * withKeys for an imported key or a watched address. An imported key is read under the fingerprint. A watched address
 * has no key: `presence` (a fingerprint read of the phrase record, wiped at once) still confirms the person, and `fn`
 * gets empty keys, so any signature in it fails.
 */
export async function withExternalKeys<T>(prompt: string, row: ExternalRow | undefined, fn: (k: Keys) => Promise<T>, presence: () => Promise<void>): Promise<T> {
  if (!row) throw new Error('No such wallet')
  let k: Keys
  if (row.kind === 'watch') {
    await presence()
    k = watchKeys(row.network!, row.address || '', row.index)
  } else {
    const r = await readImportedKey(row.index, prompt)
    try {
      k = importedKeys(r.network, r.key, row.index)
    } finally {
      wipe(r.key)
    }
  }
  try {
    return await fn(k)
  } finally {
    wipeKeys(k)
  }
}

/* ---------------- phrases added after the main one ---------------- */
// One record per added phrase: its entropy and BIP39 seed, as the main phrase's record holds them. The record's id is
// the Solana address of wallet 1 on that phrase: public (it is on the wallet list anyway), the same for the same
// phrase, and made of letters and digits only, as secure storage keys must be.
const phraseRecord = (id: string) => {
  if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(id)) throw new Error('Invalid phrase record')
  return `qwallet.phrase.${id}`
}

/** Saves an added phrase under the fingerprint (one prompt). */
export async function savePhrase(id: string, entropy: Uint8Array, seed: Uint8Array, prompt: string) {
  await SecureStore.setItemAsync(phraseRecord(id), `${toB64(entropy)}.${toB64(seed)}`, opts(prompt))
}

/** Reads an added phrase (fingerprint prompt). The caller wipes both. */
export async function readPhrase(id: string, prompt: string): Promise<{ entropy: Uint8Array; seed: Uint8Array }> {
  const v = await SecureStore.getItemAsync(phraseRecord(id), opts(prompt))
  if (!v) throw new Error('Phrase not found. If you changed your fingerprints in Android, add this phrase again')
  const [e, sd] = v.split('.')
  const entropy = fromB64(e)
  if (entropy.length !== 16 && entropy.length !== 32) {
    wipe(entropy)
    throw new Error('The saved phrase is damaged')
  }
  return { entropy, seed: sd ? fromB64(sd) : seedFromEntropy(entropy) }
}

export async function deletePhrase(id: string) {
  await SecureStore.deleteItemAsync(phraseRecord(id)).catch(() => undefined)
}

/** A wallet on an added phrase, as withKeys sees it. */
export interface PhraseRow {
  index: number
  sol: string
  phrase?: PhraseRef
}

const BROKEN = 'The saved phrase does not match this wallet. Remove it and add the phrase again'
/** Keys of wallet `account` on an added phrase (fingerprint), checked against the record's id and the list's address. */
export async function phraseKeys(prompt: string, id: string, account: number, index: number, expect?: string): Promise<Keys> {
  const { entropy, seed } = await readPhrase(id, prompt)
  wipe(entropy)
  let k: Keys
  try {
    // the record must hold the phrase its id names: wallet 1 on it has that Solana address
    const root = slip10(seed, solPath(0))
    const same = keyAddress('solana', root.key) === id
    wipe(root.key, root.chainCode)
    if (!same) throw new Error(BROKEN)
    k = deriveKeysFromSeed(seed, account)
  } finally {
    wipe(seed)
  }
  // history, sites and the list know this wallet by its number on the list, not by its number on the phrase
  k.account = index
  if (expect !== undefined && k.sol.address !== expect) {
    wipeKeys(k)
    throw new Error(BROKEN)
  }
  return k
}

/** withKeys for a wallet on an added phrase: its own record, never the main phrase. Keys are wiped afterwards. */
export async function withPhraseKeys<T>(prompt: string, row: PhraseRow, fn: (k: Keys) => Promise<T>): Promise<T> {
  if (!row.phrase) throw new Error('No such wallet')
  const k = await phraseKeys(prompt, row.phrase.id, row.phrase.account, row.index, row.sol)
  try {
    return await fn(k)
  } finally {
    wipeKeys(k)
  }
}

/* ---------------- Hyperliquid agent (API wallet) ---------------- */
// One record per EVM address: the agent key the phone generated for trading on Hyperliquid, approved by the main key
// (approveAgent, fingerprint). It can place and cancel orders for that account but cannot withdraw, so it is read
// without a fingerprint: secure storage bound to this device. Removing the wallet deletes it.
const agentRecord = (evm: string) => {
  if (!/^0x[0-9a-fA-F]{40}$/.test(evm)) throw new Error('Invalid address')
  return `qwallet.hlagent.${evm.toLowerCase()}`
}
const agentOpts = (): SecureStore.SecureStoreOptions => ({ keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY })

export async function saveAgent(evm: string, key: Uint8Array, address: string) {
  await SecureStore.setItemAsync(agentRecord(evm), `${address}.${toB64(key)}`, agentOpts())
}
/** The agent of `evm`, or null. The caller wipes `key`. */
export async function readAgent(evm: string): Promise<{ key: Uint8Array; address: string } | null> {
  const v = await SecureStore.getItemAsync(agentRecord(evm), agentOpts()).catch(() => null)
  if (!v) return null
  const [address, b64] = v.split('.')
  const key = fromB64(b64 || '')
  if (key.length !== 32 || !/^0x[0-9a-fA-F]{40}$/.test(address)) {
    wipe(key)
    return null
  }
  return { key, address }
}
export async function deleteAgent(evm: string | undefined) {
  if (evm && /^0x[0-9a-fA-F]{40}$/.test(evm)) await SecureStore.deleteItemAsync(agentRecord(evm)).catch(() => undefined)
}
