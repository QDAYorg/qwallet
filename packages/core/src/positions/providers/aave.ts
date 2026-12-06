// Aave v3 and Spark, read straight from the Pool contracts over public RPC (no API).
import { formatUnits, parseAbi, type Address } from 'viem'
import { evmClient } from '../evmChains'
import { pool } from '../net'
import { llamaLogo, makePosition, proto, type Provider } from './types'
import type { Position } from '../shared/types'

interface Market {
  chain: string
  name: string
  pool: Address
  brand: 'aave' | 'spark'
}

const MARKETS: Market[] = [
  { chain: 'ethereum', name: 'Core', pool: '0x87870Bca3F3fD6335C3F4ce8392D69350B4fA4E2', brand: 'aave' },
  { chain: 'ethereum', name: 'Prime', pool: '0x4e033931ad43597d96D6bcc25c280717730B58B1', brand: 'aave' },
  { chain: 'ethereum', name: 'EtherFi', pool: '0x0AA97c284e98396202b6A04024F5E2c65026F3c0', brand: 'aave' },
  { chain: 'arbitrum', name: 'Core', pool: '0x794a61358D6845594F94dc1DB02A252b5b4814aD', brand: 'aave' },
  { chain: 'optimism', name: 'Core', pool: '0x794a61358D6845594F94dc1DB02A252b5b4814aD', brand: 'aave' },
  { chain: 'polygon', name: 'Core', pool: '0x794a61358D6845594F94dc1DB02A252b5b4814aD', brand: 'aave' },
  { chain: 'avalanche', name: 'Core', pool: '0x794a61358D6845594F94dc1DB02A252b5b4814aD', brand: 'aave' },
  { chain: 'base', name: 'Core', pool: '0xA238Dd80C259a72e81d7e4664a9801593F98d1c5', brand: 'aave' },
  { chain: 'bsc', name: 'Core', pool: '0x6807dc923806fE8Fd134338EABCA509979a7e0cB', brand: 'aave' },
  { chain: 'gnosis', name: 'Core', pool: '0xb50201558B00496A145fE76f7424749556E326D8', brand: 'aave' },
  { chain: 'scroll', name: 'Core', pool: '0x11fCfe756c05AD438e312a7fd934381537D3cFfe', brand: 'aave' },
  { chain: 'linea', name: 'Core', pool: '0xc47b8C00b0f69a36fa203Ffeac0334874574a8Ac', brand: 'aave' },
  { chain: 'sonic', name: 'Core', pool: '0x5362dBb1e601abF3a4c14c22ffEdA64042E5eAA3', brand: 'aave' },
  { chain: 'ethereum', name: 'Spark', pool: '0xC13e21B648A5Ee794902342038FF3aDAB66BE987', brand: 'spark' },
  { chain: 'gnosis', name: 'Spark', pool: '0x2Dae5307c5E3FD1CF5A72Cb6F698f915860607e0', brand: 'spark' }
]

const POOL_ABI = parseAbi([
  'function getReservesList() view returns (address[])',
  'function ADDRESSES_PROVIDER() view returns (address)',
  'function getUserAccountData(address) view returns (uint256 totalCollateralBase, uint256 totalDebtBase, uint256 availableBorrowsBase, uint256 currentLiquidationThreshold, uint256 ltv, uint256 healthFactor)',
  'function getReserveData(address) view returns ((uint256 configuration, uint128 liquidityIndex, uint128 currentLiquidityRate, uint128 variableBorrowIndex, uint128 currentVariableBorrowRate, uint128 currentStableBorrowRate, uint40 lastUpdateTimestamp, uint16 id, address aTokenAddress, address stableDebtTokenAddress, address variableDebtTokenAddress, address interestRateStrategyAddress, uint128 accruedToTreasury, uint128 unbacked, uint128 isolationModeTotalDebt))'
])
const PROVIDER_ABI = parseAbi(['function getPriceOracle() view returns (address)'])
const ORACLE_ABI = parseAbi(['function getAssetsPrices(address[]) view returns (uint256[])', 'function BASE_CURRENCY_UNIT() view returns (uint256)'])
const TOKEN_ABI = parseAbi(['function balanceOf(address) view returns (uint256)', 'function decimals() view returns (uint8)', 'function symbol() view returns (string)'])

interface Reserve {
  asset: Address
  aToken: Address
  vDebt: Address
  sDebt: Address
  liqRate: bigint
  borrowRate: bigint
}
const reserveCache = new Map<string, { t: number; reserves: Reserve[]; oracle: Address }>()

async function marketReserves(m: Market) {
  const key = m.chain + m.pool
  const c = reserveCache.get(key)
  if (c && Date.now() - c.t < 30 * 60_000) return c
  const client = evmClient(m.chain)
  const [list, provider] = await Promise.all([
    client.readContract({ address: m.pool, abi: POOL_ABI, functionName: 'getReservesList' }),
    client.readContract({ address: m.pool, abi: POOL_ABI, functionName: 'ADDRESSES_PROVIDER' })
  ])
  const [datas, oracle] = await Promise.all([
    client.multicall({ allowFailure: true, contracts: list.map((a) => ({ address: m.pool, abi: POOL_ABI, functionName: 'getReserveData', args: [a] }) as const) }),
    client.readContract({ address: provider, abi: PROVIDER_ABI, functionName: 'getPriceOracle' })
  ])
  const reserves: Reserve[] = []
  datas.forEach((d, i) => {
    if (d.status !== 'success') return
    const r = d.result as any
    reserves.push({ asset: list[i], aToken: r.aTokenAddress, vDebt: r.variableDebtTokenAddress, sDebt: r.stableDebtTokenAddress, liqRate: r.currentLiquidityRate, borrowRate: r.currentVariableBorrowRate })
  })
  const v = { t: Date.now(), reserves, oracle }
  reserveCache.set(key, v)
  return v
}

const RAY = 1e27
const SECONDS = 31_536_000
const aprToApy = (rate: bigint) => {
  const apr = Number(rate) / RAY
  return Math.pow(1 + apr / SECONDS, SECONDS) - 1
}

async function scanMarket(m: Market, user: Address, walletId: string): Promise<Position[]> {
  const client = evmClient(m.chain)
  const { reserves, oracle } = await marketReserves(m)
  const calls = reserves.flatMap((r) => [
    { address: r.aToken, abi: TOKEN_ABI, functionName: 'balanceOf', args: [user] } as const,
    { address: r.vDebt, abi: TOKEN_ABI, functionName: 'balanceOf', args: [user] } as const
  ])
  const [bals, account] = await Promise.all([
    client.multicall({ allowFailure: true, contracts: calls }),
    client.readContract({ address: m.pool, abi: POOL_ABI, functionName: 'getUserAccountData', args: [user] })
  ])
  const held: { r: Reserve; supply: bigint; debt: bigint }[] = []
  reserves.forEach((r, i) => {
    const s = bals[2 * i]
    const d = bals[2 * i + 1]
    const supply = s.status === 'success' ? (s.result as bigint) : 0n
    const debt = d.status === 'success' ? (d.result as bigint) : 0n
    if (supply > 0n || debt > 0n) held.push({ r, supply, debt })
  })
  if (!held.length) return []
  const assets = held.map((h) => h.r.asset)
  const [meta, prices, unit] = await Promise.all([
    client.multicall({
      allowFailure: true,
      contracts: assets.flatMap((a) => [
        { address: a, abi: TOKEN_ABI, functionName: 'decimals' } as const,
        { address: a, abi: TOKEN_ABI, functionName: 'symbol' } as const
      ])
    }),
    client.readContract({ address: oracle, abi: ORACLE_ABI, functionName: 'getAssetsPrices', args: [assets] }),
    client.readContract({ address: oracle, abi: ORACLE_ABI, functionName: 'BASE_CURRENCY_UNIT' }).catch(() => 100000000n)
  ])
  const hfRaw = account[5]
  const hf = account[1] > 0n ? Number(formatUnits(hfRaw, 18)) : undefined
  const brandName = m.brand === 'spark' ? 'Spark' : 'Aave V3'
  const protocol = proto(brandName, { id: m.brand, logo: llamaLogo(m.brand === 'spark' ? 'spark' : 'aave-v3'), url: m.brand === 'spark' ? 'https://app.spark.fi' : 'https://app.aave.com' })
  const out: Position[] = []
  held.forEach((h, i) => {
    const dec = Number(meta[2 * i].status === 'success' ? meta[2 * i].result : 18)
    const sym = String(meta[2 * i + 1].status === 'success' ? meta[2 * i + 1].result : '?')
    const price = Number(prices[i]) / Number(unit)
    const label = m.name !== 'Core' && m.name !== 'Spark' ? `${m.name} market` : undefined
    if (h.supply > 0n) {
      const amount = Number(formatUnits(h.supply, dec))
      out.push(makePosition({ walletId, source: 'aave', chain: m.chain, protocol, kind: 'supply', label, tokens: [{ symbol: sym, amount, price, usd: amount * price, address: h.r.asset }], apy: aprToApy(h.r.liqRate), healthFactor: hf, shareToken: h.r.aToken }))
    }
    if (h.debt > 0n) {
      const amount = Number(formatUnits(h.debt, dec))
      out.push(makePosition({ walletId, source: 'aave', chain: m.chain, protocol, kind: 'borrow', label, tokens: [{ symbol: sym, amount, price, usd: amount * price, address: h.r.asset }], apy: aprToApy(h.r.borrowRate), healthFactor: hf }))
    }
  })
  return out
}

export const aave: Provider = {
  id: 'aave',
  name: 'Aave V3 + Spark (on-chain)',
  tier: 'native',
  skip: (ctx) => (!ctx.wallet.evm ? 'no EVM address' : null),
  async run(ctx) {
    const user = ctx.wallet.evm as Address
    const errors: string[] = []
    const res = await pool(MARKETS, 5, async (m) => {
      try {
        return await scanMarket(m, user, ctx.wallet.id)
      } catch (e) {
        errors.push(`${m.chain}/${m.name}`)
        return []
      }
    })
    if (errors.length === MARKETS.length) throw new Error('RPC nodes are not responding')
    return { positions: res.flat(), note: errors.length ? `no response: ${errors.join(', ')}` : undefined }
  }
}

/** Which chains this provider covers, for de-duplication against aggregators. */
export const AAVE_COVERAGE = MARKETS.map((m) => `${m.chain}:${m.brand}`)
