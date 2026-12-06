// Savings: what can go into savings, where, and how the place is chosen. Pure data and pure functions: both apps
// load this file for their screens, the chain code lives next to it (aave.ts, solana.ts, index.ts).
//
// Only blue-chip protocols, each with instant withdrawal:
// - Aave v3 Pool supply on the EVM chains. Addresses: bgd-labs/aave-address-book (src/AaveV3<Chain>.sol, the POOL,
//   WETH_GATEWAY and <ASSET>_UNDERLYING constants), the address book Aave's own UI and docs link to
//   (https://aave.com/docs/resources/addresses), read on 01.12.2026. The aToken of each asset is not kept here: it is
//   read from the Pool itself (getReserveData), so a wrong asset address finds no reserve instead of a wrong token.
// - Solana stablecoins: Kamino Lend main market or Jupiter Lend Earn, whichever pays more now.
//   Kamino: program KLend2g3cP87fffoy8q1mQqGKjrxjC8boSyAYavgmjD, main market and reserves from Kamino's API
//   (api.kamino.finance/v2/kamino-market, /kamino-market/<market>/reserves/metrics), the same ones app.kamino.finance
//   uses. Jupiter Lend: program jup3YeL8QhtSx1e253b2FDvsMNC87fDrgQZivbrndc9, vaults from lite-api.jup.ag/lend/v1/earn
//   (developers.jup.ag/docs/api-reference/lend/earn).
// - SOL: JitoSOL (Jito's stake pool, mint J1toso1uCk3RLmjorhTtrVwY9HJ7X8V9yYac6Y7kGCPn, jito.network/docs) through a
//   Jupiter swap, both ways. Native staking unstakes over an epoch (2–3 days); JitoSOL comes back to SOL in one swap.
// Native coins on EVM chains go through Aave's WrappedTokenGateway (ETH in, aWETH out) and come back with a Pool
// withdrawal of the wrapped coin and an unwrap. ETH on Ethereum goes there too and not to Lido: Lido's way out is a
// 1–5 day queue, and savings must come back at once (Lido stays on the staking screen).

export type SavingsVenue = 'aave' | 'kamino' | 'jupiter-lend' | 'jito'
export type SavingsFamily = 'solana' | 'evm'

export interface VenueInfo {
  name: string
  logo: string
  site: string
}
export const VENUES: Record<SavingsVenue, VenueInfo> = {
  aave: { name: 'Aave', logo: 'https://icons.llamao.fi/icons/protocols/aave-v3?w=64&h=64', site: 'https://app.aave.com' },
  kamino: { name: 'Kamino', logo: 'https://icons.llamao.fi/icons/protocols/kamino?w=64&h=64', site: 'https://app.kamino.finance' },
  'jupiter-lend': { name: 'Jupiter Lend', logo: 'https://icons.llamao.fi/icons/protocols/jupiter-lend?w=64&h=64', site: 'https://jup.ag/lend' },
  jito: { name: 'Jito', logo: 'https://icons.llamao.fi/icons/protocols/jito-liquid-staking?w=64&h=64', site: 'https://www.jito.network' }
}

export interface AaveAsset {
  symbol: string
  address: `0x${string}`
  decimals: number
}
export interface AaveMarket {
  chainId: number
  network: string
  pool: `0x${string}`
  /** WrappedTokenGatewayV3: the native coin in, the wrapped coin's aToken out */
  gateway: `0x${string}`
  native: string
  wrapped: AaveAsset
  stables: AaveAsset[]
}
/** Aave v3 main ("Core") market of each chain the wallet supports. Source: aave-address-book, see the top. */
export const AAVE_MARKETS: AaveMarket[] = [
  {
    chainId: 1,
    network: 'Ethereum',
    pool: '0x87870Bca3F3fD6335C3F4ce8392D69350B4fA4E2',
    gateway: '0xd01607c3C5eCABa394D8be377a08590149325722',
    native: 'ETH',
    wrapped: { symbol: 'WETH', address: '0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2', decimals: 18 },
    stables: [
      { symbol: 'USDC', address: '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48', decimals: 6 },
      { symbol: 'USDT', address: '0xdAC17F958D2ee523a2206206994597C13D831ec7', decimals: 6 },
      { symbol: 'DAI', address: '0x6B175474E89094C44Da98b954EedeAC495271d0F', decimals: 18 },
      { symbol: 'USDe', address: '0x4c9EDD5852cd905f086C759E8383e09bff1E68B3', decimals: 18 }
    ]
  },
  {
    chainId: 8453,
    network: 'Base',
    pool: '0xA238Dd80C259a72e81d7e4664a9801593F98d1c5',
    gateway: '0xa0d9C1E9E48Ca30c8d8C3B5D69FF5dc1f6DFfC24',
    native: 'ETH',
    wrapped: { symbol: 'WETH', address: '0x4200000000000000000000000000000000000006', decimals: 18 },
    stables: [{ symbol: 'USDC', address: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913', decimals: 6 }]
  },
  {
    chainId: 42161,
    network: 'Arbitrum',
    pool: '0x794a61358D6845594F94dc1DB02A252b5b4814aD',
    gateway: '0x5283BEcEd7ADF6D003225C13896E536f2D4264FF',
    native: 'ETH',
    wrapped: { symbol: 'WETH', address: '0x82aF49447D8a07e3bd95BD0d56f35241523fBab1', decimals: 18 },
    stables: [
      { symbol: 'USDC', address: '0xaf88d065e77c8cC2239327C5EDb3A432268e5831', decimals: 6 },
      { symbol: 'USDT', address: '0xFd086bC7CD5C481DCC9C85ebE478A1C0b69FCbb9', decimals: 6 },
      { symbol: 'DAI', address: '0xDA10009cBd5D07dd0CeCc66161FC93D7c9000da1', decimals: 18 }
    ]
  },
  {
    chainId: 10,
    network: 'Optimism',
    pool: '0x794a61358D6845594F94dc1DB02A252b5b4814aD',
    gateway: '0x5f2508cAE9923b02316254026CD43d7902866725',
    native: 'ETH',
    wrapped: { symbol: 'WETH', address: '0x4200000000000000000000000000000000000006', decimals: 18 },
    stables: [
      { symbol: 'USDC', address: '0x0b2C639c533813f4Aa9D7837CAf62653d097Ff85', decimals: 6 },
      { symbol: 'USDT', address: '0x94b008aA00579c1307B0EF2c499aD98a8ce58e58', decimals: 6 },
      { symbol: 'DAI', address: '0xDA10009cBd5D07dd0CeCc66161FC93D7c9000da1', decimals: 18 }
    ]
  },
  {
    chainId: 137,
    network: 'Polygon',
    pool: '0x794a61358D6845594F94dc1DB02A252b5b4814aD',
    gateway: '0xBC302053db3aA514A3c86B9221082f162B91ad63',
    native: 'POL',
    wrapped: { symbol: 'WPOL', address: '0x0d500B1d8E8eF31E21C99d1Db9A6444d3ADf1270', decimals: 18 },
    stables: [
      { symbol: 'USDC', address: '0x3c499c542cEF5E3811e1192ce70d8cC03d5c3359', decimals: 6 },
      { symbol: 'USDT', address: '0xc2132D05D31c914a87C6611C10748AEb04B58e8F', decimals: 6 },
      { symbol: 'DAI', address: '0x8f3Cf7ad23Cd3CaDbD9735AFf958023239c6A063', decimals: 18 }
    ]
  },
  {
    chainId: 43114,
    network: 'Avalanche',
    pool: '0x794a61358D6845594F94dc1DB02A252b5b4814aD',
    gateway: '0x2825cE5921538d17cc15Ae00a8B24fF759C6CDaE',
    native: 'AVAX',
    wrapped: { symbol: 'WAVAX', address: '0xB31f66AA3C1e785363F0875A1B74E27b85FD66c7', decimals: 18 },
    stables: [
      { symbol: 'USDC', address: '0xB97EF9Ef8734C71904D8002F8b6Bc66Dd9c48a6E', decimals: 6 },
      { symbol: 'USDT', address: '0x9702230A8Ea53601f5cD2dc00fDBc13d4dF4A8c7', decimals: 6 }
    ]
  },
  {
    chainId: 56,
    network: 'BNB Chain',
    pool: '0x6807dc923806fE8Fd134338EABCA509979a7e0cB',
    gateway: '0x0c2C95b24529664fE55D4437D7A31175CFE6c4f7',
    native: 'BNB',
    wrapped: { symbol: 'WBNB', address: '0xbb4CdB9CBd36B01bD1cBaEBF2De08d9173bc095c', decimals: 18 },
    // Binance-peg stablecoins have 18 decimals
    stables: [
      { symbol: 'USDC', address: '0x8AC76a51cc950d9822D68b83fE1Ad97B32Cd580d', decimals: 18 },
      { symbol: 'USDT', address: '0x55d398326f99059fF775485246999027B3197955', decimals: 18 }
    ]
  },
  {
    chainId: 100,
    network: 'Gnosis',
    pool: '0xb50201558B00496A145fE76f7424749556E326D8',
    gateway: '0x721B9abAb6511b46b9ee83A1aba23BDAcB004149',
    native: 'xDAI',
    wrapped: { symbol: 'WXDAI', address: '0xe91D153E0b41518A2Ce8Dd3D7944Fa863463a97d', decimals: 18 },
    stables: [
      { symbol: 'USDC.e', address: '0x2a22f9c3b484c3629090FeED35F17Ff8F88f76F0', decimals: 6 },
      { symbol: 'USDC', address: '0xDDAfbb505ad214D7b80b1f830fcCc89B60fb7A83', decimals: 6 }
    ]
  }
]
export const aaveMarket = (chainId: number) => AAVE_MARKETS.find((m) => m.chainId === chainId)

export const USDC_SOL = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v'
export const USDT_SOL = 'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB'
export const JITOSOL = 'J1toso1uCk3RLmjorhTtrVwY9HJ7X8V9yYac6Y7kGCPn'
export const KAMINO_PROGRAM = 'KLend2g3cP87fffoy8q1mQqGKjrxjC8boSyAYavgmjD'
/** Kamino Lend's main market (the one app.kamino.finance opens first; isPrimary in the API) and its reserves. */
export const KAMINO_MAIN = '7u3HeHxYDLhnCoErrtycNokbQYbWGzLs6JSDqGAv5PfF'
export const KAMINO_RESERVES: Record<string, string> = {
  [USDC_SOL]: 'D6q6wuQSrifJKZYpR1M8R4YawnLDtDsMmWM1NbBmgJ59',
  [USDT_SOL]: 'H3t6qZ1JkguCNTi9uzVKqQ7dvt2cum4XiXWom6Gn5e5S'
}
export const JUP_LEND_PROGRAM = 'jup3YeL8QhtSx1e253b2FDvsMNC87fDrgQZivbrndc9'

/** One coin that can go into savings, in one network. */
export interface SavingsCoin {
  /** "sol:USDC", "evm:8453:USDC", "evm:1:native" */
  key: string
  family: SavingsFamily
  chainId?: number
  network: string
  symbol: string
  decimals: number
  /** Solana mint ('native' for SOL), ERC-20 address or 'native' */
  asset: string
  venues: SavingsVenue[]
}

export const SAVINGS_COINS: SavingsCoin[] = [
  { key: 'sol:USDC', family: 'solana', network: 'Solana', symbol: 'USDC', decimals: 6, asset: USDC_SOL, venues: ['kamino', 'jupiter-lend'] },
  { key: 'sol:USDT', family: 'solana', network: 'Solana', symbol: 'USDT', decimals: 6, asset: USDT_SOL, venues: ['kamino', 'jupiter-lend'] },
  { key: 'sol:SOL', family: 'solana', network: 'Solana', symbol: 'SOL', decimals: 9, asset: 'native', venues: ['jito'] },
  ...AAVE_MARKETS.flatMap((m): SavingsCoin[] => [
    ...m.stables.map((t) => ({ key: `evm:${m.chainId}:${t.symbol}`, family: 'evm' as const, chainId: m.chainId, network: m.network, symbol: t.symbol, decimals: t.decimals, asset: t.address, venues: ['aave' as const] })),
    { key: `evm:${m.chainId}:native`, family: 'evm', chainId: m.chainId, network: m.network, symbol: m.native, decimals: 18, asset: 'native', venues: ['aave'] }
  ])
]
export const savingsCoin = (key: string) => SAVINGS_COINS.find((c) => c.key === key)

/** The savings coin a wallet holding is (by network and address; SOL and native EVM coins by 'native'). */
export function savingsCoinOf(a: { chain: string; chainId?: number; id: string }): SavingsCoin | undefined {
  if (a.chain === 'solana') return SAVINGS_COINS.find((c) => c.family === 'solana' && (a.id === 'SOL' ? c.asset === 'native' : c.asset === a.id))
  if (a.chain !== 'evm') return undefined
  return SAVINGS_COINS.find((c) => c.family === 'evm' && c.chainId === a.chainId && c.asset.toLowerCase() === a.id.toLowerCase())
}

/** A place for one coin with its yield now; `ok` false when the protocol does not take deposits at the moment. */
export interface VenueQuote {
  venue: SavingsVenue
  /** yearly yield, a fraction (0.045 = 4.5%) */
  apy?: number
  ok: boolean
}
/**
 * The place for a deposit: the open one with the highest yield. A place that did not say its yield loses to one that
 * did; with none known the first open one (the catalogue's order) wins. undefined when none is open.
 */
export function pickVenue(quotes: VenueQuote[]): VenueQuote | undefined {
  const open = quotes.filter((q) => q.ok)
  if (!open.length) return undefined
  return open.reduce((best, q) => ((q.apy ?? -1) > (best.apy ?? -1) ? q : best))
}

/* ---------------- what the savings screen shows ---------------- */
export interface SavingsRow {
  /** coin key + venue */
  id: string
  coin: string
  venue: SavingsVenue
  family: SavingsFamily
  chainId?: number
  network: string
  /** the coin that went in */
  symbol: string
  /** what is in savings now, in that coin's units (JitoSOL: in SOL, at the pool's rate) */
  amount: string
  usd: number
  apy?: number
  /** the withdrawal is asked in these units (JitoSOL for Jito, the coin itself elsewhere) */
  unit: { symbol: string; decimals: number; max: string }
}
export interface SavingsOffer {
  coin: string
  venue: SavingsVenue
  apy?: number
}
export interface SavingsView {
  rows: SavingsRow[]
  /** the place a deposit of each coin would go now */
  offers: Record<string, SavingsOffer>
  total: number
  /** about how much the savings earn a day, USD */
  perDay: number
  /** places that did not answer (their rows may be missing) */
  failed: string[]
}
export const perDayOf = (rows: { usd: number; apy?: number }[]) => rows.reduce((n, r) => n + (r.apy ? (r.usd * r.apy) / 365 : 0), 0)

/* ---------------- one operation ---------------- */
export interface SavingsRequest {
  op: 'deposit' | 'withdraw' | 'unwrap'
  coin: string
  venue: SavingsVenue
  /** UI units of the coin (withdraw: of row.unit), or 'max' for everything */
  amount: string
}
