// Logos for position tokens the providers left without one: Jupiter's token data first, then the token's own
// on-chain metadata (Token-2022 extension or Metaplex account → its JSON → image). What was found (or that nothing
// was) is kept in the same small store as DefiLlama's catalogue, so a new start does not ask again for a week.
// A token that still has none is drawn with its protocol's logo, and only then with a letter (the apps do that).
import type { Position } from './shared/types'
import { jupTokens } from './prices'
import { solRpc } from './solana'
import { onchainTokenMeta } from '../sol/tokenmeta'
import type { MetaStore } from './protometa'

let store: MetaStore | null = null
export const setLogoStore = (s: MetaStore | null) => void (store = s)
export const LOGOS_KEY = 'positions.logos'
export const LOGOS_TTL = 7 * 86_400_000
type Kept = { t: number; by: Record<string, string | null> }

async function readKept(): Promise<Kept | null> {
  try {
    const raw = await store?.get(LOGOS_KEY)
    const x = raw ? (JSON.parse(raw) as Kept) : null
    return x && typeof x.t === 'number' && x.by && typeof x.by === 'object' ? x : null
  } catch {
    return null
  }
}

/** Sets `logo` on Solana position tokens that have a mint and no logo. Never throws. */
export async function fillTokenLogos(positions: Position[]): Promise<void> {
  const need = positions.flatMap((p) => (p.chain === 'solana' ? p.tokens.filter((t) => !t.logo && t.address) : []))
  if (!need.length) return
  const kept = await readKept()
  const fresh = !!kept && Date.now() - kept.t >= 0 && Date.now() - kept.t < LOGOS_TTL
  const by: Record<string, string | null> = fresh ? { ...kept!.by } : {}
  const ask = [...new Set(need.map((t) => t.address!))].filter((m) => !(m in by))
  if (ask.length) {
    const jup = await jupTokens(ask).catch(() => new Map())
    const rest = ask.filter((m) => !jup.get(m)?.icon)
    const chain = rest.length ? await onchainTokenMeta((method, params) => solRpc(method, params || []), rest).catch(() => new Map()) : new Map()
    for (const m of ask) {
      const icon = jup.get(m)?.icon || chain.get(m)?.image
      // a mint the network did not answer for is asked again next time
      if (icon || jup.has(m) || chain.has(m)) by[m] = icon || null
    }
    if (store) await store.set(LOGOS_KEY, JSON.stringify({ t: fresh ? kept!.t : Date.now(), by } satisfies Kept)).catch(() => undefined)
  }
  for (const t of need) {
    const icon = by[t.address!]
    if (icon) t.logo = icon
  }
}
