// All ERC-20 tokens of a wallet: found through keyless explorer APIs (Blockscout on most chains, Routescan on
// Ethereum and Avalanche), plus the chain's built-in list and tokens the person added by address. Balances are read
// live with one multicall; the explorer only says which tokens to look at. Prices come from the explorer (CoinGecko
// rates) or DefiLlama by contract address, never by symbol: a fake "USDC" never gets USDC's price.
import { erc20Abi, type PublicClient } from 'viem'
import { getJson } from '../rpc'
import { isSpamToken } from '../spam'
import { evmChain, type EvmChain, type EvmToken } from './chains'
import { client, MULTICALL3, type EvmBalance } from './ops'

/** Blockscout instances by chain id (the v2 API needs no key). */
export const BLOCKSCOUT: Record<number, string> = {
  1: 'https://eth.blockscout.com',
  8453: 'https://base.blockscout.com',
  42161: 'https://arbitrum.blockscout.com',
  10: 'https://explorer.optimism.io',
  137: 'https://polygon.blockscout.com',
  11155111: 'https://eth-sepolia.blockscout.com',
  84532: 'https://base-sepolia.blockscout.com',
  421614: 'https://arbitrum-sepolia.blockscout.com',
  46630: 'https://explorer.testnet.chain.robinhood.com',
  11155420: 'https://optimism-sepolia.blockscout.com'
}
/** Chains Routescan's keyless API covers (mainnet / testnet network). */
export const ROUTESCAN: Record<number, 'mainnet' | 'testnet'> = { 1: 'mainnet', 43114: 'mainnet', 43113: 'testnet' }

/** A token the explorer says the wallet holds. */
export interface FoundToken {
  address: `0x${string}`
  symbol: string
  name?: string
  decimals: number
  icon?: string
  /** USD per whole token, from the explorer (Blockscout: CoinGecko's rate) */
  price?: number
  reputation?: string
  /** the balance the explorer saw (the wallet reads the live one) */
  balance?: bigint
}

const ADDR = /^0x[0-9a-fA-F]{40}$/
/** Symbols and names come from the token itself: printable, short. */
export const cleanText = (s: unknown, max: number) => (typeof s === 'string' ? s.replace(/[\u0000-\u001f\u007f‪-‮⁦-⁩]/g, '').trim().slice(0, max) : '')
const num = (v: unknown) => {
  const n = typeof v === 'string' || typeof v === 'number' ? Number(v) : NaN
  return Number.isFinite(n) && n > 0 ? n : undefined
}
const dec = (v: unknown) => {
  const n = Number(v)
  return Number.isInteger(n) && n >= 0 && n <= 36 ? n : undefined
}
const bigOr = (v: unknown) => {
  try {
    return typeof v === 'string' && /^\d+$/.test(v) ? BigInt(v) : undefined
  } catch {
    return undefined
  }
}

/** Blockscout v2 /addresses/{a}/token-balances: ERC-20 entries only. */
export function parseBlockscoutBalances(j: unknown): FoundToken[] {
  if (!Array.isArray(j)) throw new Error('Blockscout: unexpected response')
  const out: FoundToken[] = []
  for (const x of j as any[]) {
    const t = x?.token
    const address = t?.address_hash ?? t?.address
    const decimals = dec(t?.decimals)
    if (t?.type !== 'ERC-20' || !ADDR.test(String(address)) || decimals === undefined) continue
    out.push({ address, symbol: cleanText(t.symbol, 24) || '?', name: cleanText(t.name, 60) || undefined, decimals, icon: typeof t.icon_url === 'string' && /^https:\/\//.test(t.icon_url) ? t.icon_url : undefined, price: num(t.exchange_rate), reputation: typeof t.reputation === 'string' ? t.reputation : undefined, balance: bigOr(x?.value) })
  }
  return out
}
/** Routescan /erc20-holdings: its prices are not used (spam pools give fakes a price), only which tokens. */
export function parseRoutescanHoldings(j: any): FoundToken[] {
  const items = Array.isArray(j?.items) ? j.items : null
  if (!items) throw new Error('Routescan: unexpected response')
  const out: FoundToken[] = []
  for (const x of items) {
    const decimals = dec(x?.tokenDecimals)
    if (!ADDR.test(String(x?.tokenAddress)) || decimals === undefined) continue
    out.push({ address: x.tokenAddress, symbol: cleanText(x.tokenSymbol, 24) || '?', name: cleanText(x.tokenName, 60) || undefined, decimals, balance: bigOr(x.tokenQuantity) })
  }
  return out
}

/**
 * LI.FI's /wallets/{address}/balances: the wallet's tokens on every network LI.FI indexes (BNB Chain included,
 * which has no keyless explorer), by chain id. A price only for a token LI.FI verified; a flagged one is spam.
 */
export function parseLifiBalances(j: any): Record<number, FoundToken[]> {
  const by = j?.balances
  if (!by || typeof by !== 'object' || Array.isArray(by)) throw new Error('LI.FI: unexpected response')
  const out: Record<number, FoundToken[]> = {}
  for (const [k, list] of Object.entries(by)) {
    const chainId = Number(k)
    if (!Number.isSafeInteger(chainId) || chainId <= 0 || !Array.isArray(list)) continue
    const tokens: FoundToken[] = []
    for (const x of list as any[]) {
      const decimals = dec(x?.decimals)
      const address = String(x?.address)
      if (!ADDR.test(address) || /^0x0{40}$/.test(address) || decimals === undefined) continue
      const status = typeof x.verificationStatus === 'string' ? x.verificationStatus : ''
      const verified = status === 'verified'
      tokens.push({
        address: address as `0x${string}`,
        symbol: cleanText(x.symbol, 24) || '?',
        name: cleanText(x.name, 60) || undefined,
        decimals,
        icon: typeof x.logoURI === 'string' && /^https:\/\//.test(x.logoURI) ? x.logoURI : undefined,
        price: verified ? num(x.priceUSD) : undefined,
        reputation: verified ? 'ok' : /scam|spam|malicious|flag|block/i.test(status) ? 'spam' : undefined,
        balance: bigOr(x.amount)
      })
    }
    out[chainId] = tokens
  }
  return out
}

/** LI.FI's answer per wallet (one request covers every network; its keyless limit is 10 a minute) */
const lifiFound = new Map<string, { at: number; by: Record<number, FoundToken[]> }>()
const lifiInflight = new Map<string, Promise<Record<number, FoundToken[]> | null>>()
const lifiFailed = new Map<string, number>()
function lifiWallet(owner: string, timeoutMs: number): Promise<Record<number, FoundToken[]> | null> {
  const key = owner.toLowerCase()
  const hit = lifiFound.get(key)
  if (hit && Date.now() - hit.at < FOUND_TTL) return Promise.resolve(hit.by)
  if (Date.now() - (lifiFailed.get(key) || 0) < 5 * 60_000) return Promise.resolve(hit?.by ?? null)
  const running = lifiInflight.get(key)
  if (running) return running
  const run = getJson(`https://li.quest/v1/wallets/${owner}/balances?extended=true`, { timeoutMs, retries: 0 })
    .then(parseLifiBalances)
    .then(
      (by) => (lifiFound.set(key, { at: Date.now(), by }), by),
      () => (lifiFailed.set(key, Date.now()), hit?.by ?? null)
    )
    .finally(() => lifiInflight.delete(key))
  lifiInflight.set(key, run)
  return run
}

const found = new Map<string, { at: number; list: FoundToken[] }>()
const inflight = new Map<string, Promise<FoundToken[] | null>>()
/** explorers that did not answer: not asked again for a few minutes (a Cloudflare check answers every time) */
const failed = new Map<string, number>()
const FOUND_TTL = 10 * 60_000
/**
 * Tokens the explorers know for this wallet (cached for 10 minutes): Blockscout or Routescan where they answer, else
 * LI.FI's balances of the wallet (BNB Chain, HyperEVM, and chains whose Blockscout sits behind a browser check).
 * null when nothing covers the chain or none answered: the built-in list is used then.
 */
export function discoverEvmTokens(chainId: number, owner: string, timeoutMs = 12_000): Promise<FoundToken[] | null> {
  const key = `${chainId}|${owner.toLowerCase()}`
  const hit = found.get(key)
  if (hit && Date.now() - hit.at < FOUND_TTL) return Promise.resolve(hit.list)
  if (!hit && Date.now() - (failed.get(key) || 0) < 5 * 60_000) return Promise.resolve(null)
  const running = inflight.get(key)
  if (running) return running
  const run = (async () => {
    let list: FoundToken[] | null = null
    if (BLOCKSCOUT[chainId]) list = await getJson(`${BLOCKSCOUT[chainId]}/api/v2/addresses/${owner}/token-balances`, { timeoutMs, retries: 0 }).then(parseBlockscoutBalances, () => null)
    if (!list && ROUTESCAN[chainId]) list = await getJson(`https://api.routescan.io/v2/network/${ROUTESCAN[chainId]}/evm/${chainId}/address/${owner}/erc20-holdings?limit=100`, { timeoutMs, retries: 0 }).then(parseRoutescanHoldings, () => null)
    if (!list && evmChain(chainId)?.testnet === false) list = await lifiWallet(owner, timeoutMs).then((by) => (by ? by[chainId] || [] : null))
    if (list) found.set(key, { at: Date.now(), list })
    else failed.set(key, Date.now())
    return list
  })().finally(() => inflight.delete(key))
  inflight.set(key, run)
  return run
}
/**
 * For a balance refresh, which must not wait on a slow explorer: the cached list at once (an old one is refreshed in
 * the background for the next time), else the explorer's answer if it comes within `waitMs`.
 */
export function knownTokens(chainId: number, owner: string, waitMs = 3500): Promise<FoundToken[] | null> {
  const hit = found.get(`${chainId}|${owner.toLowerCase()}`)
  const fresh = discoverEvmTokens(chainId, owner).catch(() => null)
  if (hit) return Promise.resolve(hit.list)
  return Promise.race([fresh, new Promise<null>((r) => setTimeout(() => r(null), waitMs))])
}

/* ---------------- tokens the person added ---------------- */
let custom: Record<number, EvmToken[]> = {}
/** Tokens added by address in the settings, per chain id (the apps load them from their storage). */
export function setCustomTokens(map: Record<number, EvmToken[]> | undefined) {
  custom = map || {}
}
export const customTokens = (chainId: number): EvmToken[] => custom[chainId] || []

/* ---------------- tokens the wallet's own swaps and bridges bought ---------------- */
/** A token a swap or bridge of this wallet delivers: its balance is always read afterwards, whatever the explorers say. */
export interface KnownToken {
  chainId: number
  address: `0x${string}`
  symbol: string
  decimals: number
  icon?: string
}
/** Known tokens per wallet: by the EVM address, lowercase. The apps keep it in their storage. */
export type KnownTokens = Record<string, KnownToken[]>
/** At most this many per wallet: the newest are kept. */
const MAX_KNOWN = 200

/** The map with `t` added for `owner` (the same map when it is already there or not a token). */
export function rememberToken(map: KnownTokens | undefined, owner: string, t: KnownToken): KnownTokens {
  const m = map || {}
  if (!ADDR.test(owner) || !ADDR.test(t.address) || !Number.isSafeInteger(t.chainId) || t.chainId <= 0 || dec(t.decimals) === undefined) return m
  const key = owner.toLowerCase()
  const list = m[key] || []
  if (list.some((x) => x.chainId === t.chainId && x.address.toLowerCase() === t.address.toLowerCase())) return m
  const entry: KnownToken = { chainId: t.chainId, address: t.address, symbol: cleanText(t.symbol, 24) || '?', decimals: t.decimals, ...(typeof t.icon === 'string' && /^https:\/\//.test(t.icon) ? { icon: t.icon } : {}) }
  return { ...m, [key]: [...list, entry].slice(-MAX_KNOWN) }
}
/** The known tokens of `owner` on one chain, as evmHoldings takes them. */
export function knownOn(map: KnownTokens | undefined, owner: string, chainId: number): FoundToken[] {
  const list = map?.[owner.toLowerCase()]
  if (!Array.isArray(list)) return []
  return list
    .filter((t) => t && t.chainId === chainId && ADDR.test(String(t.address)) && dec(t.decimals) !== undefined)
    .map((t) => ({ address: t.address, symbol: cleanText(t.symbol, 24) || '?', decimals: t.decimals, icon: typeof t.icon === 'string' && /^https:\/\//.test(t.icon) ? t.icon : undefined }))
}

/** Symbol, name and decimals of a token contract, for "Add token by address". */
export async function readTokenMeta(chainId: number, address: string): Promise<EvmToken & { name?: string }> {
  if (!ADDR.test(address.trim())) throw new Error('Token address: 0x followed by 40 hex characters')
  const a = address.trim() as `0x${string}`
  const c = client(chainId)
  const code = await c.getCode({ address: a }).catch(() => undefined)
  if (!code || code === '0x') throw new Error('There is no contract at this address on the chosen network')
  const read = <T>(functionName: 'decimals' | 'symbol' | 'name') => c.readContract({ address: a, abi: erc20Abi, functionName } as any).then((v) => v as T, () => undefined)
  const [decimals, symbol, name] = await Promise.all([read<number>('decimals'), read<string>('symbol'), read<string>('name')])
  const d = dec(decimals)
  if (d === undefined) throw new Error('The contract does not respond like an ERC-20 token (no decimals)')
  return { address: a, symbol: cleanText(symbol, 16).replace(/[^\p{L}\p{N}.\-_$ ]/gu, '') || '?', decimals: d, name: cleanText(name, 60) || undefined }
}

/* ---------------- holdings ---------------- */
export interface EvmHolding extends EvmBalance {
  name?: string
  icon?: string
  /** USD per whole token, when known by contract address */
  price?: number
  /** hidden by default (spam filter) */
  spam?: boolean
  /** found by the explorer, not on the built-in list */
  found?: boolean
  /** added by the person */
  custom?: boolean
  /** bought through the wallet's own swap or bridge (see rememberToken) */
  known?: boolean
}

const llamaCache = new Map<string, { at: number; price?: number }>()
/** DefiLlama prices by contract address (confident ones only), cached for a minute. */
export async function llamaTokenPrices(llama: string, addresses: string[]): Promise<Record<string, number>> {
  const out: Record<string, number> = {}
  const want = addresses.map((a) => a.toLowerCase()).filter((a) => {
    const h = llamaCache.get(`${llama}:${a}`)
    if (h && Date.now() - h.at < 60_000) {
      if (h.price !== undefined) out[a] = h.price
      return false
    }
    return true
  })
  for (let i = 0; i < want.length; i += 60) {
    const part = want.slice(i, i + 60)
    const r = await getJson<{ coins: Record<string, { price?: number; confidence?: number }> }>(`https://coins.llama.fi/prices/current/${part.map((a) => `${llama}:${a}`).join(',')}`, { timeoutMs: 8000, retries: 0 }).catch(() => null)
    if (!r) continue
    for (const a of part) {
      const v = r.coins?.[`${llama}:${a}`]
      const price = v && typeof v.price === 'number' && Number.isFinite(v.price) && v.price > 0 && (v.confidence === undefined || v.confidence >= 0.9) ? v.price : undefined
      llamaCache.set(`${llama}:${a}`, { at: Date.now(), price })
      if (price !== undefined) out[a] = price
    }
  }
  return out
}

/** At most this many explorer-found tokens per chain get a live balance (priced ones first). */
const MAX_FOUND = 120

/** A balance row of the apps, as far as lastShown needs it. */
export interface ShownRow {
  chain: string
  chainId?: number
  id: string
  symbol: string
  decimals: number
  name?: string
  icon?: string
  spam?: boolean
}
/**
 * The ERC-20 tokens the last balance list showed on this chain, as hints for evmHoldings: their balances are read
 * again even when the explorer is slow or down, so a token only the explorer knew (wOCT, say) does not drop off
 * Home. A token that was hidden as spam stays hidden.
 */
export function lastShown(chainId: number, rows: readonly ShownRow[]): FoundToken[] {
  const out: FoundToken[] = []
  for (const a of rows)
    if (a.chain === 'evm' && a.chainId === chainId && ADDR.test(a.id) && dec(a.decimals) !== undefined)
      out.push({ address: a.id as `0x${string}`, symbol: cleanText(a.symbol, 24) || '?', name: cleanText(a.name, 60) || undefined, decimals: a.decimals, icon: typeof a.icon === 'string' && /^https:\/\//.test(a.icon) ? a.icon : undefined, reputation: a.spam ? 'spam' : undefined })
  return out
}

/**
 * The wallet's coins on one chain: the native coin, the built-in tokens, the person's own tokens, the tokens the
 * explorer found, the ones the last list showed (`last`, see lastShown) and the ones the wallet's own swaps bought
 * (`known`, see knownOn), each with a live balance (zero balances dropped, except the native coin), a price by
 * address where one is known and the spam flag. Without an explorer it is the built-in list, the person's tokens,
 * the known and the last ones. A known token is read every time and never hidden as spam: the person chose it.
 */
export async function evmHoldings(chain: EvmChain, owner: `0x${string}`, last: readonly FoundToken[] = [], known: readonly FoundToken[] = []): Promise<EvmHolding[]> {
  const c = client(chain.id)
  const lc = (a: string) => a.toLowerCase()
  const listed = new Map<string, { t: EvmToken; custom?: boolean; known?: boolean }>()
  for (const t of chain.tokens) listed.set(lc(t.address), { t })
  for (const t of customTokens(chain.id)) if (!listed.has(lc(t.address))) listed.set(lc(t.address), { t, custom: true })
  for (const t of known) if (ADDR.test(t.address) && !listed.has(lc(t.address))) listed.set(lc(t.address), { t, known: true })
  const [native, discovered] = await Promise.all([c.getBalance({ address: owner }), chain.testnet && !BLOCKSCOUT[chain.id] ? Promise.resolve(null) : knownTokens(chain.id, owner)])
  // the explorer's answer first (it has prices and its own spam verdict), then last time's tokens it did not name
  const pool = [...(discovered || [])]
  const named = new Set(pool.map((f) => lc(f.address)))
  for (const f of last) if (ADDR.test(f.address) && !named.has(lc(f.address))) (named.add(lc(f.address)), pool.push(f))
  const extra = pool
    .filter((f) => !listed.has(lc(f.address)))
    .sort((a, b) => Number(!!b.price) - Number(!!a.price))
    .slice(0, MAX_FOUND)
  const meta = new Map(pool.map((f) => [lc(f.address), f]))
  const knownMeta = new Map(known.map((f) => [lc(f.address), f]))
  const all: { address: `0x${string}`; symbol: string; decimals: number; listed: boolean; custom?: boolean; known?: boolean; f?: FoundToken }[] = [
    ...[...listed.values()].map(({ t, custom: cu, known: kn }) => ({ address: t.address, symbol: t.symbol, decimals: t.decimals, listed: true, custom: cu, known: kn, f: meta.get(lc(t.address)) ?? (kn ? knownMeta.get(lc(t.address)) : undefined) })),
    ...extra.map((f) => ({ address: f.address, symbol: f.symbol, decimals: f.decimals, listed: false, f }))
  ]
  const balances = await balancesOf(c, all.map((x) => x.address), owner)
  const out: EvmHolding[] = [{ chainId: chain.id, token: 'native', symbol: chain.native, decimals: 18, amount: native }]
  const held = all.map((x, i) => ({ ...x, amount: balances[i] })).filter((x) => x.amount > 0n)
  // prices by address: the explorer's rate, else DefiLlama for the person's tokens and Routescan finds
  const needPrice = held.filter((x) => x.f?.price === undefined && (x.custom || x.known || !x.listed)).map((x) => x.address)
  const llama = chain.llama && !chain.testnet && needPrice.length ? await llamaTokenPrices(chain.llama, needPrice).catch(() => ({}) as Record<string, number>) : {}
  for (const x of held) {
    const price = x.f?.price ?? llama[lc(x.address)]
    out.push({
      chainId: chain.id,
      token: x.address,
      symbol: x.listed && !x.known ? x.symbol : x.f?.symbol || x.symbol,
      decimals: x.decimals,
      amount: x.amount,
      name: x.f?.name,
      icon: x.f?.icon,
      price,
      // a known token is priced by its address, as a found one
      found: !x.listed || x.known || undefined,
      custom: x.custom || undefined,
      known: x.known || undefined,
      spam: isSpamToken({ symbol: x.f?.symbol ?? x.symbol, name: x.f?.name, priced: price !== undefined, listed: x.listed, reputation: x.f?.reputation }) || undefined
    })
  }
  return out
}

/** balanceOf for many tokens: one multicall, or one call each where Multicall3 is missing. */
async function balancesOf(c: PublicClient, tokens: `0x${string}`[], owner: `0x${string}`): Promise<bigint[]> {
  if (!tokens.length) return []
  const calls = tokens.map((address) => ({ address, abi: erc20Abi, functionName: 'balanceOf' as const, args: [owner] as const }))
  try {
    const res = await c.multicall({ contracts: calls, allowFailure: true, multicallAddress: MULTICALL3 })
    // viem reports a failed aggregate call (no Multicall3 on the chain) as every call failing
    if (res.every((r) => r.status !== 'success')) throw new Error('multicall')
    return res.map((r) => (r.status === 'success' && typeof r.result === 'bigint' ? r.result : 0n))
  } catch {
    return Promise.all(calls.map((call) => c.readContract(call).then((v) => (typeof v === 'bigint' ? v : 0n), () => 0n)))
  }
}
