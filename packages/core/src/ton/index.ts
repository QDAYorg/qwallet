// TON through toncenter (v2 for state, get-methods, fees and broadcast; v3 for finding transactions by message hash).
// Balances, transfer preparation, broadcast and status; keys, addresses and signing are offline, in wallet.ts.
import './buffer'
import { Address, beginCell, Cell, contractAddress } from '@ton/core'
import { fromB64, toHex } from '../bytes'
import { getJson, rateLimiter, RpcError, timeoutSignal } from '../rpc'
import { JETTON_ATTACH_TON, tonComment, tonFriendly, tonParseAddress, tonStateInit, tonWalletBody, type TonAddressInfo, type TonPrepared } from './wallet'

export * from './wallet'

/** `api` is a toncenter-compatible base with /v2 and /v3 under it. Without `apiKey` toncenter allows about 1 request a second. */
export interface TonNet {
  testnet: boolean
  api?: string
  apiKey?: string
}

const USDT_MASTER = 'EQCxE6mUtQJKFnGfaROTKOt1lZbDiiX1kCixRv7Nw2Id_sDs'

/** Known jettons. Testnet: Tether has no official testnet USDT, and the test jettons there change, so none are listed. */
export const TON_TOKENS = (testnet: boolean): { id: string; symbol: string; decimals: number }[] => (testnet ? [] : [{ id: USDT_MASTER, symbol: 'USDT', decimals: 6 }])

/** How long a signed message stays valid, from the chain time when it was prepared. Leaves time to review it. */
export const TON_TTL_SECONDS = 300
/** Used when the fee emulation is unavailable; several times what a v4R2 transfer (or deploy + transfer) costs today. */
export const TON_FEE_FALLBACK = 5_000_000n
export const TON_FEE_FALLBACK_DEPLOY = 8_000_000n

/** A 32-byte hash given in hex, base64 or base64url, as lowercase hex; null when it is none of these. */
function hashHex(s: string): string | null {
  if (/^[0-9a-fA-F]{64}$/.test(s)) return s.toLowerCase()
  if (!/^[A-Za-z0-9+/_-]{43}=?$/.test(s)) return null
  try {
    return toHex(fromB64(s.replace(/-/g, '+').replace(/_/g, '/').replace(/=?$/, '=')))
  } catch {
    return null
  }
}

export const tonExplorer = (net: TonNet, hashOrAddress: string): string => {
  const base = net.testnet ? 'https://testnet.tonviewer.com' : 'https://tonviewer.com'
  const a = tonParseAddress(hashOrAddress)
  if (a) return `${base}/${a.friendly ? hashOrAddress : tonFriendly(a.address, net.testnet)}`
  return `${base}/transaction/${hashHex(hashOrAddress) ?? encodeURIComponent(hashOrAddress)}`
}

// ---- toncenter client ----

const apiBase = (net: TonNet) => (net.api || (net.testnet ? 'https://testnet.toncenter.com/api' : 'https://toncenter.com/api')).replace(/\/+$/, '')

const limiters = new Map<string, () => Promise<void>>()
function slot(net: TonNet): Promise<void> {
  const k = `${apiBase(net)}|${net.apiKey ? 'key' : ''}`
  let l = limiters.get(k)
  if (!l) limiters.set(k, (l = rateLimiter(net.apiKey ? 9 : 0.9)))
  return l()
}

const headers = (net: TonNet, json: boolean): Record<string, string> => ({
  ...(json ? { 'content-type': 'application/json' } : {}),
  ...(net.apiKey ? { 'X-API-Key': net.apiKey } : {})
})

function netError(e: unknown): Error {
  if (e instanceof RpcError && e.code === 429) return new Error('The TON server is overloaded, try again in a minute', { cause: e })
  if (e instanceof RpcError && e.code && e.code >= 500) return new Error('The TON server is temporarily unavailable, try again later', { cause: e })
  if (e instanceof RpcError) return new Error(`The TON server rejected the request: ${e.message}`, { cause: e })
  return new Error('Cannot reach the TON server', { cause: e })
}

async function call<T = any>(net: TonNet, path: string, query?: Record<string, string | number>, body?: unknown): Promise<T> {
  await slot(net)
  const qs = query ? '?' + new URLSearchParams(Object.entries(query).map(([k, v]) => [k, String(v)])).toString() : ''
  let r: any
  try {
    r = await getJson(
      apiBase(net) + path + qs,
      body === undefined ? { headers: headers(net, false), timeoutMs: 15_000 } : { method: 'POST', headers: headers(net, true), body: JSON.stringify(body), timeoutMs: 15_000 }
    )
  } catch (e) {
    throw netError(e)
  }
  if (r && typeof r === 'object' && 'ok' in r) {
    // v2 envelope
    if (!r.ok) throw new Error(`The TON server rejected the request: ${String(r.error || 'error').slice(0, 160)}`)
    return r.result as T
  }
  return r as T
}

type TonState = 'active' | 'uninitialized' | 'frozen'
const toState = (s: unknown): TonState => (s === 'active' || s === 'frozen' ? s : 'uninitialized')

/** A balance in nanotons from the server: a non-negative integer, or the answer is broken. */
function nanotons(v: unknown): bigint {
  if (!((typeof v === 'string' && /^\d+$/.test(v)) || (typeof v === 'number' && Number.isSafeInteger(v) && v >= 0))) throw new Error('The TON server returned an invalid balance')
  return BigInt(v)
}

/** State, balance and chain time. An answer without the state is an error: guessing "new" would deploy an active wallet. */
async function account(net: TonNet, a: Address): Promise<{ balance: bigint; state: TonState; now: number }> {
  const r = await call(net, '/v2/getAddressInformation', { address: a.toString() })
  if (!r || typeof r !== 'object' || typeof r.state !== 'string' || !r.state) throw new Error('The TON server did not report the wallet state, try again later')
  return { balance: nanotons(r.balance ?? '0'), state: toState(r.state), now: Number(r.sync_utime) || Math.floor(Date.now() / 1000) }
}

type StackItem = [string, any]
async function runGet(net: TonNet, a: Address, method: string, stack: StackItem[] = []): Promise<{ exit: number; stack: StackItem[] }> {
  const r = await call(net, '/v2/runGetMethod', undefined, { address: a.toString(), method, stack })
  return { exit: Number(r.exit_code), stack: Array.isArray(r.stack) ? r.stack : [] }
}
const getOk = (exit: number) => exit === 0 || exit === 1

function stackNum(it?: StackItem): bigint {
  if (!it || it[0] !== 'num') throw new Error('Unexpected response from the TON server')
  const s = String(it[1])
  return s.startsWith('-') ? -BigInt(s.slice(1)) : BigInt(s)
}
function stackCell(it?: StackItem): Cell {
  if (!it || (it[0] !== 'cell' && it[0] !== 'slice') || typeof it[1]?.bytes !== 'string') throw new Error('Unexpected response from the TON server')
  return Cell.fromBase64(it[1].bytes)
}

async function seqnoOf(net: TonNet, a: Address): Promise<number> {
  const r = await runGet(net, a, 'seqno')
  if (!getOk(r.exit)) throw new Error('Could not read the TON wallet operation number (seqno)')
  return Number(stackNum(r.stack[0]))
}

// The jetton wallet of an owner never changes for a given master, so it is asked once.
const jettonWallets = new Map<string, Address>()
async function jettonWalletOf(net: TonNet, master: Address, owner: Address): Promise<Address> {
  const k = `${net.testnet ? 't' : 'm'}|${master.toRawString()}|${owner.toRawString()}`
  const hit = jettonWallets.get(k)
  if (hit) return hit
  const arg = beginCell().storeAddress(owner).endCell().toBoc().toString('base64')
  const r = await runGet(net, master, 'get_wallet_address', [['tvm.Slice', arg]])
  if (!getOk(r.exit)) throw new Error('This token was not found on the chosen TON network')
  const jw = stackCell(r.stack[0]).beginParse().loadAddress()
  jettonWallets.set(k, jw)
  return jw
}

/** null when the jetton wallet is not deployed yet (holds nothing). */
async function jettonBalance(net: TonNet, jw: Address): Promise<bigint | null> {
  const r = await runGet(net, jw, 'get_wallet_data')
  if (!getOk(r.exit) || !r.stack.length) return null
  return stackNum(r.stack[0])
}

function need(a: string, what: string): TonAddressInfo {
  const p = tonParseAddress(a)
  if (!p) throw new Error(`Invalid TON address (${what})`)
  return p
}

// ---- balances ----

/** 'TON' first, then every TON_TOKENS jetton (amount 0n when the wallet has none). An undeployed wallet just has a balance. */
export async function tonBalances(net: TonNet, address: string): Promise<{ id: string; symbol: string; decimals: number; amount: bigint }[]> {
  const owner = need(address, 'wallet').address
  const ton = await call<string>(net, '/v2/getAddressBalance', { address: owner.toString() })
  const out = [{ id: 'TON', symbol: 'TON', decimals: 9, amount: nanotons(ton) }]
  for (const t of TON_TOKENS(net.testnet)) {
    const jw = await jettonWalletOf(net, Address.parse(t.id), owner)
    out.push({ ...t, amount: (await jettonBalance(net, jw)) ?? 0n })
  }
  return out
}

/** Internals the staking code (stake/ton.ts) shares: the rate-limited toncenter client, get-methods and wallet state. */
export { account as tonAccount, call as tonCall, runGet as tonRunGet, stackNum as tonStackNum, stackCell as tonStackCell, getOk as tonGetOk, seqnoOf as tonSeqno, jettonWalletOf as tonJettonWalletOf, jettonBalance as tonJettonBalance }

// ---- transfers ----

const b64 = (c: Cell) => c.toBoc().toString('base64')

/**
 * Fee of the wallet's own transaction (inbound external, gas, storage, forward fee of the outgoing message) by toncenter's
 * emulation, plus a margin; without the TON attached to a jetton transfer. A deploy needs `pub` for the state init,
 * without it the fallback is returned.
 */
export async function tonEstimateFee(net: TonNet, p: TonPrepared, pub?: Uint8Array): Promise<bigint> {
  const from = need(p.from, 'sender').address
  const fallback = p.deploy ? TON_FEE_FALLBACK_DEPLOY : TON_FEE_FALLBACK
  if (p.deploy && !pub) return fallback
  const init = p.deploy ? tonStateInit(pub!) : undefined
  if (init && !contractAddress(0, init).equals(from)) throw new Error('The key does not match the sender address')
  const body = tonWalletBody(p, () => new Uint8Array(64))
  let f: any
  try {
    f = (await call(net, '/v2/estimateFee', undefined, { address: from.toString(), body: b64(body), init_code: init ? b64(init.code!) : '', init_data: init ? b64(init.data!) : '', ignore_chksig: true }))?.source_fees
  } catch {
    return fallback
  }
  // toncenter answers even when the emulated transaction fails; no forward fee means the transfer was not emulated
  if (!f || !BigInt(f.fwd_fee ?? 0)) return fallback
  const sum = ['in_fwd_fee', 'storage_fee', 'gas_fee', 'fwd_fee'].reduce((s, k) => s + BigInt(f[k] ?? 0), 0n)
  // the emulation skips the signature check and storage fees grow with time: keep a margin
  return sum + sum / 4n
}

/**
 * Reads the wallet (state, seqno, chain time), the recipient (bounce flag) or the jetton wallet, estimates the fee and
 * checks the balances. `pub` (the sender's public key) gives an exact fee for the first transfer, which deploys the wallet.
 */
export async function tonPrepareTransfer(net: TonNet, p: { from: string; to: string; assetId: string; amount: bigint; comment?: string; pub?: Uint8Array }): Promise<TonPrepared> {
  const from = need(p.from, 'sender').address
  const to = tonParseAddress(p.to)
  if (!to) throw new Error('Invalid TON recipient address')
  if (!net.testnet && to.testOnly) throw new Error('This is a TON testnet address. Check the recipient address')
  if (typeof p.amount !== 'bigint' || p.amount <= 0n) throw new Error('The amount must be greater than zero')
  const comment = p.comment?.trim() ? p.comment : undefined
  if (comment) tonComment(comment) // length check before any request
  const isTon = p.assetId === 'TON'
  const master = isTon ? undefined : tonParseAddress(p.assetId)?.address
  if (!isTon && !master) throw new Error('Unknown TON token')

  const acc = await account(net, from)
  if (acc.state === 'frozen') throw new Error('The TON wallet is frozen for unpaid storage fees, sending is not possible')
  if (acc.balance === 0n) throw new Error('The wallet has no TON to pay the fee')
  if (isTon && acc.balance < p.amount) throw new Error('Not enough TON')
  const deploy = acc.state !== 'active'
  const seqno = deploy ? 0 : await seqnoOf(net, from)

  let bounce = true
  let jettonWallet: string | undefined
  let attachedTon: bigint | undefined
  if (isTon) {
    const st = toState(await call<string>(net, '/v2/getAddressState', { address: to.address.toString() }))
    if (st === 'frozen') throw new Error('The recipient wallet is frozen: the transfer will bounce back. Check the address')
    // TEP-2: bounce only to a deployed contract, and never against a non-bounceable address
    bounce = st === 'active' && to.bounceable
  } else {
    if (to.address.equals(master!)) throw new Error('This is the token\'s own address, not the recipient\'s wallet')
    const jw = await jettonWalletOf(net, master!, from)
    if (to.address.equals(jw)) throw new Error('This is the token contract address, not the recipient\'s wallet')
    const bal = await jettonBalance(net, jw)
    if (!bal) throw new Error('The wallet does not hold this token')
    if (bal < p.amount) throw new Error('Not enough tokens')
    jettonWallet = tonFriendly(jw, net.testnet, true)
    attachedTon = JETTON_ATTACH_TON
  }

  const prepared: TonPrepared = { from: p.from, to: p.to, assetId: p.assetId, amount: p.amount, seqno, deploy, validUntil: acc.now + TON_TTL_SECONDS, estimatedFee: 0n, bounce, comment, jettonWallet, attachedTon }
  prepared.estimatedFee = (await tonEstimateFee(net, prepared, p.pub)) + (attachedTon ?? 0n)
  if (acc.balance < (isTon ? p.amount : 0n) + prepared.estimatedFee) throw new Error('Not enough TON for the fee')
  return prepared
}

/** Wallet and liteserver errors, in words for the UI. */
export function explainTonError(raw: string): string {
  const s = String(raw)
  const code = s.match(/exit[ _]?code[=: ]+(-?\d+)/i)?.[1]
  if (code === '33') return 'The operation number (seqno) did not match: the transfer may already be sent. Check the history and prepare the transfer again'
  if (code === '35') return 'The signature does not match the wallet'
  if (code === '36') return 'The operation expired. Prepare the transfer again'
  if (code === '34') return 'The wallet does not accept this operation (different subwallet)'
  if (/not enough|insufficient|no.?funds|low balance/i.test(s)) return 'Not enough TON for the fee'
  if (/uninit|nonexist|not.*(deployed|initialized)|no code/i.test(s)) return 'The wallet is not created on the network yet. Prepare the transfer again'
  return `The TON network did not accept the operation: ${s.slice(0, 160)}`
}

/** Sends a signed external message; returns its hash (hex), the same as tonSign gives. Sending the same BOC twice is harmless. */
export async function tonBroadcast(net: TonNet, boc: string): Promise<string> {
  let hash: string
  try {
    hash = Cell.fromBase64(boc).hash().toString('hex')
  } catch {
    throw new Error('Invalid signed TON operation')
  }
  for (let attempt = 0; ; attempt++) {
    await slot(net)
    let res: Response
    let text: string
    try {
      res = await fetch(apiBase(net) + '/v2/sendBocReturnHash', { method: 'POST', headers: { accept: 'application/json', ...headers(net, true) }, body: JSON.stringify({ boc }), signal: timeoutSignal(20_000) })
      text = await res.text()
    } catch (e) {
      throw new Error('Cannot reach the TON server. Sending again is safe: the transfer will not go through twice', { cause: e })
    }
    if (res.status === 429 && attempt < 3) {
      await new Promise((r) => setTimeout(r, 1200 * (attempt + 1)))
      continue
    }
    let j: any = null
    try {
      j = JSON.parse(text)
    } catch {
      // not JSON: use the text
    }
    if (res.ok && j?.ok !== false) return hash
    const err = String(j?.error || j?.result || text || `HTTP ${res.status}`)
    if (/duplicate/i.test(err)) return hash // already in the network's queue
    if (res.status === 429) throw new Error('The TON server is overloaded, try again in a minute')
    throw new Error(explainTonError(err))
  }
}

async function txByMessage(net: TonNet, hex: string): Promise<any | null> {
  const r = await call(net, '/v3/transactionsByMessage', { msg_hash: hex, direction: 'in', limit: 1 })
  return r?.transactions?.[0] ?? null
}

/**
 * Follows the message: the wallet's own transaction, then the transaction it caused at the destination (the recipient,
 * or the sender's jetton wallet). `prepared` (seqno, validUntil) lets an expired, never-applied message be reported as
 * 'failed'; without it such a message stays 'pending'. Later hops (the recipient's jetton wallet) are not checked.
 */
export async function tonStatus(net: TonNet, from: string, hash: string, prepared?: Pick<TonPrepared, 'seqno' | 'validUntil'>): Promise<'pending' | 'confirmed' | 'failed'> {
  const owner = need(from, 'sender').address
  const h = hashHex(hash)
  if (!h) throw new Error('Invalid TON operation hash')
  const tx = await txByMessage(net, h)
  if (!tx) {
    if (!prepared) return 'pending'
    const acc = await account(net, owner)
    if (acc.now <= prepared.validUntil) return 'pending'
    // expired by the chain clock: it can only have been applied if the seqno moved on (then the indexer is just late)
    const seqno = acc.state === 'active' ? await seqnoOf(net, owner) : 0
    return seqno > prepared.seqno ? 'pending' : 'failed'
  }
  if (tx.account && Address.parse(tx.account).toRawString() !== owner.toRawString()) throw new Error('This operation was sent from another wallet')
  const d = tx.description || {}
  if (d.aborted || !d.compute_ph || d.compute_ph.skipped || !d.compute_ph.success || d.action?.success === false) return 'failed'
  const outHash = hashHex(String(tx.out_msgs?.[0]?.hash ?? ''))
  if (!outHash) return 'failed' // accepted, but the transfer was skipped (for example, not enough balance)
  const next = await txByMessage(net, outHash)
  if (!next) return 'pending'
  const nd = next.description || {}
  // bounced, or the destination's code failed. A skipped compute phase without bounce is a plain credit to a new wallet.
  if (nd.bounce || (nd.compute_ph && !nd.compute_ph.skipped && !nd.compute_ph.success) || nd.action?.success === false) return 'failed'
  return 'confirmed'
}
