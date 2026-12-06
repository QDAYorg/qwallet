// A Solana token's own metadata, for mints Jupiter does not know: the Token-2022 metadata extension or the Metaplex
// metadata account (name, symbol, uri), then the JSON at the uri for the picture and the website. Read-only.
import { base58 } from '@scure/base'
import { fromB64 } from '../bytes'
import { getJson, type Rpc } from '../rpc'
import { findProgramAddress, pk } from './tx'

export const METAPLEX_PROGRAM = 'metaqbxxUerdq28cj1RbAWkYQm3ybzjb6a8bt518x1s'

export interface OnchainMeta {
  name?: string
  symbol?: string
  /** picture from the metadata JSON */
  image?: string
  website?: string
}

/** Metaplex metadata account of a mint. */
export const metadataPda = (mint: string) => base58.encode(findProgramAddress([new TextEncoder().encode('metadata'), pk(METAPLEX_PROGRAM), pk(mint)], pk(METAPLEX_PROGRAM))[0])

const clean = (s: string) => s.replace(/\0/g, '').trim() || undefined
/** name, symbol and uri from a Metaplex metadata account (borsh: key, update authority, mint, then three strings). */
export function parseMetaplex(data: Uint8Array): { name?: string; symbol?: string; uri?: string } | null {
  if (data.length < 65 + 12 || data[0] !== 4) return null
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength)
  let o = 65
  const str = (max: number) => {
    if (o + 4 > data.length) return undefined
    const n = view.getUint32(o, true)
    o += 4
    if (n > max || o + n > data.length) return undefined
    const s = new TextDecoder().decode(data.subarray(o, o + n))
    o += n
    return clean(s)
  }
  const name = str(200)
  const symbol = str(50)
  const uri = str(400)
  return { name, symbol, uri }
}

const safeUrl = (u: unknown): string | undefined => {
  if (typeof u !== 'string') return undefined
  const s = u.trim()
  if (/^ipfs:\/\//i.test(s)) return 'https://ipfs.io/ipfs/' + s.slice(7)
  return /^https:\/\/[^\s]+$/i.test(s) && s.length < 500 ? s : undefined
}

const cache = new Map<string, OnchainMeta | null>()

/**
 * Metadata for each mint (null: it has none; missing: the network did not answer). One getMultipleAccounts for the mints (Token-2022 extension), one for
 * the Metaplex accounts, then the JSON of each uri (a few seconds at most each; a JSON that does not answer leaves
 * the picture out). Remembered for the run.
 */
export async function onchainTokenMeta(rpc: Rpc, mints: string[], o: { json?: (url: string) => Promise<any> } = {}): Promise<Map<string, OnchainMeta | null>> {
  const out = new Map<string, OnchainMeta | null>()
  const want = [...new Set(mints)].filter((m) => {
    if (cache.has(m)) return out.set(m, cache.get(m)!), false
    return true
  })
  const json = o.json || ((url: string) => getJson<any>(url, { timeoutMs: 6000, retries: 0 }))
  for (let i = 0; i < want.length; i += 50) {
    const part = want.slice(i, i + 50)
    const [mintAcc, mdAcc] = await Promise.all([
      rpc<any>('getMultipleAccounts', [part, { encoding: 'jsonParsed' }]).catch(() => null),
      rpc<any>('getMultipleAccounts', [part.map(metadataPda), { encoding: 'base64' }]).catch(() => null)
    ])
    await Promise.all(
      part.map(async (mint, j) => {
        let base: { name?: string; symbol?: string; uri?: string } | null = null
        const ext = (mintAcc?.value?.[j]?.data?.parsed?.info?.extensions || []).find((e: any) => e?.extension === 'tokenMetadata')?.state
        if (ext) base = { name: clean(String(ext.name || '')), symbol: clean(String(ext.symbol || '')), uri: clean(String(ext.uri || '')) }
        const md = mdAcc?.value?.[j]?.data?.[0]
        if (!base && typeof md === 'string') {
          try {
            base = parseMetaplex(fromB64(md))
          } catch {
            base = null
          }
        }
        if (!base || (!base.name && !base.symbol && !base.uri)) {
          // the network did not answer: left out (asked again next time); it answered: there is none
          if (mintAcc && mdAcc) (cache.set(mint, null), out.set(mint, null))
          return
        }
        const m: OnchainMeta = { name: base.name, symbol: base.symbol }
        const uri = safeUrl(base.uri)
        if (uri) {
          const j2 = await json(uri).catch(() => null)
          if (j2 && typeof j2 === 'object') {
            m.image = safeUrl(j2.image) || safeUrl(j2.logo) || safeUrl(j2.icon)
            m.website = safeUrl(j2.external_url) || safeUrl(j2.website) || safeUrl(j2.extensions?.website)
          }
        }
        cache.set(mint, m)
        out.set(mint, m)
      })
    )
  }
  return out
}
