// Types shared by the main process (data) and the renderer (UI).

export type PositionKind =
  | 'wallet' // plain token balance
  | 'supply' // lending deposit / collateral
  | 'borrow' // debt (usd is negative)
  | 'lp' // liquidity pool
  | 'stake' // staking / liquid staking
  | 'vault' // yield vault / earn
  | 'locked' // vesting, locks
  | 'reward' // claimable rewards
  | 'perp' // perpetual futures position
  | 'loop' // leveraged loop: collateral minus its own debt, shown net
  | 'yield' // Pendle PT/YT and other yield tokens
  | 'other'

export interface TokenAmount {
  symbol: string
  name?: string
  amount: number
  usd: number
  logo?: string
  address?: string
  price?: number
}

export interface Protocol {
  id: string // normalized slug used for grouping and dedupe
  name: string
  logo?: string
  url?: string
}

export interface Position {
  id: string
  walletId: string
  source: string // provider id that produced it
  chain: string // canonical chain key
  protocol: Protocol
  kind: PositionKind
  label?: string
  tokens: TokenAmount[]
  usd: number // signed; debt is negative
  apy?: number // fraction, 0.05 = 5%
  healthFactor?: number
  details?: { label: string; value: string; tone?: 'good' | 'bad' | 'warn' }[]
  points?: PointsInfo[]
  /** Profit so far: current value minus net amount deposited, reconstructed from history. */
  earned?: number
  invested?: number
  /** unix seconds of the first deposit found in history */
  since?: number
  /** Receipt token held in the wallet that this position represents (so it is not counted twice). */
  receiptMint?: string
  /**
   * Wallet only: a share token in the wallet this position stands for (an Aave aToken, a Morpho vault share), so Home
   * does not list it next to the position. Unlike receiptMint it changes nothing in how the position is valued.
   */
  shareToken?: string
}

/** Points / XP a position earns. Totals only when the protocol exposes them publicly. */
export interface PointsInfo {
  program: string // "Hylo XP", "OnRe Points", "Loopscale Points"
  multiplier?: number // boost, e.g. 3 means 3x
  perDay?: number // estimated points per day for this position
  total?: number // accrued points if known
  url?: string // where to check the exact balance
  note?: string
}

export interface SecurityAlert {
  walletId: string
  chain: string
  kind: 'poisoning'
  message: string
  addresses: string[]
}

export interface UnknownAsset {
  walletId: string
  chain: string
  address: string
  amount: number
  hint?: string
}

export interface SourceStatus {
  id: string
  name: string
  walletId: string
  walletLabel: string
  state: 'ok' | 'error' | 'skipped'
  note?: string
  ms: number
  count: number
}

export interface Portfolio {
  updatedAt: number
  positions: Position[]
  unknown: UnknownAsset[]
  sources: SourceStatus[]
  alerts?: SecurityAlert[]
  programs?: ProgramUse[]
}

/** A Solana program the wallet used recently, and whether the wallet reads positions in it. */
export interface ProgramUse {
  walletId: string
  id: string
  name: string
  count: number
  last: number
  status: 'tracked' | 'untracked'
  protocolId?: string
  actions?: string[]
}

export interface Wallet {
  id: string
  label: string
  evm?: string
  sol?: string
  color: string
}

export interface PublicSettings {
  hasZerionKey: boolean
  hasDebankKey: boolean
  hasHeliusKey: boolean
  refreshMinutes: number
  dustUsd: number
  hideAmounts: boolean
  widget: boolean
  widgetOnTop: boolean
  autostart: boolean
}

export interface SettingsPatch {
  zerionKey?: string | null
  debankKey?: string | null
  heliusKey?: string | null
  refreshMinutes?: number
  dustUsd?: number
  hideAmounts?: boolean
  widget?: boolean
  widgetOnTop?: boolean
  autostart?: boolean
}

export interface Snapshot {
  t: number
  net: number
}

export interface AppState {
  wallets: Wallet[]
  settings: PublicSettings
  portfolio: Portfolio | null
  history: Snapshot[]
  refreshing: boolean
  version: string
  /** money the user moved in (+) or out (-) of their wallets (ms timestamps) */
  flows?: { t: number; usd: number }[]
  /** API requests made today per service (free-plan budgets) */
  usage?: Record<string, number>
}

export interface TrackerApi {
  getState(): Promise<AppState>
  refresh(): Promise<AppState>
  saveWallet(w: Omit<Wallet, 'id' | 'color'> & { id?: string }): Promise<AppState>
  removeWallet(id: string): Promise<AppState>
  saveSettings(p: SettingsPatch): Promise<AppState>
  testKey(kind: 'zerion' | 'debank' | 'helius', key: string): Promise<{ ok: boolean; message: string }>
  openExternal(url: string): Promise<void>
  openMain(): Promise<void>
  onState(cb: (s: AppState) => void): () => void
  getFunding(): Promise<FundingState>
  refreshFunding(): Promise<FundingState>
  paperOpen(o: PaperOrder): Promise<FundingState>
  paperClose(id: string): Promise<FundingState>
  paperReset(start: number): Promise<FundingState>
  setVenueFee(venue: string, taker: number | null): Promise<FundingState>
  onFunding(cb: (s: FundingState) => void): () => void
}

/* ---------- funding tracker (stock perps) ---------- */

/** All rates are annualised decimal fractions (0.15 = 15% a year); positive means longs pay shorts. */
export interface FundingVenueStat {
  venue: string
  apr: number
  /** mean over the hourly buckets recorded in the last 24 hours / 7 days */
  avg24?: number
  avg7d?: number
  /** hours of recorded data behind each average */
  h24: number
  h7d: number
  price?: number
}

export interface FundingMarket {
  symbol: string
  venues: FundingVenueStat[]
}

export interface FundingVenue {
  id: string
  name: string
  url: string
  /** taker fee per side, decimal fraction; an estimate the user can override */
  taker: number
  takerDefault: number
  intervalHours: number
  ok: boolean
  count: number
  error?: string
}

export interface PaperOrder {
  symbol: string
  shortVenue: string
  longVenue: string
  /** notional of each leg in dollars */
  size: number
  leverage: number
}

export interface PaperPosition extends PaperOrder {
  id: string
  openedAt: number
  closedAt?: number
  entryShort?: number
  entryLong?: number
  /** funding collected so far, dollars (negative when the pair paid) */
  funding: number
  /** time the app was actually sampling rates for this position */
  trackedMs: number
  feesPaid: number
  /** price drift between the two legs since entry, dollars */
  basis: number
  /** current spread, annualised; absent when a leg has no rate right now */
  spreadNow?: number
  /** cost of closing both legs now */
  exitFees: number
}

export interface FundingState {
  updatedAt: number
  sampling: boolean
  /** first recorded sample, 0 before any */
  since: number
  markets: FundingMarket[]
  venues: FundingVenue[]
  paper: {
    start: number
    equity: number
    marginUsed: number
    open: PaperPosition[]
    closed: PaperPosition[]
    curve: Snapshot[]
  }
}
