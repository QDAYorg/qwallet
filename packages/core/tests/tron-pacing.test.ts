// TronGrid without a key: 3 requests a second, and past that a 5 s suspension for everything from this address
// ("request rate exceeded the allowed_rps(3), and the query server is suspended for 5 s", checked 14.11.2026).
// The wallet paces itself under that and, when refused anyway, waits the suspension out instead of failing.
import { afterEach, describe, expect, it } from 'vitest'
import { tronPost, type TronNet } from '../src/tron/index'
import { installFakeNet, json, type FakeNet } from './reliability/helpers/fakeNet'

let fake: FakeNet | undefined
afterEach(() => fake?.restore())

let n = 0
// a fresh server per test: each has its own pace and suspension
const grid = (o: Partial<TronNet> = {}): TronNet => ({ testnet: false, api: `https://pace-${++n}.trongrid.io`, ...o })
const refused = (s: number) => json({ Error: `request rate exceeded the allowed_rps(3), and the query server is suspended for ${s} s. To obtain higher request quotas and a more stable service, it is recommended to use an API Key.` }, 429)

describe('Tron request pacing', () => {
  it('keyless TronGrid: never a 4th request inside one second', async () => {
    const at: number[] = []
    fake = installFakeNet(() => (at.push(Date.now()), json({ ok: true })))
    const net = grid()
    await Promise.all(Array.from({ length: 7 }, () => tronPost(net, '/wallet/getnowblock', {})))
    expect(at).toHaveLength(7)
    for (let i = 3; i < at.length; i++) expect(at[i] - at[i - 3]).toBeGreaterThanOrEqual(1000)
  })

  it('with a TronGrid key or an own node the pace stays 10 a second', async () => {
    fake = installFakeNet(() => json({ ok: true }))
    for (const net of [grid({ apiKey: 'test-key' }), { testnet: false, api: `https://own-node-${++n}.example` }]) {
      const t = Date.now()
      await Promise.all(Array.from({ length: 6 }, () => tronPost(net, '/wallet/getnowblock', {})))
      expect(Date.now() - t).toBeLessThan(900)
    }
  })

  it('a refusal holds every request to that server until the suspension ends, then they all go through', async () => {
    let refusedAt = 0
    fake = installFakeNet(() => {
      if (!refusedAt) return (refusedAt = Date.now()), refused(1)
      return json({ ok: true })
    })
    const net = grid()
    const r = await Promise.all(Array.from({ length: 3 }, (_, i) => tronPost(net, '/wallet/getaccount', { i })))
    expect(r).toEqual([{ ok: true }, { ok: true }, { ok: true }])
    expect(fake.log).toHaveLength(4) // the refused one goes once more; the other two were not refused
  })

  it('nothing reaches the server while it is suspended', async () => {
    const at: number[] = []
    let refusedAt = 0
    fake = installFakeNet(() => {
      at.push(Date.now())
      if (!refusedAt) return (refusedAt = Date.now()), refused(1)
      return json({ ok: true })
    })
    const net = grid()
    await Promise.all(Array.from({ length: 4 }, () => tronPost(net, '/wallet/getnowblock', {})))
    for (const t of at.slice(1)) expect(t - refusedAt).toBeGreaterThanOrEqual(1000)
  })

  it('refused again and again: a plain "overloaded" error, not "no connection"', async () => {
    fake = installFakeNet(() => refused(1))
    await expect(tronPost(grid(), '/wallet/getnowblock', {})).rejects.toThrow(/overloaded/)
    expect(fake.log).toHaveLength(3) // the first try and two after waiting
  })
})
