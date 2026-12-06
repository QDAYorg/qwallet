// Fills missing protocol website / logo from DefiLlama's public protocol list, so every protocol gets a link.
import type { Position } from './shared/types'
import { getJson } from './net'

interface LlamaProtocol {
  name: string
  slug: string
  url?: string
  logo?: string
  parentProtocol?: string
}

let cache: { t: number; byName: Map<string, LlamaProtocol> } | null = null
const key = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '')

async function catalog() {
  if (cache && Date.now() - cache.t < 24 * 3600_000) return cache.byName
  const list = await getJson<LlamaProtocol[]>('https://api.llama.fi/protocols', { timeoutMs: 60000 })
  const byName = new Map<string, LlamaProtocol>()
  // prefer the shortest name for a key (the main protocol over "X Lending", "X V2")
  for (const p of list.sort((a, b) => a.name.length - b.name.length)) {
    for (const k of [key(p.name), key(p.slug), key(p.name.split(/\s+/)[0])]) if (k && !byName.has(k)) byName.set(k, p)
  }
  cache = { t: Date.now(), byName }
  return byName
}

/**
 * The catalogue is about 10 MB. With a store, what it said about the protocols the positions needed (or that it
 * does not know them) is kept between runs for META_TTL; it is fetched again only for a protocol not asked before.
 */
export interface MetaStore {
  get(key: string): Promise<string | null | undefined>
  set(key: string, value: string): Promise<void>
}
let store: MetaStore | null = null
export const setMetaStore = (s: MetaStore | null) => void (store = s)
export const META_KEY = 'positions.protometa'
export const META_TTL = 7 * 86_400_000
type Found = { url?: string; logo?: string } | null
type Kept = { t: number; by: Record<string, Found> }
async function readKept(): Promise<Kept | null> {
  try {
    const raw = await store?.get(META_KEY)
    const x = raw ? (JSON.parse(raw) as Kept) : null
    return x && typeof x.t === 'number' && x.by && typeof x.by === 'object' ? x : null
  } catch {
    return null
  }
}
const nameKey = (p: Position) => key(p.protocol.name) + '|' + key(p.protocol.id)

export async function fillProtocolMeta(positions: Position[]): Promise<void> {
  const need = positions.filter((p) => p.protocol.id !== 'wallet' && (!p.protocol.url || !p.protocol.logo))
  if (!need.length) return
  const kept = store ? await readKept() : null
  const fresh = !!kept && Date.now() - kept.t >= 0 && Date.now() - kept.t < META_TTL
  let found: (p: Position) => Found | undefined = () => undefined
  if (fresh && need.every((p) => nameKey(p) in kept!.by)) found = (p) => kept!.by[nameKey(p)]
  else {
    let byName: Map<string, LlamaProtocol>
    try {
      byName = await catalog()
    } catch {
      if (!kept) return
      found = (p) => kept.by[nameKey(p)]
      byName = new Map()
    }
    if (byName.size) {
      const look = (p: Position): Found => {
        const m = byName.get(key(p.protocol.name)) || byName.get(key(p.protocol.id))
        return m ? { url: m.url, logo: m.logo } : null
      }
      found = look
      if (store) {
        const by: Record<string, Found> = fresh ? { ...kept!.by } : {}
        for (const p of need) by[nameKey(p)] = look(p)
        await store.set(META_KEY, JSON.stringify({ t: fresh ? kept!.t : Date.now(), by } satisfies Kept)).catch(() => undefined)
      }
    }
  }
  for (const p of need) {
    const m = found(p)
    if (!m) continue
    if (!p.protocol.url && m.url) p.protocol = { ...p.protocol, url: m.url }
    if (!p.protocol.logo && m.logo) p.protocol = { ...p.protocol, logo: m.logo }
  }
}
