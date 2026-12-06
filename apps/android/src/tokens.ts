// Tokens on Android: tokens added by address (kept in AsyncStorage), the EVM holdings with them, and the spam flag
// for EVM and Solana coins. wallet.ts hooks these into its balance list.
import AsyncStorage from '@react-native-async-storage/async-storage'
import { evmChain, evmHoldings, isSpamToken, knownOn, lastShown, readTokenMeta, rememberToken, setCustomTokens, type EvmChain, type EvmHolding, type EvmToken, type KnownTokens, type ShownRow } from '@qwallet/core'
import type { Received } from '@qwallet/core/evm/swapflow'

const KEY = 'qwallet.customTokens'
export type TokenMap = Record<number, EvmToken[]>
let cache: TokenMap | null = null

export async function customTokenMap(): Promise<TokenMap> {
  if (cache) return cache
  const raw = await AsyncStorage.getItem(KEY).catch(() => null)
  try {
    cache = raw ? (JSON.parse(raw) as TokenMap) : {}
  } catch {
    cache = {}
  }
  setCustomTokens(cache)
  return cache
}
async function save(map: TokenMap) {
  cache = map
  setCustomTokens(map)
  await AsyncStorage.setItem(KEY, JSON.stringify(map))
}

/** «Add token by address»: the contract must answer as an ERC-20 token in that network. */
export async function addCustomToken(chainId: number, address: string) {
  const chain = evmChain(chainId)
  if (!chain) throw new Error('Unknown network')
  const t = await readTokenMeta(chainId, address)
  const map = { ...(await customTokenMap()) }
  const list = map[chainId] || []
  const same = (x: EvmToken) => x.address.toLowerCase() === t.address.toLowerCase()
  if (list.some(same) || chain.tokens.some(same)) throw new Error('This token is already in the list')
  map[chainId] = [...list, { address: t.address, symbol: t.symbol, decimals: t.decimals }]
  await save(map)
  return t
}
export async function removeCustomToken(chainId: number, address: string) {
  const map = { ...(await customTokenMap()) }
  map[chainId] = (map[chainId] || []).filter((x) => x.address.toLowerCase() !== address.toLowerCase())
  await save(map)
}

/* ---------------- tokens bought through the wallet's own swaps and bridges ---------------- */
const KNOWN = 'qwallet.knownTokens'
let known: KnownTokens | null = null
async function knownMap(): Promise<KnownTokens> {
  if (known) return known
  const raw = await AsyncStorage.getItem(KNOWN).catch(() => null)
  try {
    known = raw ? (JSON.parse(raw) as KnownTokens) : {}
  } catch {
    known = {}
  }
  return known
}
/** A swap or bridge was signed: the token it brings is read on that network from now on. */
export async function rememberReceived(r: Received | undefined) {
  if (!r) return
  const before = await knownMap()
  const next = rememberToken(before, r.owner, r.token)
  if (next === before) return
  known = next
  await AsyncStorage.setItem(KNOWN, JSON.stringify(next)).catch(() => undefined)
}

/**
 * The wallet's coins on one EVM chain: built-in, found by the explorer, added by the person, bought through the
 * wallet's swaps, and the ones the last list showed there (read again even when the explorer does not answer).
 */
export async function holdingsFor(chain: EvmChain, owner: `0x${string}`, last: ShownRow[] = []): Promise<EvmHolding[]> {
  await customTokenMap()
  return evmHoldings(chain, owner, lastShown(chain.id, last), knownOn(await knownMap(), owner, chain.id))
}
/** Logo, spam flag and a price by contract address; found and added tokens never get a price by their symbol. */
export function evmAssetFields(b: EvmHolding, ui: string): { name?: string; icon?: string; spam?: boolean; byAddress?: boolean; usd?: number } {
  return { name: b.name, icon: b.icon, spam: b.spam, byAddress: b.found || b.custom ? true : undefined, usd: b.price !== undefined ? Number(ui) * b.price : undefined }
}
/** Solana: hidden when Jupiter does not verify it, it has no price and its name or symbol is an advert. */
export const solSpam = (mint: string, m?: { symbol?: string; name?: string; usd?: number; verified?: boolean }) =>
  mint !== 'SOL' && !!m && isSpamToken({ symbol: m.symbol, name: m.name, priced: !!m.usd, verified: m.verified }) ? true : undefined
