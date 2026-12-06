// EVM networks read directly over public RPCs (no API keys), with a few well-known tokens per chain.
import { createPublicClient, fallback, http, type PublicClient } from 'viem'

export interface EvmChain {
  key: string
  id: number
  rpcs: string[]
  nativeSymbol: string
  nativePriceId: string // DefiLlama coin id
  llama: string // DefiLlama chain prefix for token prices
  tokens: `0x${string}`[] // well-known ERC-20s checked for wallet balances
}

export const EVM_CHAINS: EvmChain[] = [
  {
    key: 'ethereum', id: 1, nativeSymbol: 'ETH', nativePriceId: 'coingecko:ethereum', llama: 'ethereum',
    rpcs: ['https://ethereum-rpc.publicnode.com', 'https://eth.drpc.org', 'https://cloudflare-eth.com'],
    tokens: [
      '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48', '0xdAC17F958D2ee523a2206206994597C13D831ec7', '0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2',
      '0x2260FAC5E5542a773Aa44fBCfeDf7C193bc2C599', '0x6B175474E89094C44Da98b954EedeAC495271d0F', '0xae7ab96520DE3A18E5e111B5EaAb095312D7fE84',
      '0x7f39C581F595B53c5cb19bD0b3f8dA6c935E2Ca0', '0x4c9EDD5852cd905f086C759E8383e09bff1E68B3', '0x9D39A5DE30e57443BfF2A8307A4256c8797A3497',
      '0xCd5fE23C85820F7B72D0926FC9b05b43E359b7ee', '0xcbB7C0000aB88B473b1f5aFd9ef808440eed33Bf', '0xdC035D45d973E3EC169d2276DDab16f1e407384F',
      '0x808507121B80c02388fAd14726482e061B8da827', '0x57e114B691Db790C35207b2e685D4A43181e6061', '0x1f9840a85d5aF5bf1D1762F925BDADdC4201F984',
      '0x7Fc66500c84A76Ad7e9c93437bFc5Ac33E2DDaE9', '0x514910771AF9Ca656af840dff83E8264EcF986CA', '0x6982508145454Ce325dDbE47a25d4ec3d2311933',
      '0xDBDC1Ef57537E34680B898E1FEBD3D68c7389bCB', '0x48f9e38f3070AD8945DFEae3FA70987722E3D89c', '0xa3931d71877C0E7a3148CB7Eb4463524FEc27fbD'
    ]
  },
  {
    key: 'arbitrum', id: 42161, nativeSymbol: 'ETH', nativePriceId: 'coingecko:ethereum', llama: 'arbitrum',
    rpcs: ['https://arbitrum-one-rpc.publicnode.com', 'https://arb1.arbitrum.io/rpc', 'https://arbitrum.drpc.org'],
    tokens: [
      '0xaf88d065e77c8cC2239327C5EDb3A432268e5831', '0xFF970A61A04b1cA14834A43f5dE4533eBDDB5CC8', '0xFd086bC7CD5C481DCC9C85ebE478A1C0b69FCbb9',
      '0x82aF49447D8a07e3bd95BD0d56f35241523fBab1', '0x2f2a2543B76A4166549F7aaB2e75Bef0aefC5B0f', '0x912CE59144191C1204E64559FE8253a0e49E6548',
      '0x5979D7b546E38E414F7E9822514be443A4800529', '0x0c880f6761F1af8d9Aa9C466984b80DAb9a8c9e8', '0xfc5A1A6EB076a2C7aD06eD22C90d7E710E35ad0a',
      '0xDA10009cBd5D07dd0CeCc66161FC93D7c9000da1'
    ]
  },
  {
    key: 'base', id: 8453, nativeSymbol: 'ETH', nativePriceId: 'coingecko:ethereum', llama: 'base',
    rpcs: ['https://base-rpc.publicnode.com', 'https://mainnet.base.org', 'https://base.drpc.org'],
    tokens: [
      '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913', '0x4200000000000000000000000000000000000006', '0xcbB7C0000aB88B473b1f5aFd9ef808440eed33Bf',
      '0x2Ae3F1Ec7F1F5012CFEab0185bfc7aa3cf0DEc22', '0x940181a94A35A4569E4529A3CDfB74e38FD98631', '0xd9aAEc86B65D86f6A7B5B1b0c42FFA531710b6CA',
      '0xc1CBa3fCea344f92D9239c08C0568f6F2F0ee452', '0x50c5725949A6F0c72E6C4a641F24049A917DB0Cb'
    ]
  },
  {
    key: 'optimism', id: 10, nativeSymbol: 'ETH', nativePriceId: 'coingecko:ethereum', llama: 'optimism',
    rpcs: ['https://optimism-rpc.publicnode.com', 'https://mainnet.optimism.io', 'https://optimism.drpc.org'],
    tokens: [
      '0x0b2C639c533813f4Aa9D7837CAf62653d097Ff85', '0x94b008aA00579c1307B0EF2c499aD98a8ce58e58', '0x4200000000000000000000000000000000000006',
      '0x4200000000000000000000000000000000000042', '0x7F5c764cBc14f9669B88837ca1490cCa17c31607'
    ]
  },
  {
    key: 'polygon', id: 137, nativeSymbol: 'POL', nativePriceId: 'coingecko:polygon-ecosystem-token', llama: 'polygon',
    rpcs: ['https://polygon-bor-rpc.publicnode.com', 'https://polygon-rpc.com', 'https://polygon.drpc.org'],
    tokens: [
      '0x3c499c542cEF5E3811e1192ce70d8cC03d5c3359', '0x2791Bca1f2de4661ED88A30C99A7a9449Aa84174', '0xc2132D05D31c914a87C6611C10748AEb04B58e8F',
      '0x7ceB23fD6bC0adD59E62ac25578270cFf1b9f619', '0x0d500B1d8E8eF31E21C99d1Db9A6444d3ADf1270'
    ]
  },
  {
    key: 'bsc', id: 56, nativeSymbol: 'BNB', nativePriceId: 'coingecko:binancecoin', llama: 'bsc',
    rpcs: ['https://bsc-rpc.publicnode.com', 'https://bsc-dataseed.bnbchain.org', 'https://bsc.drpc.org'],
    tokens: [
      '0x55d398326f99059fF775485246999027B3197955', '0x8AC76a51cc950d9822D68b83fE1Ad97B32Cd580d', '0xbb4CdB9CBd36B01bD1cBaEBF2De08d9173bc095c',
      '0x2170Ed0880ac9A755fd29B2688956BD959F933F8', '0x7130d2A12B9BCbFAe4f2634d864A1Ee1Ce3Ead9c', '0x0E09FaBB73Bd3Ade0a17ECC321fD13a19e81cE82'
    ]
  },
  {
    key: 'avalanche', id: 43114, nativeSymbol: 'AVAX', nativePriceId: 'coingecko:avalanche-2', llama: 'avax',
    rpcs: ['https://avalanche-c-chain-rpc.publicnode.com', 'https://api.avax.network/ext/bc/C/rpc'],
    tokens: ['0xB97EF9Ef8734C71904D8002F8b6Bc66Dd9c48a6E', '0x9702230A8Ea53601f5cD2dc00fDBc13d4dF4A8c7', '0xB31f66AA3C1e785363F0875A1B74E27b85FD66c7']
  },
  {
    key: 'linea', id: 59144, nativeSymbol: 'ETH', nativePriceId: 'coingecko:ethereum', llama: 'linea',
    rpcs: ['https://linea-rpc.publicnode.com', 'https://rpc.linea.build'],
    tokens: ['0x176211869cA2b568f2A7D4EE941E073a821EE1ff', '0xe5D7C2a44FfDDf6b295A15c148167daaAf5Cf34f']
  },
  {
    key: 'scroll', id: 534352, nativeSymbol: 'ETH', nativePriceId: 'coingecko:ethereum', llama: 'scroll',
    rpcs: ['https://scroll-rpc.publicnode.com', 'https://rpc.scroll.io'],
    tokens: ['0x06eFdBFf2a14a7c8E15944D1F4A48F9F95F663A4', '0x5300000000000000000000000000000000000004']
  },
  {
    key: 'zksync', id: 324, nativeSymbol: 'ETH', nativePriceId: 'coingecko:ethereum', llama: 'era',
    rpcs: ['https://mainnet.era.zksync.io', 'https://zksync.drpc.org'],
    tokens: []
  },
  {
    key: 'gnosis', id: 100, nativeSymbol: 'xDAI', nativePriceId: 'coingecko:xdai', llama: 'xdai',
    rpcs: ['https://gnosis-rpc.publicnode.com', 'https://rpc.gnosischain.com'],
    tokens: []
  },
  {
    key: 'sonic', id: 146, nativeSymbol: 'S', nativePriceId: 'coingecko:sonic-3', llama: 'sonic',
    rpcs: ['https://rpc.soniclabs.com', 'https://sonic-rpc.publicnode.com'],
    tokens: ['0x29219dd400f2Bf60E5a23d13Be72B486D4038894']
  },
  {
    key: 'mantle', id: 5000, nativeSymbol: 'MNT', nativePriceId: 'coingecko:mantle', llama: 'mantle',
    rpcs: ['https://mantle-rpc.publicnode.com', 'https://rpc.mantle.xyz'],
    tokens: []
  },
  {
    key: 'berachain', id: 80094, nativeSymbol: 'BERA', nativePriceId: 'coingecko:berachain-bera', llama: 'berachain',
    rpcs: ['https://berachain-rpc.publicnode.com', 'https://rpc.berachain.com'],
    tokens: []
  },
  {
    key: 'unichain', id: 130, nativeSymbol: 'ETH', nativePriceId: 'coingecko:ethereum', llama: 'unichain',
    rpcs: ['https://unichain-rpc.publicnode.com', 'https://mainnet.unichain.org'],
    tokens: []
  },
  {
    key: 'hyperevm', id: 999, nativeSymbol: 'HYPE', nativePriceId: 'coingecko:hyperliquid', llama: 'hyperliquid',
    rpcs: ['https://rpc.hyperliquid.xyz/evm', 'https://hyperliquid.drpc.org'],
    tokens: []
  },
  {
    key: 'xlayer', id: 196, nativeSymbol: 'OKB', nativePriceId: 'coingecko:okb', llama: 'xlayer',
    rpcs: ['https://rpc.xlayer.tech', 'https://xlayerrpc.okx.com'],
    tokens: []
  }
]

const clients = new Map<string, PublicClient>()

export function evmClient(key: string): PublicClient {
  let c = clients.get(key)
  if (!c) {
    const ch = EVM_CHAINS.find((x) => x.key === key)
    if (!ch) throw new Error(`unknown EVM chain ${key}`)
    c = createPublicClient({
      chain: {
        id: ch.id,
        name: ch.key,
        nativeCurrency: { name: ch.nativeSymbol, symbol: ch.nativeSymbol, decimals: 18 },
        rpcUrls: { default: { http: ch.rpcs } },
        contracts: { multicall3: { address: '0xcA11bde05977b3631167028862bE2a173976CA11' } }
      },
      batch: { multicall: { wait: 16, batchSize: 4096 } },
      transport: fallback(ch.rpcs.map((u) => http(u, { timeout: 20000, retryCount: 1 })), { rank: false })
    }) as PublicClient
    clients.set(key, c)
  }
  return c
}

export const ERC20_ABI = [
  { type: 'function', name: 'balanceOf', stateMutability: 'view', inputs: [{ name: 'a', type: 'address' }], outputs: [{ type: 'uint256' }] },
  { type: 'function', name: 'decimals', stateMutability: 'view', inputs: [], outputs: [{ type: 'uint8' }] },
  { type: 'function', name: 'symbol', stateMutability: 'view', inputs: [], outputs: [{ type: 'string' }] }
] as const
