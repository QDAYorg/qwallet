// Background service worker: the only place where the seed and keys exist in the extension.
// Extension pages (popup, approval window) can use the wallet; web pages can only ask through the
// content script, and every connect and signature needs an approval in an extension window.
import {
  EVM_CHAINS,
  analyzeEvm,
  analyzeSolana,
  b58,
  buildSolTransfer,
  checkRecipient,
  chainsFor,
  allChains,
  probeEvmRpc,
  setUserChains,
  usdPrices,
  usdChanges24h,
  COINGECKO,
  classify,
  client,
  confirmSol,
  watchSolSigned,
  deriveKeys,
  deriveKeysFromSeed,
  seedFromEntropy,
  entropyFromWords,
  evmBalances,
  evmChain,
  evmUi,
  formatUnits,
  fromB64,
  fromUtf8,
  jsonRpc,
  jupExecute,
  jupOrder,
  jupQuote,
  jupTokens,
  jupTopTokens,
  jupMajors,
  newEntropy,
  open,
  parseTransaction,
  parseUnits,
  programName,
  seal,
  serializeTransaction,
  signAndSendEvm,
  signEvmMessage,
  signEvmTypedData,
  solBalancesDetailed,
  solSign,
  toB64,
  transferTx,
  typedDataFlags,
  waitEvm,
  wipe,
  wipeKeys,
  wireTx,
  words,
  decodeMessage,
  solMessageIsTransaction,
  SOL_MESSAGE_IS_TX,
  EXTRA_CHAINS,
  EXTRA_NATIVE,
  extraAddress,
  extraBalances,
  extraNetworkName,
  extraPrepare,
  extraRecipientHooks,
  extraSend,
  extraStatus,
  analyzeTypedData,
  b64Capped,
  calldataCapped,
  evmSignRequest,
  evmTypedRequest,
  messageText,
  sendSolKnown,
  typedText,
  EvmSendUnknownError,
  REQUEST_LIMITS,
  labelEvm,
  labelSolana,
  siteOf,
  solActivity,
  solFactsOfMessage,
  siteLevel,
  idnFlag,
  parseChainId,
  accountsPermission,
  SITE_READ_METHODS,
  siteReadFailure,
  type ChainTx,
  type ExtraChain,
  type ExtraNet,
  type ExtraStatusArgs,
  type EvmAnalysis,
  type EvmTx,
  type Keys,
  type Rpc,
  type SolAnalysis,
  type VaultFile
} from '@qwallet/core'
import { SOL_PUBLIC_RPCS, solMainnetRpc } from '@qwallet/core/sol/pool'
import { onchainTokenMeta } from '@qwallet/core/sol/tokenmeta'
import { splitHome } from '@qwallet/core/holdings'
import { DEFI_SCOPE } from '@qwallet/core/defiview'
import { cacheOwner, fromJson, viewCacheKey } from '@qwallet/core/viewcache'
import type { ShownPortfolio } from '@qwallet/core/positions/shown'
import { installCrashReports } from './crash'
installCrashReports('worker') // sends nothing unless Settings → «Send error reports» is on
import { evmAssetExtras, guardSite, holdingsFor, securityHandlers, sendByName, solSpam, type BgCtx } from './security'
import { isSeedIndex, nextSeedIndex } from '@qwallet/core'
import { accountMessage, externalKeys, forgetImported, guardSign, guardSite as guardWalletSite, resealVault, siteAccounts, unlockKeyring, type WalletRow } from './accounts-bg'
import { stakeRouter } from './stake-bg'
import { netStakeRouter } from './stakenet-bg'
import { DEFAULT_SETTINGS, NET_LABEL, type Asset, type ChainKind, type CustomChain, type JournalAsset, type BookEntry, type Change, type JournalEntry, type Level, type Preview, type Settings, type WalletState } from './shared'
import { evmSwapMessage, kickBridges, type SwapHost } from './evmswap'

/* ---------------- storage ---------------- */
const local = chrome.storage.local
const session = chrome.storage.session
async function get<T>(k: string, d: T): Promise<T> {
  return ((await local.get(k))[k] as T) ?? d
}
const set = (k: string, v: unknown) => local.set({ [k]: v })
async function settings(): Promise<Settings> {
  const s = { ...DEFAULT_SETTINGS, ...(await get<Partial<Settings>>('settings', {})) }
  // the core's chain list follows the user's added and switched-off networks
  setUserChains(s.customChains, s.hiddenChains)
  return s
}
/** Auto-lock deadline: 0 minutes means "only when the browser closes" (session storage ends with it). */
const lockAt = (s: Settings) => (s.autoLockMinutes > 0 ? Date.now() + s.autoLockMinutes * 60_000 : 0)
async function armAutoLock(s: Settings) {
  const at = lockAt(s)
  if (at) await chrome.alarms.create('autolock', { when: at })
  else await chrome.alarms.clear('autolock')
  return at || Date.now() + 365 * 86_400_000
}

/* ---------------- keys (memory + session storage) ---------------- */
let keys: Keys | null = null
/** BIP39 seed of the unlocked phrase, kept in memory so switching wallets skips the slow PBKDF2 */
let seed: Uint8Array | null = null
let pendingEntropy: Uint8Array | null = null
/** The phrase being created lives in session storage (memory only, extension pages only) until it is saved. */
async function pendingFromSession() {
  const { pending } = await session.get('pending')
  return pending ? fromB64(pending as string) : null
}

async function lock() {
  wipeKeys(keys)
  keys = null
  wipe(seed)
  seed = null
  await session.remove(['entropy', 'until'])
  await forgetImported()
  await chrome.alarms.clear('autolock')
  broadcast('accountsChanged', [])
}
/* ---------------- wallets on one phrase (like MetaMask accounts) ---------------- */
/** Public addresses of one wallet number; Bitcoin, Tron and TON for both network modes. */
type ExtraAddrs = Record<ExtraChain, { main: string; test: string }>
interface Account {
  index: number
  name: string
  hidden?: boolean
  sol: string
  evm: `0x${string}`
  extra: ExtraAddrs
  /** imported key or watched address (accounts-bg.ts); missing = a wallet on the phrase */
  kind?: WalletRow['kind']
  network?: WalletRow['network']
  address?: string
}
const accountOf = (k: Keys, name: string): Account => ({
  index: k.account,
  name,
  sol: k.sol.address,
  evm: k.evm.address,
  extra: Object.fromEntries(EXTRA_CHAINS.map((c) => [c, { main: extraAddress(k.extra, c, false), test: extraAddress(k.extra, c, true) }])) as ExtraAddrs
})
const accounts = () => get<Account[]>('accounts', [])
const activeIndex = () => get<number>('active', 0)
async function activeAccount(): Promise<Account | undefined> {
  const [list, i] = await Promise.all([accounts(), activeIndex()])
  return list.find((a) => a.index === i) || list[0]
}
/**
 * Wallet 1 is created with the vault; wallets made before this version are added on the next unlock, and
 * networks added later (Zcash) get their addresses then too: the seed is at hand, the addresses are public.
 */
async function ensureAccount(k: Keys) {
  const list = await accounts()
  let changed = false
  const out = list.map((a) => {
    if (!isSeedIndex(a.index) || EXTRA_CHAINS.every((c) => a.extra?.[c])) return a
    changed = true
    const kk = a.index === k.account ? k : keysFor(a.index)
    const filled = { ...a, extra: { ...accountOf(kk, a.name).extra, ...a.extra } }
    if (kk !== k) wipeKeys(kk)
    return filled
  })
  if (isSeedIndex(k.account) && !out.some((a) => a.index === k.account)) {
    out.push(accountOf(k, `Wallet ${k.account + 1}`))
    changed = true
  }
  if (changed) await set('accounts', out.sort((a, b) => a.index - b.index))
}
/** Keys of any wallet in the list: from the phrase, or an imported key / a watched address (no secret). */
const keysOf = async (index: number): Promise<Keys> => (isSeedIndex(index) ? keysFor(index) : externalKeys(index))
function keysFor(index: number) {
  if (!seed) throw new Error('Wallet is locked')
  return deriveKeysFromSeed(seed, index)
}
async function selectAccount(index: number) {
  await set('active', index)
  if (seed) {
    wipeKeys(keys)
    keys = await keysOf(index)
  }
  const a = await activeAccount()
  broadcast('accountsChanged', siteAccounts(a))
}
const isExtra = (c: string): c is ExtraChain => (EXTRA_CHAINS as string[]).includes(c)
const extraNet = (s: Settings): ExtraNet => ({ testnet: !s.mainnet })
async function unlockWith(entropy: Uint8Array) {
  wipeKeys(keys)
  wipe(seed)
  seed = seedFromEntropy(entropy)
  keys = await keysOf(await activeIndex())
  await ensureAccount(keys)
  const s = await settings()
  const until = await armAutoLock(s)
  await session.set({ entropy: toB64(entropy), until })
  await chrome.alarms.create('autolock', { when: until })
}
/** Keys for an operation; extends the auto-lock timer. */
async function needKeys(): Promise<Keys> {
  const { entropy, until } = await session.get(['entropy', 'until'])
  if (!entropy || !until || (until as number) < Date.now()) {
    await lock()
    throw new Error('Wallet is locked')
  }
  if (!keys) {
    // the worker was restarted: the phrase is still in session storage
    const e = fromB64(entropy as string)
    seed ??= seedFromEntropy(e)
    wipe(e)
    keys = await keysOf(await activeIndex())
    await ensureAccount(keys)
  }
  const s = await settings()
  const next = await armAutoLock(s)
  await session.set({ until: next })
  await chrome.alarms.create('autolock', { when: next })
  return keys
}
chrome.alarms.onAlarm.addListener((a) => {
  if (a.name === 'autolock') void lock()
})
// session storage is for extension pages and this worker only (default), never for content scripts
void session.setAccessLevel?.({ accessLevel: 'TRUSTED_CONTEXTS' })
// api.mainnet-beta.solana.com, the one keyless node that keeps the whole Solana history (DeFi: what was put in, earned,
// since when), answers 403 to any request with an Origin header, and every request from an extension has one. The
// header is dropped only for this extension's own requests to that node; websites' requests are left alone.
export const SOLANA_HISTORY_RPC = 'https://api.mainnet-beta.solana.com'
void chrome.declarativeNetRequest
  ?.updateSessionRules({
    removeRuleIds: [1],
    addRules: [
      {
        id: 1,
        priority: 1,
        action: { type: 'modifyHeaders' as chrome.declarativeNetRequest.RuleActionType, requestHeaders: [{ header: 'origin', operation: 'remove' as chrome.declarativeNetRequest.HeaderOperation }] },
        condition: { requestDomains: ['api.mainnet-beta.solana.com'], initiatorDomains: [chrome.runtime.id] }
      }
    ]
  })
  .catch(() => undefined)

/* ---------------- networks ---------------- */
// api.mainnet-beta.solana.com refuses requests from extensions (403), so mainnet defaults to publicnode;
// a personal RPC (a free Helius key) unlocks the full token list and all Solana positions
export const PUBLIC_SOL_MAINNET = SOL_PUBLIC_RPCS.browser[0]
const solRpcUrl = (s: Settings) => (s.mainnet ? s.solMainRpc || PUBLIC_SOL_MAINNET : s.localnet ? 'http://127.0.0.1:18899' : 'https://api.devnet.solana.com')
// mainnet without a personal node goes through the public pool: failover, the healthy node remembered
const solRpc = async (): Promise<Rpc> => {
  const s = await settings()
  return s.mainnet ? solMainnetRpc(s.solMainRpc, 'browser') : jsonRpc(solRpcUrl(s))
}
const solChain = (s: Settings) => (s.mainnet ? 'solana:mainnet' : s.localnet ? 'solana:localnet' : 'solana:devnet')
function solExplorer(s: Settings, sig: string) {
  const base = `https://explorer.solana.com/tx/${sig}`
  return s.mainnet ? base : s.localnet ? base + '?cluster=custom&customUrl=' + encodeURIComponent('http://127.0.0.1:18899') : base + '?cluster=devnet'
}
async function evmChainNow() {
  const s = await settings()
  const list = chainsFor(s.mainnet)
  return list.find((c) => c.id === s.evmChainId) || list[0]
}

/* ---------------- tokens and prices ---------------- */
const tokenCache = new Map<string, { symbol: string; name?: string; icon?: string; usd?: number; change?: number; verified?: boolean; tags?: string[] }>()
/** mints Jupiter does not know whose own metadata was read already (or that have none) */
const onchainTried = new Set<string>()
async function solTokenMeta(mints: string[], rpc?: Rpc) {
  const want = mints.filter((m) => !tokenCache.has(m))
  for (let i = 0; i < want.length; i += 30) {
    for (const t of await jupTokens(want.slice(i, i + 30).join(','))) tokenCache.set(t.id, { symbol: t.symbol, name: t.name, icon: t.icon, usd: t.usdPrice, change: t.stats24h?.priceChange, verified: t.isVerified, tags: t.tags })
  }
  // the rest: the token's own metadata (name, symbol, picture), so it is not a nameless "G64H…" without an icon
  const rest = rpc ? mints.filter((m) => m !== WSOL && !tokenCache.has(m) && !onchainTried.has(m)) : []
  if (rest.length) {
    const found = await onchainTokenMeta(rpc!, rest).catch(() => new Map())
    for (const [m, x] of found) {
      onchainTried.add(m)
      if (x && (x.symbol || x.name)) tokenCache.set(m, { symbol: x.symbol || x.name!.slice(0, 10), name: x.name, icon: x.image })
    }
  }
  return tokenCache
}
const WSOL = 'So11111111111111111111111111111111111111112'
async function ethUsd(): Promise<number | undefined> {
  const r = await fetch('https://coins.llama.fi/prices/current/coingecko:ethereum').then((x) => x.json()).catch(() => null)
  return r?.coins?.['coingecko:ethereum']?.price
}

/**
 * The wallet's whole value for the wallet list, as Home shows it (core/holdings.ts): the coins, with the DeFi tab's
 * last positions in place of the DeFi tokens (the popup keeps them in its display cache; read as they are stored).
 */
async function wholeTotal(list: Asset[]): Promise<number> {
  const a = await activeAccount()
  let defi: ShownPortfolio | null = null
  if (a && (a.sol || a.evm)) {
    const key = viewCacheKey(DEFI_SCOPE, cacheOwner([a.sol, a.evm], true))
    try {
      const raw = (await chrome.storage.local.get(key))[key]
      defi = typeof raw === 'string' ? (fromJson<{ v: ShownPortfolio }>(raw).v ?? null) : null
    } catch {
      defi = null
    }
  }
  return splitHome(list, defi, { mainnet: true }).totalUsd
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
/** updates that land together are one write */
const UPDATE_GAP_MS = 150

/**
 * Every network at once, prices alongside (as on Android). A network slower than 6 s keeps its last coins for this
 * refresh; its answer, when it comes later, still lands in the stored list. The popup follows that list, so it shows
 * each network as it answers.
 */
async function balances(): Promise<Asset[]> {
  const k = await needKeys()
  const s = await settings()
  const rpc = await solRpc()
  const cacheKey = `balances:${k.account}:${s.mainnet ? 'main' : s.localnet ? 'local' : 'test'}`
  // a network that times out or answers garbage keeps its last known coins (as on Android), never drops to nothing
  const prev = await get<Asset[]>(cacheKey, [])
  const kept = (f: (a: Asset) => boolean) => prev.filter(f)
  const addrs = (await activeAccount())?.extra
  const net = extraNet(s)
  type Prices = { px: Record<string, number>; ch: Record<string, number> }
  // one source per network; a loaded EVM or other network is priced when the list is put together
  type Slot = Asset[] | ((p: Prices) => Asset[])
  const sources: { load: () => Promise<Slot>; last: Asset[] }[] = []
  if (!(s.hiddenFamilies.includes('solana') || !k.sol.address))
    sources.push({
      load: async () => {
        const solRes = await solBalancesDetailed(rpc, k.sol.address)
        const sol = solRes.tokens
        const meta = s.mainnet ? await solTokenMeta([WSOL, ...sol.filter((t) => t.mint !== 'SOL').map((t) => t.mint)], rpc).catch(() => tokenCache) : new Map()
        return sol.map((t) => {
          const m = meta.get(t.mint === 'SOL' ? WSOL : t.mint)
          const ui = formatUnits(t.amount, t.decimals)
          return { chain: 'solana', chainName: 'Solana', id: t.mint, symbol: t.mint === 'SOL' ? 'SOL' : m?.symbol || `${t.mint.slice(0, 4)}…`, name: m?.name, decimals: t.decimals, amount: t.amount.toString(), ui, usd: m?.usd ? Number(ui) * m.usd : undefined, change24h: m?.change, icon: m?.icon, tags: m?.tags, partial: t.mint === 'SOL' && solRes.partial ? true : undefined, spam: solSpam(t.mint, m) } as Asset
        })
      },
      last: kept((a) => a.chain === 'solana')
    })
  for (const c of k.evm.address ? chainsFor(s.mainnet) : [])
    sources.push({
      load: async () => {
        const list = await holdingsFor(c, k.evm.address, prev)
        return (p: Prices) =>
          list.map((b) => {
            const ui = evmUi(b.amount, b.decimals)
            return { chain: 'evm', chainId: b.chainId, chainName: evmChain(b.chainId)!.name, id: b.token, symbol: b.symbol, decimals: b.decimals, amount: b.amount.toString(), ui, ...evmAssetExtras(b, ui, p.px, p.ch) } as Asset
          })
      },
      last: kept((a) => a.chain === 'evm' && a.chainId === c.id)
    })
  for (const c of addrs ? EXTRA_CHAINS : []) {
    const addr = addrs![c]?.[s.mainnet ? 'main' : 'test']
    if (s.hiddenFamilies.includes(c) || !addr) continue
    sources.push({
      load: async () => {
        const list = await extraBalances(c, net, addr)
        return (p: Prices) =>
          list.map((b) => {
            const ui = formatUnits(b.amount, b.decimals)
            return { chain: b.chain, chainName: extraNetworkName(b.chain, net.testnet), id: b.id, symbol: b.symbol, decimals: b.decimals, amount: b.amount.toString(), ui, usd: p.px[b.symbol] !== undefined ? Number(ui) * p.px[b.symbol] : undefined, change24h: p.ch[b.symbol] } as Asset
          })
      },
      last: kept((a) => a.chain === c)
    })
  }
  const slots: Slot[] = sources.map((x) => x.last)
  const prices: Prices = { px: {}, ch: {} }
  // until fresh prices come, a freshly loaded coin gets the price it had last time
  for (const a of prev) if (a.usd !== undefined && Number(a.ui) > 0 && !(a.symbol in prices.px)) prices.px[a.symbol] = a.usd / Number(a.ui)
  const compose = (): Asset[] => slots.flatMap((x) => (typeof x === 'function' ? x(prices) : x))
  const store = async (out: Asset[]) => {
    await set(cacheKey, out)
    if (s.mainnet) {
      const totals = await get<Record<number, number>>('totals', {})
      totals[k.account] = await wholeTotal(out)
      await set('totals', totals)
    }
  }
  // each answer is written to the stored list (a few at a time): the popup redraws from it
  let timer: ReturnType<typeof setTimeout> | null = null
  const emit = () => {
    if (timer) return
    timer = setTimeout(() => {
      timer = null
      void store(compose())
    }, UPDATE_GAP_MS)
  }
  const priced = Object.keys(COINGECKO)
  const jobs = [
    inTime(
      (s.mainnet ? Promise.all([usdPrices(priced), usdChanges24h(priced).catch(() => ({}) as Record<string, number>)]) : Promise.resolve([{}, {}] as const)).then(([px, ch]) => {
        Object.assign(prices.px, px)
        Object.assign(prices.ch, ch)
        emit()
      }),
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
  const out = compose()
  void refreshExtraJournal()
  kickBridges(swapHost)
  // the popup shows these at once next time, while fresh numbers load
  await store(out)
  return out
}

/* ---------------- previews ---------------- */
interface PendingOp {
  preview: Preview
  run: () => Promise<unknown>
  /** website requests: run at confirm before the password; a throw refuses the request at once (the wallet it was
   *  made for is gone, say) */
  check?: () => Promise<void>
  /** for website requests: settles the page's promise */
  settle?: (ok: boolean, value?: unknown) => void
  windowId?: number
  /** shown in the side panel of this browser window instead of a window of its own */
  panel?: number
}
const pending = new Map<string, PendingOp>()
const rid = () => crypto.randomUUID()
const levelOf = (flags: { level: Level }[]): Level => (flags.some((f) => f.level === 'block') ? 'block' : flags.some((f) => f.level === 'warn') ? 'warn' : 'ok')

async function overLimit(key: string, raw: bigint) {
  const lim = (await settings()).limits[key]
  return lim !== undefined && raw > BigInt(lim)
}

async function solChanges(a: SolAnalysis): Promise<Change[]> {
  const s = await settings()
  const meta = s.mainnet ? await solTokenMeta([WSOL, ...a.tokens.map((t) => t.mint)]) : new Map()
  const out: Change[] = []
  if (a.solDelta) {
    const ui = formatUnits(a.solDelta, 9)
    out.push({ symbol: 'SOL', amount: (a.solDelta > 0n ? '+' : '') + ui, usd: meta.get(WSOL)?.usd ? Number(ui) * meta.get(WSOL)!.usd! : undefined, icon: meta.get(WSOL)?.icon })
  }
  for (const t of a.tokens) {
    const ui = formatUnits(t.delta, t.decimals)
    const m = meta.get(t.mint)
    out.push({ symbol: m?.symbol || `${t.mint.slice(0, 4)}…${t.mint.slice(-4)}`, amount: (t.delta > 0n ? '+' : '') + ui, usd: m?.usd ? Number(ui) * m.usd : undefined, icon: m?.icon })
  }
  return out
}
/** Coins of a change list, what left first: the logos in the history. */
const movedAssets = (changes: Change[], chain: ChainKind, chainId?: number): JournalAsset[] =>
  [...changes].sort((x, y) => Number(x.amount.startsWith('+')) - Number(y.amount.startsWith('+'))).slice(0, 2).map((c) => ({ symbol: c.symbol, icon: c.icon, chain, chainId }))
/** "1.5 SOL to 262.18 USDC" for a swap, the single change otherwise. */
function swapTitle(changes: Change[]) {
  const out = changes.find((c) => c.amount.startsWith('-'))
  const inc = changes.find((c) => !c.amount.startsWith('-'))
  if (out && inc) return `${out.amount.slice(1)} ${out.symbol} to ${inc.amount.replace(/^\+/, '')} ${inc.symbol}`
  return changes.map((c) => `${c.amount} ${c.symbol}`).join(', ')
}
/**
 * SOL leaving the wallet for the limit: what the transaction moves out plus the network fee the wallet pays. The fee
 * counts even when SOL also comes in: it leaves for certain, an incoming amount is only what the simulation showed.
 */
const solOutflow = (a: Pick<SolAnalysis, 'solDelta' | 'fee' | 'paysFee'>) => (a.solDelta < 0n ? -a.solDelta : 0n) + (a.paysFee === false ? 0n : a.fee)
async function solNeedsPassword(a: SolAnalysis) {
  const out = solOutflow(a)
  if (out > 0n && (await overLimit('sol:SOL', out))) return true
  for (const t of a.tokens) if (t.delta < 0n && (await overLimit('sol:' + t.mint, -t.delta))) return true
  return false
}
/** What the history keeps about a site's transaction: the site's name, what the transaction was, every coin it moved. */
const siteFields = (origin: string, changes: Change[], label?: { text: string; protocol: string }): Pick<JournalEntry, 'siteName' | 'label' | 'protocol' | 'changes'> => ({
  siteName: siteOf(origin).name,
  label: label?.text,
  protocol: label?.protocol,
  changes: changes.map((c) => ({ symbol: c.symbol, amount: c.amount, icon: c.icon }))
})
function evmChanges(a: EvmAnalysis): Change[] {
  return a.changes.map((c) => ({ symbol: c.symbol, amount: (c.delta > 0n ? '+' : '') + evmUi(c.delta, c.decimals) }))
}
async function evmNeedsPassword(a: EvmAnalysis) {
  // the network coin leaving: the value moved plus the most the fee can be (a site's call can burn gas up to the block limit)
  const native = a.changes.reduce((n, c) => (c.token === 'native' && c.delta < 0n ? n - c.delta : n), 0n) + a.feeWei
  if (native > 0n && (await overLimit('evm:native', native))) return true
  for (const c of a.changes) if (c.token !== 'native' && c.delta < 0n && (await overLimit('evm:' + c.token.toLowerCase(), -c.delta))) return true
  return false
}
const LIMIT_REASON = 'Amount is over your limit: enter your password'
const RIGHTS_REASON = 'This signature lets someone spend your tokens: enter your password'
const DANGER_REASON = 'Dangerous approval: enter your password'
/** EVM: the password is asked above the limits and for any spending right (approve, Permit2), whatever the amount. */
async function evmPassword(a: EvmAnalysis): Promise<Pick<Preview, 'needPassword' | 'passwordReason'>> {
  if (a.approvals.length) return { needPassword: true, passwordReason: RIGHTS_REASON }
  return (await evmNeedsPassword(a)) ? { needPassword: true, passwordReason: LIMIT_REASON } : { needPassword: false }
}
const hostOf = (u?: string) => {
  try {
    return u ? new URL(u).host : undefined
  } catch {
    return u
  }
}
/**
 * The node a preview was built from, when it is the user's own (a Solana RPC or an added EVM network): its host is
 * shown in the window, since whoever runs that node decides what the preview says.
 */
function markRpc(s: Settings, p: Preview): Preview {
  const host = p.chain === 'solana' ? (s.mainnet && s.solMainRpc ? hostOf(s.solMainRpc) : undefined) : p.chain === 'evm' && p.chainId !== undefined ? hostOf(s.customChains.find((c) => c.id === p.chainId)?.rpcs[0]) : undefined
  if (!host) return p
  return { ...p, rpc: host, flags: [...p.flags, { level: 'info', message: `This preview comes from the node ${host}, which was set by hand in settings. If you did not add it, reject` }] }
}
/** EVM swaps and bridges (evmswap.ts) use the same keys, limits, password rules, node notes and journal. */
const swapHost: SwapHost = {
  needKeys, settings, get, set, journalAdd, journalUpdate, evmPassword, markRpc,
  addPending: (preview, run) => void pending.set(preview.id, { preview, run }),
  solRpc,
  solChanges,
  solPassword: async (an) => ({ needPassword: await solNeedsPassword(an), passwordReason: LIMIT_REASON }),
  solExplorer,
  dropPending: (id) => pending.get(id)?.preview.kind === 'swap' && !pending.get(id)!.preview.origin && pending.delete(id)
}

async function ownAddress(chain: ChainKind) {
  const k = await needKeys()
  return chain === 'solana' ? k.sol.address : chain === 'evm' ? k.evm.address : extraAddress(k.extra, chain, !(await settings()).mainnet)
}
async function known(chain: ChainKind) {
  const book = await get<BookEntry[]>('book', [])
  const journal = await get<JournalEntry[]>('journal', [])
  const s = await settings()
  const mine = await ownAddress(chain)
  const addressIn = (a: Account) => (chain === 'solana' ? a.sol : chain === 'evm' ? a.evm : a.extra[chain]?.[s.mainnet ? 'main' : 'test'])
  const own = [{ address: mine, label: 'This wallet', source: 'own' as const }, ...(await accounts()).filter((a) => addressIn(a) && addressIn(a) !== mine).map((a) => ({ address: addressIn(a)!, label: a.name, source: 'own' as const }))]
  const sent = journal.filter((j) => j.chain === chain && j.status === 'confirmed' && (j as any).to).map((j) => ({ address: (j as any).to as string, label: 'past recipient', source: 'sent' as const }))
  return [...own, ...book.filter((b) => b.chain === chain).map((b) => ({ address: b.address, label: b.label, source: 'book' as const })), ...sent]
}

async function recipient(chain: ChainKind, to: string, token?: string) {
  const k = await needKeys()
  if (isExtra(chain)) {
    const s = await settings()
    return checkRecipient(to, { chain, self: await ownAddress(chain), known: (await known(chain)) as any, poisoners: new Set(await get<string[]>('poisoners', [])), tokenAddress: token, ...extraRecipientHooks(chain, !s.mainnet) })
  }
  if (chain === 'solana') {
    const kind = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(to) ? await classify(await solRpc(), to).catch(() => undefined) : undefined
    return checkRecipient(to, { chain: 'solana', self: k.sol.address, known: (await known('solana')) as any, poisoners: new Set(await get<string[]>('poisoners', [])), isMintOrProgram: () => kind === 'mint' || kind === 'program', isTokenAccount: () => kind === 'token-account', isOffCurve: () => kind === 'other', tokenAddress: token })
  }
  const c = await evmChainNow()
  const code = /^0x[0-9a-fA-F]{40}$/.test(to) ? await client(c.id).getCode({ address: to as `0x${string}` }).catch(() => undefined) : undefined
  return checkRecipient(to, { chain: 'evm', self: k.evm.address, known: (await known('evm')) as any, poisoners: new Set(), hasContractCode: () => !!code && code !== '0x', tokenAddress: token })
}

async function journalAdd(e: JournalEntry) {
  const j = await get<JournalEntry[]>('journal', [])
  j.unshift(e)
  await set('journal', j.slice(0, 300))
  notifyPages()
}
async function journalUpdate(id: string, patch: Partial<JournalEntry>) {
  const j = await get<JournalEntry[]>('journal', [])
  const i = j.findIndex((x) => x.id === id)
  if (i >= 0) j[i] = { ...j[i], ...patch }
  await set('journal', j)
  notifyPages()
}
/** Re-check Bitcoin, Tron, TON and Zcash transfers that are still on the way (the worker may have slept meanwhile). */
let refreshing = false
async function refreshExtraJournal() {
  if (refreshing) return
  refreshing = true
  try {
    for (let round = 0; round < 40; round++) {
      const open = (await get<JournalEntry[]>('journal', [])).filter((j) => isExtra(j.chain) && j.status === 'sent' && (j as any).check)
      if (!open.length) return
      for (const j of open) {
        const c = (j as any).check as ExtraStatusArgs & { testnet: boolean }
        const st = await extraStatus(j.chain as ExtraChain, { testnet: c.testnet }, c).catch(() => 'pending' as const)
        // Bitcoin can take an hour; after a day the explorer link tells the rest
        if (st !== 'pending') await journalUpdate(j.id, { status: st })
        else if (Date.now() - j.t > 86_400_000) await journalUpdate(j.id, { status: 'expired' })
      }
      // Bitcoin and Zcash blocks take minutes and their keyless servers allow few requests: every 30 s is enough
      await new Promise((r) => setTimeout(r, open.some((j) => j.chain !== 'bitcoin' && j.chain !== 'zcash') ? 5000 : 30000))
    }
  } finally {
    refreshing = false
  }
}
function notifyPages() {
  chrome.runtime.sendMessage({ type: 'state-changed' }).catch(() => undefined)
}

/** Sign a Solana message with the wallet key and return the full wire transaction (other signatures kept). */
function signSolTx(k: Keys, txBytes: Uint8Array) {
  const { signatures, message } = parseTransaction(txBytes)
  const m = decodeMessage(message)
  const idx = m.accountKeys.indexOf(k.sol.address)
  if (idx < 0 || idx >= m.numRequiredSignatures) throw new Error('This wallet is not a signer of this transaction')
  const sigs = Array.from({ length: m.numRequiredSignatures }, (_, i) => signatures[i] || new Uint8Array(64))
  const sig = solSign(message, k.sol.key)
  sigs[idx] = sig
  return { wire: serializeTransaction(sigs, message), signature: b58.encode(sig), message, payer: idx === 0 }
}

/* ---------------- own operations (popup) ---------------- */
async function prepareSend(a: { chain: ChainKind; asset: string; amount: string; to: string; decimals?: number; symbol?: string; max?: boolean }): Promise<Preview> {
  const k = await needKeys()
  const s = await settings()
  const to = a.to.trim()
  const native = isExtra(a.chain) ? EXTRA_NATIVE[a.chain] : undefined
  const verdict = await recipient(a.chain, to, a.asset === 'SOL' || a.asset === 'native' || a.asset === native?.symbol ? undefined : a.asset)
  const flags: Preview['flags'] = verdict.level === 'ok' ? [] : [{ level: verdict.level as Level, message: verdict.message }]
  const id = rid()
  if (isExtra(a.chain) && native) {
    const chain = a.chain
    const net = extraNet(s)
    const network = extraNetworkName(chain, net.testnet)
    if (verdict.level === 'block') return { id, kind: 'send', title: 'Send', network, chain, changes: [], to: { address: to, verdict }, flags, level: 'block', needPassword: false }
    const decimals = a.decimals ?? native.decimals
    const symbol = a.symbol || native.symbol
    const p = await extraPrepare(chain, net, { from: await ownAddress(chain), to, assetId: a.asset, amount: (chain === 'bitcoin' || chain === 'zcash') && a.max ? 'max' : parseUnits(a.amount, decimals), tonPub: k.extra.ton.pub })
    flags.push(...p.notes)
    const px = s.mainnet ? await usdPrices([symbol]) : {}
    const ui = formatUnits(p.amount, decimals)
    const preview: Preview = {
      id,
      kind: 'send',
      title: 'Send',
      network,
      chain,
      changes: [{ symbol, amount: '-' + ui, usd: px[symbol] !== undefined ? -Number(ui) * px[symbol] : undefined }],
      fee: `${chain === 'bitcoin' || chain === 'zcash' ? '' : 'up to '}${formatUnits(p.fee, native.decimals)} ${native.symbol}`,
      to: { address: to, label: verdict.code === 'known' ? (verdict.similarTo?.label as string) : undefined, verdict },
      flags,
      level: levelOf(flags),
      needPassword: await overLimit(`${chain}:${a.asset}`, p.amount),
      expiresAt: Date.now() + (chain === 'tron' ? 240_000 : 90_000)
    }
    pending.set(id, {
      preview,
      run: async () => {
        const kk = await needKeys()
        const r = await extraSend(kk.extra, p)
        const entry: JournalEntry = { id, t: Date.now(), account: kk.account, kind: 'send', chain, assets: [{ symbol, chain }], network, title: `${ui} ${symbol} to ${to.slice(0, 4)}…${to.slice(-4)}`, status: 'sent', hash: r.hash, explorer: r.explorer, ...({ to, check: { ...r.status, testnet: net.testnet } } as any) }
        await journalAdd(entry)
        void refreshExtraJournal()
        return entry
      }
    })
    return preview
  }
  if (isExtra(a.chain)) throw new Error('Unknown network')
  if (a.chain === 'solana') {
    if (verdict.level === 'block') return { id, kind: 'send', title: 'Send', network: NET_LABEL(s), chain: 'solana', changes: [], to: { address: to, verdict }, flags, level: 'block', needPassword: false }
    const rpc = await solRpc()
    const built = await buildSolTransfer(rpc, { owner: k.sol.address, to, mint: a.asset, amount: a.amount, priority: s.mainnet })
    const an = await analyzeSolana(rpc, k.sol.address, built.message)
    flags.push(...an.flags)
    if (built.createsAccount) flags.push({ level: 'info', message: 'The recipient has no account for this token yet: you pay to create it' })
    const preview: Preview = markRpc(s, { id, kind: 'send', title: 'Send', network: NET_LABEL(s), chain: 'solana', changes: await solChanges(an), fee: formatUnits(an.fee, 9) + ' SOL', to: { address: to, label: verdict.code === 'known' ? (verdict.similarTo?.label as string) : undefined, verdict }, flags, level: levelOf(flags), needPassword: await solNeedsPassword(an), passwordReason: LIMIT_REASON, expiresAt: Date.now() + 60_000 })
    pending.set(id, {
      preview,
      run: async () => {
        const kk = await needKeys()
        const sig = solSign(built.message, kk.sol.key)
        const tx = wireTx([sig], built.message)
        const signature = b58.encode(sig)
        const entry: JournalEntry = { id, t: Date.now(), account: kk.account, kind: 'send', chain: 'solana', assets: [{ symbol: preview.changes.find((c) => c.amount.startsWith('-'))?.symbol || 'SOL', icon: preview.changes.find((c) => c.amount.startsWith('-'))?.icon, chain: 'solana' }], network: NET_LABEL(s), title: `${a.amount} ${preview.changes.find((c) => c.amount.startsWith('-'))?.symbol || ''} to ${to.slice(0, 4)}…${to.slice(-4)}`, status: 'sent', hash: signature, explorer: solExplorer(s, signature), ...({ to } as any) }
        // a lost answer is not a failure: the entry goes into the history and confirmSol re-sends the same bytes
        await sendSolKnown(rpc, tx, signature)
        await journalAdd(entry)
        void confirmSol(rpc, tx, signature, built.lastValidBlockHeight).then((r) => journalUpdate(id, { status: r.status, error: r.error }))
        return entry
      }
    })
    return preview
  }
  const c = await evmChainNow()
  if (verdict.level === 'block') return { id, kind: 'send', title: 'Send', network: c.name, chain: 'evm', chainId: c.id, changes: [], to: { address: to, verdict }, flags, level: 'block', needPassword: false }
  const decimals = a.asset === 'native' ? 18 : c.tokens.find((t) => t.address.toLowerCase() === a.asset.toLowerCase())?.decimals ?? a.decimals ?? 18
  const tx = transferTx(c.id, k.evm.address, to as `0x${string}`, a.asset as any, a.amount, decimals)
  const an = await analyzeEvm(tx)
  flags.push(...an.flags)
  const preview: Preview = markRpc(s, { id, kind: 'send', title: 'Send', network: c.name, chain: 'evm', chainId: c.id, changes: evmChanges(an), fee: `up to ${evmUi(an.feeWei, 18)} ${c.native}`, to: { address: to, verdict }, flags, level: levelOf(flags), ...(await evmPassword(an)), expiresAt: Date.now() + 90_000 })
  pending.set(id, { preview, run: () => runEvm(id, tx, an, `${a.amount} to ${to.slice(0, 6)}…${to.slice(-4)}`, 'send', undefined, { to }) })
  return preview
}

/** `wallet`: a website's transaction, signed with the key of the wallet it was made for (never the active one). */
async function runEvm(id: string, tx: EvmTx, an: EvmAnalysis, title: string, kind: JournalEntry['kind'], origin?: string, extra: Record<string, unknown> = {}, wallet?: SiteWallet) {
  const account = wallet ? wallet.index : (await needKeys()).account
  const c = evmChain(tx.chainId)!
  const entryFor = (hash: string, error?: string): JournalEntry => ({ id, t: Date.now(), account, kind, chain: 'evm', chainId: tx.chainId, assets: an.changes.length ? movedAssets(evmChanges(an), 'evm', tx.chainId) : undefined, network: c.name, title, origin, status: 'sent', hash, explorer: c.explorer ? `${c.explorer}/tx/${hash}` : undefined, error, ...(extra as any) })
  const watch = (hash: `0x${string}`) => void waitEvm(tx.chainId, hash).then((st) => journalUpdate(id, { status: st, error: undefined }), (e) => journalUpdate(id, { error: String(e.message || e) }))
  let hash: `0x${string}`
  try {
    hash = wallet ? await withSiteKeys(wallet, 'evm', (k) => signAndSendEvm(k.evm.key, tx, an)) : await signAndSendEvm((await needKeys()).evm.key, tx, an)
  } catch (e) {
    // the answer to the broadcast was lost: the transaction may land, so it goes into the history and is watched;
    // the error tells the person to check before trying again (a retry would be a second transfer)
    if (e instanceof EvmSendUnknownError) {
      await journalAdd(entryFor(e.hash, 'Network response lost: check the explorer'))
      watch(e.hash)
    }
    throw e
  }
  const entry = entryFor(hash)
  await journalAdd(entry)
  watch(hash)
  return { ...entry }
}

/** An own EVM transaction other than a transfer (revoking an approval): simulation, fee and password rules as for a send. */
async function prepareEvm(tx: EvmTx, title: string): Promise<Preview> {
  const s = await settings()
  const c = evmChain(tx.chainId)!
  const an = await analyzeEvm(tx)
  const id = rid()
  const preview: Preview = markRpc(s, { id, kind: 'send', title, network: c.name, chain: 'evm', chainId: c.id, changes: evmChanges(an), fee: `up to ${evmUi(an.feeWei, 18)} ${c.native}`, to: { address: tx.to }, flags: an.flags, level: levelOf(an.flags), ...(await evmPassword(an)), expiresAt: Date.now() + 90_000 })
  pending.set(id, { preview, run: () => runEvm(id, tx, an, title, 'send') })
  return preview
}
const secCtx: BgCtx = { settings, evmAddress: async () => (await addrs()).evm, ask: (p, run) => ask(p, run), prepareEvm }

async function prepareSwap(a: { inputMint: string; outputMint: string; amount: string; decimals: number }): Promise<Preview> {
  const k = await needKeys()
  const s = await settings()
  if (!s.mainnet) throw new Error('Jupiter swaps work only on mainnet')
  const raw = parseUnits(a.amount, a.decimals)
  const order = await jupOrder({ inputMint: a.inputMint === 'SOL' ? WSOL : a.inputMint, outputMint: a.outputMint === 'SOL' ? WSOL : a.outputMint, amount: raw, taker: k.sol.address, apiKey: s.jupKey })
  const txBytes = fromB64(order.transaction!)
  const { message } = parseTransaction(txBytes)
  const rpc = await solRpc()
  const an = await analyzeSolana(rpc, k.sol.address, message)
  const flags: Preview['flags'] = [...an.flags]
  const unknown = an.programs.filter((p) => !programName(p))
  if (unknown.length) flags.push({ level: 'info', message: `The route goes through these programs: ${unknown.map((p) => p.slice(0, 4) + '…').join(', ')}` })
  if (Number(order.priceImpactPct || 0) > 0.02) flags.push({ level: 'warn', message: `High price impact: ${(Number(order.priceImpactPct) * 100).toFixed(1)}%` })
  const id = rid()
  const preview: Preview = markRpc(s, { id, kind: 'swap', title: 'Swap', network: NET_LABEL(s), chain: 'solana', changes: await solChanges(an), fee: formatUnits(an.fee, 9) + ' SOL', flags, level: levelOf(flags), needPassword: await solNeedsPassword(an), passwordReason: LIMIT_REASON, programs: an.programs.map((p) => programName(p) || p.slice(0, 4) + '…'), expiresAt: Date.now() + 40_000 })
  pending.set(id, {
    preview,
    run: async () => {
      const kk = await needKeys()
      const signed = signSolTx(kk, txBytes)
      const r = await jupExecute(toB64(signed.wire), order.requestId, s.jupKey)
      const sig = r.signature || signed.signature
      const entry: JournalEntry = { id, t: Date.now(), account: (await needKeys()).account, kind: 'swap', chain: 'solana', network: NET_LABEL(s), assets: movedAssets(preview.changes, 'solana'), title: swapTitle(preview.changes), status: r.status === 'Success' ? 'confirmed' : 'failed', hash: sig, explorer: solExplorer(s, sig), error: r.status === 'Success' ? undefined : r.error || 'swap failed' }
      await journalAdd(entry)
      return entry
    }
  })
  return preview
}

/**
 * The person's «Confirm». A hard block is never run. A «danger» preview («Confirm anyway», its red flags
 * on screen) runs only with the password, whatever the limits. A website request whose wallet is gone is refused
 * before the password. A refused request is closed at once: the site gets its rejection now, not when the window is
 * closed.
 */
async function confirmOp(id: string, password?: string) {
  const op = pending.get(id)
  if (!op) throw new Error('This request expired: check it again')
  const refuse = (e: unknown) => {
    pending.delete(id)
    op.settle?.(false, e)
    return e
  }
  if (op.preview.level === 'block') throw refuse(rpcError(4001, 'Action blocked'))
  if (op.preview.expiresAt && Date.now() > op.preview.expiresAt) {
    pending.delete(id)
    op.settle?.(false, rpcError(4001, 'Time to confirm ran out'))
    throw new Error('Time to confirm ran out: check it again')
  }
  if (op.check) await op.check().catch((e) => Promise.reject(refuse(e)))
  const danger = op.preview.level === 'danger'
  if (op.preview.needPassword || danger) {
    if (!password) throw new Error(op.preview.passwordReason || 'Password needed')
    const v = await get<VaultFile | null>('vault', null)
    const e = await open(v!, password) // throws the wrong-password error
    wipe(e)
  }
  pending.delete(id)
  try {
    const r = await op.run()
    op.settle?.(true, r)
    closeWindow(op)
    return r
  } catch (e) {
    op.settle?.(false, e)
    closeWindow(op)
    throw e
  }
}
function rejectOp(id: string) {
  const op = pending.get(id)
  if (!op) return
  pending.delete(id)
  op.settle?.(false, rpcError(4001, 'User rejected the request'))
  closeWindow(op)
}
function closeWindow(op: PendingOp) {
  if (op.windowId !== undefined) chrome.windows.remove(op.windowId).catch(() => undefined)
}

/* ---------------- website requests ---------------- */
class ProviderError extends Error {
  constructor(
    public code: number,
    message: string
  ) {
    super(message)
  }
}
const rpcError = (code: number, message: string) => new ProviderError(code, message)

/* ---------------- the wallet a website request is for ---------------- */
/**
 * The wallet a website request was made for: the active one when the request came, whose address the site has. The
 * preview is built for it, the window names it, and its own key signs, whatever wallet is active at the click. If it
 * is gone or no longer holds that address by then, the request is refused before the password.
 */
interface SiteWallet {
  index: number
  name: string
  sol: string
  evm: `0x${string}`
}
type SiteChain = 'solana' | 'evm'
async function siteWallet(): Promise<SiteWallet> {
  const a = await activeAccount()
  if (a) return { index: a.index, name: a.name, sol: a.sol, evm: a.evm }
  const v = await get<VaultFile | null>('vault', null)
  if (!v) throw rpcError(4100, 'No wallet created yet')
  return { index: 0, name: 'Wallet 1', sol: v.meta.sol, evm: v.meta.evm as `0x${string}` }
}
const addressOf = (w: Pick<SiteWallet, 'sol' | 'evm'>, chain: SiteChain) => (chain === 'solana' ? w.sol : w.evm)
const sameAddress = (a: string, b: string) => !!a && !!b && (a.startsWith('0x') ? a.toLowerCase() === b.toLowerCase() : a === b)
const walletGone = (w: SiteWallet) => rpcError(4100, `The wallet "${w.name}" this site sent the request for is gone or has a different address. The request was canceled: try again on the site`)
/** Before the password: the wallet is still in the list and still holds the address the site was given. */
async function checkSiteWallet(w: SiteWallet, chain: SiteChain) {
  const row = (await accounts()).find((a) => a.index === w.index)
  if (!row || !sameAddress(addressOf(row, chain), addressOf(w, chain))) throw walletGone(w)
}
/** Connecting: the site will talk to the active wallet, so the one the window named must still be the active one. */
async function checkStillActive(w: SiteWallet, chain: SiteChain) {
  await checkSiteWallet(w, chain)
  if ((await activeIndex()) !== w.index) throw rpcError(4100, `You switched away from the wallet "${w.name}" while the site was waiting. The connection was canceled: try again on the site`)
}
/** `fn` with that wallet's own keys (a fresh copy, never the active wallet's), checked against its address, wiped after. */
async function withSiteKeys<T>(w: SiteWallet, chain: SiteChain, fn: (k: Keys) => Promise<T>): Promise<T> {
  await checkSiteWallet(w, chain)
  await needKeys() // unlocked, and the auto-lock timer moves on
  const k = await keysOf(w.index)
  try {
    if (!sameAddress(addressOf({ sol: k.sol.address, evm: k.evm.address }, chain), addressOf(w, chain))) throw walletGone(w)
    return await fn(k)
  } finally {
    wipeKeys(k)
  }
}
/** A website request for wallet `w`: the «Wallet» row in the window, and `check` before the password. */
function askFor(w: SiteWallet, chain: SiteChain, preview: Preview, run: () => Promise<unknown>, check: () => Promise<void> = () => checkSiteWallet(w, chain)) {
  return ask({ ...preview, wallet: { name: w.name, address: addressOf(w, chain) } }, run, check)
}
/** A website's preview: core's verdict on its flags. «danger» always asks for the password. */
function siteVerdict(flags: Preview['flags'], pw: Pick<Preview, 'needPassword' | 'passwordReason'>): Pick<Preview, 'level' | 'needPassword' | 'passwordReason'> {
  const level = siteLevel(flags)
  if (level === 'danger') return { level, needPassword: true, passwordReason: DANGER_REASON }
  return { level, ...pw }
}

/** Sites with a request waiting for the person (origin -> request id): one at a time, so a page cannot pile up windows. */
const busy = new Map<string, string>()

/** Show an approval window and wait for the person's decision. A site address in other alphabets gets a warning. */
function ask(preview: Preview, run: () => Promise<unknown>, check?: () => Promise<void>): Promise<unknown> {
  const origin = preview.origin
  if (origin && busy.has(origin)) {
    const open = pending.get(busy.get(origin)!)
    if (open?.windowId !== undefined) chrome.windows.update?.(open.windowId, { focused: true })?.catch(() => undefined)
    return Promise.reject(rpcError(4001, 'The site is already waiting on another request: answer it in the wallet window first'))
  }
  const idn = origin ? idnFlag(origin) : null
  if (idn) preview = { ...preview, flags: [idn, ...preview.flags], level: preview.level === 'ok' || preview.level === 'info' ? 'warn' : preview.level }
  return new Promise((resolve, reject) => {
    if (origin) busy.set(origin, preview.id)
    const op: PendingOp = {
      preview,
      run,
      check,
      settle: (ok, v) => {
        if (origin && busy.get(origin) === preview.id) busy.delete(origin)
        if (ok) resolve(v)
        else reject(v)
      }
    }
    pending.set(preview.id, op)
    // the wallet's side panel is open next to the site: the request shows there, not in a new window
    const win = origin ? siteWindow.get(origin) : undefined
    const panel = win !== undefined ? panels.get(win) : undefined
    if (panel) {
      op.panel = win
      panel.postMessage({ type: 'approve', id: preview.id })
      return
    }
    chrome.windows.create({ url: chrome.runtime.getURL(`popup.html#/approve/${preview.id}`), type: 'popup', width: 380, height: 640, focused: true }).then(
      (w) => (op.windowId = w?.id),
      () => rejectOp(preview.id)
    )
  })
}

/* ---------------- side panel ---------------- */
/** Open side panels by browser window; each panel page connects a port named "panel:<windowId>". */
const panels = new Map<number, chrome.runtime.Port>()
/** The window a site's last request came from, to find the panel next to it. */
const siteWindow = new Map<string, number>()
chrome.runtime.onConnect?.addListener((port) => {
  const m = /^panel:(\d+)$/.exec(port.name)
  if (!m || port.sender?.id !== chrome.runtime.id || !port.sender.url?.startsWith(chrome.runtime.getURL('panel.html'))) return
  const win = Number(m[1])
  panels.set(win, port)
  port.onDisconnect.addListener(() => {
    if (panels.get(win) !== port) return
    panels.delete(win)
    // the panel was closed with a request on it: the site gets a refusal
    for (const [id, op] of pending) if (op.panel === win) rejectOp(id)
  })
})
/** The toolbar button: side panel or popup, as set in Settings. */
async function applyPanel(s: Settings) {
  await chrome.sidePanel?.setPanelBehavior({ openPanelOnActionClick: s.sidePanel })?.catch(() => undefined)
  await chrome.action?.setPopup({ popup: s.sidePanel ? '' : 'popup.html' })?.catch(() => undefined)
}
void settings().then(applyPanel)
chrome.windows.onRemoved.addListener((windowId) => {
  for (const [id, op] of pending) if (op.windowId === windowId) rejectOp(id)
})

/** Public addresses of the active wallet: enough to analyse a request while the wallet is still locked. */
async function addrs() {
  const a = await activeAccount()
  if (a) return { sol: a.sol, evm: a.evm }
  const v = await get<VaultFile | null>('vault', null)
  if (!v) throw rpcError(4100, 'No wallet created yet')
  return { sol: v.meta.sol, evm: v.meta.evm as `0x${string}` }
}
async function isUnlocked() {
  const { entropy, until } = await session.get(['entropy', 'until'])
  return !!entropy && (until as number) > Date.now()
}
/** The approval window shows the password field first when the wallet is locked. */
async function askUnlock(origin: string, chain: SiteChain, w: SiteWallet) {
  const s = await settings()
  await askFor(w, chain, { id: rid(), kind: 'connect', title: 'Unlock wallet', origin, network: NET_LABEL(s), chain, changes: [], flags: [{ level: 'info', message: 'The site asks for access to your wallet' }], level: 'ok', needPassword: false }, async () => undefined, () => checkStillActive(w, chain))
}

async function sites() {
  return get<Record<string, { solana?: boolean; evm?: boolean; at: number }>>('sites', {})
}
async function connected(origin: string, chain: 'solana' | 'evm') {
  return !!(await sites())[origin]?.[chain]
}
/**
 * Connect a site (or unlock for a connected one). Returns the wallet whose address the site gets: the one the window
 * named, refused if the person switched to another wallet while the window was open.
 */
async function connect(origin: string, chain: SiteChain, silent: boolean): Promise<SiteWallet> {
  const w = await siteWallet()
  if (await connected(origin, chain)) {
    if (!(await isUnlocked())) {
      if (silent) throw rpcError(4100, 'Wallet is locked')
      await askUnlock(origin, chain, w)
    }
    return w
  }
  if (silent) throw rpcError(4100, 'Site not connected')
  const s = await settings()
  await askFor(
    w,
    chain,
    { id: rid(), kind: 'connect', title: 'Connect site', origin, network: NET_LABEL(s), chain, changes: [], flags: [{ level: 'info', message: chain === 'solana' ? 'The site will see your Solana address and can ask for signatures. You confirm each signature separately' : 'The site will see your EVM address and can ask for signatures. You confirm each signature separately' }], level: 'ok', needPassword: false },
    async () => {
      await checkStillActive(w, chain)
      const all = await sites()
      all[origin] = { ...all[origin], [chain]: true, at: Date.now() }
      await set('sites', all)
    },
    () => checkStillActive(w, chain)
  )
  return w
}

async function dapp(origin: string, chain: 'solana' | 'evm', method: string, params: any): Promise<unknown> {
  const s = await settings()
  if (chain === 'solana') {
    if (method === 'connect') {
      const w = await connect(origin, 'solana', !!params?.silent)
      return { address: w.sol, publicKey: toB64(b58.decode(w.sol)) }
    }
    if (method === 'disconnect') {
      const all = await sites()
      if (all[origin]) delete all[origin].solana
      await set('sites', all)
      return null
    }
    if (!(await connected(origin, 'solana'))) throw rpcError(4100, 'Site not connected')
    // the wallet this request is for: the preview is built for it and its key signs (see SiteWallet)
    const w = await siteWallet()
    if (method === 'signMessage') {
      // the whole message is shown (at most 64 KB): what is signed is what the person sees
      const msg = b64Capped(params?.message, REQUEST_LIMITS.message, 'Message')
      // a transaction passed off as a message: its signature would send the transaction (no fee, limit or password)
      if (solMessageIsTransaction(msg, w.sol)) throw rpcError(4100, SOL_MESSAGE_IS_TX)
      return askFor(w, 'solana', { id: rid(), kind: 'dapp-message', title: 'Sign message', origin, network: NET_LABEL(s), chain, changes: [], message: messageText(msg), flags: [{ level: 'info', message: 'Signing a message does not spend money, but it proves the address is yours' }], level: 'ok', needPassword: false }, () =>
        withSiteKeys(w, 'solana', async (k) => ({ signature: toB64(solSign(msg, k.sol.key)) }))
      )
    }
    if (method === 'signTransaction' || method === 'signAndSendTransaction') {
      if (params?.chain && params.chain !== solChain(s)) throw rpcError(4900, `The wallet is on ${solChain(s)} now, the site asks for ${params.chain}`)
      const txBytes = b64Capped(params?.transaction, REQUEST_LIMITS.solTransaction, 'Transaction')
      const { message } = parseTransaction(txBytes)
      const rpc = await solRpc()
      const an = await analyzeSolana(rpc, w.sol, message)
      const flags: Preview['flags'] = [...an.flags]
      const unknown = an.programs.filter((p) => !programName(p))
      if (unknown.length) flags.push({ level: 'info', message: `Programs: ${an.programs.map((p) => programName(p) || p.slice(0, 4) + '…' + p.slice(-4)).join(', ')}` })
      const id = rid()
      // the fee counts toward the limit, and a fee above the ceiling is a hard block (core solFeeFlags)
      const preview: Preview = markRpc(s, { id, kind: 'dapp-tx', title: 'Site request', origin, network: NET_LABEL(s), chain, changes: await solChanges(an), fee: formatUnits(an.fee, 9) + ' SOL', flags, ...siteVerdict(flags, { needPassword: await solNeedsPassword(an), passwordReason: LIMIT_REASON }), programs: an.programs.map((p) => programName(p) || p) })
      const site = siteFields(origin, preview.changes, labelSolana(solFactsOfMessage(message, an)))
      return askFor(w, 'solana', preview, async () => {
        const signed = await withSiteKeys(w, 'solana', async (k) => signSolTx(k, txBytes))
        if (method === 'signTransaction') {
          // the site sends it itself: it goes into the history once it lands
          void watchSolSigned(rpc, w.sol, signed.signature, signed.payer).then((r) =>
            r ? journalAdd({ id, t: Date.now(), account: w.index, kind: 'dapp', chain: 'solana', network: NET_LABEL(s), assets: movedAssets(preview.changes, 'solana'), title: swapTitle(preview.changes) || 'Site action', origin, ...site, status: r.status, error: r.error, hash: r.id, explorer: solExplorer(s, r.id) }) : undefined
          )
          return { signedTransaction: toB64(signed.wire) }
        }
        const wire = toB64(signed.wire)
        // the site's options.skipPreflight is ignored: the wallet decides how it sends
        const { signature: sig } = await sendSolKnown(rpc, wire, signed.payer ? signed.signature : b58.encode(parseTransaction(signed.wire).signatures[0]))
        await journalAdd({ id, t: Date.now(), account: w.index, kind: 'dapp', chain: 'solana', network: NET_LABEL(s), assets: movedAssets(preview.changes, 'solana'), title: swapTitle(preview.changes) || 'Site action', origin, ...site, status: 'sent', hash: sig, explorer: solExplorer(s, sig) })
        void confirmSol(rpc, wire, sig).then((r) => journalUpdate(id, { status: r.status, error: r.error }))
        return { signature: sig }
      })
    }
    throw rpcError(4200, 'Method not supported: ' + method)
  }

  // EVM (EIP-1193)
  const c = await evmChainNow()
  const hexId = '0x' + c.id.toString(16)
  switch (method) {
    case 'eth_chainId':
      return hexId
    case 'net_version':
      return String(c.id)
    case 'eth_accounts':
      return (await connected(origin, 'evm')) && (await isUnlocked()) ? [(await addrs()).evm] : []
    case 'eth_requestAccounts':
      return [(await connect(origin, 'evm', false)).evm]
    case 'wallet_switchEthereumChain':
    case 'wallet_addEthereumChain': {
      // a network the wallet already has (sites send addEthereumChain before switching): switch to it, but only after
      // the person agrees in the window, and only for a connected site; other networks are added in the settings.
      // The id is a 0x-hex string (EIP-3326) or a number; anything else is refused, never guessed
      const want = parseChainId(params?.[0]?.chainId)
      if (want === c.id) return null
      const next = chainsFor(s.mainnet).find((x) => x.id === want)
      if (!next) {
        if (method === 'wallet_addEthereumChain') throw rpcError(4200, 'You can add the network in wallet settings')
        throw rpcError(4902, s.mainnet || !EVM_CHAINS.some((x) => x.id === want) ? 'Network not supported' : 'This network is available in the other mode (mainnet or testnet)')
      }
      if (!(await connected(origin, 'evm'))) throw rpcError(4100, 'Site not connected')
      await askFor(
        await siteWallet(),
        'evm',
        { id: rid(), kind: 'network', title: 'Switch network', origin, network: next.name, chain: 'evm', chainId: next.id, changes: [], details: [{ label: 'Now', value: c.name }, { label: 'New', value: next.name }], flags: [{ level: 'info', message: 'Next requests from the site will go to the new network' }], level: 'ok', needPassword: false },
        async () => {
          const now = await settings()
          if (!chainsFor(now.mainnet).some((x) => x.id === want)) throw rpcError(4902, 'Network is no longer available')
          await set('settings', { ...now, evmChainId: want })
          broadcast('chainChanged', '0x' + want.toString(16))
          return null
        },
        async () => undefined // no key is used: the network is the wallet's, whichever wallet is active
      )
      return null
    }
    case 'web3_clientVersion':
      return 'QWallet/0.2'
    case 'wallet_getCapabilities':
      return {}
    case 'wallet_watchAsset':
      // the wallet does not add tokens on a site's word (they show up once it holds them, or by address in the
      // settings): the honest answer is "not added"
      return false
    case 'wallet_requestPermissions':
      return [accountsPermission(origin, (await connect(origin, 'evm', false)).evm)]
    case 'wallet_getPermissions':
      return (await connected(origin, 'evm')) && (await isUnlocked()) ? [accountsPermission(origin, (await addrs()).evm)] : []
    case 'wallet_revokePermissions': {
      // the site's «Disconnect» (wagmi sends it): the wallet forgets this site's EVM connection
      const all = await sites()
      if (all[origin]) delete all[origin].evm
      await set('sites', all)
      // the pages' providers ask eth_accounts again: this site's tabs see the account gone
      broadcast('accountsChanged', [])
      return null
    }
  }
  // reads go to the wallet's node, connected or not (nothing is signed); a failure keeps the node's code and revert data
  if (SITE_READ_METHODS.has(method)) return client(c.id).request({ method: method as any, params }).catch((e) => Promise.reject(siteReadFailure(e)))
  if (!(await connected(origin, 'evm'))) throw rpcError(4100, 'Site not connected')
  // the wallet this request is for: the preview is built for it and its key signs (see SiteWallet)
  const w = await siteWallet()
  if (method === 'personal_sign' || method === 'eth_sign') {
    // the address must be this wallet's, a lone address is not a message, and the whole text (at most 64 KB) is shown
    const { message, text } = evmSignRequest(method, params, w.evm)
    return askFor(w, 'evm', { id: rid(), kind: 'dapp-message', title: 'Sign message', origin, network: c.name, chain: 'evm', chainId: c.id, changes: [], message: text, flags: [{ level: 'info', message: 'Signing a message does not spend money, but it proves the address is yours' }], level: 'ok', needPassword: false }, () =>
      withSiteKeys(w, 'evm', (k) => signEvmMessage(k.evm.key, message))
    )
  }
  if (method === 'eth_signTypedData_v4' || method === 'eth_signTypedData_v3') {
    const typed = evmTypedRequest(params, w.evm)
    // permits, Permit2 and marketplace orders in words: spender, amount in token units, deadline; the password for any of them
    const ta = await analyzeTypedData(typed, c.id, w.evm)
    const flags = ta.flags.length ? ta.flags : typedDataFlags(typed)
    return askFor(
      w,
      'evm',
      markRpc(s, { id: rid(), kind: 'dapp-message', title: 'Sign data', origin, network: c.name, chain: 'evm', chainId: c.id, changes: [], message: typedText(typed), details: ta.details, flags, ...siteVerdict(flags, { needPassword: ta.grantsSpend, passwordReason: RIGHTS_REASON }) }),
      () => withSiteKeys(w, 'evm', (k) => signEvmTypedData(k.evm.key, typed))
    )
  }
  if (method === 'eth_sendTransaction') {
    const p = params?.[0] || {}
    if (p.from && String(p.from).toLowerCase() !== w.evm.toLowerCase()) throw rpcError(4100, 'The sender is not this wallet')
    if (p.type === '0x4' || p.authorizationList) throw rpcError(4200, 'Wallet delegation (EIP-7702) is not allowed')
    if (!p.to) throw rpcError(4200, 'Contract creation is not supported')
    let value: bigint
    try {
      value = BigInt(p.value || 0)
    } catch {
      throw rpcError(-32602, 'Invalid transaction amount')
    }
    const tx: EvmTx = { chainId: c.id, from: w.evm, to: p.to, value, data: calldataCapped(p.data || p.input) }
    const an = await analyzeEvm(tx)
    // a plain transfer the site asks for gets the same recipient check as the wallet's own Send (lookalikes, poisoners)
    if (!tx.data || tx.data === '0x') {
      const v = await recipient('evm', tx.to).catch(() => undefined)
      if (v && v.level !== 'ok' && v.code !== 'new' && v.code !== 'known') an.flags.push({ level: 'warn', code: 'recipient', message: v.message })
    }
    const id = rid()
    const details = an.approvals.map((x) => ({ label: x.kind === 'nft' ? 'NFT access' : 'Approval', value: `${x.amount} for ${x.spender}${x.expires ? `, expires: ${x.expires}` : ''}` }))
    const preview: Preview = markRpc(s, { id, kind: 'dapp-tx', title: 'Site request', origin, network: c.name, chain: 'evm', chainId: c.id, changes: evmChanges(an), fee: `up to ${evmUi(an.feeWei, 18)} ${c.native}`, to: { address: tx.to }, details, flags: an.flags, ...siteVerdict(an.flags, await evmPassword(an)) })
    const label = labelEvm({ chainId: c.id, to: tx.to, data: tx.data, changes: an.changes, spenders: an.approvals.map((x) => x.spender) })
    return askFor(w, 'evm', preview, async () => (await runEvm(id, tx, an, preview.changes.map((x) => `${x.amount} ${x.symbol}`).join(' · ') || 'site action', 'dapp', origin, siteFields(origin, preview.changes, label), w)).hash)
  }
  throw rpcError(4200, 'Method not supported: ' + method)
}

function broadcast(event: string, data: unknown) {
  chrome.tabs.query({}).then((tabs) => tabs.forEach((t) => t.id !== undefined && chrome.tabs.sendMessage(t.id, { type: 'qday-event', event, data }).catch(() => undefined)))
}

/* ---------------- state for the popup ---------------- */
async function state(): Promise<WalletState> {
  const v = await get<VaultFile | null>('vault', null)
  const { entropy, until } = await session.get(['entropy', 'until'])
  const unlocked = !!entropy && (until as number) > Date.now()
  const s = await settings()
  const [list, active, totals] = await Promise.all([accounts(), activeIndex(), get<Record<number, number>>('totals', {})])
  const a = list.find((x) => x.index === active) || list[0]
  const mode = s.mainnet ? 'main' : 'test'
  const journal = (await get<JournalEntry[]>('journal', [])).filter((j) => (j.account ?? 0) === (a?.index ?? 0)).slice(0, 60)
  return {
    hasVault: !!v,
    unlocked,
    until: unlocked ? (until as number) : undefined,
    sol: a?.sol ?? v?.meta.sol,
    evm: a?.evm ?? v?.meta.evm,
    btc: a?.extra.bitcoin[mode],
    tron: a?.extra.tron[mode],
    ton: a?.extra.ton[mode],
    zec: a?.extra.zcash?.[mode],
    imported: v?.meta.imported,
    kind: a?.kind,
    network: a?.network,
    account: a?.index ?? 0,
    accounts: list.map((x) => ({ index: x.index, name: x.name, hidden: !!x.hidden, evm: x.evm, sol: x.sol, total: s.mainnet ? totals[x.index] : undefined, kind: x.kind, network: x.network, address: x.address })),
    settings: s,
    book: await get('book', []),
    journal,
    sites: await sites()
  }
}

/* ---------------- history from the chain ---------------- */
// The active wallet's Solana transactions (core/sol/activity.ts), kept per address and network mode: the history
// draws the kept list at once and asks for a refresh behind it.
const historyKey = (s: Settings, sol: string) => `history:${s.mainnet ? 'main' : s.localnet ? 'local' : 'test'}:${sol}`
let historyAt: Record<string, number> = {}
const historyRun = new Map<string, Promise<ChainTx[]>>()
async function historyCached(): Promise<ChainTx[]> {
  const [s, a] = await Promise.all([settings(), activeAccount()])
  return a?.sol ? get<ChainTx[]>(historyKey(s, a.sol), []) : []
}
async function historyRefresh(force: boolean): Promise<ChainTx[]> {
  const [s, a] = await Promise.all([settings(), activeAccount()])
  if (!a?.sol || s.hiddenFamilies.includes('solana')) return []
  const k = historyKey(s, a.sol)
  const running = historyRun.get(k)
  if (running) return running
  if (!force && Date.now() - (historyAt[k] || 0) < 20_000) return get<ChainTx[]>(k, [])
  const meta = async (mints: string[]) => {
    const m = await solTokenMeta(mints)
    const out = new Map<string, { symbol: string; icon?: string; spam?: boolean }>()
    for (const x of mints) {
      const v = m.get(x)
      if (v) out.set(x, { symbol: v.symbol, icon: v.icon, spam: !!solSpam(x, v) })
    }
    return out
  }
  const run = (async () => {
    const next = await solActivity(await solRpc(), a.sol, await get<ChainTx[]>(k, []), { meta: s.mainnet ? meta : undefined })
    await set(k, next)
    historyAt = { ...historyAt, [k]: Date.now() }
    return next
  })().finally(() => historyRun.delete(k))
  historyRun.set(k, run)
  return run
}

/* ---------------- message router ---------------- */
type Msg = { type: string; [k: string]: any }
const isPage = (s: chrome.runtime.MessageSender) => s.id === chrome.runtime.id && !!s.url && s.url.startsWith(chrome.runtime.getURL(''))
const isSite = (s: chrome.runtime.MessageSender) => s.id === chrome.runtime.id && !!s.tab && !!s.url && /^https?:/.test(s.url)

const stake = stakeRouter({ needKeys, settings, solRpc, solChanges, markRpc, pending, journalAdd, journalUpdate, solExplorer })
const netStake = netStakeRouter({ needKeys, settings, markRpc, addPending: (preview, run) => void pending.set(preview.id, { preview, run }), journalAdd, journalUpdate, evmPassword, overLimit, watchExtra: () => void refreshExtraJournal() })
async function fromPage(m: Msg): Promise<unknown> {
  if (String(m.type).startsWith('evmswap:')) {
    // a swap is signed in the network it leaves from: Solana for a bridge out of Solana
    if (m.type === 'evmswap:prepare') await guardSign(m.from?.chain === 'solana' ? 'solana' : 'evm')
    return evmSwapMessage(m, swapHost)
  }
  switch (m.type) {
    case 'state':
      return state()
    case 'create:start': {
      // the same phrase until the wallet is created: the popup closes as soon as the user switches to another
      // window (to paste the copied phrase, say), and a new phrase on reopening would not match the copy
      pendingEntropy ??= await pendingFromSession()
      if (!pendingEntropy || m.fresh) {
        wipe(pendingEntropy)
        pendingEntropy = newEntropy()
        await session.set({ pending: toB64(pendingEntropy) })
      }
      return { words: words(pendingEntropy) }
    }
    case 'create:finish': {
      pendingEntropy ??= await pendingFromSession()
      if (!pendingEntropy) throw new Error('Start creating the wallet again')
      if (await get('vault', null)) throw new Error('Wallet already created')
      const k = deriveKeys(pendingEntropy)
      const v = await seal(pendingEntropy, m.password, { sol: k.sol.address, evm: k.evm.address, createdAt: new Date().toISOString(), imported: false })
      wipeKeys(k)
      await set('vault', v)
      await unlockWith(pendingEntropy)
      wipe(pendingEntropy)
      pendingEntropy = null
      await session.remove('pending')
      return state()
    }
    case 'import': {
      if (await get('vault', null)) throw new Error('Wallet already created')
      const e = entropyFromWords(String(m.words || '').split(/\s+/))
      const k = deriveKeys(e)
      const v = await seal(e, m.password, { sol: k.sol.address, evm: k.evm.address, createdAt: new Date().toISOString(), imported: true })
      wipeKeys(k)
      await set('vault', v)
      await unlockWith(e)
      wipe(e)
      return state()
    }
    case 'unlock': {
      const v = await get<VaultFile | null>('vault', null)
      if (!v) throw new Error('No wallet yet')
      const e = await unlockKeyring(v, String(m.password || '')) // the phrase; imported keys are kept for the session
      await unlockWith(e)
      wipe(e)
      broadcast('accountsChanged', null)
      return state()
    }
    case 'lock':
      await lock()
      return state()
    case 'reveal': {
      const e = await open((await get<VaultFile | null>('vault', null))!, String(m.password || ''))
      const w = words(e)
      wipe(e)
      return { words: w }
    }
    case 'changePassword': {
      const v = (await get<VaultFile | null>('vault', null))!
      await set('vault', await resealVault(v, String(m.password || ''), String(m.next || ''))) // imported keys move along
      return state()
    }
    case 'reset': {
      const v = await get<VaultFile | null>('vault', null)
      if (v) wipe(await open(v, String(m.password || '')))
      await lock()
      await local.clear()
      return state()
    }
    case 'settings': {
      const s = await settings()
      const p = m.patch as Partial<Settings>
      if (p.mainnet && !(p.mainnetEnabled ?? s.mainnetEnabled)) throw new Error('Turn on mainnet in settings first')
      if (p.solMainRpc && !/^https:\/\/\S+$/.test(p.solMainRpc)) throw new Error('The RPC address must start with https://')
      if (p.uiScale !== undefined && !(p.uiScale >= 1 && p.uiScale <= 1.5)) throw new Error('Scale must be 100 to 150%')
      if (p.autoLockMinutes !== undefined && !(p.autoLockMinutes >= 0 && p.autoLockMinutes <= 1440)) throw new Error('Invalid lock time')
      // limits, and the node every Solana preview is built from: the password, not just an open popup
      const rpcChange = !!p.solMainRpc && p.solMainRpc !== s.solMainRpc
      if (p.limits || rpcChange) {
        if (!m.password) throw new Error(p.limits ? 'Changing limits needs your password' : 'Changing the RPC needs your password')
        wipe(await open((await get<VaultFile | null>('vault', null))!, String(m.password)))
      }
      const next = { ...s, ...p }
      if (p.mainnetEnabled === false) next.mainnet = false
      if (p.mainnet !== undefined && p.mainnet !== s.mainnet) next.evmChainId = chainsFor(next.mainnet)[0].id
      if (!chainsFor(next.mainnet).length) throw new Error('Keep at least one EVM network on')
      await set('settings', next)
      setUserChains(next.customChains, next.hiddenChains)
      if (p.sidePanel !== undefined) await applyPanel(next)
      if (p.autoLockMinutes !== undefined && (await isUnlocked())) await session.set({ until: await armAutoLock(next) })
      if (next.mainnet !== s.mainnet || next.evmChainId !== s.evmChainId) broadcast('chainChanged', '0x' + next.evmChainId.toString(16))
      return state()
    }
    case 'chain:add': {
      // a user network: the RPC must answer, and with the chain id the user gave (or we take its own)
      const s = await settings()
      const rpc = String(m.rpc || '').trim()
      // the added node will build the previews of this network: the password, as for limits
      if (!m.password) throw new Error('Adding a network needs your password')
      wipe(await open((await get<VaultFile | null>('vault', null))!, String(m.password)))
      const id = await probeEvmRpc(rpc)
      if (m.chainId && Number(m.chainId) !== id) throw new Error(`This RPC serves network ${id}, not ${m.chainId}`)
      if (allChains().some((c) => c.id === id)) throw new Error(`Network ${id} is already on the list`)
      const name = String(m.name || '').trim().slice(0, 32) || `Network ${id}`
      const symbol = String(m.symbol || '').trim().slice(0, 10) || 'ETH'
      const explorer = String(m.explorer || '').trim().replace(/\/+$/, '')
      if (explorer && !/^https:\/\/\S+$/.test(explorer)) throw new Error('The explorer address must start with https://')
      const chain: CustomChain = { id, key: `custom-${id}`, name, testnet: !!m.testnet, native: symbol, rpcs: [rpc], explorer, tokens: [] }
      await set('settings', { ...s, customChains: [...s.customChains, chain] })
      return state()
    }
    case 'chain:remove': {
      const s = await settings()
      await set('settings', { ...s, customChains: s.customChains.filter((c) => c.id !== m.id), hiddenChains: s.hiddenChains.filter((x) => x !== m.id) })
      return state()
    }
    case 'balances':
      return balances()
    case 'account:add': {
      const list = await accounts()
      const index = nextSeedIndex(list.map((a) => a.index))
      const k = keysFor(index)
      await set('accounts', [...list, accountOf(k, String(m.name || '').trim().slice(0, 32) || `Wallet ${index + 1}`)])
      wipeKeys(k)
      await selectAccount(index)
      return state()
    }
    case 'account:select': {
      if (!(await accounts()).some((a) => a.index === m.index)) throw new Error('Wallet not found')
      await selectAccount(Number(m.index))
      return state()
    }
    case 'account:rename': {
      const name = String(m.name || '').trim().slice(0, 32)
      if (!name) throw new Error('The name cannot be empty')
      await set('accounts', (await accounts()).map((a) => (a.index === m.index ? { ...a, name } : a)))
      return state()
    }
    case 'account:hide': {
      const list = await accounts()
      const hide = !!m.hidden
      if (hide && list.filter((a) => !a.hidden && a.index !== m.index).length === 0) throw new Error('You cannot hide the last visible wallet')
      const next = list.map((a) => (a.index === m.index ? { ...a, hidden: hide } : a))
      await set('accounts', next)
      if (hide && (await activeIndex()) === m.index) await selectAccount(next.find((a) => !a.hidden)!.index)
      return state()
    }
    case 'checkRecipient':
      return recipient(m.chain, String(m.to || '').trim(), m.token)
    case 'prepareSend':
      await guardSign(m.chain)
      return sendByName(m as any, prepareSend, secCtx)
    case 'prepareSwap':
      await guardSign('solana')
      return prepareSwap(m as any)
    case 'confirm':
      return confirmOp(m.id, m.password)
    case 'reject':
      return rejectOp(m.id)
    case 'pending': {
      const op = pending.get(m.id)
      return op ? op.preview : null
    }
    case 'tokens':
      return jupTokens(String(m.query || ''))
    case 'topTokens': {
      const [m, t] = await Promise.all([jupMajors(), jupTopTokens(100)])
      return { majors: m, top: t }
    }
    case 'quote': {
      const s = await settings()
      if (!s.mainnet) throw new Error('Swaps work only on mainnet')
      const mint = (x: string) => (x === 'SOL' ? WSOL : x)
      const q = await jupQuote({ inputMint: mint(m.inputMint), outputMint: mint(m.outputMint), amount: parseUnits(String(m.amount), m.decimals), apiKey: s.jupKey })
      return { out: formatUnits(q.outAmount, m.outDecimals), impact: q.priceImpactPct }
    }
    case 'book:add': {
      const book = await get<BookEntry[]>('book', [])
      const chain = m.chain as ChainKind
      const address = String(m.address || '').trim()
      const v = await recipient(chain, address)
      if (v.code === 'invalid' || v.code === 'self') throw new Error(v.message)
      if ((v.code === 'lookalike' || v.code === 'similar' || v.code === 'poisoner') && !m.acknowledge) return { verdict: v }
      if (book.some((b) => b.address.toLowerCase() === address.toLowerCase())) throw new Error('This address is already in contacts')
      book.push({ id: rid(), chain, address, label: String(m.label || '').slice(0, 40) || 'Untitled', at: Date.now() })
      await set('book', book)
      return { state: await state() }
    }
    case 'book:remove':
      await set('book', (await get<BookEntry[]>('book', [])).filter((b) => b.id !== m.id))
      return state()
    case 'sites:remove': {
      const all = await sites()
      delete all[m.origin]
      await set('sites', all)
      broadcast('accountsChanged', [])
      return state()
    }
    case 'history':
      return historyCached()
    case 'history:refresh':
      return historyRefresh(!!m.force)
    case 'airdrop': {
      const s = await settings()
      if (s.mainnet) throw new Error('There are no test coins on mainnet')
      const k = await needKeys()
      return (await solRpc())('requestAirdrop', [k.sol.address, 1_000_000_000, { commitment: 'confirmed' }]).catch((e: Error) => {
        throw new Error(s.localnet ? 'The local node did not respond: ' + e.message : 'The devnet faucet does not accept requests from apps. Get test SOL at faucet.solana.com')
      })
    }
  }
  if (Object.hasOwn(securityHandlers, m.type)) {
    if (m.type === 'approvals:revoke') await guardSign('evm')
    return securityHandlers[m.type](m, secCtx)
  }
  if (m.type.startsWith('account:')) {
    const r = await accountMessage(m, selectAccount)
    if (r) return { ...r, state: await state() }
  }
  if (m.type.startsWith('stake:')) return stake(m)
  if (m.type.startsWith('stakenet:')) {
    const r = await netStake(m)
    if (r !== undefined) return r
  }
  throw new Error('unknown command ' + m.type)
}

chrome.runtime.onMessage.addListener((m: Msg, sender, reply) => {
  const run = async () => {
    if (isPage(sender)) return fromPage(m)
    if (isSite(sender) && m.type === 'dapp') {
      const origin = new URL(sender.url!).origin
      if (sender.tab?.windowId !== undefined) siteWindow.set(origin, sender.tab.windowId)
      // plain http only for this computer (local development), as on Android: elsewhere anyone on the way can rewrite the page
      if (!origin.startsWith('https://') && !/^http:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(origin)) throw rpcError(4100, 'The wallet works only with https sites')
      await guardSite(sender.url!, m.chain === 'solana' ? 'solana' : 'evm', String(m.method), secCtx)
      // a watched wallet, or a key of the other family, is never connected or asked to sign
      const g = await guardWalletSite(m.chain === 'solana' ? 'solana' : 'evm', String(m.method))
      if (g) return g.result
      return dapp(origin, m.chain === 'solana' ? 'solana' : 'evm', String(m.method), m.params)
    }
    throw new Error('request rejected')
  }
  run().then(
    (result) => reply({ ok: true, result }),
    // `data`: a failed read's revert data (siteReadFailure), which dApps decode into their own error text
    (e) => reply({ ok: false, error: String(e?.message || e), code: typeof e?.code === 'number' ? e.code : e?.message === 'Wallet is locked' ? 4100 : undefined, data: typeof e?.data === 'string' && /^0x[0-9a-fA-F]*$/.test(e.data) ? e.data : undefined })
  )
  return true
})
