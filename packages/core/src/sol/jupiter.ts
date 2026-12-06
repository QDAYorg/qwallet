// Jupiter Swap API v2 (mainnet only): /order returns a ready transaction, /execute lands it.
// Keyless access works today at a low rate; an optional free key raises it.
import { getJson } from '../rpc'
import { formatUnits } from './tx'

const API = 'https://api.jup.ag/swap/v2'
export const WSOL = 'So11111111111111111111111111111111111111112'

export interface JupOrder {
  requestId: string
  transaction: string | null
  inAmount: string
  outAmount: string
  otherAmountThreshold?: string
  priceImpactPct?: string
  slippageBps?: number
  swapType?: string
  routePlan?: { swapInfo?: { label?: string } }[]
  /** Jupiter's own fee on this swap, in basis points */
  feeBps?: number
  /** Solana network costs of the swap transaction, in lamports */
  signatureFeeLamports?: number
  prioritizationFeeLamports?: number
  rentFeeLamports?: number
  errorMessage?: string
}

const headers = (key?: string): Record<string, string> => (key ? { 'x-api-key': key } : {})

export async function jupOrder(o: { inputMint: string; outputMint: string; amount: bigint; taker: string; slippageBps?: number; apiKey?: string }): Promise<JupOrder> {
  const q = new URLSearchParams({ inputMint: o.inputMint, outputMint: o.outputMint, amount: o.amount.toString(), taker: o.taker })
  if (o.slippageBps) q.set('slippageBps', String(o.slippageBps))
  const r = await getJson<JupOrder>(`${API}/order?${q}`, { headers: headers(o.apiKey) })
  if (!r.transaction) throw new Error(r.errorMessage || 'Jupiter found no route for this swap')
  return r
}

/** Price quote for the swap form: /order without a taker returns the route and amounts, no transaction. */
export async function jupQuote(o: { inputMint: string; outputMint: string; amount: bigint; apiKey?: string }): Promise<JupQuote> {
  const q = new URLSearchParams({ inputMint: o.inputMint, outputMint: o.outputMint, amount: o.amount.toString() })
  const r = await getJson<JupOrder>(`${API}/order?${q}`, { headers: headers(o.apiKey), retries: 1 })
  if (!r.outAmount || r.outAmount === '0') throw new Error(r.errorMessage || 'Jupiter found no route for this swap')
  const lamports = [r.signatureFeeLamports, r.prioritizationFeeLamports, r.rentFeeLamports].reduce<number>((a, x) => a + (Number(x) || 0), 0)
  return {
    outAmount: BigInt(r.outAmount),
    priceImpactPct: Number(r.priceImpactPct || 0),
    minOut: r.otherAmountThreshold ? BigInt(r.otherAmountThreshold) : undefined,
    slippageBps: r.slippageBps,
    route: [...new Set((r.routePlan || []).map((x) => x.swapInfo?.label).filter((x): x is string => !!x))],
    feeBps: r.feeBps,
    networkLamports: lamports || undefined
  }
}
export interface JupQuote {
  outAmount: bigint
  priceImpactPct: number
  /** the least the swap pays out at the quoted slippage */
  minOut?: bigint
  slippageBps?: number
  /** the venues Jupiter routes through, in order */
  route: string[]
  feeBps?: number
  networkLamports?: number
}
/** A Jupiter quote in display units, for the swap form's details. */
export function jupQuoteView(q: JupQuote, outDecimals: number) {
  return {
    out: formatUnits(q.outAmount, outDecimals),
    impact: q.priceImpactPct,
    // a quote without a taker comes with no slippage, and its minimum is the output itself: shown only when set
    min: q.minOut !== undefined && q.slippageBps ? formatUnits(q.minOut, outDecimals) : undefined,
    slippage: q.slippageBps ? q.slippageBps / 10000 : undefined,
    route: q.route.length ? q.route.join(', ') : 'Jupiter',
    feePct: q.feeBps !== undefined ? q.feeBps / 100 : undefined,
    networkSol: q.networkLamports ? q.networkLamports / 1e9 : undefined
  }
}
export type JupQuoteView = ReturnType<typeof jupQuoteView>

export async function jupExecute(signedTransaction: string, requestId: string, apiKey?: string): Promise<{ status: string; signature?: string; error?: string }> {
  return getJson(`${API}/execute`, { method: 'POST', headers: { 'content-type': 'application/json', ...headers(apiKey) }, body: JSON.stringify({ signedTransaction, requestId }), retries: 0, timeoutMs: 60000 })
}

export interface JupToken {
  id: string
  symbol: string
  name: string
  icon?: string
  decimals: number
  usdPrice?: number
  isVerified?: boolean
  tags?: string[]
  /** price change over 24 hours, percent */
  stats24h?: { priceChange?: number }
}

/** Well-known Solana tokens offered first in the swap list (Jupiter drops any mint it does not know). */
export const SOL_MAJORS = [
  'So11111111111111111111111111111111111111112', // SOL
  'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v', // USDC
  'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB', // USDT
  'JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN', // JUP
  'J1toso1uCk3RLmjorhTtrVwY9HJ7X8V9yYac6Y7kGCPn', // JitoSOL
  'mSoLzYCxHdYgdzU16g5QSh3i5K3z3KZK7ytfqcJm7So', // mSOL
  '27G8MtK7VtTcCHkpASjSDdkWWYfoqT6ggEuKidVJidD4', // JLP
  'cbbtcf3aa214zXHbiAZQwf4122FBYbraNdFqgw4iMij', // cbBTC
  '7vfCXTUXx5WJV5JADk17DUJ4ksgau7utNKj4b963voxs', // WETH (Wormhole)
  'jtojtomepa8beP8AuQc6eXt5FriJwfFMwQx2v2f9mCL', // JTO
  'HZ1JovNiVvGrGNiiYvEozEVgZ58xaU3RKwX8eACQBCt3', // PYTH
  '4k3Dyjzvzp8eMZWUXbBCjEvwSkkk59S5iCNLY3QrkX6R', // RAY
  'orcaEKTdK7LKz57vaAYr9QeNsVEPfiu6QeMU1kektZE', // ORCA
  'rndrizKT3MK1iimdxRdWabcF7Zg7AR5T4nud4EkHBof', // RENDER
  'hntyVP6YFm1Hg25TN9WGLqM12b8TQmcknKrdu1oxWux', // HNT
  '85VBFQZC9TZkfaptBWjvUw7YbZjy52A6mjtPGjstQAmQ', // W
  'DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263', // BONK
  'EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm', // WIF
  '6p6xgHyF7AeE6TZkSmFsko444wqoP15icUSqi2jfGiPN', // TRUMP
  '2zMMhcVQEXDtdE6vsFS7S7D5oUodfJHE8vd1gnBouauv', // PENGU
  '7GCihgDB8fe6KNjn2MYtkzZcRjQy3t9GHdC8uHYmW2hr' // POPCAT
]
let majors: JupToken[] | null = null
/** SOL_MAJORS with names, logos and prices, in that order. */
export async function jupMajors(): Promise<JupToken[]> {
  if (majors?.length) return majors
  const got = await jupTokens(SOL_MAJORS.join(','))
  const by = new Map(got.map((t) => [t.id, t]))
  majors = SOL_MAJORS.map((m) => by.get(m)).filter(Boolean) as JupToken[]
  return majors
}

let top: { at: number; list: JupToken[] } | null = null
/** The most-used Solana tokens right now (Jupiter's organic score, 24h): the swap list before any search. */
export async function jupTopTokens(limit = 100): Promise<JupToken[]> {
  if (top && Date.now() - top.at < 600_000 && top.list.length >= limit) return top.list.slice(0, limit)
  // only tokens Jupiter has verified: the organic-score list also carries brand-new memes
  const list = (await getJson<JupToken[]>(`https://lite-api.jup.ag/tokens/v2/toporganicscore/24h?limit=${limit}`, { retries: 1 }).catch(() => [] as JupToken[])).filter((t) => t.isVerified)
  if (list.length) top = { at: Date.now(), list }
  return list
}

/** Token metadata and prices (Jupiter token API, keyless). */
export async function jupTokens(query: string): Promise<JupToken[]> {
  return getJson<JupToken[]>(`https://lite-api.jup.ag/tokens/v2/search?query=${encodeURIComponent(query)}`, { retries: 1 }).catch(() => [])
}
