// The display cache behind the screens that open with their last data (balances, DeFi positions, staking): fresh vs
// stale, one wallet and network mode never reading another's, the size bound, forgetting a wallet. A Map is the store.
import { describe, expect, it } from 'vitest'
import { cacheOwner, fromJson, netOwner, ownerId, toJson, VC_INDEX, viewCache, type CacheKV } from '../src/viewcache'

const memKv = () => {
  const m = new Map<string, string>()
  const kv: CacheKV & { m: Map<string, string> } = {
    m,
    get: async (k) => m.get(k),
    set: async (k, v) => void m.set(k, v),
    remove: async (keys) => keys.forEach((k) => m.delete(k))
  }
  return kv
}
const clock = (t = 1_000_000) => {
  const c = { t, now: () => c.t }
  return c
}
// throwaway addresses, not anyone's wallet
const A = ['So1anaAddrAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA', '0x00000000000000000000000000000000000000a1']
const B = ['So1anaAddrBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB', '0x00000000000000000000000000000000000000b2']

describe('view cache', () => {
  it('gives the stored value with its age: fresh inside the ttl, stale after it, gone after maxAge', async () => {
    const c = clock()
    const vc = viewCache(memKv(), { now: c.now, maxAge: 3600_000 })
    const me = cacheOwner(A, true)
    expect(await vc.read('positions', me, 60_000)).toBeNull()
    expect(await vc.write('positions', me, { total: 5 })).toBe(true)
    expect(await vc.read('positions', me, 60_000)).toEqual({ v: { total: 5 }, at: c.t, fresh: true })
    c.t += 61_000
    expect(await vc.read('positions', me, 60_000)).toMatchObject({ v: { total: 5 }, fresh: false })
    // a longer ttl for the same value (validator lists keep longer)
    expect((await vc.read('positions', me, 600_000))!.fresh).toBe(true)
    c.t += 3600_000
    expect(await vc.read('positions', me, 60_000)).toBeNull()
  })

  it('a clock that went back makes a value stale, never fresh', async () => {
    const c = clock()
    const vc = viewCache(memKv(), { now: c.now })
    await vc.write('x', cacheOwner(A, true), 1)
    c.t -= 3600_000
    expect((await vc.read('x', cacheOwner(A, true), 60_000))!.fresh).toBe(false)
  })

  it('never gives one wallet or network mode the data of another', async () => {
    const kv = memKv()
    const vc = viewCache(kv)
    await vc.write('balances', cacheOwner(A, true), ['A main'])
    await vc.write('balances', cacheOwner(A, false), ['A test'])
    await vc.write('balances', cacheOwner(B, true), ['B main'])
    expect((await vc.read('balances', cacheOwner(A, true), 1e9))!.v).toEqual(['A main'])
    expect((await vc.read('balances', cacheOwner(A, false), 1e9))!.v).toEqual(['A test'])
    expect((await vc.read('balances', cacheOwner(B, true), 1e9))!.v).toEqual(['B main'])
    expect(await vc.read('balances', cacheOwner(B, false), 1e9)).toBeNull()
    expect(await vc.read('positions', cacheOwner(A, true), 1e9)).toBeNull()
    // a wallet with one more address (a new network) is another owner: its old data is not shown as its own
    expect(await vc.read('balances', cacheOwner([...A, 't1ZcashAddr'], true), 1e9)).toBeNull()
    // a fresh cache over the same store (the app started again) reads the same
    const again = viewCache(kv)
    expect((await again.read('balances', cacheOwner(B, true), 1e9))!.v).toEqual(['B main'])
  })

  it('keys hold a hash of the addresses, never the addresses', async () => {
    const kv = memKv()
    await viewCache(kv).write('balances', cacheOwner(A, true), [1])
    const keys = [...kv.m.keys()].join(' ')
    for (const a of A) expect(keys).not.toContain(a)
    expect(ownerId(A)).toBe(ownerId([A[0], undefined, A[1]]))
    expect(ownerId(A)).not.toBe(ownerId(B))
    expect(ownerId([])).toBe('none')
    expect(netOwner(true)).toEqual({ id: 'net', mode: 'main' })
  })

  it('stays within its bounds: the values written longest ago go first', async () => {
    const c = clock()
    const kv = memKv()
    const vc = viewCache(kv, { now: c.now, maxEntries: 3, maxBytes: 10_000 })
    for (let i = 0; i < 5; i++) {
      c.t += 1000
      await vc.write('s' + i, cacheOwner(A, true), i)
    }
    expect(await vc.size()).toMatchObject({ entries: 3 })
    expect(await vc.read('s0', cacheOwner(A, true), 1e9)).toBeNull()
    expect(await vc.read('s1', cacheOwner(A, true), 1e9)).toBeNull()
    expect((await vc.read('s4', cacheOwner(A, true), 1e9))!.v).toBe(4)
    // the store itself holds only the kept values and the index
    expect(kv.m.size).toBe(4)
    expect(kv.m.has(VC_INDEX)).toBe(true)
    // by bytes: a big value pushes out older ones
    c.t += 1000
    await vc.write('big', cacheOwner(B, true), 'x'.repeat(9_000))
    const size = await vc.size()
    expect(size.bytes).toBeLessThanOrEqual(10_000)
    expect((await vc.read('big', cacheOwner(B, true), 1e9))!.v).toHaveLength(9_000)
  })

  it('the wallet’s balances and DeFi positions go last: validator lists and staking screens make room first', async () => {
    const c = clock()
    const vc = viewCache(memKv(), { now: c.now, maxEntries: 3, maxBytes: 1e6 })
    const me = cacheOwner(A, true)
    // the positions were written first (the oldest), then three staking values
    for (const scope of ['positions', 'balances', 'validators:sol', 'stake:ton', 'stake:tron']) {
      c.t += 1000
      await vc.write(scope, me, scope)
    }
    expect((await vc.read('positions', me, 1e9))?.v).toBe('positions')
    expect((await vc.read('balances', me, 1e9))?.v).toBe('balances')
    expect(await vc.read('validators:sol', me, 1e9)).toBeNull()
    expect(await vc.read('stake:ton', me, 1e9)).toBeNull()
    expect((await vc.read('stake:tron', me, 1e9))?.v).toBe('stake:tron')
    // only when nothing else is left do they go, the oldest first
    c.t += 1000
    await vc.write('balances', cacheOwner(B, true), 'other wallet')
    c.t += 1000
    await vc.write('positions', cacheOwner(B, true), 'other wallet')
    expect(await vc.read('stake:tron', me, 1e9)).toBeNull()
    expect(await vc.read('positions', me, 1e9)).toBeNull()
    expect((await vc.read('balances', me, 1e9))?.v).toBe('balances')
  })

  it('a value too big to keep replaces the old one with nothing', async () => {
    const vc = viewCache(memKv(), { maxEntryBytes: 1000 })
    const me = cacheOwner(A, true)
    await vc.write('positions', me, 'small')
    expect(await vc.write('positions', me, 'x'.repeat(2000))).toBe(false)
    expect(await vc.read('positions', me, 1e9)).toBeNull()
  })

  it('forgets one wallet in both modes, or everything', async () => {
    const kv = memKv()
    const vc = viewCache(kv)
    await vc.write('balances', cacheOwner(A, true), 1)
    await vc.write('balances', cacheOwner(A, false), 2)
    await vc.write('balances', cacheOwner(B, true), 3)
    await vc.write('validators', netOwner(true), 4)
    await vc.forget([ownerId(A)])
    expect(await vc.read('balances', cacheOwner(A, true), 1e9)).toBeNull()
    expect(await vc.read('balances', cacheOwner(A, false), 1e9)).toBeNull()
    expect((await vc.read('balances', cacheOwner(B, true), 1e9))!.v).toBe(3)
    // a new start does not bring the forgotten wallet back
    expect(await viewCache(kv).read('balances', cacheOwner(A, true), 1e9)).toBeNull()
    await vc.forgetAll()
    expect(await vc.read('balances', cacheOwner(B, true), 1e9)).toBeNull()
    expect(await vc.read('validators', netOwner(true), 1e9)).toBeNull()
    expect(kv.m.size).toBe(0)
  })

  it('keeps bigints (stake accounts, base units) and survives a broken store', async () => {
    expect(fromJson<{ a: bigint; b: string[] }>(toJson({ a: 123456789012345678901234n, b: ['x'] }))).toEqual({ a: 123456789012345678901234n, b: ['x'] })
    const kv = memKv()
    const vc = viewCache(kv)
    await vc.write('stake', cacheOwner(A, true), { lamports: 5n })
    expect((await viewCache(kv).read<{ lamports: bigint }>('stake', cacheOwner(A, true), 1e9))!.v.lamports).toBe(5n)
    kv.m.set(VC_INDEX, '{broken')
    for (const k of kv.m.keys()) if (k !== VC_INDEX) kv.m.set(k, 'not json')
    const vc2 = viewCache(kv)
    expect(await vc2.read('stake', cacheOwner(A, true), 1e9)).toBeNull()
    expect(await vc2.write('stake', cacheOwner(A, true), { lamports: 6n })).toBe(true)
    expect((await vc2.read<{ lamports: bigint }>('stake', cacheOwner(A, true), 1e9))!.v.lamports).toBe(6n)
  })

  it('a failing store loses nothing on screen and throws nothing', async () => {
    const kv: CacheKV = { get: async () => Promise.reject(new Error('io')), set: async () => Promise.reject(new Error('full')), remove: async () => Promise.reject(new Error('io')) }
    const vc = viewCache(kv)
    expect(await vc.read('x', cacheOwner(A, true), 1e9)).toBeNull()
    expect(await vc.write('x', cacheOwner(A, true), 1)).toBe(false)
    await expect(vc.forgetAll()).resolves.toBeUndefined()
  })
})
