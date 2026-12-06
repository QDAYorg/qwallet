// Send by name: .eth (ENS through the Universal Resolver on Ethereum mainnet), .sol (SNS: the name account on chain,
// and the SNS SDK proxy, which also reads SOL records and tokenized names), .ton (TON DNS through toncenter).
// The resolved address then goes through the usual recipient checks; the preview shows the name and the address.
import { sha256 } from '@noble/hashes/sha2.js'
import { normalize } from 'viem/ens'
import { b58, fromB64 } from './bytes'
import { client } from './evm/ops'
import { getJson, type Rpc } from './rpc'
import { findProgramAddress, isOnCurve, pk } from './sol/tx'
import { tonParseAddress } from './ton'

export type NameKind = 'eth' | 'sol' | 'ton'
export type NameChain = 'evm' | 'solana' | 'ton'
export const NAME_CHAIN: Record<NameKind, NameChain> = { eth: 'evm', sol: 'solana', ton: 'ton' }
export const NAME_SERVICE: Record<NameKind, string> = { eth: 'ENS', sol: 'SNS', ton: 'TON DNS' }

export interface ResolvedName {
  name: string
  address: string
  chain: NameChain
  /** where the address came from, shown under the field */
  via: string
  /** a remark for the preview (an SNS record that differs from the domain owner, say) */
  note?: string
}

/** Which name service an input belongs to, or null for a plain address. */
export function nameKind(input: string): NameKind | null {
  const s = String(input || '').trim().toLowerCase()
  if (s.length < 3 || s.length > 255 || /\s|\/|:/.test(s) || s.startsWith('0x') && /^0x[0-9a-f]{40}$/.test(s)) return null
  if (/^[^.]+(\.[^.]+)*\.eth$/u.test(s)) return 'eth'
  if (/^[^.]+(\.[^.]+)?\.sol$/u.test(s)) return 'sol'
  if (/^[a-z0-9-]+(\.[a-z0-9-]+)*\.ton$/.test(s)) return 'ton'
  return null
}

/* ---------------- ENS ---------------- */
/** ENS Universal Resolver (viem's mainnet default). */
export const ENS_UNIVERSAL_RESOLVER = '0xeEeEEEeE14D718C2B47D9923Deab1335E144EeEe'
/** ENSIP-15 normalisation: rejects confusable and invalid names instead of resolving a look-alike. */
export function ensNormalize(name: string): string {
  try {
    return normalize(name.trim())
  } catch {
    throw new Error('Invalid ENS name: it has forbidden characters or characters that look like letters')
  }
}
async function resolveEns(name: string): Promise<ResolvedName> {
  const n = ensNormalize(name)
  const address = await client(1)
    .getEnsAddress({ name: n, universalResolverAddress: ENS_UNIVERSAL_RESOLVER })
    .catch((e) => {
      throw new Error('ENS did not respond: ' + String(e?.shortMessage || e?.message || e).split('\n')[0].slice(0, 100))
    })
  if (!address || /^0x0{40}$/i.test(address)) throw new Error(`${n} has no Ethereum address`)
  return { name: n, address, chain: 'evm', via: 'ENS' }
}

/* ---------------- SNS ---------------- */
export const SNS_PROGRAM = 'namesLPneVptA9Z5rqUDD9tMTWEJwofgaYwp8cawRkX'
/** The .sol top-level domain account. */
export const SNS_SOL_TLD = '58PwtjSDuFHuUkYjH9BYnnQKHfwo9reZhC2zMJv9JPkx'
export const SNS_PROXY = 'https://sdk-proxy.sns.id'
const SNS_HASH_PREFIX = 'SPL Name Service'

/** The name account of "name.sol" or "sub.name.sol" (subdomains are under the parent's account with a \0 prefix). */
export function snsNameAccount(name: string): string {
  const parts = name.trim().toLowerCase().replace(/\.sol$/, '').split('.')
  if (!parts.length || parts.length > 2 || parts.some((p) => !p)) throw new Error('Invalid .sol name')
  const key = (label: string, parent: Uint8Array) => findProgramAddress([sha256(new TextEncoder().encode(SNS_HASH_PREFIX + label)), new Uint8Array(32), parent], pk(SNS_PROGRAM))[0]
  const domain = key(parts[parts.length - 1], pk(SNS_SOL_TLD))
  return b58.encode(parts.length === 2 ? key('\0' + parts[0], domain) : domain)
}
/** The owner in a name account's header (parent 32 bytes, owner 32 bytes, class 32 bytes). */
export function snsOwner(data: Uint8Array): string {
  if (data.length < 96) throw new Error('The .sol name record is damaged')
  return b58.encode(data.slice(32, 64))
}
/** The SNS SDK proxy's answer: {s: 'ok', result: '<address>'}. */
export function parseSnsProxy(j: any): string | null {
  const a = j?.s === 'ok' && typeof j.result === 'string' ? j.result : null
  if (!a || !/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(a)) return null
  try {
    return b58.decode(a).length === 32 ? a : null
  } catch {
    return null
  }
}
async function resolveSns(name: string, rpc?: Rpc): Promise<ResolvedName> {
  const n = name.trim().toLowerCase()
  const label = n.replace(/\.sol$/, '')
  const account = snsNameAccount(n)
  const [onChain, proxied] = await Promise.all([
    rpc
      ? rpc<{ value: { data: [string, string] } | null }>('getAccountInfo', [account, { encoding: 'base64' }]).then(
          (r) => (r?.value ? snsOwner(fromB64(r.value.data[0])) : null),
          () => undefined
        )
      : Promise.resolve(undefined),
    getJson(`${SNS_PROXY}/resolve/${encodeURIComponent(label)}`, { timeoutMs: 8000, retries: 1 }).then(parseSnsProxy, () => undefined)
  ])
  // the account is read from the wallet's own node: a name that does not exist there is not resolved by the proxy alone
  if (onChain === null) throw new Error(`${n} is not registered`)
  if (proxied) {
    const note = onChain && onChain !== proxied ? `The address comes from the SOL record of the domain. The domain owner is ${onChain.slice(0, 4)}…${onChain.slice(-4)}` : undefined
    return { name: n, address: proxied, chain: 'solana', via: 'SNS', note }
  }
  if (onChain) {
    // a tokenized name is owned by the tokenizer's escrow (a program address): its real holder needs the proxy
    if (!isOnCurve(b58.decode(onChain))) throw new Error('The name is tokenized and SNS did not respond: the owner address cannot be found')
    return { name: n, address: onChain, chain: 'solana', via: 'SNS (domain owner)' }
  }
  throw new Error('SNS did not respond. Try again later')
}

/* ---------------- TON DNS ---------------- */
/** toncenter v3 /dns/records: the "wallet" record of exactly this domain, as a non-bounceable user-friendly address. */
export function parseTonDns(j: any, domain: string, testnet: boolean): string | null {
  const rec = (Array.isArray(j?.records) ? j.records : []).find((r: any) => String(r?.domain || '').toLowerCase() === domain.toLowerCase())
  const raw = rec?.dns_wallet
  if (typeof raw !== 'string') return null
  const info = tonParseAddress(raw)
  if (!info) return null
  return info.address.toString({ urlSafe: true, bounceable: false, testOnly: testnet })
}
async function resolveTon(name: string, testnet: boolean, apiKey?: string): Promise<ResolvedName> {
  const n = name.trim().toLowerCase()
  const base = testnet ? 'https://testnet.toncenter.com/api/v3' : 'https://toncenter.com/api/v3'
  const j = await getJson(`${base}/dns/records?domain=${encodeURIComponent(n)}`, { timeoutMs: 10000, retries: 1, headers: apiKey ? { 'X-API-Key': apiKey } : {} }).catch(() => {
    throw new Error('TON DNS did not respond. Try again later')
  })
  const address = parseTonDns(j, n, testnet)
  if (!address) throw new Error(`${n} has no wallet address`)
  return { name: n, address, chain: 'ton', via: 'TON DNS' }
}

/* ---------------- one entry point ---------------- */
export interface NameOptions {
  /** a Solana mainnet node: the .sol name account is read from it */
  solRpc?: Rpc
  /** TON test network mode */
  testnet?: boolean
  tonKey?: string
}
const cache = new Map<string, { at: number; r: ResolvedName }>()
/** Resolve a name to an address (cached for a minute). Throws a message for the person when it cannot. */
export async function resolveName(input: string, opts: NameOptions = {}): Promise<ResolvedName> {
  const kind = nameKind(input)
  if (!kind) throw new Error('Not a .eth, .sol or .ton name')
  const key = `${kind}|${opts.testnet && kind === 'ton' ? 't' : 'm'}|${input.trim().toLowerCase()}`
  const hit = cache.get(key)
  if (hit && Date.now() - hit.at < 60_000) return hit.r
  const r = kind === 'eth' ? await resolveEns(input) : kind === 'sol' ? await resolveSns(input, opts.solRpc) : await resolveTon(input, !!opts.testnet, opts.tonKey)
  cache.set(key, { at: Date.now(), r })
  return r
}

/** For the recipient field: a name of another network gets a clear message instead of "not an address". */
export function nameMismatch(input: string, chain: string): string | null {
  const kind = nameKind(input)
  if (!kind) return null
  const want = NAME_CHAIN[kind]
  if (want === chain) return null
  const where = { evm: 'Ethereum and EVM networks', solana: 'Solana', ton: 'TON' }[want]
  return `A .${kind} name is for ${where}. Pick a coin on that network or paste an address`
}
