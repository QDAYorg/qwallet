// What the DeFi tab lists and keeps between visits: the positions in protocols only, and a protocol that fails on a
// refresh keeps its last positions for a day (one that answers is trusted, closed positions go). The numbers from
// the history (put in, earned, since) stay with a position until they are worked out again: a refresh never blanks
// one that was known.
import { describe, expect, it } from 'vitest'
import { KEEP_FAILED_MS, carryNumbers, heldToken, positionKey, shownPortfolio } from '../src/positions/shown'
import type { Portfolio, Position, SourceStatus } from '../src/positions/shared/types'

const pos = (id: string, source: string, usd: number, kind: Position['kind'] = 'supply', x: Partial<Position> = {}): Position => ({ id, walletId: 'me', source, chain: 'solana', protocol: { id: source, name: source }, kind, tokens: [{ symbol: 'USDC', amount: usd, usd }], usd, label: id, ...x })
const status = (id: string, state: SourceStatus['state']): SourceStatus => ({ id, name: id, walletId: 'me', walletLabel: 'x', state, ms: 1, count: 0 })
const portfolio = (positions: Position[], sources: SourceStatus[]): Portfolio => ({ updatedAt: 0, positions, unknown: [], sources })
const T = 1_800_000_000_000

describe('shown portfolio', () => {
  it('lists positions in protocols worth half a dollar or more, with only the fields the list draws', () => {
    const p = shownPortfolio(portfolio([pos('a', 'kamino', 100), pos('w', 'solana-wallet', 50, 'wallet'), pos('dust', 'kamino', 0.1), pos('debt', 'kamino', -20, 'borrow')], [status('kamino', 'ok')]), null, T)
    expect(p.positions.map((x) => x.id)).toEqual(['a', 'debt'])
    expect(p.positions[0]).toEqual({ id: 'a', key: 'kamino|solana|kamino|supply|a|USDC', source: 'kamino', chain: 'solana', kind: 'supply', label: 'a', usd: 100, apy: undefined, earned: undefined, invested: undefined, since: undefined, protocol: { id: 'kamino', name: 'kamino', logo: undefined, url: undefined }, tokens: [{ symbol: 'USDC', logo: undefined, address: undefined, amount: 100 }], held: undefined, seenAt: T })
    expect(p).toMatchObject({ failed: [], kept: 0, at: T, held: [] })
  })

  it('keeps a failed protocol’s last positions for a day, never one that answered', () => {
    const first = shownPortfolio(portfolio([pos('k1', 'kamino', 100), pos('j1', 'jupiter-lend', 40)], [status('kamino', 'ok'), status('jupiter-lend', 'ok')]), null, T)
    // Kamino's API is down; Jupiter answers without its position (closed)
    const second = shownPortfolio(portfolio([], [status('kamino', 'error'), status('jupiter-lend', 'ok')]), first, T + 3600_000)
    expect(second.positions.map((x) => x.id)).toEqual(['k1'])
    expect(second).toMatchObject({ failed: ['kamino'], kept: 1 })
    // still down a day after it last answered: gone
    const third = shownPortfolio(portfolio([], [status('kamino', 'error')]), second, T + KEEP_FAILED_MS + 1)
    expect(third.positions).toEqual([])
    // back up: its own answer only, no copies (the provider numbers its positions anew on every run)
    const back = shownPortfolio(portfolio([pos('k1', 'kamino', 120, 'supply', { id: 'kamino:me:7' })], [status('kamino', 'ok')]), second, T + 7200_000)
    expect(back.positions.map((x) => [x.label, x.usd])).toEqual([['k1', 120]])
    expect(back.kept).toBe(0)
  })

  it('knows the wallet tokens positions stand for: receipts, share tokens, yield tokens in the wallet (dust too)', () => {
    const p = shownPortfolio(
      portfolio(
        [
          pos('tranche', 'exponent', 662, 'vault', { receiptMint: 'G64HTm5asciRE78KqN8GZodhkDmP4TFyN6drzmWAwr6n' }),
          pos('lp', 'pendle', 705, 'lp', { chain: 'ethereum', receiptMint: '0xD44f2630260FF3805d7Cb317d4F6740b0044c408' }),
          pos('vault', 'morpho', 50, 'vault', { chain: 'base', shareToken: '0xABCDEF0000000000000000000000000000000001' }),
          pos('susdu', 'solana-wallet', 811, 'vault', { tokens: [{ symbol: 'sUSDu', amount: 688, usd: 811, address: '9iq5Q33RSiz1WcupHAQKbHBZkpn92UxBG2HfPWAZhMCa' }] }),
          pos('ehyusd', 'solana-wallet', 0.000001, 'vault', { tokens: [{ symbol: 'eHYUSD', amount: 0.000001, usd: 0.000001, address: 'HnnGv3HrSqjRpgdFmx7vQGjntNEoex1SU4e9Lxcxuihz' }] }),
          // a plain coin and a Kamino deposit of USDC stand for no wallet token
          pos('usdc', 'solana-wallet', 5, 'wallet', { tokens: [{ symbol: 'USDC', amount: 5, usd: 5, address: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v' }] }),
          pos('k', 'kamino', 400, 'supply', { tokens: [{ symbol: 'USDC', amount: 400, usd: 400, address: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v' }] })
        ],
        []
      ),
      null,
      T
    )
    expect(p.held.sort()).toEqual(
      [
        'solana|G64HTm5asciRE78KqN8GZodhkDmP4TFyN6drzmWAwr6n',
        'ethereum|0xd44f2630260ff3805d7cb317d4f6740b0044c408',
        'base|0xabcdef0000000000000000000000000000000001',
        'solana|9iq5Q33RSiz1WcupHAQKbHBZkpn92UxBG2HfPWAZhMCa',
        'solana|HnnGv3HrSqjRpgdFmx7vQGjntNEoex1SU4e9Lxcxuihz'
      ].sort()
    )
    // the dust position is not listed, but its token is still DeFi's
    expect(p.positions.map((x) => x.label)).toEqual(['tranche', 'lp', 'vault', 'susdu', 'k'])
    expect(p.positions.find((x) => x.label === 'susdu')!.held).toBe('solana|9iq5Q33RSiz1WcupHAQKbHBZkpn92UxBG2HfPWAZhMCa')
  })

  it('carries what was put in and since when to the next refresh, earned at today’s value; a fresh history run wins', () => {
    const t0 = 1_760_000_000
    const withHistory = shownPortfolio(portfolio([pos('v', 'exponent', 650, 'vault', { earned: 50, invested: 600, since: t0 })], [status('exponent', 'ok')]), null, T, { earned: true })
    expect(withHistory.earnedAt).toBe(T)
    // the next refresh, positions only: the value moved, the history numbers are carried
    const next = shownPortfolio(portfolio([pos('v', 'exponent', 660, 'vault')], [status('exponent', 'ok')]), withHistory, T + 60_000)
    expect(next.positions[0]).toMatchObject({ usd: 660, invested: 600, since: t0, earned: 60 })
    expect(next.earnedAt).toBe(T)
    // the history run after it got nothing for this position (the node stopped, nothing new to read): the numbers
    // that were known stay, never «—» over them
    const after = shownPortfolio(portfolio([pos('v', 'exponent', 670, 'vault')], [status('exponent', 'ok')]), next, T + 120_000, { earned: true })
    expect(after.positions[0]).toMatchObject({ invested: 600, since: t0, earned: 70 })
    expect(after.earnedAt).toBe(T + 120_000)
    // a history run that works them out anew wins
    const redone = shownPortfolio(portfolio([pos('v', 'exponent', 670, 'vault', { invested: 610, earned: 60, since: t0 + 3600 })], [status('exponent', 'ok')]), after, T + 180_000, { earned: true })
    expect(redone.positions[0]).toMatchObject({ invested: 610, earned: 60, since: t0 + 3600 })
    // a protocol's own earned (Loopscale's PnL) is never replaced; a date it does not give is still taken
    const own = shownPortfolio(portfolio([pos('v', 'exponent', 660, 'vault', { earned: 3 })], [status('exponent', 'ok')]), withHistory, T + 60_000)
    expect(own.positions[0]).toMatchObject({ earned: 3, invested: undefined, since: t0 })
  })

  it('does not carry numbers that no longer fit the value (most of it taken out since), nor onto debt', () => {
    const t0 = 1_760_000_000
    const before = shownPortfolio(portfolio([pos('v', 'kamino', 1000, 'vault', { earned: 20, invested: 980, since: t0 }), pos('d', 'kamino', -50, 'borrow', { invested: 50, earned: -1 })], [status('kamino', 'ok')]), null, T, { earned: true })
    const after = shownPortfolio(portfolio([pos('v', 'kamino', 120, 'vault'), pos('d', 'kamino', -50, 'borrow')], [status('kamino', 'ok')]), before, T + 60_000, { earned: true })
    expect(after.positions[0]).toMatchObject({ usd: 120, invested: undefined, earned: undefined })
    expect(after.positions[1]).toMatchObject({ invested: undefined, earned: undefined })
  })

  it('keeps the points and the provider’s facts for the position screen', () => {
    const p = shownPortfolio(
      portfolio([pos('lv', 'loopscale', 500, 'vault', { points: [{ program: 'Loopscale Points', url: 'https://app.loopscale.com/points', note: 'accruing' }], details: [{ label: 'LTV', value: '48.6%', tone: 'warn' }] })], [status('loopscale', 'ok')]),
      null,
      T
    )
    expect(p.positions[0].points).toEqual([{ program: 'Loopscale Points', multiplier: undefined, perDay: undefined, total: undefined, url: 'https://app.loopscale.com/points', note: 'accruing' }])
    expect(p.positions[0].details).toEqual([{ label: 'LTV', value: '48.6%', tone: 'warn' }])
  })

  it('carryNumbers: a list with no history numbers gets the last ones, the same position only', () => {
    const t0 = 1_760_000_000
    const prev = shownPortfolio(portfolio([pos('a', 'kamino', 100, 'vault', { invested: 95, earned: 5, since: t0 })], [status('kamino', 'ok')]), null, T, { earned: true }).positions
    const next = shownPortfolio(portfolio([pos('a', 'kamino', 101, 'vault'), pos('b', 'kamino', 50, 'vault')], [status('kamino', 'ok')]), null, T + 1).positions
    carryNumbers(next, prev)
    expect(next.map((x) => [x.label, x.invested, x.earned, x.since])).toEqual([
      ['a', 95, 6, t0],
      ['b', undefined, undefined, undefined]
    ])
    expect(carryNumbers(next, null)).toBe(next)
  })

  it('keys stay the same between runs; a debt and a deposit of one token differ', () => {
    const a = pos('x', 'kamino', 1)
    expect(positionKey(a)).toBe(positionKey({ ...a, id: 'other-run' } as typeof a))
    expect(positionKey(a)).not.toBe(positionKey({ ...a, kind: 'borrow' }))
    expect(heldToken(pos('w', 'solana-wallet', 1, 'wallet', { tokens: [{ symbol: 'X', amount: 1, usd: 1, address: 'X' }] }))).toBeUndefined()
  })
})
