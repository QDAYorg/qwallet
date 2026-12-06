// Checks shared by the extension and the Android browser for what a website sends, before anything is decoded,
// simulated or shown: size caps (a site cannot make the wallet chew through megabytes or show a cut preview),
// the message and address of personal_sign / eth_sign / typed data, and the text shown for a message.
import { fromB64, toHex } from './bytes'

/** Largest request a website may send, in bytes. A Solana transaction never exceeds 1232 bytes on the wire. */
export const REQUEST_LIMITS = { message: 64 * 1024, typedData: 100 * 1024, solTransaction: 1232, calldata: 128 * 1024 } as const

/** An error a website gets back, with an EIP-1193 / JSON-RPC code. */
export class DappError extends Error {
  constructor(
    public code: number,
    message: string
  ) {
    super(message)
  }
}
const kb = (n: number) => (n >= 1024 ? `${Math.round(n / 1024)} KB` : `${n} bytes`)
const tooLarge = (what: string, max: number) => new DappError(-32602, `${what} is larger than ${kb(max)}: the wallet does not sign this`)

/** base64 of at most `max` bytes, decoded; the length is checked before decoding. */
export function b64Capped(s: unknown, max: number, what: string): Uint8Array {
  if (typeof s !== 'string') throw new DappError(-32602, `${what}: expected a base64 string`)
  if (s.length > Math.ceil(max / 3) * 4 + 4) throw tooLarge(what, max)
  let b: Uint8Array
  try {
    b = fromB64(s)
  } catch {
    throw new DappError(-32602, `${what}: invalid base64`)
  }
  if (b.length > max) throw tooLarge(what, max)
  return b
}

/** Calldata of a website transaction: hex, at most REQUEST_LIMITS.calldata bytes. */
export function calldataCapped(data: unknown): `0x${string}` {
  if (data === undefined || data === null || data === '') return '0x'
  if (typeof data !== 'string' || !/^0x([0-9a-fA-F]{2})*$/.test(data)) throw new DappError(-32602, 'Transaction data must be a 0x… string')
  if ((data.length - 2) / 2 > REQUEST_LIMITS.calldata) throw tooLarge('Transaction data', REQUEST_LIMITS.calldata)
  return data as `0x${string}`
}

// Bidi overrides and isolates can reorder what the window shows; such text is shown as hex instead.
const ch = (...c: number[]) => String.fromCharCode(...c)
const READABLE = new RegExp('^[\x09\x0a\x0d\x20-\x7e' + ch(0xa0, 0x2d, 0x200d, 0x2010, 0x2d, 0x2029, 0x202f, 0x2d, 0x2065, 0x206a, 0x2d, 0xffff) + ']*$')
/** Well-formed UTF-8 (no overlongs, no surrogates): checked by hand, since React Native's decoder polyfill is lenient. */
function validUtf8(b: Uint8Array): boolean {
  let i = 0
  while (i < b.length) {
    const c = b[i]
    const n = c < 0x80 ? 0 : c >= 0xc2 && c <= 0xdf ? 1 : c >= 0xe0 && c <= 0xef ? 2 : c >= 0xf0 && c <= 0xf4 ? 3 : -1
    if (n < 0 || i + n >= b.length) return false
    for (let k = 1; k <= n; k++) if ((b[i + k] & 0xc0) !== 0x80) return false
    if ((c === 0xe0 && b[i + 1] < 0xa0) || (c === 0xed && b[i + 1] >= 0xa0) || (c === 0xf0 && b[i + 1] < 0x90) || (c === 0xf4 && b[i + 1] >= 0x90)) return false
    i += n + 1
  }
  return true
}
/** Text of a message for the approval window: UTF-8 when it is readable text, hex otherwise. */
export function messageText(bytes: Uint8Array): string {
  if (!validUtf8(bytes)) return '0x' + toHex(bytes)
  const t = new TextDecoder().decode(bytes)
  return READABLE.test(t) ? t : '0x' + toHex(bytes)
}

const ADDR = /^0x[0-9a-fA-F]{40}$/
const isHexMsg = (s: string) => /^0x([0-9a-fA-F]{2})*$/.test(s)

/**
 * personal_sign ([message, address]; some sites swap them) and eth_sign ([address, message]): the message to sign
 * and its text for the window. The address must be this wallet's. A lone address-like argument is refused (it used
 * to sign the text "undefined"), and so is a message too large to show in full.
 */
export function evmSignRequest(method: string, params: unknown, wallet: string): { message: string; text: string } {
  const p = Array.isArray(params) ? params : []
  let msg: unknown
  let addr: unknown
  if (method === 'eth_sign') [addr, msg] = p
  else if (typeof p[1] === 'string' && ADDR.test(p[1])) [msg, addr] = p
  else if (p.length >= 2 && typeof p[0] === 'string' && ADDR.test(p[0])) [addr, msg] = p
  else [msg, addr] = p
  if (typeof msg !== 'string') throw new DappError(-32602, 'The site sent no text to sign')
  if (addr === undefined && ADDR.test(msg)) throw new DappError(-32602, 'The site sent only an address, with no text to sign')
  if (addr !== undefined && (typeof addr !== 'string' || addr.toLowerCase() !== wallet.toLowerCase())) throw new DappError(4100, 'The site asks for a signature from another address, not this wallet')
  const hex = isHexMsg(msg)
  const size = hex ? (msg.length - 2) / 2 : new TextEncoder().encode(msg).length
  if (size > REQUEST_LIMITS.message) throw tooLarge('Message', REQUEST_LIMITS.message)
  const text = messageText(hex ? Uint8Array.from(msg.slice(2).match(/../g) || [], (x) => parseInt(x, 16)) : new TextEncoder().encode(msg))
  return { message: msg, text }
}

/** eth_signTypedData_v3/v4 ([address, typed data as JSON or object]): the parsed data, at most 100 KB. */
export function evmTypedRequest(params: unknown, wallet: string): any {
  const p = Array.isArray(params) ? params : []
  // [address, data] per EIP-712; a few sites send the old [data, address] order
  const [addr, data] = typeof p[0] === 'string' && ADDR.test(p[0]) ? p : [p[1], p[0]]
  if (typeof addr !== 'string' || addr.toLowerCase() !== wallet.toLowerCase()) throw new DappError(4100, 'The site asks for a signature from another address, not this wallet')
  let typed: any
  try {
    const json = typeof data === 'string' ? data : JSON.stringify(data ?? null)
    if (json.length > REQUEST_LIMITS.typedData) throw tooLarge('Data to sign', REQUEST_LIMITS.typedData)
    typed = typeof data === 'string' ? JSON.parse(data) : data
  } catch (e) {
    if (e instanceof DappError) throw e
    throw new DappError(-32602, 'Data to sign is not JSON')
  }
  if (!typed || typeof typed !== 'object' || typeof typed.primaryType !== 'string' || !typed.types || typeof typed.types !== 'object' || !typed.message || typeof typed.message !== 'object') throw new DappError(-32602, 'Invalid data to sign (EIP-712)')
  return typed
}

/** The whole typed data as the window shows it: domain, type and message, nothing cut. */
export const typedText = (typed: any) => JSON.stringify({ domain: typed.domain, primaryType: typed.primaryType, message: typed.message }, null, 1)

/* ---------------- reads a site sends through the wallet ---------------- */
/**
 * EVM reads a site may send through the wallet's node, connected or not (as MetaMask allows): nothing is signed and
 * nothing about the wallet goes along. Filters are left out: a filter id lives on one node and the wallet spreads
 * reads over several.
 */
export const SITE_READ_METHODS: ReadonlySet<string> = new Set([
  'eth_call',
  'eth_estimateGas',
  'eth_createAccessList',
  'eth_getBalance',
  'eth_blockNumber',
  'eth_getTransactionReceipt',
  'eth_getTransactionByHash',
  'eth_getCode',
  'eth_gasPrice',
  'eth_feeHistory',
  'eth_maxPriorityFeePerGas',
  'eth_blobBaseFee',
  'eth_getLogs',
  'eth_getBlockByNumber',
  'eth_getBlockByHash',
  'eth_getBlockReceipts',
  'eth_getTransactionCount',
  'eth_getStorageAt',
  'eth_getProof',
  'eth_syncing'
])

/** The answer to a site's failed read: the node's own code, its own words and the revert data, never the node's URL. */
export interface SiteReadError {
  code: number
  message: string
  /** revert data (0x…) of a failed eth_call / eth_estimateGas, which dApps decode into their own error text */
  data?: `0x${string}`
}
/**
 * A failed read as EIP-1193 wants it. viem's own message names the node's URL (a custom node can carry an API key
 * in its path) and repeats the request: neither goes to the site. A revert keeps code 3 and its data, so the site
 * can show why its call would fail; a node that did not answer is -32603.
 */
export function siteReadError(e: unknown): SiteReadError {
  let code: number | undefined
  let data: unknown
  let words: string | undefined
  let x: any = e
  for (let i = 0; x && typeof x === 'object' && i < 8; i++, x = x.cause) {
    if (code === undefined && Number.isInteger(x.code)) code = x.code
    if (data === undefined && x.data !== undefined && x.data !== null) data = typeof x.data === 'object' && typeof x.data.data === 'string' ? x.data.data : x.data
    // the node's own words: viem keeps them in `details`; a raw JSON-RPC error object has only `message`
    if (words === undefined && typeof x.details === 'string' && x.details) words = x.details
    if (words === undefined && !(x instanceof Error) && typeof x.message === 'string' && x.message) words = x.message
  }
  // only revert data (hex) is passed on; anything else a node put there stays with the wallet
  const hex = typeof data === 'string' && /^0x[0-9a-fA-F]*$/.test(data) && data.length <= 2 + 2 * REQUEST_LIMITS.calldata ? (data as `0x${string}`) : undefined
  if (code === undefined) return { code: -32603, message: 'The network node did not respond: try again' }
  const message = (words || (code === 3 ? 'execution reverted' : 'Network node error')).replace(/\b(https?|wss?):\/\/\S+/g, '[node]').slice(0, 300)
  return hex !== undefined ? { code, message, data: hex } : { code, message }
}
/**
 * The eth_accounts permission as EIP-2255 describes it (wallet_requestPermissions / wallet_getPermissions): the
 * site, the account it sees (restrictReturnedAccounts) and when. wagmi and MetaMask-style sites read the account
 * from the caveat.
 */
export const accountsPermission = (origin: string, address: string, date = Date.now()) => ({ invoker: origin, parentCapability: 'eth_accounts', caveats: [{ type: 'restrictReturnedAccounts', value: [address] }], date })

/** siteReadError as a thrown error (both apps pass `code` and `data` on to the page). */
export const siteReadFailure = (e: unknown) => {
  const r = siteReadError(e)
  return Object.assign(new Error(r.message), r)
}
