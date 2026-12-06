// Home's split: "Wallet" is base money by a positive list, DeFi is what a position stands for or what the tracker's
// own rule calls a yield token, and anything else the person holds (a memecoin, an unknown mint) stays in the wallet.
// The rows are built like the wallet's balance rows for a real mixed wallet (public token mints only).
import { describe, expect, it } from 'vitest'
import { byValue, classifyHolding, defiCover, holdingKey, isBaseCoin, splitHome, yieldTokenOf, type HoldingAsset } from '../src/holdings'
import type { ShownPortfolio, ShownPosition } from '../src/positions/shown'

const sol = (id: string, symbol: string, usd: number | undefined, x: Partial<HoldingAsset> = {}): HoldingAsset => ({ chain: 'solana', id, symbol, amount: '1000', ui: '1', usd, ...x })
const evm = (chainId: number, id: string, symbol: string, usd: number | undefined, x: Partial<HoldingAsset> = {}): HoldingAsset => ({ chain: 'evm', chainId, id, symbol, amount: '1000', ui: '1', usd, ...x })

const SOL = sol('SOL', 'SOL', 1.67)
const USDC = sol('EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v', 'USDC', 1178.91, { name: 'USD Coin', tags: ['verified', 'stable'] })
const USDT = sol('Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB', 'USDT', 0.0001, { tags: ['verified', 'stable'] })
const SUSDU = sol('9iq5Q33RSiz1WcupHAQKbHBZkpn92UxBG2HfPWAZhMCa', 'sUSDu', 810.41, { name: 'Staked USDu', tags: ['verified', 'token-2022'] })
const EHYUSD = sol('HnnGv3HrSqjRpgdFmx7vQGjntNEoex1SU4e9Lxcxuihz', 'eHYUSD', 0.6, { name: 'Earn Hylo USD', tags: ['verified', 'yb'] })
const JITO = sol('J1toso1uCk3RLmjorhTtrVwY9HJ7X8V9yYac6Y7kGCPn', 'JitoSOL', 300, { name: 'Jito Staked SOL', tags: ['lst', 'verified'] })
const XHYPE = sol('7ga6rtE9qSb3wdEiDCpTu2kHqoGVfT52jD8ign1rYTvx', 'xHYPE', 36.5, { name: 'Hylo Leveraged HYPE', tags: ['verified'] })
const MEME = sol('DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263', 'BONK', 12.3, { name: 'Bonk', tags: ['verified', 'community'] })
// a mint Jupiter does not know: no name, no price
const TRANCHE = sol('G64HTm5asciRE78KqN8GZodhkDmP4TFyN6drzmWAwr6n', 'G64H…', undefined)
const ETH = evm(1, 'native', 'ETH', 1.15)
const ETH_ARB = evm(42161, 'native', 'ETH', 0.65)
const USDC_BASE = evm(8453, '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913', 'USDC', 0.08)
const PLP = evm(1, '0xD44f2630260FF3805d7Cb317d4F6740b0044c408', 'PLP-siUSD-7JAN2027', 704.99, { name: 'PLP Staked infiniFi USD 7JAN2027' })
const PENDLE = evm(1, '0x808507121B80c02388fAd14726482e061B8da827', 'PENDLE', 0.004, { name: 'Pendle' })
const SUSDE = evm(1, '0x9D39A5DE30e57443BfF2A8307A4256c8797A3497', 'sUSDe', 50, { name: 'Staked USDe' })
const AUSDC = evm(1, '0x98C23E9d8f34FEFb1B7BD6a91B7FF122F4e16F5c', 'aEthUSDC', 20, { name: 'Aave Ethereum USDC' })
const SPAM = evm(10, '0xcd6676FdeF7AC562B240D99C887C2738B9512069', 'www.poks.top', undefined, { name: 'www.poks.top - reward here', spam: true })
const BTC: HoldingAsset = { chain: 'bitcoin', id: 'BTC', symbol: 'BTC', amount: '1', ui: '0.00000001', usd: 3700 }
const USDT_TRON: HoldingAsset = { chain: 'tron', id: 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t', symbol: 'USDT', amount: '1', ui: '980', usd: 980 }
const TON: HoldingAsset = { chain: 'ton', id: 'TON', symbol: 'TON', amount: '1', ui: '150', usd: 465 }

const shownPos = (x: Partial<ShownPosition> & { usd: number; protocol: ShownPosition['protocol'] }): ShownPosition => ({ id: x.key || 'p', key: 'p', source: 'kamino', chain: 'solana', kind: 'vault', tokens: [], seenAt: 0, ...x })
const portfolio = (positions: ShownPosition[], held: string[]): ShownPortfolio => ({ at: 0, positions, failed: [], kept: 0, held })

describe('base money is a positive list', () => {
  it('native coins, major stablecoins and wrapped base coins on every network', () => {
    for (const a of [SOL, USDC, USDT, ETH, ETH_ARB, USDC_BASE, BTC, USDT_TRON, TON, sol('cbbtcf3aa214zXHbiAZQwf4122FBYbraNdFqgw4iMij', 'cbBTC', 1), evm(1, '0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2', 'WETH', 1), evm(999, '0x5555555555555555555555555555555555555555', 'WHYPE', 1)])
      expect(isBaseCoin(a), a.symbol).toBe(true)
  })
  it('never a staked or yield version, a protocol stablecoin or a token that only copies a ticker', () => {
    for (const a of [SUSDU, EHYUSD, JITO, SUSDE, PLP, XHYPE, sol('5YMkXAYccHSGnHn9nob9xEvv6Pvka9DZWH7nTbotTu9E', 'hyUSD', 10, { tags: ['stable'] }), sol('FakeUSDC1111111111111111111111111111111111', 'USDC', 5, { tags: ['stable'] }), evm(1, '0x1111111111111111111111111111111111111111', 'USDC', 5)])
      expect(isBaseCoin(a), a.symbol).toBe(false)
  })
})

describe('what goes to DeFi', () => {
  it('the tracker’s yield rule (Jupiter tags, the name) and known yield ERC-20s, with the protocol when the token says it', () => {
    expect(yieldTokenOf(SUSDU)).toEqual({})
    expect(yieldTokenOf(EHYUSD)).toEqual({})
    expect(yieldTokenOf(JITO)).toEqual({})
    expect(yieldTokenOf(SUSDE)).toEqual({ protocol: 'ethena' })
    expect(yieldTokenOf(PLP)).toEqual({ protocol: 'pendle' })
    expect(yieldTokenOf(AUSDC)).toEqual({ protocol: 'aave' })
  })
  it('an unknown memecoin, a leveraged token, a governance token and a mint nobody knows stay in the wallet', () => {
    for (const a of [MEME, XHYPE, PENDLE, TRANCHE]) expect(classifyHolding(a, defiCover(null)), a.symbol).toBe('other')
  })
  it('a token a DeFi position stands for goes to DeFi even when its own data says nothing', () => {
    const cover = defiCover(portfolio([], [holdingKey(TRANCHE)!]))
    expect(classifyHolding(TRANCHE, cover)).toBe('defi')
    expect(holdingKey(TRANCHE)).toBe('solana|G64HTm5asciRE78KqN8GZodhkDmP4TFyN6drzmWAwr6n')
    expect(holdingKey(PLP)).toBe('ethereum|0xd44f2630260ff3805d7cb317d4f6740b0044c408')
    expect(holdingKey(SOL)).toBe('solana|native')
  })
  it('base money never goes to DeFi, even when a position lists it', () => {
    expect(classifyHolding(USDC, defiCover(portfolio([], [holdingKey(USDC)!])))).toBe('base')
  })
})

describe('Home split', () => {
  const rows = [PENDLE, SUSDU, TRANCHE, MEME, USDT, ETH_ARB, SOL, USDC, SPAM, PLP, ETH, EHYUSD, XHYPE, USDC_BASE, { ...SOL, chain: 'solana', id: 'zero', symbol: 'ZERO', amount: '0' }]
  // what the DeFi tab found last time: sUSDu at its exact rate, the Exponent tranche, the Pendle LP, a Kamino deposit
  const defi = portfolio(
    [
      shownPos({ key: 'u', source: 'solana-wallet', usd: 811.2, protocol: { id: 'unitas', name: 'Unitas' }, held: holdingKey(SUSDU) }),
      shownPos({ key: 'x', source: 'exponent', usd: 662.4, protocol: { id: 'exponent', name: 'Exponent' }, held: holdingKey(TRANCHE) }),
      shownPos({ key: 'pl', source: 'pendle', chain: 'ethereum', kind: 'lp', usd: 705.3, protocol: { id: 'pendle', name: 'Pendle' }, held: holdingKey(PLP) }),
      shownPos({ key: 'k', source: 'kamino', kind: 'supply', usd: 400, protocol: { id: 'kamino', name: 'Kamino' } }),
      shownPos({ key: 'kd', source: 'kamino', kind: 'borrow', usd: -100, protocol: { id: 'kamino', name: 'Kamino' } })
    ],
    [holdingKey(SUSDU)!, holdingKey(TRANCHE)!, holdingKey(PLP)!, holdingKey(EHYUSD)!]
  )
  it('"Wallet" holds base money only, highest value first; other tokens are listed apart; DeFi rows leave Home', () => {
    const s = splitHome(rows, defi, { mainnet: true })
    expect(s.base.map((a) => a.symbol + (a.chainId || ''))).toEqual(['USDC', 'SOL', 'ETH1', 'ETH42161', 'USDC8453', 'USDT'])
    expect(s.other.map((a) => a.symbol)).toEqual(['xHYPE', 'BONK', 'PENDLE', 'www.poks.top'])
    expect(s.defi.map((a) => a.symbol).sort()).toEqual(['G64H…', 'PLP-siUSD-7JAN2027', 'eHYUSD', 'sUSDu'])
    expect(s.loose).toEqual([])
  })
  it('counts every coin once: base and other at their price, DeFi at the positions’ value, debt subtracted', () => {
    const s = splitHome(rows, defi, { mainnet: true })
    const wallet = 1178.91 + 1.67 + 1.15 + 0.65 + 0.08 + 0.0001 + 36.5 + 12.3 + 0.004
    expect(s.walletUsd).toBeCloseTo(wallet, 6)
    expect(s.baseUsd).toBeCloseTo(1178.91 + 1.67 + 1.15 + 0.65 + 0.08 + 0.0001, 6)
    expect(s.otherUsd).toBeCloseTo(36.5 + 12.3 + 0.004, 6)
    expect(s.defiUsd).toBeCloseTo(811.2 + 662.4 + 705.3 + 400 - 100, 6)
    expect(s.totalUsd).toBeCloseTo(s.walletUsd + s.defiUsd, 6)
    // sUSDu is counted at the position's exact rate, never also at its market price
    expect(s.totalUsd).toBeLessThan(wallet + 811.2 + 662.4 + 705.3 + 300 + 1)
  })
  it('before the DeFi tab ever loaded, yield tokens are DeFi at their market value and nothing is lost', () => {
    const s = splitHome(rows, null, { mainnet: true })
    expect(s.defi.map((a) => a.symbol).sort()).toEqual(['PLP-siUSD-7JAN2027', 'eHYUSD', 'sUSDu'])
    expect(s.other.map((a) => a.symbol)).toContain('G64H…')
    expect(s.loose.map((x) => [x.protocol.name, x.usd])).toEqual(expect.arrayContaining([['Pendle', 704.99], ['Yield tokens', 810.41], ['Yield tokens', 0.6]]))
    expect(s.loose).toHaveLength(3)
    expect(s.defiUsd).toBeCloseTo(704.99 + 810.41 + 0.6, 6)
  })
  it('a receipt whose protocol’s own provider already values its positions there is not listed twice', () => {
    const aave = portfolio([shownPos({ key: 'a', source: 'aave', chain: 'ethereum', kind: 'supply', usd: 20.1, protocol: { id: 'aave', name: 'Aave V3' } })], [])
    const s = splitHome([AUSDC, SUSDE], aave, { mainnet: true })
    expect(s.defi.map((a) => a.symbol)).toEqual(['aEthUSDC', 'sUSDe'])
    expect(s.loose.map((x) => x.tokens[0].symbol)).toEqual(['sUSDe'])
    expect(s.defiUsd).toBeCloseTo(20.1 + 50, 6)
  })
  it('spam is never DeFi and never counted', () => {
    const s = splitHome([SPAM, { ...SUSDU, spam: true }], null, { mainnet: true })
    expect(s.defi).toEqual([])
    expect(s.walletUsd).toBe(0)
  })
  it('testnets have no DeFi tab: every coin is in the wallet', () => {
    const s = splitHome([SUSDU, USDC, MEME], null, { mainnet: false })
    expect(s.base.map((a) => a.symbol)).toEqual(['USDC', 'sUSDu', 'BONK'])
    expect(s.defi).toEqual([])
  })
  it('sorting: the higher value first, unpriced rows last by symbol', () => {
    expect([sol('a', 'B', undefined), sol('b', 'A', undefined), sol('c', 'C', 5), sol('d', 'D', 50)].sort(byValue).map((a) => a.symbol)).toEqual(['D', 'C', 'A', 'B'])
  })
})
