// The DeFi tab: sections per protocol, each position's principal / earned / percent / time («—» where unknown), and
// the store both apps share: the stored list at once, one refresh at a time, the history numbers kept for next time.
import { describe, expect, it } from 'vitest'
import { DASH, amountText, apyText, chainName, defiSections, heldText, hostText, positionByKey, positionNumbers, protocolNumbers, receiptOf, sectionOf, signedPct, signedUsd, sinceText, siteOf, tokenExplorer, usdText } from '../src/defi'
import { defiStore, DEFI_SCOPE } from '../src/defiview'
import { cacheOwner, viewCache, type CacheKV } from '../src/viewcache'
import type { ShownPortfolio, ShownPosition } from '../src/positions/shown'

const DAY = 86_400_000
const NOW = 1_800_000_000_000
const p = (key: string, protocol: string, usd: number, x: Partial<ShownPosition> = {}): ShownPosition => ({ id: key, key, source: protocol, chain: 'solana', kind: 'vault', usd, protocol: { id: protocol.toLowerCase(), name: protocol }, tokens: [{ symbol: key }], seenAt: 0, ...x })

describe('sections per protocol', () => {
  const list = [
    p('kUSDC', 'Kamino', 400, { kind: 'supply', earned: 12 }),
    p('kSOLdebt', 'Kamino', -100, { kind: 'borrow' }),
    p('sr', 'Exponent', 662, { earned: 40, protocol: { id: 'exponent', name: 'Exponent', logo: 'https://icons/exponent' } }),
    p('jr', 'Exponent', 50),
    p('sUSDu', 'Unitas', 811, { earned: -2 }),
    p('kSOL', 'Kamino', 900, { kind: 'supply' })
  ]
  it('largest protocol first, its positions largest first and debt last, net totals, earned summed over known ones', () => {
    const s = defiSections(list)
    expect(s.map((g) => [g.name, g.usd])).toEqual([
      ['Kamino', 1200],
      ['Unitas', 811],
      ['Exponent', 712]
    ])
    expect(s[0].positions.map((x) => x.key)).toEqual(['kSOL', 'kUSDC', 'kSOLdebt'])
    expect(s[0].earned).toBe(12)
    expect(s[2].earned).toBe(40)
    expect(s[2].logo).toBe('https://icons/exponent')
    expect(defiSections([p('a', 'Hylo', 5)])[0].earned).toBeUndefined()
  })
})

describe('position numbers', () => {
  it('principal, earned in dollars and percent, days since the first deposit', () => {
    const n = positionNumbers(p('sr', 'Exponent', 662, { invested: 600, earned: 62, since: (NOW - 45 * DAY - 3600_000) / 1000 }), NOW)
    expect(n).toEqual({ invested: 600, earned: 62, pct: (62 / 600) * 100, days: 45 })
    expect([usdText(n.invested!), signedUsd(n.earned!), signedPct(n.pct!), heldText(n.days)]).toEqual(['$600.00', '+$62.00', '+10%', '45 days'])
  })
  it('a number nobody worked out stays empty («—»); debt and a protocol PnL without principal have no percent', () => {
    expect(positionNumbers(p('x', 'Hylo', 5), NOW)).toEqual({ invested: undefined, earned: undefined, pct: undefined, days: undefined })
    expect(positionNumbers(p('d', 'Kamino', -50, { kind: 'borrow', invested: 50, earned: -1 }), NOW)).toEqual({})
    expect(positionNumbers(p('r', 'Loopscale', 3, { kind: 'reward', earned: 3, invested: 0 }), NOW)).toMatchObject({ earned: 3, invested: undefined, pct: undefined })
    expect(heldText(undefined)).toBe(DASH)
    // a first deposit in the future (a clock that went back) is no duration
    expect(positionNumbers(p('f', 'Hylo', 5, { since: (NOW + DAY) / 1000 }), NOW).days).toBeUndefined()
  })
  it('words for the time and signs for money', () => {
    expect([0, 1, 59, 60, 400, 730, 1100].map(heldText)).toEqual(['less than a day', '1 day', '59 days', '2 months', '13 months', '2 years', '3 years'])
    expect([signedUsd(-5), signedUsd(0), signedUsd(1234.5), usdText(-20), signedPct(-1.24), signedPct(0.01), signedPct(150)]).toEqual(['−$5.00', '$0.00', '+$1,235', '−$20.00', '−1.2%', '0%', '+150%'])
  })
})

const memKv = (): CacheKV & { m: Map<string, string> } => {
  const m = new Map<string, string>()
  return { m, get: async (k) => m.get(k), set: async (k, v) => void m.set(k, v), remove: async (ks) => ks.forEach((k) => m.delete(k)) }
}
const shown = (positions: ShownPosition[], at = NOW): ShownPortfolio => ({ at, positions, failed: [], kept: 0, held: [], earnedAt: at })

describe('the shared DeFi store', () => {
  const owner = cacheOwner(['SoLAddr1111', '0xabc'], true)
  it('opens with the stored list, refreshes once when it is old, keeps the early list and the final one', async () => {
    const kv = memKv()
    let clock = NOW
    const vc = viewCache(kv, { now: () => clock })
    await vc.write(DEFI_SCOPE, owner, shown([p('old', 'Kamino', 10)]))
    const prevs: (ShownPortfolio | null)[] = []
    let calls = 0
    const st = defiStore({
      vc,
      now: () => clock,
      load: async (_w, prev, early) => {
        calls++
        prevs.push(prev)
        early(shown([p('early', 'Kamino', 11)]))
        return shown([p('final', 'Kamino', 12, { earned: 1, invested: 11 })])
      }
    })
    const seen: string[] = []
    st.subscribe(() => seen.push(st.get(owner).v?.positions[0]?.key || '-'))
    expect((await st.open(owner)).v?.positions[0].key).toBe('old')
    // fresh enough: no refresh
    await st.ensure(owner, 60_000)
    expect(calls).toBe(0)
    clock += 120_000
    // two screens asking at once share one refresh
    await Promise.all([st.ensure(owner, 60_000), st.refresh(owner)])
    expect(calls).toBe(1)
    expect(prevs[0]?.positions[0].key).toBe('old')
    expect(seen).toContain('early')
    expect(st.get(owner)).toMatchObject({ updating: false, error: '' })
    expect(st.get(owner).v?.positions[0]).toMatchObject({ key: 'final', earned: 1, invested: 11 })
    // stored for the next start of the app, history numbers included
    const again = await viewCache(kv).read<ShownPortfolio>(DEFI_SCOPE, owner, 0)
    expect(again?.v.positions[0]).toMatchObject({ key: 'final', earned: 1, invested: 11 })
  })
  it('a failed refresh keeps the list on screen and says why', async () => {
    const vc = viewCache(memKv())
    await vc.write(DEFI_SCOPE, owner, shown([p('old', 'Kamino', 10)]))
    const st = defiStore({ vc, load: async () => Promise.reject(new Error('Kamino did not respond')) })
    await st.refresh(owner)
    expect(st.get(owner)).toMatchObject({ updating: false, error: 'Kamino did not respond' })
    expect(st.get(owner).v?.positions[0].key).toBe('old')
  })
  it('Home asks for the positions only; the DeFi tab then for the history numbers too, after it', async () => {
    let clock = NOW
    const vc = viewCache(memKv(), { now: () => clock })
    // positions fresh, history numbers a day old
    await vc.write(DEFI_SCOPE, owner, { ...shown([p('old', 'Kamino', 10)]), earnedAt: NOW - 86_400_000 })
    const runs: string[] = []
    let release!: () => void
    const gate = new Promise<void>((r) => (release = r))
    const st = defiStore({
      vc,
      now: () => clock,
      load: async (_w, prev, _early, { earned, reuse }) => {
        runs.push((earned ? 'full' : 'positions') + (reuse ? '+reuse' : ''))
        if (!earned) await gate
        return { ...shown([p(earned ? 'full' : 'positions', 'Kamino', 10)]), earnedAt: earned ? clock : prev?.earnedAt }
      }
    })
    // Home: the positions are fresh enough, nothing to do
    await st.ensure(owner, 30 * 60_000, { earned: false })
    expect(runs).toEqual([])
    // the DeFi tab: the history numbers are old
    clock += 1000
    const home = st.refresh(owner, { earned: false })
    const tab = st.ensure(owner, 60_000, { earned: true })
    release()
    await Promise.all([home, tab])
    // the positions-only run finished first, then one full run (not joined into the lighter one)
    expect(runs).toEqual(['positions', 'full+reuse'])
    expect(st.get(owner).v?.positions[0].key).toBe('full')
    // both fresh now: neither asks again
    await st.ensure(owner, 60_000, { earned: true })
    await st.ensure(owner, 30 * 60_000, { earned: false })
    expect(runs).toEqual(['positions', 'full+reuse'])
  })
  it('another wallet never sees this one’s list', async () => {
    const vc = viewCache(memKv())
    await vc.write(DEFI_SCOPE, owner, shown([p('mine', 'Kamino', 10)]))
    const st = defiStore({ vc, load: async () => shown([]) })
    const other = cacheOwner(['OtherAddr'], true)
    expect((await st.open(other)).v).toBeNull()
    expect(st.get(null).v).toBeNull()
  })
})

describe('the DeFi tab from the cache: instant, numbers kept, never blanked', () => {
  const owner = cacheOwner(['SoLAddr2222', '0xdef'], true)
  const t0 = (NOW - 40 * DAY) / 1000
  it('a new start of the app opens on the stored list with what was put in, earned and since when', async () => {
    const kv = memKv()
    const first = defiStore({ vc: viewCache(kv), load: async () => shown([p('v', 'Kamino', 1010, { invested: 1000, earned: 10, since: t0 })]) })
    await first.refresh(owner)
    // the app is closed and opened again: a new store over the same storage, no request needed to draw the numbers
    let asked = 0
    const again = defiStore({ vc: viewCache(kv), load: async () => (asked++, shown([])) })
    const st = await again.open(owner)
    expect(asked).toBe(0)
    expect(st.v?.positions[0]).toMatchObject({ invested: 1000, earned: 10, since: t0 })
    expect(positionNumbers(st.v!.positions[0], NOW)).toMatchObject({ invested: 1000, earned: 10, days: 40 })
  })
  it('a refresh whose history run got nothing (early list and final) keeps the numbers on screen and in storage', async () => {
    const kv = memKv()
    const vc = viewCache(kv)
    await vc.write(DEFI_SCOPE, owner, shown([p('v', 'Kamino', 1010, { invested: 1000, earned: 10, since: t0 }), p('x', 'Hylo', 50)]))
    const onScreen: (number | undefined)[] = []
    const st = defiStore({
      vc,
      load: async (_w, _prev, early) => {
        // a loader that hands lists without the numbers (the history node did not answer)
        early(shown([p('v', 'Kamino', 1012), p('x', 'Hylo', 50)]))
        onScreen.push(st.get(owner).v?.positions[0].invested)
        return shown([p('v', 'Kamino', 1015), p('x', 'Hylo', 51)])
      }
    })
    await st.open(owner)
    await st.refresh(owner)
    expect(onScreen).toEqual([1000])
    expect(st.get(owner).v?.positions[0]).toMatchObject({ usd: 1015, invested: 1000, earned: 15, since: t0 })
    // nothing was known for the other one: it stays «—»
    const other = st.get(owner).v!.positions[1]
    expect([other.invested, other.earned]).toEqual([undefined, undefined])
    const stored = await viewCache(kv).read<ShownPortfolio>(DEFI_SCOPE, owner, 0)
    expect(stored?.v.positions[0]).toMatchObject({ invested: 1000, earned: 15, since: t0 })
  })
  it('the store never changes the list it was handed (the loader keeps its own copy)', async () => {
    const vc = viewCache(memKv())
    await vc.write(DEFI_SCOPE, owner, shown([p('v', 'Kamino', 1010, { invested: 1000, earned: 10, since: t0 })]))
    const handed = shown([p('v', 'Kamino', 1012)])
    const st = defiStore({ vc, load: async () => handed })
    await st.open(owner)
    await st.refresh(owner)
    expect(handed.positions[0].invested).toBeUndefined()
    expect(st.get(owner).v?.positions[0].invested).toBe(1000)
  })
})

describe('the protocol and position screens', () => {
  it('a protocol: value, what was put in and earned where both are known, its first deposit', () => {
    const [g] = defiSections([
      p('a', 'Loopscale', 1318, { invested: 1310, earned: 8, since: (NOW - 10 * DAY) / 1000 }),
      p('b', 'Loopscale', 152, { kind: 'loop', invested: 151.5, earned: 0.5, since: (NOW - 46 * DAY) / 1000 }),
      p('r', 'Loopscale', 4, { kind: 'reward', invested: 0, earned: 4 }),
      p('c', 'Loopscale', 200)
    ])
    const n = protocolNumbers(g, NOW)
    expect(n.usd).toBe(1674)
    expect(n.earned).toBe(12.5)
    expect(n.invested).toBe(1461.5)
    expect(n.pct).toBeCloseTo((8.5 / 1461.5) * 100)
    expect(n.since).toBe((NOW - 46 * DAY) / 1000)
    expect(protocolNumbers(defiSections([p('z', 'Hylo', 5)])[0], NOW)).toMatchObject({ invested: undefined, pct: undefined, since: undefined })
  })
  it('the token in the wallet a position is, and its page on the explorer', () => {
    expect(receiptOf(p('x', 'Pendle', 1, { held: 'arbitrum|0x00000000000000000000000000000000000000aa' }))).toEqual({ chain: 'arbitrum', address: '0x00000000000000000000000000000000000000aa' })
    expect(receiptOf(p('x', 'Lido', 1, { held: 'ethereum|native' }))).toBeUndefined()
    expect(receiptOf(p('x', 'Kamino', 1))).toBeUndefined()
    expect(tokenExplorer('solana', 'Mint1111')).toBe('https://solscan.io/token/Mint1111')
    expect(tokenExplorer('arbitrum', '0x00000000000000000000000000000000000000aa', '0x00000000000000000000000000000000000000bb')).toBe('https://arbiscan.io/token/0x00000000000000000000000000000000000000aa?a=0x00000000000000000000000000000000000000bb')
    expect(tokenExplorer('arbitrum', 'not-an-address')).toBeUndefined()
    expect(tokenExplorer('hyperliquid', '0x00000000000000000000000000000000000000aa')).toBeUndefined()
  })
  it('the protocol’s site only over https; the words of the screens', () => {
    expect(siteOf('https://app.loopscale.com')).toBe('https://app.loopscale.com')
    expect(siteOf('http://app.loopscale.com')).toBeUndefined()
    expect(siteOf('https://user@evil.example')).toBeUndefined()
    expect(siteOf(undefined)).toBeUndefined()
    expect(hostText('https://www.app.example.com/trade?x=1')).toBe('app.example.com')
    expect([apyText(0.0766), apyText(0), apyText(undefined)]).toEqual(['7.7% a year', undefined, undefined])
    expect(sinceText(Date.UTC(2026, 10, 9, 12) / 1000)).toMatch(/^since Nov 9, 2026/)
    expect(sinceText(undefined)).toBeUndefined()
    expect([amountText(1318.566), amountText(12.5), amountText(0.012345)]).toEqual(['1,319', '12.5', '0.0123'])
    expect([chainName('arbitrum'), chainName('solana'), chainName('mystery')]).toEqual(['Arbitrum', 'Solana', 'mystery'])
  })
  it('a screen finds its position by key in the newest list, and the protocol it belongs to', () => {
    const list = [p('a', 'Kamino', 10), p('b', 'Exponent', 20)]
    const sections = defiSections(list)
    expect(positionByKey(list, 'b')?.usd).toBe(20)
    expect(positionByKey(list, 'gone')).toBeUndefined()
    expect(sectionOf(sections, list[1])?.name).toBe('Exponent')
  })
})
