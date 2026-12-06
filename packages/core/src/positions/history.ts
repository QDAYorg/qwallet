// "Earned" per position, reconstructed from the wallet's own transaction history:
// earned = current value - (what went in - what came out), valuing tokens at the price on the day.
// Solana history comes from RPC; Ethereum token transfers from Routescan (free, keyless).
import type { Position, Wallet } from './shared/types'
import { getJson } from './net'
import { TRACKED_PROGRAMS } from './programs'
import { rpcUrl, solRpc } from './solana'
import { rateLimiter } from './ratelimit'

export interface TxSummary {
  t: number // unix seconds
  programs: string[] // all programs incl. inner calls
  top?: string[] // top-level programs
  ix?: Record<string, string[]> // instruction names per program
  deltas: Record<string, number> // token (mint / lower-case address) -> change of the wallet's balance, ui units
  /** Solana: change of the wallet's own SOL, network fee included (kept since the entry prices; older entries lack it) */
  sol?: number
}

/* ---------- persistence (injected by the app; in-memory for scripts) ---------- */
type Book = Record<string, Record<string, TxSummary>> // chain:owner -> signature/hash -> summary
let book: Book = {}
let persist: (b: Book) => void = () => {}
/** how far a Solana history run has got: `done` of `total` new transactions (the app shows it on the DeFi tab) */
let progress: (done: number, total: number) => void = () => {}
export function setHistoryProgress(fn?: (done: number, total: number) => void) {
  progress = fn || (() => {})
}
export function setHistoryStore(initial: Book, save: (b: Book) => void) {
  book = initial || {}
  persist = save
}

/* ---------- Solana ---------- */
const BOOK_VERSION = 'solana2' // v2 also keeps top-level programs and instruction names
let inflight = new Map<string, Promise<TxSummary[]>>()
/** Every transaction of the wallet, fetched once and cached on disk; later calls only fetch new ones. */
export function getSolanaHistory(owner: string): Promise<TxSummary[]> {
  const running = inflight.get(owner)
  if (running) return running
  const p = solanaHistory(owner).finally(() => inflight.delete(owner))
  inflight.set(owner, p)
  return p
}

// api.mainnet-beta without a key gives about one getTransaction a second for long (measured 20.11.2026: 4 a second
// is refused after ten, 1 a second holds): a little under that, two in flight to cover the ~1.5 s answers. A
// personal node (a Helius key, say) is read faster.
const PUBLIC_SOLANA = 'https://api.mainnet-beta.solana.com'
const publicPace = { atOnce: 2, slot: rateLimiter(0.9) }
const ownPace = { atOnce: 4, slot: rateLimiter(4) }
const txPace = () => (rpcUrl() === PUBLIC_SOLANA ? publicPace : ownPace)

/** What one Solana transaction did for `owner`: programs (top-level and inner), instruction names, balance changes. */
function summarize(owner: string, t: number, tx: any): TxSummary {
  const top = new Set<string>()
  const programs = new Set<string>()
  for (const ix of tx.transaction.message.instructions) {
    top.add(ix.programId)
    programs.add(ix.programId)
  }
  for (const inner of tx.meta?.innerInstructions || []) for (const ix of inner.instructions) programs.add(ix.programId)
  // instruction names per program, from the logs
  const ix: Record<string, string[]> = {}
  const stack: string[] = []
  for (const line of tx.meta?.logMessages || []) {
    const inv = /^Program (\w+) invoke/.exec(line)
    if (inv) stack.push(inv[1])
    else if (/^Program \w+ (success|failed)/.test(line)) stack.pop()
    else {
      const m = /^Program log: Instruction: (\w+)/.exec(line)
      if (m && stack.length) {
        const p = stack[stack.length - 1]
        ;(ix[p] ||= []).includes(m[1]) || ix[p].push(m[1])
      }
    }
  }
  const pre = new Map<string, number>()
  const post = new Map<string, number>()
  for (const b of tx.meta?.preTokenBalances || []) if (b.owner === owner) pre.set(b.mint, (pre.get(b.mint) || 0) + Number(b.uiTokenAmount.uiAmountString || 0))
  for (const b of tx.meta?.postTokenBalances || []) if (b.owner === owner) post.set(b.mint, (post.get(b.mint) || 0) + Number(b.uiTokenAmount.uiAmountString || 0))
  const deltas: Record<string, number> = {}
  for (const m of new Set([...pre.keys(), ...post.keys()])) {
    const d = (post.get(m) || 0) - (pre.get(m) || 0)
    if (Math.abs(d) > 1e-12) deltas[m] = d
  }
  const sol = ownSol(owner, tx)
  return { t, programs: [...programs], top: [...top], ix, deltas, ...(sol ? { sol } : {}) }
}
/** The change of the wallet's own SOL in a transaction (what a swap from SOL paid): its place among the accounts. */
function ownSol(owner: string, tx: any): number | undefined {
  const keys: any[] = tx?.transaction?.message?.accountKeys || []
  const i = keys.findIndex((k) => (typeof k === 'string' ? k : k?.pubkey) === owner)
  const pre = tx?.meta?.preBalances?.[i]
  const post = tx?.meta?.postBalances?.[i]
  return i >= 0 && typeof pre === 'number' && typeof post === 'number' ? (post - pre) / 1e9 : undefined
}

type Sig = { signature: string; blockTime: number }

/** A transaction some book of this owner already has (the wallet's or an account's): not asked again. */
function findKnown(owner: string, sig: string): TxSummary | undefined {
  const w = book[`${BOOK_VERSION}:${owner}`]?.[sig]
  if (w) return w
  const pre = `${ACCT_VERSION}:${owner}:`
  for (const k of Object.keys(book)) if (k.startsWith(pre) && book[k][sig]) return book[k][sig]
  return undefined
}

/**
 * Reads `todo` (oldest first) into `known`, a few at a time at the node's pace (txPace), in order. A request that
 * fails ends the run (false): skipping it would leave a hole the next scan never fills, since that scan stops at the
 * first known transaction. A transaction the node does not have (null) is recorded empty and not asked again.
 */
async function readInto(owner: string, todo: Sig[], known: Record<string, TxSummary>, onRead: () => void): Promise<boolean> {
  const pace = txPace()
  let n = 0
  for (let i = 0; i < todo.length; i += pace.atOnce) {
    const chunk = todo.slice(i, i + pace.atOnce)
    const got = await Promise.all(
      chunk.map(async (x): Promise<TxSummary | undefined> => {
        const have = findKnown(owner, x.signature)
        if (have) return have
        await pace.slot()
        const tx = await solRpc<any>('getTransaction', [x.signature, { encoding: 'jsonParsed', maxSupportedTransactionVersion: 1 }]).catch(() => undefined)
        return tx === undefined ? undefined : tx ? summarize(owner, x.blockTime, tx) : { t: x.blockTime, programs: [], deltas: {} }
      })
    )
    for (let j = 0; j < chunk.length; j++) {
      const sum = got[j]
      if (!sum) {
        if (n) persist(book)
        return false
      }
      known[chunk[j].signature] = sum
      // saved often: the popup is usually open for seconds
      if (++n % 6 === 0) persist(book)
      onRead()
    }
  }
  if (n) persist(book)
  return true
}

/* ---------- Solana, per account ---------- */
// The DeFi numbers need only the transactions of the accounts a position's money went through: the wallet's token
// account of its receipt token (sUSDu, an LP or vault share), or of the token it holds (USDT in marginfi, USDG in a
// Kamino vault). A handful of transactions instead of the wallet's whole history (hundreds: minutes at the keyless
// node's pace). Each account keeps its own book, with the same rule as the wallet's.
const ACCT_VERSION = 'acct1'
const NATIVE_SOL = new Set(['SOL', 'So11111111111111111111111111111111111111112'])

/** The wallet's token accounts of `mint` (Token and Token-2022); null when the node did not answer. */
async function tokenAccountsOf(owner: string, mint: string): Promise<string[] | null> {
  const r = await solRpc<any>('getTokenAccountsByOwner', [owner, { mint }, { encoding: 'base64', dataSlice: { offset: 0, length: 0 } }]).catch(() => null)
  return r ? (r.value || []).map((a: any) => String(a.pubkey)) : null
}

/** The signatures of `account` newer than the first one already known, newest first (up to 1 000); null on a failed request. */
async function newSignatures(account: string, known: Record<string, TxSummary>): Promise<Sig[] | null> {
  const out: Sig[] = []
  let before: string | undefined
  for (let page = 0; page < 10; page++) {
    const sigs = await solRpc<any[]>('getSignaturesForAddress', [account, { limit: 100, ...(before ? { before } : {}) }]).catch(() => null)
    if (!sigs) return null
    for (const x of sigs) {
      if (known[x.signature]) return out
      if (!x.err) out.push(x)
    }
    if (sigs.length < 100) break
    before = sigs[sigs.length - 1].signature
  }
  return out
}

async function solanaHistory(owner: string): Promise<TxSummary[]> {
  const key = `${BOOK_VERSION}:${owner}`
  const known = (book[key] ||= {})
  const fresh: { signature: string; blockTime: number }[] = []
  let before: string | undefined
  outer: for (let page = 0; page < 8; page++) {
    const sigs = (await solRpc<any[]>('getSignaturesForAddress', [owner, { limit: 100, ...(before ? { before } : {}) }]).catch(() => [])) || []
    for (const s of sigs) {
      if (known[s.signature]) break outer
      if (!s.err) fresh.push(s)
    }
    if (sigs.length < 100) break
    before = sigs[sigs.length - 1].signature
  }
  // Incoming transfers (bridge fills, CEX withdrawals) often touch only the token account, not the wallet,
  // so also read the signatures of each of the wallet's token accounts.
  const seen = new Set(fresh.map((s) => s.signature))
  const accounts = await Promise.all([
    solRpc<any>('getTokenAccountsByOwner', [owner, { programId: 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA' }, { encoding: 'base64', dataSlice: { offset: 0, length: 0 } }]).catch(() => null),
    solRpc<any>('getTokenAccountsByOwner', [owner, { programId: 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb' }, { encoding: 'base64', dataSlice: { offset: 0, length: 0 } }]).catch(() => null)
  ])
  for (const acc of accounts.flatMap((a) => a?.value || [])) {
    const sigs = (await solRpc<any[]>('getSignaturesForAddress', [acc.pubkey, { limit: 100 }]).catch(() => [])) || []
    for (const s of sigs) {
      if (known[s.signature]) break
      if (!s.err && !seen.has(s.signature)) {
        seen.add(s.signature)
        fresh.push(s)
      }
    }
  }
  // Wallet only: oldest first. A run the popup or the phone stops halfway then leaves only transactions older than
  // every one still missing, and the next run's scan (newest first, up to the first known one) picks up the rest.
  fresh.sort((a, b) => (a.blockTime || 0) - (b.blockTime || 0))
  let done = 0
  if (fresh.length) progress(0, fresh.length)
  await readInto(owner, fresh, known, () => progress(++done, fresh.length))
  return Object.values(known)
}

/**
 * Every transaction that moved `mint` in the wallet, read through the wallet's token accounts of it (only what is
 * new since the last call is fetched; kept in the same book as the DeFi numbers). null when the node did not answer
 * or a read stopped halfway: an incomplete list would give wrong numbers.
 */
export async function tokenHistory(owner: string, mint: string): Promise<TxSummary[] | null> {
  const accts = await tokenAccountsOf(owner, mint)
  if (!accts) return null
  const bySig = new Map<string, TxSummary>()
  for (const a of accts) {
    const known = (book[`${ACCT_VERSION}:${owner}:${a}`] ||= {})
    const list = await newSignatures(a, known)
    if (!list) return null
    let done = 0
    if (list.length) progress(0, list.length)
    if (!(await readInto(owner, [...list].reverse(), known, () => progress(++done, list.length)))) return null
    for (const [sig, x] of Object.entries(known)) bySig.set(sig, x)
  }
  // the wallet's own book may hold more of them (read for the whole history before)
  for (const [sig, x] of Object.entries(book[`${BOOK_VERSION}:${owner}`] || {})) if (!bySig.has(sig) && x.deltas[mint] !== undefined) bySig.set(sig, x)
  // purchases read before the wallet's SOL was kept, with no token paid: read again for the SOL they took
  let again = 0
  for (const [sig, x] of bySig) {
    if (!(x.deltas[mint] > 0) || x.sol !== undefined || Object.values(x.deltas).some((d) => d < 0)) continue
    const tx = await solRpc<any>('getTransaction', [sig, { encoding: 'jsonParsed', maxSupportedTransactionVersion: 1 }]).catch(() => undefined)
    if (!tx) continue
    x.sol = ownSol(owner, tx) ?? 0
    again++
  }
  if (again) persist(book)
  return [...bySig.values()].filter((x) => x.deltas[mint] !== undefined).sort((a, b) => a.t - b.t)
}

/** Dollar stablecoins: one dollar each at any time. */
/**
 * The wallet's transactions newest first, each with its SOL change, until `enough` says stop or `max` are read: for
 * SOL's own entry price. Kept in their own book (read at the node's pace once, then from the book); the wallet's
 * main book is not touched, since its scan stops at the first transaction it knows.
 */
export async function solanaRecent(owner: string, max: number, enough: (x: TxSummary) => boolean): Promise<TxSummary[] | null> {
  const known = (book[`solsol1:${owner}`] ||= {})
  const out: TxSummary[] = []
  const pace = txPace()
  let before: string | undefined
  let n = 0
  try {
    for (let page = 0; page < 20 && out.length < max; page++) {
      const sigs = await solRpc<any[]>('getSignaturesForAddress', [owner, { limit: 100, ...(before ? { before } : {}) }])
      if (!sigs?.length) break
      for (let i = 0; i < sigs.length; i += pace.atOnce) {
        const chunk = sigs.slice(i, i + pace.atOnce)
        const got = await Promise.all(
          chunk.map(async (x): Promise<TxSummary | null> => {
            if (x.err) return null
            const have = known[x.signature]
            if (have) return have
            const w = book[`${BOOK_VERSION}:${owner}`]?.[x.signature]
            if (w && w.sol !== undefined) return w
            await pace.slot()
            const tx = await solRpc<any>('getTransaction', [x.signature, { encoding: 'jsonParsed', maxSupportedTransactionVersion: 1 }])
            const sum: TxSummary = tx ? summarize(owner, x.blockTime, tx) : { t: x.blockTime, programs: [], deltas: {} }
            const slim: TxSummary = { t: sum.t, programs: [], deltas: sum.deltas, sol: sum.sol ?? 0 }
            known[x.signature] = slim
            if (++n % 10 === 0) persist(book)
            return slim
          })
        )
        for (const x of got) {
          if (!x) continue
          out.push(x)
          if (enough(x) || out.length >= max) {
            if (n) persist(book)
            return out
          }
        }
      }
      before = sigs[sigs.length - 1].signature
    }
  } catch {
    if (n) persist(book)
    return out.length ? out : null
  }
  if (n) persist(book)
  return out
}

export const isStableToken = (token: string) => STABLE.has(token) || STABLE.has(token.toLowerCase())

// Programs that move money across the wallet boundary without being a DeFi position.
const INFRA = new Set([
  '11111111111111111111111111111111', 'ComputeBudget111111111111111111111111111111', 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA',
  'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb', 'ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL', 'MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr',
  'Memo1UhkJRfHyvLMcVucJwxXeuD728EqVDDwQDxFMNo'
])
const BRIDGES = new Set(['99vQwtBwYtrqqD9YSXbdum3KBdxPAVxYTaQ3cfnJSrN2', 'DEbrdGj3HsRsAzx6uH4MKyREKxVAfBydijLUF3ygsFfh', 'wormDTUJ6AWPNvk59vGQbDvGJmqbDTdgWgAqcLBCgUb'])

/**
 * Money that entered (+) or left (-) the Solana wallet, in USD at the time.
 * withBridges: include bridge transfers (needed to rebuild past values); without them only plain
 * transfers count, i.e. what the user sent out or received, not moves between their own chains.
 */
export async function solanaExternalFlows(owner: string, withBridges = true): Promise<{ t: number; usd: number }[]> {
  const txs = await getSolanaHistory(owner)
  const out: { t: number; usd: number }[] = []
  for (const x of txs) {
    const top = x.top || x.programs
    if (!top.every((p) => INFRA.has(p) || (withBridges && BRIDGES.has(p)))) continue
    let usd = 0
    for (const [m, d] of Object.entries(x.deltas)) {
      const px = await histPrice('solana', m, x.t)
      if (px) usd += d * px
    }
    if (Math.abs(usd) >= 0.5) out.push({ t: x.t, usd })
  }
  return out.sort((a, b) => a.t - b.t)
}

/** Earliest transaction time of the wallet (unix seconds), if any history is cached. */
export function firstActivity(owner: string): number | undefined {
  const k = book[`${BOOK_VERSION}:${owner}`]
  if (!k) return undefined
  let m: number | undefined
  for (const x of Object.values(k)) if (x.t && (!m || x.t < m)) m = x.t
  return m
}

/* ---------- Ethereum (Routescan, etherscan-compatible) ---------- */
const ethCache = new Map<string, { t: number; txs: TxSummary[] }>()
async function ethereumHistory(owner: string): Promise<TxSummary[]> {
  const me = owner.toLowerCase()
  const c = ethCache.get(me)
  if (c && Date.now() - c.t < 30 * 60_000) return c.txs
  const r = await getJson<any>(`https://api.routescan.io/v2/network/mainnet/evm/1/etherscan/api?module=account&action=tokentx&address=${me}&page=1&offset=1000&sort=asc`)
  const byHash = new Map<string, TxSummary>()
  for (const x of Array.isArray(r?.result) ? r.result : []) {
    const amount = Number(x.value) / 10 ** Number(x.tokenDecimal || 18)
    const sign = x.to?.toLowerCase() === me ? 1 : x.from?.toLowerCase() === me ? -1 : 0
    if (!sign) continue
    const s = byHash.get(x.hash) || { t: Number(x.timeStamp), programs: [], deltas: {} }
    const tok = String(x.contractAddress).toLowerCase()
    s.deltas[tok] = (s.deltas[tok] || 0) + sign * amount
    byHash.set(x.hash, s)
  }
  const txs = [...byHash.values()]
  ethCache.set(me, { t: Date.now(), txs })
  return txs
}

/* ---------- historical prices (DefiLlama) ---------- */
const STABLE = new Set([
  'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v', 'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB', '2u1tszSeqZ3qBWF3uNGPFc8TzMk2tdiwknnRMWGWjGWH',
  '9ckR7pPPvyPadACDTzLwK2ZAEeUJ3qGSnzPs8bVaHrSy', '2b1kV6DkPAnxd5ixfnxCpjxmKwqjjaYmCZfHsFu24GXo', 'USDSwr9ApdHk5bvJKMjzff41FfuX8bSxdKcR81vTwcA',
  '5YMkXAYccHSGnHn9nob9xEvv6Pvka9DZWH7nTbotTu9E',
  '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48', '0xdac17f958d2ee523a2206206994597c13d831ec7', '0x6b175474e89094c44da98b954eedeac495271d0f',
  '0xaf88d065e77c8cc2239327c5edb3a432268e5831', '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913',
  '0x0b2c639c533813f4aa9d7837caf62653d097ff85', '0x3c499c542cef5e3811e1192ce70d8cc03d5c3359', '0xfd086bc7cd5c481dcc9c85ebe478a1c0b69fcbb9',
  '0xff970a61a04b1ca14834a43f5de4533ebddb5cc8', '0x2791bca1f2de4661ed88a30c99a7a9449aa84174', '0xc2132d05d31c914a87c6611c10748aeb04b58e8f',
  '0x55d398326f99059ff775485246999027b3197955', '0x8ac76a51cc950d9822d68b83fe1ad97b32cd580d'
])
const histCache = new Map<string, number | null>()
export async function histPrice(chain: string, token: string, t: number): Promise<number | null> {
  if (STABLE.has(token)) return 1
  return histPriceOf(`${chain === 'solana' ? 'solana' : 'ethereum'}:${token}`, t)
}
/** DefiLlama's price of a coin id ("solana:<mint>", "base:<address>", "coingecko:ethereum") at that hour. */
export async function histPriceOf(id: string, t: number): Promise<number | null> {
  const hour = Math.floor(t / 3600) * 3600
  const k = `${id}@${hour}`
  if (histCache.has(k)) return histCache.get(k)!
  let p: number | null = null
  try {
    const r = await getJson<any>(`https://coins.llama.fi/prices/historical/${hour}/${id}?searchWidth=12h`, { retries: 1 })
    p = r?.coins?.[id]?.price ?? null
  } catch {
    p = null
  }
  histCache.set(k, p)
  return p
}

/* ---------- earned per position ---------- */
const PROTO_PROGRAMS: Record<string, Set<string>> = {}
for (const [prog, proto] of Object.entries(TRACKED_PROGRAMS)) (PROTO_PROGRAMS[proto] ||= new Set()).add(prog)

const ELIGIBLE = new Set(['supply', 'vault', 'stake', 'lp', 'loop', 'yield'])

/**
 * Fills earned / invested / since on the positions. `onPartial` is called each time a position got its numbers, so
 * the screen shows them as they come (the slow part is reading Solana transactions at the keyless node's pace).
 */
export async function computeEarned(positions: Position[], wallets: Wallet[], onPartial?: () => void): Promise<void> {
  for (const w of wallets) {
    const mine = positions.filter((p) => p.walletId === w.id && ELIGIBLE.has(p.kind) && p.earned === undefined && p.protocol.id !== 'wallet')
    if (!mine.length) continue
    const eth = w.evm && mine.some((p) => p.chain === 'ethereum') ? await ethereumHistory(w.evm).catch(() => []) : []
    const receiptOf = (p: Position) => p.receiptMint || (p.source.endsWith('-wallet') ? p.tokens[0]?.address : undefined)
    // Solana: the accounts of each position, and what is new in them, read first for one progress count
    const owner = w.sol
    const accountsOf = new Map<Position, string[] | 'wallet' | null>()
    const todo = new Map<string, Sig[] | null>()
    if (owner)
      for (const p of mine.filter((x) => x.chain === 'solana')) {
        const receipt = receiptOf(p)
        const mints = receipt ? [receipt] : [...new Set(p.tokens.map((t) => t.address).filter(Boolean) as string[])]
        // a position in native SOL has no token account of its own: the wallet's whole history (slow, last)
        if (!mints.length || mints.some((m) => NATIVE_SOL.has(m))) {
          accountsOf.set(p, receipt || !mints.length ? null : 'wallet')
          continue
        }
        const lists = await Promise.all(mints.map((m) => tokenAccountsOf(owner, m)))
        if (lists.some((l) => l === null)) {
          accountsOf.set(p, null)
          continue
        }
        const accts = [...new Set(lists.flat() as string[])]
        accountsOf.set(p, accts)
        for (const a of accts) if (!todo.has(a)) todo.set(a, await newSignatures(a, (book[`${ACCT_VERSION}:${owner}:${a}`] ||= {})))
      }
    const missing = new Set<string>()
    for (const l of todo.values()) for (const x of l || []) if (!findKnown(owner!, x.signature)) missing.add(x.signature)
    let read = 0
    if (missing.size) progress(0, missing.size)
    const readAccounts = new Map<string, boolean>()
    let stopped = false
    const rank = (p: Position) => (p.chain !== 'solana' ? 0 : receiptOf(p) ? 1 : accountsOf.get(p) === 'wallet' ? 3 : 2)
    for (const p of [...mine].sort((a, b) => rank(a) - rank(b))) {
      let txs: TxSummary[] = []
      if (p.chain === 'ethereum') txs = eth
      else if (p.chain === 'solana' && owner) {
        const accts = accountsOf.get(p)
        if (!accts) continue
        if (accts === 'wallet') txs = await getSolanaHistory(owner).catch(() => [])
        else {
          if (stopped) continue
          const bySig = new Map<string, TxSummary>()
          let complete = true
          for (const a of accts) {
            const known = (book[`${ACCT_VERSION}:${owner}:${a}`] ||= {})
            if (!readAccounts.has(a)) {
              const list = todo.get(a)
              const ok = !!list && (await readInto(owner, [...list].reverse(), known, () => missing.size && progress(Math.min(++read, missing.size), missing.size)))
              readAccounts.set(a, ok)
              if (!ok) stopped = true
            }
            if (!readAccounts.get(a)) {
              complete = false
              break
            }
            for (const [sig, x] of Object.entries(known)) bySig.set(sig, x)
          }
          if (!complete) continue
          // what the wallet's own book already holds counts too (read by an earlier version, or for another position)
          for (const [sig, x] of Object.entries(book[`${BOOK_VERSION}:${owner}`] || {})) if (!bySig.has(sig)) bySig.set(sig, x)
          txs = [...bySig.values()]
        }
      }
      if (!txs.length) continue
      const receipt = receiptOf(p)
      const own = new Set(p.tokens.map((t) => t.address).filter(Boolean) as string[])
      let relevant: TxSummary[]
      let mints: (m: string) => boolean
      if (receipt) {
        const rk = p.chain === 'solana' ? receipt : receipt.toLowerCase()
        relevant = txs.filter((x) => x.deltas[rk] !== undefined)
        mints = (m) => m !== rk
      } else {
        const progs = PROTO_PROGRAMS[p.protocol.id]
        if (!progs || !own.size) continue
        relevant = txs.filter((x) => x.programs.some((g) => progs.has(g)))
        mints = (m) => own.has(m)
      }
      if (!relevant.length) continue
      // net amount put in per token, and its cost at the time
      const net: Record<string, number> = {}
      let cost = 0
      let priced = true
      for (const x of relevant) {
        for (const [m, d] of Object.entries(x.deltas)) {
          if (!mints(m)) continue
          net[m] = (net[m] || 0) - d
          const px = await histPrice(p.chain, m, x.t)
          if (px === null) priced = false
          else cost += -d * px
        }
      }
      const tokensIn = Object.keys(net).filter((m) => Math.abs(net[m]) > 1e-9)
      let earned: number | undefined
      let invested: number | undefined
      const t0 = p.tokens[0]
      if (p.tokens.length === 1 && tokensIn.length === 1 && t0?.address && tokensIn[0] === (p.chain === 'solana' ? t0.address : t0.address.toLowerCase())) {
        // same token in and out: count the gain in tokens, valued now (ignores stablecoin price wobble)
        invested = net[tokensIn[0]] * (t0.price || (t0.amount ? t0.usd / t0.amount : 1))
        earned = (t0.amount - net[tokensIn[0]]) * (t0.price || (t0.amount ? t0.usd / t0.amount : 1))
      } else if (priced && cost > 0.5) {
        invested = cost
        earned = p.usd - cost
      }
      // ignore results that look like incomplete history
      if (earned !== undefined && invested && invested > 0.5 && Math.abs(earned) <= invested * 0.6) {
        p.earned = earned
        p.invested = invested
        p.since = Math.min(...relevant.map((x) => x.t))
        onPartial?.()
      }
    }
  }
}
