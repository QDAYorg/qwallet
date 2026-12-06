// A stablecoin card the person already has (KAST, Gnosis Pay, or any other provider), topped up from the wallet. The
// wallet keeps only what the card's own app shows: its name, the last 4 digits for display, and the deposit address
// for each network and coin. Never the card number, its CVV or the provider login. KAST and most others are
// custodial: their balance is not readable, so the wallet shows what it sent itself and whether that arrived
// on-chain. Gnosis Pay spends from the person's own Safe on Gnosis Chain: its balance is the Safe's token balance.
//
// The one place money may go to an address that is not the wallet's own through LI.FI is a CardRecipient: an object
// only cardRecipient() makes, from a deposit address saved on the card. swapRequest (evm/swapflow.ts) refuses any
// other receiver, so a typed or forged address never reaches a swap or a bridge.
import { isAddress } from 'viem'
import { b58 } from './bytes'
import { EVM_CHAINS } from './evm/chains'
import { canSwapFrom, LIFI_SOLANA } from './evm/swapTokens'
import { isTonAddress } from './ton/wallet'
import { isTronAddress } from './tron/address'

/* ---------------- networks, coins, providers ---------------- */
export type CardNet = 'solana' | 'ethereum' | 'arbitrum' | 'base' | 'optimism' | 'polygon' | 'bsc' | 'avalanche' | 'gnosis' | 'tron' | 'ton'
/** USDC.e, EURe and GBPe: the three coins a Gnosis Pay card spends, on Gnosis Chain only */
export type CardCoin = 'USDC' | 'USDT' | 'USDC.e' | 'EURe' | 'GBPe'
export type CardFamily = 'solana' | 'evm' | 'tron' | 'ton'
export interface CardNetInfo {
  key: CardNet
  name: string
  family: CardFamily
  chainId?: number
  /** logo name in the apps' logo set */
  logo: string
}
export const CARD_NETS: CardNetInfo[] = [
  { key: 'solana', name: 'Solana', family: 'solana', logo: 'solana' },
  { key: 'ethereum', name: 'Ethereum', family: 'evm', chainId: 1, logo: 'ethereum' },
  { key: 'arbitrum', name: 'Arbitrum', family: 'evm', chainId: 42161, logo: 'arbitrum' },
  { key: 'base', name: 'Base', family: 'evm', chainId: 8453, logo: 'base' },
  { key: 'optimism', name: 'Optimism', family: 'evm', chainId: 10, logo: 'optimism' },
  { key: 'polygon', name: 'Polygon', family: 'evm', chainId: 137, logo: 'polygon' },
  { key: 'bsc', name: 'BNB Chain', family: 'evm', chainId: 56, logo: 'bnb' },
  { key: 'avalanche', name: 'Avalanche', family: 'evm', chainId: 43114, logo: 'avalanche' },
  { key: 'gnosis', name: 'Gnosis', family: 'evm', chainId: 100, logo: 'gnosis' },
  { key: 'tron', name: 'Tron', family: 'tron', logo: 'tron' },
  { key: 'ton', name: 'TON', family: 'ton', logo: 'ton' }
]
export const cardNet = (k: CardNet): CardNetInfo => CARD_NETS.find((n) => n.key === k)!
const ALL: CardCoin[] = ['USDC', 'USDT']
/** The money a coin is: dollars, euros or pounds (a top-up is asked in dollars and converted at the coin's price). */
export const coinCurrency = (c: CardCoin): 'USD' | 'EUR' | 'GBP' => (c === 'EURe' ? 'EUR' : c === 'GBPe' ? 'GBP' : 'USD')
export const currencySign = (c: CardCoin) => ({ USD: '$', EUR: '€', GBP: '£' })[coinCurrency(c)]

export type ProviderId = 'kast' | 'gnosispay' | 'other'
export interface CardProvider {
  id: ProviderId
  name: string
  /** coins each network takes; a provider without a list takes USDC and USDT on every network the wallet knows */
  accepts: Partial<Record<CardNet, CardCoin[]>>
  /** the smallest top-up the provider credits, dollars after network fees */
  minUsd?: number
  /** where "Open …" goes: the provider's site (no confirmed app link or personal dashboard URL) */
  site?: string
  /** Android package of the provider's app (its Google Play page) */
  androidPackage?: string
  /** the card spends from the person's own account on-chain: its balance and history are readable (Gnosis Pay) */
  ownAccount?: boolean
  /** one deposit address only: the account itself, in its one currency (Gnosis Pay) */
  single?: boolean
  /** the day the provider stops the card (ms) */
  closes?: number
  /** where the deposit address is in the provider's app */
  where: string
  notes: string[]
}
/**
 * KAST (kast.xyz), from its help center (concierge.kast.xyz, «What Tokens and Blockchains Does KAST Support?»,
 * September 2026), the stablecoins of the networks this wallet can send from. KAST also takes PYUSD and RLUSD on
 * Ethereum, PYUSD on Solana and networks the wallet does not have (Sonic, Stellar, XRPL): not offered here.
 * A deposit under $1 after network fees may not be credited; KAST takes no deposit fee; it shows within minutes.
 */
export const KAST: CardProvider = {
  id: 'kast',
  name: 'KAST',
  accepts: { solana: ['USDC', 'USDT'], ethereum: ['USDC', 'USDT'], arbitrum: ['USDC', 'USDT'], base: ['USDC'], optimism: ['USDC'], polygon: ['USDC', 'USDT'], bsc: ['USDT'], avalanche: ['USDC', 'USDT'], tron: ['USDT'], ton: ['USDT'] },
  minUsd: 1,
  site: 'https://www.kast.xyz',
  androidPackage: 'com.kastfinance.app',
  where: 'KAST: Receive, then Stablecoin',
  notes: ['KAST may not credit less than $1 after the network fee', 'KAST charges no top-up fee, only the network takes its own', 'The funds usually show up in KAST within a few minutes', 'Another coin or network may be lost: get the address in the KAST app for each coin and network']
}
/**
 * Gnosis Pay (gnosispay.com): a Visa card that spends from the person's own Safe on Gnosis Chain (chain id 100). From
 * docs.gnosispay.com (concepts/safe/tokens-and-chains-supported, concepts/accounts/account) and the help center
 * (help.gnosispay.com, November 2026): each account spends one token, EURe for a euro card, GBPe for a pound card,
 * USDC.e (Circle's bridged USDC) for a dollar card; the address to send it to is the Safe the app shows under «Add
 * funds». After the June 2026 security incident every account moved to a new Safe: old ones must not get money. The
 * card and app.gnosispay.com stop on 20 December 2026; the money stays in the Safe (withdrawals at
 * app.gnosispay.com/withdraw) and euro accounts move to Rebind. The Safe's on-chain balance can be above what the
 * app lets the card spend: a new deposit waits for Gnosis Pay's checks, and card payments settle on-chain in batches.
 */
export const GNOSIS_PAY: CardProvider = {
  id: 'gnosispay',
  name: 'Gnosis Pay',
  accepts: { gnosis: ['EURe', 'GBPe', 'USDC.e'] },
  site: 'https://app.gnosispay.com',
  ownAccount: true,
  single: true,
  closes: Date.UTC(2026, 11, 20),
  where: 'Gnosis Pay: Add funds',
  notes: [
    'The card spends only the account currency: EURe, GBPe or USDC.e on Gnosis. It will not spend any other coin',
    'After the June 2026 incident everyone has a new Safe: get the address in the app now and do not send to the old Safe',
    'Gnosis Pay closes the card on December 20, 2026. The funds in the Safe stay yours, and you can withdraw them at app.gnosispay.com/withdraw. Euro accounts move to Rebind',
    'Gnosis Pay checks a new top-up first: it may not show up in the app right away'
  ]
}
export const OTHER: CardProvider = {
  id: 'other',
  name: 'Other card',
  accepts: Object.fromEntries(CARD_NETS.filter((n) => n.key !== 'gnosis').map((n) => [n.key, ALL])),
  where: 'From the card app',
  notes: ['Check in the card app which coins and networks it accepts: anything else may be lost']
}
export const providerOf = (id: string): CardProvider => (id === 'kast' ? KAST : id === 'gnosispay' ? GNOSIS_PAY : OTHER)
export const accepts = (p: CardProvider, net: CardNet): CardCoin[] => p.accepts[net] || []

/* ---------------- the saved card ---------------- */
export interface CardDeposit {
  net: CardNet
  coin: CardCoin
  address: string
  /** when this address was saved (ms); older cards have only the card's `added` */
  saved?: number
  /** the last "Check" of this address (cardcheck.ts): when, and its verdict in short */
  check?: { at: number; tone: 'pos' | 'wait' | 'warn' | 'neg'; title: string }
}
export interface Card {
  id: string
  provider: ProviderId
  /** the provider's name for "Other card" */
  providerName?: string
  name: string
  /** display only */
  last4?: string
  deposits: CardDeposit[]
  added: number
}
export const cardLabel = (c: Pick<Card, 'provider' | 'providerName'>) => (c.provider === 'kast' ? 'KAST' : c.provider === 'gnosispay' ? 'Gnosis Pay' : c.providerName?.trim() || 'card')

/** The token a deposit takes, as the wallet's assets name it ('solana' mint, EVM contract, Tron contract, TON jetton master). */
export interface CardToken {
  chain: CardFamily
  chainId?: number
  id: string
  symbol: CardCoin
  decimals: number
}
const SOL_MINTS: Partial<Record<CardCoin, string>> = { USDC: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v', USDT: 'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB' }
const TRON_USDT = 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t'
const TON_USDT = 'EQCxE6mUtQJKFnGfaROTKOt1lZbDiiX1kCixRv7Nw2Id_sDs'
export function cardToken(net: CardNet, coin: CardCoin): CardToken | null {
  const n = cardNet(net)
  if (n.family === 'solana') return SOL_MINTS[coin] ? { chain: 'solana', id: SOL_MINTS[coin]!, symbol: coin, decimals: 6 } : null
  if (n.family === 'tron') return coin === 'USDT' ? { chain: 'tron', id: TRON_USDT, symbol: coin, decimals: 6 } : null
  if (n.family === 'ton') return coin === 'USDT' ? { chain: 'ton', id: TON_USDT, symbol: coin, decimals: 6 } : null
  const t = EVM_CHAINS.find((c) => c.id === n.chainId)?.tokens.find((x) => x.symbol === coin)
  return t ? { chain: 'evm', chainId: n.chainId, id: t.address, symbol: coin, decimals: t.decimals } : null
}

/* ---------------- address format ---------------- */
/** Why an address cannot be a deposit address on this network, or null when its format is right. */
export function depositProblem(net: CardNet, raw: string): string | null {
  const a = raw.trim()
  if (!a) return 'Paste the address'
  if (/\s/.test(a)) return 'The address contains a space or a line break'
  const f = cardNet(net).family
  if (f === 'evm') {
    if (!/^0x[0-9a-fA-F]{40}$/.test(a)) return 'EVM address: 0x followed by 40 characters'
    if (/^0x0{40}$/i.test(a)) return 'This is the zero address'
    // mixed case is a checksum: one wrong letter shows up here
    if (!isAddress(a, { strict: true })) return 'The address checksum does not match: copy it again'
    return null
  }
  if (f === 'solana') {
    if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(a)) return 'Solana address: 32 to 44 base58 characters'
    try {
      if (b58.decode(a).length !== 32) return 'A Solana address must be 32 bytes'
    } catch {
      return 'The Solana address cannot be read'
    }
    return null
  }
  if (f === 'tron') return isTronAddress(a) ? null : 'Tron address: T followed by 33 characters, with a valid checksum'
  return isTonAddress(a) ? null : 'TON address: UQ… or EQ… (48 characters) or 0:…'
}
const same = (f: CardFamily, a: string, b: string) => (f === 'evm' ? a.toLowerCase() === b.toLowerCase() : a === b)
export const sameDeposit = (x: CardDeposit, y: CardDeposit) => x.net === y.net && x.coin === y.coin && same(cardNet(x.net).family, x.address.trim(), y.address.trim())

/** What changes when a card's deposit addresses are saved: the person sees old → new before the fingerprint. */
export interface DepositChange {
  net: CardNet
  coin: CardCoin
  old?: string
  new?: string
}
export function depositChanges(before: CardDeposit[], after: CardDeposit[]): DepositChange[] {
  const key = (d: { net: string; coin: string }) => d.net + ':' + d.coin
  const keys = [...new Set([...before, ...after].map(key))]
  const out: DepositChange[] = []
  for (const k of keys) {
    const o = before.find((d) => key(d) === k)
    const n = after.find((d) => key(d) === k)
    if (o && n && sameDeposit(o, n)) continue
    const [net, coin] = k.split(':') as [CardNet, CardCoin]
    out.push({ net, coin, old: o?.address, new: n?.address })
  }
  return out
}
/** The card's form, checked: a name, 4 digits or none, and every deposit valid, on a network and coin the provider takes, one per pair. */
export function cardProblem(c: Pick<Card, 'name' | 'last4' | 'deposits' | 'provider'>): string | null {
  if (!c.name.trim()) return 'Give the card a name'
  if (c.last4 && !/^\d{4}$/.test(c.last4)) return 'Last 4 digits: exactly 4 digits, or leave it empty'
  if (!c.deposits.length) return c.provider === 'gnosispay' ? 'Paste the address of your Safe' : 'Add at least one deposit address'
  const p = providerOf(c.provider)
  if (p.single && c.deposits.length > 1) return `${p.name} has one account: one Safe address in one currency`
  const seen = new Set<string>()
  for (const d of c.deposits) {
    const n = cardNet(d.net)
    if (!accepts(p, d.net).includes(d.coin) || !cardToken(d.net, d.coin)) return `${p.name} does not accept ${d.coin} on ${n.name}`
    const bad = depositProblem(d.net, d.address)
    if (bad) return `${d.coin} on ${n.name}: ${bad}`
    if (seen.has(d.net + d.coin)) return `Two addresses for ${d.coin} on ${n.name}: keep one`
    seen.add(d.net + d.coin)
  }
  return null
}

/* ---------------- the narrow recipient ---------------- */
/** A saved deposit address of a card, made only by cardRecipient(): the one receiver LI.FI may send to besides the wallet. */
export interface CardRecipient {
  readonly cardId: string
  readonly cardName: string
  /** «KAST» or the provider's name */
  readonly provider: string
  readonly net: CardNet
  readonly coin: CardCoin
  readonly address: string
  /** "KAST card" */
  readonly label: string
}
const ISSUED = new WeakSet<object>()
/**
 * The receiver for a top-up of `card` through `deposit`. Throws unless the deposit is one of the card's own saved
 * addresses, with a valid format, on a network and coin the provider takes.
 */
export function cardRecipient(card: Card, deposit: Pick<CardDeposit, 'net' | 'coin'>): CardRecipient {
  const d = card.deposits.find((x) => x.net === deposit.net && x.coin === deposit.coin)
  if (!d) throw new Error('The card has no address for this coin and network')
  const bad = depositProblem(d.net, d.address)
  if (bad) throw new Error('The card address is not valid: ' + bad)
  if (!accepts(providerOf(card.provider), d.net).includes(d.coin) || !cardToken(d.net, d.coin)) throw new Error('The card does not accept this coin on this network')
  const provider = cardLabel(card)
  const r: CardRecipient = Object.freeze({ cardId: card.id, cardName: card.name, provider, net: d.net, coin: d.coin, address: d.address.trim(), label: `${provider} card` })
  ISSUED.add(r)
  return r
}
/** True only for an object cardRecipient() made. */
export const isCardRecipient = (x: unknown): x is CardRecipient => typeof x === 'object' && x !== null && ISSUED.has(x)
/** LI.FI's chain id of a card network, or null for networks LI.FI does not serve here (Tron, TON). */
export function cardLifiChain(net: CardNet): number | null {
  const n = cardNet(net)
  return n.family === 'solana' ? LIFI_SOLANA : n.family === 'evm' ? n.chainId! : null
}

/* ---------------- route choice ---------------- */
/** A coin of the wallet as the route choice reads it (the apps' Asset fits). */
export interface Holding {
  chain: string
  chainId?: number
  /** 'SOL', 'native', 'TRX', 'TON', or the token address / mint / jetton master */
  id: string
  symbol: string
  decimals: number
  /** base units */
  amount: string
  usd?: number
  ui: string
}
export type RouteKind = 'send' | 'swap' | 'bridge'
export interface CardRoute {
  kind: RouteKind
  from: Holding
  deposit: CardDeposit
  to: CardToken
  /** what leaves the wallet, in the coin's units */
  amount: string
  /** the wallet has its network's own coin for the fee */
  gas: boolean
  /** lower is cheaper: the kind, then the networks' fees */
  cost: number
}
const NATIVE = new Set(['SOL', 'native', 'TRX', 'TON'])
const STABLE = new Set(['USDC', 'USDT', 'USDT0', 'USDC.E', 'USDCE', 'DAI', 'PYUSD'])
/** What the fee of a network costs, roughly, in rank: Ethereum dear, Tron's energy next, the rest cheap. */
const NET_COST: Record<string, number> = { solana: 0, ton: 1, base: 1, arbitrum: 1, optimism: 1, polygon: 1, bsc: 1, avalanche: 1, gnosis: 1, tron: 2, ethereum: 4 }
const KIND_COST: Record<RouteKind, number> = { send: 0, swap: 10, bridge: 20 }
/** Base units kept for the fee when the coin itself is the network's coin. */
const RESERVE: Record<string, bigint> = { SOL: 1_000_000n, native: 10n ** 15n, TRX: 2_000_000n, TON: 50_000_000n }
/** Dollars of `amount` units of a coin worth `price` dollars each: the history of a top-up in euros or pounds. */
export const usdOf = (coin: CardCoin, amount: number, price?: number) => (coinCurrency(coin) === 'USD' ? amount : price ? Math.round(amount * price * 100) / 100 : amount)

export const holdingNet = (h: Pick<Holding, 'chain' | 'chainId'>): CardNet | null => {
  if (h.chain === 'solana' || h.chain === 'tron' || h.chain === 'ton') return h.chain
  if (h.chain === 'evm') return CARD_NETS.find((n) => n.chainId === h.chainId)?.key || null
  return null
}
export const priceOf = (h: Holding): number | undefined => {
  if (h.usd !== undefined && Number(h.ui) > 0) return h.usd / Number(h.ui)
  return STABLE.has(h.symbol.toUpperCase()) ? 1 : undefined
}
/** `usd` in the coin's units, cut to its decimals (rounded up: the top-up should not come out short). */
export function amountFor(h: Holding, usd: number): string | null {
  const p = priceOf(h)
  if (!p || !(usd > 0)) return null
  const dec = Math.min(h.decimals, 8)
  const units = Math.ceil((usd / p) * 10 ** dec)
  const s = String(units).padStart(dec + 1, '0')
  const frac = s.slice(s.length - dec).replace(/0+$/, '')
  return s.slice(0, s.length - dec) + (frac ? '.' + frac : '')
}
const usdUnits = (usd: number, decimals: number) => {
  const dec = Math.min(decimals, 6)
  const s = String(Math.round(usd * 10 ** dec)).padStart(dec + 1, '0')
  const frac = s.slice(s.length - dec).replace(/0+$/, '')
  return s.slice(0, s.length - dec) + (frac ? '.' + frac : '')
}
const toBase = (ui: string, decimals: number) => {
  const [w, f = ''] = ui.split('.')
  return BigInt(w || '0') * 10n ** BigInt(decimals) + BigInt((f + '0'.repeat(decimals)).slice(0, decimals) || '0')
}
const isToken = (h: Holding, t: CardToken) => h.chain === t.chain && (h.chainId ?? undefined) === (t.chainId ?? undefined) && same(t.chain, h.id, t.id)

/**
 * How `from` reaches the card for `usd` dollars, the cheapest way, or why it cannot. A plain send when the coin and
 * network are a saved deposit; else a LI.FI swap on the same EVM network or a bridge (from Solana or an EVM network
 * into Solana or an EVM network) to a coin the card takes, delivered straight to its deposit address. Tron and TON
 * coins only go by a plain send. The coin must cover the amount (and the fee, for a network's own coin).
 */
export function routeFor(card: Card, from: Holding, usd: number, all: Holding[] = [from]): CardRoute | { none: string } {
  const p = providerOf(card.provider)
  const net = holdingNet(from)
  if (!net) return { none: 'This coin cannot be sent to the card' }
  if (!(usd > 0)) return { none: 'Enter an amount' }
  if (p.minUsd && usd < p.minUsd) return { none: `${p.name} credits from $${p.minUsd}` }
  const amount = amountFor(from, usd)
  if (!amount) return { none: `No ${from.symbol} price: cannot work out the amount` }
  const need = toBase(amount, from.decimals) + (NATIVE.has(from.id) ? RESERVE[from.id] || 0n : 0n)
  const enough = BigInt(from.amount) >= need
  let short = !enough
  const nativeHeld = (n: CardNet) => all.some((h) => holdingNet(h) === n && NATIVE.has(h.id) && BigInt(h.amount) > 0n)
  const gas = NATIVE.has(from.id) || nativeHeld(net)
  const routes: CardRoute[] = []
  for (const d of card.deposits) {
    const to = cardToken(d.net, d.coin)
    if (!to || !accepts(p, d.net).includes(d.coin)) continue
    let kind: RouteKind | null = null
    if (isToken(from, to)) kind = 'send'
    else {
      const swapFrom = (from.chain === 'solana' || from.chain === 'evm') && canSwapFrom({ chain: from.chain, chainId: from.chainId })
      const dest = cardLifiChain(d.net)
      if (swapFrom && dest !== null) {
        if (net === d.net) kind = from.chain === 'evm' ? 'swap' : null // Solana to Solana is Jupiter's, to the wallet only
        else if (!(from.chain === 'solana' && dest === LIFI_SOLANA)) kind = 'bridge'
      }
    }
    if (!kind) continue
    // the card's own dollar coin goes as the exact amount: 10 USDC for $10 (EURe and GBPe at their price)
    const sent = kind === 'send' && coinCurrency(d.coin) === 'USD' ? usdUnits(usd, from.decimals) : amount
    if (kind === 'send' ? BigInt(from.amount) < toBase(sent, from.decimals) + (NATIVE.has(from.id) ? RESERVE[from.id] || 0n : 0n) : !enough) {
      short = true
      continue
    }
    if (kind === 'send') short = false
    const cost = KIND_COST[kind] + NET_COST[net] + (kind === 'bridge' ? NET_COST[d.net] : 0) + (gas ? 0 : 100)
    routes.push({ kind, from, deposit: d, to, amount: sent, gas, cost })
  }
  if (!routes.length && short) return { none: `Not enough ${from.symbol}` }
  if (!routes.length) return { none: from.chain === 'solana' ? `${from.symbol} on Solana cannot reach this card in one step: first swap it to ${card.deposits.find((d) => d.net === 'solana')?.coin || 'USDC'} in "Swap" or add an EVM address to the card` : `The card does not accept ${from.symbol} on ${cardNet(net).name}, and the wallet does not swap from here` }
  return routes.sort((a, b) => a.cost - b.cost)[0]
}
/** Every coin that can top the card up with `usd`, cheapest route first: the first one is what the form picks. */
export function cardRoutes(card: Card, holdings: Holding[], usd: number): CardRoute[] {
  const out: CardRoute[] = []
  for (const h of holdings) {
    if (BigInt(h.amount || '0') <= 0n) continue
    const r = routeFor(card, h, usd, holdings)
    if ('kind' in r) out.push(r)
  }
  return out.sort((a, b) => a.cost - b.cost || (b.from.usd || 0) - (a.from.usd || 0))
}

/* ---------------- history ---------------- */
/** What a top-up entry keeps about the card, besides `to` (the deposit address). */
export interface CardRef {
  id: string
  name: string
  provider: string
  net: CardNet
  coin: CardCoin
  /** dollars sent to the card (a swap or a bridge: what the quote said arrives) */
  usd: number
}
export interface CardEntryLike {
  kind: string
  t: number
  status: 'sent' | 'confirmed' | 'failed' | 'expired'
  error?: string
  bridge?: unknown
  dest?: { hash: string }
  card?: CardRef
}
export const cardTitle = (provider: string) => `${provider} card top-up`
/**
 * The status word of a top-up: "in transit" until the transfer to the deposit address is in a block (a bridge: until
 * LI.FI reports the receiving transaction), then "on card". The card's own balance is not readable: this is what
 * the chain shows.
 */
export function cardStatus(j: CardEntryLike): { text: string; tone: 'pos' | 'wait' | 'neg' } {
  if (j.status === 'sent') return { text: 'in transit', tone: 'wait' }
  if (j.status === 'failed') return { text: 'not delivered', tone: 'neg' }
  if (j.status === 'expired') return { text: 'expired', tone: 'neg' }
  if (j.error) return { text: 'check the card', tone: 'neg' } // a bridge that paid out another coin
  if (j.bridge && !j.dest) return { text: 'bridge done', tone: 'pos' }
  return { text: 'on card', tone: 'pos' }
}
/** Dollars of this card's top-ups in the last 30 days: arrived, and still on the way. */
export function cardTotals(journal: CardEntryLike[], cardId: string, now = Date.now()): { arrived: number; onWay: number } {
  let arrived = 0
  let onWay = 0
  for (const j of journal) {
    if (j.kind !== 'card' || j.card?.id !== cardId || now - j.t > 30 * 86_400_000) continue
    if (j.status === 'sent') onWay += j.card.usd
    else if (cardStatus(j).tone === 'pos') arrived += j.card.usd
  }
  return { arrived: Math.round(arrived * 100) / 100, onWay: Math.round(onWay * 100) / 100 }
}

/* ---------------- the reminder to check an address ---------------- */
export const RECHECK_DAYS = 30
const DAY = 86_400_000
/**
 * Deposit addresses saved, or last checked with a good verdict, 30 days ago or more, with their age in days: a top-up
 * then says "Address saved N days ago: check it". A provider can change or retire a deposit address in its app.
 */
export function staleDeposits(card: Card, now = Date.now()): { deposit: CardDeposit; days: number; checked: boolean }[] {
  const out: { deposit: CardDeposit; days: number; checked: boolean }[] = []
  for (const d of card.deposits) {
    const saved = d.saved || card.added || 0
    const ok = d.check && (d.check.tone === 'pos' || d.check.tone === 'wait') ? d.check.at : 0
    const at = Math.max(saved, ok)
    const days = Math.floor((now - at) / DAY)
    if (days >= RECHECK_DAYS) out.push({ deposit: d, days, checked: ok > saved })
  }
  return out
}
/** "Address saved 41 days ago: check it" (or "checked"): the reminder line of a top-up. */
export const staleText = (x: { days: number; checked: boolean }) => `Address ${x.checked ? 'checked' : 'saved'} ${x.days} ${x.days === 1 ? 'day' : 'days'} ago: check it`
