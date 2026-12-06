// Display metadata for chains (shared with the renderer) and id mapping from data providers.

export interface ChainMeta {
  key: string
  name: string
  short: string
  color: string
  llamaIcon?: string // slug for icons.llamao.fi/icons/chains/rsz_<slug>.jpg
  explorer?: string // address explorer prefix
}

export const CHAINS: Record<string, ChainMeta> = {
  ethereum: { key: 'ethereum', name: 'Ethereum', short: 'ETH', color: '#8A92B2', llamaIcon: 'ethereum', explorer: 'https://etherscan.io/address/' },
  arbitrum: { key: 'arbitrum', name: 'Arbitrum', short: 'ARB', color: '#28A0F0', llamaIcon: 'arbitrum', explorer: 'https://arbiscan.io/address/' },
  base: { key: 'base', name: 'Base', short: 'BASE', color: '#2F6BFF', llamaIcon: 'base', explorer: 'https://basescan.org/address/' },
  optimism: { key: 'optimism', name: 'Optimism', short: 'OP', color: '#FF0420', llamaIcon: 'optimism', explorer: 'https://optimistic.etherscan.io/address/' },
  polygon: { key: 'polygon', name: 'Polygon', short: 'POL', color: '#8247E5', llamaIcon: 'polygon', explorer: 'https://polygonscan.com/address/' },
  bsc: { key: 'bsc', name: 'BNB Chain', short: 'BNB', color: '#F0B90B', llamaIcon: 'binance', explorer: 'https://bscscan.com/address/' },
  avalanche: { key: 'avalanche', name: 'Avalanche', short: 'AVAX', color: '#E84142', llamaIcon: 'avalanche', explorer: 'https://snowtrace.io/address/' },
  blast: { key: 'blast', name: 'Blast', short: 'BLAST', color: '#FCFC03', llamaIcon: 'blast', explorer: 'https://blastscan.io/address/' },
  linea: { key: 'linea', name: 'Linea', short: 'LINEA', color: '#61DFFF', llamaIcon: 'linea', explorer: 'https://lineascan.build/address/' },
  scroll: { key: 'scroll', name: 'Scroll', short: 'SCR', color: '#FFEEDA', llamaIcon: 'scroll', explorer: 'https://scrollscan.com/address/' },
  zksync: { key: 'zksync', name: 'zkSync Era', short: 'ZK', color: '#8C8DFC', llamaIcon: 'zksync era', explorer: 'https://era.zksync.network/address/' },
  gnosis: { key: 'gnosis', name: 'Gnosis', short: 'GNO', color: '#3E6957', llamaIcon: 'gnosis', explorer: 'https://gnosisscan.io/address/' },
  sonic: { key: 'sonic', name: 'Sonic', short: 'S', color: '#FE9A4C', llamaIcon: 'sonic', explorer: 'https://sonicscan.org/address/' },
  mantle: { key: 'mantle', name: 'Mantle', short: 'MNT', color: '#65B3AE', llamaIcon: 'mantle', explorer: 'https://mantlescan.xyz/address/' },
  berachain: { key: 'berachain', name: 'Berachain', short: 'BERA', color: '#F47A2A', llamaIcon: 'berachain', explorer: 'https://berascan.com/address/' },
  unichain: { key: 'unichain', name: 'Unichain', short: 'UNI', color: '#F50DB4', llamaIcon: 'unichain', explorer: 'https://uniscan.xyz/address/' },
  hyperevm: { key: 'hyperevm', name: 'HyperEVM', short: 'HYPE', color: '#97FCE4', llamaIcon: 'hyperliquid', explorer: 'https://hyperevmscan.io/address/' },
  hyperliquid: { key: 'hyperliquid', name: 'Hyperliquid', short: 'HL', color: '#97FCE4', llamaIcon: 'hyperliquid', explorer: 'https://app.hyperliquid.xyz/explorer/address/' },
  katana: { key: 'katana', name: 'Katana', short: 'KAT', color: '#F6FF0D', llamaIcon: 'katana' },
  monad: { key: 'monad', name: 'Monad', short: 'MON', color: '#836EF9', llamaIcon: 'monad' },
  plasma: { key: 'plasma', name: 'Plasma', short: 'XPL', color: '#4ADE80', llamaIcon: 'plasma' },
  xlayer: { key: 'xlayer', name: 'X Layer', short: 'XL', color: '#D4D4D8', llamaIcon: 'x layer' },
  mode: { key: 'mode', name: 'Mode', short: 'MODE', color: '#DFFE00', llamaIcon: 'mode' },
  ink: { key: 'ink', name: 'Ink', short: 'INK', color: '#7132F5', llamaIcon: 'ink' },
  worldchain: { key: 'worldchain', name: 'World Chain', short: 'WLD', color: '#E5E7EB', llamaIcon: 'world chain' },
  celo: { key: 'celo', name: 'Celo', short: 'CELO', color: '#FCFF52', llamaIcon: 'celo' },
  sei: { key: 'sei', name: 'Sei', short: 'SEI', color: '#9E1F19', llamaIcon: 'sei' },
  solana: { key: 'solana', name: 'Solana', short: 'SOL', color: '#14F195', llamaIcon: 'solana', explorer: 'https://solscan.io/account/' }
}

/** Map provider-specific chain ids (Zerion, DeBank, Morpho chainId, etc.) to our keys. */
const ALIASES: Record<string, string> = {
  eth: 'ethereum', '1': 'ethereum', mainnet: 'ethereum',
  arb: 'arbitrum', '42161': 'arbitrum', 'arbitrum-one': 'arbitrum',
  '8453': 'base',
  op: 'optimism', '10': 'optimism',
  matic: 'polygon', '137': 'polygon', 'polygon-pos': 'polygon',
  'binance-smart-chain': 'bsc', bnb: 'bsc', '56': 'bsc',
  avax: 'avalanche', '43114': 'avalanche',
  '81457': 'blast',
  '59144': 'linea',
  '534352': 'scroll',
  era: 'zksync', 'zksync-era': 'zksync', '324': 'zksync',
  xdai: 'gnosis', '100': 'gnosis', 'gnosis-chain': 'gnosis',
  '146': 'sonic',
  mnt: 'mantle', '5000': 'mantle',
  bera: 'berachain', '80094': 'berachain',
  '130': 'unichain',
  hyper: 'hyperevm', '999': 'hyperevm', 'hyperevm-mainnet': 'hyperevm',
  '747474': 'katana',
  '143': 'monad',
  '9745': 'plasma',
  '196': 'xlayer', 'x-layer': 'xlayer', xlayer: 'xlayer',
  '34443': 'mode',
  '57073': 'ink',
  '480': 'worldchain', 'world-chain': 'worldchain', world: 'worldchain',
  '42220': 'celo',
  '1329': 'sei',
  sol: 'solana'
}

export function chainKey(id: string | number | undefined | null): string {
  if (id === undefined || id === null) return 'unknown'
  const s = String(id).toLowerCase()
  return CHAINS[s] ? s : ALIASES[s] || s
}

export function chainMeta(key: string): ChainMeta {
  return (
    CHAINS[key] || {
      key,
      name: key.replace(/[-_]/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase()),
      short: key.slice(0, 4).toUpperCase(),
      color: '#71717A'
    }
  )
}
