// What the browser's address bar suggests while typing: the person's favourites, then the well-known dApps from core
// (bridges, exchanges, lending, explorers: «relay» or «bridge» finds Relay), then ~1900 DeFi protocols (DefiLlama),
// so finding an app needs no search engine. One app is shown once.
import { dappLabel, matchScore, searchDapps, siteKey } from '@qwallet/core'
import { PROTOCOLS } from './protocols.generated'
import type { Fav } from './wallet'

const hostOf = (u: string) => {
  try {
    return new URL(u).host
  } catch {
    return u
  }
}

type Proto = Fav & { key: string; host: string }
let protos: Proto[] | null = null
function allProtocols(): Proto[] {
  if (!protos)
    protos = PROTOCOLS.split('\n').map((l) => {
      const [name, where, slug, net] = l.split('\t')
      return { name, url: 'https://' + where, slug: slug || undefined, net: net || undefined, key: name.toLowerCase(), host: where.toLowerCase() }
    })
  return protos
}
/** The protocol a site belongs to, for its name and logo. */
export const protocolOf = (url: string) => {
  const h = hostOf(url).replace(/^www\./, '')
  return allProtocols().find((p) => p.host === h || p.host.startsWith(h + '/'))
}

/** A suggestion and how it was found: lower `k` is better; `named` when what is typed is in its name or address. */
export interface Ranked {
  f: Fav
  k: number
  named: boolean
}
const plainUrl = (u: string) => u.replace(/^https:\/\/(www\.)?/, '').replace(/\/+$/, '').toLowerCase()

/**
 * Sites matching what is typed, best first: favourites a little ahead, then the well-known dApps, then protocols by
 * use. A word for a kind of app («bridge») puts the known apps of that kind ahead of protocols that merely have the
 * word in their name. A known dApp that is also a favourite (by name) is shown as the favourite; an address is shown
 * once; a protocol is left out when an app of the same site is already in the list.
 */
export function rank(q: string, favs: Fav[], limit = 8): Ranked[] {
  const found: (Ranked & { i: number; src: 'fav' | 'dapp' | 'proto' })[] = []
  favs.forEach((f, i) => {
    const r = matchScore(q, { name: f.name, host: hostOf(f.url) })
    if (r) found.push({ f, k: r.k - 0.5, named: r.named, i, src: 'fav' })
  })
  const favByName = new Map(favs.map((f) => [f.name.toLowerCase(), f]))
  // core's 0 / 0.5 (what it is) / 1 / 1.6 / 2 moved ahead of the protocols' 0 / 1 / 2: «bridge» lists the known bridges
  // before protocols on a bridge.* address
  searchDapps(q, 50).forEach(({ dapp: d, k, named }, i) => found.push({ f: favByName.get(d.name.toLowerCase()) || { name: d.name, url: d.url, slug: d.slug, net: dappLabel(d) }, k: k - 0.6, named, i: 1000 + i, src: 'dapp' }))
  allProtocols().forEach((p, i) => {
    const r = matchScore(q, { name: p.key, host: p.host })
    if (r) found.push({ f: p, k: r.k, named: r.named, i: 10_000 + i, src: 'proto' })
  })
  found.sort((a, b) => a.k - b.k || a.i - b.i)
  const urls = new Set<string>()
  const sites = new Set<string>()
  const out: Ranked[] = []
  for (const x of found) {
    const u = plainUrl(x.f.url)
    if (urls.has(u)) continue
    if (x.src === 'proto' && sites.has(siteKey(x.f.url))) continue
    urls.add(u)
    sites.add(siteKey(x.f.url))
    out.push({ f: { name: x.f.name, url: x.f.url, slug: x.f.slug, net: x.f.net }, k: x.k, named: x.named })
    if (out.length >= limit) break
  }
  return out
}

export const suggest = (q: string, favs: Fav[], limit = 8): Fav[] => rank(q, favs, limit).map((r) => r.f)

const looksLikeUrl = (v: string) => /^https?:\/\//i.test(v) || (!/\s/.test(v) && /^[\w-]+(\.[\w-]+)+(:\d+)?(\/.*)?$/.test(v))
/**
 * What Enter in the address bar opens: a link as is, else the best suggestion when what is typed is in its name or
 * address, else a web search (a word like «bridge» lists the bridges but opens none of them by itself).
 */
export function resolve(v: string, favs: Fav[]): string | null {
  const t = v.trim()
  if (!t) return null
  if (/^https?:\/\//i.test(t)) return t
  if (looksLikeUrl(t)) return 'https://' + t
  const best = rank(t, favs, 1)[0]
  return best?.named ? best.f.url : 'https://duckduckgo.com/?q=' + encodeURIComponent(t)
}
