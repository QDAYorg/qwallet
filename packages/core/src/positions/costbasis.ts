// The average entry price of a coin held in the wallet, and the profit on it, from the wallet's own transactions
// (weighted average cost, as exchanges show it): each purchase adds its tokens at what was paid, each sale or
// transfer out takes tokens away at the average so far, so the average changes only with a new purchase. What was
// paid is exact when a stablecoin paid for it in the same transaction (a swap from USDC, USDT…); otherwise the
// coin's price at that hour (a transfer in, a purchase settled by someone else). A history that does not add up to
// the balance held gives nothing rather than a wrong average. Solana: the wallet's token accounts of the coin;
// EVM: the explorer's transfers of the token (Blockscout, Routescan on Avalanche).
import { BLOCKSCOUT, ROUTESCAN } from '../evm/tokens'
import { getJson } from '../rpc'
import { histPriceOf, isStableToken, solanaRecent, tokenHistory, type TxSummary } from './history'
import { setSolanaRpc } from './solana'

/* ---------- what was read, kept between runs (injected by the app; in memory for scripts) ---------- */
// Prices by the hour, what each transaction paid, block times, the transfers of each token and the balance history of
// each chain's coin up to the block read: a later run reads only what came after.
let store: Record<string, any> = {}
let saveStore: (b: Record<string, any>) => void = () => {}
let dirty = false
export function setCostStore(initial: Record<string, any>, save: (b: Record<string, any>) => void) {
  store = initial || {}
  saveStore = save
}
const keep = (k: string, v: unknown) => {
  store[k] = v
  dirty = true
}
/** Saves what was read, once per run rather than per answer. */
function flush() {
  if (!dirty) return
  dirty = false
  saveStore(store)
}

/** The key of the chain's own coin (SOL, ETH…) among a transaction's deltas when it paid for a purchase. */
export const NATIVE = 'native'

export interface CostBasis {
  /** average entry price, dollars per token */
  avg: number
  /** tokens the average stands for (the balance) */
  qty: number
  /** what those tokens cost, dollars */
  cost: number
  /** purchases and transfers in counted since the balance last ran out */
  buys: number
  /** time of the first of them, unix seconds */
  since: number
  /** each of them, oldest first: when, how many, at what price */
  lots?: Lot[]
}
export interface Lot {
  t: number
  qty: number
  price: number
  /** what was already held when the history read begins (valued at that hour's price), not a purchase */
  open?: boolean
}
/** A transaction for the average: the history's summary, or the balance already held where the reading begins. */
type CostTx = TxSummary & { open?: boolean }

export type CostBasisResult = { basis: CostBasis } | { basis: null; why: 'no-history' | 'unpriced' | 'mismatch' | 'stable' }

/** DefiLlama ids: the chain's prefix for its tokens and the id of its own coin. */
export interface PriceIds {
  chain: string
  native: string
}
const SOLANA_IDS: PriceIds = { chain: 'solana', native: 'coingecko:solana' }
const EVM_IDS: Record<number, PriceIds> = {
  1: { chain: 'ethereum', native: 'coingecko:ethereum' },
  8453: { chain: 'base', native: 'coingecko:ethereum' },
  42161: { chain: 'arbitrum', native: 'coingecko:ethereum' },
  10: { chain: 'optimism', native: 'coingecko:ethereum' },
  56: { chain: 'bsc', native: 'coingecko:binancecoin' },
  137: { chain: 'polygon', native: 'coingecko:polygon-ecosystem-token' },
  43114: { chain: 'avax', native: 'coingecko:avalanche-2' }
}
async function priceAt(ids: PriceIds, token: string, t: number): Promise<number | null> {
  if (isStableToken(token)) return 1
  const id = token === NATIVE ? ids.native : `${ids.chain}:${token}`
  const k = `px:${id}@${Math.floor(t / 3600)}`
  if (typeof store[k] === 'number') return store[k]
  const p = await histPriceOf(id, t)
  if (p !== null) keep(k, p)
  return p
}

/**
 * What one transaction paid per token received: what left the wallet in it (a stablecoin at a dollar, another coin
 * such as SOL, ETH or JUP at its price that hour), else the coin's own price that hour (a transfer in). A paid price
 * far from that hour's (a token that came along with something bought, such as a reward with a deposit) is not a
 * purchase of it: the hour's price stands.
 */
async function buyPrice(x: TxSummary, mint: string, got: number, ids: PriceIds, elsewhere?: PaidElsewhere): Promise<number | null> {
  let paid = 0
  let all = true
  for (const [m, d] of Object.entries(x.deltas)) {
    if (m === mint || d >= 0) continue
    const px = await priceAt(ids, m, x.t)
    if (px === null) all = false
    else paid += -d * px
  }
  const hour = await priceAt(ids, mint, x.t)
  // nothing left the wallet here: a cross-chain purchase (Relay, NEAR Intents, Mayan…) paid from the person's other wallet
  if (!(paid > 0) && elsewhere) {
    const usd = await elsewhere(x.t)
    if (usd && usd > 0) (paid = usd), (all = true)
  }
  if (all && paid > 0) {
    const px = paid / got
    if (hour === null || (px <= hour * 2 && px >= hour / 2)) return px
  }
  return hour
}

/** The weighted average cost of `held` tokens of `mint` from its transactions (oldest first). */
export async function averageCost(txs: CostTx[], mint: string, held: number, ids: PriceIds = SOLANA_IDS, elsewhere?: PaidElsewhere): Promise<CostBasisResult> {
  if (isStableToken(mint)) return { basis: null, why: 'stable' }
  if (!txs.length) return { basis: null, why: 'no-history' }
  let qty = 0
  let cost = 0
  let buys = 0
  let since = 0
  let lots: Lot[] = []
  for (const x of txs) {
    const d = x.deltas[mint]
    if (!d) continue
    if (d > 0) {
      const px = await buyPrice(x, mint, d, ids, elsewhere)
      if (px === null || !(px >= 0)) return { basis: null, why: 'unpriced' }
      if (qty <= 1e-12) (buys = 0), (since = x.t), (lots = [])
      qty += d
      cost += d * px
      buys++
      // a few cents of a coin that came back by itself (a closed account's deposit, a refund) are not a purchase to list
      const paidHere = Object.entries(x.deltas).some(([m, v]) => m !== mint && v < 0)
      if (x.open) lots.push({ t: x.t, qty: d, price: px, open: true })
      else if (paidHere || d * px >= 1) lots.push({ t: x.t, qty: d, price: px })
    } else {
      const out = Math.min(-d, qty)
      if (qty > 0) cost *= (qty - out) / qty
      qty -= out
      if (qty <= 1e-12) (qty = 0), (cost = 0), (lots = [])
    }
  }
  flush()
  // the transactions must account for what is held (a few dust units of rounding aside)
  if (!(held > 0) || Math.abs(qty - held) > Math.max(1e-6, held * 0.02) || !(cost > 0)) return { basis: null, why: 'mismatch' }
  // what the average stands for is the balance itself
  const avg = cost / qty
  return { basis: { avg, qty: held, cost: avg * held, buys, since, lots } }
}

/**
 * The average entry price of a Solana coin, read from the wallet's history of it. `historyRpc`: a node that keeps
 * the whole history (the keyless public ones other than Solana's own keep only a day or so); the node set before is
 * put back afterwards.
 */
export async function solanaCostBasis(o: { owner: string; mint: string; held: number; historyRpc: string; rpc?: string; evm?: string }): Promise<CostBasisResult> {
  if (isStableToken(o.mint)) return { basis: null, why: 'stable' }
  setSolanaRpc(o.historyRpc)
  try {
    const txs = await tokenHistory(o.owner, o.mint)
    if (!txs) return { basis: null, why: 'no-history' }
    // SOL that left the wallet beyond fees and a new token account's deposit paid for the purchase
    const withSol = txs.map((x) => (x.sol !== undefined && x.sol < -0.003 ? { ...x, deltas: { ...x.deltas, [NATIVE]: x.sol } } : x))
    return await averageCost(withSol, o.mint, o.held, SOLANA_IDS, o.evm ? (t) => paidElsewhere({ evm: o.evm }, t) : undefined)
  } finally {
    setSolanaRpc(o.rpc)
  }
}

/**
 * Keyless nodes that answer eth_getLogs over a wide span of blocks: the transfers where no explorer answers (the
 * Blockscout of Arbitrum, Polygon… sits behind a browser check). Tried in order.
 */
const LOG_NODES: Record<number, { url: string; span: number }[]> = {
  1: [{ url: 'https://mainnet.gateway.tenderly.co', span: 5_000_000 }],
  42161: [
    { url: 'https://arb1.arbitrum.io/rpc', span: 10_000_000 },
    { url: 'https://arbitrum.gateway.tenderly.co', span: 10_000_000 }
  ],
  10: [{ url: 'https://optimism.gateway.tenderly.co', span: 10_000_000 }],
  137: [{ url: 'https://polygon.gateway.tenderly.co', span: 10_000_000 }]
}

/** EVM chains whose transfers can be read (an explorer that needs no key or a node, prices on DefiLlama). */
export const hasEvmHistory = (chainId: number) => !!EVM_IDS[chainId] && !!(BLOCKSCOUT[chainId] || ROUTESCAN[chainId] || LOG_NODES[chainId])

const TRANSFER = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef'
const topicOf = (a: string) => '0x' + '0'.repeat(24) + a.toLowerCase().replace(/^0x/, '')
async function evmCall<T>(chainId: number, method: string, params: unknown[]): Promise<T> {
  let last: unknown
  for (const n of LOG_NODES[chainId] || []) {
    try {
      return await solCall<T>(n.url, method, params)
    } catch (e) {
      last = e
    }
  }
  throw last ?? new Error('no node')
}
const blockTimes = new Map<string, number>()
async function blockTime(chainId: number, n: string): Promise<number> {
  const k = `bt:${chainId}:${Number(n)}`
  if (typeof store[k] === 'number') return store[k]
  if (!blockTimes.has(k)) blockTimes.set(k, Number((await evmCall<any>(chainId, 'eth_getBlockByNumber', [n, false])).timestamp))
  keep(k, blockTimes.get(k)!)
  return blockTimes.get(k)!
}
const decimalsOf = new Map<string, number>()
async function tokenDecimals(chainId: number, token: string): Promise<number> {
  const k = `${chainId}:${token}`
  if (!decimalsOf.has(k)) decimalsOf.set(k, Number(BigInt(await evmCall<string>(chainId, 'eth_call', [{ to: token, data: '0x313ce567' }, 'latest']))))
  return decimalsOf.get(k)!
}
/**
 * The token's transfers to and from the wallet from a node's logs, newest span first, back to where the balance was
 * last empty (what came before cannot change the average).
 */
async function evmTransfersFromLogs(chainId: number, owner: string, token: string, decimals: number, held: number, after?: number): Promise<{ rows: [string, number, number][]; latest: number } | null> {
  const node = LOG_NODES[chainId]?.[0]
  if (!node) return null
  try {
    const latest = Number(await evmCall<string>(chainId, 'eth_blockNumber', []))
    const out: { hash: string; block: string; v: number }[] = []
    let net = 0
    const floor = after !== undefined ? after + 1 : 0
    for (let to = latest; to >= floor && to > 0; to -= node.span) {
      const from = Math.max(floor, to - node.span + 1)
      const range = { fromBlock: '0x' + from.toString(16), toBlock: '0x' + to.toString(16), address: token }
      const [ins, outs] = await Promise.all([
        evmCall<any[]>(chainId, 'eth_getLogs', [{ ...range, topics: [TRANSFER, null, topicOf(owner)] }]),
        evmCall<any[]>(chainId, 'eth_getLogs', [{ ...range, topics: [TRANSFER, topicOf(owner)] }])
      ])
      for (const [list, sign] of [[ins, 1], [outs, -1]] as const)
        for (const l of list || []) {
          if (l?.removed) continue
          const v = units(l.data === '0x' ? '0' : l.data, decimals) * sign
          if (!Number.isFinite(v)) continue
          out.push({ hash: l.transactionHash, block: l.blockNumber, v })
          net += v
        }
      // the balance before this span: nothing there, nothing earlier matters (a first read only)
      if (after === undefined && Math.abs(held - net) <= Math.max(1e-9, held * 0.001)) break
    }
    const rows: [string, number, number][] = []
    for (const x of out) rows.push([x.hash, await blockTime(chainId, x.block), x.v])
    return { rows: rows.sort((a, b) => a[1] - b[1]), latest }
  } catch {
    return null
  }
}
/** What else the wallet gave in a transaction, from a node: tokens out (Transfer logs), the coin sent with it. */
async function evmPaidFromNode(chainId: number, owner: string, hash: string): Promise<Record<string, number> | null> {
  if (!LOG_NODES[chainId]) return null
  try {
    const me = lc(owner)
    const [tx, rc] = await Promise.all([evmCall<any>(chainId, 'eth_getTransactionByHash', [hash]), evmCall<any>(chainId, 'eth_getTransactionReceipt', [hash])])
    const d: Record<string, number> = {}
    if (lc(tx?.from) === me) {
      const v = units(tx?.value, 18)
      if (v > 0) d[NATIVE] = -v
    }
    for (const l of rc?.logs || []) {
      if (lc(l?.topics?.[0]) !== TRANSFER || (l.topics?.length ?? 0) !== 3) continue
      const from = lc(l.topics[1]) === lc(topicOf(owner))
      const to = lc(l.topics[2]) === lc(topicOf(owner))
      if (!from && !to) continue
      const tok = lc(l.address)
      const v = units(l.data === '0x' ? '0' : l.data, await tokenDecimals(chainId, tok))
      if (!Number.isFinite(v)) continue
      if (from) d[tok] = (d[tok] || 0) - v
      if (to) d[tok] = (d[tok] || 0) + v
    }
    return d
  } catch {
    return null
  }
}

const lc = (a: unknown) => String(a ?? '').toLowerCase()
const units = (v: unknown, dec: number) => {
  try {
    return Number(BigInt(String(v))) / 10 ** dec
  } catch {
    return NaN
  }
}
/** Transfers of one token to and from the wallet, oldest first: [hash, time, + in / - out]. */
/**
 * The token's transfers to and from the wallet, oldest first: the kept ones and those after them (the explorer's
 * newest pages down to a known one, or the node's logs from the block read last).
 */
async function evmTransfers(chainId: number, owner: string, token: string, decimals: number, held: number): Promise<[string, number, number][] | null> {
  const k = `tt:${chainId}:${lc(owner)}:${token}`
  const was: { rows: [string, number, number][]; block?: number } | undefined = store[k]
  const known = new Set((was?.rows || []).map((r) => r[0]))
  let fresh: [string, number, number][] | null = await evmTransfersFromExplorer(chainId, owner, token, decimals, was ? known : undefined)
  let block = was?.block
  if (!fresh) {
    const got = await evmTransfersFromLogs(chainId, owner, token, decimals, held, was?.block)
    if (!got) return was?.rows ?? null
    fresh = got.rows
    block = got.latest
  }
  const seen = new Set<string>()
  const rows = [...(was?.rows || []), ...fresh].filter((r) => {
    const id = `${r[0]}:${r[2]}`
    if (seen.has(id)) return false
    seen.add(id)
    return true
  })
  rows.sort((a, b) => a[1] - b[1])
  keep(k, { rows, ...(block !== undefined ? { block } : {}) })
  return rows
}
async function evmTransfersFromExplorer(chainId: number, owner: string, token: string, decimals: number, known?: Set<string>): Promise<[string, number, number][] | null> {
  const me = lc(owner)
  const out: [string, number, number][] = []
  const base = BLOCKSCOUT[chainId]
  if (base) {
    let next = ''
    for (let page = 0; page < 20; page++) {
      const j = await getJson<any>(`${base}/api/v2/addresses/${owner}/token-transfers?type=ERC-20&token=${token}${next}`, { timeoutMs: 15_000, retries: 2 }).catch(() => null)
      if (!Array.isArray(j?.items)) break
      for (const x of j.items) {
        if (lc(x?.token?.address_hash ?? x?.token?.address) !== lc(token)) continue
        const v = units(x?.total?.value, Number(x?.total?.decimals ?? decimals))
        const t = Date.parse(String(x?.timestamp)) / 1000
        if (!Number.isFinite(v) || !Number.isFinite(t)) continue
        if (lc(x?.to?.hash) === me) out.push([x.transaction_hash, t, v])
        else if (lc(x?.from?.hash) === me) out.push([x.transaction_hash, t, -v])
      }
      // reached what was read before
      if (known && j.items.some((x: any) => known.has(x?.transaction_hash))) return out.reverse()
      if (!j.next_page_params) return out.reverse()
      next = '&' + new URLSearchParams(Object.entries(j.next_page_params).map(([k, v]) => [k, String(v)])).toString()
    }
    out.length = 0
  }
  if (!ROUTESCAN[chainId]) return null
  const j = await getJson<any>(`https://api.routescan.io/v2/network/${ROUTESCAN[chainId]}/evm/${chainId}/etherscan/api?module=account&action=tokentx&address=${owner}&contractaddress=${token}&page=1&offset=10000&sort=asc`, { timeoutMs: 15_000, retries: 2 }).catch(() => null)
  if (!Array.isArray(j?.result)) return null
  for (const x of j.result) {
    const v = units(x?.value, Number(x?.tokenDecimal ?? decimals))
    const t = Number(x?.timeStamp)
    if (!Number.isFinite(v) || !Number.isFinite(t)) continue
    if (lc(x?.to) === me) out.push([x.hash, t, v])
    else if (lc(x?.from) === me) out.push([x.hash, t, -v])
  }
  return out
}
/** What else the wallet gave in a transaction (tokens out, the coin sent with it); null when the explorer cannot say. */
async function evmPaid(chainId: number, owner: string, hash: string): Promise<Record<string, number> | null> {
  const k = `pd:${chainId}:${lc(owner)}:${hash}`
  if (store[k]) return store[k]
  const d = (await evmPaidFromExplorer(chainId, owner, hash)) ?? (await evmPaidFromNode(chainId, owner, hash))
  if (d) keep(k, d)
  return d
}
async function evmPaidFromExplorer(chainId: number, owner: string, hash: string): Promise<Record<string, number> | null> {
  const base = BLOCKSCOUT[chainId]
  if (!base) return null
  const me = lc(owner)
  const [tx, tt] = await Promise.all([
    getJson<any>(`${base}/api/v2/transactions/${hash}`, { timeoutMs: 15_000, retries: 2 }).catch(() => null),
    getJson<any>(`${base}/api/v2/transactions/${hash}/token-transfers`, { timeoutMs: 15_000, retries: 2 }).catch(() => null)
  ])
  if (!tx || !Array.isArray(tt?.items)) return null
  const d: Record<string, number> = {}
  if (lc(tx?.from?.hash) === me) {
    const v = units(tx?.value, 18)
    if (v > 0) d[NATIVE] = -v
  }
  for (const x of tt.items) {
    if (x?.token?.type && x.token.type !== 'ERC-20') continue
    const tok = lc(x?.token?.address_hash ?? x?.token?.address)
    const v = units(x?.total?.value, Number(x?.total?.decimals ?? x?.token?.decimals ?? 18))
    if (!tok || !Number.isFinite(v)) continue
    if (lc(x?.from?.hash) === me) d[tok] = (d[tok] || 0) - v
    if (lc(x?.to?.hash) === me) d[tok] = (d[tok] || 0) + v
  }
  return d
}

/** The average entry price of an EVM token, read from the explorer's transfers of it to and from the wallet. */
export async function evmCostBasis(o: { owner: string; chainId: number; token: string; decimals: number; held: number; sol?: string; solRpc?: string }): Promise<CostBasisResult> {
  const ids = EVM_IDS[o.chainId]
  const token = lc(o.token)
  if (isStableToken(token)) return { basis: null, why: 'stable' }
  if (!ids || !hasEvmHistory(o.chainId)) return { basis: null, why: 'no-history' }
  const moves = await evmTransfers(o.chainId, o.owner, token, o.decimals, o.held)
  if (!moves) return { basis: null, why: 'no-history' }
  // one entry per transaction; a purchase also gets what else the wallet gave in it
  const byHash = new Map<string, TxSummary>()
  for (const [hash, t, v] of moves) {
    const x = byHash.get(hash) || { t, programs: [], deltas: {} }
    x.deltas[token] = (x.deltas[token] || 0) + v
    byHash.set(hash, x)
  }
  for (const [hash, x] of byHash) {
    if (!(x.deltas[token] > 0)) continue
    const paid = await evmPaid(o.chainId, o.owner, hash)
    for (const [k, v] of Object.entries(paid || {})) if (k !== token && v < 0) x.deltas[k] = v
  }
  return averageCost([...byHash.values()].sort((a, b) => a.t - b.t), token, o.held, ids, (t) => paidElsewhere({ evm: o.owner, sol: o.sol, solRpc: o.solRpc }, t))
}

/* ---------- a chain's own coin (ETH, BNB, SOL) ---------- */
/**
 * Nodes that keep every past state (eth_getBalance at any block): the coin's balance history is found by halving the
 * span of blocks wherever the balance at its ends differs. No explorer lists plain transfers of the coin without a key.
 */
const ARCHIVE_NODES: Record<number, string[]> = {
  1: ['https://mainnet.gateway.tenderly.co', 'https://eth-mainnet.public.blastapi.io'],
  42161: ['https://arbitrum.gateway.tenderly.co', 'https://arbitrum-one.public.blastapi.io'],
  8453: ['https://base.gateway.tenderly.co', 'https://base-mainnet.public.blastapi.io'],
  10: ['https://optimism.gateway.tenderly.co'],
  137: ['https://polygon.gateway.tenderly.co'],
  56: ['https://bsc-mainnet.public.blastapi.io']
}
/** The first block whose state the node keeps (Arbitrum's and Optimism's history before their upgrades lives elsewhere). */
const FIRST_STATE: Record<number, number> = { 42161: 22_207_818, 10: 105_235_064 }
let turn = 0
/** The archive nodes in turn (each has its own rate limit); one that refuses is left for the next, with a pause. */
async function archiveCall<T>(chainId: number, method: string, params: unknown[]): Promise<T> {
  const nodes = ARCHIVE_NODES[chainId] || []
  let last: unknown = new Error('no archive node')
  for (let attempt = 0; attempt < nodes.length * 3; attempt++) {
    const url = nodes[turn++ % nodes.length]
    try {
      return await solCall<T>(url, method, params)
    } catch (e) {
      last = e
      // a refusal of an old state is final; a rate limit or a timeout passes
      if (/missing trie|no state|not found/i.test(String((e as Error)?.message))) throw e
      if (attempt % nodes.length === nodes.length - 1) await new Promise((r) => setTimeout(r, 700 * (attempt + 1)))
    }
  }
  throw last
}
/** A few requests at a time: the public nodes answer a burst with 429. */
function limiter(n: number) {
  let active = 0
  const queue: (() => void)[] = []
  return async <T>(fn: () => Promise<T>): Promise<T> => {
    if (active >= n) await new Promise<void>((r) => queue.push(r))
    active++
    try {
      return await fn()
    } finally {
      active--
      queue.shift()?.()
    }
  }
}
/**
 * Blocks where the wallet's coin balance changed, with the change (wei), back to when it was last empty: the span
 * [0, latest] halved wherever its ends differ. A balance that left and came back to the same wei inside a span is
 * missed (it changes no average). null when the node does not answer or the history is too long to read.
 */
/** Most a transaction of the wallet's own spends on gas, in the coin: less than this gone over its own transactions is gas. */
const GAS_MAX: Record<number, number> = { 1: 0.01, 42161: 0.0005, 8453: 0.0005, 10: 0.0005, 137: 0.3, 56: 0.001 }
async function nativeChanges(chainId: number, owner: string): Promise<{ latest: number; changes: { block: number; delta: bigint }[] } | null> {
  const lim = limiter(3 * (ARCHIVE_NODES[chainId]?.length || 1))
  const seen = new Map<number, Promise<[bigint, number]>>()
  let calls = 0
  /** the balance and how many transactions the wallet had sent, at that block */
  const at = (b: number) => {
    if (!seen.has(b)) {
      if (++calls > 4000) return Promise.reject(new Error('too long'))
      const h = '0x' + b.toString(16)
      seen.set(
        b,
        Promise.all([
          lim(() => archiveCall<string>(chainId, 'eth_getBalance', [owner, h])).then((x) => BigInt(x)),
          lim(() => archiveCall<string>(chainId, 'eth_getTransactionCount', [owner, h])).then((x) => Number(x))
        ])
      )
    }
    return seen.get(b)!
  }
  const gas = BigInt(Math.round((GAS_MAX[chainId] ?? 0.0005) * 1e18))
  const changes: { block: number; delta: bigint }[] = []
  const walk = async (lo: number, hi: number, [bLo, nLo]: [bigint, number], [bHi, nHi]: [bigint, number]): Promise<void> => {
    if (bLo === bHi) return
    if (hi - lo <= 1) return void changes.push({ block: hi, delta: bHi - bLo })
    // only the wallet's own transactions in between, a few cents of gas gone: one spend, not looked into
    if (nHi > nLo && bHi < bLo && bLo - bHi <= gas * BigInt(nHi - nLo)) return void changes.push({ block: hi, delta: bHi - bLo })
    const mid = Math.floor((lo + hi) / 2)
    const m = await at(mid)
    // empty at mid: what came before cannot change the average
    await Promise.all([walk(mid, hi, m, [bHi, nHi]), m[0] === 0n ? Promise.resolve() : walk(lo, mid, [bLo, nLo], m)])
  }
  const k = `nat:${chainId}:${lc(owner)}`
  const was: { block: number; bal: string; nonce: number; changes: [number, string][] } | undefined = store[k]
  try {
    const latest = Number(await archiveCall<string>(chainId, 'eth_blockNumber', []))
    if (was && was.block <= latest) {
      // what came after the block read last
      const now = await at(latest)
      await walk(was.block, latest, [BigInt(was.bal), was.nonce], now)
      for (const [b, d] of was.changes) changes.push({ block: b, delta: BigInt(d) })
    } else {
      const first = FIRST_STATE[chainId] ?? 1
      const [b0, bL] = await Promise.all([at(first), at(latest)])
      await walk(first, latest, b0, bL)
      if (b0[0] > 0n) changes.push({ block: first, delta: b0[0] })
    }
    changes.sort((a, b) => a.block - b.block)
    const end = await at(latest)
    keep(k, { block: latest, bal: end[0].toString(), nonce: end[1], changes: changes.map((c) => [c.block, c.delta.toString()]) })
    return { latest, changes }
  } catch {
    return null
  }
}
/** What else the wallet gave in a block where its coin balance went up: tokens out of a transaction it sent there. */
async function paidInBlock(chainId: number, owner: string, block: number): Promise<Record<string, number>> {
  const k = `pb:${chainId}:${lc(owner)}:${block}`
  if (store[k]) return store[k]
  const d = await readPaidInBlock(chainId, owner, block)
  if (d) keep(k, d)
  return d || {}
}
async function readPaidInBlock(chainId: number, owner: string, block: number): Promise<Record<string, number> | null> {
  const me = lc(owner)
  const b = await archiveCall<any>(chainId, 'eth_getBlockByNumber', ['0x' + block.toString(16), true]).catch(() => null)
  if (!b) return null
  const d: Record<string, number> = {}
  for (const tx of b?.transactions || []) {
    if (lc(tx?.from) !== me) continue
    const rc = await archiveCall<any>(chainId, 'eth_getTransactionReceipt', [tx.hash]).catch(() => null)
    for (const l of rc?.logs || []) {
      if (lc(l?.topics?.[0]) !== TRANSFER || (l.topics?.length ?? 0) !== 3 || lc(l.topics[1]) !== lc(topicOf(owner))) continue
      const tok = lc(l.address)
      const dec = await archiveCall<string>(chainId, 'eth_call', [{ to: tok, data: '0x313ce567' }, 'latest']).then((x) => Number(BigInt(x)), () => 18)
      const v = units(l.data === '0x' ? '0' : l.data, dec)
      if (Number.isFinite(v) && v > 0) d[tok] = (d[tok] || 0) - v
    }
  }
  return d
}

/** EVM chains whose own coin's history can be read (an archive node, prices on DefiLlama). */
export const hasEvmNativeHistory = (chainId: number) => !!EVM_IDS[chainId] && !!ARCHIVE_NODES[chainId]

/** The average entry price of an EVM chain's own coin (ETH, BNB, POL) from its balance history on an archive node. */
export async function evmNativeCostBasis(o: { owner: string; chainId: number; held: number; sol?: string; solRpc?: string }): Promise<CostBasisResult> {
  const ids = EVM_IDS[o.chainId]
  if (!ids || !ARCHIVE_NODES[o.chainId]) return { basis: null, why: 'no-history' }
  const h = await nativeChanges(o.chainId, o.owner)
  if (!h) return { basis: null, why: 'no-history' }
  const txs: CostTx[] = []
  for (const c of h.changes) {
    const v = Number(c.delta) / 1e18
    const t = await blockTimeArchive(o.chainId, c.block)
    const x: CostTx = { t, programs: [], deltas: { [NATIVE]: v } }
    if (v > 0) for (const [k, p] of Object.entries(await paidInBlock(o.chainId, o.owner, c.block))) x.deltas[k] = p
    txs.push(x)
  }
  return averageCost(txs, NATIVE, o.held, ids, (t) => paidElsewhere({ evm: o.owner, sol: o.sol, solRpc: o.solRpc }, t))
}
const archiveTimes = new Map<string, number>()
async function blockTimeArchive(chainId: number, block: number): Promise<number> {
  const k = `bt:${chainId}:${block}`
  if (typeof store[k] === 'number') return store[k]
  if (!archiveTimes.has(k)) archiveTimes.set(k, Number((await archiveCall<any>(chainId, 'eth_getBlockByNumber', ['0x' + block.toString(16), false])).timestamp))
  keep(k, archiveTimes.get(k)!)
  return archiveTimes.get(k)!
}

const WSOL = 'So11111111111111111111111111111111111111112'
/**
 * The average entry price of SOL: the wallet's transactions newest first, back to when its SOL ran out (or the last
 * few hundred; what was held before them counts at that hour's price). Wrapped SOL is the same coin.
 */
export async function solNativeCostBasis(o: { owner: string; held: number; historyRpc: string; rpc?: string; evm?: string; limit?: number }): Promise<CostBasisResult> {
  setSolanaRpc(o.historyRpc)
  try {
    let bal = o.held
    const txs: CostTx[] = []
    const read = await solanaRecent(o.owner, o.limit ?? 150, (x) => {
      const d: Record<string, number> = { ...x.deltas }
      // SOL and wrapped SOL together: wrapping is not buying
      const sol = (x.sol ?? 0) + (d[WSOL] || 0)
      delete d[WSOL]
      if (Math.abs(sol) < 1e-9) return false
      const deltas: Record<string, number> = { [NATIVE]: sol }
      for (const [m, v] of Object.entries(d)) if (Math.abs(v) > 1e-12) deltas[m] = v
      txs.push({ t: x.t, programs: [], deltas })
      bal -= sol
      return bal <= 0.0005
    })
    if (!read) return { basis: null, why: 'no-history' }
    txs.reverse()
    // what was held before the transactions read: at that hour's price
    if (bal > 0.0005) txs.unshift({ t: (txs[0]?.t ?? Math.floor(Date.now() / 1000)) - 1, programs: [], deltas: { [NATIVE]: bal }, open: true })
    return await averageCost(txs, NATIVE, o.held, SOLANA_IDS, o.evm ? (t) => paidElsewhere({ evm: o.evm }, t) : undefined)
  } finally {
    setSolanaRpc(o.rpc)
  }
}

/* ---------- a purchase paid from another chain ---------- */
/** Dollars a purchase at time t was paid with from another of the person's wallets, if one paid it. */
type PaidElsewhere = (t: number) => Promise<number | null>
/** how long before a cross-chain purchase arrives its payment may have left (bridges fill in seconds to minutes) */
const WINDOW_S = 1200
const SOL_FEES = 0.003

async function solCall<T>(url: string, method: string, params: unknown[]): Promise<T> {
  const j = await getJson<any>(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }), timeoutMs: 20_000, retries: 2 })
  if (j?.error) throw new Error(String(j.error.message || 'RPC'))
  return j.result as T
}

/** Payments out of a Solana wallet in the window before t: transactions where only something left it, in dollars. */
async function paidOnSolana(owner: string, url: string, t: number): Promise<{ t: number; usd: number }[]> {
  const out: { t: number; usd: number }[] = []
  let before: string | undefined
  for (let page = 0; page < 5; page++) {
    const sigs = await solCall<any[]>(url, 'getSignaturesForAddress', [owner, { limit: 1000, ...(before ? { before } : {}) }]).catch(() => null)
    if (!sigs?.length) break
    for (const x of sigs) {
      if (x.err || !x.blockTime || x.blockTime > t || x.blockTime < t - WINDOW_S) continue
      const tx = await solCall<any>(url, 'getTransaction', [x.signature, { encoding: 'jsonParsed', maxSupportedTransactionVersion: 1 }]).catch(() => null)
      if (!tx?.meta) continue
      const d: Record<string, number> = {}
      for (const b of tx.meta.preTokenBalances || []) if (b?.owner === owner) d[b.mint] = (d[b.mint] || 0) - Number(b.uiTokenAmount?.uiAmountString || 0)
      for (const b of tx.meta.postTokenBalances || []) if (b?.owner === owner) d[b.mint] = (d[b.mint] || 0) + Number(b.uiTokenAmount?.uiAmountString || 0)
      const keys: any[] = tx.transaction?.message?.accountKeys || []
      const i = keys.findIndex((k) => (typeof k === 'string' ? k : k?.pubkey) === owner)
      const sol = i >= 0 ? (tx.meta.postBalances[i] - tx.meta.preBalances[i]) / 1e9 : 0
      if (sol < -SOL_FEES) d[NATIVE] = sol
      const usd = await valueOut(d, SOLANA_IDS, x.blockTime)
      if (usd) out.push({ t: x.blockTime, usd })
    }
    const last = sigs[sigs.length - 1]
    if (!last?.blockTime || last.blockTime < t - WINDOW_S) break
    before = last.signature
  }
  return out
}

/** Payments out of an EVM wallet on one chain in the window before t (tokens and the chain's coin), in dollars. */
async function paidOnEvm(owner: string, chainId: number, t: number): Promise<{ t: number; usd: number }[]> {
  const base = BLOCKSCOUT[chainId]
  const ids = EVM_IDS[chainId]
  if (!ids) return []
  const hashes = (base ? await outflowsFromExplorer(base, owner, t) : null) ?? (await outflowsFromLogs(chainId, owner, t)) ?? new Map<string, number>()
  const out: { t: number; usd: number }[] = []
  for (const [hash, at] of hashes) {
    const d = await evmPaid(chainId, owner, hash)
    const usd = d && (await valueOut(d, ids, at))
    if (usd) out.push({ t: at, usd })
  }
  return out
}
/** The block at time t, by a few guesses from the chain's pace. */
async function blockAt(chainId: number, t: number): Promise<number> {
  let hi = Number(await evmCall<string>(chainId, 'eth_blockNumber', []))
  let hiT = await blockTime(chainId, '0x' + hi.toString(16))
  let lo = Math.max(1, hi - 1_000_000)
  let loT = await blockTime(chainId, '0x' + lo.toString(16))
  for (let i = 0; i < 8 && hi - lo > 50; i++) {
    const guess = Math.min(hi - 1, Math.max(lo + 1, Math.round(lo + ((t - loT) * (hi - lo)) / Math.max(1, hiT - loT))))
    const gT = await blockTime(chainId, '0x' + guess.toString(16))
    if (gT < t) (lo = guess), (loT = gT)
    else (hi = guess), (hiT = gT)
    if (Math.abs(gT - t) < 30) return guess
  }
  return hi
}
/** Transactions where tokens left the wallet in the window before t, from a node's logs. */
async function outflowsFromLogs(chainId: number, owner: string, t: number): Promise<Map<string, number> | null> {
  if (!LOG_NODES[chainId]) return null
  try {
    const [from, to] = await Promise.all([blockAt(chainId, t - WINDOW_S), blockAt(chainId, t)])
    const logs = await evmCall<any[]>(chainId, 'eth_getLogs', [{ fromBlock: '0x' + from.toString(16), toBlock: '0x' + to.toString(16), topics: [TRANSFER, topicOf(owner)] }])
    const m = new Map<string, number>()
    for (const l of logs || []) if (!l?.removed) m.set(l.transactionHash, await blockTime(chainId, l.blockNumber))
    return m
  } catch {
    return null
  }
}
/** Transactions where something left the wallet in the window before t, from the explorer; null when it does not answer. */
async function outflowsFromExplorer(base: string, owner: string, t: number): Promise<Map<string, number> | null> {
  const hashes = new Map<string, number>()
  for (const path of ['token-transfers?type=ERC-20&filter=from', 'transactions?filter=from']) {
    let next = ''
    for (let page = 0; page < 5; page++) {
      const j = await getJson<any>(`${base}/api/v2/addresses/${owner}/${path}${next}`, { timeoutMs: 15_000, retries: 1 }).catch(() => null)
      if (!Array.isArray(j?.items)) {
        if (path.startsWith('token-transfers') && page === 0) return null
        break
      }
      let older = false
      for (const x of j.items) {
        const at = Date.parse(String(x?.timestamp)) / 1000
        if (!Number.isFinite(at)) continue
        if (at < t - WINDOW_S) older = true
        else if (at <= t) hashes.set(x.transaction_hash ?? x.hash, at)
      }
      if (older || !j.next_page_params) break
      next = '&' + new URLSearchParams(Object.entries(j.next_page_params).map(([k, v]) => [k, String(v)])).toString()
    }
  }
  return hashes
}

/** What left the wallet in a transaction that brought nothing in (a payment, not a swap), in dollars; null otherwise. */
async function valueOut(d: Record<string, number>, ids: PriceIds, t: number): Promise<number | null> {
  if (Object.values(d).some((v) => v > 1e-12)) return null
  let usd = 0
  for (const [k, v] of Object.entries(d)) {
    if (!(v < 0)) continue
    const px = await priceAt(ids, k, t)
    if (px === null) return null
    usd += -v * px
  }
  return usd > 0 ? usd : null
}

/** The payment nearest before t out of the person's other wallets: Solana, and the EVM address on each chain. */
async function paidElsewhere(w: { sol?: string; evm?: string; solRpc?: string }, t: number): Promise<number | null> {
  const k = `pe:${lc(w.evm)}:${w.sol || ''}:${t}`
  if (k in store) return store[k]
  const usd = await findPaidElsewhere(w, t)
  // only a settled answer is kept: a purchase older than the window, whose payment cannot appear later
  if (Date.now() / 1000 - t > WINDOW_S) keep(k, usd)
  return usd
}
async function findPaidElsewhere(w: { sol?: string; evm?: string; solRpc?: string }, t: number): Promise<number | null> {
  const found = (
    await Promise.all([
      w.sol ? paidOnSolana(w.sol, w.solRpc || 'https://api.mainnet-beta.solana.com', t).catch(() => []) : [],
      ...(w.evm ? Object.keys(EVM_IDS).map((c) => paidOnEvm(w.evm!, Number(c), t).catch(() => [])) : [])
    ])
  ).flat()
  if (!found.length) return null
  return found.sort((a, b) => b.t - a.t)[0].usd
}

/** The profit on the balance at today's price: dollars and percent of what it cost. */
export function profitOf(b: CostBasis, price: number): { usd: number; pct: number } {
  const usd = (price - b.avg) * b.qty
  return { usd, pct: b.avg > 0 ? (price / b.avg - 1) * 100 : 0 }
}
