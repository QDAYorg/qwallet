// Android wallet services. The seed lives in Android Keystore-backed secure storage that opens only
// after a fingerprint / face check (expo-secure-store with requireAuthentication), and is read again
// for every signature. Phrases added later and imported keys have records of their own (keystore.ts).
// Everything else (addresses, book, journal, settings) is public and kept in AsyncStorage.
import AsyncStorage from '@react-native-async-storage/async-storage'
import * as LocalAuth from 'expo-local-authentication'
import * as SecureStore from 'expo-secure-store'
import {
  analyzeEvm,
  analyzeSolana,
  b58,
  buildSolTransfer,
  chainsFor,
  allChains,
  probeEvmRpc,
  setUserChains,
  type EvmChain,
  checkRecipient,
  classify,
  client,
  confirmSol,
  deriveKeys,
  deriveKeysFromSeed,
  deriveExtra,
  wipeExtra,
  seedFromEntropy,
  entropyFromWords,
  evmBalances,
  evmChain,
  evmUi,
  formatUnits,
  fromB64,
  jsonRpc,
  jupExecute,
  jupOrder,
  jupQuote,
  jupQuoteView,
  jupMajors,
  jupTopTokens,
  jupTokens,
  newEntropy,
  parseTransaction,
  parseUnits,
  programName,
  sendSolKnown,
  serializeTransaction,
  signAndSendEvm,
  EvmSendUnknownError,
  solBalancesDetailed,
  solSign,
  toB64,
  transferTx,
  waitEvm,
  wipe,
  wipeKeys,
  wireTx,
  words,
  decodeMessage,
  EXTRA_CHAINS,
  EXTRA_NATIVE,
  extraAddress,
  extraBalances,
  extraNetworkName,
  extraPrepare,
  extraRecipientHooks,
  extraSend,
  extraStatus,
  usdPrices,
  COINGECKO,
  usdChanges24h,
  solActivity,
  type ChainTx,
  type ExtraChain,
  type ExtraStatusArgs,
  type EvmAnalysis,
  type EvmTx,
  type Keys,
  type SolAnalysis,
  type Rpc
} from '@qwallet/core'
import { solMainnetRpc } from '@qwallet/core/sol/pool'
import { onchainTokenMeta } from '@qwallet/core/sol/tokenmeta'
import { evmAssetFields, holdingsFor, solSpam } from './tokens'
import { isSeedIndex, nextSeedIndex, pq, signRefusal, type PhraseRef, type WalletKind, type WatchNetwork } from '@qwallet/core'
import { cacheOwner, type CacheOwner } from '@qwallet/core/viewcache'
import { cardLabel, cardNet, cardProblem, cardTitle, cardToken, checkDeposit, providerOf, depositChanges, isCardRecipient, sameDeposit, usdOf, walletId, type Card, type CardDeposit, type CardRecipient, type CardRef, type CheckVerdict } from '@qwallet/core'
import { deleteAgent, deleteImportedKey, deletePhrase, withExternalKeys, withPhraseKeys } from './keystore'
import { forgetWalletData, vc } from './cache'

export type Level = 'ok' | 'info' | 'warn' | 'block'
/** Key family of an asset; all EVM networks are one family. */
export type ChainKind = 'solana' | 'evm' | ExtraChain
export interface Settings {
  mainnet: boolean
  mainnetEnabled: boolean
  solMainRpc?: string
  limits: Record<string, string>
  /** networks the user added (any EVM chain by its RPC) and networks switched off */
  customChains: EvmChain[]
  hiddenChains: number[]
  hiddenFamilies: string[]
  /** ask for the fingerprint when the app opens after this many minutes away; 0 = every time, -1 = never */
  appLock: number
  /** interface scale, 1 = 100% */
  uiScale: number
  /** hide coins worth less than $1 */
  hideSmall: boolean
  /** EVM chain the in-app browser's websites talk to */
  evmChainId?: number
  /** optional LI.FI API key: EVM swaps and bridges work without one, at a lower rate */
  lifiKey?: string
}
export interface BookEntry {
  id: string
  chain: ChainKind
  address: string
  label: string
}
export interface JournalEntry {
  id: string
  t: number
  /** dapp: a transaction a website asked for in the app's browser (older ones of those were recorded as swap) */
  kind: 'send' | 'swap' | 'stake' | 'dapp' | 'card'
  /** wallet number on the phrase (missing = the first) */
  account?: number
  /** coins it moved, for the logos in the history (what left first) */
  assets?: { symbol: string; icon?: string; chain?: ChainKind; chainId?: number }[]
  chain: ChainKind
  network: string
  title: string
  to?: string
  /** Bitcoin, Tron, TON: what the status check needs */
  check?: ExtraStatusArgs & { testnet: boolean }
  status: 'sent' | 'confirmed' | 'failed' | 'expired'
  hash?: string
  explorer?: string
  error?: string
  /** a swap into another network (LI.FI): "in transit" until the bridge reports, then its receiving transaction */
  bridge?: { tool: string; fromChain: number; toChain: number; toNetwork: string }
  dest?: { hash: string; explorer?: string }
  /** the site that asked for it (origin) and its name when it is a known app («Kamino») */
  origin?: string
  siteName?: string
  /** what the transaction was, from its instructions: «Kamino: deposit» (core/known.ts), and the protocol */
  label?: string
  protocol?: string
  /** every coin it moved, signed: what left and what came back */
  changes?: { symbol: string; amount: string; icon?: string }[]
  /** a card top-up (kind 'card'): which card, coin, network and dollars, and what went, in words */
  card?: CardRef
  flow?: string
}
/** An app in the browser's favourites: DefiLlama slug for its logo when known. */
export interface Fav {
  name: string
  url: string
  slug?: string
  net?: string
}
export interface Store {
  sol?: string
  evm?: string
  /** Bitcoin, Tron, TON and Zcash addresses for both network modes (wallets made before Zcash lack it until the seed is next read) */
  extra?: Partial<Record<ExtraChain, { main: string; test: string }>>
  /** TON public key (hex): lets the preview emulate the fee of the wallet's first transfer */
  tonPub?: string
  /** websites the user connected (in the app's browser) and recently opened ones */
  sites?: Record<string, { solana?: boolean; evm?: boolean; at: number }>
  recentSites?: { url: string; title: string; at: number }[]
  /** browser tabs left open (restored on the next start) */
  tabs?: { id: string; url: string; title: string }[]
  /** the browser's favourite apps; missing = the default set */
  favorites?: Fav[]
  /** wallets on the phrase; sol / evm / extra / tonPub above mirror the active one */
  accounts?: AccountRow[]
  active?: number
  imported?: boolean
  /** ids of the phrases added after the main one whose records may exist (public: see keystore.ts); reset deletes them all */
  phrases?: string[]
  settings: Settings
  book: BookEntry[]
  journal: JournalEntry[]
  /** the person's own stablecoin cards (KAST…) by wallet (cardWallet): name, last 4 digits, deposit addresses. Never a card number, CVV or login */
  cards?: Record<string, Card[]>
}
export interface AccountRow {
  index: number
  name: string
  hidden?: boolean
  sol: string
  evm: string
  extra: Partial<Record<ExtraChain, { main: string; test: string }>>
  tonPub: string
  /** imported key or watched address (src/accounts.tsx); missing or 'seed' = a wallet on a phrase */
  kind?: WalletKind
  network?: WatchNetwork
  address?: string
  /** a wallet on a phrase added after the main one: that phrase's record and the wallet number on it */
  phrase?: PhraseRef
}

export interface Asset {
  chain: ChainKind
  chainId?: number
  chainName: string
  id: string
  symbol: string
  decimals: number
  amount: string
  ui: string
  usd?: number
  /** price change over 24 hours, percent */
  change24h?: number
  icon?: string
  partial?: boolean
  /** a spam token: hidden unless «Hidden tokens» is open */
  spam?: boolean
  /** found by an explorer or added by address: priced by its contract only, never by its symbol */
  byAddress?: boolean
  /** the token's name (Jupiter, the explorer or its own metadata) */
  name?: string
  /** Solana: Jupiter's tags ('yb', 'lst', 'stable'…): Home tells yield tokens from money by them (core/holdings.ts) */
  tags?: string[]
}
export interface Change {
  symbol: string
  amount: string
  usd?: number
  icon?: string
}
export interface Preview {
  id: string
  kind: 'send' | 'swap' | 'stake'
  title: string
  network: string
  changes: Change[]
  /** what the operation does, in words (validator, stake account) */
  details?: { label: string; value: string }[]
  fee?: string
  to?: { address: string; label?: string; /** the .eth / .sol / .ton name it was resolved from */ name?: string }
  flags: { level: Level; message: string }[]
  level: Level
  /** host of a node the user set by hand that this preview comes from */
  rpc?: string
  expiresAt: number
}

const KEY = 'qwallet.seed'
const STATE = 'qwallet.state'
const DEFAULTS: Store = { settings: { mainnet: true, mainnetEnabled: true, limits: {}, customChains: [], hiddenChains: [], hiddenFamilies: [], appLock: 5, uiScale: 1, hideSmall: false }, book: [], journal: [] }
const WSOL = 'So11111111111111111111111111111111111111112'

/* ---------------- storage ---------------- */
/** The store as last read or written, for hot read-only paths (a busy dApp asks for the chain id many times a
 *  second). Every write goes through update(), so it is never older than storage. Do not change it. */
let snapshot: Store | null = null
export const peek = (): Promise<Store> => (snapshot ? Promise.resolve(snapshot) : load())

export async function load(): Promise<Store> {
  try {
    const raw = await AsyncStorage.getItem(STATE)
    const s = raw ? JSON.parse(raw) : {}
    const out: Store = { ...DEFAULTS, ...s, settings: { ...DEFAULTS.settings, ...(s.settings || {}) } }
    setUserChains(out.settings.customChains, out.settings.hiddenChains)
    if (!out.accounts && out.sol && out.evm && out.extra) out.accounts = [{ index: 0, name: 'Wallet 1', sol: out.sol, evm: out.evm, extra: out.extra, tonPub: out.tonPub || '' }]
    snapshot = out
    return out
  } catch {
    return { ...DEFAULTS }
  }
}
async function save(s: Store) {
  await AsyncStorage.setItem(STATE, JSON.stringify(s))
}
/** Read, change and save the store. Updates run one after another, so a background write (a status check,
 *  a site's transaction landing) never loses a change made at the same moment. */
let queue: Promise<unknown> = Promise.resolve()
export function update(patch: (s: Store) => void): Promise<Store> {
  const run = queue.then(async () => {
    const s = await load()
    patch(s)
    await save(s)
    snapshot = s
    return s
  })
  queue = run.catch(() => undefined)
  return run
}

/** The device must have a fingerprint or face enrolled: the seed key is bound to it. */
export async function biometricsReady(): Promise<string | null> {
  if (!(await LocalAuth.hasHardwareAsync())) return 'This phone has no fingerprint or face sensor'
  if (!(await LocalAuth.isEnrolledAsync())) return 'Add a fingerprint in Android settings: the wallet cannot save the key without it'
  return null
}

const secureOpts = (prompt: string): SecureStore.SecureStoreOptions => ({ requireAuthentication: true, authenticationPrompt: prompt, keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY })

const hex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('')
const extraOf = (e: Keys['extra']) => Object.fromEntries(EXTRA_CHAINS.map((c) => [c, { main: extraAddress(e, c, false), test: extraAddress(e, c, true) }])) as AccountRow['extra']
/** The list row of a wallet on a phrase: its addresses in every network, from its keys. */
export function rowOf(k: Keys, name: string): AccountRow {
  return { index: k.account, name, sol: k.sol.address, evm: k.evm.address, extra: extraOf(k.extra), tonPub: hex(k.extra.ton.pub) }
}
/** Addresses of networks added after these wallets were made (Zcash), from the seed that is open anyway. */
function missingExtra(seed: Uint8Array, rows: AccountRow[], k: Keys): Map<number, AccountRow['extra']> {
  const out = new Map<number, AccountRow['extra']>()
  for (const r of rows) {
    // only wallets on the main phrase: an added phrase's wallets have every address from the start
    if (!isSeedIndex(r.index) || r.phrase || EXTRA_CHAINS.every((c) => r.extra?.[c])) continue
    const e = r.index === k.account ? k.extra : deriveExtra(seed, r.index)
    out.set(r.index, extraOf(e))
    if (e !== k.extra) wipeExtra(e)
  }
  return out
}
/** Make `row` the active wallet: the top-level address fields always describe it. */
function activate(s: Store, row: AccountRow) {
  s.active = row.index
  s.sol = row.sol
  s.evm = row.evm
  s.extra = row.extra
  s.tonPub = row.tonPub
}

/** Store the phrase and its BIP39 seed under the fingerprint, as one record (one fingerprint prompt). */
export async function saveSeed(entropy: Uint8Array, imported: boolean) {
  const seed = seedFromEntropy(entropy)
  const k = deriveKeysFromSeed(seed, 0)
  const row = rowOf(k, 'Wallet 1')
  wipeKeys(k)
  await SecureStore.setItemAsync(KEY, `${toB64(entropy)}.${toB64(seed)}`, secureOpts('Save wallet'))
  wipe(seed)
  return update((s) => {
    s.accounts = [row]
    activate(s, row)
    s.imported = imported
  })
}
/** Read the secret record (fingerprint prompt). Records from before v0.2 hold only the phrase. */
async function readSecret(prompt: string): Promise<{ entropy: Uint8Array; seed: Uint8Array }> {
  const v = await SecureStore.getItemAsync(KEY, secureOpts(prompt))
  if (!v) throw new Error('Key not found. If you changed fingerprints in Android, restore the wallet from your recovery phrase on paper')
  const [e, sd] = v.split('.')
  const entropy = fromB64(e)
  return { entropy, seed: sd ? fromB64(sd) : seedFromEntropy(entropy) }
}
export const createEntropy = () => newEntropy()
export const wordsOf = (e: Uint8Array) => words(e)
export const entropyOf = (phrase: string) => entropyFromWords(phrase.split(/\s+/))

/**
 * Read the secret (fingerprint prompt), derive the active wallet's keys from the seed, run `fn`, wipe.
 * Wallets that lack the address of a newer network get it here, while the seed is open.
 */
export async function withKeys<T>(prompt: string, fn: (k: Keys) => Promise<T>, account?: number): Promise<T> {
  const s0 = await peek()
  const idx = account ?? s0.active ?? 0
  const row = s0.accounts?.find((a) => a.index === idx)
  // a wallet on a phrase added later: that phrase's own record, never the main one
  if (row?.phrase) return withPhraseKeys(prompt, row, fn)
  // an imported key or a watched address: its own record (or none), never the phrase
  if (!isSeedIndex(idx)) return withExternalKeys(prompt, row, fn, () => readSecret(prompt).then((x) => wipe(x.entropy, x.seed)))
  const { entropy, seed } = await readSecret(prompt)
  wipe(entropy)
  const s = await load()
  const k = deriveKeysFromSeed(seed, account ?? s.active ?? 0)
  let filled: Map<number, AccountRow['extra']>
  try {
    filled = missingExtra(seed, s.accounts || [], k)
  } finally {
    wipe(seed)
  }
  if (filled.size)
    await update((x) => {
      x.accounts = x.accounts?.map((a) => (filled.has(a.index) ? { ...a, extra: { ...filled.get(a.index), ...a.extra } } : a))
      const act = x.accounts?.find((a) => a.index === (x.active ?? 0))
      if (act) activate(x, act)
    })
  try {
    return await fn(k)
  } finally {
    wipeKeys(k)
  }
}
/**
 * The quantum account's keys and the usual keys of the active phrase wallet, for one fingerprint. Both wiped after `fn`.
 * Only wallets made from the main phrase have one: an imported key has no phrase to make the ML-DSA key from.
 */
export async function withQuantumKeys<T>(prompt: string, fn: (q: pq.QuantumKeys, k: Keys) => Promise<T>): Promise<T> {
  const s0 = await peek()
  const idx = s0.active ?? 0
  const row = s0.accounts?.find((a) => a.index === idx)
  if (row?.phrase || !isSeedIndex(idx)) throw new Error('The quantum account is for wallets made from the main recovery phrase')
  const { entropy, seed } = await readSecret(prompt)
  wipe(entropy)
  let q: pq.QuantumKeys, k: Keys
  try {
    q = pq.deriveQuantumKeysFromSeed(seed, idx)
    k = deriveKeysFromSeed(seed, idx)
  } finally {
    wipe(seed)
  }
  try {
    return await fn(q, k)
  } finally {
    pq.wipeQuantumKeys(q)
    wipeKeys(k)
  }
}
/** Wallets made before Zcash was added: one fingerprint derives and stores the missing addresses. */
export const addMissingAddresses = () => withKeys('Add Zcash address', async () => undefined).then(load)
export async function revealWords(): Promise<string[]> {
  const { entropy, seed } = await readSecret('Show recovery phrase')
  wipe(seed)
  const w = words(entropy)
  wipe(entropy)
  return w
}

/* ---------------- wallets on one phrase ---------------- */
/** A new wallet number on the same phrase (fingerprint: its addresses come from the seed). */
export async function addAccount(): Promise<Store> {
  const s = await load()
  const index = nextSeedIndex((s.accounts || []).map((a) => a.index))
  const row = await withKeys('Create wallet', async (k) => rowOf(k, `Wallet ${index + 1}`), index)
  return update((x) => {
    x.accounts = [...(x.accounts || []), row]
    activate(x, row)
  })
}
export async function selectAccount(index: number) {
  return update((x) => {
    const row = x.accounts?.find((a) => a.index === index)
    if (row) activate(x, row)
  })
}
export async function renameAccount(index: number, name: string) {
  const n = name.trim().slice(0, 32)
  if (!n) throw new Error('Name cannot be empty')
  return update((x) => void (x.accounts = x.accounts?.map((a) => (a.index === index ? { ...a, name: n } : a))))
}
export async function hideAccount(index: number, hidden: boolean) {
  const s = await load()
  if (hidden && (s.accounts || []).filter((a) => !a.hidden && a.index !== index).length === 0) throw new Error('You cannot hide the last visible wallet')
  return update((x) => {
    x.accounts = x.accounts?.map((a) => (a.index === index ? { ...a, hidden } : a))
    if (hidden && x.active === index) activate(x, x.accounts!.find((a) => !a.hidden)!)
  })
}
/**
 * Takes a wallet that is not on the main phrase off the list: an imported key loses its record, an added phrase loses
 * its record once no wallet on the list uses it. Wallets on the main phrase are only hidden: the phrase brings them back.
 */
export async function removeAccount(index: number) {
  const s = await load()
  const row = s.accounts?.find((a) => a.index === index)
  if (!row) throw new Error('Wallet not found')
  if (isSeedIndex(index) && !row.phrase) throw new Error('A wallet on the main phrase cannot be removed, only hidden')
  if ((s.accounts || []).filter((a) => !a.hidden && a.index !== index).length === 0) throw new Error('You cannot remove the last visible wallet')
  const after = await update((x) => {
    x.accounts = (x.accounts || []).filter((a) => a.index !== index)
    // the wallet's cards go with it (cardWallet: its own addresses)
    if (x.cards) delete x.cards[walletId([row.sol, row.evm, row.address])]
    if (x.active === index) activate(x, x.accounts.find((a) => !a.hidden)!)
  })
  if (row.kind === 'imported') await deleteImportedKey(index)
  // its Hyperliquid trading key, unless another wallet on the list has the same EVM address
  if (row.evm && !(after.accounts || []).some((a) => a.evm?.toLowerCase() === row.evm.toLowerCase())) await deleteAgent(row.evm)
  const id = row.phrase?.id
  if (id && !(after.accounts || []).some((a) => a.phrase?.id === id)) {
    await deletePhrase(id)
    await update((x) => void (x.phrases = (x.phrases || []).filter((p) => p !== id)))
  }
  return load()
}

export async function resetWallet() {
  const s0 = await load()
  for (const a of s0.accounts || []) if (a.kind === 'imported') await deleteImportedKey(a.index)
  // Hyperliquid trading keys of every wallet
  for (const evm of new Set([s0.evm, ...(s0.accounts || []).map((a) => a.evm)])) await deleteAgent(evm)
  // every added phrase: those of the list and any whose saving was cut short
  for (const id of new Set([...(s0.phrases || []), ...(s0.accounts || []).flatMap((a) => (a.phrase ? [a.phrase.id] : []))])) await deletePhrase(id)
  await SecureStore.deleteItemAsync(KEY)
  await AsyncStorage.removeItem(STATE)
  // balances, positions, the chart and staking screens kept for display go with the wallets
  await forgetWalletData()
  // the kept chain history of the wallets goes with them
  historyMem.clear()
  try {
    const keys = await AsyncStorage.getAllKeys()
    await AsyncStorage.multiRemove(keys.filter((k) => k.startsWith(HISTORY)))
  } catch {
    /* nothing kept, or storage without key listing */
  }
}

/* ---------------- networks ---------------- */
const isExtra = (c: string): c is ExtraChain => (EXTRA_CHAINS as string[]).includes(c)
/** Own address for a key family in the current network mode. */
export function addressFor(s: Store, chain: ChainKind): string | undefined {
  if (chain === 'solana') return s.sol
  if (chain === 'evm') return s.evm
  return s.extra?.[chain]?.[s.settings.mainnet ? 'main' : 'test']
}
// mainnet: the user's node alone when set, else the public pool (publicnode first, failover, the healthy one remembered)
export const solRpc = (s: Settings) => (s.mainnet ? solMainnetRpc(s.solMainRpc, 'native') : jsonRpc('https://api.devnet.solana.com'))
const hostOf = (u?: string) => {
  try {
    return u ? new URL(u).host : undefined
  } catch {
    return u
  }
}
/** Host of a node the user set by hand (Solana RPC, added EVM network): whoever runs it decides what previews say. */
export function customRpc(s: Settings, chain: ChainKind, chainId?: number): string | undefined {
  if (chain === 'solana') return s.mainnet && s.solMainRpc ? hostOf(s.solMainRpc) : undefined
  if (chain === 'evm' && chainId !== undefined) return hostOf(s.customChains.find((c) => c.id === chainId)?.rpcs[0])
  return undefined
}
export const rpcNote = (host: string) => ({ level: 'info' as Level, message: `This preview comes from the node ${host}, which was added by hand in settings. If you did not add it, cancel` })

/** A fingerprint (the seed record opens only with it) before a change that decides what previews show. */
export const confirmByFingerprint = (prompt: string) => withKeys(prompt, async () => undefined)

/** Sets the Solana RPC: a new node needs the fingerprint, going back to the default does not. */
export async function setSolRpc(url: string) {
  const v = url.trim()
  if (v && !/^https:\/\/\S+$/.test(v)) throw new Error('The RPC address must start with https://')
  if (v) await confirmByFingerprint('Change Solana RPC')
  return update((x) => void (x.settings.solMainRpc = v || undefined))
}
export const netLabel = (s: Settings) => (s.mainnet ? 'Mainnet' : 'Testnet')
export const solExplorer = (s: Settings, sig: string) => `https://explorer.solana.com/tx/${sig}${s.mainnet ? '' : '?cluster=devnet'}`

/** Jupiter's name, logo and price per mint; prices older than a minute are fetched again. */
const meta = new Map<string, { symbol: string; name?: string; verified?: boolean; usd?: number; change?: number; icon?: string; tags?: string[]; at: number }>()
/** mints Jupiter does not know whose own metadata was read already (or that have none) */
const onchainTried = new Set<string>()
async function solMeta(mints: string[], rpc?: Rpc) {
  const now = Date.now()
  const want = [...new Set(mints)].filter((m) => (meta.get(m)?.at ?? 0) < now - 60_000)
  await Promise.all(
    Array.from({ length: Math.ceil(want.length / 30) }, (_, i) =>
      jupTokens(want.slice(i * 30, i * 30 + 30).join(',')).then(
        (list) => list.forEach((t) => meta.set(t.id, { symbol: t.symbol, name: t.name, verified: t.isVerified, usd: t.usdPrice, change: t.stats24h?.priceChange, icon: t.icon, tags: t.tags, at: Date.now() })),
        () => undefined
      )
    )
  )
  // the rest: the token's own metadata (name, symbol, picture), so it is not a nameless "G64H…" without an icon
  const rest = rpc ? [...new Set(mints)].filter((m) => m !== WSOL && !meta.has(m) && !onchainTried.has(m)) : []
  if (rest.length) {
    const found = await onchainTokenMeta(rpc!, rest).catch(() => new Map())
    for (const [m, x] of found) {
      onchainTried.add(m)
      // never "fresh" by time: Jupiter is asked again next time, and may know the token by then
      if (x && (x.symbol || x.name)) meta.set(m, { symbol: x.symbol || x.name!.slice(0, 10), name: x.name, icon: x.image, at: 0 })
    }
  }
  return meta
}

/** Whose balances these are: every address of the active wallet in this network mode (never its number on the list). */
export const balancesOwner = (s: Store): CacheOwner => cacheOwner([s.sol, s.evm, ...EXTRA_CHAINS.map((c) => addressFor(s, c))], s.settings.mainnet)
/** Balances from the last refresh, shown at once while fresh ones load. */
export async function cachedBalances(s: Store): Promise<Asset[] | null> {
  return (await vc.read<Asset[]>('balances', balancesOwner(s), 0).catch(() => null))?.v ?? null
}

/** A source that fails or takes longer than `ms` gives its last known coins and does not hold up the rest. */
function inTime<T>(p: Promise<T>, fallback: () => T, ms = 6000): Promise<T> {
  return new Promise((resolve) => {
    const t = setTimeout(() => resolve(fallback()), ms)
    p.then(
      (v) => (clearTimeout(t), resolve(v)),
      () => (clearTimeout(t), resolve(fallback()))
    )
  })
}

async function solAssets(s: Store, known: string[]): Promise<Asset[]> {
  const st = s.settings
  // names and prices of the coins seen last time load while the balances do
  const early = st.mainnet ? solMeta([WSOL, ...known]) : null
  const rpc = solRpc(st)
  const sol = await solBalancesDetailed(rpc, s.sol!)
  await early
  const m = st.mainnet ? await solMeta([WSOL, ...sol.tokens.filter((t) => t.mint !== 'SOL').map((t) => t.mint)], rpc) : new Map()
  return sol.tokens.map((t) => {
    const ui = formatUnits(t.amount, t.decimals)
    const mm = m.get(t.mint === 'SOL' ? WSOL : t.mint)
    return { chain: 'solana', chainName: 'Solana', id: t.mint, symbol: t.mint === 'SOL' ? 'SOL' : mm?.symbol || `${t.mint.slice(0, 4)}…`, name: t.mint === 'SOL' ? undefined : mm?.name, tags: t.mint === 'SOL' ? undefined : mm?.tags, decimals: t.decimals, amount: t.amount.toString(), ui, usd: mm?.usd ? Number(ui) * mm.usd : undefined, change24h: mm?.change, icon: t.mint === 'SOL' ? undefined : mm?.icon, partial: t.mint === 'SOL' && sol.partial ? true : undefined, spam: solSpam(t.mint, mm) } as Asset
  })
}

export interface BalanceOpts {
  /**
   * Called as networks answer (a few at a time): the whole list so far, networks still loading with their last
   * coins. Also after the refresh has returned, when a network slower than its 6 s answers at last.
   */
  onUpdate?: (assets: Asset[]) => void
}
/** updates that land together are one call to onUpdate */
const UPDATE_GAP_MS = 120

/**
 * Every network at once, prices alongside. A slow network keeps its last balances for this refresh (6 s each);
 * its answer, when it comes later, still updates the stored list and `onUpdate`.
 */
export async function balances(s: Store, o: BalanceOpts = {}): Promise<Asset[]> {
  const st = s.settings
  const net = { testnet: !st.mainnet }
  const owner = balancesOwner(s)
  const prev = (await cachedBalances(s)) || []
  const kept = (f: (a: Asset) => boolean) => prev.filter(f)
  const priced = Object.keys(COINGECKO)
  const none: [Record<string, number>, Record<string, number>] = [{}, {}]
  // one source per network; each starts with that network's last known coins
  const sources: { family: 'solana' | 'other'; load: () => Promise<Asset[]>; last: Asset[] }[] = []
  if (!(st.hiddenFamilies.includes('solana') || !s.sol))
    sources.push({
      family: 'solana',
      load: () =>
        solAssets(
          s,
          prev.filter((a) => a.chain === 'solana' && a.id !== 'SOL').map((a) => a.id)
        ),
      last: kept((a) => a.chain === 'solana')
    })
  for (const c of s.evm ? chainsFor(st.mainnet) : [])
    sources.push({
      family: 'other',
      load: () =>
        holdingsFor(c, s.evm as `0x${string}`, prev).then((list) =>
          list.map((b) => ({ chain: 'evm', chainId: b.chainId, chainName: evmChain(b.chainId)!.name, id: b.token, symbol: b.symbol, decimals: b.decimals, amount: b.amount.toString(), ui: evmUi(b.amount, b.decimals), ...evmAssetFields(b, evmUi(b.amount, b.decimals)) }) as Asset)
        ),
      last: kept((a) => a.chain === 'evm' && a.chainId === c.id)
    })
  for (const c of (s.extra ? EXTRA_CHAINS : []).filter((c) => !st.hiddenFamilies.includes(c) && addressFor(s, c)))
    sources.push({
      family: 'other',
      load: () =>
        extraBalances(c, net, addressFor(s, c)!).then((list) =>
          list.map((b) => ({ chain: b.chain, chainName: extraNetworkName(b.chain, net.testnet), id: b.id, symbol: b.symbol, decimals: b.decimals, amount: b.amount.toString(), ui: formatUnits(b.amount, b.decimals) }) as Asset)
        ),
      last: kept((a) => a.chain === c)
    })
  const slots = sources.map((x) => x.last)
  let px: Record<string, number> = {}
  let ch: Record<string, number> = {}
  // fresh EVM, Bitcoin, Tron and TON coins get the USD price (the last known one if prices are late);
  // kept ones already have theirs
  const last: Record<string, { p: number; c?: number }> = {}
  for (const a of prev) if (a.usd !== undefined && Number(a.ui) > 0) last[a.symbol] = { p: a.usd / Number(a.ui), c: a.change24h }
  const compose = (): Asset[] =>
    sources.flatMap((src, i) =>
      src.family === 'solana'
        ? slots[i]
        : slots[i].map((a) => {
            const p = px[a.symbol] ?? last[a.symbol]?.p
            return a.usd !== undefined || p === undefined || a.byAddress ? a : { ...a, usd: Number(a.ui) * p, change24h: ch[a.symbol] ?? last[a.symbol]?.c }
          })
    )
  let returned = false
  let timer: ReturnType<typeof setTimeout> | null = null
  let late = false
  const emit = () => {
    late ||= returned
    if (timer) return
    timer = setTimeout(() => {
      timer = null
      const out = compose()
      o.onUpdate?.(out)
      // an answer after the refresh returned: the stored list gets it too
      if (late) void vc.write('balances', owner, out)
      late = false
    }, UPDATE_GAP_MS)
  }
  const prices = st.mainnet ? Promise.all([usdPrices(priced), usdChanges24h(priced).catch(() => ({}) as Record<string, number>)]) : Promise.resolve(none)
  const jobs = [
    inTime(
      prices.then(([p, c]) => ((px = p), (ch = c), emit())),
      () => undefined
    ),
    ...sources.map((src, i) =>
      inTime(
        src.load().then((v) => ((slots[i] = v), emit())),
        () => undefined
      )
    )
  ]
  await Promise.all(jobs)
  returned = true
  const out = compose()
  void refreshExtra()
  void vc.write('balances', owner, out)
  return out
}

/* ---------------- history from the chain ---------------- */
// The Solana transactions of the active wallet (core/sol/activity.ts), kept per address and network mode (a wallet
// number can later hold another address): the history tab draws the kept list at once and refreshes it in the background.
const HISTORY = 'qwallet.history.'
const historyKey = (s: Store) => `${HISTORY}${s.settings.mainnet ? 'main' : 'test'}.${s.sol}`
const historyMem = new Map<string, ChainTx[]>()
const historyAt = new Map<string, number>()
const historyRun = new Map<string, Promise<ChainTx[]>>()
/** The list from memory, when this run of the app has read it already (the first frame of the tab). */
export const peekHistory = (s: Store): ChainTx[] | undefined => historyMem.get(historyKey(s))
/** The list from the last refresh. */
export async function cachedHistory(s: Store): Promise<ChainTx[]> {
  const k = historyKey(s)
  const hit = historyMem.get(k)
  if (hit) return hit
  const raw = await AsyncStorage.getItem(k).catch(() => null)
  let list: ChainTx[] = []
  try {
    list = raw ? (JSON.parse(raw) as ChainTx[]) : []
  } catch {
    list = []
  }
  if (!historyMem.has(k)) historyMem.set(k, list)
  return historyMem.get(k)!
}
async function historyMeta(mints: string[]) {
  const m = await solMeta(mints)
  const out = new Map<string, { symbol: string; icon?: string; spam?: boolean }>()
  for (const x of mints) {
    const v = m.get(x)
    if (v) out.set(x, { symbol: v.symbol, icon: v.icon, spam: !!solSpam(x, v) })
  }
  return out
}
/** Reads new transactions from the chain (not more often than every 20 s unless `force`, one run at a time). */
export function refreshHistory(s: Store, force = false): Promise<ChainTx[]> {
  const k = historyKey(s)
  if (!s.sol || s.settings.hiddenFamilies.includes('solana')) return Promise.resolve([])
  const running = historyRun.get(k)
  if (running) return running
  if (!force && Date.now() - (historyAt.get(k) || 0) < 20_000) return cachedHistory(s)
  const owner = s.sol
  const run = (async () => {
    const prev = await cachedHistory(s)
    const next = await solActivity(solRpc(s.settings), owner, prev, { meta: s.settings.mainnet ? historyMeta : undefined })
    historyMem.set(k, next)
    historyAt.set(k, Date.now())
    void AsyncStorage.setItem(k, JSON.stringify(next)).catch(() => undefined)
    return next
  })().finally(() => historyRun.delete(k))
  historyRun.set(k, run)
  return run
}

/* ---------------- previews and signing ---------------- */
const pending = new Map<string, { preview: Preview; run: () => Promise<JournalEntry> }>()
/** A preview built elsewhere (staking) that confirm() then runs. */
export const addPending = (preview: Preview, run: () => Promise<JournalEntry>) => void pending.set(preview.id, { preview, run })
/** The active wallet's row: kind and network decide what it may sign. */
export const activeRow = (s: Store) => s.accounts?.find((a) => a.index === (s.active ?? 0))
const rid = () => Math.random().toString(36).slice(2) + Date.now().toString(36)
/** An EVM swap preview whose quote ran out: false when it is gone (being signed, signed or expired). */
export const dropPending = (id: string) => pending.delete(id)
export const levelOf = (f: { level: Level }[]): Level => (f.some((x) => x.level === 'block') ? 'block' : f.some((x) => x.level === 'warn') ? 'warn' : 'ok')

export async function solChanges(s: Settings, a: SolAnalysis): Promise<Change[]> {
  const m = s.mainnet ? await solMeta([WSOL, ...a.tokens.map((t) => t.mint)]) : new Map()
  const out: Change[] = []
  if (a.solDelta) out.push({ symbol: 'SOL', amount: (a.solDelta > 0n ? '+' : '') + formatUnits(a.solDelta, 9) })
  for (const t of a.tokens) out.push({ symbol: m.get(t.mint)?.symbol || `${t.mint.slice(0, 4)}…${t.mint.slice(-4)}`, amount: (t.delta > 0n ? '+' : '') + formatUnits(t.delta, t.decimals), icon: m.get(t.mint)?.icon })
  return out
}
export const evmChanges = (a: EvmAnalysis): Change[] => a.changes.map((c) => ({ symbol: c.symbol, amount: (c.delta > 0n ? '+' : '') + evmUi(c.delta, c.decimals) }))

/* ---------------- the person's cards (src/card-ui.tsx) ---------------- */
/** Which wallet a card belongs to: its addresses, so a card stays with its wallet whatever the list order. */
export const cardWallet = (s: Store) => walletId([s.sol, s.evm, activeRow(s)?.address])
export const cardsOf = (s: Store): Card[] => s.cards?.[cardWallet(s)] || []
/** The active wallet's saved deposit addresses on a key family, as known addresses for the recipient check. */
function cardKnown(s: Store, chain: ChainKind, skip?: { cardId: string; net: string; coin: string }) {
  return cardsOf(s).flatMap((c) => c.deposits.filter((d) => cardNet(d.net).family === chain && !(skip && skip.cardId === c.id && skip.net === d.net && skip.coin === d.coin)).map((d) => ({ address: d.address, label: `card ${cardLabel(c)} "${c.name}"`, source: 'book' as const })))
}
/**
 * Saves a card of the active wallet (new, or changed). New or changed deposit addresses ask for the fingerprint
 * first (the screen has shown old → new): a deposit address is the one place top-ups go besides the wallet.
 */
export async function saveCard(card: Card): Promise<Store> {
  const bad = cardProblem(card)
  if (bad) throw new Error(bad)
  const s = await load()
  const key = cardWallet(s)
  const before = (s.cards?.[key] || []).find((c) => c.id === card.id)
  const now = Date.now()
  // an address kept as it was keeps its date and last check; a new or changed one starts both over
  const deposits = card.deposits.map((d): CardDeposit => {
    const was = before?.deposits.find((b) => sameDeposit(b, { ...d, address: d.address.trim() }))
    return { net: d.net, coin: d.coin, address: d.address.trim(), saved: was ? was.saved || before!.added : now, ...(was?.check ? { check: was.check } : {}) }
  })
  const clean: Card = { ...card, name: card.name.trim().slice(0, 32), providerName: card.providerName?.trim().slice(0, 24) || undefined, last4: card.last4 || undefined, deposits }
  if (depositChanges(before?.deposits || [], clean.deposits).length) await confirmByFingerprint(before ? 'Change card addresses' : 'Save card')
  return update((x) => {
    const list = x.cards?.[key] || []
    x.cards = { ...(x.cards || {}), [key]: list.some((c) => c.id === clean.id) ? list.map((c) => (c.id === clean.id ? clean : c)) : [...list, clean] }
  })
}
/**
 * Checks a saved deposit address: read-only on-chain checks (core/cardcheck.ts) plus the usual poisoning checks
 * of the address; the verdict is kept on the deposit (its date drives the 30-day reminder). Sends nothing.
 */
export async function checkCardDeposit(s: Store, cardId: string, d: Pick<CardDeposit, 'net' | 'coin'>): Promise<CheckVerdict> {
  const card = cardsOf(s).find((c) => c.id === cardId)
  const dep = card?.deposits.find((x) => x.net === d.net && x.coin === d.coin)
  if (!card || !dep) throw new Error('Card address not found')
  const family = cardNet(dep.net).family
  const own = [addressFor(s, family), ...(s.accounts || []).map((a) => (family === 'solana' ? a.sol : family === 'evm' ? a.evm : a.extra[family]?.main))].filter((x): x is string => !!x)
  const env = { sol: solRpc({ ...s.settings, mainnet: true }), tron: { testnet: false }, ton: { testnet: false } }
  const [v, poison] = await Promise.all([checkDeposit(dep, env, { provider: cardLabel(card), own, safe: !!providerOf(card.provider).ownAccount }), checkCardAddress(s, family, dep.address.trim(), { cardId, net: dep.net, coin: dep.coin }).catch(() => null)])
  // a lookalike of another saved address or the wallet's own is worse than anything the chain says
  const verdict: CheckVerdict = poison?.level === 'block' ? { tone: 'neg', title: poison.message, lines: v.lines } : poison?.level === 'warn' && v.tone === 'pos' ? { ...v, lines: [poison.message, ...v.lines] } : v
  await update((x) => {
    const key = cardWallet(x)
    x.cards = { ...(x.cards || {}), [key]: (x.cards?.[key] || []).map((c) => (c.id !== cardId ? c : { ...c, deposits: c.deposits.map((y) => (y.net === dep.net && y.coin === dep.coin && y.address === dep.address ? { ...y, check: { at: Date.now(), tone: verdict.tone, title: verdict.title } } : y)) })) }
  })
  return verdict
}
export async function removeCard(id: string): Promise<Store> {
  await confirmByFingerprint('Delete card')
  return update((x) => {
    const key = cardWallet(x)
    x.cards = { ...(x.cards || {}), [key]: (x.cards?.[key] || []).filter((c) => c.id !== id) }
  })
}
/**
 * The recipient check of a card's deposit address as it is pasted or used: the usual poisoning checks against this
 * wallet, the book, past recipients and the card's other addresses, but not against the address being checked.
 */
export const checkCardAddress = (s: Store, chain: ChainKind, address: string, at?: { cardId: string; net: string; coin: string }, old?: string) => checkTo(s, chain, address, undefined, { cards: false, extra: [...cardKnown(s, chain, at), ...(old ? [{ address: old, label: 'previous address of this card', source: 'book' as const }] : [])] })

export async function checkTo(s: Store, chain: ChainKind, to: string, token?: string, o: { cards?: boolean; extra?: { address: string; label: string; source: 'book' }[] } = {}) {
  const own = { address: addressFor(s, chain)!, label: 'This wallet', source: 'own' as const }
  const mode = s.settings.mainnet ? 'main' : 'test'
  const otherWallets = (s.accounts || []).filter((a) => a.index !== (s.active ?? 0)).map((a) => ({ address: chain === 'solana' ? a.sol : chain === 'evm' ? a.evm : a.extra[chain]?.[mode], label: a.name, source: 'own' as const })).filter((a): a is { address: string; label: string; source: 'own' } => !!a.address)
  // a plain send to a lookalike of a card's deposit address is caught like one of a contact's
  const known = [own, ...otherWallets, ...(o.cards === false ? [] : cardKnown(s, chain)), ...(o.extra || []), ...s.book.filter((b) => b.chain === chain).map((b) => ({ address: b.address, label: b.label, source: 'book' as const })), ...s.journal.filter((j) => j.chain === chain && j.status === 'confirmed' && j.to).map((j) => ({ address: j.to!, label: 'past recipient', source: 'sent' as const }))]
  if (isExtra(chain)) return checkRecipient(to, { chain, self: own.address, known: known as any, poisoners: new Set(), tokenAddress: token, ...extraRecipientHooks(chain, !s.settings.mainnet) })
  if (chain === 'solana') {
    const kind = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(to) ? await classify(solRpc(s.settings), to).catch(() => undefined) : undefined
    return checkRecipient(to, { chain, self: s.sol, known: known as any, poisoners: new Set(), isMintOrProgram: () => kind === 'mint' || kind === 'program', isTokenAccount: () => kind === 'token-account', isOffCurve: () => kind === 'other', tokenAddress: token })
  }
  return checkRecipient(to, { chain, self: s.evm, known: known as any, poisoners: new Set(), tokenAddress: token })
}

/** The app reloads its state when the history changes in the background. */
const journalWatchers = new Set<() => void>()
export function onJournal(f: () => void) {
  journalWatchers.add(f)
  return () => void journalWatchers.delete(f)
}
export async function journal(e: JournalEntry) {
  await update((s) => void (s.journal = [e, ...s.journal].slice(0, 300)))
  journalWatchers.forEach((f) => f())
}
export async function journalSet(id: string, patch: Partial<JournalEntry>) {
  await update((s) => void (s.journal = s.journal.map((j) => (j.id === id ? { ...j, ...patch } : j))))
  journalWatchers.forEach((f) => f())
}

/**
 * A plain send. With `card` (cardRecipient() from a saved card) it is a top-up: the address must be that card's
 * deposit address and the coin the one it was saved for; the history calls it «Card top-up …».
 */
export async function prepareSend(s: Store, a: Asset, amount: string, toRaw: string, max = false, card?: CardRecipient): Promise<Preview> {
  const refusal = signRefusal(activeRow(s), a.chain) // a watched wallet, or a key of another network
  if (refusal) throw new Error(refusal)
  const st = s.settings
  const to = toRaw.trim()
  const native = isExtra(a.chain) ? EXTRA_NATIVE[a.chain] : undefined
  if (card !== undefined) {
    const want = cardToken(card.net, card.coin)
    const same = (x: string, y: string) => (a.chain === 'evm' ? x.toLowerCase() === y.toLowerCase() : x === y)
    if (!isCardRecipient(card) || to !== card.address) throw new Error('You can only top up a saved card address')
    if (!want || want.chain !== a.chain || (want.chainId ?? undefined) !== (a.chainId ?? undefined) || !same(want.id, a.id)) throw new Error(`This card address accepts only ${card.coin} on ${cardNet(card.net).name}`)
  }
  const v = card ? await checkCardAddress(s, a.chain, to, { cardId: card.cardId, net: card.net, coin: card.coin }) : await checkTo(s, a.chain, to, a.id === 'SOL' || a.id === 'native' || a.id === native?.symbol ? undefined : a.id)
  const flags: Preview['flags'] = v.level === 'ok' ? [] : [{ level: v.level as Level, message: v.message }]
  const id = rid()
  const label = card ? card.label : v.code === 'known' ? (v.similarTo?.label as string) : undefined
  const title = card ? 'Card top-up' : 'Transfer'
  const ref: CardRef | undefined = card ? { id: card.cardId, name: card.cardName, provider: card.provider, net: card.net, coin: card.coin, usd: usdOf(card.coin, Number(amount), a.usd !== undefined && Number(a.ui) > 0 ? a.usd / Number(a.ui) : undefined) } : undefined
  const mark = (e: JournalEntry): JournalEntry => (ref ? { ...e, kind: 'card', title: cardTitle(ref.provider), flow: `${amount} ${a.symbol} · ${e.network}`, card: ref } : e)
  if (v.level === 'block') return { id, kind: 'send', title, network: netLabel(st), changes: [], to: { address: to }, flags, level: 'block', expiresAt: 0 }
  if (isExtra(a.chain) && native) {
    const chain = a.chain
    const net = { testnet: !st.mainnet }
    const network = extraNetworkName(chain, net.testnet)
    const from = addressFor(s, chain)
    if (!from) throw new Error('No address for this network yet: open Receive and add it with your fingerprint')
    const p = await extraPrepare(chain, net, { from, to, assetId: a.id, amount: (chain === 'bitcoin' || chain === 'zcash') && max ? 'max' : parseUnits(amount, a.decimals), tonPub: s.tonPub ? Uint8Array.from(s.tonPub.match(/../g)!.map((h) => parseInt(h, 16))) : undefined })
    flags.push(...p.notes)
    const ui = formatUnits(p.amount, a.decimals)
    const px = st.mainnet ? await usdPrices([a.symbol]) : {}
    const preview: Preview = { id, kind: 'send', title, network, changes: [{ symbol: a.symbol, amount: '-' + ui, usd: px[a.symbol] !== undefined ? -Number(ui) * px[a.symbol] : undefined }], fee: `${chain === 'bitcoin' || chain === 'zcash' ? '' : 'up to '}${formatUnits(p.fee, native.decimals)} ${native.symbol}`, to: { address: to, label }, flags, level: levelOf(flags), expiresAt: Date.now() + (chain === 'tron' ? 240_000 : 90_000) }
    pending.set(id, {
      preview,
      run: () =>
        withKeys(`Send ${ui} ${a.symbol}`, async (k) => {
          const r = await extraSend(k.extra, p)
          const e: JournalEntry = { id, t: Date.now(), account: k.account, kind: 'send', chain, assets: [{ symbol: a.symbol, chain }], network, title: `${ui} ${a.symbol} to ${to.slice(0, 4)}…${to.slice(-4)}`, to, status: 'sent', hash: r.hash, explorer: r.explorer, check: { ...r.status, testnet: net.testnet } }
          await journal(mark(e))
          void refreshExtra()
          return mark(e)
        })
    })
    return preview
  }
  if (a.chain === 'solana') {
    const rpc = solRpc(st)
    const built = await buildSolTransfer(rpc, { owner: s.sol!, to, mint: a.id, amount, priority: st.mainnet })
    const an = await analyzeSolana(rpc, s.sol!, built.message)
    flags.push(...an.flags)
    if (built.createsAccount) flags.push({ level: 'info', message: 'The recipient has no account for this token yet: the sender pays to create it' })
    const host = customRpc(st, 'solana')
    if (host) flags.push(rpcNote(host))
    const preview: Preview = { id, kind: 'send', title, network: netLabel(st), changes: await solChanges(st, an), fee: formatUnits(an.fee, 9) + ' SOL', to: { address: to, label }, flags, level: levelOf(flags), rpc: host, expiresAt: Date.now() + 60_000 }
    pending.set(id, {
      preview,
      run: () =>
        withKeys(`Send ${amount} ${a.symbol}`, async (k) => {
          const sig = solSign(built.message, k.sol.key)
          const tx = wireTx([sig], built.message)
          const signature = b58.encode(sig)
          // a lost answer is not a failure: the entry goes into the history and confirmSol re-sends the same bytes
          await sendSolKnown(rpc, tx, signature)
          const e: JournalEntry = { id, t: Date.now(), account: k.account, kind: 'send', chain: 'solana', assets: [{ symbol: a.symbol, icon: a.icon, chain: 'solana' }], network: netLabel(st), title: `${amount} ${a.symbol} to ${to.slice(0, 4)}…${to.slice(-4)}`, to, status: 'sent', hash: signature, explorer: solExplorer(st, signature) }
          await journal(mark(e))
          void confirmSol(rpc, tx, signature, built.lastValidBlockHeight).then((r) => journalSet(id, { status: r.status, error: r.error }))
          return mark(e)
        })
    })
    return preview
  }
  const c = evmChain(a.chainId!)!
  const tx: EvmTx = transferTx(c.id, s.evm as `0x${string}`, to as `0x${string}`, a.id as any, amount, a.decimals)
  const an = await analyzeEvm(tx)
  flags.push(...an.flags)
  const host = customRpc(st, 'evm', c.id)
  if (host) flags.push(rpcNote(host))
  const preview: Preview = { id, kind: 'send', title, network: c.name, changes: evmChanges(an), fee: `up to ${evmUi(an.feeWei, 18)} ${c.native}`, to: { address: to, label }, flags, level: levelOf(flags), rpc: host, expiresAt: Date.now() + 90_000 }
  pending.set(id, {
    preview,
    run: () =>
      withKeys(`Send ${amount} ${a.symbol}`, async (k) => {
        const entry = (hash: string, error?: string): JournalEntry => ({ id, t: Date.now(), account: k.account, kind: 'send', chain: 'evm', assets: [{ symbol: a.symbol, chain: 'evm', chainId: a.chainId }], network: c.name, title: `${amount} ${a.symbol} to ${to.slice(0, 6)}…${to.slice(-4)}`, to, status: 'sent', hash, error, explorer: c.explorer ? `${c.explorer}/tx/${hash}` : undefined })
        let hash: `0x${string}`
        try {
          hash = await signAndSendEvm(k.evm.key, tx, an)
        } catch (err) {
          // the answer was lost: the transfer may land, so it is recorded and watched (a retry would pay twice)
          if (err instanceof EvmSendUnknownError) {
            await journal(mark(entry(err.hash, 'Lost the network response: check the explorer')))
            void waitEvm(c.id, err.hash).then((st2) => journalSet(id, { status: st2, error: undefined }), () => undefined)
          }
          throw err
        }
        const e = entry(hash)
        await journal(mark(e))
        void waitEvm(c.id, hash).then((st2) => journalSet(id, { status: st2 }), () => undefined)
        return mark(e)
      })
  })
  return preview
}

export async function prepareSwap(s: Store, from: Asset, outputMint: string, amount: string): Promise<Preview> {
  const refusal = signRefusal(activeRow(s), 'solana')
  if (refusal) throw new Error(refusal)
  const st = s.settings
  if (!st.mainnet) throw new Error('Swaps via Jupiter work only on mainnet')
  const order = await jupOrder({ inputMint: from.id === 'SOL' ? WSOL : from.id, outputMint, amount: parseUnits(amount, from.decimals), taker: s.sol! })
  const txBytes = fromB64(order.transaction!)
  const { message } = parseTransaction(txBytes)
  const an = await analyzeSolana(solRpc(st), s.sol!, message)
  const flags: Preview['flags'] = [...an.flags]
  if (Number(order.priceImpactPct || 0) > 0.02) flags.push({ level: 'warn', message: `High price impact: ${(Number(order.priceImpactPct) * 100).toFixed(1)}%` })
  const unknown = an.programs.filter((p) => !programName(p))
  if (unknown.length) flags.push({ level: 'info', message: `Route goes through programs: ${unknown.map((p) => p.slice(0, 4) + '…').join(', ')}` })
  const host = customRpc(st, 'solana')
  if (host) flags.push(rpcNote(host))
  const id = rid()
  const preview: Preview = { id, kind: 'swap', title: 'Swap', network: netLabel(st), changes: await solChanges(st, an), fee: formatUnits(an.fee, 9) + ' SOL', flags, level: levelOf(flags), rpc: host, expiresAt: Date.now() + 40_000 }
  pending.set(id, {
    preview,
    run: () =>
      withKeys('Confirm swap', async (k) => {
        const { signatures, message: msg } = parseTransaction(txBytes)
        const m = decodeMessage(msg)
        const idx = m.accountKeys.indexOf(k.sol.address)
        if (idx < 0 || idx >= m.numRequiredSignatures) throw new Error('This wallet is not a signer of this transaction')
        const sigs = Array.from({ length: m.numRequiredSignatures }, (_, i) => signatures[i] || new Uint8Array(64))
        sigs[idx] = solSign(msg, k.sol.key)
        const r = await jupExecute(toB64(serializeTransaction(sigs, msg)), order.requestId)
        const sig = r.signature || b58.encode(sigs[idx])
        const e: JournalEntry = { id, t: Date.now(), account: k.account, kind: 'swap', chain: 'solana', network: netLabel(st), assets: movedAssets(preview.changes), title: swapTitle(preview.changes), status: r.status === 'Success' ? 'confirmed' : 'failed', hash: sig, explorer: solExplorer(st, sig), error: r.status === 'Success' ? undefined : r.error || 'swap failed' }
        await journal(e)
        return e
      })
  })
  return preview
}

/** Price for the swap form (no transaction yet). */
export async function quoteSwap(s: Store, from: Pick<Asset, 'id' | 'decimals'>, to: { id: string; decimals: number }, amount: string) {
  const mint = (x: string) => (x === 'SOL' ? WSOL : x)
  const q = await jupQuote({ inputMint: mint(from.id), outputMint: mint(to.id), amount: parseUnits(amount, from.decimals) })
  return jupQuoteView(q, to.decimals)
}
export const searchTokens = (query: string) => jupTokens(query)

/** Coins of a change list, what left first: the logos in the history. */
export const movedAssets = (changes: Change[], chain: ChainKind = 'solana', chainId?: number) =>
  [...changes].sort((x, y) => Number(x.amount.startsWith('+')) - Number(y.amount.startsWith('+'))).slice(0, 2).map((c) => ({ symbol: c.symbol, icon: c.icon, chain, chainId }))
/** "1.5 SOL to 262.18 USDC" for a swap, the single change otherwise. */
export function swapTitle(changes: Change[]) {
  const out = changes.find((c) => c.amount.startsWith('-'))
  const inc = changes.find((c) => !c.amount.startsWith('-'))
  if (out && inc) return `${out.amount.slice(1)} ${out.symbol} to ${inc.amount.replace(/^\+/, '')} ${inc.symbol}`
  return changes.map((c) => `${c.amount} ${c.symbol}`).join(', ')
}
/** Swap list: well-known tokens and the most-used verified ones right now. */
export async function swapLists() {
  const [majors, top] = await Promise.all([jupMajors(), jupTopTokens(100)])
  return { majors, top }
}

/** Keeps a preview built elsewhere (revoking an approval) for confirm(). */
export const keepPreview = (preview: Preview, run: () => Promise<JournalEntry>) => void pending.set(preview.id, { preview, run })

export async function confirm(id: string): Promise<JournalEntry> {
  const op = pending.get(id)
  if (!op) throw new Error('This request is out of date, review it again')
  if (op.preview.level === 'block') throw new Error('Transaction blocked')
  if (Date.now() > op.preview.expiresAt) {
    pending.delete(id)
    throw new Error('Time to confirm ran out, review the transaction again')
  }
  pending.delete(id)
  return op.run()
}

/** Follows Tron and TON staking entries (stakenet.ts) the same way as transfers. */
export const watchExtra = () => void refreshExtra()
/** Re-check Bitcoin, Tron, TON and Zcash transfers that are still on the way. */
let refreshing = false
async function refreshExtra() {
  if (refreshing) return
  refreshing = true
  try {
    for (let round = 0; round < 40; round++) {
      const open = (await load()).journal.filter((j) => isExtra(j.chain) && j.status === 'sent' && j.check)
      if (!open.length) return
      for (const j of open) {
        const st = await extraStatus(j.chain as ExtraChain, { testnet: j.check!.testnet }, j.check!).catch(() => 'pending' as const)
        if (st !== 'pending') await journalSet(j.id, { status: st })
        else if (Date.now() - j.t > 86_400_000) await journalSet(j.id, { status: 'expired' })
      }
      // Bitcoin and Zcash blocks take minutes and their keyless servers allow few requests: every 30 s is enough
      await new Promise((r) => setTimeout(r, open.some((j) => j.chain !== 'bitcoin' && j.chain !== 'zcash') ? 5000 : 30000))
    }
  } finally {
    refreshing = false
  }
}

/** Adds an EVM network by its RPC (checked: it must answer eth_chainId, with the id given if any). */
export async function addCustomChain(f: { name: string; rpc: string; chainId?: number; symbol: string; explorer: string; testnet: boolean }) {
  const id = await probeEvmRpc(f.rpc)
  if (f.chainId && f.chainId !== id) throw new Error(`The RPC serves network ${id}, not ${f.chainId}`)
  if (allChains().some((c) => c.id === id)) throw new Error(`Network ${id} is already in the list`)
  const explorer = f.explorer.trim().replace(/\/+$/, '')
  if (explorer && !/^https:\/\/\S+$/.test(explorer)) throw new Error('The explorer address must start with https://')
  // the added node will build every preview in this network: the fingerprint, as for a signature
  await confirmByFingerprint('Add network')
  const chain: EvmChain = { id, key: `custom-${id}`, name: f.name.trim().slice(0, 32) || `Network ${id}`, testnet: f.testnet, native: f.symbol.trim().slice(0, 10) || 'ETH', rpcs: [f.rpc.trim()], explorer, tokens: [] }
  return update((x) => void (x.settings.customChains = [...x.settings.customChains, chain]))
}

export async function airdrop(s: Store) {
  return solRpc(s.settings)('requestAirdrop', [s.sol, 1_000_000_000]).catch(() => {
    throw new Error('The devnet faucet is closed to apps. Get test SOL at faucet.solana.com')
  })
}
export { client }
