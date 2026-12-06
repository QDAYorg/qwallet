// NFTs of a wallet, view only. EVM: Blockscout v2 where it answers (the chains in BLOCKSCOUT), Routescan on
// Avalanche (it lists only contract and id, so the metadata is read from tokenURI when a tile is shown).
// Solana: the user's own RPC when it speaks DAS (Helius), else Magic Eden's public API; no public RPC has DAS.
// Nothing here runs until the gallery opens. Pictures go through the image proxy as small WebP thumbnails.
import { getJson, jsonRpc } from './rpc'
import { fromB64, fromUtf8 } from './bytes'
import { iconUrl, rawIconUrl } from './prices'
import { isSpamNft } from './spam'
import type { EvmChain } from './evm/chains'
import { client } from './evm/ops'
import { BLOCKSCOUT, ROUTESCAN, cleanText } from './evm/tokens'

export type NftKind = 'ERC-721' | 'ERC-1155' | 'Solana' | 'cNFT' | 'Core'
export interface Nft {
  /** unique in a gallery: evm:<chainId>:<contract>:<tokenId> or sol:<mint> */
  key: string
  chain: 'evm' | 'solana'
  chainId?: number
  /** network name for the screen: Ethereum, Base, Solana */
  network: string
  /** EVM contract, or the Solana mint / asset id */
  address: string
  tokenId?: string
  kind: NftKind
  name: string
  collection?: string
  /** the picture as the source gives it (https, ipfs://, ar:// or a small data: image) */
  image?: string
  /** a ready small copy from the source (Blockscout's 250 px one) */
  thumb?: string
  /** the NFT is a video or an animation; the gallery shows its still */
  animated?: boolean
  /** ERC-1155 copies held, when more than one */
  amount?: string
  description?: string
  explorer?: string
  /** hidden behind "Hidden" (spam filter) */
  spam?: boolean
  /** the source had no metadata: resolveNftMeta reads tokenURI when the tile is shown */
  needsMeta?: boolean
}
export type NftVia = 'Blockscout' | 'Routescan' | 'Magic Eden' | 'DAS'
export interface NftSource {
  network: string
  chain: 'evm' | 'solana'
  chainId?: number
  via?: NftVia
  /** ok; failed = the source did not answer; none = no keyless source for this network; mainnet-only = Solana in test mode */
  state: 'ok' | 'failed' | 'none' | 'mainnet-only'
  count: number
  /** the source has more than were loaded */
  more?: boolean
}
export interface NftGallery {
  items: Nft[]
  sources: NftSource[]
  at: number
}
/** What the parsers need of a chain. */
export type NftChainRef = Pick<EvmChain, 'id' | 'name' | 'explorer'>

const ADDR = /^0x[0-9a-fA-F]{40}$/
const MINT = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/
const DIGITS = /^\d{1,80}$/
/** Pictures: web and storage links, and inline images up to ~100 KB (an on-chain SVG). Nothing else is loaded. */
function media(v: unknown): string | undefined {
  if (typeof v !== 'string') return undefined
  const s = v.trim()
  if (/^data:image\/(png|jpeg|jpg|gif|webp|svg\+xml)[;,]/i.test(s)) return s.length <= 140_000 ? s : undefined
  if (/^(https?:\/\/|ipfs:\/\/|ar:\/\/)\S+$/i.test(s) && s.length <= 2048) return s
  return undefined
}
const https = (v: unknown) => (typeof v === 'string' && /^https:\/\/\S+$/.test(v) && v.length <= 2048 ? v : undefined)
const big = (v: unknown) => {
  try {
    return typeof v === 'string' && DIGITS.test(v) ? BigInt(v) : typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 ? BigInt(v) : undefined
  } catch {
    return undefined
  }
}
/** "#3445…0115" for the long ids of ENS-like collections */
const shortId = (id: string) => (id.length > 12 ? `${id.slice(0, 4)}…${id.slice(-4)}` : id)
const fallbackName = (collection: string | undefined, id?: string) => (id !== undefined ? `${collection || 'NFT'} #${shortId(id)}` : collection || 'NFT')
export const nftEvmExplorer = (chain: Pick<EvmChain, 'explorer'>, contract: string, tokenId: string) => (chain.explorer ? `${chain.explorer}/nft/${contract}/${tokenId}` : undefined)
export const nftSolExplorer = (mint: string) => `https://solscan.io/token/${mint}`

/* ---------------- parsers (tested on recorded answers) ---------------- */

/** Blockscout v2 /addresses/{a}/nft: the items and the query for the next page. */
export function parseBlockscoutNfts(j: unknown, chain: NftChainRef): { items: Nft[]; next?: Record<string, string> } {
  const items = (j as any)?.items
  if (!Array.isArray(items)) throw new Error('Blockscout: unexpected response')
  const out: Nft[] = []
  for (const x of items as any[]) {
    const t = x?.token
    const contract = String(t?.address_hash ?? t?.address ?? '')
    const kind = x?.token_type ?? t?.type
    const tokenId = typeof x?.id === 'string' && DIGITS.test(x.id) ? x.id : undefined
    if (!ADDR.test(contract) || (kind !== 'ERC-721' && kind !== 'ERC-1155') || tokenId === undefined) continue
    const md = x.metadata && typeof x.metadata === 'object' ? x.metadata : null
    const collection = cleanText(t?.name, 60) || undefined
    const image = media(x.image_url) || media(md?.image) || media(md?.image_url) || (/^image\//.test(String(x.media_type)) ? media(x.media_url) : undefined)
    const value = big(x.value)
    const description = cleanText(md?.description, 400) || undefined
    const name = cleanText(md?.name, 80) || fallbackName(collection, tokenId)
    out.push({
      key: `evm:${chain.id}:${contract.toLowerCase()}:${tokenId}`,
      chain: 'evm',
      chainId: chain.id,
      network: chain.name,
      address: contract,
      tokenId,
      kind,
      name,
      collection,
      image,
      thumb: https(x.thumbnails?.['250x250']),
      animated: !!(media(x.animation_url) || media(md?.animation_url)) || /^video\//.test(String(x.media_type)) || undefined,
      amount: kind === 'ERC-1155' && value !== undefined && value > 1n ? value.toString() : undefined,
      description,
      explorer: nftEvmExplorer(chain, contract, tokenId),
      spam: isSpamNft({ name: cleanText(md?.name, 80), collection, symbol: cleanText(t?.symbol, 24), description, reputation: typeof t?.reputation === 'string' ? t.reputation : undefined, nameless: !collection && !cleanText(t?.symbol, 24) }) || undefined,
      needsMeta: !image && !md ? true : undefined
    })
  }
  const np = (j as any)?.next_page_params
  const next = np && typeof np === 'object' ? Object.fromEntries(Object.entries(np).filter(([, v]) => v !== null && v !== undefined).map(([k, v]) => [k, String(v)])) : undefined
  return { items: out, next: next && Object.keys(next).length ? next : undefined }
}

/** Routescan /erc721-holdings and /erc1155-holdings: contract, id and collection name only. */
export function parseRoutescanNfts(j: unknown, chain: NftChainRef, kind: 'ERC-721' | 'ERC-1155'): { items: Nft[]; more: boolean } {
  const items = (j as any)?.items
  if (!Array.isArray(items)) throw new Error('Routescan: unexpected response')
  const out: Nft[] = []
  for (const x of items as any[]) {
    const contract = String(x?.tokenAddress ?? '')
    const tokenId = typeof x?.tokenId === 'string' && DIGITS.test(x.tokenId) ? x.tokenId : undefined
    if (!ADDR.test(contract) || tokenId === undefined) continue
    const collection = cleanText(x.collectionName, 60) || undefined
    const value = big(x.balance)
    out.push({
      key: `evm:${chain.id}:${contract.toLowerCase()}:${tokenId}`,
      chain: 'evm',
      chainId: chain.id,
      network: chain.name,
      address: contract,
      tokenId,
      kind,
      name: fallbackName(collection, tokenId),
      collection,
      amount: kind === 'ERC-1155' && value !== undefined && value > 1n ? value.toString() : undefined,
      explorer: nftEvmExplorer(chain, contract, tokenId),
      spam: isSpamNft({ collection, symbol: cleanText(x.collectionSymbol, 24) }) || undefined,
      needsMeta: true
    })
  }
  return { items: out, more: !!(j as any)?.link?.next }
}

/** Magic Eden v2 /wallets/{w}/tokens. */
export function parseMagicEdenTokens(j: unknown): Nft[] {
  if (!Array.isArray(j)) throw new Error('Magic Eden: unexpected response')
  const out: Nft[] = []
  for (const x of j as any[]) {
    const mint = String(x?.mintAddress ?? '')
    if (!MINT.test(mint)) continue
    const collection = cleanText(x.collectionName, 60) || undefined
    const raw = cleanText(x.name, 80)
    const files = Array.isArray(x.properties?.files) ? x.properties.files : []
    out.push({
      key: `sol:${mint}`,
      chain: 'solana',
      network: 'Solana',
      address: mint,
      kind: x.isCompressed === true ? 'cNFT' : 'Solana',
      name: raw || fallbackName(collection),
      collection,
      image: media(x.image) || media(files.find((f: any) => /^image\//.test(String(f?.type)))?.uri),
      animated: !!media(x.animationUrl) || files.some((f: any) => /^video\//.test(String(f?.type))) || undefined,
      explorer: nftSolExplorer(mint),
      spam: isSpamNft({ name: raw, collection }) || undefined
    })
  }
  return out
}

const DAS_NFT = new Set(['V1_NFT', 'V2_NFT', 'LEGACY_NFT', 'ProgrammableNFT', 'V1_PRINT', 'MplCoreAsset'])
/** DAS getAssetsByOwner result (Helius and other DAS RPCs): NFTs only, burnt ones dropped. */
export function parseDasAssets(r: unknown): { items: Nft[]; total?: number } {
  const items = (r as any)?.items
  if (!Array.isArray(items)) throw new Error('DAS: unexpected response')
  const out: Nft[] = []
  for (const a of items as any[]) {
    const id = String(a?.id ?? '')
    if (!MINT.test(id) || a?.burnt === true || !DAS_NFT.has(a?.interface)) continue
    const c = a.content || {}
    const md = c.metadata || {}
    const group = Array.isArray(a.grouping) ? a.grouping.find((g: any) => g?.group_key === 'collection') : undefined
    const collection = cleanText(group?.collection_metadata?.name, 60) || undefined
    const files = Array.isArray(c.files) ? c.files : []
    const raw = cleanText(md.name, 80)
    const description = cleanText(md.description, 400) || undefined
    out.push({
      key: `sol:${id}`,
      chain: 'solana',
      network: 'Solana',
      address: id,
      kind: a.compression?.compressed === true ? 'cNFT' : a.interface === 'MplCoreAsset' ? 'Core' : 'Solana',
      name: raw || fallbackName(collection),
      collection,
      image: media(c.links?.image) || media(files.find((f: any) => /^image\//.test(String(f?.mime)))?.uri) || media(files[0]?.uri),
      animated: !!media(c.links?.animation_url) || undefined,
      description,
      explorer: nftSolExplorer(id),
      spam: isSpamNft({ name: raw, collection, symbol: cleanText(md.symbol, 24), description }) || undefined
    })
  }
  const total = Number((r as any)?.total)
  return { items: out, total: Number.isFinite(total) ? total : undefined }
}

/* ---------------- metadata read from the contract (Routescan items) ---------------- */

/**
 * The address to fetch a tokenURI from: ipfs:// and ar:// go to gateways, the ERC-1155 {id} placeholder becomes
 * the id as 64 hex digits, data: JSON is returned as is. Anything else (javascript:, file:) gives undefined.
 */
export function metadataUrl(uri: unknown, tokenId: string): string | undefined {
  if (typeof uri !== 'string') return undefined
  let u = uri.trim()
  if (/^data:application\/json/i.test(u)) return u
  if (u.includes('{id}')) u = u.replace(/\{id\}/g, BigInt(tokenId).toString(16).padStart(64, '0'))
  const raw = rawIconUrl(u)
  return raw && /^https?:\/\/\S+$/.test(raw) ? raw : undefined
}
/** Decodes a data:application/json URI (base64 or plain). */
export function decodeDataJson(u: string): unknown {
  const comma = u.indexOf(',')
  if (comma < 0) throw new Error('data: no comma')
  const head = u.slice(0, comma)
  const body = u.slice(comma + 1)
  return JSON.parse(/;base64$/i.test(head) ? fromUtf8(fromB64(body)) : decodeURIComponent(body))
}
/** Name, picture and description from an NFT metadata JSON (OpenSea / Metaplex shape). */
export function parseNftMetadata(j: unknown): Pick<Nft, 'name' | 'image' | 'description' | 'animated'> | null {
  if (!j || typeof j !== 'object') return null
  const m = j as any
  const name = cleanText(m.name, 80)
  return {
    name,
    image: media(m.image) || media(m.image_url) || media(m.image_data && /^\s*<svg/i.test(String(m.image_data)) ? `data:image/svg+xml;charset=utf-8,${encodeURIComponent(m.image_data)}` : undefined),
    description: cleanText(m.description, 400) || undefined,
    animated: !!media(m.animation_url) || undefined
  }
}

const TOKEN_URI_ABI = [
  { type: 'function', name: 'tokenURI', stateMutability: 'view', inputs: [{ name: 'id', type: 'uint256' }], outputs: [{ type: 'string' }] },
  { type: 'function', name: 'uri', stateMutability: 'view', inputs: [{ name: 'id', type: 'uint256' }], outputs: [{ type: 'string' }] }
] as const
const metaCache = new Map<string, Promise<Partial<Nft>>>()
let metaRunning = 0
const metaQueue: (() => void)[] = []
const slot = () => (metaRunning < 3 ? (metaRunning++, Promise.resolve()) : new Promise<void>((r) => metaQueue.push(() => (metaRunning++, r()))))
const release = () => (metaRunning--, metaQueue.shift()?.())

/**
 * For an item the source gave no metadata for: reads tokenURI (ERC-721) or uri (ERC-1155) from the contract and
 * fetches the JSON. Three at a time, cached for the session; failures give {} (the tile keeps its placeholder).
 */
export function resolveNftMeta(n: Nft): Promise<Partial<Nft>> {
  if (n.chain !== 'evm' || !n.chainId || n.tokenId === undefined) return Promise.resolve({})
  const hit = metaCache.get(n.key)
  if (hit) return hit
  const run = (async (): Promise<Partial<Nft>> => {
    await slot()
    try {
      const c = client(n.chainId!)
      const uri = await c.readContract({ address: n.address as `0x${string}`, abi: TOKEN_URI_ABI, functionName: n.kind === 'ERC-1155' ? 'uri' : 'tokenURI', args: [BigInt(n.tokenId!)] }).catch(() => undefined)
      const url = metadataUrl(uri, n.tokenId!)
      if (!url) return {}
      const j = url.startsWith('data:') ? decodeDataJson(url) : await getJson(url, { timeoutMs: 8000, retries: 0 })
      const m = parseNftMetadata(j)
      if (!m) return {}
      const out: Partial<Nft> = { image: m.image, description: m.description, animated: m.animated }
      if (m.name) out.name = m.name
      if (isSpamNft({ name: m.name, collection: n.collection, description: m.description })) out.spam = true
      return out
    } catch {
      return {}
    } finally {
      release()
    }
  })()
  metaCache.set(n.key, run)
  return run
}

/** ERC-1155 copies for a tile badge: "×12", "×45K", "×3M" (no Intl needed: Hermes may lack compact notation). */
export function nftCopies(a: string): string {
  const n = Number(a)
  if (!Number.isFinite(n)) return '×?'
  if (n >= 1e9) return '×1B+'
  if (n >= 1e6) return `×${Math.floor(n / 1e6)}M`
  if (n >= 1e5) return `×${Math.floor(n / 1e3)}K`
  return `×${a}`
}
/** The full count with thin spaces between thousands, exact for any size. */
export const nftCount = (a: string) => a.replace(/\B(?=(\d{3})+(?!\d))/g, ' ')

/* ---------------- pictures ---------------- */

/**
 * The picture for a tile (`px` wide) or the detail view: through the image proxy as WebP, so IPFS, SVG and big
 * originals come back small (an animated GIF as its first frame). Inline data: images are used as they are;
 * where SVG cannot be drawn (React Native's Image), pass `svg: false` to get undefined for inline SVG.
 */
export function nftImage(n: Pick<Nft, 'image' | 'thumb'>, px = 256, o: { full?: boolean; svg?: boolean } = {}): string | undefined {
  const src = o.full ? n.image || n.thumb : n.thumb || n.image
  if (!src) return undefined
  if (src.startsWith('data:')) return o.svg === false && /^data:image\/svg/i.test(src) ? undefined : src
  return iconUrl(src, px, { output: 'webp', fit: o.full ? 'inside' : 'cover' })
}
/** The second try when the proxy fails: the picture itself (IPFS moved to a fast gateway). */
export const nftImageDirect = (n: Pick<Nft, 'image' | 'thumb'>) => {
  const src = n.thumb || n.image
  return src && !src.startsWith('data:') ? rawIconUrl(src) : undefined
}

/* ---------------- loading ---------------- */

const PAGES = 3
const cache = new Map<string, { at: number; items: Nft[]; source: NftSource }>()
const inflight = new Map<string, Promise<{ items: Nft[]; source: NftSource }>>()
const TTL = 10 * 60_000

function cached(key: string, fresh: boolean, run: () => Promise<{ items: Nft[]; source: NftSource }>) {
  const hit = cache.get(key)
  if (!fresh && hit && Date.now() - hit.at < TTL) return Promise.resolve(hit)
  const running = inflight.get(key)
  if (running) return running
  const p = run()
    .then((r) => (r.source.state === 'ok' && cache.set(key, { ...r, at: Date.now() }), r))
    .finally(() => inflight.delete(key))
  inflight.set(key, p)
  return p
}

async function blockscoutNfts(chain: NftChainRef, owner: string, timeoutMs: number): Promise<{ items: Nft[]; more: boolean }> {
  const items: Nft[] = []
  let next: Record<string, string> | undefined
  for (let page = 0; page < PAGES; page++) {
    const q = new URLSearchParams({ type: 'ERC-721,ERC-1155', ...(next || {}) })
    // one long try: Base's instance took 76 s for a spam-heavy wallet (13.11.2026); other networks show meanwhile
    const j = await getJson(`${BLOCKSCOUT[chain.id]}/api/v2/addresses/${owner}/nft?${q}`, { timeoutMs, retries: 0 }).catch((e) => {
      if (!page) throw e
      return null
    })
    if (!j) return { items, more: true }
    const r = parseBlockscoutNfts(j, chain)
    items.push(...r.items)
    next = r.next
    if (!next) return { items, more: false }
  }
  return { items, more: true }
}
async function routescanNfts(chain: NftChainRef, owner: string, timeoutMs: number): Promise<{ items: Nft[]; more: boolean }> {
  const net = ROUTESCAN[chain.id]
  const get = (path: string, kind: 'ERC-721' | 'ERC-1155') => getJson(`https://api.routescan.io/v2/network/${net}/evm/${chain.id}/address/${owner}/${path}?limit=100`, { timeoutMs, retries: 1 }).then((j) => parseRoutescanNfts(j, chain, kind))
  const [a, b] = await Promise.all([get('erc721-holdings', 'ERC-721'), get('erc1155-holdings', 'ERC-1155')])
  return { items: [...a.items, ...b.items], more: a.more || b.more }
}

/** One EVM chain: Blockscout where it is listed, else Routescan, else no source. */
export function evmNfts(chain: NftChainRef, owner: string, o: { fresh?: boolean; timeoutMs?: number } = {}): Promise<{ items: Nft[]; source: NftSource }> {
  const base: NftSource = { network: chain.name, chain: 'evm', chainId: chain.id, state: 'none', count: 0 }
  const via: NftVia | undefined = BLOCKSCOUT[chain.id] ? 'Blockscout' : ROUTESCAN[chain.id] ? 'Routescan' : undefined
  if (!via || !ADDR.test(owner)) return Promise.resolve({ items: [], source: base })
  return cached(`${chain.id}|${owner.toLowerCase()}`, !!o.fresh, async () => {
    try {
      const r = await (via === 'Blockscout' ? blockscoutNfts : routescanNfts)(chain, owner, o.timeoutMs ?? 40_000)
      return { items: r.items, source: { ...base, via, state: 'ok', count: r.items.length, more: r.more || undefined } }
    } catch {
      return { items: [], source: { ...base, via, state: 'failed' } }
    }
  })
}

async function magicEdenNfts(owner: string, timeoutMs: number): Promise<{ items: Nft[]; more: boolean }> {
  const items: Nft[] = []
  for (let page = 0; page < 2; page++) {
    const j = await getJson(`https://api-mainnet.magiceden.dev/v2/wallets/${owner}/tokens?offset=${page * 500}&limit=500`, { timeoutMs, retries: page ? 0 : 1 })
    const part = parseMagicEdenTokens(j)
    items.push(...part)
    if ((j as unknown[]).length < 500) return { items, more: false }
  }
  return { items, more: true }
}
async function dasNfts(rpc: string, owner: string): Promise<{ items: Nft[]; more: boolean }> {
  const call = jsonRpc(rpc)
  const params = { ownerAddress: owner, page: 1, limit: 1000 }
  // Helius takes `options`; other DAS servers may refuse it, so the second try sends the bare query
  const r = await call<unknown>('getAssetsByOwner', { ...params, options: { showCollectionMetadata: true, showFungible: false } } as any).catch((e) => {
    if (/method|not (found|supported|available)/i.test(String(e?.message))) throw e
    return call<unknown>('getAssetsByOwner', params as any)
  })
  const p = parseDasAssets(r)
  return { items: p.items, more: p.total !== undefined && p.total > 1000 }
}

/**
 * Solana NFTs: the user's own RPC through DAS first (it sees compressed NFTs too), Magic Eden when there is no
 * such RPC or it does not speak DAS. Mainnet only: neither lists devnet.
 */
export function solanaNfts(owner: string, o: { mainnet: boolean; rpc?: string; fresh?: boolean; timeoutMs?: number }): Promise<{ items: Nft[]; source: NftSource }> {
  const base: NftSource = { network: 'Solana', chain: 'solana', state: 'mainnet-only', count: 0 }
  if (!o.mainnet || !MINT.test(owner)) return Promise.resolve({ items: [], source: base })
  return cached(`sol|${owner}|${o.rpc || ''}`, !!o.fresh, async () => {
    if (o.rpc) {
      const r = await dasNfts(o.rpc, owner).catch(() => null)
      if (r) return { items: r.items, source: { ...base, via: 'DAS', state: 'ok', count: r.items.length, more: r.more || undefined } }
    }
    try {
      const r = await magicEdenNfts(owner, o.timeoutMs ?? 15_000)
      return { items: r.items, source: { ...base, via: 'Magic Eden', state: 'ok', count: r.items.length, more: r.more || undefined } }
    } catch {
      return { items: [], source: { ...base, via: 'Magic Eden', state: 'failed' } }
    }
  })
}

export interface NftQuery {
  sol?: string
  evm?: string
  mainnet: boolean
  /** the EVM networks shown in the wallet (chainsFor(mainnet)); those without a keyless source are reported as such */
  chains: NftChainRef[]
  /** the user's own Solana RPC (mainnet), tried for DAS first */
  solRpc?: string
  /** skip the 10-minute cache (pull to refresh) */
  fresh?: boolean
  /** called as each network answers, with everything so far */
  onPart?: (g: NftGallery) => void
}

/**
 * Order: Solana, then the EVM networks in the wallet's order; inside a network the ones with a picture first, then
 * the ones whose metadata is still to be read, then by collection and name.
 */
const rank = (n: Nft) => (n.image || n.thumb ? 0 : n.needsMeta ? 1 : 2)
function arrange(parts: { items: Nft[]; source: NftSource }[]): NftGallery {
  const seen = new Set<string>()
  const items: Nft[] = []
  for (const p of parts) {
    const list = [...p.items].sort((a, b) => rank(a) - rank(b) || (a.collection || '\uffff').localeCompare(b.collection || '\uffff') || a.name.localeCompare(b.name, undefined, { numeric: true }))
    for (const n of list) if (!seen.has(n.key)) (seen.add(n.key), items.push(n))
  }
  return { items, sources: parts.map((p) => p.source), at: Date.now() }
}

/** The whole gallery of the active wallet (watch-only included: only addresses are needed). */
export async function loadNfts(q: NftQuery): Promise<NftGallery> {
  const jobs: Promise<{ items: Nft[]; source: NftSource }>[] = []
  if (q.sol) jobs.push(solanaNfts(q.sol, { mainnet: q.mainnet, rpc: q.mainnet ? q.solRpc : undefined, fresh: q.fresh }))
  if (q.evm) for (const c of q.chains) jobs.push(evmNfts(c, q.evm, { fresh: q.fresh }))
  const done: ({ items: Nft[]; source: NftSource } | undefined)[] = jobs.map(() => undefined)
  if (q.onPart) jobs.forEach((j, i) => void j.then((r) => ((done[i] = r), q.onPart!(arrange(done.filter((x): x is { items: Nft[]; source: NftSource } => !!x))))))
  return arrange(await Promise.all(jobs))
}

/** Plain lines under the grid: which networks did not answer, have no free source or were cut short. */
export function nftNotes(sources: NftSource[]): string[] {
  const names = (f: (s: NftSource) => boolean) => sources.filter(f).map((s) => s.network)
  const out: string[] = []
  const sol = sources.find((s) => s.chain === 'solana')
  if (sol?.state === 'failed') out.push('Solana NFTs did not load: Magic Eden did not respond. Your own Solana RPC with DAS in Settings can show them (a free Helius key works).')
  if (sol?.state === 'mainnet-only') out.push('Solana NFTs show on mainnet only.')
  const failed = names((s) => s.chain === 'evm' && s.state === 'failed')
  if (failed.length) out.push(`No response: ${failed.join(', ')}. Try refreshing later.`)
  const more = names((s) => s.state === 'ok' && !!s.more)
  if (more.length) out.push(`Not all NFTs are shown: ${more.join(', ')}.`)
  const none = names((s) => s.state === 'none')
  if (none.length) out.push(`No free NFT source: ${none.join(', ')}.`)
  return out
}
