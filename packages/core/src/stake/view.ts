// Staking outside Solana (Lido on Ethereum, delegation on BNB Chain, Tron Stake 2.0, a TON pool), as both apps show
// it: one screen per network with the positions, their actions and the forms, and the plan of one operation, ready for
// the usual preview. Everything here crosses the extension's message channel, so amounts are decimal strings.
// Native SOL staking keeps its own code (sol/stake.ts) and screen; it is listed here only for the hub.
// type imports only: the popup loads this file, and the chain code stays out of its bundle
import type { WalletKind, WatchNetwork } from '../accounts'
import type { EvmAnalysis, EvmTx } from '../evm/ops'
import type { Flag } from '../sol/analyze'
import type { TonPrepared } from '../ton/wallet'
import type { TronStakePrepared } from '../tron/stake'

export type StakeNet = 'sol' | 'eth' | 'bnb' | 'trx' | 'ton'
/** The networks this module handles (SOL has its own). */
export type NetStake = Exclude<StakeNet, 'sol'>
export const STAKE_NETS: StakeNet[] = ['sol', 'eth', 'bnb', 'trx', 'ton']
export type StakeFamily = 'solana' | 'evm' | 'tron' | 'ton'

export interface StakeNetInfo {
  family: StakeFamily
  /** the coin that is staked, by network mode */
  symbol: (mainnet: boolean) => string
  decimals: number
  title: string
  /** one line for the hub: how the staking works */
  how: string
}
export const STAKE_NET_INFO: Record<StakeNet, StakeNetInfo> = {
  sol: { family: 'solana', symbol: () => 'SOL', decimals: 9, title: 'SOL staking', how: 'Native staking with a validator' },
  eth: { family: 'evm', symbol: () => 'ETH', decimals: 18, title: 'ETH staking', how: 'Lido: ETH to stETH, rewards every day' },
  bnb: { family: 'evm', symbol: (m) => (m ? 'BNB' : 'tBNB'), decimals: 18, title: 'BNB staking', how: 'Delegation to a BNB Chain validator' },
  trx: { family: 'tron', symbol: () => 'TRX', decimals: 6, title: 'TRX staking', how: 'Stake 2.0: freeze and votes for an SR' },
  ton: { family: 'ton', symbol: () => 'TON', decimals: 9, title: 'TON staking', how: 'Tonstakers: TON to tsTON' }
}
/** EVM chain of a network in this mode; undefined when the protocol has no deployment there. */
export function stakeChainId(net: StakeNet, mainnet: boolean): number | undefined {
  if (net === 'eth') return mainnet ? 1 : undefined
  if (net === 'bnb') return mainnet ? 56 : 97
  return undefined
}

/** What the hub needs to know about the active wallet. */
export interface StakeWallet {
  kind?: WalletKind
  network?: WatchNetwork
  sol?: string
  evm?: string
  tron?: string
  ton?: string
}
const addressOf = (w: StakeWallet, f: StakeFamily) => (f === 'solana' ? w.sol : f === 'evm' ? w.evm : f === 'tron' ? w.tron : w.ton)
/**
 * Networks the wallet has an address in, and whether it may sign there: a phrase wallet everywhere, an imported key in
 * its own family, a watched address nowhere (its positions are shown, without buttons).
 */
export function stakeNetsOf(w: StakeWallet): { net: StakeNet; canSign: boolean }[] {
  // the rule of signRefusal (accounts.ts), without loading it
  const can = (f: StakeFamily) => !w.kind || w.kind === 'seed' || (w.kind === 'imported' && w.network === f)
  return STAKE_NETS.filter((n) => !!addressOf(w, STAKE_NET_INFO[n].family)).map((net) => ({ net, canSign: can(STAKE_NET_INFO[net].family) }))
}
/** The staking a coin on the token screen leads to: the native coin of each network, and the staked tokens. */
export function stakeNetOfAsset(a: { chain: string; chainId?: number; id: string; symbol?: string }, mainnet: boolean): StakeNet | undefined {
  if (a.chain === 'solana') return a.id === 'SOL' ? 'sol' : undefined
  if (a.chain === 'tron') return a.id === 'TRX' ? 'trx' : undefined
  if (a.chain === 'ton') return a.id === 'TON' || a.symbol === 'tsTON' ? 'ton' : undefined
  if (a.chain !== 'evm') return undefined
  if (a.chainId === stakeChainId('bnb', mainnet) && a.id === 'native') return 'bnb'
  if (mainnet && a.chainId === 1 && (a.id === 'native' || a.symbol === 'stETH')) return 'eth'
  return undefined
}

/* ---------------- what a network screen shows ---------------- */
export type Tone = 'pos' | 'warn' | 'dim'
/** Icons both apps have. */
export type StakeIcon = 'x' | 'receive' | 'plus' | 'check' | 'refresh' | 'swap'
export interface StakeAmountAsk {
  title: string
  button: string
  symbol: string
  decimals: number
  /** UI units */
  max: string
  min?: string
  hints: string[]
}
/** A button under a position: an operation, sometimes after asking an amount. */
export interface StakeActionView {
  op: string
  label: string
  icon: StakeIcon
  args: Record<string, string>
  amount?: StakeAmountAsk
}
export interface StakePositionView {
  id: string
  title: string
  meta?: string
  state?: { text: string; tone: Tone }
  /** "1.2345 stETH" */
  value: string
  image?: string
  actions: StakeActionView[]
  /** lines shown when the row is open */
  hints: string[]
  link?: string
}
export interface StakeChoice {
  key: string
  label: string
  value: string
  options: { value: string; label: string; hint?: string }[]
}
/** The form behind the footer button: an amount, and a validator or a choice where the network needs one. */
export interface StakeFormView {
  op: string
  title: string
  button: string
  symbol: string
  decimals: number
  /** UI units: everything minus what the fees need */
  max?: string
  min?: string
  balance?: string
  /** a validator from stakeValidators is part of the request (args.validator) */
  validators?: boolean
  /** what the network calls them, for the form and the list ("SR" in Tron); default "Validator" */
  validatorLabel?: string
  choice?: StakeChoice
  hints: string[]
  /** no amount: the form only picks a validator (TRX votes) */
  noAmount?: boolean
}
export interface ValidatorView {
  id: string
  name: string
  image?: string
  /** percent of the rewards the validator keeps */
  commission?: number
  /** yearly yield as a fraction, an estimate */
  apr?: number
  /** "1 234 567 BNB" */
  stake?: string
  meta?: string
  /** the default choice */
  pick?: boolean
}
export interface StakeView {
  net: NetStake
  symbol: string
  title: string
  /** total in the network's coin, UI units */
  staked: string
  /** the line under the total: protocol and yield */
  sub?: string
  positions: StakePositionView[]
  notes: { level: 'info' | 'warn' | 'block'; message: string }[]
  forms: StakeFormView[]
  /** no deployment on this test network: the screen says so and offers nothing */
  mainnetOnly?: boolean
  empty: string
  /** the wallet on the network's explorer */
  explorer?: string
}

/* ---------------- one operation ---------------- */
export interface StakeRequest {
  net: NetStake
  op: string
  args: Record<string, string>
}
export type StakeSign = { family: 'evm'; tx: EvmTx; analysis: EvmAnalysis } | { family: 'tron'; prepared: TronStakePrepared } | { family: 'ton'; prepared: TonPrepared }
export interface NetStakePlan {
  req: StakeRequest
  title: string
  network: string
  testnet: boolean
  family: 'evm' | 'tron' | 'ton'
  chainId?: number
  /** what the wallet gives and gets, signed UI units */
  changes: { symbol: string; amount: string }[]
  fee: string
  flags: Flag[]
  details: { label: string; value: string }[]
  journalTitle: string
  /** the coin for the history's logo */
  symbol: string
  /** missing when the operation is blocked: there is nothing to sign */
  sign?: StakeSign
  /** the operation that follows once this one is in a block (an approval before a withdrawal, votes after a freeze) */
  next?: StakeRequest
  step?: { n: number; of: number }
  expiresAt: number
  /** what leaves the wallet, for the extension's limits ('tron:TRX', 'ton:TON'); EVM limits read the simulation */
  spend?: { key: string; amount: bigint }
}

/* ---------------- shared helpers ---------------- */
export interface StakeCache {
  get(key: string): Promise<string | null>
  set(key: string, value: string): Promise<void>
}
export interface StakeCtx {
  mainnet: boolean
  evm?: `0x${string}`
  tron?: string
  ton?: string
  /** TON public key: an exact fee for a wallet's first, deploying message */
  tonPub?: Uint8Array
  tronKey?: string
  tonKey?: string
  /** where yields and validator lists are kept between runs (chrome.storage.local, AsyncStorage) */
  cache?: StakeCache
}

const mem = new Map<string, { at: number; v: unknown }>()
/** A value kept in memory and in the app's storage for `ttl` ms; a failed refresh falls back to the stored one. */
export async function cachedJson<T>(ctx: StakeCtx, key: string, ttl: number, load: () => Promise<T>): Promise<T> {
  const hit = mem.get(key)
  if (hit && Date.now() - hit.at < ttl) return hit.v as T
  let stored: { at: number; v: T } | null = null
  try {
    const raw = await ctx.cache?.get('stake:' + key)
    stored = raw ? JSON.parse(raw) : null
  } catch {
    stored = null
  }
  if (stored && Date.now() - stored.at < ttl) {
    mem.set(key, stored)
    return stored.v
  }
  try {
    const v = await load()
    const row = { at: Date.now(), v }
    mem.set(key, row)
    await ctx.cache?.set('stake:' + key, JSON.stringify(row)).catch(() => undefined)
    return v
  } catch (e) {
    if (stored) return stored.v
    throw e
  }
}
/** Forgets cached values whose key starts with `prefix` (after an operation lands). */
export const dropCached = (prefix: string) => [...mem.keys()].filter((k) => k.startsWith(prefix)).forEach((k) => mem.delete(k))

/** Trims a UI amount to 6 decimals (never rounds up). */
export const trimAmount = (ui: string) => (ui.includes('.') ? ui.replace(/(\.\d{0,6})\d*$/, '$1').replace(/0+$/, '').replace(/\.$/, '') : ui)
export const shortAddr = (a: string) => (a.length > 12 ? `${a.slice(0, 6)}…${a.slice(-4)}` : a)
export const pct = (x: number) => `${(x * 100).toFixed(x < 0.1 ? 2 : 1).replace(/\.?0+$/, '')}%`
export const levelOfFlags = (flags: { level: string }[]): 'ok' | 'warn' | 'block' => (flags.some((f) => f.level === 'block') ? 'block' : flags.some((f) => f.level === 'warn') ? 'warn' : 'ok')
/** "November 21 at 02:05 PM" in the person's time zone. */
export const whenText = (ms: number) => new Date(ms).toLocaleString('en-US', { day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' })
/** "in 6 d 4 h" / "in 3 h" / "in 12 min" until `ms`. */
export function untilText(ms: number, now = Date.now()) {
  const s = Math.max(0, Math.round((ms - now) / 1000))
  const d = Math.floor(s / 86400)
  const h = Math.floor((s % 86400) / 3600)
  const m = Math.max(1, Math.floor((s % 3600) / 60))
  return d ? `in ${d} d${h ? ` ${h} h` : ''}` : h ? `in ${h} h` : `in ${m} min`
}
