// Wallets that do not come from the main phrase, on Android: a phrase added later (all networks, its own record under
// the fingerprint), an imported private key (saved under the fingerprint, one network) and a watched address (no key,
// never signs). Adding them, and showing any wallet's keys and phrase; the screens are in accounts.tsx.
import {
  EXTRA_CHAINS,
  NETWORK_NAME,
  NO_PHRASE,
  deriveKeysFromSeed,
  entropyFromPhrase,
  exportPrivateKey,
  exportWalletKeys,
  hasKeys,
  isSeedIndex,
  nextExternalIndex,
  parsePrivateKey,
  parseWatchAddress,
  phraseOf,
  seedFromEntropy,
  singleAddress,
  wipe,
  wipeKeys,
  words,
  type ExportedKey,
  type WatchNetwork
} from '@qwallet/core'
import { load, revealWords, rowOf, selectAccount, update, withKeys, type AccountRow, type Store } from './wallet'
import { phraseKeys, readImportedKey, readPhrase, saveImportedKey, savePhrase } from './keystore'

const short = (a?: string) => (a ? `${a.slice(0, 4)}…${a.slice(-4)}` : '')

/** The app has a wallet. The active one may lack a Solana address (an imported EVM key), so the list decides. */
export const hasWallet = (s: Store) => !!s.sol || !!s.accounts?.length

const same = (a: string, b: string) => !!a && !!b && (a.startsWith('0x') ? a.toLowerCase() === b.toLowerCase() : a === b)
function holder(list: AccountRow[], network: WatchNetwork, address: string) {
  return list.find((r) => (network === 'solana' ? same(r.sol, address) : network === 'evm' ? same(r.evm, address) : !!r.extra?.[network] && (same(r.extra[network]!.main, address) || same(r.extra[network]!.test, address))))
}
function uniqueName(list: AccountRow[], want: string, base: string) {
  const n = want.trim().slice(0, 32)
  if (n) return n
  const taken = new Set(list.map((r) => r.name))
  for (let i = 1; ; i++) if (!taken.has(i === 1 ? base : `${base} ${i}`)) return i === 1 ? base : `${base} ${i}`
}
/**
 * The next number for a wallet off the main phrase. Numbers still in the history count too: a removed wallet's
 * transfers never show up under a wallet added after it.
 */
const freeIndex = (s: Store) => nextExternalIndex([...(s.accounts || []).map((a) => a.index), ...s.journal.map((j) => j.account ?? 0)])
const rowFor = (index: number, name: string, kind: 'imported' | 'watch', network: WatchNetwork, address: string): AccountRow => {
  const a = singleAddress(network, address)
  return { index, name, kind, network, address, sol: a.sol, evm: a.evm, extra: a.extra, tonPub: '' }
}

/** Imports a private key: checked, saved under the fingerprint, added to the list and made active. */
export async function importKeyAccount(text: string, name: string): Promise<Store> {
  const p = parsePrivateKey(text)
  try {
    const s = await load()
    const list = s.accounts || []
    const dup = holder(list, p.network, p.address)
    if (dup) throw new Error(dup.kind === 'watch' ? `This address is already added as watch-only: "${dup.name}"` : `This key is already in the wallet: "${dup.name}"`)
    const index = freeIndex(s)
    await saveImportedKey(index, p.network, p.key, 'Save key')
    const row = rowFor(index, uniqueName(list, name, `${NETWORK_NAME[p.network]} key`), 'imported', p.network, p.address)
    await update((x) => void (x.accounts = [...(x.accounts || []), row]))
    return selectAccount(index)
  } finally {
    wipe(p.key)
  }
}

/** Adds an address to watch. No secret, no fingerprint. */
export async function addWatchAccount(text: string, name: string): Promise<Store> {
  const w = parseWatchAddress(text)
  const s = await load()
  const list = s.accounts || []
  const dup = holder(list, w.network, w.address)
  if (dup) throw new Error(`This address is already added: "${dup.name}"`)
  const index = freeIndex(s)
  await update((x) => void (x.accounts = [...(x.accounts || []), rowFor(index, uniqueName(list, name, `Watch ${NETWORK_NAME[w.network]}`), 'watch', w.network, w.address)]))
  return selectAccount(index)
}

/** The key in the form other wallets import (fingerprint prompt). */
export async function revealImportedKey(index: number): Promise<string> {
  const r = await readImportedKey(index, 'Show key')
  try {
    return exportPrivateKey(r.network, r.key)
  } finally {
    wipe(r.key)
  }
}

/* ---------------- phrases added after the main one ---------------- */
/** Every address of a row, per network: none of them may be on the list already. */
function addressesOf(r: AccountRow): [WatchNetwork, string][] {
  const out: [WatchNetwork, string][] = [['solana', r.sol], ['evm', r.evm]]
  for (const c of EXTRA_CHAINS) out.push([c, r.extra[c]?.main || ''], [c, r.extra[c]?.test || ''])
  return out.filter(([, a]) => !!a)
}
/** Why a wallet with these addresses cannot join the list (another wallet already has one of them), or null. */
function addressClash(list: AccountRow[], r: AccountRow): string | null {
  for (const [net, a] of addressesOf(r)) {
    const h = holder(list, net, a)
    if (h) return `An address from this phrase is already in the list: "${h.name}". Remove that wallet, then add the phrase`
  }
  return null
}
/** Why wallet 1 of a phrase cannot be added: it is the main phrase, a phrase already added, or a known address. */
export function phraseClash(list: AccountRow[], first: AccountRow): string | null {
  const onMain = (r: AccountRow) => isSeedIndex(r.index) && !r.phrase && r.kind !== 'imported' && r.kind !== 'watch'
  if (list.some((r) => onMain(r) && (same(r.sol, first.sol) || same(r.evm, first.evm)))) return 'This is the phrase of this same wallet: use "New from phrase"'
  const again = list.find((r) => !!r.phrase && r.phrase.id === first.phrase?.id)
  if (again) return `This phrase is already added: "${again.name}"`
  return addressClash(list, first)
}

/**
 * «Import phrase»: wallet 1 of another phrase (12 or 24 words), in every network, on the same paths as wallets on the
 * main phrase. The phrase is saved under the fingerprint in a record of its own; the list gets only its addresses.
 */
export async function importPhraseAccount(text: string, name: string): Promise<Store> {
  const entropy = entropyFromPhrase(text)
  let seed: Uint8Array | undefined
  try {
    seed = seedFromEntropy(entropy)
    const k = deriveKeysFromSeed(seed, 0)
    let first: AccountRow
    try {
      first = rowOf(k, '')
    } finally {
      wipeKeys(k)
    }
    const id = first.sol
    const s = await load()
    const clash = phraseClash(s.accounts || [], { ...first, kind: 'seed', phrase: { id, account: 0 } })
    if (clash) throw new Error(clash)
    // the id is written down before the record: a reset finds the record even if saving it is cut short
    await update((x) => void (x.phrases = [...new Set([...(x.phrases || []), id])]))
    await savePhrase(id, entropy, seed, 'Save phrase')
    const s2 = await load()
    const index = freeIndex(s2)
    const row: AccountRow = { ...first, index, name: uniqueName(s2.accounts || [], name, 'Other phrase'), kind: 'seed', phrase: { id, account: 0 } }
    await update((x) => void (x.accounts = [...(x.accounts || []), row]))
    return selectAccount(index)
  } finally {
    wipe(entropy, seed)
  }
}

/** «New from this phrase»: the next wallet number on the added phrase that wallet `index` is on (fingerprint). */
export async function addPhraseAccount(index: number): Promise<Store> {
  const s = await load()
  const list = s.accounts || []
  const base = list.find((a) => a.index === index)
  if (!base?.phrase) throw new Error('This wallet is not on an added phrase')
  const id = base.phrase.id
  const account = Math.max(...list.flatMap((r) => (r.phrase?.id === id ? [r.phrase.account] : []))) + 1
  const next = freeIndex(s)
  const k = await phraseKeys('Create wallet', id, account, next)
  let row: AccountRow
  try {
    const root = base.name.replace(/(, № | #)\d+$/, '').slice(0, 24)
    row = { ...rowOf(k, uniqueName(list, '', `${root} #${account + 1}`)), kind: 'seed', phrase: { id, account } }
  } finally {
    wipeKeys(k)
  }
  const clash = addressClash(list, row)
  if (clash) throw new Error(clash)
  await update((x) => void (x.accounts = [...(x.accounts || []), row]))
  return selectAccount(next)
}

/* ---------------- showing keys and phrases ---------------- */
/** A wallet's private keys in the forms other wallets import (fingerprint). Bitcoin and Zcash: the current network mode. */
export async function revealWalletKeys(index: number): Promise<ExportedKey[]> {
  const s = await load()
  const row = s.accounts?.find((a) => a.index === index)
  if (!row) throw new Error('No such wallet')
  if (!hasKeys(row)) throw new Error('A watch-only wallet has no key')
  const testnet = !s.settings.mainnet
  return withKeys('Show private key', async (k) => exportWalletKeys(k, testnet), index)
}

export interface WalletPhrase {
  words: string[]
  /** the main phrase, or one added later */
  main: boolean
  /** the wallet's number on that phrase (0 is the first) */
  account: number
}
/** The phrase that restores this wallet (fingerprint), and the wallet's number on it. */
export async function revealWalletPhrase(index: number): Promise<WalletPhrase> {
  const row = (await load()).accounts?.find((a) => a.index === index)
  if (!row) throw new Error('No such wallet')
  const from = phraseOf(row)
  if (!from) throw new Error(row.kind === 'watch' ? 'A watch-only wallet has no phrase' : NO_PHRASE)
  if (from === 'main') return { words: await revealWords(), main: true, account: row.index }
  const ref = row.phrase!
  const { entropy, seed } = await readPhrase(ref.id, 'Show recovery phrase')
  try {
    // the record must be this wallet's phrase
    const k = deriveKeysFromSeed(seed, ref.account)
    const ok = k.sol.address === row.sol
    wipeKeys(k)
    if (!ok) throw new Error('The saved phrase does not match this wallet. Remove it and add the phrase again')
    return { words: words(entropy), main: false, account: ref.account }
  } finally {
    wipe(entropy, seed)
  }
}

/** The address line under a wallet's name. */
export const walletMeta = (a: AccountRow) => (a.kind === 'imported' || a.kind === 'watch' ? `${NETWORK_NAME[a.network!] || ''}, ${short(a.address)}` : `${short(a.evm)}, ${short(a.sol)}`)
