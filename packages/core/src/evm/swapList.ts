// Common tokens per network for the swap pickers: the wallet's own coins come first, then these. Addresses and
// logos from LI.FI's token list (verified entries), November 2026. Logos of the main coins are bundled in the apps,
// so those rows carry none. Kept apart from swapTokens.ts so the popup loads this list only with the swap screen.
import { LIFI_NATIVE, type SwapToken } from './swapTokens'

type Row = [address: string, symbol: string, decimals: number, name: string, logo?: string]
const EVM: Record<number, Row[]> = {
  1: [
    ['0x0000000000000000000000000000000000000000', 'ETH', 18, 'ETH'],
    ['0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48', 'USDC', 6, 'USD Coin'],
    ['0xdAC17F958D2ee523a2206206994597C13D831ec7', 'USDT', 6, 'USDT'],
    ['0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2', 'WETH', 18, 'WETH'],
    ['0x6B175474E89094C44Da98b954EedeAC495271d0F', 'DAI', 18, 'DAI Stablecoin', 'https://raw.githubusercontent.com/trustwallet/assets/master/blockchains/ethereum/assets/0x6B175474E89094C44Da98b954EedeAC495271d0F/logo.png'],
    ['0x2260FAC5E5542a773Aa44fBCfeDf7C193bc2C599', 'WBTC', 8, 'WBTC', 'https://raw.githubusercontent.com/trustwallet/assets/master/blockchains/ethereum/assets/0x2260FAC5E5542a773Aa44fBCfeDf7C193bc2C599/logo.png'],
    ['0xcbB7C0000aB88B473b1f5aFd9ef808440eed33Bf', 'cbBTC', 8, 'Coinbase Wrapped BTC', 'https://static.debank.com/image/eth_token/logo_url/0xcbb7c0000ab88b473b1f5afd9ef808440eed33bf/a4ae837a6ca2fc45f07a74898cc4ba45.png'],
    ['0x7f39C581F595B53c5cb19bD0b3f8dA6c935E2Ca0', 'wstETH', 18, 'Wrapped liquid staked Ether 2.0', 'https://static.debank.com/image/eth_token/logo_url/0x7f39c581f595b53c5cb19bd0b3f8da6c935e2ca0/d0405a0d11669d4e75286d8dd808e19b.png'],
    ['0x4c9EDD5852cd905f086C759E8383e09bff1E68B3', 'USDe', 18, 'USDe', 'https://static.debank.com/image/eth_token/logo_url/0x4c9edd5852cd905f086c759e8383e09bff1e68b3/1228d6e73f70f37ec1f6fe02a3bbe6ff.png'],
    ['0x514910771AF9Ca656af840dff83E8264EcF986CA', 'LINK', 18, 'Chainlink', 'https://static.debank.com/image/eth_token/logo_url/0x514910771af9ca656af840dff83e8264ecf986ca/69425617db0ef93a7c21c4f9b81c7ca5.png'],
    ['0x1f9840a85d5aF5bf1D1762F925BDADdC4201F984', 'UNI', 18, 'Uniswap', 'https://static.debank.com/image/eth_token/logo_url/0x1f9840a85d5af5bf1d1762f925bdaddc4201f984/fcee0c46fc9864f48ce6a40ed1cdd135.png'],
    ['0x7Fc66500c84A76Ad7e9c93437bFc5Ac33E2DDaE9', 'AAVE', 18, 'Aave', 'https://static.debank.com/image/eth_token/logo_url/0x7fc66500c84a76ad7e9c93437bfc5ac33e2ddae9/7baf403c819f679dc1c6571d9d978f21.png'],
    ['0xbe042e9d09CB588331Ff911c2B46FD833A3E5bd6', 'PEPE', 18, 'Pepe Community', 'https://static.debank.com/image/eth_token/logo_url/0xbe042e9d09cb588331ff911c2b46fd833a3e5bd6/dacbe23c16c0ad7f76812d31eb1c28a3.png']
  ],
  10: [
    ['0x0000000000000000000000000000000000000000', 'ETH', 18, 'ETH'],
    ['0x0b2C639c533813f4Aa9D7837CAf62653d097Ff85', 'USDC', 6, 'USD Coin'],
    ['0x94b008aA00579c1307B0EF2c499aD98a8ce58e58', 'USDT', 6, 'USDT'],
    ['0x01bFF41798a0BcF287b996046Ca68b395DbC1071', 'USDT0', 6, 'USD₮0'],
    ['0x4200000000000000000000000000000000000006', 'WETH', 18, 'Wrapped ETH'],
    ['0x4200000000000000000000000000000000000042', 'OP', 18, 'OPTIMISM', 'https://optimistic.etherscan.io/token/images/optimism_32.png'],
    ['0x68f180fcCe6836688e9084f035309E29Bf0A2095', 'WBTC', 8, 'WBTC', 'https://raw.githubusercontent.com/trustwallet/assets/master/blockchains/ethereum/assets/0x2260FAC5E5542a773Aa44fBCfeDf7C193bc2C599/logo.png'],
    ['0xDA10009cBd5D07dd0CeCc66161FC93D7c9000da1', 'DAI', 18, 'DAI Stablecoin', 'https://raw.githubusercontent.com/trustwallet/assets/master/blockchains/ethereum/assets/0x6B175474E89094C44Da98b954EedeAC495271d0F/logo.png'],
    ['0x1F32b1c2345538c0c6f582fCB022739c4A194Ebb', 'wstETH', 18, 'Superbridge Bridged wstETH (Opti', 'https://static.debank.com/image/op_token/logo_url/0x1f32b1c2345538c0c6f582fcb022739c4a194ebb/7e931af8cb34b6f5671ca2eb1b847849.png'],
    ['0x9560e827aF36c94D2Ac33a39bCE1Fe78631088Db', 'VELO', 18, 'Velodrome Finance', 'https://static.debank.com/image/op_token/logo_url/0x9560e827af36c94d2ac33a39bce1fe78631088db/433c39cc788f0e5e31cb00dddd8b3c53.png']
  ],
  56: [
    ['0x0000000000000000000000000000000000000000', 'BNB', 18, 'BNB'],
    ['0x55d398326f99059fF775485246999027B3197955', 'USDT', 18, 'USDT'],
    ['0x8AC76a51cc950d9822D68b83fE1Ad97B32Cd580d', 'USDC', 18, 'USD Coin'],
    ['0xbb4CdB9CBd36B01bD1cBaEBF2De08d9173bc095c', 'WBNB', 18, 'WBNB', 'https://static.debank.com/image/coin/logo_url/bnb/9784283a36f23a58982fc964574ea530.png'],
    ['0x7130d2A12B9BCbFAe4f2634d864A1Ee1Ce3Ead9c', 'BTCB', 18, 'Binance Bitcoin', 'https://static.debank.com/image/bsc_token/logo_url/0x7130d2a12b9bcbfae4f2634d864a1ee1ce3ead9c/6f9302fa889419e4ce8745931d2e19bf.png'],
    ['0xc5f0f7b66764F6ec8C8Dff7BA683102295E16409', 'FDUSD', 18, 'FDUSD', 'https://static.debank.com/image/eth_token/logo_url/0xc5f0f7b66764f6ec8c8dff7ba683102295e16409/9c61b134f82d8780005895d8fb6b19ab.png'],
    ['0x8d0D000Ee44948FC98c9B98A4FA4921476f08B0d', 'USD1', 18, 'USD1', 'https://static.debank.com/image/eth_token/logo_url/0x8d0d000ee44948fc98c9b98a4fa4921476f08b0d/20466428407a585c38e7141a7bf5e100.png']
  ],
  137: [
    ['0x0000000000000000000000000000000000000000', 'POL', 18, 'Polygon Ecosystem Token'],
    ['0x3c499c542cEF5E3811e1192ce70d8cC03d5c3359', 'USDC', 6, 'USD Coin'],
    ['0xc2132D05D31c914a87C6611C10748AEb04B58e8F', 'USDT', 6, 'USDT'],
    ['0x7ceB23fD6bC0adD59E62ac25578270cFf1b9f619', 'WETH', 18, 'Wrapped Ether'],
    ['0x0d500B1d8E8eF31E21C99d1Db9A6444d3ADf1270', 'WPOL', 18, 'WPOL', 'https://static.debank.com/image/matic_token/logo_url/0x0d500b1d8e8ef31e21c99d1db9a6444d3adf1270/f6e604ba0324726a3d687c618aa4f163.png'],
    ['0x1BFD67037B42Cf73acF2047067bd4F2C47D9BfD6', 'WBTC', 8, 'WBTC', 'https://raw.githubusercontent.com/trustwallet/assets/master/blockchains/ethereum/assets/0x2260FAC5E5542a773Aa44fBCfeDf7C193bc2C599/logo.png'],
    ['0x8f3Cf7ad23Cd3CaDbD9735AFf958023239c6A063', 'DAI', 18, '(PoS) DAI Stablecoin', 'https://raw.githubusercontent.com/trustwallet/assets/master/blockchains/ethereum/assets/0x6B175474E89094C44Da98b954EedeAC495271d0F/logo.png'],
    ['0x53E0bca35eC356BD5ddDFebbD1Fc0fD03FaBad39', 'LINK', 18, 'Chainlink', 'https://static.debank.com/image/matic_token/logo_url/0x53e0bca35ec356bd5dddfebbd1fc0fd03fabad39/cef6e0d1f77e59becae308dad59a5377.png'],
    ['0xD6DF932A45C0f255f85145f286eA0b292B21C90B', 'AAVE', 18, 'Aave', 'https://static.debank.com/image/matic_token/logo_url/0xd6df932a45c0f255f85145f286ea0b292b21c90b/9ac673ff449bb7b8fbc8b8119caf4a1f.png']
  ],
  999: [
    ['0x0000000000000000000000000000000000000000', 'HYPE', 18, 'HYPE'],
    ['0xB8CE59FC3717ada4C02eaDF9682A9e934F625ebb', 'USDT0', 6, 'USD₮0'],
    ['0xb88339CB7199b77E23DB6E890353E22632Ba630f', 'USDC', 6, 'USDC'],
    ['0x5555555555555555555555555555555555555555', 'WHYPE', 18, 'Wrapped HYPE'],
    ['0xBe6727B535545C67d5cAa73dEa54865B92CF7907', 'UETH', 18, 'Unit Ethereum', 'https://static.debank.com/image/hyper_token/logo_url/0xbe6727b535545c67d5caa73dea54865b92cf7907/c3d23de18dc7c3c3c77208c886e8e392.png'],
    ['0x9FDBdA0A5e284c32744D2f17Ee5c74B284993463', 'UBTC', 8, 'Unit Bitcoin', 'https://static.debank.com/image/hyper_token/logo_url/0x9fdbda0a5e284c32744d2f17ee5c74b284993463/0e625d069e829a7e3aa6ef5ea569ae59.png'],
    ['0xfD739d4e423301CE9385c1fb8850539D657C296D', 'kHYPE', 18, 'Kinetiq Staked HYPE', 'https://static.debank.com/image/hyper_token/logo_url/0xfd739d4e423301ce9385c1fb8850539d657c296d/c80ab8cb672513f5d9831c6a538f4cf5.png'],
    ['0xfFaa4a3D97fE9107Cef8a3F48c069F577Ff76cC1', 'stHYPE', 18, 'Staked HYPE', 'https://static.debank.com/image/hyper_token/logo_url/0xffaa4a3d97fe9107cef8a3f48c069f577ff76cc1/2b4b9aeb0f707e33e511fa7276610bd6.png']
  ],
  8453: [
    ['0x0000000000000000000000000000000000000000', 'ETH', 18, 'ETH'],
    ['0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913', 'USDC', 6, 'USD Coin'],
    ['0x4200000000000000000000000000000000000006', 'WETH', 18, 'Wrapped Ether'],
    ['0xcbB7C0000aB88B473b1f5aFd9ef808440eed33Bf', 'cbBTC', 8, 'Coinbase Wrapped BTC', 'https://static.debank.com/image/base_token/logo_url/0xcbb7c0000ab88b473b1f5afd9ef808440eed33bf/a4ae837a6ca2fc45f07a74898cc4ba45.png'],
    ['0x2Ae3F1Ec7F1F5012CFEab0185bfc7aa3cf0DEc22', 'cbETH', 18, 'Coinbase Wrapped Staked ETH', 'https://static.debank.com/image/eth_token/logo_url/0xbe9895146f7af43049ca1c1ae358b0541ea49704/1f287272a7d8439af0f6b281ebf0143e.png'],
    ['0x940181a94A35A4569E4529A3CDfB74e38FD98631', 'AERO', 18, 'Aerodrome Finance', 'https://static.debank.com/image/base_token/logo_url/0x940181a94a35a4569e4529a3cdfb74e38fd98631/bb455b8557be5d08ad67f4314f899e15.png'],
    ['0x50c5725949A6F0c72E6C4a641F24049A917DB0Cb', 'DAI', 18, 'DAI Stablecoin', 'https://raw.githubusercontent.com/trustwallet/assets/master/blockchains/ethereum/assets/0x6B175474E89094C44Da98b954EedeAC495271d0F/logo.png'],
    ['0x0b3e328455c4059EEb9e3f84b5543F74E24e7E1b', 'VIRTUAL', 18, 'Virtuals Protocol', 'https://static.debank.com/image/eth_token/logo_url/0x44ff8620b8ca30902395a7bd3f2407e1a091bf73/cbb70834d9442214c846833e47648255.png'],
    ['0x4ed4E862860beD51a9570b96d89aF5E1B0Efefed', 'DEGEN', 18, 'Degen', 'https://coin-images.coingecko.com/coins/images/34515/large/android-chrome-512x512.png?1706198225']
  ],
  42161: [
    ['0x0000000000000000000000000000000000000000', 'ETH', 18, 'ETH'],
    ['0xaf88d065e77c8cC2239327C5EDb3A432268e5831', 'USDC', 6, 'USD Coin'],
    ['0xFd086bC7CD5C481DCC9C85ebE478A1C0b69FCbb9', 'USDT0', 6, 'USD₮0'],
    ['0x82aF49447D8a07e3bd95BD0d56f35241523fBab1', 'WETH', 18, 'WETH'],
    ['0x912CE59144191C1204E64559FE8253a0e49E6548', 'ARB', 18, 'Arbitrum', 'https://static.debank.com/image/coin/logo_url/arbitrum/854f629937ce94bebeb2cd38fb336de7.png'],
    ['0x2f2a2543B76A4166549F7aaB2e75Bef0aefC5B0f', 'WBTC', 8, 'WBTC', 'https://raw.githubusercontent.com/trustwallet/assets/master/blockchains/ethereum/assets/0x2260FAC5E5542a773Aa44fBCfeDf7C193bc2C599/logo.png'],
    ['0xDA10009cBd5D07dd0CeCc66161FC93D7c9000da1', 'DAI', 18, 'DAI Stablecoin', 'https://raw.githubusercontent.com/trustwallet/assets/master/blockchains/ethereum/assets/0x6B175474E89094C44Da98b954EedeAC495271d0F/logo.png'],
    ['0x5d3a1Ff2b6BAb83b63cd9AD0787074081a52ef34', 'USDe', 18, 'USDe', 'https://static.debank.com/image/eth_token/logo_url/0x4c9edd5852cd905f086c759e8383e09bff1e68b3/734064e545eabfc501b9d0e752644b7d.png'],
    ['0xf97f4df75117a78c1A5a0DBb814Af92458539FB4', 'LINK', 18, 'ChainLink Token', 'https://static.debank.com/image/arb_token/logo_url/0xf97f4df75117a78c1a5a0dbb814af92458539fb4/69425617db0ef93a7c21c4f9b81c7ca5.png'],
    ['0xfc5A1A6EB076a2C7aD06eD22C90d7E710E35ad0a', 'GMX', 18, 'GMX', 'https://static.debank.com/image/arb_token/logo_url/0xfc5a1a6eb076a2c7ad06ed22c90d7e710e35ad0a/b4e362278f64a738b878e5393fa29837.png'],
    ['0x0c880f6761F1af8d9Aa9C466984b80DAb9a8c9e8', 'PENDLE', 18, 'Pendle', 'https://static.debank.com/image/arb_token/logo_url/0x0c880f6761f1af8d9aa9c466984b80dab9a8c9e8/b9351f830cd0a6457e489b8c685f29ad.png']
  ],
  100: [
    ['0x0000000000000000000000000000000000000000', 'xDAI', 18, 'xDAI'],
    ['0x2a22f9c3b484c3629090FeED35F17Ff8F88f76F0', 'USDC.e', 6, 'Bridged USD Coin'],
    ['0x420CA0f9B9b604cE0fd9C18EF134C705e5Fa3430', 'EURe', 18, 'Monerium EURe', 'https://docs.monerium.com/img/tokens/eure.svg'],
    ['0x8E34bfEC4f6Eb781f9743D9b4af99CD23F9b7053', 'GBPe', 18, 'Monerium GBPe'],
    ['0x4ECaBa5870353805a9F068101A40E0f32ed605C6', 'USDT', 6, 'USDT'],
    ['0xDDAfbb505ad214D7b80b1f830fcCc89B60fb7A83', 'USDC', 6, 'USD Coin'],
    ['0xe91D153E0b41518A2Ce8Dd3D7944Fa863463a97d', 'WXDAI', 18, 'WXDAI', 'https://static.debank.com/image/xdai_token/logo_url/0xe91d153e0b41518a2ce8dd3d7944fa863463a97d/3fedab836c5425fc3fc2eb542c34c81a.png'],
    ['0x6A023CCd1ff6F2045C3309768eAd9E68F978f6e1', 'WETH', 18, 'Wrapped Ether'],
    ['0x9C58BAcC331c9aa871AFD802DB6379a98e80CEdb', 'GNO', 18, 'Gnosis Token', 'https://static.debank.com/image/xdai_token/logo_url/0x9c58bacc331c9aa871afd802db6379a98e80cedb/69e5fedeca09913fe078a8dca5b7c0d3.png'],
    ['0xaf204776c7245bF4147c2612BF6e5972Ee483701', 'sDAI', 18, 'Savings xDAI', 'https://static.debank.com/image/xdai_token/logo_url/0xaf204776c7245bf4147c2612bf6e5972ee483701/8230d73bf3b22b0b095a61c79fd02a5b.png']
  ],
  43114: [
    ['0x0000000000000000000000000000000000000000', 'AVAX', 18, 'AVAX'],
    ['0xB97EF9Ef8734C71904D8002F8b6Bc66Dd9c48a6E', 'USDC', 6, 'USD Coin'],
    ['0x9702230A8Ea53601f5cD2dc00fDBc13d4dF4A8c7', 'USDt', 6, 'TetherToken'],
    ['0xB31f66AA3C1e785363F0875A1B74E27b85FD66c7', 'WAVAX', 18, 'Wrapped AVAX', 'https://static.debank.com/image/avax_token/logo_url/0xb31f66aa3c1e785363f0875a1b74e27b85fd66c7/753d82f0137617110f8dec56309b4065.png'],
    ['0x49D5c2BdFfac6CE2BFdB6640F4F80f226bc10bAB', 'WETH.e', 18, 'Wrapped Ether', 'https://raw.githubusercontent.com/trustwallet/assets/master/blockchains/ethereum/assets/0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2/logo.png'],
    ['0x152b9d0FdC40C096757F570A51E494bd4b943E50', 'BTC.b', 8, 'Bitcoin', 'https://static.debank.com/image/avax_token/logo_url/0x152b9d0fdc40c096757f570a51e494bd4b943e50/2411fb147c1cc4328edff5d204f09f80.png'],
    ['0x6e84a6216eA6dACC71eE8E6b0a5B7322EEbC0fDd', 'JOE', 18, 'JoeToken', 'https://static.debank.com/image/avax_token/logo_url/0x6e84a6216ea6dacc71ee8e6b0a5b7322eebc0fdd/25f094b523a2d6c51e084eeb8f60dd2f.png']
  ]
}
const SOLANA: Row[] = [
  ['SOL', 'SOL', 9, 'Solana'],
  ['EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v', 'USDC', 6, 'USD Coin'],
  ['Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB', 'USDT', 6, 'USDT']
]

/** Common tokens of a network: EVM chain id, or 'solana'. */
export function swapTokens(net: number | 'solana'): SwapToken[] {
  if (net === 'solana') return SOLANA.map(([id, symbol, decimals, name]) => ({ chain: 'solana', id, symbol, decimals, name }))
  return (EVM[net] || []).map(([a, symbol, decimals, name, icon]) => ({ chain: 'evm', chainId: net, id: a === LIFI_NATIVE ? 'native' : a, symbol, decimals, name, icon }))
}
