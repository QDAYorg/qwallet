// "Held" and "Invested" where the wallet's own history cannot tell: Loopscale's API gives each deposit's and loan's
// start time with its PnL; Pendle's PnL API lists the wallet's transactions in every Pendle market on every chain
// (Arbitrum, Base and BNB Chain have no keyless history source of their own). The answers below are shaped like the
// real ones (recorded 21.11.2026) with made-up addresses; fetch is a stub, nothing reaches the network.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { loopscale } from '../src/positions/providers/loopscale'
import { pendle, pendleNumbers, type PendleTx } from '../src/positions/providers/pendle'
import type { ProviderCtx } from '../src/positions/providers/types'

const SOL_OWNER = 'Owner1111111111111111111111111111111111111'
const EVM_OWNER = '0x00000000000000000000000000000000000000e1'
const MARKET = '0x00000000000000000000000000000000000000a1'
const OTHER_MARKET = '0x00000000000000000000000000000000000000a2'
const USDC = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v'
const EHYUSD = 'HnnGv3HrSqjRpgdFmx7vQGjntNEoex1SU4e9Lxcxuihz'
const HYUSD = '5YMkXAYccHSGnHn9nob9xEvv6Pvka9DZWH7nTbotTu9E'
const VAULT_START = 1_794_190_297
const LOAN_START = 1_791_188_705

const ctx = (x: Partial<ProviderCtx['wallet']>): ProviderCtx => ({ wallet: { id: 'me', label: 'x', color: '#fff', ...x }, keys: {} })
let routes: [RegExp, (url: string, body?: any) => unknown][] = []
beforeEach(() => {
  routes = []
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      const r = routes.find(([re]) => re.test(url))
      if (!r) return new Response('{}', { status: 404 })
      return new Response(JSON.stringify(r[1](url, init?.body ? JSON.parse(String(init.body)) : undefined)))
    })
  )
})
afterEach(() => vi.unstubAllGlobals())

/* ---------- Loopscale ---------- */
const lsVault = { vaultAddress: 'Vault111', principalMint: USDC, startTime: VAULT_START, lastInteractedTime: VAULT_START, positionValueUsd: 1318.57, deployedValueUsd: 808, pnlUsd: 8.56, baseApy: 0.0425, rewardApy: 0.0341, totalApy: 0.0766 }
const lsLoop = {
  loan: { address: 'Loan111', borrower: SOL_OWNER, startTime: LOAN_START, closed: false },
  ledgers: [{ principalMint: USDC, startTime: LOAN_START, endTime: LOAN_START + 40 * 86400, apy: 68500, lqtRatios: [850000], isLoop: 1 }],
  collateral: [{ assetIdentifier: EHYUSD, assetMint: EHYUSD, amount: 194787723 }],
  collateralBreakdown: [{ assetIdentifier: EHYUSD, usd: 294.27 }],
  collateralYieldPct: 0.0659,
  principalMint: USDC,
  collateralUsd: 294.27,
  principalUsd: 143.07,
  interestAccruedUsd: 0.02,
  pnlUsd: 0.55
}
const loopscaleRoutes = (loans: unknown[]) => {
  routes.push(
    [/lending_vaults\/user\/v2$/, () => ({ items: [lsVault] })],
    [/loans\/info$/, () => ({ items: loans })],
    [/lending_vaults\/pnl\/rewards$/, () => ({ Vault111: { Stake1: { [HYUSD]: { pendingRewards: 4_290_000 } } } })],
    [/lending_vaults\/info$/, () => ({ lendVaults: [{ vault: { address: 'Vault111' }, vaultMetadata: { name: 'USDC Hylo' } }] })],
    [
      /lite-api\.jup\.ag\/tokens/,
      () => [
        { id: USDC, symbol: 'USDC', decimals: 6, usdPrice: 1 },
        { id: EHYUSD, symbol: 'eHYUSD', decimals: 6, usdPrice: 1.5107 },
        { id: HYUSD, symbol: 'hyUSD', decimals: 6, usdPrice: 1 }
      ]
    ],
    [/lite-api\.jup\.ag\/price/, () => ({})]
  )
}

describe('Loopscale: since when, from its own API', () => {
  it('a vault deposit, its rewards and a loop get their start dates beside the PnL', async () => {
    loopscaleRoutes([lsLoop])
    const { positions } = await loopscale.run(ctx({ sol: SOL_OWNER }))
    const vault = positions.find((x) => x.kind === 'vault')!
    expect(vault).toMatchObject({ label: 'USDC Hylo', since: VAULT_START, earned: 8.56 })
    expect(vault.invested).toBeCloseTo(1318.57 - 8.56)
    expect(positions.find((x) => x.kind === 'reward')).toMatchObject({ since: VAULT_START, invested: 0 })
    const loop = positions.find((x) => x.kind === 'loop')!
    expect(loop).toMatchObject({ since: LOAN_START, earned: 0.55 })
  })
  it('a loan that is not a loop dates its collateral; a missing or impossible time stays empty', async () => {
    const plain = { ...lsLoop, loan: { ...lsLoop.loan, startTime: 0 }, ledgers: [{ ...lsLoop.ledgers[0], isLoop: 0, startTime: 'soon' }] }
    loopscaleRoutes([plain, { ...lsLoop, loan: { ...lsLoop.loan, startTime: undefined }, ledgers: [{ ...lsLoop.ledgers[0], isLoop: 0 }] }])
    const { positions } = await loopscale.run(ctx({ sol: SOL_OWNER }))
    const col = positions.filter((x) => x.kind === 'supply')
    expect(col.map((x) => x.since)).toEqual([undefined, LOAN_START])
    // debt has no "Held"
    expect(positions.filter((x) => x.kind === 'borrow').every((x) => x.since === undefined)).toBe(true)
  })
})

/* ---------- Pendle ---------- */
const part = (unit: number, usd: number) => ({ unit, spent_v2: { usd, asset: usd, eth: 0 } })
const none = part(0, 0)
const tx = (timestamp: string, action: string, lp: [number, number], profit = 0, market = MARKET, chainId = 42161): PendleTx => ({ chainId, market, timestamp, action, ptData: none, ytData: none, lpData: part(...lp), profit: { usd: profit } })
/** an LP on Arbitrum: two deposits, most of it taken out with a profit, then put back in (newest first, as the API) */
const ARB_TXS: PendleTx[] = [
  tx('2026-11-10T14:31:43.000Z', 'addLiquiditySingleToken', [238.87123085518215, 525.706315189829]),
  tx('2026-11-08T18:17:07.000Z', 'redeemMarketRewards', [1, 2.1738511751190006], 0.00297488171339467),
  tx('2026-11-08T18:17:07.000Z', 'removeLiquiditySingleToken', [1, 2.1738511751190006], 2.739365082160789),
  tx('2026-11-07T20:16:08.000Z', 'redeemMarketRewards', [118.04525852206534, 256.61], 0.127),
  tx('2026-11-07T20:16:08.000Z', 'removeLiquiditySingleToken', [118.04525852206534, 256.61], 0.404),
  tx('2026-10-02T21:06:37.000Z', 'addLiquiditySingleToken', [138.04525852206535, 300.09]),
  tx('2026-09-30T11:02:22.000Z', 'addLiquiditySingleToken', [46.052056103323636, 100.02]),
  // another market, fully closed: not this position's
  tx('2026-09-01T10:00:00.000Z', 'removeLiquiditySingleToken', [0, 0], 1, OTHER_MARKET)
]
const RAW_LP = '238871230855182142794'

describe('Pendle: what was put in, earned and since when, from its PnL API', () => {
  it('an LP: since the deposit that opened the holding, cost minus the profit already taken out', () => {
    const n = pendleNumbers(ARB_TXS, 42161, MARKET, 'lp', RAW_LP, 525.63)!
    expect(n.since).toBe(Date.parse('2026-09-30T11:02:22.000Z') / 1000)
    const taken = 0.00297488171339467 + 2.739365082160789 + 0.127 + 0.404
    expect(n.invested).toBeCloseTo(525.706315189829 - taken, 6)
    expect(n.earned).toBeCloseTo(525.63 - (525.706315189829 - taken), 6)
  })
  it('a holding closed to zero and opened again counts from the new deposit', () => {
    const txs = [
      tx('2026-11-05T00:00:00.000Z', 'addLiquiditySingleToken', [100, 200]),
      tx('2026-10-01T00:00:00.000Z', 'removeLiquiditySingleToken', [0, 0], 5),
      tx('2026-09-01T00:00:00.000Z', 'addLiquiditySingleToken', [50, 100])
    ]
    const n = pendleNumbers(txs, 42161, MARKET, 'lp', '100000000000000000000', 201)!
    expect(n).toEqual({ invested: 200, earned: 1, since: Date.parse('2026-11-05T00:00:00.000Z') / 1000 })
  })
  it('no numbers when the books do not match the balance, on another chain, or when they look incomplete', () => {
    // LP tokens moved in from outside Pendle: the books say 238.87, the wallet holds 300
    expect(pendleNumbers(ARB_TXS, 42161, MARKET, 'lp', '300000000000000000000', 525.63)).toBeUndefined()
    expect(pendleNumbers(ARB_TXS, 1, MARKET, 'lp', RAW_LP, 525.63)).toBeUndefined()
    expect(pendleNumbers(ARB_TXS, 42161, MARKET, 'pt', RAW_LP, 525.63)).toBeUndefined()
    // the value is far from what went in: something is missing
    expect(pendleNumbers(ARB_TXS, 42161, MARKET, 'lp', RAW_LP, 5000)).toBeUndefined()
  })
  it('a PT of a 6-decimal asset matches its balance; profit is not split when the market’s parts were mixed', () => {
    const mixed: PendleTx[] = [
      { chainId: 8453, market: MARKET, timestamp: '2026-11-02T00:00:00.000Z', ptData: part(100, 98), ytData: none, lpData: part(10, 20), profit: { usd: 3 } },
      { chainId: 8453, market: MARKET, timestamp: '2026-11-01T00:00:00.000Z', ptData: part(100, 98), ytData: none, lpData: none, profit: { usd: 0 } }
    ]
    expect(pendleNumbers(mixed, 8453, MARKET, 'pt', '100000000', 99)).toEqual({ invested: 98, earned: 1, since: Date.parse('2026-11-01T00:00:00.000Z') / 1000 })
  })

  it('the provider puts them on the positions of every chain, and dates the rewards', async () => {
    routes.push(
      [/pnl\/transactions/, () => ({ total: ARB_TXS.length, results: ARB_TXS })],
      [
        /dashboard\/positions\/database/,
        () => ({ positions: [{ chainId: 42161, openPositions: [{ marketId: `42161-${MARKET}`, pt: { valuation: 0, balance: '0' }, yt: { valuation: 0, balance: '0', claimTokenAmounts: [] }, lp: { valuation: 525.63, balance: RAW_LP, claimTokenAmounts: [] } }] }] })
      ],
      [/\/v1\/42161\/markets\//, () => ({ pt: { simpleName: 'PT sUSDai (USDai)', address: '0x00000000000000000000000000000000000000b1', proIcon: 'https://icons/pt' }, expiry: '2027-02-19T00:00:00.000Z' })],
      [/\/v2\/42161\/markets\//, () => ({ aggregatedApy: 0.12 })]
    )
    const { positions } = await pendle.run(ctx({ evm: EVM_OWNER }))
    expect(positions).toHaveLength(1)
    expect(positions[0]).toMatchObject({ chain: 'arbitrum', kind: 'lp', label: 'LP sUSDai (USDai)', receiptMint: MARKET, since: Date.parse('2026-09-30T11:02:22.000Z') / 1000 })
    expect(positions[0].invested).toBeGreaterThan(520)
    expect(positions[0].earned).toBeCloseTo(3.2, 1)
  })
  it('the positions still come when the PnL API is down (no numbers then)', async () => {
    routes.push(
      [/pnl\/transactions/, () => ({ error: 'down' })],
      [/dashboard\/positions\/database/, () => ({ positions: [{ chainId: 42161, openPositions: [{ marketId: `42161-${MARKET}`, lp: { valuation: 525.63, balance: RAW_LP } }] }] })],
      [/markets/, () => ({})]
    )
    const { positions } = await pendle.run(ctx({ evm: EVM_OWNER }))
    expect(positions).toHaveLength(1)
    expect(positions[0].usd).toBe(525.63)
    expect([positions[0].invested, positions[0].earned, positions[0].since]).toEqual([undefined, undefined, undefined])
  })
})
