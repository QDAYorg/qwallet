// Demo balances and positions for design screenshots only. Used when the bundle is built with
// EXPO_PUBLIC_DEMO=1 (the emulator build); the phone build never includes the flag.
import { Image } from 'react-native'
import type { ShownPortfolio, ShownPosition } from '@qwallet/core/positions/shown'
import type { Nft } from '@qwallet/core/nft'
import type { Asset, JournalEntry } from './wallet'

export const DEMO = process.env.EXPO_PUBLIC_DEMO === '1'

export const DEMO_ASSETS = [
  { chain: 'bitcoin', chainName: 'Bitcoin', id: 'BTC', symbol: 'BTC', decimals: 8, amount: '4120000', ui: '0.0412', usd: 3708.0, change24h: -3.9 },
  { chain: 'solana', chainName: 'Solana', id: 'SOL', symbol: 'SOL', decimals: 9, amount: '12480000000', ui: '12.48', usd: 2184.0, change24h: -2.4 },
  { chain: 'evm', chainId: 42161, chainName: 'Arbitrum', id: 'native', symbol: 'ETH', decimals: 18, amount: '840000000000000000', ui: '0.84', usd: 2856.0, change24h: -2.7 },
  { chain: 'solana', chainName: 'Solana', id: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v', symbol: 'USDC', decimals: 6, amount: '1250400000', ui: '1250.4', usd: 1250.4, change24h: 0.01 },
  { chain: 'tron', chainName: 'Tron', id: 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t', symbol: 'USDT', decimals: 6, amount: '980000000', ui: '980', usd: 980, change24h: -0.02 },
  { chain: 'evm', chainId: 56, chainName: 'BNB Chain', id: 'native', symbol: 'BNB', decimals: 18, amount: '1200000000000000000', ui: '1.2', usd: 744.0, change24h: 1.8 },
  { chain: 'ton', chainName: 'TON', id: 'TON', symbol: 'TON', decimals: 9, amount: '150000000000', ui: '150', usd: 465.0, change24h: 4.6 },
  { chain: 'evm', chainId: 137, chainName: 'Polygon', id: 'native', symbol: 'POL', decimals: 18, amount: '310000000000000000000', ui: '310', usd: 71.3, change24h: -5.2 },
  // DeFi tokens in the wallet: listed in the DeFi tab, not on Home (sUSDu is a position there, JitoSOL a yield token)
  { chain: 'solana', chainName: 'Solana', id: '9iq5Q33RSiz1WcupHAQKbHBZkpn92UxBG2HfPWAZhMCa', symbol: 'sUSDu', name: 'Staked USDu', tags: ['verified', 'token-2022'], decimals: 6, amount: '688616214', ui: '688.616214', usd: 810.4, change24h: 0.0, icon: 'https://gateway.irys.xyz/AMNsb3FHyXBA4PfpLDaS71rZKhy62gvM2xMsjjUnSXAe' },
  { chain: 'solana', chainName: 'Solana', id: 'J1toso1uCk3RLmjorhTtrVwY9HJ7X8V9yYac6Y7kGCPn', symbol: 'JitoSOL', name: 'Jito Staked SOL', tags: ['lst', 'verified'], decimals: 9, amount: '2100000000', ui: '2.1', usd: 441.3, change24h: -2.3 },
  // other tokens: not base money, not DeFi
  { chain: 'solana', chainName: 'Solana', id: '7ga6rtE9qSb3wdEiDCpTu2kHqoGVfT52jD8ign1rYTvx', symbol: 'xHYPE', name: 'Hylo Leveraged HYPE', tags: ['verified'], decimals: 6, amount: '47338191', ui: '47.338191', usd: 36.5, change24h: 6.1 },
  { chain: 'solana', chainName: 'Solana', id: 'DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263', symbol: 'BONK', name: 'Bonk', tags: ['verified'], decimals: 5, amount: '120000000000', ui: '1200000', usd: 18.7, change24h: -4.4 }
] as unknown as Asset[]

/** The DeFi tab's list as the display cache keeps it (core/positions/shown.ts), shaped like a real mixed wallet. */
const day = 86400
const nowSec = Math.floor(Date.now() / 1000)
const LL = (id: string) => `https://icons.llamao.fi/icons/protocols/${id}?w=64&h=64`
const sp = (x: Partial<ShownPosition> & { key: string; usd: number; protocol: ShownPosition['protocol']; tokens: ShownPosition['tokens'] }): ShownPosition => ({ id: x.key, source: x.protocol.id, chain: 'solana', kind: 'vault', seenAt: Date.now(), ...x })
export const DEMO_DEFI: ShownPortfolio = {
  at: Date.now(),
  failed: [],
  kept: 0,
  earnedAt: Date.now(),
  held: ['solana|9iq5Q33RSiz1WcupHAQKbHBZkpn92UxBG2HfPWAZhMCa'],
  positions: [
    sp({ key: 'ls1', protocol: { id: 'loopscale', name: 'Loopscale', logo: LL('loopscale') }, label: 'USDC Hylo', usd: 1318.27, apy: 0.091, earned: 8.48, invested: 1309.79, since: nowSec - 34 * day, tokens: [{ symbol: 'USDC', amount: 1318.77 }] }),
    sp({ key: 'ls2', protocol: { id: 'loopscale', name: 'Loopscale', logo: LL('loopscale') }, label: 'Earn: OnRe Growth', usd: 702.59, apy: 0.12, tokens: [{ symbol: 'lsONyc', amount: 659.07 }] }),
    sp({ key: 'ls3', protocol: { id: 'loopscale', name: 'Loopscale', logo: LL('loopscale') }, kind: 'loop', label: 'Leverage 1.94×', usd: 152.08, earned: 0.52, invested: 151.56, since: nowSec - 9 * day, tokens: [{ symbol: 'eHYUSD', amount: 194.79 }] }),
    sp({ key: 'un', source: 'solana-wallet', protocol: { id: 'unitas', name: 'Unitas', logo: LL('unitas') }, label: 'Staked USDu', usd: 821.99, apy: 0.142, earned: 41.37, invested: 780.62, since: nowSec - 121 * day, held: 'solana|9iq5Q33RSiz1WcupHAQKbHBZkpn92UxBG2HfPWAZhMCa', tokens: [{ symbol: 'sUSDu', amount: 688.62, address: '9iq5Q33RSiz1WcupHAQKbHBZkpn92UxBG2HfPWAZhMCa', logo: 'https://gateway.irys.xyz/AMNsb3FHyXBA4PfpLDaS71rZKhy62gvM2xMsjjUnSXAe' }] }),
    sp({ key: 'pe', chain: 'ethereum', kind: 'lp', protocol: { id: 'pendle', name: 'Pendle', logo: LL('pendle') }, label: 'LP siUSD (iUSD)', usd: 705.59, apy: 0.104, earned: 12.1, invested: 693.49, since: nowSec - 52 * day, tokens: [{ symbol: 'LP-siUSD', amount: 336.99 }] }),
    sp({ key: 'mf', kind: 'supply', protocol: { id: 'marginfi', name: 'marginfi', logo: LL('marginfi') }, label: 'USDT', usd: 601.03, apy: 0.061, tokens: [{ symbol: 'USDT', amount: 601.79 }] }),
    sp({ key: 'km', protocol: { id: 'kamino', name: 'Kamino', logo: LL('kamino') }, label: 'Steakhouse High Yield USDG', usd: 300.3, apy: 0.078, earned: -0.42, invested: 300.72, since: nowSec - 3 * day, tokens: [{ symbol: 'USDG', amount: 300.3 }] }),
    sp({ key: 'kmd', kind: 'borrow', protocol: { id: 'kamino', name: 'Kamino', logo: LL('kamino') }, label: 'SOL', usd: -120.4, apy: 0.064, tokens: [{ symbol: 'SOL', amount: 0.69 }] }),
    sp({ key: 'ex', protocol: { id: 'exponent', name: 'Exponent', logo: LL('exponent') }, label: 'Hylo USD Earn senior tranche', usd: 206.96, apy: 0.087, tokens: [{ symbol: 'sreHYUSD', amount: 203.58 }] })
  ]
}

export const DEMO_JOURNAL = [
  { id: 'j0', t: Date.now() - 1800_000, kind: 'dapp', chain: 'solana', network: 'Solana', origin: 'https://app.kamino.finance', siteName: 'Kamino', label: 'Kamino: deposit', protocol: 'Kamino', changes: [{ symbol: 'USDC', amount: '-250' }, { symbol: 'SOL', amount: '-0.00203928' }], title: '-250 USDC, -0.00203928 SOL', status: 'confirmed', assets: [{ symbol: 'USDC' }] },
  { id: 'j1', t: Date.now() - 3600_000, kind: 'swap', chain: 'solana', network: 'Solana', title: '1.5 SOL to 122.36 USDC', status: 'confirmed', assets: [{ symbol: 'SOL' }, { symbol: 'USDC' }] },
  { id: 'j2', t: Date.now() - 7200_000, kind: 'send', chain: 'bitcoin', network: 'Bitcoin', title: '0.005 BTC to bc1q…7v2k', status: 'confirmed', assets: [{ symbol: 'BTC', chain: 'bitcoin' }] },
  { id: 'j3', t: Date.now() - 86400_000, kind: 'swap', chain: 'evm', network: 'Arbitrum', title: '0.2 ETH to 401.5 USDC', status: 'confirmed', assets: [{ symbol: 'ETH' }, { symbol: 'USDC' }] },
  { id: 'j4', t: Date.now() - 2 * 86400_000, kind: 'send', chain: 'tron', network: 'Tron', title: '120 USDT to TQ7x…k9Pa', status: 'sent', assets: [{ symbol: 'USDT', chain: 'tron' }] }
] as unknown as JournalEntry[]

/** NFT gallery for the demo screenshots: one QDAY coin (first frame of the Ethereum coin render). */
const QDAY_NFT = '0x0000000000000000000000000000000000000000'
const coin = (id: string, pic: number): Nft => ({
  key: `evm:4663:${QDAY_NFT}:${id}`,
  chain: 'evm',
  chainId: 4663,
  network: 'Robinhood Chain',
  address: QDAY_NFT,
  tokenId: id,
  kind: 'ERC-721',
  name: `QDAY #${id.padStart(4, '0')}`,
  collection: 'QDAY',
  image: Image.resolveAssetSource(pic)?.uri
})
export const DEMO_NFTS: Nft[] = [coin('42', require('../assets/demo/qday-ethereum.png'))]
