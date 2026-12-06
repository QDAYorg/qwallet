// How a website request is judged, the same in the extension and on Android: which red flags the person may still
// override («danger»), which stay impossible (hard block), the warning for a site address in other alphabets, and
// the chain id a site sends to switch networks.
import { DappError } from './requests'
import type { Flag } from './sol/analyze'

/**
 * Red flags (level 'block') that a person may still override on a website request: common DeFi steps that are
 * legitimate and still hand over a lot. The window shows them as «danger»: the red text stays on screen, the button
 * becomes "Confirm anyway", and what confirms it is the key itself: the extension asks for the password
 * whatever the limits, Android for the fingerprint as for everything. No tick on top of that.
 * - unlimited-approve: approve, Permit2 approve, Permit or DAI permit without a limit (the first swap on a DEX)
 * - approval-for-all: setApprovalForAll for an NFT collection (listing on a marketplace)
 *
 * Every other red flag, and a red flag without a code, is a hard block that cannot be confirmed at all: a phishing
 * site; Solana Assign of the wallet, SetAuthority, a token account changing owner or close authority; a simulation
 * that fails, is impossible or disagrees with the transaction; blind signatures (unreadable permits and orders); an
 * order that gives assets away for nothing; a signature for another network; a fee above the abusive ceiling
 * (fee-abusive). EIP-7702 delegation is refused before any preview is built.
 */
export const DANGER_CODES: ReadonlySet<string> = new Set(['unlimited-approve', 'approval-for-all'])

/** A website request's verdict: 'danger' is a red flag the person may override, 'block' one nobody can. */
export type SiteLevel = 'ok' | 'warn' | 'danger' | 'block'
type AnyFlag = { level: string; code?: string }
const isDanger = (f: AnyFlag) => f.level === 'block' && !!f.code && DANGER_CODES.has(f.code)

/** The verdict on a website request's flags. One hard block outweighs everything; unknown red flags are hard. */
export function siteLevel(flags: readonly AnyFlag[]): SiteLevel {
  let danger = false
  for (const f of flags) {
    if (f.level !== 'block') continue
    if (!isDanger(f)) return 'block'
    danger = true
  }
  if (danger) return 'danger'
  return flags.some((f) => f.level === 'warn') ? 'warn' : 'ok'
}

export const IDN_MESSAGE = 'The site address uses letters from other alphabets: check that this is the right site'
/**
 * A warning for a site whose address has labels in other alphabets (punycode xn--, or raw non-Latin letters): a
 * look-alike of a known name ("аpple.com" with a Cyrillic "а") reads the same in the window.
 */
export function idnFlag(origin: string): Flag | null {
  let host = ''
  try {
    host = new URL(origin).hostname
  } catch {
    return null
  }
  const other = host.split('.').some((l) => l.toLowerCase().startsWith('xn--')) || /[^\x00-\x7f]/.test(host)
  return other ? { level: 'warn', code: 'idn', message: IDN_MESSAGE } : null
}

/**
 * The chain id of wallet_switchEthereumChain / wallet_addEthereumChain: a 0x-hex string (EIP-3326), or a JS number
 * from sites that send one (read as decimal). Anything else (a decimal string, a bare "0x", a fraction) is refused
 * with -32602 instead of guessed: parseInt('11155111', 16) once read Sepolia as chain 286331153.
 */
export function parseChainId(v: unknown): number {
  if (typeof v === 'number' && Number.isSafeInteger(v) && v > 0) return v
  if (typeof v === 'string' && /^0x[0-9a-fA-F]{1,13}$/.test(v)) {
    const n = parseInt(v, 16)
    if (n > 0) return n
  }
  throw new DappError(-32602, 'Invalid chainId: the site must send a 0x… string (EIP-3326)')
}
