// Error reports (opt-in, off by default). A report says what broke and where, never whose wallet: anything that
// looks like an address, a key, a hash, a long number (amounts in base units) or a run of recovery words is cut
// out before it leaves the device, and the server cuts again with this same code.
import { wordlist } from '@scure/bip39/wordlists/english.js'

export type CrashPlatform = 'android' | 'extension'
export interface CrashReport {
  message: string
  stack?: string
  /** app version, 0.3.2 */
  version: string
  platform: CrashPlatform
  /** Android 15, Windows, Chrome 142 */
  os?: string
  /** phone model, Pixel 8 */
  device?: string
  /** popup, panel, worker, js, caught:<place> */
  where?: string
  fatal?: boolean
}

/** The whole JSON body, in bytes. */
export const CRASH_MAX_BYTES = 8 * 1024
const MAX = { message: 500, stack: 4000, version: 24, os: 48, device: 64, where: 40 }

const WORDS = new Set(wordlist)
// stack positions (file.js:12:3456) are kept: they hold long numbers that are not amounts
const POSITION = /(?:\.(?:js|mjs|cjs|jsx|ts|tsx|bundle|hbc)|<anonymous>):\d+(?::\d+)?/g
const RULES: [RegExp, string][] = [
  // query strings and fragments of URLs: API keys live there (a personal RPC with ?api-key=)
  [/(\b(?:https?|wss?):\/\/[^\s?#'"`)]+)[?#][^\s'"`)]*/gi, '$1?…'],
  // user:password@ in URLs
  [/(\b(?:https?|wss?):\/\/)[^\s/@'"`]+@/gi, '$1…@'],
  // 0x hex of any useful length: EVM addresses, hashes, keys, calldata
  [/0x[0-9a-f]{6,}/gi, '0x…'],
  // UUID-shaped keys (Helius and others)
  [/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, '…'],
  // bare hex: keys, hashes, Tron and Bitcoin internals
  [/\b[0-9a-f]{16,}\b/gi, '…'],
  // bech32: bc1…, tb1…, tex1…, and other human-readable-part addresses
  [/\b[a-z]{1,8}1[02-9ac-hj-np-z]{20,}\b/gi, '…'],
  // base58: Solana, Tron (T…), Bitcoin legacy, Zcash t1…, signatures
  [/\b[1-9A-HJ-NP-Za-km-z]{25,}\b/g, '…'],
  // base64url runs: TON addresses (EQ…/UQ…), tokens; long plain base64: serialized transactions
  [/[A-Za-z0-9_-]{40,}/g, '…'],
  [/[A-Za-z0-9+/]{60,}={0,2}/g, '…'],
  // long numbers, with or without a decimal part: amounts and balances
  [/\d[\d_]*(?:[.,]\d+)?/g, '\u0000']
]

/** Cuts addresses, keys, hashes, long numbers and recovery words out of a piece of text. */
export function scrubText(input: string): string {
  let s = String(input ?? '')
  // set stack positions aside so the number rule does not eat them
  const kept: string[] = []
  s = s.replace(POSITION, (m) => `\u0001${kept.push(m) - 1}\u0001`)
  for (const [re, to] of RULES) {
    if (to === '\u0000') s = s.replace(re, (n) => (n.replace(/\D/g, '').length >= 6 ? '…' : n))
    else s = s.replace(re, to)
  }
  s = scrubWords(s)
  return s.replace(/\u0001(\d+)\u0001/g, (_, i) => kept[Number(i)] ?? '')
}

/** Three or more recovery-phrase words in a row (one word alone is ordinary English). */
function scrubWords(s: string): string {
  return s.replace(/\b[a-z]+(?:[\s,]+[a-z]+){2,}\b/g, (run) => {
    // even items are words, odd ones the separators between them
    const parts = run.split(/([\s,]+)/)
    let out = ''
    let i = 0
    while (i < parts.length) {
      let j = i
      while (j < parts.length && WORDS.has(parts[j])) j += 2
      if ((j - i) / 2 >= 3) {
        out += '…' + (j < parts.length ? parts[j - 1] : '')
        i = j
      } else {
        out += parts[i] + (parts[i + 1] ?? '')
        i += 2
      }
    }
    return out
  })
}

const clip = (s: unknown, n: number) => {
  const v = typeof s === 'string' ? s : s === undefined || s === null ? '' : String(s)
  return v.length > n ? v.slice(0, n - 1) + '…' : v
}

/**
 * The report as it may leave the device (and as the server stores it): known fields only, each cut to size and
 * scrubbed, the whole under CRASH_MAX_BYTES. Returns null when there is nothing worth sending.
 */
export function cleanReport(raw: unknown): CrashReport | null {
  if (!raw || typeof raw !== 'object') return null
  const r = raw as Record<string, unknown>
  const message = clip(scrubText(clip(r.message, MAX.message * 2)), MAX.message).trim()
  if (!message) return null
  const platform: CrashPlatform | null = r.platform === 'android' || r.platform === 'extension' ? r.platform : null
  if (!platform) return null
  const version = clip(r.version, MAX.version)
  const out: CrashReport = { message, version: /^[\w.+-]+$/.test(version) ? version : '?', platform }
  // the stack keeps its lines, cut to whole lines and to size
  if (r.stack) {
    const stack = scrubText(clip(r.stack, MAX.stack * 2)).split('\n').slice(0, 40).join('\n')
    out.stack = clip(stack, MAX.stack)
  }
  if (r.os) out.os = clip(scrubText(String(r.os)), MAX.os)
  if (r.device) out.device = clip(scrubText(String(r.device)), MAX.device)
  if (r.where) out.where = clip(String(r.where).replace(/[^\w:.-]/g, ''), MAX.where)
  if (typeof r.fatal === 'boolean') out.fatal = r.fatal
  // whatever the content, the body stays under the limit: the stack gives way first
  while (out.stack && new TextEncoder().encode(JSON.stringify(out)).length > CRASH_MAX_BYTES - 256) out.stack = out.stack.slice(0, Math.floor(out.stack.length * 0.7))
  return out
}

/** The report for an error value of any kind (Error, string, a rejected promise's reason). */
export function crashFrom(e: unknown, base: Omit<CrashReport, 'message' | 'stack'>): CrashReport | null {
  const err = e as { name?: string; message?: string; stack?: string } | undefined
  const message = err && typeof err === 'object' ? `${err.name && err.name !== 'Error' ? err.name + ': ' : ''}${err.message ?? ''}` || String(e) : String(e)
  return cleanReport({ ...base, message, stack: err && typeof err === 'object' ? err.stack : undefined })
}

/**
 * Sender for one app session: nothing unless `enabled()` says so, each distinct error once, at most `max` per
 * session, never throws. `post` does the network part.
 */
export function crashSender(o: { enabled: () => boolean | Promise<boolean>; post: (r: CrashReport) => Promise<unknown>; max?: number }) {
  const seen = new Set<string>()
  const max = o.max ?? 5
  return async (r: CrashReport | null): Promise<boolean> => {
    try {
      if (!r || seen.size >= max) return false
      const key = r.message + '\n' + (r.stack || '').split('\n').slice(0, 3).join('\n')
      if (seen.has(key)) return false
      if (!(await o.enabled())) return false
      seen.add(key)
      await o.post(r)
      return true
    } catch {
      return false
    }
  }
}
