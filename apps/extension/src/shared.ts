// Types and helpers shared by the background, the popup and the approval window. Nothing secret here.
/** 'danger' (a whole preview only): a red flag the person may override with a tick and the password (core/siteRisk.ts) */
export type Level = 'ok' | 'info' | 'warn' | 'danger' | 'block'
/** Key family of an asset or operation; all EVM networks are one family. */
export type ChainKind = 'solana' | 'evm' | 'bitcoin' | 'tron' | 'ton' | 'zcash'

export interface Settings {
  /** false = test networks (default), true = real money */
  mainnet: boolean
  mainnetEnabled: boolean
  autoLockMinutes: number
  /** per-operation limits in base units: 'sol:SOL', 'sol:<mint>', 'evm:native', 'evm:<token>' */
  limits: Record<string, string>
  evmChainId: number
  solMainRpc?: string
  localnet: boolean
  jupKey?: string
  /** optional LI.FI API key: EVM swaps and bridges work without one, at a lower rate */
  lifiKey?: string
  /** networks the user added: any EVM chain by its RPC */
  customChains: CustomChain[]
  /** EVM chain ids and other networks ('solana', 'bitcoin', 'tron', 'ton', 'zcash') the user switched off */
  hiddenChains: number[]
  hiddenFamilies: string[]
  /** interface scale, 1 = 100% */
  uiScale: number
  /** hide coins worth less than $1 on the home screen */
  hideSmall: boolean
  /** «Winter theme»: the user's own choice; unset = on from 1 December to 28 February */
  winter?: boolean
  /** the toolbar button opens the wallet as Chrome's side panel instead of a popup */
  sidePanel: boolean
}

export interface CustomChain {
  id: number
  key: string
  name: string
  testnet: boolean
  native: string
  rpcs: string[]
  explorer: string
  tokens: { address: `0x${string}`; symbol: string; decimals: number }[]
  llama?: string
}

export const DEFAULT_SETTINGS: Settings = {
  mainnet: false,
  mainnetEnabled: false,
  autoLockMinutes: 15,
  limits: {
    'sol:SOL': '1000000000',
    'evm:native': '50000000000000000',
    'sol:EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v': '200000000',
    'bitcoin:BTC': '500000',
    'tron:TRX': '1000000000',
    'tron:TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t': '200000000',
    'ton:TON': '50000000000',
    'zcash:ZEC': '50000000'
  },
  evmChainId: 11155111,
  localnet: false,
  customChains: [],
  hiddenChains: [],
  hiddenFamilies: [],
  uiScale: 1,
  hideSmall: false,
  sidePanel: true
}

export interface BookEntry {
  id: string
  chain: ChainKind
  address: string
  label: string
  at: number
}

export interface JournalEntry {
  id: string
  t: number
  /** wallet number on the phrase (missing = the first) */
  account?: number
  /** coins it moved: one for a transfer, two for a swap */
  assets?: JournalAsset[]
  kind: 'send' | 'swap' | 'dapp' | 'stake'
  chain: ChainKind
  chainId?: number
  network: string
  title: string
  origin?: string
  status: 'sent' | 'confirmed' | 'failed' | 'expired'
  hash?: string
  explorer?: string
  error?: string
  /** a swap into another network (LI.FI): "pending" until the bridge reports, then its receiving transaction */
  bridge?: { tool: string; fromChain: number; toChain: number; toNetwork: string }
  dest?: { hash: string; explorer?: string }
  /** a site's transaction: the site's name when it is a known app («Kamino»; the origin is above) */
  siteName?: string
  /** what the transaction was, from its instructions: «Kamino: deposit» (core/known.ts), and the protocol */
  label?: string
  protocol?: string
  /** every coin it moved, signed: what left and what came back */
  changes?: { symbol: string; amount: string; icon?: string }[]
}

export interface Change {
  symbol: string
  amount: string // signed, ui units
  usd?: number
  icon?: string
}

/** Coins an entry moved, for the logos in the history. */
export interface JournalAsset {
  symbol: string
  icon?: string
  chain?: ChainKind
  chainId?: number
}

export interface Preview {
  id: string
  kind: 'send' | 'swap' | 'connect' | 'dapp-tx' | 'dapp-message' | 'network' | 'stake'
  title: string
  origin?: string
  network: string
  chain: ChainKind
  chainId?: number
  changes: Change[]
  fee?: string
  to?: { address: string; label?: string; verdict?: { level: Level; message: string }; /** the .eth / .sol / .ton name it was resolved from */ name?: string }
  flags: { level: Level; message: string; code?: string }[]
  level: Level
  /** a website request: the wallet it was made for (its name and the address the site has). Its key signs, whatever
   *  wallet is active at the click */
  wallet?: { name: string; address: string }
  needPassword: boolean
  /** why the password is asked: above a limit, or a spending right */
  passwordReason?: string
  /** the whole message or typed data, never cut (the size is capped when the request arrives) */
  message?: string
  /** what a signature or transaction allows, in words: spender, amount, deadline, order items */
  details?: { label: string; value: string }[]
  /** host of a node the user set by hand (Solana RPC, added EVM network) that this preview comes from */
  rpc?: string
  programs?: string[]
  expiresAt?: number
}

export interface Asset {
  chain: ChainKind
  chainId?: number
  chainName: string
  id: string // 'SOL' | mint | 'native' | token address
  symbol: string
  name?: string
  decimals: number
  amount: string // base units
  ui: string
  usd?: number
  /** price change over 24 hours, percent */
  change24h?: number
  icon?: string
  /** the RPC did not allow listing all token accounts: only popular tokens were checked */
  partial?: boolean
  /** a spam token: hidden unless «Hidden tokens» is on */
  spam?: boolean
  /** Solana: Jupiter's tags ('yb', 'lst', 'stable'…): Home tells yield tokens from money by them (core/holdings.ts) */
  tags?: string[]
}

export interface AccountRow {
  index: number
  name: string
  hidden: boolean
  evm: string
  sol: string
  /** last known dollar total (mainnet) */
  total?: number
  /** missing = a wallet on the phrase; imported key or watched address otherwise */
  kind?: 'seed' | 'imported' | 'watch'
  /** the one network of an imported key or a watched address, and that address */
  network?: 'solana' | 'evm' | 'bitcoin' | 'tron' | 'ton' | 'zcash'
  address?: string
}

export interface WalletState {
  hasVault: boolean
  unlocked: boolean
  until?: number
  sol?: string
  evm?: string
  btc?: string
  ton?: string
  tron?: string
  zec?: string
  imported?: boolean
  /** active wallet number and all wallets on the phrase */
  account: number
  accounts: AccountRow[]
  /** what the active wallet is: an imported key signs in its one network, a watched address never signs */
  kind?: AccountRow['kind']
  network?: AccountRow['network']
  settings: Settings
  book: BookEntry[]
  journal: JournalEntry[]
  sites: Record<string, { solana?: boolean; evm?: boolean; at: number }>
}

export const NET_LABEL = (s: Settings) => (s.mainnet ? 'Mainnet' : s.localnet ? 'Localnet' : 'Testnet')

/** Call the background from an extension page. */
export async function bg<T = any>(type: string, args: Record<string, unknown> = {}): Promise<T> {
  const r = await chrome.runtime.sendMessage({ type, ...args })
  if (!r?.ok) throw new Error(r?.error || 'no response from the extension')
  return r.result as T
}

export const short = (a?: string) => (a ? `${a.slice(0, 4)}…${a.slice(-4)}` : '')

/** One receive address per key family; all EVM networks share one address. */
export const ADDRESS_KINDS = [
  { key: 'sol', name: 'Solana', logo: 'solana', hint: 'Solana coins and tokens only' },
  { key: 'evm', name: 'Ethereum and EVM networks', logo: 'ethereum', hint: 'One address for Ethereum, BNB Chain, Base, Arbitrum, Polygon, Optimism, Avalanche, HyperEVM, Gnosis and your own networks' },
  { key: 'btc', name: 'Bitcoin', logo: 'bitcoin', hint: 'Bitcoin only. Native SegWit address (bc1…)' },
  { key: 'tron', name: 'Tron', logo: 'tron', hint: 'TRX and TRC-20 tokens, such as USDT' },
  { key: 'ton', name: 'TON', logo: 'ton', hint: 'TON and jettons, such as USDT' },
  { key: 'zec', name: 'Zcash', logo: 'zcash', hint: 'Transparent t1… address only: the wallet does not support shielded z- and u-addresses' }
] as const
export type AddressKey = (typeof ADDRESS_KINDS)[number]['key']
