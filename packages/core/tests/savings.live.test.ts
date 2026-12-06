// "Savings" against the real networks, read-only (SAVINGS_LIVE=1): every Aave address of the catalogue is what it
// says it is, and the protocols' APIs answer the way the wallet reads them. Nothing is signed or sent.
import { describe, expect, it } from 'vitest'
import { parseAbi } from 'viem'
import { client } from '../src/evm/ops'
import { aaveReserves, GATEWAY_ABI } from '../src/savings/aave'
import { AAVE_MARKETS, savingsCoin } from '../src/savings/catalog'
import { jitoApy, jupLendTokens, kaminoReserves, solanaQuotes } from '../src/savings/solana'

const ATOKEN_ABI = parseAbi(['function UNDERLYING_ASSET_ADDRESS() view returns (address)', 'function POOL() view returns (address)'])

describe.skipIf(!process.env.SAVINGS_LIVE)('savings, live and read-only', () => {
  for (const m of AAVE_MARKETS)
    it(`Aave ${m.network}: the gateway wraps into the listed coin, every asset has its reserve and aToken on this Pool`, async () => {
      const c = client(m.chainId)
      expect(String(await c.readContract({ address: m.gateway, abi: GATEWAY_ABI, functionName: 'getWETHAddress' })).toLowerCase()).toBe(m.wrapped.address.toLowerCase())
      const reserves = await aaveReserves(m, true)
      for (const a of [...m.stables, m.wrapped]) {
        const r = reserves.get(a.address.toLowerCase())
        expect(r, a.symbol).toBeDefined()
        expect(r!.active, a.symbol).toBe(true)
        expect(String(await c.readContract({ address: r!.aToken, abi: ATOKEN_ABI, functionName: 'UNDERLYING_ASSET_ADDRESS' })).toLowerCase()).toBe(a.address.toLowerCase())
        expect(String(await c.readContract({ address: r!.aToken, abi: ATOKEN_ABI, functionName: 'POOL' })).toLowerCase()).toBe(m.pool.toLowerCase())
        const dec = await c.readContract({ address: a.address, abi: parseAbi(['function decimals() view returns (uint8)']), functionName: 'decimals' })
        expect(Number(dec), a.symbol).toBe(a.decimals)
      }
    })
  it('Solana: Kamino main market reserves, Jupiter Lend vaults and Jito yield', async () => {
    const k = await kaminoReserves()
    expect(k.size).toBe(2)
    const j = await jupLendTokens()
    expect(j.some((t) => t.assetAddress === savingsCoin('sol:USDC')!.asset)).toBe(true)
    const q = await solanaQuotes(savingsCoin('sol:USDC')!)
    expect(q.filter((x) => x.ok).length).toBe(2)
    expect(await jitoApy()).toBeGreaterThan(0.01)
  })
})
