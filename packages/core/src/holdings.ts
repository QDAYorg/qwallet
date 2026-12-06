// What Home lists as the wallet ("Wallet") and what belongs to DeFi. Pure: both apps call it on their balance rows
// and the DeFi tab's last positions, so the split is the same in the extension and on Android.
//
// The rule:
// - "Wallet" is a positive list: the native coin of every network, the major dollar and euro stablecoins and the
//   major wrapped base coins that are plain money (wSOL, WETH, WBTC, cbBTC, the wrapped native coins of EVM
//   networks), by mint / contract per network. Staked or yield versions are never on it (sUSDe, wstETH, JitoSOL…).
// - DeFi: a token a DeFi position stands for (a receipt the providers value: Exponent LP and tranche tokens,
//   Pendle PT / YT / LP, Morpho vault shares, Aave aTokens, a yield token or LST the Solana wallet provider listed),
//   or a token the DeFi tracker's own rule calls a yield token (isYieldToken: Jupiter tags yb / lst, "staked",
//   "earn", "vault", "LP"… in the name, Unitas overrides), or a known yield ERC-20.
// - Everything else the person holds (a memecoin, a governance token, an unknown mint) stays in the wallet, under
//   "Other tokens". Spam keeps its own hiding and is never counted.
// On testnets there is no DeFi tab: every coin is listed in the wallet.
import { EVM_CHAINS } from './evm/chains'
import { isYieldToken } from './positions/discovery'
import type { ShownPortfolio, ShownPosition } from './positions/shown'

/** The fields of a balance row this needs (both apps' Asset types fit). */
export interface HoldingAsset {
  chain: string
  chainId?: number
  /** 'SOL' / 'native' / 'BTC'… for a native coin, else the mint or contract */
  id: string
  symbol: string
  name?: string
  /** Jupiter's tags (Solana): 'yb', 'lst', 'stable'… */
  tags?: string[]
  amount: string
  ui: string
  usd?: number
  icon?: string
  spam?: boolean
}

export const WSOL_MINT = 'So11111111111111111111111111111111111111112'

/** Solana: base money by mint. */
export const BASE_SOLANA: Record<string, string> = {
  [WSOL_MINT]: 'wSOL',
  EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v: 'USDC',
  Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB: 'USDT',
  '2b1kV6DkPAnxd5ixfnxCpjxmKwqjjaYmCZfHsFu24GXo': 'PYUSD',
  '2u1tszSeqZ3qBWF3uNGPFc8TzMk2tdiwknnRMWGWjGWH': 'USDG',
  USDSwr9ApdHk5bvJKMjzff41FfuX8bSxdKcR81vTwcA: 'USDS',
  USD1ttGY1N17NEEHLmELoaybftRBUSErhqYiQzvEmuB: 'USD1',
  DEkqHyPN7GMRJ5cArtQFAWefqbZb33Hyf6s5iCwjEonT: 'USDe',
  HzwqbKZw8HxMN6bF2yFZNrht3c2iXXzpKcFu7uBEDKtr: 'EURC',
  cbbtcf3aa214zXHbiAZQwf4122FBYbraNdFqgw4iMij: 'cbBTC',
  '3NZ9JMVBmGAqocybic2c7LQCJScmgsAZ6vQqTDzcqmJh': 'WBTC',
  '7vfCXTUXx5WJV5JADk17DUJ4ksgau7utNKj4b963voxs': 'WETH'
}

/** EVM: base money by network key and lower-case contract (on top of each network's built-in token list). */
export const BASE_EVM: Record<string, Record<string, string>> = {
  ethereum: {
    '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48': 'USDC',
    '0xdac17f958d2ee523a2206206994597c13d831ec7': 'USDT',
    '0x6b175474e89094c44da98b954eedeac495271d0f': 'DAI',
    '0xdc035d45d973e3ec169d2276ddab16f1e407384f': 'USDS',
    '0x4c9edd5852cd905f086c759e8383e09bff1e68b3': 'USDe',
    '0x6c3ea9036406852006290770bedfcaba0e23a0e8': 'PYUSD',
    '0xc5f0f7b66764f6ec8c8dff7ba683102295e16409': 'FDUSD',
    '0x8d0d000ee44948fc98c9b98a4fa4921476f08b0d': 'USD1',
    '0x1abaea1f7c830bd89acc67ec4af516284b1bc33c': 'EURC',
    '0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2': 'WETH',
    '0x2260fac5e5542a773aa44fbcfedf7c193bc2c599': 'WBTC',
    '0xcbb7c0000ab88b473b1f5afd9ef808440eed33bf': 'cbBTC'
  },
  arbitrum: {
    '0xaf88d065e77c8cc2239327c5edb3a432268e5831': 'USDC',
    '0xff970a61a04b1ca14834a43f5de4533ebddb5cc8': 'USDC.e',
    '0xfd086bc7cd5c481dcc9c85ebe478a1c0b69fcbb9': 'USDT',
    '0xda10009cbd5d07dd0cecc66161fc93d7c9000da1': 'DAI',
    '0x5d3a1ff2b6bab83b63cd9ad0787074081a52ef34': 'USDe',
    '0x82af49447d8a07e3bd95bd0d56f35241523fbab1': 'WETH',
    '0x2f2a2543b76a4166549f7aab2e75bef0aefc5b0f': 'WBTC',
    '0xcbb7c0000ab88b473b1f5afd9ef808440eed33bf': 'cbBTC'
  },
  base: {
    '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913': 'USDC',
    '0xd9aaec86b65d86f6a7b5b1b0c42ffa531710b6ca': 'USDbC',
    '0x50c5725949a6f0c72e6c4a641f24049a917db0cb': 'DAI',
    '0x5d3a1ff2b6bab83b63cd9ad0787074081a52ef34': 'USDe',
    '0x60a3e35cc302bfa44cb288bc5a4f316fdb1adb42': 'EURC',
    '0x4200000000000000000000000000000000000006': 'WETH',
    '0xcbb7c0000ab88b473b1f5afd9ef808440eed33bf': 'cbBTC'
  },
  optimism: {
    '0x0b2c639c533813f4aa9d7837caf62653d097ff85': 'USDC',
    '0x7f5c764cbc14f9669b88837ca1490cca17c31607': 'USDC.e',
    '0x94b008aa00579c1307b0ef2c499ad98a8ce58e58': 'USDT',
    '0xda10009cbd5d07dd0cecc66161fc93d7c9000da1': 'DAI',
    '0x4200000000000000000000000000000000000006': 'WETH',
    '0x68f180fcce6836688e9084f035309e29bf0a2095': 'WBTC'
  },
  polygon: {
    '0x3c499c542cef5e3811e1192ce70d8cc03d5c3359': 'USDC',
    '0x2791bca1f2de4661ed88a30c99a7a9449aa84174': 'USDC.e',
    '0xc2132d05d31c914a87c6611c10748aeb04b58e8f': 'USDT',
    '0x8f3cf7ad23cd3cadbd9735aff958023239c6a063': 'DAI',
    '0x7ceb23fd6bc0add59e62ac25578270cff1b9f619': 'WETH',
    '0x1bfd67037b42cf73acf2047067bd4f2c47d9bfd6': 'WBTC',
    '0x0d500b1d8e8ef31e21c99d1db9a6444d3adf1270': 'WPOL'
  },
  bsc: {
    '0x55d398326f99059ff775485246999027b3197955': 'USDT',
    '0x8ac76a51cc950d9822d68b83fe1ad97b32cd580d': 'USDC',
    '0xc5f0f7b66764f6ec8c8dff7ba683102295e16409': 'FDUSD',
    '0x8d0d000ee44948fc98c9b98a4fa4921476f08b0d': 'USD1',
    '0x1af3f329e8be154074d8769d1ffa4ee058b1dbc3': 'DAI',
    '0xbb4cdb9cbd36b01bd1cbaebf2de08d9173bc095c': 'WBNB',
    '0x2170ed0880ac9a755fd29b2688956bd959f933f8': 'ETH',
    '0x7130d2a12b9bcbfae4f2634d864a1ee1ce3ead9c': 'BTCB'
  },
  avalanche: {
    '0xb97ef9ef8734c71904d8002f8b6bc66dd9c48a6e': 'USDC',
    '0xa7d7079b0fead91f3e65f86e8915cb59c1a4c664': 'USDC.e',
    '0x9702230a8ea53601f5cd2dc00fdbc13d4df4a8c7': 'USDT',
    '0xb31f66aa3c1e785363f0875a1b74e27b85fd66c7': 'WAVAX',
    '0x49d5c2bdffac6ce2bfdb6640f4f80f226bc10bab': 'WETH.e',
    '0x152b9d0fdc40c096757f570a51e494bd4b943e50': 'BTC.b'
  },
  gnosis: {
    '0x2a22f9c3b484c3629090feed35f17ff8f88f76f0': 'USDC.e',
    '0xddafbb505ad214d7b80b1f830fccc89b60fb7a83': 'USDC',
    '0x4ecaba5870353805a9f068101a40e0f32ed605c6': 'USDT',
    '0x420ca0f9b9b604ce0fd9c18ef134c705e5fa3430': 'EURe',
    '0x8e34bfec4f6eb781f9743d9b4af99cd23f9b7053': 'GBPe',
    '0xe91d153e0b41518a2ce8dd3d7944fa863463a97d': 'WXDAI',
    '0x6a023ccd1ff6f2045c3309768ead9e68f978f6e1': 'WETH'
  },
  hyperevm: {
    '0xb8ce59fc3717ada4c02eadf9682a9e934f625ebb': 'USDT0',
    '0xb88339cb7199b77e23db6e890353e22632ba630f': 'USDC',
    '0x5555555555555555555555555555555555555555': 'WHYPE'
  }
}

/** Bitcoin, Tron, TON, Zcash: the native coin and the stablecoins on the wallet's built-in list. */
export const BASE_OTHER: Record<string, string[]> = {
  bitcoin: ['BTC'],
  zcash: ['ZEC'],
  tron: ['TRX', 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t'],
  ton: ['TON', 'EQCxE6mUtQJKFnGfaROTKOt1lZbDiiX1kCixRv7Nw2Id_sDs']
}

/** Yield-bearing ERC-20s the DeFi tracker knows (evmWallet's list) and their protocol id. */
export const EVM_YIELD: Record<string, string> = {
  '0xdbdc1ef57537e34680b898e1febd3d68c7389bcb': 'infinifi', // siUSD
  '0x9d39a5de30e57443bff2a8307a4256c8797a3497': 'ethena', // sUSDe
  '0x7f39c581f595b53c5cb19bd0b3f8da6c935e2ca0': 'lido', // wstETH
  '0xae7ab96520de3a18e5e111b5eaab095312d7fe84': 'lido', // stETH
  '0xcd5fe23c85820f7b72d0926fc9b05b43e359b7ee': 'ether.fi', // weETH
  '0xa3931d71877c0e7a3148cb7eb4463524fec27fbd': 'sky' // sUSDS
}

const evmKey = (chainId?: number) => EVM_CHAINS.find((c) => c.id === chainId)?.key
const isNative = (a: { chain: string; id: string }) => a.id === 'native' || (a.chain === 'solana' && a.id === 'SOL')

/** One key for a token across Home rows and DeFi positions: "solana|<mint>", "ethereum|0x…" (lower case), "<chain>|native". */
export function holdingKey(a: { chain: string; chainId?: number; id: string }): string | undefined {
  if (a.chain === 'evm') {
    const k = evmKey(a.chainId)
    return k ? `${k}|${a.id === 'native' ? 'native' : a.id.toLowerCase()}` : undefined
  }
  if (a.chain === 'solana') return `solana|${a.id === 'SOL' ? 'native' : a.id}`
  return `${a.chain}|${a.id}`
}
/** The same key for a position's token (`chain` is the positions' network key: solana, ethereum, base…). */
export const positionTokenKey = (chain: string, address: string) => `${chain}|${chain === 'solana' ? address : address.toLowerCase()}`

/** Base money: a native coin, or a mint / contract on the base list (or the network's built-in tokens). */
export function isBaseCoin(a: HoldingAsset): boolean {
  if (isNative(a)) return true
  if (a.chain === 'solana') return !!BASE_SOLANA[a.id]
  if (a.chain === 'evm') {
    const k = evmKey(a.chainId)
    const id = a.id.toLowerCase()
    if (k && BASE_EVM[k]?.[id]) return true
    return !!EVM_CHAINS.find((c) => c.id === a.chainId)?.tokens.some((t) => t.address.toLowerCase() === id)
  }
  return (BASE_OTHER[a.chain] || []).includes(a.id)
}

/** Aave aTokens and Pendle PT / YT / LP tokens, by their names. */
const EVM_RECEIPT_NAME = /^Aave (Ethereum|Arbitrum|Base|Optimism|Polygon|Avalanche|BNB|Gnosis|Scroll|Linea|Sonic|zkSync|Metis)\b/i
const PENDLE_SYMBOL = /^(PT|YT|PLP|SY)-/

/**
 * A yield, receipt, staked or LP token by what the token itself says, with the protocol it belongs to when that is
 * known from the token alone. Solana uses the DeFi tracker's isYieldToken on Jupiter's data.
 */
export function yieldTokenOf(a: HoldingAsset): { protocol?: string } | null {
  if (isNative(a) || isBaseCoin(a)) return null
  if (a.chain === 'solana') return isYieldToken({ id: a.id, symbol: a.symbol, name: a.name || '', decimals: 0, tags: a.tags }, a.id) ? {} : null
  if (a.chain === 'evm') {
    const id = a.id.toLowerCase()
    if (EVM_YIELD[id]) return { protocol: EVM_YIELD[id] }
    if (PENDLE_SYMBOL.test(a.symbol)) return { protocol: 'pendle' }
    if (a.name && EVM_RECEIPT_NAME.test(a.name)) return { protocol: 'aave' }
    // the tracker's name rule, for ERC-20s too ("Staked …", "… Vault", "… LP")
    return isYieldToken({ id, symbol: a.symbol, name: a.name || '', decimals: 0 }, id) ? {} : null
  }
  return null
}

export type HoldingClass = 'base' | 'defi' | 'other'

/** The DeFi side Home needs: which tokens the last positions stand for, and their total. */
export interface DefiCover {
  /** token keys DeFi positions stand for (see ShownPortfolio.held) */
  held: Set<string>
  /** "chain|protocol" pairs a protocol's own provider reported positions for */
  protocols: Set<string>
}
export function defiCover(p?: ShownPortfolio | null): DefiCover {
  return { held: new Set(p?.held || []), protocols: new Set((p?.positions || []).filter((x) => x.source !== 'wallet-token').map((x) => `${x.chain}|${x.protocol.id}`)) }
}

/** Where a balance row goes: "Wallet", DeFi, or "Other tokens". */
export function classifyHolding(a: HoldingAsset, cover?: DefiCover): HoldingClass {
  if (isBaseCoin(a)) return 'base'
  const k = holdingKey(a)
  if (k && cover?.held.has(k)) return 'defi'
  return yieldTokenOf(a) ? 'defi' : 'other'
}

/** Highest value first; rows without a price after the priced ones, then by symbol. */
export function byValue<T extends { usd?: number; symbol: string }>(a: T, b: T): number {
  const x = a.usd ?? -1
  const y = b.usd ?? -1
  return y - x || a.symbol.localeCompare(b.symbol)
}

export interface HomeSplit<T extends HoldingAsset> {
  /** "Wallet": base money, highest value first */
  base: T[]
  /** "Other tokens": what is neither base money nor DeFi (spam included, the apps hide it on their own) */
  other: T[]
  /** balance rows that belong to DeFi: listed there, not on Home (still sendable from the send picker) */
  defi: T[]
  /** DeFi rows no position stands for yet: the DeFi tab lists them as they are, at their market value */
  loose: ShownPosition[]
  /** value of "Wallet" and of "Other tokens" (spam not counted) */
  baseUsd: number
  otherUsd: number
  /** baseUsd + otherUsd */
  walletUsd: number
  /** value of the DeFi tab: its positions (debt subtracted) and the loose rows */
  defiUsd: number
  /** the whole wallet: walletUsd + defiUsd, each coin counted once */
  totalUsd: number
}

/** A DeFi row no position covers, as a position of its own (the DeFi tab lists it). */
export function loosePosition(a: HoldingAsset, protocol?: string): ShownPosition | null {
  const k = holdingKey(a)
  if (!k) return null
  const chain = k.split('|')[0]
  const name = protocol ? PROTOCOL_NAME[protocol] || protocol.charAt(0).toUpperCase() + protocol.slice(1) : 'Yield tokens'
  return {
    id: `wallet-token:${k}`,
    key: `wallet-token|${k}`,
    source: 'wallet-token',
    chain,
    kind: 'vault',
    label: a.name || a.symbol,
    usd: a.usd ?? 0,
    protocol: { id: protocol || 'yield-tokens', name, logo: protocol ? `https://icons.llamao.fi/icons/protocols/${PROTOCOL_LOGO[protocol] || protocol}?w=64&h=64` : undefined },
    tokens: [{ symbol: a.symbol, logo: a.icon, address: a.chain === 'evm' || a.chain === 'solana' ? a.id : undefined, amount: Number(a.ui) || undefined }],
    held: k,
    seenAt: 0
  }
}
const PROTOCOL_NAME: Record<string, string> = { infinifi: 'infiniFi', ethena: 'Ethena', lido: 'Lido', 'ether.fi': 'ether.fi', sky: 'Sky', pendle: 'Pendle', aave: 'Aave V3' }
const PROTOCOL_LOGO: Record<string, string> = { aave: 'aave-v3' }

/**
 * Splits the balance rows into "Wallet", "Other tokens" and DeFi, against the DeFi tab's last positions (null
 * before they were ever loaded: then DeFi is the yield tokens by their own data, at market value).
 */
export function splitHome<T extends HoldingAsset>(assets: T[], defi: ShownPortfolio | null | undefined, o: { mainnet: boolean }): HomeSplit<T> {
  const held = assets.filter((a) => {
    try {
      return BigInt(a.amount) > 0n
    } catch {
      return Number(a.ui) > 0
    }
  })
  const value = (list: T[]) => list.reduce((n, a) => n + (a.spam ? 0 : a.usd || 0), 0)
  if (!o.mainnet) {
    const base = [...held].sort(byValue)
    const walletUsd = value(base)
    return { base, other: [], defi: [], loose: [], baseUsd: walletUsd, otherUsd: 0, walletUsd, defiUsd: 0, totalUsd: walletUsd }
  }
  const cover = defiCover(defi)
  const base: T[] = []
  const other: T[] = []
  const inDefi: T[] = []
  for (const a of held) {
    // spam is never DeFi: it stays where its switch shows it
    const c = a.spam ? (isBaseCoin(a) ? 'base' : 'other') : classifyHolding(a, cover)
    ;(c === 'base' ? base : c === 'defi' ? inDefi : other).push(a)
  }
  const loose: ShownPosition[] = []
  for (const a of inDefi) {
    const k = holdingKey(a)
    if (!k || cover.held.has(k)) continue
    const y = yieldTokenOf(a)
    const chain = k.split('|')[0]
    // a receipt of a protocol whose own provider already values the positions there (an aToken next to Aave's
    // supply) is that position: not listed twice
    if (y?.protocol && cover.protocols.has(`${chain}|${y.protocol}`)) continue
    const p = loosePosition(a, y?.protocol)
    if (p) loose.push(p)
  }
  base.sort(byValue)
  other.sort(byValue)
  const baseUsd = value(base)
  const otherUsd = value(other)
  const defiUsd = (defi?.positions || []).reduce((n, x) => n + x.usd, 0) + loose.reduce((n, x) => n + x.usd, 0)
  return { base, other, defi: inDefi, loose, baseUsd, otherUsd, walletUsd: baseUsd + otherUsd, defiUsd, totalUsd: baseUsd + otherUsd + defiUsd }
}
