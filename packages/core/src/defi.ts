// What the DeFi tab draws, the same in the extension and on Android: one section per protocol (logo, name, total,
// its positions), and for each position what was put in, what it earned in dollars and percent, and for how long.
// Numbers come from the positions as they are (shown.ts); a number nobody worked out is shown as «—», never guessed.
// A protocol's block opens its screen, a position opens its own: both are drawn from the list already on screen.
import { EVM_CHAINS } from './evm/chains'
import type { ShownPosition } from './positions/shown'

export interface ProtocolSection {
  id: string
  name: string
  logo?: string
  url?: string
  /** net value: deposits minus debt */
  usd: number
  /** sum over the positions whose earnings are known; undefined when none is */
  earned?: number
  chains: string[]
  positions: ShownPosition[]
}

/** Positions grouped by protocol: the largest protocol first, inside it the largest position first, debt last. */
export function defiSections(positions: ShownPosition[]): ProtocolSection[] {
  const map = new Map<string, ProtocolSection>()
  for (const p of positions) {
    const id = p.protocol.id || p.protocol.name
    let g = map.get(id)
    if (!g) map.set(id, (g = { id, name: p.protocol.name.replace(/ Spot$/, ''), logo: p.protocol.logo, url: p.protocol.url, usd: 0, chains: [], positions: [] }))
    if (!g.logo && p.protocol.logo) g.logo = p.protocol.logo
    if (!g.url && p.protocol.url) g.url = p.protocol.url
    if (!g.chains.includes(p.chain)) g.chains.push(p.chain)
    g.usd += p.usd
    if (p.earned !== undefined && Number.isFinite(p.earned)) g.earned = (g.earned ?? 0) + p.earned
    g.positions.push(p)
  }
  for (const g of map.values()) g.positions.sort((a, b) => Number(a.usd < 0) - Number(b.usd < 0) || Math.abs(b.usd) - Math.abs(a.usd))
  return [...map.values()].sort((a, b) => b.usd - a.usd || a.name.localeCompare(b.name))
}

export interface PositionNumbers {
  /** what was put in, in dollars (from the history or the protocol) */
  invested?: number
  earned?: number
  /** earned / invested, percent */
  pct?: number
  /** whole days since the first deposit */
  days?: number
}
/** The numbers a position row shows; a missing one stays undefined (drawn «—»). Debt has none. */
export function positionNumbers(p: ShownPosition, now = Date.now()): PositionNumbers {
  if (p.kind === 'borrow' || p.usd < 0) return {}
  const ok = (n?: number) => (n !== undefined && Number.isFinite(n) ? n : undefined)
  const invested = ok(p.invested) !== undefined && p.invested! > 0 ? p.invested : undefined
  const earned = ok(p.earned)
  const pct = earned !== undefined && invested ? (earned / invested) * 100 : undefined
  const days = p.since && p.since * 1000 <= now ? Math.floor((now - p.since * 1000) / 86_400_000) : undefined
  return { invested, earned, pct, days }
}

export const DASH = '—'
/** $1,234 from a thousand up, $12.34 below; a minus sign for debt. */
export function usdText(n: number): string {
  const a = Math.abs(n)
  return (n < 0 ? '−' : '') + (a >= 1000 ? `$${Math.round(a).toLocaleString('en-US')}` : `$${a.toFixed(2)}`)
}
/** $5,129.71: the totals, with cents like Home's */
export const usdCents = (n: number) => (n < 0 ? '−' : '') + '$' + Math.abs(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
/** +$12.34 / −$5.00 */
export const signedUsd = (n: number) => (n > 0.004 ? '+' : n < -0.004 ? '−' : '') + usdText(Math.abs(n))
/** +6.6% / −1.2% */
export const signedPct = (n: number) => (Math.abs(n) < 0.05 ? '0%' : `${n > 0 ? '+' : '−'}${Math.abs(n) < 10 ? Math.abs(n).toFixed(1) : Math.round(Math.abs(n))}%`)
/** How long the money has been in: "less than a day", "12 days", "5 months", "2.5 years" */
export function heldText(days?: number): string {
  if (days === undefined) return DASH
  if (days < 1) return 'less than a day'
  if (days < 60) return `${days} ${days === 1 ? 'day' : 'days'}`
  if (days < 730) return `${Math.round(days / 30.44)} months`
  return `${(days / 365.25).toFixed(1).replace(/\.0$/, '')} years`
}
/** The tone of an earned number: 'pos', 'neg' or 'flat' (the apps map it to their colours). */
export const earnedTone = (n?: number) => (n === undefined || Math.abs(n) < 0.005 ? 'flat' : n > 0 ? 'pos' : 'neg')

const KIND: Record<string, string> = { supply: 'Deposit', borrow: 'Debt', lp: 'Liquidity pool', stake: 'Staking', vault: 'Vault', locked: 'Locked', reward: 'Rewards', perp: 'Perp', loop: 'Loop', yield: 'Yield token', other: 'Other' }
export const kindText = (k: string) => KIND[k] || k
/** The row's title: the provider's label, else the tokens. */
export const positionTitle = (p: ShownPosition) => p.label || p.tokens.map((t) => t.symbol).join(' / ') || p.protocol.name

/* ---------- the protocol and position screens: built from the list already loaded, no requests ---------- */
/** 1,234 / 12.5 / 0.0123: a token amount for a row */
export const amountText = (a: number) => (a >= 1000 ? Math.round(a).toLocaleString('en-US') : a >= 1 ? a.toFixed(2).replace(/\.?0+$/, '') : a.toPrecision(3).replace(/\.?0+$/, ''))
/** "7.7% a year", or undefined without a rate */
export const apyText = (apy?: number) => (apy !== undefined && Number.isFinite(apy) && apy !== 0 ? `${(apy * 100).toFixed(1)}% a year` : undefined)
/** "since Nov 9, 2026": the first deposit's day */
export const sinceText = (since?: number) => (since ? 'since ' + new Date(since * 1000).toLocaleDateString('en-US', { day: 'numeric', month: 'short', year: 'numeric' }) : undefined)
/** The network names the DeFi tab shows (positions use network keys: solana, ethereum, arbitrum…) */
export const CHAIN_NAMES: Record<string, string> = Object.fromEntries([['solana', 'Solana'], ['hyperliquid', 'Hyperliquid'], ...EVM_CHAINS.filter((c) => !c.testnet).map((c) => [c.key, c.name])])
export const chainName = (key: string) => CHAIN_NAMES[key] || key

/** The wallet token the position is (its receipt, share or yield token): its network and address. */
export function receiptOf(p: ShownPosition): { chain: string; address: string } | undefined {
  if (!p.held) return undefined
  const i = p.held.indexOf('|')
  const address = p.held.slice(i + 1)
  return i > 0 && address && address !== 'native' ? { chain: p.held.slice(0, i), address } : undefined
}
/** A token's page on its network's explorer (the wallet's own holding of it, when `owner` is given). */
export function tokenExplorer(chain: string, address: string, owner?: string): string | undefined {
  if (chain === 'solana') return `https://solscan.io/token/${address}`
  const c = EVM_CHAINS.find((x) => x.key === chain && !x.testnet)
  if (!c?.explorer || !/^0x[0-9a-fA-F]{40}$/.test(address)) return undefined
  return `${c.explorer}/token/${address}${owner && /^0x[0-9a-fA-F]{40}$/.test(owner) ? `?a=${owner}` : ''}`
}
/** The protocol's site: https only, else nothing (the link opens in the wallet's browser). */
export const siteOf = (url?: string) => (url && /^https:\/\/[^\s/@]+(\/\S*)?$/i.test(url) ? url : undefined)
/** «app.loopscale.com» */
export const hostText = (url: string) => url.replace(/^https:\/\//i, '').replace(/^www\./i, '').replace(/[/?#].*$/, '')

/** A protocol's totals for its screen: value, what was put in and earned over the positions where both are known. */
export function protocolNumbers(g: ProtocolSection, now = Date.now()): { usd: number; earned?: number; invested?: number; pct?: number; since?: number } {
  let invested = 0
  let earned = 0
  let n = 0
  let since: number | undefined
  for (const p of g.positions) {
    const x = positionNumbers(p, now)
    if (p.since && p.kind !== 'borrow' && (!since || p.since < since)) since = p.since
    if (x.invested === undefined || x.earned === undefined) continue
    invested += x.invested
    earned += x.earned
    n++
  }
  return { usd: g.usd, earned: g.earned, invested: n ? invested : undefined, pct: n && invested > 0 ? (earned / invested) * 100 : undefined, since }
}
/** The section a position belongs to (its protocol screen). */
export const sectionOf = (sections: ProtocolSection[], p: ShownPosition) => sections.find((g) => g.positions.some((x) => (x.key || x.id) === (p.key || p.id)))
/** A position of the list by its key (the screens keep the key, so they show the newest numbers). */
export const positionByKey = (list: ShownPosition[], key: string) => list.find((x) => (x.key || x.id) === key)
