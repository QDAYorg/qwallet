// EVM networks the wallet works with. Mainnet RPCs are the ones the DeFi tracker uses (minus cloudflare-eth.com,
// which has no eth_simulateV1); testnets are the public endpoints of each chain.
export interface EvmToken {
  address: `0x${string}`
  symbol: string
  decimals: number
}
export interface EvmChain {
  id: number
  key: string
  name: string
  testnet: boolean
  native: string
  rpcs: string[]
  explorer: string
  tokens: EvmToken[]
  llama?: string // DefiLlama chain prefix for prices
  /** the chain's nodes have no eth_simulateV1: only the wallet's own transfers are allowed there */
  noSimulate?: boolean
}

export const EVM_CHAINS: EvmChain[] = [
  {
    id: 1, key: 'ethereum', name: 'Ethereum', testnet: false, native: 'ETH', llama: 'ethereum', explorer: 'https://etherscan.io',
    rpcs: ['https://ethereum-rpc.publicnode.com', 'https://eth.drpc.org'],
    tokens: [
      { address: '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48', symbol: 'USDC', decimals: 6 },
      { address: '0xdAC17F958D2ee523a2206206994597C13D831ec7', symbol: 'USDT', decimals: 6 },
      { address: '0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2', symbol: 'WETH', decimals: 18 }
    ]
  },
  {
    id: 42161, key: 'arbitrum', name: 'Arbitrum', testnet: false, native: 'ETH', llama: 'arbitrum', explorer: 'https://arbiscan.io',
    rpcs: ['https://arbitrum-one-rpc.publicnode.com', 'https://arb1.arbitrum.io/rpc', 'https://arbitrum.drpc.org'],
    tokens: [
      { address: '0xaf88d065e77c8cC2239327C5EDb3A432268e5831', symbol: 'USDC', decimals: 6 },
      { address: '0xFd086bC7CD5C481DCC9C85ebE478A1C0b69FCbb9', symbol: 'USDT', decimals: 6 },
      { address: '0x82aF49447D8a07e3bd95BD0d56f35241523fBab1', symbol: 'WETH', decimals: 18 }
    ]
  },
  {
    // QDAY quantum accounts live here (packages/core/src/pq). An Arbitrum Orbit chain, gas in ETH; its nodes run eth_simulateV1.
    id: 4663, key: 'robinhood', name: 'Robinhood Chain', testnet: false, native: 'ETH', explorer: 'https://robinhoodchain.blockscout.com',
    rpcs: ['https://rpc.mainnet.chain.robinhood.com'],
    tokens: [
      { address: '0x0Bd7D308f8E1639FAb988df18A8011f41EAcAD73', symbol: 'WETH', decimals: 18 },
      { address: '0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168', symbol: 'USDG', decimals: 6 }
    ]
  },
  {
    id: 8453, key: 'base', name: 'Base', testnet: false, native: 'ETH', llama: 'base', explorer: 'https://basescan.org',
    rpcs: ['https://base-rpc.publicnode.com', 'https://mainnet.base.org', 'https://base.drpc.org'],
    tokens: [
      { address: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913', symbol: 'USDC', decimals: 6 },
      { address: '0x4200000000000000000000000000000000000006', symbol: 'WETH', decimals: 18 }
    ]
  },
  {
    id: 56, key: 'bsc', name: 'BNB Chain', testnet: false, native: 'BNB', llama: 'bsc', explorer: 'https://bscscan.com',
    rpcs: ['https://bsc-rpc.publicnode.com', 'https://bsc-dataseed.bnbchain.org'],
    tokens: [
      // Binance-peg stablecoins on BNB Chain have 18 decimals
      { address: '0x55d398326f99059fF775485246999027B3197955', symbol: 'USDT', decimals: 18 },
      { address: '0x8AC76a51cc950d9822D68b83fE1Ad97B32Cd580d', symbol: 'USDC', decimals: 18 }
    ]
  },
  {
    id: 137, key: 'polygon', name: 'Polygon', testnet: false, native: 'POL', llama: 'polygon', explorer: 'https://polygonscan.com',
    rpcs: ['https://polygon-bor-rpc.publicnode.com', 'https://polygon.drpc.org'],
    tokens: [
      { address: '0x3c499c542cEF5E3811e1192ce70d8cC03d5c3359', symbol: 'USDC', decimals: 6 },
      { address: '0xc2132D05D31c914a87C6611C10748AEb04B58e8F', symbol: 'USDT', decimals: 6 },
      { address: '0x7ceB23fD6bC0adD59E62ac25578270cFf1b9f619', symbol: 'WETH', decimals: 18 }
    ]
  },
  {
    id: 10, key: 'optimism', name: 'Optimism', testnet: false, native: 'ETH', llama: 'optimism', explorer: 'https://optimistic.etherscan.io',
    rpcs: ['https://optimism-rpc.publicnode.com', 'https://mainnet.optimism.io'],
    tokens: [
      { address: '0x0b2C639c533813f4Aa9D7837CAf62653d097Ff85', symbol: 'USDC', decimals: 6 },
      { address: '0x94b008aA00579c1307B0EF2c499aD98a8ce58e58', symbol: 'USDT', decimals: 6 },
      { address: '0x4200000000000000000000000000000000000006', symbol: 'WETH', decimals: 18 }
    ]
  },
  {
    id: 43114, key: 'avalanche', name: 'Avalanche', testnet: false, native: 'AVAX', llama: 'avax', explorer: 'https://snowtrace.io', noSimulate: true,
    rpcs: ['https://avalanche-c-chain-rpc.publicnode.com', 'https://api.avax.network/ext/bc/C/rpc'],
    tokens: [
      { address: '0xB97EF9Ef8734C71904D8002F8b6Bc66Dd9c48a6E', symbol: 'USDC', decimals: 6 },
      { address: '0x9702230A8Ea53601f5cD2dc00fDBc13d4dF4A8c7', symbol: 'USDT', decimals: 6 }
    ]
  },
  {
    id: 999, key: 'hyperevm', name: 'HyperEVM', testnet: false, native: 'HYPE', llama: 'hyperliquid', explorer: 'https://hyperevmscan.io',
    // RPCs with eth_simulateV1 first; the official one has no simulation
    rpcs: ['https://rpc.hyperlend.finance', 'https://hyperliquid.drpc.org', 'https://rpc.hyperliquid.xyz/evm'],
    tokens: [
      { address: '0xB8CE59FC3717ada4C02eaDF9682A9e934F625ebb', symbol: 'USDT0', decimals: 6 },
      { address: '0xb88339CB7199b77E23DB6E890353E22632Ba630f', symbol: 'USDC', decimals: 6 },
      { address: '0x5555555555555555555555555555555555555555', symbol: 'WHYPE', decimals: 18 }
    ]
  },
  {
    // Gnosis Chain: xDAI pays the fee. RPCs checked keyless in November 2026 (eth_chainId 0x64, eth_simulateV1 and
    // eth_getLogs over 600k blocks on the first two; publicnode caps logs at 10k blocks). The Blockscout API
    // (gnosis.blockscout.com) now redirects to gnosisscan.io behind a browser check, so no explorer token search:
    // the list below, the person's tokens and the last shown ones. Tokens: docs.gnosispay.com
    // (concepts/safe/tokens-and-chains-supported) for EURe, GBPe and USDC.e (Circle's bridged USDC, the one Gnosis Pay
    // spends), docs.gnosischain.com (Usefulcontracts, omnibridge) for WXDAI, GNO and the old USDC, and LI.FI's list.
    // EURe and GBPe are Monerium's v2 contracts; v1 shares their ledger, so it is never listed beside them.
    id: 100, key: 'gnosis', name: 'Gnosis', testnet: false, native: 'xDAI', llama: 'gnosis', explorer: 'https://gnosisscan.io',
    rpcs: ['https://rpc.gnosischain.com', 'https://rpc.gnosis.gateway.fm', 'https://gnosis-rpc.publicnode.com'],
    tokens: [
      { address: '0x2a22f9c3b484c3629090FeED35F17Ff8F88f76F0', symbol: 'USDC.e', decimals: 6 },
      { address: '0x420CA0f9B9b604cE0fd9C18EF134C705e5Fa3430', symbol: 'EURe', decimals: 18 },
      { address: '0x8E34bfEC4f6Eb781f9743D9b4af99CD23F9b7053', symbol: 'GBPe', decimals: 18 },
      { address: '0x4ECaBa5870353805a9F068101A40E0f32ed605C6', symbol: 'USDT', decimals: 6 },
      { address: '0xDDAfbb505ad214D7b80b1f830fcCc89B60fb7A83', symbol: 'USDC', decimals: 6 },
      { address: '0xe91D153E0b41518A2Ce8Dd3D7944Fa863463a97d', symbol: 'WXDAI', decimals: 18 },
      { address: '0x6A023CCd1ff6F2045C3309768eAd9E68F978f6e1', symbol: 'WETH', decimals: 18 },
      { address: '0x9C58BAcC331c9aa871AFD802DB6379a98e80CEdb', symbol: 'GNO', decimals: 18 }
    ]
  },
  {
    id: 11155111, key: 'sepolia', name: 'Sepolia', testnet: true, native: 'ETH', explorer: 'https://sepolia.etherscan.io',
    rpcs: ['https://ethereum-sepolia-rpc.publicnode.com', 'https://sepolia.drpc.org'],
    tokens: [{ address: '0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238', symbol: 'USDC', decimals: 6 }]
  },
  {
    id: 46630, key: 'robinhood-testnet', name: 'Robinhood Chain Testnet', testnet: true, native: 'ETH', explorer: 'https://explorer.testnet.chain.robinhood.com',
    rpcs: ['https://rpc.testnet.chain.robinhood.com'],
    tokens: []
  },
  {
    id: 421614, key: 'arbitrum-sepolia', name: 'Arbitrum Sepolia', testnet: true, native: 'ETH', explorer: 'https://sepolia.arbiscan.io',
    rpcs: ['https://sepolia-rollup.arbitrum.io/rpc', 'https://arbitrum-sepolia-rpc.publicnode.com'],
    tokens: [{ address: '0x75faf114eafb1BDbe2F0316DF893fd58CE46AA4d', symbol: 'USDC', decimals: 6 }]
  },
  {
    id: 84532, key: 'base-sepolia', name: 'Base Sepolia', testnet: true, native: 'ETH', explorer: 'https://sepolia.basescan.org',
    rpcs: ['https://sepolia.base.org', 'https://base-sepolia-rpc.publicnode.com'],
    tokens: [{ address: '0x036CbD53842c5426634e7929541eC2318f3dCF7e', symbol: 'USDC', decimals: 6 }]
  },
  {
    id: 97, key: 'bsc-testnet', name: 'BNB Testnet', testnet: true, native: 'tBNB', explorer: 'https://testnet.bscscan.com',
    rpcs: ['https://bsc-testnet-rpc.publicnode.com', 'https://data-seed-prebsc-1-s1.bnbchain.org:8545'],
    tokens: []
  },
  {
    id: 80002, key: 'polygon-amoy', name: 'Polygon Amoy', testnet: true, native: 'POL', explorer: 'https://amoy.polygonscan.com',
    rpcs: ['https://polygon-amoy-bor-rpc.publicnode.com', 'https://rpc-amoy.polygon.technology'],
    tokens: [{ address: '0x41E94Eb019C0762f9Bfcf9Fb1E58725BfB0e7582', symbol: 'USDC', decimals: 6 }]
  },
  {
    id: 11155420, key: 'optimism-sepolia', name: 'OP Sepolia', testnet: true, native: 'ETH', explorer: 'https://sepolia-optimism.etherscan.io',
    rpcs: ['https://optimism-sepolia-rpc.publicnode.com', 'https://sepolia.optimism.io'],
    tokens: [{ address: '0x5fd84259d66Cd46123540766Be93DFE6D43130D7', symbol: 'USDC', decimals: 6 }]
  },
  {
    id: 998, key: 'hyperevm-testnet', name: 'HyperEVM Testnet', testnet: true, native: 'HYPE', explorer: 'https://testnet.purrsec.com',
    rpcs: ['https://rpc.hyperliquid-testnet.xyz/evm'],
    tokens: []
  },
  {
    id: 43113, key: 'avalanche-fuji', name: 'Avalanche Fuji', testnet: true, native: 'AVAX', explorer: 'https://testnet.snowtrace.io', noSimulate: true,
    rpcs: ['https://avalanche-fuji-c-chain-rpc.publicnode.com', 'https://api.avax-test.network/ext/bc/C/rpc'],
    tokens: [{ address: '0x5425890298aed601595a70AB815c96711a31Bc65', symbol: 'USDC', decimals: 6 }]
  }
]

/** Local anvil for tests only: never offered in the UI. */
export const ANVIL: EvmChain = { id: 31337, key: 'anvil', name: 'Anvil', testnet: true, native: 'ETH', explorer: '', rpcs: ['http://127.0.0.1:8545'], tokens: [] }

/** Networks the user added in the settings (any EVM chain by its RPC), and networks the user switched off. */
let custom: EvmChain[] = []
let off = new Set<number>()
export function setUserChains(list: EvmChain[], hidden: number[] = []) {
  custom = list.filter((c) => !EVM_CHAINS.some((b) => b.id === c.id))
  off = new Set(hidden)
}
export const allChains = () => [...EVM_CHAINS, ...custom]
export const evmChain = (id: number) => allChains().find((c) => c.id === id) || (id === ANVIL.id ? ANVIL : undefined)
/** Switched-on chains of the current mode: mainnets when `mainnet` is true, their testnets otherwise. */
export const chainsFor = (mainnet: boolean) => allChains().filter((c) => c.testnet !== mainnet && !off.has(c.id))

/** Checks a user-supplied RPC before the network is added: it must answer with the expected chain id. */
export async function probeEvmRpc(url: string, timeoutMs = 8000): Promise<number> {
  if (!/^https:\/\/\S+$/.test(url.trim()) && !/^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?\b/.test(url.trim())) throw new Error('The RPC address must start with https://')
  const r = await fetch(url.trim(), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'eth_chainId', params: [] }), signal: AbortSignal.timeout(timeoutMs) })
  const j = await r.json().catch(() => null)
  if (!j?.result) throw new Error('The RPC did not answer eth_chainId')
  return parseInt(j.result, 16)
}
