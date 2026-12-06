// Generic recognition of where money sits on Solana, so new protocols show up without code changes:
//  1. protocolForToken: which protocol issued a yield-bearing token (website in token metadata, Token-2022 metadata, overrides)
//  2. programName: human name of any Solana program (known list, else the Anchor IDL stored on-chain)
import { sha256 } from '@noble/hashes/sha2.js'
import { getJson } from './net'
import type { JupToken } from './prices'
import { PROGRAM_NAMES, solRpc } from './solana'

/* ---------- token -> protocol ---------- */

// Last-resort names for tokens whose metadata does not say who issued them.
const MINT_OVERRIDE: Record<string, string> = {
  '9iq5Q33RSiz1WcupHAQKbHBZkpn92UxBG2HfPWAZhMCa': 'Unitas', // sUSDu
  '9ckR7pPPvyPadACDTzLwK2ZAEeUJ3qGSnzPs8bVaHrSy': 'Unitas', // USDu
  usd63SVWcKqLeyNHpmVhZGYAqfE5RHE8jwqjRA2ida2: 'Reflect', // USDC+
  sro4agJ6nJ89MJgj2DfDdx8zXVqSyZfCZjbhBfQaJU5: 'Reflect', // pSyrupUSDC (Reflect Protect, senior over Maple syrupUSDC)
  SRcbNRqXP585fbxMNo2NkCbrgjZNZv9y8JMcwXonUap: 'Reflect' // pEHYUSD (Reflect Protect, senior over Hylo eHYUSD)
}
const PRETTY: Record<string, string> = {
  onre: 'OnRe', hylo: 'Hylo', jito: 'Jito', sanctum: 'Sanctum', marinade: 'Marinade', jup: 'Jupiter', jupiter: 'Jupiter', kamino: 'Kamino',
  drift: 'Drift', solayer: 'Solayer', fragmetric: 'Fragmetric', unitas: 'Unitas', perena: 'Perena', reflect: 'Reflect', ethena: 'Ethena',
  infinifi: 'infiniFi', huma: 'Huma', exponent: 'Exponent', loopscale: 'Loopscale', meteora: 'Meteora', orca: 'Orca', raydium: 'Raydium',
  binance: 'Binance', bybit: 'Bybit', helius: 'Helius', blaze: 'SolBlaze', lido: 'Lido', ondo: 'Ondo', maple: 'Maple', syrup: 'Maple'
}

export function isYieldToken(t: JupToken, mint: string): boolean {
  const tags = t.tags || []
  return !!MINT_OVERRIDE[mint] || tags.includes('yb') || tags.includes('lst') || /\b(staked|earn|yield|vault|savings|restaked|lp|protected)\b/i.test(t.name || '')
}

const domainName = (url?: string) => {
  if (!url) return undefined
  try {
    const host = new URL(url.startsWith('http') ? url : `https://${url}`).hostname.replace(/^(www|app)\./, '')
    const label = host.split('.').slice(-2, -1)[0] || host
    return PRETTY[label.toLowerCase()] || label.charAt(0).toUpperCase() + label.slice(1)
  } catch {
    return undefined
  }
}

const protoCache = new Map<string, { name: string; url?: string } | null>()
export async function protocolForToken(mint: string, t: JupToken & { website?: string }): Promise<{ name: string; url?: string } | null> {
  if (protoCache.has(mint)) return protoCache.get(mint)!
  let res: { name: string; url?: string } | null = null
  if (MINT_OVERRIDE[mint]) res = { name: MINT_OVERRIDE[mint] }
  else if (t.website) res = { name: domainName(t.website)!, url: t.website }
  else {
    // Token-2022 metadata extension -> JSON at uri -> external_url / website
    try {
      const acc = await solRpc<any>('getAccountInfo', [mint, { encoding: 'jsonParsed' }])
      const md = (acc?.value?.data?.parsed?.info?.extensions || []).find((e: any) => e.extension === 'tokenMetadata')?.state
      if (md?.uri) {
        const j = await getJson<any>(md.uri, { timeoutMs: 8000, retries: 0 })
        const site = j.external_url || j.website || j.extensions?.website
        if (site) res = { name: domainName(site)!, url: site }
      }
    } catch {
      /* metadata is optional */
    }
  }
  protoCache.set(mint, res)
  return res
}

/* ---------- program names ---------- */

const ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz'
export function b58decode(s: string): Buffer {
  let n = 0n
  for (const c of s) n = n * 58n + BigInt(ALPHABET.indexOf(c))
  const hex = n.toString(16).padStart(64, '0')
  return Buffer.from(hex.length % 2 ? '0' + hex : hex, 'hex').subarray(-32)
}
export function b58encode(bytes: Uint8Array): string {
  let n = BigInt('0x' + (Buffer.from(bytes).toString('hex') || '0'))
  let s = ''
  while (n > 0n) {
    s = ALPHABET[Number(n % 58n)] + s
    n /= 58n
  }
  for (const b of bytes) {
    if (b !== 0) break
    s = '1' + s
  }
  return s
}

// ed25519 "is this 32-byte string a curve point" check, needed to derive program addresses (PDAs).
const P = 2n ** 255n - 19n
const modp = (a: bigint) => ((a % P) + P) % P
function powmod(b: bigint, e: bigint): bigint {
  let r = 1n
  b = modp(b)
  while (e > 0n) {
    if (e & 1n) r = (r * b) % P
    b = (b * b) % P
    e >>= 1n
  }
  return r
}
const D = modp(-121665n * powmod(121666n, P - 2n))
function onCurve(bytes: Buffer): boolean {
  const b = Buffer.from(bytes)
  b[31] &= 0x7f
  let y = 0n
  for (let i = 31; i >= 0; i--) y = (y << 8n) | BigInt(b[i])
  if (y >= P) return false
  const y2 = (y * y) % P
  const x2 = modp((y2 - 1n) * powmod(D * y2 + 1n, P - 2n))
  return x2 === 0n || powmod(x2, (P - 1n) / 2n) === 1n
}
const sha = (...parts: Buffer[]) => Buffer.from(sha256(Buffer.concat(parts)))

function findPda(seeds: Buffer[], program: Buffer): Buffer | null {
  for (let bump = 255; bump >= 0; bump--) {
    const h = sha(...seeds, Buffer.from([bump]), program, Buffer.from('ProgramDerivedAddress'))
    if (!onCurve(h)) return h
  }
  return null
}

// The wallet has no zlib here: names come from the known list only (the tracker reads on-chain IDLs).
const inflateIdl = (_b: Uint8Array): any => {
  throw new Error('no zlib')
}
const nameCache = new Map<string, string | null>()
/** Human-readable program name: known list first, then the Anchor IDL published on-chain. */
export async function programName(programId: string): Promise<string | null> {
  if (PROGRAM_NAMES[programId]) return PROGRAM_NAMES[programId]
  if (nameCache.has(programId)) return nameCache.get(programId)!
  let name: string | null = null
  try {
    const prog = b58decode(programId)
    const base = findPda([], prog)
    if (base) {
      const idlAddr = b58encode(sha(base, Buffer.from('anchor:idl'), prog))
      const acc = await solRpc<any>('getAccountInfo', [idlAddr, { encoding: 'base64' }])
      if (acc?.value) {
        const d = Buffer.from(acc.value.data[0], 'base64')
        const len = d.readUInt32LE(40)
        const idl = inflateIdl(d.subarray(44, 44 + len))
        const raw: string = idl.metadata?.name || idl.name || ''
        name = raw ? raw.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase()) : null
      }
    }
  } catch {
    name = null
  }
  nameCache.set(programId, name)
  return name
}
