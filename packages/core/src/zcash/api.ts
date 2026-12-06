// Zcash over public keyless servers. Mainnet: Blockchair (address index with the mempool, ~30 requests a minute)
// for balance, coins, broadcast and status; a Zebra node behind Tatum's gateway (JSON-RPC, 5 requests a minute)
// for the chain tip and the consensus branch, which changes with every network upgrade (NU7 is 0x77190ad9).
// Testnet, or a node of your own (ZecNet.rpc): everything over JSON-RPC. Nothing here touches keys.
import { fromHex } from '../bytes'
import { RpcError, timeoutSignal } from '../rpc'
import { zecCanonicalAddress, zecOutputScript, type ZecNet } from './address'
import { E_FUNDS, E_FUNDS_FEE, ZEC_EXPIRY_DELTA, zecParse, zecSelectCoins, zecTxid, type ZecPrepared, type ZecUtxo } from './tx'

const BLOCKCHAIR = 'https://api.blockchair.com/zcash'
const NODE_MAIN = 'https://zcash-mainnet.gateway.tatum.io'
const NODE_TEST = 'https://zcash-testnet.gateway.tatum.io'
const nodeOf = (net: ZecNet) => (net.rpc || (net.testnet ? NODE_TEST : NODE_MAIN)).replace(/\/+$/, '')
/** Blockchair has no Zcash testnet; with an own node everything goes to it. */
const viaBlockchair = (net: ZecNet) => !net.testnet && !net.rpc

export const zecExplorer = (net: ZecNet, txid: string) => (net.testnet ? `https://testnet.zcashexplorer.app/transactions/${txid}` : `https://blockchair.com/zcash/transaction/${txid}`)
export const zecAddressExplorer = (net: ZecNet, address: string) => (net.testnet ? `https://testnet.zcashexplorer.app/address/${address}` : `https://blockchair.com/zcash/address/${address}`)

export const E_LIMITED = 'The Zcash server is limiting requests. Wait a minute and try again'

/**
 * One request with a timeout. A dropped connection or a gateway error without a JSON body is retried once;
 * a rate limit is reported at once (the servers block for a minute, retrying only extends it).
 */
async function http(url: string, init: RequestInit = {}, timeoutMs = 15_000): Promise<{ status: number; body: any }> {
  let last: unknown
  for (let a = 0; a < 2; a++) {
    let res: Response
    try {
      res = await fetch(url, { ...init, headers: { accept: 'application/json', ...(init.headers || {}) }, signal: timeoutSignal(timeoutMs) })
    } catch (e) {
      last = e
      continue
    }
    if (res.status === 429 || res.status === 402 || res.status === 430) throw new RpcError(E_LIMITED, res.status)
    const text = await res.text().catch(() => '')
    let body: any
    try {
      body = text ? JSON.parse(text) : undefined
    } catch {
      body = undefined
    }
    if (body === undefined && !res.ok) {
      last = new RpcError(`HTTP ${res.status}: ${text.slice(0, 160)}`, res.status)
      if (res.status >= 500) continue
      throw last
    }
    return { status: res.status, body }
  }
  throw last instanceof Error ? last : new Error(String(last))
}

let rid = 0
async function rpc<T = any>(net: ZecNet, method: string, params: unknown[]): Promise<T> {
  const { body } = await http(nodeOf(net), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: ++rid, method, params }) })
  if (body?.error) throw new RpcError(String(body.error.message || 'RPC error'), body.error.code, body.error.data)
  if (!body || !('result' in body)) throw new Error('The Zcash node returned an unexpected response')
  return body.result as T
}

async function chair(path: string): Promise<{ data: any; state: number }> {
  const { status, body } = await http(BLOCKCHAIR + path)
  if (status !== 200 || body?.context?.code !== 200) throw new Error(body?.context?.error ? `Blockchair: ${String(body.context.error).slice(0, 160)}` : `Blockchair: HTTP ${status}`)
  const state = Number(body.context.state)
  if (!Number.isSafeInteger(state) || state <= 0) throw new Error('The Zcash server returned an unexpected response')
  return { data: body.data, state }
}

const zats = (x: unknown): bigint => {
  if (typeof x !== 'number' || !Number.isSafeInteger(x) || x < 0) throw new Error('The Zcash server returned an invalid amount')
  return BigInt(x)
}

/* ---------------- chain tip and consensus branch ---------------- */
export interface ZecChainInfo {
  height: number
  /** branch of the next block */
  branchId: number
  /** every upgrade the node knows, with activation height, including scheduled ones */
  upgrades: { height: number; branchId: number }[]
}

const isU32 = (n: number) => Number.isInteger(n) && n > 0 && n <= 0xffffffff
function parseChainInfo(r: any, testnet: boolean): ZecChainInfo {
  const chain = r?.chain
  if (testnet ? chain !== 'test' && chain !== 'regtest' : chain !== 'main') throw new Error('The Zcash node is on a different network')
  const height = r.blocks
  const branchId = parseInt(String(r.consensus?.nextblock), 16)
  if (!Number.isSafeInteger(height) || height <= 0 || !isU32(branchId)) throw new Error('The Zcash node did not report the network version')
  const upgrades = Object.entries<any>(r.upgrades || {})
    .map(([id, u]) => ({ height: Number(u?.activationheight), branchId: parseInt(id, 16) }))
    .filter((u) => Number.isSafeInteger(u.height) && u.height > 0 && isU32(u.branchId))
    .sort((a, b) => a.height - b.height)
  return { height, branchId, upgrades }
}

/** Fallback: the branch id is bytes 8..12 of every v5+ transaction, so read it from the newest block's coinbase. */
async function chairChainInfo(): Promise<ZecChainInfo> {
  const { data: stats } = await chair('/stats')
  const height = Number(stats?.best_block_height)
  const { data: block } = await chair(`/raw/block/${height}`)
  const cb = (Object.values(block || {})[0] as any)?.decoded_raw_block?.tx?.[0]
  if (typeof cb !== 'string' || !/^[0-9a-f]{64}$/i.test(cb)) throw new Error('The Zcash server returned an unexpected response')
  const { data: tx } = await chair(`/raw/transaction/${cb}`)
  const raw = fromHex(String((Object.values(tx || {})[0] as any)?.raw_transaction || ''))
  const u32 = (o: number) => (raw[o] | (raw[o + 1] << 8) | (raw[o + 2] << 16) | (raw[o + 3] << 24)) >>> 0
  const header = raw.length >= 12 ? u32(0) : 0
  if (!(header & 0x80000000) || (header & 0x7fffffff) < 5) throw new Error('Could not get the Zcash network version')
  return { height, branchId: u32(8), upgrades: [] }
}

const chainCache = new Map<string, { at: number; info: ZecChainInfo }>()
/** Tests only. */
export const _zecClearCache = () => (chainCache.clear(), coinCache.clear())
/** Tip and branch, cached for five minutes (the gateway allows few requests); activation heights cover the gap. */
export async function zecChainInfo(net: ZecNet): Promise<ZecChainInfo> {
  const k = nodeOf(net)
  const hit = chainCache.get(k)
  if (hit && Date.now() - hit.at < 300_000) return hit.info
  let info: ZecChainInfo
  try {
    info = parseChainInfo(await rpc(net, 'getblockchaininfo', []), net.testnet)
  } catch (e) {
    if (!viaBlockchair(net)) throw e
    info = await chairChainInfo()
  }
  chainCache.set(k, { at: Date.now(), info })
  return info
}

/** Consensus branch of block `height`: the node's own answer for its next block, else the activation table. */
export function zecBranchFor(info: ZecChainInfo, height: number): number {
  if (height === info.height + 1 || !info.upgrades.length) return info.branchId
  const u = info.upgrades.filter((x) => x.height <= height).pop()
  return u ? u.branchId : info.branchId
}

/** Tip + 40 blocks, but never past a scheduled upgrade (the branch id in the signature would be wrong there). */
export function zecExpiryFor(info: ZecChainInfo, tip: number): number {
  let expiry = tip + ZEC_EXPIRY_DELTA
  const next = info.upgrades.find((u) => u.height > tip + 1)
  if (next && next.height <= expiry) expiry = next.height - 1
  // nodes refuse transactions that expire within 3 blocks
  if (expiry - tip < 4) throw new Error('The Zcash network is about to upgrade: wait a few minutes and try again')
  return expiry
}

/* ---------------- balance and coins ---------------- */
interface Coins {
  confirmed: ZecUtxo[]
  unconfirmed: ZecUtxo[]
  height: number
}
const TXID = /^[0-9a-f]{64}$/i

async function coins(net: ZecNet, address: string): Promise<Coins> {
  const out: Coins = { confirmed: [], unconfirmed: [], height: 0 }
  if (viaBlockchair(net)) {
    const { data, state } = await chair(`/dashboards/address/${address}?limit=0,500`)
    const list = (Object.values(data || {})[0] as any)?.utxo
    if (!Array.isArray(list)) throw new Error('The Zcash server returned an unexpected response')
    for (const u of list) {
      if (typeof u?.transaction_hash !== 'string' || !TXID.test(u.transaction_hash) || !Number.isInteger(u.index) || u.index < 0) continue
      const c = { txid: u.transaction_hash.toLowerCase(), vout: u.index, value: zats(u.value) }
      if (c.value > 0n) (Number(u.block_id) > 0 ? out.confirmed : out.unconfirmed).push(c)
    }
    out.height = state
    return out
  }
  // the node gateway allows 5 requests a minute: the balance and a transfer prepared right after share one answer
  const key = nodeOf(net) + '|' + address
  const hit = coinCache.get(key)
  if (hit && Date.now() - hit.at < 20_000) return hit.coins
  const r = await rpc(net, 'getaddressutxos', [{ addresses: [address], chainInfo: true }])
  if (!Array.isArray(r?.utxos) || !Number.isSafeInteger(r.height)) throw new Error('The Zcash node returned an unexpected response')
  const script = Array.from(zecOutputScript(address, net.testnet), (b) => b.toString(16).padStart(2, '0')).join('')
  for (const u of r.utxos) {
    // only coins of this address, whatever else the node returns
    if (typeof u?.txid !== 'string' || !TXID.test(u.txid) || !Number.isInteger(u.outputIndex) || u.outputIndex < 0) continue
    if ((u.address !== undefined && u.address !== address) || (u.script !== undefined && String(u.script).toLowerCase() !== script)) continue
    const c = { txid: u.txid.toLowerCase(), vout: u.outputIndex, value: zats(u.satoshis) }
    if (c.value > 0n) out.confirmed.push(c)
  }
  out.height = r.height
  coinCache.set(key, { at: Date.now(), coins: out })
  return out
}
const coinCache = new Map<string, { at: number; coins: Coins }>()

/** Balance in zatoshi (1 ZEC = 10^8), unconfirmed incoming coins included. */
export async function zecBalances(net: ZecNet, address: string): Promise<{ id: 'ZEC'; symbol: 'ZEC'; decimals: 8; amount: bigint }[]> {
  const a = zecCanonicalAddress(address, net.testnet)
  if (viaBlockchair(net)) {
    const { data } = await chair(`/dashboards/address/${a}?limit=0,0`)
    const b = (Object.values(data || {})[0] as any)?.address?.balance
    return [{ id: 'ZEC', symbol: 'ZEC', decimals: 8, amount: zats(b) }]
  }
  const c = await coins(net, a)
  return [{ id: 'ZEC', symbol: 'ZEC', decimals: 8, amount: [...c.confirmed, ...c.unconfirmed].reduce((s, u) => s + u.value, 0n) }]
}

/**
 * Picks confirmed coins and the ZIP-317 fee for a transfer from our t1 address (change back to it), and fixes
 * the consensus branch and the expiry height the signature commits to.
 */
export async function zecPrepareTransfer(net: ZecNet, p: { from: string; to: string; amount: bigint | 'max' }): Promise<ZecPrepared> {
  const from = zecCanonicalAddress(p.from, net.testnet, 'sender address')
  const to = zecCanonicalAddress(p.to, net.testnet, 'recipient address')
  if (p.amount !== 'max' && (typeof p.amount !== 'bigint' || p.amount <= 0n)) throw new Error('The amount must be more than zero')
  const [info, c] = await Promise.all([zecChainInfo(net), coins(net, from)])
  const tip = Math.max(c.height, info.height)
  const o = { amount: p.amount, toScript: zecOutputScript(to, net.testnet), changeScript: zecOutputScript(from, net.testnet) }
  let sel: ReturnType<typeof zecSelectCoins>
  try {
    sel = zecSelectCoins(c.confirmed, o)
  } catch (e) {
    const msg = (e as Error).message
    if (c.unconfirmed.length && (msg === E_FUNDS || msg === E_FUNDS_FEE)) {
      let later = true
      try {
        zecSelectCoins([...c.confirmed, ...c.unconfirmed], o)
      } catch {
        later = false
      }
      if (later) throw new Error('Some of the ZEC is not confirmed by the network yet. Wait for confirmation (usually 1 to 3 minutes) and try again')
    }
    throw e
  }
  return { from, to, amount: sel.amount, fee: sel.fee, change: sel.change, inputs: sel.inputs, branchId: zecBranchFor(info, tip + 1), height: tip, expiryHeight: zecExpiryFor(info, tip) }
}

/* ---------------- broadcast and status ---------------- */
const ALREADY = /already in (the )?(mempool|block ?chain|chain|utxo)|txn-already|already ?known|AlreadyInMempool|already exists/i
function explainReject(text: string): string {
  if (/missing ?inputs|missingorspent|inputs-spent|bad-txns-inputs|spent/i.test(text)) return 'These coins are already spent. Refresh the balance and prepare the transfer again'
  if (/expir/i.test(text)) return 'The transaction expired. Prepare the transfer again'
  if (/fee|unpaid/i.test(text)) return 'The fee is too low for the network right now. Prepare the transfer again'
  if (/dust/i.test(text)) return 'The amount is too small: the network does not accept transfers this small'
  if (/branch|consensus|version|signature|script/i.test(text)) return 'The network did not accept the transaction signature'
  return 'The Zcash network rejected the transaction: ' + text.slice(0, 200)
}
class Rejected extends Error {}
/** The spent coins must not be offered again from the short cache. */
const sent = (txid: string) => (coinCache.clear(), txid)

/** Sends a signed transaction; returns its txid. Re-sending the same bytes is harmless, "already known" counts as sent. */
export async function zecBroadcast(net: ZecNet, hex: string): Promise<string> {
  let txid: string
  let body: string
  try {
    body = hex.trim().toLowerCase()
    txid = zecTxid(zecParse(fromHex(body)))
  } catch {
    throw new Error('Damaged transaction')
  }
  let last = ''
  if (viaBlockchair(net)) {
    try {
      const r = await http(`${BLOCKCHAIR}/push/transaction`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: 'data=' + body }, 30_000)
      const got = r.body?.data?.transaction_hash
      if (r.status === 200 && typeof got === 'string') {
        if (got.toLowerCase() !== txid) throw new Rejected('The Zcash server returned a different transaction ID')
        return sent(txid)
      }
      const err = String(r.body?.context?.error || `HTTP ${r.status}`)
      if (ALREADY.test(err)) return sent(txid)
      if (r.status === 400) throw new Rejected(explainReject(err))
      last = err
    } catch (e) {
      if (e instanceof Rejected) throw new Error(e.message)
      last = (e as Error)?.message || String(e)
    }
  }
  // the node itself: testnet, an own node, or Blockchair unreachable
  try {
    const r = await rpc<string>(net, 'sendrawtransaction', [body])
    if (typeof r !== 'string' || r.toLowerCase() !== txid) throw new Error('The Zcash server returned a different transaction ID')
    return sent(txid)
  } catch (e) {
    const msg = (e as Error)?.message || String(e)
    if (ALREADY.test(msg)) return sent(txid)
    if (e instanceof RpcError && typeof e.code === 'number' && e.code < 0) throw new Error(explainReject(msg))
    if (msg === 'The Zcash server returned a different transaction ID') throw e
    last = last ? `${last}; ${msg}` : msg
  }
  throw new Error(`Could not reach the Zcash network (${last.slice(0, 160)}). The transaction may not have been sent: check its status later`)
}

/**
 * 'confirmed' once in a block, otherwise 'pending'. A transaction neither index knows after its expiry height
 * can never be mined (Zcash expiry), so it is 'failed' and its coins are free again.
 */
export async function zecStatus(net: ZecNet, txid: string, expiryHeight?: number): Promise<'pending' | 'confirmed' | 'failed'> {
  if (!TXID.test(txid)) throw new Error('Invalid transaction ID')
  const id = txid.toLowerCase()
  if (viaBlockchair(net)) {
    const { data, state } = await chair(`/dashboards/transaction/${id}`)
    const t = data && !Array.isArray(data) ? data[id]?.transaction : undefined
    if (t) return Number(t.block_id) > 0 ? 'confirmed' : 'pending'
    if (!expiryHeight || state <= expiryHeight) return 'pending'
    // past expiry and unknown to Blockchair: ask the node too before calling it failed
  }
  try {
    const r = await rpc(net, 'getrawtransaction', [id, 1])
    return Number(r?.height) > 0 || Number(r?.confirmations) > 0 ? 'confirmed' : 'pending'
  } catch (e) {
    // -5: in neither the mempool nor the chain
    if (!(e instanceof RpcError && e.code === -5)) return 'pending'
  }
  if (!expiryHeight) return 'pending'
  const tip = await rpc<number>(net, 'getblockcount', []).catch(() => 0)
  return tip > expiryHeight ? 'failed' : 'pending'
}
