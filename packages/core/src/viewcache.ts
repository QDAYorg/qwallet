// The last good data of a screen (balances, DeFi positions, a staking network), kept per wallet and network mode,
// so the screen opens with it at once and refreshes in the background. Display only: whatever builds or signs a
// transaction (forms, max amounts, previews) reads the network again and never this.
// - One wallet's data is never read for another: the key holds a hash of the addresses the data was read for.
// - Bounded: at most `maxEntries` values and `maxBytes` in all; the ones written longest ago go first, the scopes in
//   `lastToGo` (the wallet's balances and DeFi positions: what the app opens on) only after all others. A value too
//   big to keep replaces the old one with nothing.
// - Values older than `maxAge` are not shown and are removed when met.
import { sha256 } from '@noble/hashes/sha2.js'
import { toHex } from './bytes'

/** chrome.storage.local in the extension, AsyncStorage on Android, a Map in tests. */
export interface CacheKV {
  get(key: string): Promise<string | null | undefined>
  set(key: string, value: string): Promise<void>
  remove(keys: string[]): Promise<void>
}
export type NetMode = 'main' | 'test'
/** Whose data it is: a hash of the addresses it was read for, and the network mode. */
export interface CacheOwner {
  id: string
  mode: NetMode
}
export interface Cached<T> {
  v: T
  /** when it was stored (ms) */
  at: number
  /** younger than the ttl asked for: no need to ask the network again yet */
  fresh: boolean
}
export interface ViewCacheOpts {
  maxEntries?: number
  maxBytes?: number
  maxEntryBytes?: number
  /** older values are dropped (ms) */
  maxAge?: number
  /** scopes pushed out only when nothing else is left to push out */
  lastToGo?: string[]
  now?: () => number
}

export const VC_PREFIX = 'vc:'
export const VC_INDEX = 'vc:index'
export const VC_LIMITS = { maxEntries: 80, maxBytes: 2_000_000, maxEntryBytes: 500_000, maxAge: 30 * 86_400_000, lastToGo: ['balances', 'positions'] }
/** Data that belongs to a network, not to a wallet (validator lists). */
export const NET_OWNER = 'net'

/** A short id for a set of addresses; the store never holds the addresses themselves. */
export function ownerId(addresses: (string | undefined | null)[]): string {
  const list = addresses.filter((a): a is string => !!a)
  if (!list.length) return 'none'
  return toHex(sha256(new TextEncoder().encode(list.join('|')))).slice(0, 24)
}
export const cacheOwner = (addresses: (string | undefined | null)[], mainnet: boolean): CacheOwner => ({ id: ownerId(addresses), mode: mainnet ? 'main' : 'test' })
/** The store key of a scope's value for an owner (a reader without the cache's memory: the extension's background). */
export const viewCacheKey = (scope: string, o: CacheOwner) => `${VC_PREFIX}${o.id}:${o.mode}:${scope}`
export const netOwner = (mainnet: boolean): CacheOwner => ({ id: NET_OWNER, mode: mainnet ? 'main' : 'test' })

/** JSON that keeps bigints (stake accounts, amounts in base units). */
const BIG = '__big'
export const toJson = (v: unknown) => JSON.stringify(v, (_k, x) => (typeof x === 'bigint' ? { [BIG]: x.toString() } : x))
export const fromJson = <T>(raw: string): T =>
  JSON.parse(raw, (_k, x) => (x && typeof x === 'object' && !Array.isArray(x) && typeof x[BIG] === 'string' && Object.keys(x).length === 1 ? BigInt(x[BIG]) : x)) as T

export interface ViewCache {
  /** The stored value, or null when there is none (or it is older than `maxAge`). */
  read<T>(scope: string, owner: CacheOwner, ttl: number, maxAge?: number): Promise<Cached<T> | null>
  /** Stores a value (false when it is too big to keep: the old one is dropped then). */
  write<T>(scope: string, owner: CacheOwner, v: T): Promise<boolean>
  /** Forgets everything stored for these owner ids, in both modes (a wallet removed). */
  forget(ids: string[]): Promise<void>
  /** Forgets everything (the whole wallet reset). */
  forgetAll(): Promise<void>
  /** Total bytes and entries kept now (tests, settings). */
  size(): Promise<{ entries: number; bytes: number }>
}

type Row = { at: number; v: unknown }
type Index = Record<string, [at: number, bytes: number]>

export function viewCache(kv: CacheKV, opts: ViewCacheOpts = {}): ViewCache {
  const lim = { ...VC_LIMITS, ...opts }
  const now = opts.now ?? Date.now
  const mem = new Map<string, Row>()
  let index: Index | null = null
  // writes and removals run one after another: each one reads and rewrites the index
  let queue: Promise<unknown> = Promise.resolve()
  const serial = <T>(f: () => Promise<T>): Promise<T> => {
    const run = queue.then(f)
    queue = run.catch(() => undefined)
    return run
  }
  const keyOf = viewCacheKey
  async function loadIndex(): Promise<Index> {
    if (index) return index
    try {
      const raw = await kv.get(VC_INDEX)
      const x = raw ? JSON.parse(raw) : {}
      index = x && typeof x === 'object' && !Array.isArray(x) ? (x as Index) : {}
    } catch {
      index = {}
    }
    return index
  }
  async function drop(keys: string[]) {
    if (!keys.length) return
    const idx = await loadIndex()
    for (const k of keys) {
      mem.delete(k)
      delete idx[k]
    }
    await kv.remove(keys).catch(() => undefined)
    await kv.set(VC_INDEX, JSON.stringify(idx)).catch(() => undefined)
  }

  return {
    async read<T>(scope: string, owner: CacheOwner, ttl: number, maxAge = lim.maxAge): Promise<Cached<T> | null> {
      const k = keyOf(scope, owner)
      let row = mem.get(k)
      if (!row) {
        try {
          const raw = await kv.get(k)
          const x = raw ? fromJson<Row>(raw) : null
          if (x && typeof x.at === 'number' && 'v' in x) row = x
        } catch {
          row = undefined
        }
        // a write that landed while the store was read is newer
        const cur = mem.get(k)
        if (cur) row = cur
        else if (!row) return null
        else mem.set(k, row)
      }
      const age = now() - row.at
      if (age > maxAge) {
        void serial(() => drop([k])).catch(() => undefined)
        return null
      }
      // a clock that went back makes the value old, never fresh
      return { v: row.v as T, at: row.at, fresh: age >= 0 && age < ttl }
    },

    write<T>(scope: string, owner: CacheOwner, v: T): Promise<boolean> {
      const k = keyOf(scope, owner)
      const row: Row = { at: now(), v }
      let raw: string
      try {
        raw = toJson(row)
      } catch {
        return Promise.resolve(false)
      }
      // memory first: a read right after the write sees it
      if (raw.length > lim.maxEntryBytes) mem.delete(k)
      else mem.set(k, row)
      return serial(async () => {
        if (raw.length > lim.maxEntryBytes) {
          await drop([k])
          return false
        }
        const idx = await loadIndex()
        idx[k] = [row.at, raw.length]
        // over the bounds: the values written longest ago go, never the one just written
        const evict: string[] = []
        // a key ends with ':' + its scope (viewCacheKey): validator lists and staking screens go before these
        const late = (x: string) => (lim.lastToGo || []).some((sc) => x.endsWith(':' + sc))
        const order = Object.entries(idx)
          .filter(([x]) => x !== k)
          .sort((a, b) => Number(late(a[0])) - Number(late(b[0])) || a[1][0] - b[1][0])
        let entries = Object.keys(idx).length
        let bytes = Object.values(idx).reduce((n, [, b]) => n + b, 0)
        for (const [x, [, b]] of order) {
          if (entries <= lim.maxEntries && bytes <= lim.maxBytes) break
          evict.push(x)
          entries--
          bytes -= b
        }
        for (const x of evict) {
          delete idx[x]
          mem.delete(x)
        }
        try {
          await kv.set(k, raw)
        } catch {
          // the store refuses it (full, broken): kept in memory for this run only
          delete idx[k]
          return false
        } finally {
          if (evict.length) await kv.remove(evict).catch(() => undefined)
          await kv.set(VC_INDEX, JSON.stringify(idx)).catch(() => undefined)
        }
        return true
      })
    },

    forget(ids: string[]) {
      return serial(async () => {
        const idx = await loadIndex()
        const prefixes = ids.map((id) => `${VC_PREFIX}${id}:`)
        const keys = [...new Set([...Object.keys(idx), ...mem.keys()])].filter((k) => prefixes.some((p) => k.startsWith(p)))
        await drop(keys)
      })
    },

    forgetAll() {
      return serial(async () => {
        const idx = await loadIndex()
        const keys = [...new Set([...Object.keys(idx), ...mem.keys()])]
        mem.clear()
        index = {}
        if (keys.length) await kv.remove(keys).catch(() => undefined)
        await kv.remove([VC_INDEX]).catch(() => undefined)
      })
    },

    async size() {
      const idx = await serial(loadIndex)
      return { entries: Object.keys(idx).length, bytes: Object.values(idx).reduce((n, [, b]) => n + b, 0) }
    }
  }
}
