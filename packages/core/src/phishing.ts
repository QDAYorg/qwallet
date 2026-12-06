// Phishing site list: MetaMask's eth-phishing-detect config (blocklist, allowlist, fuzzylist with its Levenshtein
// rule) and Phantom's open blocklist, fetched once a day and kept in the app's own storage. The ~120k listed
// domains are stored as sorted 53-bit hashes in a Float64Array (about 1 MB, sorted natively), so a lookup is a binary
// search in memory: no network, no delay on page loads, nothing sent anywhere about the sites the person opens.
import { fromB64, toB64 } from './bytes'

export const PHISHING_SOURCES = {
  metamask: 'https://raw.githubusercontent.com/MetaMask/eth-phishing-detect/main/src/config.json',
  phantom: 'https://raw.githubusercontent.com/phantom/blocklist/master/blocklist.yaml'
}
/** How often the list is fetched again. */
export const PHISHING_MAX_AGE = 24 * 3600_000

/** The list in memory: hashes of listed hosts, plus the few entries that need more than a host lookup. */
export interface PhishList {
  /** 53-bit hashes of the listed hosts, sorted, no duplicates */
  hashes: Float64Array
  /** listed pages on shared hosts (sites.google.com/view/…): host -> path prefixes */
  paths: Record<string, string[]>
  allow: string[]
  fuzzy: string[]
  tolerance: number
  /** when it was fetched (ms) */
  at: number
  count: number
}

export interface PhishVerdict {
  listed: boolean
  kind?: 'blocklist' | 'fuzzy'
  /** for a look-alike: the real site it imitates */
  like?: string
  host: string
}

/* ---------------- hashing ---------------- */
/**
 * cyrb53: two 32-bit lanes folded into a 53-bit integer, exact in a double. With ~120k hosts the chance that an
 * unlisted host hits a listed hash is about 1 in 10^11 per lookup.
 */
export function hash53(s: string): number {
  let h1 = 0xdeadbeef ^ s.length
  let h2 = 0x41c6ce57 ^ s.length
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i)
    h1 = Math.imul(h1 ^ c, 2654435761)
    h2 = Math.imul(h2 ^ c, 1597334677)
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909)
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909)
  return 4294967296 * (2097151 & h2) + (h1 >>> 0)
}
function sortedHashes(hosts: Iterable<string>): Float64Array {
  const all = Float64Array.from(hosts, hash53).sort()
  let n = 0
  for (let i = 0; i < all.length; i++) if (!n || all[n - 1] !== all[i]) all[n++] = all[i]
  return all.slice(0, n)
}
function hasHash(list: Float64Array, h: number): boolean {
  let a = 0
  let b = list.length - 1
  while (a <= b) {
    const m = (a + b) >> 1
    if (list[m] === h) return true
    if (list[m] < h) a = m + 1
    else b = m - 1
  }
  return false
}

/* ---------------- parsing the sources ---------------- */
/** A list entry as a lowercase host (and path), or null for junk. */
export function cleanEntry(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  // nearly every entry is already a plain lowercase host: one test instead of six replaces (fast on a phone)
  if (/^[a-z0-9][a-z0-9.-]*\.[a-z0-9-]+$/.test(raw) && !raw.startsWith('www.')) return raw
  let s = raw.trim().toLowerCase().replace(/^["']|["']$/g, '')
  s = s.replace(/^[a-z]+:\/\//, '').replace(/^\*\./, '').replace(/^www\./, '')
  s = s.replace(/[?#].*$/, '').replace(/\/+$/, '')
  if (!s || s.length > 300 || !/^[a-z0-9.\-_]+(:\d+)?(\/[^\s]*)?$/.test(s)) return null
  return s
}

export interface PhishSource {
  blocklist: string[]
  allowlist: string[]
  fuzzylist: string[]
  tolerance: number
}
/** MetaMask's config.json (version 2: blacklist / whitelist / fuzzylist / tolerance). */
export function parseMetaMask(json: any): PhishSource {
  const arr = (x: unknown) => (Array.isArray(x) ? x : [])
  return {
    blocklist: arr(json?.blacklist ?? json?.blocklist).map(cleanEntry).filter((x): x is string => !!x),
    allowlist: arr(json?.whitelist ?? json?.allowlist).map(cleanEntry).filter((x): x is string => !!x),
    fuzzylist: arr(json?.fuzzylist).map(cleanEntry).filter((x): x is string => !!x && !x.includes('/')),
    tolerance: Number.isInteger(json?.tolerance) && json.tolerance >= 0 && json.tolerance <= 3 ? json.tolerance : 1
  }
}
/** Phantom's blocklist.yaml: "- url: domain" lines. */
export function parsePhantomYaml(text: string): string[] {
  const out: string[] = []
  for (const line of String(text).split('\n')) {
    const m = /^\s*-\s*url:\s*(.+?)\s*$/.exec(line)
    const e = m && cleanEntry(m[1])
    if (e) out.push(e)
  }
  return out
}

export function buildPhishList(sources: { blocklist: string[]; allowlist?: string[]; fuzzylist?: string[]; tolerance?: number }, at = Date.now()): PhishList {
  const hosts = new Set<string>()
  const paths: Record<string, string[]> = {}
  for (const e of sources.blocklist) {
    const slash = e.indexOf('/')
    if (slash < 0) hosts.add(e)
    else (paths[e.slice(0, slash)] ||= []).push(e.slice(slash))
  }
  const hashes = sortedHashes(hosts)
  return { hashes, paths, allow: [...new Set(sources.allowlist || [])], fuzzy: [...new Set(sources.fuzzylist || [])], tolerance: sources.tolerance ?? 1, at, count: hashes.length + Object.values(paths).reduce((n, p) => n + p.length, 0) }
}

/* ---------------- matching ---------------- */
export function levenshtein(a: string, b: string): number {
  if (a === b) return 0
  if (!a.length) return b.length
  if (!b.length) return a.length
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i)
  for (let i = 1; i <= a.length; i++) {
    const cur = [i]
    for (let j = 1; j <= b.length; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1))
    prev = cur
  }
  return prev[b.length]
}
/** "app.uniswap.org" -> "app.uniswap": MetaMask compares names without the top-level domain. */
const fuzzyForm = (host: string) => host.split('.').slice(0, -1).join('.').replace(/^www\./, '')
/** The host itself or one of its parent domains is the entry (a.b.evil.com matches evil.com). */
const underDomain = (host: string, entry: string) => host === entry || host.endsWith('.' + entry)

/** The host (lowercase, no port) of a URL, an origin or a bare host. */
export function hostOf(urlOrHost: string): string {
  const s = String(urlOrHost || '').trim().toLowerCase()
  try {
    if (/^[a-z][a-z0-9+.-]*:\/\//.test(s)) return new URL(s).hostname.replace(/\.$/, '')
  } catch {
    /* not a URL */
  }
  return s.replace(/[/?#].*$/, '').replace(/:\d+$/, '').replace(/\.$/, '')
}
const LOCAL = /^(localhost|127\.\d+\.\d+\.\d+|\[::1\]|::1)$/

/**
 * Is this site on the list? The host and each parent domain are looked up (so subdomains of a listed site are
 * caught), then listed pages on shared hosts by path, then MetaMask's look-alike rule: a name within `tolerance`
 * edits of a protected one (metamask.io, opensea.io, …) is phishing unless it is on the allowlist.
 */
export function checkPhishing(list: PhishList | null, url: string): PhishVerdict {
  const host = hostOf(url)
  const none = { listed: false, host }
  if (!list || !host || LOCAL.test(host) || !host.includes('.')) return none
  const bare = host.replace(/^www\./, '')
  if (list.allow.some((a) => underDomain(bare, a))) return none
  const parts = bare.split('.')
  for (let i = 0; i < parts.length - 1; i++) if (hasHash(list.hashes, hash53(parts.slice(i).join('.')))) return { listed: true, kind: 'blocklist', host }
  const ps = list.paths[bare]
  if (ps) {
    let path = ''
    try {
      path = new URL(/^[a-z]+:\/\//i.test(url) ? url : 'https://' + url).pathname.toLowerCase().replace(/\/+$/, '')
    } catch {
      /* no path */
    }
    if (path && ps.some((p) => path === p || path.startsWith(p + '/'))) return { listed: true, kind: 'blocklist', host }
  }
  if (list.tolerance > 0) {
    const f = fuzzyForm(bare)
    const like = list.fuzzy.find((t) => !underDomain(bare, t) && levenshtein(f, fuzzyForm(t)) <= list.tolerance)
    if (like) return { listed: true, kind: 'fuzzy', like, host }
  }
  return none
}

/* ---------------- storage ---------------- */
/** Text key-value storage of the app (chrome.storage.local, AsyncStorage). */
export interface TextStore {
  get(key: string): Promise<string | null>
  set(key: string, value: string): Promise<void>
}
/** Android's AsyncStorage cannot read a value over ~2 MB, so the hashes are stored in parts. */
const CHUNK = 400_000
const META = 'qwallet.phishing.meta'
const PART = (i: number) => `qwallet.phishing.${i}`

export function serializePhishList(list: PhishList): { meta: string; parts: string[] } {
  const b64 = toB64(new Uint8Array(list.hashes.buffer, list.hashes.byteOffset, list.hashes.byteLength))
  const parts: string[] = []
  for (let i = 0; i < b64.length; i += CHUNK) parts.push(b64.slice(i, i + CHUNK))
  return { meta: JSON.stringify({ v: 2, at: list.at, count: list.count, parts: parts.length, paths: list.paths, allow: list.allow, fuzzy: list.fuzzy, tolerance: list.tolerance }), parts }
}
export function deserializePhishList(meta: string, parts: string[]): PhishList | null {
  try {
    const m = JSON.parse(meta)
    if (m?.v !== 2 || parts.length !== m.parts) return null
    const bytes = fromB64(parts.join(''))
    if (bytes.length % 8) return null
    // a fresh buffer: Float64Array needs 8-byte alignment
    const hashes = new Float64Array(bytes.length / 8)
    new Uint8Array(hashes.buffer).set(bytes)
    return { hashes, paths: m.paths || {}, allow: m.allow || [], fuzzy: m.fuzzy || [], tolerance: m.tolerance ?? 1, at: m.at || 0, count: m.count || hashes.length }
  } catch {
    return null
  }
}
export async function savePhishList(store: TextStore, list: PhishList) {
  const { meta, parts } = serializePhishList(list)
  for (let i = 0; i < parts.length; i++) await store.set(PART(i), parts[i])
  // the meta last: a half-written list is never read
  await store.set(META, meta)
}
export async function readPhishList(store: TextStore): Promise<PhishList | null> {
  const meta = await store.get(META).catch(() => null)
  if (!meta) return null
  let n = 0
  try {
    n = JSON.parse(meta).parts
  } catch {
    return null
  }
  if (!Number.isInteger(n) || n < 0 || n > 64) return null
  const parts = await Promise.all(Array.from({ length: n }, (_, i) => store.get(PART(i)).catch(() => null)))
  if (parts.some((p) => p === null)) return null
  return deserializePhishList(meta, parts as string[])
}

/** Fetch both sources and build the list. MetaMask's is required; Phantom's is added when it answers. */
export async function fetchPhishList(fetcher: typeof fetch = fetch, timeoutMs = 60_000): Promise<PhishList> {
  const get = async (url: string) => {
    const c = new AbortController()
    const t = setTimeout(() => c.abort(), timeoutMs)
    try {
      const r = await fetcher(url, { signal: c.signal, cache: 'no-store' } as RequestInit)
      if (!r.ok) throw new Error(`HTTP ${r.status}`)
      return await r.text()
    } finally {
      clearTimeout(t)
    }
  }
  const [mm, ph] = await Promise.all([get(PHISHING_SOURCES.metamask), get(PHISHING_SOURCES.phantom).catch(() => '')])
  // short pauses between the steps: on a phone the screen keeps drawing while the list is rebuilt
  const tick = () => new Promise((r) => setTimeout(r, 0))
  const json = JSON.parse(mm)
  await tick()
  const src = parseMetaMask(json)
  if (src.blocklist.length < 1000) throw new Error('The phishing list came back empty')
  await tick()
  return buildPhishList({ ...src, blocklist: [...src.blocklist, ...parsePhantomYaml(ph)] })
}

/**
 * The list one app keeps in memory: `ready()` loads it from storage once (and starts a refresh when it is older
 * than a day). With no list yet (first run, unreadable storage) `ready()` waits for the download, up to `firstWaitMs`,
 * so a listed site opened right after install is still caught; while it stays missing every `ready()` tries again,
 * at most once a minute. `check()` is synchronous and returns "not listed" only when there is no list at all.
 */
export class PhishingGuard {
  list: PhishList | null = null
  private loading: Promise<void> | null = null
  private refreshing: Promise<void> | null = null
  private tried = 0
  constructor(
    private store: TextStore,
    private fetcher: typeof fetch = (...a) => fetch(...a),
    private firstWaitMs = 20_000
  ) {}
  async ready(): Promise<void> {
    this.loading ??= readPhishList(this.store).then(
      (l) => {
        if (l) this.list = l
        if (!l || Date.now() - l.at > PHISHING_MAX_AGE) void this.refresh()
      },
      () => void this.refresh()
    )
    await this.loading
    if (this.list) return
    if (!this.refreshing && Date.now() - this.tried > 60_000) void this.refresh()
    if (this.refreshing) {
      let timer: ReturnType<typeof setTimeout> | undefined
      await Promise.race([this.refreshing, new Promise<void>((r) => (timer = setTimeout(r, this.firstWaitMs)))])
      clearTimeout(timer)
    }
  }
  refresh(): Promise<void> {
    if (!this.refreshing) this.tried = Date.now()
    this.refreshing ??= fetchPhishList(this.fetcher)
      .then(async (l) => {
        this.list = l
        await savePhishList(this.store, l).catch(() => undefined)
      })
      .catch(() => undefined)
      .finally(() => (this.refreshing = null))
    return this.refreshing
  }
  /** A day has passed since the last fetch: fetch again (callers do this on startup or on a timer). */
  maybeRefresh() {
    if (this.list && Date.now() - this.list.at > PHISHING_MAX_AGE) void this.refresh()
  }
  check(url: string): PhishVerdict {
    return checkPhishing(this.list, url)
  }
}

/** The warning shown before a listed site connects or asks for a signature (both apps). */
export function phishingMessage(v: PhishVerdict): string {
  return v.kind === 'fuzzy' && v.like
    ? `${v.host} imitates ${v.like}: the address differs by one letter. This is almost certainly phishing. The wallet will not connect to it or sign anything for it`
    : `${v.host} is on the phishing lists (MetaMask, Phantom). Sites like this steal recovery phrases and signatures. The wallet will not connect to it or sign anything for it`
}
