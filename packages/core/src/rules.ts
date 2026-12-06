// Recipient checks before a send: book, own addresses, look-alikes (4+4), dust senders. Pure, no network.
// Checks that need the chain (is the address on the ed25519 curve, does it hold contract code,
// is it a token mint) come in as callbacks so the rules stay testable.
import { keccak_256 } from '@noble/hashes/sha3.js'
import { base58 } from '@scure/base'

export type Chain = 'solana' | 'evm' | 'bitcoin' | 'tron' | 'ton' | 'zcash'
export type Level = 'ok' | 'warn' | 'block'

export interface KnownAddress {
  address: string
  label: string
  source: 'own' | 'book' | 'sent'
  /** set when the user added this entry through the address book after seeing a look-alike warning */
  acknowledgedSimilar?: boolean
}

export interface RecipientContext {
  chain: Chain
  /** address book + own wallets + past recipients (only from transactions the user signed) */
  known: KnownAddress[]
  /** senders of dust / spam tokens: known poisoners */
  poisoners: Set<string>
  /** optional chain lookups */
  /** the wallet itself */
  self?: string
  isMintOrProgram?: (address: string) => boolean
  isTokenAccount?: (address: string) => boolean
  isOffCurve?: (address: string) => boolean
  hasContractCode?: (address: string) => boolean
  /** the token being sent (EVM: its contract; Solana: its mint) */
  tokenAddress?: string
  /** Bitcoin, Tron, TON, Zcash: the chain module's format check (error text or null) and canonical form */
  validate?: (address: string) => string | null
  normalize?: (address: string) => string
  /** TON: the forms a person sees (UQ…/EQ…), compared for look-alikes as well as the canonical raw form */
  visible?: (address: string) => string[]
}

export interface Verdict {
  level: Level
  code: 'self' | 'token-account' | 'invalid' | 'bad-checksum' | 'mint-or-program' | 'token-contract' | 'zero-address' | 'poisoner' | 'known' | 'lookalike' | 'similar' | 'off-curve' | 'contract' | 'new'
  message: string
  similarTo?: KnownAddress
  /** matching characters at the start and the end */
  match?: { prefix: number; suffix: number }
}

export function base58Decode(s: string): Uint8Array | null {
  try {
    return base58.decode(s)
  } catch {
    return null
  }
}
export const base58Encode = (b: Uint8Array) => base58.encode(b)

/** EIP-55 checksum form of a 0x address. */
export function toChecksum(address: string): string {
  const lower = address.slice(2).toLowerCase()
  const hash = keccak_256(new TextEncoder().encode(lower))
  let out = '0x'
  for (let i = 0; i < 40; i++) {
    const nibble = (hash[i >> 1] >> (i % 2 ? 0 : 4)) & 0xf
    out += nibble >= 8 ? lower[i].toUpperCase() : lower[i]
  }
  return out
}

const NAMES: Record<Chain, string> = { solana: 'Solana', evm: 'EVM', bitcoin: 'Bitcoin', tron: 'Tron', ton: 'TON', zcash: 'Zcash' }
function formatCheck(address: string, chain: Chain, ctx?: RecipientContext): Verdict | null {
  if (chain === 'bitcoin' || chain === 'tron' || chain === 'ton' || chain === 'zcash') {
    const e = ctx?.validate ? ctx.validate(address) : `No address check for ${NAMES[chain]}`
    return e ? { level: 'block', code: 'invalid', message: e } : null
  }
  if (chain === 'evm') {
    if (!/^0x[0-9a-fA-F]{40}$/.test(address)) return { level: 'block', code: 'invalid', message: 'Not an EVM address: it needs 0x and 40 hex characters' }
    const body = address.slice(2)
    const mixed = body !== body.toLowerCase() && body !== body.toUpperCase()
    if (mixed && toChecksum(address) !== address) return { level: 'block', code: 'bad-checksum', message: 'The address checksum does not match: the address has a typo or was swapped' }
    if (/^0x0{40}$/i.test(address)) return { level: 'block', code: 'zero-address', message: 'Zero address: anything sent there is burned' }
    return null
  }
  if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(address)) return { level: 'block', code: 'invalid', message: 'Not a Solana address' }
  const bytes = base58Decode(address)
  if (!bytes || bytes.length !== 32) return { level: 'block', code: 'invalid', message: 'A Solana address must encode exactly 32 bytes' }
  return null
}

const norm = (a: string, chain: Chain, ctx?: RecipientContext) => (ctx?.normalize ? ctx.normalize(a) : chain === 'evm' ? a.toLowerCase() : a)
/** Fixed leading characters that every address of the chain shares (0x, bc1q, T, UQ, t1): not counted as a match. */
const fixedPrefix = (a: string, chain: Chain) => (chain === 'evm' ? 2 : chain === 'bitcoin' ? (/^(bc|tb)1/i.test(a) ? 4 : 1) : chain === 'tron' ? 1 : chain === 'ton' || chain === 'zcash' ? 2 : 0)

function commonPrefix(a: string, b: string) {
  let i = 0
  while (i < a.length && i < b.length && a[i] === b[i]) i++
  return i
}
function commonSuffix(a: string, b: string) {
  let i = 0
  while (i < a.length && i < b.length && a[a.length - 1 - i] === b[b.length - 1 - i]) i++
  return i
}

/** Characters that match at both ends; EVM ignores the 0x prefix and case, Solana is also compared case-insensitively. */
export function endMatch(a: string, b: string, chain: Chain): { prefix: number; suffix: number } {
  if (chain !== 'solana') {
    const x = a.slice(fixedPrefix(a, chain)).toLowerCase()
    const y = b.slice(fixedPrefix(b, chain)).toLowerCase()
    return { prefix: commonPrefix(x, y), suffix: commonSuffix(x, y) }
  }
  const exact = { prefix: commonPrefix(a, b), suffix: commonSuffix(a, b) }
  const ci = { prefix: commonPrefix(a.toLowerCase(), b.toLowerCase()), suffix: commonSuffix(a.toLowerCase(), b.toLowerCase()) }
  return { prefix: Math.max(exact.prefix, ci.prefix), suffix: Math.max(exact.suffix, ci.suffix) }
}

export const LOOKALIKE = { both: 4 } // first 4 AND last 4 equal -> block
export const SIMILAR = { oneSide: 4, bothSides: 3 } // >=4 on one side, or >=3 on both -> warn

export function checkRecipient(input: string, ctx: RecipientContext): Verdict {
  const address = input.trim()
  const bad = formatCheck(address, ctx.chain, ctx)
  if (bad) return bad
  const n = (x: string) => norm(x, ctx.chain, ctx)
  const a = n(address)

  if (ctx.self && n(ctx.self) === a) return { level: 'block', code: 'self', message: 'This is the address of this wallet' }
  if (ctx.isTokenAccount?.(address)) return { level: 'block', code: 'token-account', message: 'This is a token account address. Use the wallet address of the recipient' }
  if (ctx.tokenAddress && n(ctx.tokenAddress) === a) return { level: 'block', code: 'token-contract', message: 'This is the address of the token itself, not a wallet: coins sent there are usually lost' }
  if (ctx.isMintOrProgram?.(address)) return { level: 'block', code: 'mint-or-program', message: 'This is a token or program address, not a wallet' }

  const exact = ctx.known.find((k) => n(k.address) === a)
  const isPoisoner = [...ctx.poisoners].some((p) => n(p) === a)
  if (isPoisoner && !exact?.acknowledgedSimilar) return { level: 'block', code: 'poisoner', message: 'This address sent you dust: it is almost certainly a look-alike' }
  if (exact) return { level: 'ok', code: 'known', message: exact.source === 'own' ? `Your wallet: ${exact.label}` : exact.source === 'book' ? `From your address book: ${exact.label}` : `You have sent here before (${exact.label})`, similarTo: exact }

  // the most similar known address
  let best: { k: KnownAddress; m: { prefix: number; suffix: number } } | null = null
  const better = (m: { prefix: number; suffix: number }, than?: { prefix: number; suffix: number }) => !than || Math.min(m.prefix, m.suffix) > Math.min(than.prefix, than.suffix) || m.prefix + m.suffix > than.prefix + than.suffix
  const shown = ctx.visible ? [address, ...ctx.visible(address)] : []
  for (const k of ctx.known) {
    let m = endMatch(a, n(k.address), ctx.chain)
    // what the person compares on screen is the user-friendly form, whose ends differ from the raw form's
    if (ctx.visible) for (const x of shown) for (const y of [k.address, ...ctx.visible(k.address)]) {
      const v = endMatch(x, y, ctx.chain)
      if (better(v, m)) m = v
    }
    if (better(m, best?.m)) best = { k, m }
  }
  if (best) {
    const { prefix, suffix } = best.m
    if (prefix >= LOOKALIKE.both && suffix >= LOOKALIKE.both)
      return { level: 'block', code: 'lookalike', message: `Look-alike of "${best.k.label}": the start and end match, the middle is different`, similarTo: best.k, match: best.m }
    if (prefix >= SIMILAR.oneSide || suffix >= SIMILAR.oneSide || (prefix >= SIMILAR.bothSides && suffix >= SIMILAR.bothSides))
      return { level: 'warn', code: 'similar', message: `Similar to "${best.k.label}". Check the whole address`, similarTo: best.k, match: best.m }
  }

  if (ctx.chain === 'solana' && ctx.isOffCurve?.(address)) return { level: 'warn', code: 'off-curve', message: 'This is a program address (PDA), not a regular wallet' }
  if (ctx.chain === 'evm' && ctx.hasContractCode?.(address)) return { level: 'warn', code: 'contract', message: 'This address is a contract, not a regular wallet' }
  return { level: 'warn', code: 'new', message: 'New recipient: you have not sent here before' }
}
